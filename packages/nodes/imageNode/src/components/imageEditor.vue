<template>
  <div class="imageEditor" :class="{ editing: mode, previewUnavailable: preparingPreview || previewError }" :style="{ '--imageRatio': imageRatio }" :aria-busy="preparingPreview">
    <img ref="sourceImage" :src="previewSrc" :alt="alt" draggable="false" @load="imageLoaded" @error="handleError" />
    <div v-if="preparingPreview || previewError" class="previewStatus" role="status">{{ preparingPreview ? "正在生成兼容预览…" : previewFailure }}</div>
    <canvas
      v-if="mode"
      ref="paintCanvas"
      class="paintCanvas nodrag nopan nowheel"
      :class="{ inpaint: mode === 'inpaint' }"
      :style="{ aspectRatio: `${sourceImage?.naturalWidth} / ${sourceImage?.naturalHeight}`, cursor: tool === 'text' ? 'text' : 'crosshair' }"
      :aria-label="mode === 'inpaint' ? '涂抹需要重绘的区域' : '图片标记画布'"
      @pointerdown.stop.prevent="startStroke"
      @pointermove.stop.prevent="moveStroke"
      @pointerup.stop.prevent="finishStroke"
      @pointercancel.stop="cancelStroke"
      @lostpointercapture="cancelStroke"
      @mousedown.stop
      @dblclick.stop
      @contextmenu.stop.prevent />
    <textarea
      v-if="textDraft"
      ref="textInput"
      v-model="textDraft.text"
      class="textInput nodrag nopan nowheel"
      :style="textStyle"
      :rows="Math.max(1, textDraft.text.split('\n').length)"
      aria-label="标记文本"
      placeholder="输入文本"
      wrap="off"
      @pointerdown.stop
      @mousedown.stop
      @dblclick.stop
      @keydown.stop="handleTextKey"
      @blur="commitText" />
  </div>
  <teleport v-if="mode && toolbarTarget" :to="toolbarTarget">
    <div class="paintToolbar" @keydown.esc.stop.prevent="!busy && cancel()">
      <el-button class="exitButton" :icon="IconX" :disabled="busy" text :title="mode === 'mark' ? '取消标记' : '取消涂抹重画'" :aria-label="mode === 'mark' ? '取消标记' : '取消涂抹重画'" @click="cancel">{{ mode === 'mark' ? '标记' : '涂抹重画' }}</el-button>
      <el-button :icon="IconBrush" :type="tool === 'brush' ? 'primary' : 'default'" :disabled="busy" text title="画笔" aria-label="画笔" :aria-pressed="tool === 'brush'" @click="tool = 'brush'" />
      <template v-if="mode === 'mark'">
        <el-button :icon="IconSquare" :type="tool === 'rectangle' ? 'primary' : 'default'" :disabled="busy" text title="矩形" aria-label="矩形" :aria-pressed="tool === 'rectangle'" @click="tool = 'rectangle'" />
        <el-button :icon="IconCircle" :type="tool === 'circle' ? 'primary' : 'default'" :disabled="busy" text title="圆形" aria-label="圆形" :aria-pressed="tool === 'circle'" @click="tool = 'circle'" />
        <el-button :icon="IconTypography" :type="tool === 'text' ? 'primary' : 'default'" :disabled="busy" text title="文本" aria-label="文本" :aria-pressed="tool === 'text'" @click="tool = 'text'" />
      </template>
      <el-button :icon="IconEraser" :type="tool === 'eraser' ? 'primary' : 'default'" :disabled="busy" text title="橡皮擦" aria-label="橡皮擦" :aria-pressed="tool === 'eraser'" @click="tool = 'eraser'" />
      <input v-if="mode === 'mark'" v-model="color" type="color" class="brushColor" :disabled="busy" title="画笔颜色" aria-label="画笔颜色" />
      <label class="brushSize">{{ tool === 'text' ? '字号' : '粗细' }}<input v-model.number="toolSize" type="range" :min="tool === 'text' ? 12 : 2" max="60" :disabled="busy" :aria-label="tool === 'text' ? '文本字号' : '画笔粗细'" /><span>{{ toolSize }}</span></label>
      <el-button :icon="IconArrowBackUp" :disabled="busy || !strokeCount" text title="撤销" aria-label="撤销" @click="undo" />
      <el-button :icon="IconArrowForwardUp" :disabled="busy || strokeCount === historyLength" text title="恢复" aria-label="恢复" @click="redo" />
      <el-button :icon="IconTrash" :disabled="busy || !hasDrawing" text title="清空标记" aria-label="清空标记" @click="clear" />
      <el-button v-if="mode === 'mark'" class="saveButton" :icon="IconCheck" :disabled="!hasDrawing && !textDraft?.text.trim()" :loading="busy" type="primary" @click="saveMark">保存</el-button>
    </div>
  </teleport>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useNode, useVueFlow } from "@vue-flow/core";
import { ElButton, ElMessage } from "element-plus";
import { IconBrush, IconEraser, IconSquare, IconCircle, IconTypography, IconArrowBackUp, IconArrowForwardUp, IconTrash, IconCheck, IconX } from "@tabler/icons-vue";
import { findNodeModel, getNodeModelKey, uploadNodeFile, useNodeAi, useNodeFiles, useNodeToolsContext, type NodeImageRequest } from "@wauleflow/nodes-scaffold/runtime";
import { translate } from "@wauleflow/i18n/vue";
import { showNodeError } from "@wauleflow/node-shared/showNodeError";
import { useMediaPreview } from "@wauleflow/node-shared/mediaPreview";
import { useImageVariationNode } from "../useImageVariationNode";
import { buildInpaintPrompt, type InpaintDraftInput } from "../imageInpaint";

export type ProgrammaticInpaintRegion =
  | { type: "rect"; x: number; y: number; width: number; height: number }
  | { type: "circle"; cx: number; cy: number; radius: number }
  | { type: "polygon"; points: { x: number; y: number }[] }
  | { type: "brush"; points: { x: number; y: number }[]; size?: number };

export type ProgrammaticAnnotationItem =
  | { tool: "rect" | "rectangle"; x: number; y: number; width: number; height: number; color?: string; lineWidth?: number }
  | { tool: "circle"; cx: number; cy: number; radius: number; color?: string; lineWidth?: number }
  | { tool: "line" | "arrow"; x1: number; y1: number; x2: number; y2: number; color?: string; lineWidth?: number }
  | { tool: "brush"; points: { x: number; y: number }[]; color?: string; lineWidth?: number }
  | { tool: "text"; x: number; y: number; text: string; color?: string; fontSize?: number };

const props = defineProps<{ src: string; alt: string; toolbarTarget?: HTMLElement; disabled?: boolean; imageFormat?: string }>();
const emit = defineEmits<{ load: [event: Event]; error: [error: Error] }>();
const { src: previewSrc, preparing: preparingPreview, error: previewError, handleError, handleLoaded } = useMediaPreview(() => props.src, "image");
const previewFailure = computed(() => props.imageFormat && previewError.value ? `无法处理这张 ${props.imageFormat} 图片：${previewError.value}。可先转为 PNG 或 JPEG 再导入。` : previewError.value);
watch(previewError, message => { if (message) emit("error", new Error(previewFailure.value)); });
const { node } = useNode();
const { addNodes, addEdges, findNode, getEdges, getNodes, nodeTypes } = useVueFlow();
const files = useNodeFiles();
const ai = useNodeAi();
const getNodeTools = useNodeToolsContext();
const createVariation = useImageVariationNode();
const getCanvas = inject<(() => { id: string } | undefined) | undefined>("canvas", undefined);
const batchHistory = inject<(action: () => Promise<void>) => Promise<void>>("batchCanvasHistory", action => action());
const sourceImage = ref<HTMLImageElement>();
const imageRatio = ref(1);
const paintCanvas = ref<HTMLCanvasElement>();
const mode = ref<"inpaint" | "mark">();
const busy = ref(false);
const tool = ref<"brush" | "eraser" | "rectangle" | "circle" | "text">("brush");
const color = ref("#ff4545");
const brushSize = ref(16);
const fontSize = ref(24);
const toolSize = computed({
  get: () => tool.value === "text" ? fontSize.value : brushSize.value,
  set: value => { if (tool.value === "text") fontSize.value = value; else brushSize.value = value; },
});
const strokeCount = ref(0);
const historyLength = ref(0);
const hasDrawing = ref(false);
type Point = { x: number; y: number };
type Stroke = { tool: typeof tool.value | "clear"; color: string; size: number; points: Point[]; text?: string };
const textInput = ref<HTMLTextAreaElement>();
const textDraft = ref<(Stroke & { text: string })>();
const textStyle = computed(() => {
  const canvas = paintCanvas.value;
  const draft = textDraft.value;
  if (!canvas || !draft) return {};
  const scale = canvas.clientWidth / canvas.width;
  const point = draft.points[0]!;
  return { left: `${canvas.offsetLeft + point.x * scale}px`, top: `${canvas.offsetTop + point.y * scale}px`, width: `${Math.max(40, canvas.clientWidth - point.x * scale)}px`, fontSize: `${draft.size * scale}px`, color: draft.color };
});
let strokes: Stroke[] = [];
let draftStroke: Stroke | undefined;
let pointerId: number | undefined;
let operation: AbortController | undefined;

function imageLoaded(event: Event) {
  const image = event.target as HTMLImageElement;
  if (image.currentSrc !== previewSrc.value) return;
  handleLoaded(event);
  if (image.naturalWidth && image.naturalHeight) imageRatio.value = image.naturalWidth / image.naturalHeight;
  emit("load", event);
}

function cancel() {
  operation?.abort();
  mode.value = undefined;
  strokes = [];
  strokeCount.value = historyLength.value = 0;
  hasDrawing.value = false;
  textDraft.value = undefined;
  cancelStroke();
}
watch(previewSrc, cancel, { flush: "sync" });
watch(() => getCanvas?.()?.id, cancel, { flush: "sync" });
onBeforeUnmount(cancel);

async function start(value: "inpaint" | "mark") {
  const image = sourceImage.value;
  if (props.disabled || busy.value || !image?.complete || !image.naturalWidth) return;
  cancel();
  tool.value = "brush";
  mode.value = value;
  await nextTick();
  if (!paintCanvas.value) return;
  paintCanvas.value.width = image.naturalWidth;
  paintCanvas.value.height = image.naturalHeight;
}

function getPoint(event: PointerEvent): Point {
  const canvas = paintCanvas.value!;
  const bounds = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(canvas.width, (event.clientX - bounds.left) / bounds.width * canvas.width)),
    y: Math.max(0, Math.min(canvas.height, (event.clientY - bounds.top) / bounds.height * canvas.height)),
  };
}

function drawSegment(stroke: Stroke, point: Point, previous = point) {
  const context = paintCanvas.value?.getContext("2d");
  if (!context) return;
  context.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
  context.fillStyle = context.strokeStyle = stroke.color;
  context.lineWidth = stroke.size;
  context.lineCap = context.lineJoin = "round";
  context.beginPath();
  if (point === previous) {
    context.arc(point.x, point.y, stroke.size / 2, 0, Math.PI * 2);
    context.fill();
  } else {
    context.moveTo(previous.x, previous.y);
    context.lineTo(point.x, point.y);
    context.stroke();
  }
}

async function startStroke(event: PointerEvent) {
  const canvas = paintCanvas.value;
  if (!props.toolbarTarget || busy.value || props.disabled || event.button !== 0 || pointerId !== undefined || !canvas) return;
  commitText();
  const stroke: Stroke = { tool: tool.value, color: mode.value === "inpaint" ? "#ff4545" : color.value, size: toolSize.value * canvas.width / canvas.clientWidth, points: [getPoint(event)] };
  if (tool.value === "text") {
    textDraft.value = { ...stroke, text: "" };
    await nextTick();
    textInput.value?.focus();
    return;
  }
  pointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  draftStroke = stroke;
  if (stroke.tool === "brush" || stroke.tool === "eraser") drawSegment(stroke, stroke.points[0]!);
}

function moveStroke(event: PointerEvent) {
  if (event.pointerId !== pointerId || busy.value) return;
  const stroke = draftStroke!;
  const point = getPoint(event);
  if (stroke.tool === "brush" || stroke.tool === "eraser") {
    drawSegment(stroke, point, stroke.points.at(-1));
    stroke.points.push(point);
  } else {
    stroke.points[1] = point;
    redraw();
    drawStroke(stroke);
  }
}

function finishStroke(event: PointerEvent) {
  if (event.pointerId !== pointerId) return;
  moveStroke(event);
  const stroke = draftStroke!;
  draftStroke = undefined;
  pointerId = undefined;
  if (paintCanvas.value?.hasPointerCapture(event.pointerId)) paintCanvas.value.releasePointerCapture(event.pointerId);
  if ((stroke.tool === "rectangle" || stroke.tool === "circle") && (!stroke.points[1] || stroke.points[0]!.x === stroke.points[1].x || stroke.points[0]!.y === stroke.points[1].y)) return void redraw();
  commitStroke(stroke);
}

function cancelStroke() {
  const captured = pointerId;
  pointerId = undefined;
  draftStroke = undefined;
  if (captured !== undefined && paintCanvas.value?.hasPointerCapture(captured)) paintCanvas.value.releasePointerCapture(captured);
  redraw();
}

function drawStroke(stroke: Stroke) {
  const canvas = paintCanvas.value;
  const context = canvas?.getContext("2d");
  if (!canvas || !context) return;
  if (stroke.tool === "clear") return context.clearRect(0, 0, canvas.width, canvas.height);
  if (stroke.tool === "brush" || stroke.tool === "eraser") return stroke.points.forEach((point, index) => drawSegment(stroke, point, stroke.points[index - 1]));
  const start = stroke.points[0]!;
  context.globalCompositeOperation = "source-over";
  context.fillStyle = context.strokeStyle = stroke.color;
  context.lineWidth = stroke.size;
  context.lineJoin = "miter";
  context.lineCap = "butt";
  if (stroke.tool === "text") {
    context.font = `${stroke.size}px "HarmonyOS Sans", "HarmonyOS Sans SC", sans-serif`;
    context.textBaseline = "top";
    stroke.text!.split("\n").forEach((line, index) => context.fillText(line, start.x, start.y + index * stroke.size * 1.25));
    return;
  }
  const end = stroke.points[1];
  if (!end) return;
  context.beginPath();
  if (stroke.tool === "rectangle") context.rect(start.x, start.y, end.x - start.x, end.y - start.y);
  else {
    const radius = Math.min(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) / 2;
    context.arc(start.x + Math.sign(end.x - start.x) * radius, start.y + Math.sign(end.y - start.y) * radius, radius, 0, Math.PI * 2);
  }
  context.stroke();
}

function redraw() {
  const canvas = paintCanvas.value;
  canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  hasDrawing.value = false;
  // ACT: 形状预览和历史切换重放矢量操作；超长标记需要分段快照，普通画笔移动仍只增量绘制。
  for (const stroke of strokes.slice(0, strokeCount.value)) {
    drawStroke(stroke);
    if (stroke.tool === "clear") hasDrawing.value = false;
    else if (stroke.tool !== "eraser") hasDrawing.value = true;
  }
}

function commitStroke(stroke: Stroke) {
  strokes.splice(strokeCount.value, strokes.length - strokeCount.value, stroke);
  strokeCount.value = historyLength.value = strokes.length;
  redraw();
}

function clear() {
  if (!busy.value) commitStroke({ tool: "clear", color: "", size: 0, points: [] });
}

function undo() {
  if (busy.value || !strokeCount.value) return;
  strokeCount.value--;
  redraw();
}

function redo() {
  if (busy.value || strokeCount.value === historyLength.value) return;
  strokeCount.value++;
  redraw();
}

function commitText() {
  const draft = textDraft.value;
  textDraft.value = undefined;
  if (draft?.text.trim() && !busy.value && mode.value === "mark") commitStroke(draft);
}

function handleTextKey(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    textDraft.value = undefined;
  } else if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    commitText();
  }
}

function createCanvas() {
  const source = sourceImage.value;
  if (!source?.naturalWidth || !paintCanvas.value) throw new Error("图片尚未加载完成");
  const canvas = document.createElement("canvas");
  canvas.width = source.naturalWidth;
  canvas.height = source.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建绘画画布");
  return { canvas, context };
}

function toFile(canvas: HTMLCanvasElement) {
  return new Promise<File>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(new File([blob], "image.png", { type: "image/png" })) : reject(new Error("图片编码失败")), "image/png"));
}

async function saveMark() {
  if (busy.value) return;
  commitText();
  if (!hasDrawing.value) return;
  if (!nodeTypes?.value?.["remote-imageNode"]) return void ElMessage.error("请先启用图片节点插件");
  const controller = operation = new AbortController();
  busy.value = true;
  const id = crypto.randomUUID();
  let workspace: ReturnType<typeof files.getWorkspaceFiles> | undefined;
  let committed = false;
  try {
    workspace = files.getWorkspaceFiles();
    const { canvas, context } = createCanvas();
    context.drawImage(sourceImage.value!, 0, 0);
    context.drawImage(paintCanvas.value!, 0, 0);
    const file = await toFile(canvas);
    canvas.width = canvas.height = 0;
    controller.signal.throwIfAborted();
    const path = await uploadNodeFile(workspace, id, file);
    controller.signal.throwIfAborted();
    if (findNode(node.id) !== node || !nodeTypes?.value?.["remote-imageNode"]) throw new Error("画布节点已变化，请重新保存");
    const x = node.computedPosition.x + node.dimensions.width + 80;
    let y = node.computedPosition.y;
    for (const other of [...getNodes.value].sort((left, right) => left.computedPosition.y - right.computedPosition.y)) {
      if (other.computedPosition.x < x + node.dimensions.width && other.computedPosition.x + other.dimensions.width > x && other.computedPosition.y < y + node.dimensions.height && other.computedPosition.y + other.dimensions.height > y) y = other.computedPosition.y + other.dimensions.height + 40;
    }
    await batchHistory(async () => {
      controller.signal.throwIfAborted();
      addNodes([{ id, type: "remote-imageNode", position: { x, y }, data: { label: `${node.data.label || "图片"} - 标记`, outputs: { image: { dataType: "IMAGE", value: { url: path, mimeType: "image/png" } } } } }]);
      addEdges([{ id: crypto.randomUUID(), source: node.id, sourceHandle: "image", target: id, targetHandle: "in" }]);
      committed = true;
    });
    cancel();
  } catch (error) {
    if (!controller.signal.aborted) showNodeError(error, "标记保存失败");
  } finally {
    if (!committed && workspace) await workspace.remove(`assets/${id}`, true).catch(error => {
      if (error?.response?.data?.data?.code !== "ENOENT") showNodeError(error, "标记临时文件清理失败");
    });
    operation = undefined;
    busy.value = false;
  }
}

async function createInpaint(input: InpaintDraftInput, signal: AbortSignal) {
  if (busy.value || mode.value !== "inpaint") throw new Error("请先进入局部重绘");
  if (!input.prompt.trim()) throw new Error("请输入重绘提示词");
  if (!nodeTypes?.value?.["remote-imageGenerationNode"]) throw new Error("请先启用图片生成节点插件");
  const layer = paintCanvas.value;
  if (!layer || !layer.getContext("2d")?.getImageData(0, 0, layer.width, layer.height).data.some((value, index) => index % 4 === 3 && value)) throw new Error("请先涂抹需要重绘的区域");
  const workspace = files.getWorkspaceFiles();
  const controller = operation = new AbortController();
  const requestSignal = AbortSignal.any([signal, controller.signal]);
  const nodeId = crypto.randomUUID();
  busy.value = true;
  let committed = false;
  let canvas: HTMLCanvasElement | undefined;
  try {
    requestSignal.throwIfAborted();
    const drawing = createCanvas();
    canvas = drawing.canvas;
    const context = drawing.context;
    context.drawImage(sourceImage.value!, 0, 0);
    const original = await uploadNodeFile(workspace, nodeId, await toFile(canvas));
    requestSignal.throwIfAborted();
    context.globalAlpha = 0.55;
    context.drawImage(layer, 0, 0);
    context.globalAlpha = 1;
    const guide = await uploadNodeFile(workspace, nodeId, await toFile(canvas));
    requestSignal.throwIfAborted();
    const mask = await uploadNodeFile(workspace, nodeId, await toFile(layer));
    requestSignal.throwIfAborted();
    // ACT: 编辑素材放入子目录，避免混入只扫描节点目录顶层的生成历史。
    const directory = `assets/${nodeId}/inpaint`;
    await workspace.mkdir(directory).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
      if (error.response?.data?.data?.code !== "EEXIST") throw error;
    });
    const paths = [original, guide, mask].map(path => `${directory}/${path.split("/").at(-1)}`);
    for (const [index, path] of [original, guide, mask].entries()) {
      requestSignal.throwIfAborted();
      await workspace.rename(path, paths[index]!);
    }
    const result = await createVariation({
      label: translate("涂抹重画"), nodeId, prompt: buildInpaintPrompt(input.prompt),
      model: typeof node.data.model === "string" ? node.data.model : "",
      size: typeof node.data.size === "string" ? node.data.size : "",
      ratio: typeof node.data.ratio === "string" ? node.data.ratio : "16:9",
      inpaint: { source: node.data.outputs?.image?.value?.url ?? "", original: paths[0]!, guide: paths[1]!, mask: paths[2]!, images: input.images ?? [] },
    }, requestSignal);
    committed = true;
    cancel();
    return result;
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    if (!committed) await workspace.remove(`assets/${nodeId}`, true).catch(error => {
      if (error?.response?.data?.data?.code !== "ENOENT") showNodeError(error, "重绘临时文件清理失败");
    });
    operation = undefined;
    busy.value = false;
  }
}

async function loadDrawableImage(signal?: AbortSignal): Promise<HTMLImageElement> {
  signal?.throwIfAborted();
  const current = sourceImage.value;
  if (current?.complete && current.naturalWidth > 0 && current.naturalHeight > 0) return current;
  const src = previewSrc.value || props.src;
  if (!src) throw new Error("当前节点没有可编辑的图片");
  const image = new Image();
  image.src = src;
  await image.decode();
  signal?.throwIfAborted();
  if (!image.naturalWidth || !image.naturalHeight) throw new Error("图片尚未加载完成");
  return image;
}

function scaleCoord(value: number, extent: number, normalized: boolean) {
  return normalized ? value * extent : value;
}

function isRegionNormalized(region: ProgrammaticInpaintRegion, normalized?: boolean) {
  if (normalized !== undefined) return normalized;
  if (region.type === "rect") return [region.x, region.y, region.width, region.height].every(v => v >= 0 && v <= 1);
  if (region.type === "circle") return [region.cx, region.cy, region.radius].every(v => v >= 0 && v <= 1);
  return region.points.every(point => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1);
}

function drawInpaintRegions(context: CanvasRenderingContext2D, width: number, height: number, regions: ProgrammaticInpaintRegion[], normalized?: boolean) {
  context.fillStyle = context.strokeStyle = "#ff4545";
  context.lineCap = context.lineJoin = "round";
  const shortSide = Math.min(width, height);
  for (const region of regions) {
    const useNorm = isRegionNormalized(region, normalized);
    if (region.type === "rect") {
      const x = scaleCoord(region.x, width, useNorm);
      const y = scaleCoord(region.y, height, useNorm);
      const w = scaleCoord(region.width, width, useNorm);
      const h = scaleCoord(region.height, height, useNorm);
      context.fillRect(x, y, w, h);
    } else if (region.type === "circle") {
      const cx = scaleCoord(region.cx, width, useNorm);
      const cy = scaleCoord(region.cy, height, useNorm);
      const r = scaleCoord(region.radius, shortSide, useNorm);
      context.beginPath();
      context.arc(cx, cy, Math.max(1, r), 0, Math.PI * 2);
      context.fill();
    } else if (region.type === "polygon") {
      if (region.points.length < 3) continue;
      context.beginPath();
      region.points.forEach((point, index) => {
        const px = scaleCoord(point.x, width, useNorm);
        const py = scaleCoord(point.y, height, useNorm);
        if (index === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      });
      context.closePath();
      context.fill();
    } else if (region.type === "brush") {
      if (!region.points.length) continue;
      const strokeWidth = region.size !== undefined ? (region.size <= 1 && useNorm ? region.size * shortSide : region.size) : Math.max(12, Math.round(shortSide * 0.04));
      context.lineWidth = strokeWidth;
      if (region.points.length === 1) {
        const p = region.points[0]!;
        context.beginPath();
        context.arc(scaleCoord(p.x, width, useNorm), scaleCoord(p.y, height, useNorm), strokeWidth / 2, 0, Math.PI * 2);
        context.fill();
      } else {
        context.beginPath();
        region.points.forEach((point, index) => {
          const px = scaleCoord(point.x, width, useNorm);
          const py = scaleCoord(point.y, height, useNorm);
          if (index === 0) context.moveTo(px, py);
          else context.lineTo(px, py);
        });
        context.stroke();
      }
    }
  }
}

function isAnnotationNormalized(item: ProgrammaticAnnotationItem, normalized?: boolean) {
  if (normalized !== undefined) return normalized;
  if (item.tool === "rect" || item.tool === "rectangle") return [item.x, item.y, item.width, item.height].every(v => v >= 0 && v <= 1);
  if (item.tool === "circle") return [item.cx, item.cy, item.radius].every(v => v >= 0 && v <= 1);
  if (item.tool === "line" || item.tool === "arrow") return [item.x1, item.y1, item.x2, item.y2].every(v => v >= 0 && v <= 1);
  if (item.tool === "text") return item.x >= 0 && item.x <= 1 && item.y >= 0 && item.y <= 1;
  if (item.tool === "brush") return item.points.every(point => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1);
  return false;
}

function drawAnnotations(context: CanvasRenderingContext2D, width: number, height: number, items: ProgrammaticAnnotationItem[], normalized?: boolean) {
  const shortSide = Math.min(width, height);
  const defaultLineWidth = Math.max(3, Math.round(shortSide * 0.006));
  const defaultFontSize = Math.max(20, Math.round(shortSide * 0.036));
  for (const item of items) {
    const useNorm = isAnnotationNormalized(item, normalized);
    const strokeColor = item.color || "#ff4545";
    context.globalCompositeOperation = "source-over";
    context.fillStyle = context.strokeStyle = strokeColor;
    if (item.tool === "rect" || item.tool === "rectangle") {
      context.lineWidth = item.lineWidth ?? defaultLineWidth;
      context.lineJoin = "miter";
      context.strokeRect(
        scaleCoord(item.x, width, useNorm),
        scaleCoord(item.y, height, useNorm),
        scaleCoord(item.width, width, useNorm),
        scaleCoord(item.height, height, useNorm),
      );
    } else if (item.tool === "circle") {
      context.lineWidth = item.lineWidth ?? defaultLineWidth;
      context.beginPath();
      context.arc(
        scaleCoord(item.cx, width, useNorm),
        scaleCoord(item.cy, height, useNorm),
        Math.max(1, scaleCoord(item.radius, shortSide, useNorm)),
        0,
        Math.PI * 2,
      );
      context.stroke();
    } else if (item.tool === "line" || item.tool === "arrow") {
      const x1 = scaleCoord(item.x1, width, useNorm);
      const y1 = scaleCoord(item.y1, height, useNorm);
      const x2 = scaleCoord(item.x2, width, useNorm);
      const y2 = scaleCoord(item.y2, height, useNorm);
      const lineWidth = item.lineWidth ?? defaultLineWidth;
      context.lineWidth = lineWidth;
      context.lineCap = context.lineJoin = "round";
      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.stroke();
      if (item.tool === "arrow") {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const headLength = Math.max(12, lineWidth * 4);
        context.beginPath();
        context.moveTo(x2, y2);
        context.lineTo(x2 - headLength * Math.cos(angle - Math.PI / 6), y2 - headLength * Math.sin(angle - Math.PI / 6));
        context.lineTo(x2 - headLength * Math.cos(angle + Math.PI / 6), y2 - headLength * Math.sin(angle + Math.PI / 6));
        context.closePath();
        context.fill();
      }
    } else if (item.tool === "brush") {
      if (!item.points.length) continue;
      const lineWidth = item.lineWidth ?? defaultLineWidth;
      context.lineWidth = lineWidth;
      context.lineCap = context.lineJoin = "round";
      if (item.points.length === 1) {
        const p = item.points[0]!;
        context.beginPath();
        context.arc(scaleCoord(p.x, width, useNorm), scaleCoord(p.y, height, useNorm), lineWidth / 2, 0, Math.PI * 2);
        context.fill();
      } else {
        context.beginPath();
        item.points.forEach((point, index) => {
          const px = scaleCoord(point.x, width, useNorm);
          const py = scaleCoord(point.y, height, useNorm);
          if (index === 0) context.moveTo(px, py);
          else context.lineTo(px, py);
        });
        context.stroke();
      }
    } else if (item.tool === "text") {
      const size = item.fontSize ?? defaultFontSize;
      const x = scaleCoord(item.x, width, useNorm);
      const y = scaleCoord(item.y, height, useNorm);
      context.font = `${size}px "HarmonyOS Sans", "HarmonyOS Sans SC", sans-serif`;
      context.textBaseline = "top";
      item.text.split("\n").forEach((line, index) => context.fillText(line, x, y + index * size * 1.25));
    }
  }
}

async function inpaintProgrammatic(options: {
  prompt: string;
  regions: ProgrammaticInpaintRegion[];
  normalized?: boolean;
  images?: NodeImageRequest["images"];
  providerId?: string;
  modelId?: string;
  size?: string;
  ratio?: string;
  autoGenerate?: boolean;
  signal?: AbortSignal;
}) {
  options.signal?.throwIfAborted();
  if (props.disabled) throw new Error("当前节点不可用");
  if (busy.value) throw new Error("图片编辑进行中，请稍后重试");
  if (!options.prompt.trim()) throw new Error("请输入局部重绘提示词");
  if (!options.regions.length) throw new Error("请至少指定一个重绘区域");
  if (!nodeTypes?.value?.["remote-imageGenerationNode"]) throw new Error("请先启用图片生成节点插件");
  const workspace = files.getWorkspaceFiles();
  const controller = operation = new AbortController();
  const requestSignal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const nodeId = crypto.randomUUID();
  busy.value = true;
  let committed = false;
  let baseCanvas: HTMLCanvasElement | undefined;
  let maskCanvas: HTMLCanvasElement | undefined;
  try {
    const source = await loadDrawableImage(requestSignal);
    baseCanvas = document.createElement("canvas");
    maskCanvas = document.createElement("canvas");
    baseCanvas.width = maskCanvas.width = source.naturalWidth;
    baseCanvas.height = maskCanvas.height = source.naturalHeight;
    const baseCtx = baseCanvas.getContext("2d");
    const maskCtx = maskCanvas.getContext("2d");
    if (!baseCtx || !maskCtx) throw new Error("无法创建离屏绘画画布");
    drawInpaintRegions(maskCtx, maskCanvas.width, maskCanvas.height, options.regions, options.normalized);
    if (!maskCtx.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data.some((value, index) => index % 4 === 3 && value)) {
      throw new Error("指定的重绘区域为空，请检查坐标参数");
    }
    baseCtx.drawImage(source, 0, 0);
    const original = await uploadNodeFile(workspace, nodeId, await toFile(baseCanvas));
    requestSignal.throwIfAborted();
    baseCtx.globalAlpha = 0.55;
    baseCtx.drawImage(maskCanvas, 0, 0);
    baseCtx.globalAlpha = 1;
    const guide = await uploadNodeFile(workspace, nodeId, await toFile(baseCanvas));
    requestSignal.throwIfAborted();
    const mask = await uploadNodeFile(workspace, nodeId, await toFile(maskCanvas));
    requestSignal.throwIfAborted();
    const directory = `assets/${nodeId}/inpaint`;
    await workspace.mkdir(directory).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
      if (error.response?.data?.data?.code !== "EEXIST") throw error;
    });
    const paths = [original, guide, mask].map(path => `${directory}/${path.split("/").at(-1)}`);
    for (const [index, path] of [original, guide, mask].entries()) {
      requestSignal.throwIfAborted();
      await workspace.rename(path, paths[index]!);
    }
    let modelKey = typeof node.data.model === "string" ? node.data.model : "";
    let size = options.size ?? (typeof node.data.size === "string" ? node.data.size : "");
    let ratio = options.ratio ?? (typeof node.data.ratio === "string" ? node.data.ratio : "");
    const imageModels = (await ai.getMediaModels(requestSignal)).filter(item => item.type === "image");
    requestSignal.throwIfAborted();
    const chosen = options.modelId
      ? findNodeModel(imageModels, { providerId: options.providerId ?? "", modelId: options.modelId })
      : (findNodeModel(imageModels, modelKey) ?? imageModels[0]);
    if (options.modelId && !chosen) throw new Error("指定的图片模型不可用");
    if (chosen) {
      modelKey = getNodeModelKey(chosen);
      const sizes = chosen.imageSizes?.length ? chosen.imageSizes : (chosen.supportsGridUpscale ? ["1K"] : ["2K"]);
      const ratios = chosen.imageRatios?.length ? chosen.imageRatios : ["16:9"];
      if (!size || !sizes.includes(size)) size = sizes[0]!;
      if (!ratio || !ratios.includes(ratio)) {
        const aspect = source.naturalWidth / source.naturalHeight;
        const numeric = ratios.map(value => ({ value, number: value.split(":").map(Number).reduce((w, h) => w / h) })).filter(item => Number.isFinite(item.number) && item.number > 0);
        ratio = numeric.length ? numeric.sort((a, b) => Math.abs(Math.log(a.number / aspect)) - Math.abs(Math.log(b.number / aspect)))[0]!.value : ratios[0]!;
      }
    }
    const result = await createVariation({
      label: translate("涂抹重画"),
      nodeId,
      prompt: buildInpaintPrompt(options.prompt),
      model: modelKey,
      size: size || "2K",
      ratio: ratio || "16:9",
      inpaint: { source: node.data.outputs?.image?.value?.url ?? "", original: paths[0]!, guide: paths[1]!, mask: paths[2]!, images: options.images ?? [] },
    }, requestSignal);
    committed = true;
    const shouldGenerate = options.autoGenerate !== false;
    if (shouldGenerate) {
      const createdNode = findNode(result.nodeId);
      const waitTool = async (toolName: string) => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          for (const _entry of getNodeTools().list([result.nodeId], [toolName])) return;
          requestSignal.throwIfAborted();
          await new Promise<void>(resolve => setTimeout(resolve, 40));
        }
      };
      await waitTool("node:getConfig");
      await getNodeTools().call({ nodeId: result.nodeId, name: "node:getConfig", args: {} }, requestSignal);
      if (!createdNode || findNode(result.nodeId) !== createdNode || !getEdges.value.some(edge => edge.id === result.edgeId && edge.source === node.id && edge.sourceHandle === "image" && edge.target === result.nodeId && edge.targetHandle === "in")) {
        throw new Error("重绘节点或原图连接已变化，请在新节点中检查后生成");
      }
      await waitTool("node:generateImage");
      await getNodeTools().call({ nodeId: result.nodeId, name: "node:generateImage", args: {} }, requestSignal);
    }
    return { ...result, status: shouldGenerate ? "generating" : "created" };
  } finally {
    if (baseCanvas) baseCanvas.width = baseCanvas.height = 0;
    if (maskCanvas) maskCanvas.width = maskCanvas.height = 0;
    if (!committed) await workspace.remove(`assets/${nodeId}`, true).catch(error => {
      if (error?.response?.data?.data?.code !== "ENOENT") showNodeError(error, "重绘临时文件清理失败");
    });
    operation = undefined;
    busy.value = false;
  }
}

async function annotateProgrammatic(options: {
  items: ProgrammaticAnnotationItem[];
  normalized?: boolean;
  label?: string;
  signal?: AbortSignal;
}) {
  options.signal?.throwIfAborted();
  if (props.disabled) throw new Error("当前节点不可用");
  if (busy.value) throw new Error("图片编辑进行中，请稍后重试");
  if (!options.items.length) throw new Error("请至少提供一个标注元素");
  if (!nodeTypes?.value?.["remote-imageNode"]) throw new Error("请先启用图片节点插件");
  const controller = operation = new AbortController();
  const requestSignal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  busy.value = true;
  const id = crypto.randomUUID();
  const edgeId = crypto.randomUUID();
  let workspace: ReturnType<typeof files.getWorkspaceFiles> | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let committed = false;
  try {
    workspace = files.getWorkspaceFiles();
    const source = await loadDrawableImage(requestSignal);
    canvas = document.createElement("canvas");
    canvas.width = source.naturalWidth;
    canvas.height = source.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建离屏绘画画布");
    context.drawImage(source, 0, 0);
    drawAnnotations(context, canvas.width, canvas.height, options.items, options.normalized);
    const file = await toFile(canvas);
    requestSignal.throwIfAborted();
    const path = await uploadNodeFile(workspace, id, file);
    requestSignal.throwIfAborted();
    if (findNode(node.id) !== node || !nodeTypes?.value?.["remote-imageNode"]) throw new Error("画布节点已变化，请重新保存");
    const nodeWidth = node.dimensions.width || 320;
    const nodeHeight = node.dimensions.height || 300;
    const x = node.computedPosition.x + nodeWidth + 80;
    let y = node.computedPosition.y;
    for (const other of [...getNodes.value].sort((left, right) => left.computedPosition.y - right.computedPosition.y)) {
      const otherWidth = other.dimensions.width || 320;
      const otherHeight = other.dimensions.height || 300;
      if (other.computedPosition.x < x + nodeWidth && other.computedPosition.x + otherWidth > x && other.computedPosition.y < y + nodeHeight && other.computedPosition.y + otherHeight > y) {
        y = other.computedPosition.y + otherHeight + 40;
      }
    }
    const label = options.label?.trim() || `${node.data.label || "图片"} - 标记`;
    await batchHistory(async () => {
      requestSignal.throwIfAborted();
      addNodes([{ id, type: "remote-imageNode", position: { x, y }, data: { label, outputs: { image: { dataType: "IMAGE", value: { url: path, mimeType: "image/png" } } } } }]);
      addEdges([{ id: edgeId, source: node.id, sourceHandle: "image", target: id, targetHandle: "in" }]);
      committed = true;
    });
    return { nodeId: id, edgeId, label, url: path, mimeType: "image/png" };
  } finally {
    if (canvas) canvas.width = canvas.height = 0;
    if (!committed && workspace) await workspace.remove(`assets/${id}`, true).catch(error => {
      if (error?.response?.data?.data?.code !== "ENOENT") showNodeError(error, "标记临时文件清理失败");
    });
    operation = undefined;
    busy.value = false;
  }
}

defineExpose({ mode, busy, start, cancel, createInpaint, inpaintProgrammatic, annotateProgrammatic, previewSrc, preparingPreview, previewError });
</script>

<style scoped lang="scss">
.imageEditor {
  position: relative;
  width: 100%;
  display: grid;
  place-items: center;

  &.previewUnavailable { min-height: 144px; }
  .previewStatus {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    padding: 16px;
    background: var(--el-fill-color-darker);
    color: var(--el-text-color-secondary);
    font-size: 12px;
    text-align: center;
    overflow: auto;
  }

  .nodeSkeleton.resized & {
    height: 100%;
    container-type: size;

    img,
    .paintCanvas {
      width: min(100cqw, calc(100cqh * var(--imageRatio)));
      height: min(100cqh, calc(100cqw / var(--imageRatio)));
      max-width: none;
      max-height: none;
    }
  }

  img { display: block; width: 100%; max-height: 240px; object-fit: contain; border-radius: var(--el-border-radius-base); }
  .paintCanvas { position: absolute; max-width: 100%; max-height: 100%; height: 100%; touch-action: none; cursor: crosshair; }
  .paintCanvas.inpaint { opacity: 0.55; }
  .textInput { position: absolute; z-index: 1; box-sizing: border-box; padding: 0; border: 1px dashed currentColor; outline: none; resize: none; overflow: hidden; background: rgb(255 255 255 / 85%); font-family: var(--el-font-family, "HarmonyOS Sans", sans-serif); line-height: 1.25; }
}
.paintToolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--el-border-radius-base);
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-primary);
  box-shadow: var(--el-box-shadow-light);
  white-space: nowrap;

  .el-button { margin: 0; padding: 0 8px; min-width: 32px; }
  .exitButton { margin-right: 4px; }
  .saveButton { margin-left: 8px; padding: 0 12px; }
  .brushColor { width: 26px; height: 26px; padding: 2px; border: 1px solid var(--el-border-color); border-radius: 5px; background: transparent; cursor: pointer; }
  .brushSize { display: flex; align-items: center; gap: 6px; padding: 0 8px; font-size: 12px; input { width: 70px; accent-color: var(--el-color-primary); } span { min-width: 18px; } }
}
</style>
