<template>
  <nodeSkeleton
    v-bind="nodeProps"
    :titleDetail="resolution"
    :processing="nodeProcessing"
    v-model:bottomVisible="node.selected"
    :topVisible="node.selected"
    topWidth="max-content"
    :downloadUrl="previewUrl"
    :downloadName="outputFile?.url.split(/[\\/]/).at(-1)"
    @fullscreen="previewVisible = true"
    :bottomWidth="660"
    :mediaAspect="previewUrl || inpaintGuideUrl ? imageAspect : 0">
    <template v-if="editor?.mode" #top><div ref="paintToolbar" /></template>
    <template #topActions>
      <el-button class="panoramaButton" :icon="IconPanoramaHorizontal" :disabled="toolDialog?.busy || generating || deleting || uploading || editor?.busy || lighting?.generating || multiAngle?.generating || gridSplit?.splitting || panorama?.busy || !previewUrl" text title="全景图" aria-label="全景图" @click.stop="panorama?.open($event)">全景图<icon-chevron-down class="menuChevron" :size="14" /></el-button>
      <el-button :icon="IconBrush" :disabled="toolDialog?.busy || generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy || !previewUrl || gridSplit?.splitting" text title="涂抹重画" aria-label="涂抹重画" @click.stop="startEditor('inpaint')">涂抹重画</el-button>
      <el-button :icon="IconSun" :disabled="toolDialog?.busy || generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy || !previewUrl || gridSplit?.splitting" text title="调整光线" aria-label="调整光线" @click.stop="openLighting">调整光线</el-button>
      <el-button :icon="IconCameraRotate" :disabled="toolDialog?.busy || generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy || !previewUrl || gridSplit?.splitting" text title="更换视角" aria-label="更换视角" @click.stop="openMultiAngle">更换视角</el-button>
      <el-button :icon="IconLayoutGrid" :disabled="toolDialog?.busy || generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy || !previewUrl" :loading="gridSplit?.splitting" text title="分格切图" aria-label="分格切图" @click.stop="gridSplit?.open($event)">分格切图</el-button>
      <mediaHistory ref="history" mediaType="image" :current="outputFile" :disabled="toolDialog?.busy || generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy" @select="outputs.image = { dataType: 'IMAGE', value: $event }" />
      <el-button :icon="IconTransfer" :loading="uploading" :disabled="toolDialog?.busy || generating || deleting || lighting?.generating || multiAngle?.generating || panorama?.busy" text title="替换图片" aria-label="替换图片" @click.stop="toolMenu?.replaceSource('替换图片')">替换图片</el-button>
      <mediaToolMenu ref="toolMenu" :tools="imageTools" :source="outputFile" sourceKind="image" :importSource="setImageFile" :disabled="toolsDisabled || toolDialog?.busy" @select="openTool($event)" />
    </template>
    <mediaNodePreview v-model:resolution="resolution" :src="previewUrl || inpaintGuideUrl" class="imageContent nopan">
      <template v-if="previewUrl">
        <imageEditor
          ref="editor"
          :src="previewUrl"
          :toolbarTarget="paintToolbar"
          :disabled="generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy"
          alt="生成图片"
          @load="resizeImage"
          @error="showNodeError('无法预览该图片', '图片预览失败')" />
        <div
          v-if="showMidjourneyGridOverlay"
          class="midjourneyGridOverlay"
          role="group"
          aria-label="四宫格选图放大">
          <div
            v-for="quadrant in midjourneyQuadrants"
            :key="quadrant"
            class="gridQuadrant"
            :class="{ upscaled: isQuadrantUpscaled(quadrant) }">
            <span class="quadrantIndex" aria-hidden="true">{{ quadrant }}</span>
            <span v-if="isQuadrantUpscaled(quadrant)" class="quadrantUpscaledTag">已放大</span>
            <button
              type="button"
              class="quadrantButton nodrag nopan"
              :aria-label="`选图放大第 ${quadrant} 张至 4K${isQuadrantUpscaled(quadrant) ? '（已放大）' : ''}`"
              @pointerdown.stop
              @mousedown.stop
              @dblclick.stop
              @click.stop="upscaleMidjourneyQuadrant(quadrant).catch(error => showNodeError(error, '选图放大 4K 失败'))">
              <icon-sparkles :size="13" aria-hidden="true" />
              <span>选图放大 4K</span>
            </button>
          </div>
        </div>
      </template>
      <div v-else-if="inpaintGuideUrl" class="inpaintGuide">
        <img :src="inpaintGuideUrl" alt="局部重绘标注图" draggable="false" @load="resizeImage" @error="showNodeError('无法读取重绘标注图', '重绘标注读取失败')" />
        <span>红色标注为重绘区域</span>
      </div>
      <div v-else class="imageEmpty" role="img" aria-label="暂无生成图片">
        <icon-photo-ai :size="48" stroke="1.25" aria-hidden="true" />
      </div>
    </mediaNodePreview>
    <template v-if="editor?.mode !== 'mark'" #bottom>
      <div v-if="lightingVisible" ref="lightingTarget" />
      <div v-else-if="multiAngleVisible" ref="multiAngleTarget" />
      <el-card v-else class="promptCard" shadow="never" :bodyStyle="{ padding: '14px 16px 12px' }">
        <div v-if="activeMidjourneyGrid && !editor?.mode" class="midjourneyUpscaleBar nodrag nopan" @pointerdown.stop @mousedown.stop>
          <div class="upscaleInfo">
            <span class="gridBadge">四宫格 1K</span>
            <span class="upscaleLabel">选图放大 (4K)：</span>
            <span v-if="activeGridExpiresLabel" class="gridExpires">有效期至 {{ activeGridExpiresLabel }}</span>
          </div>
          <div class="upscaleButtons" role="group" aria-label="选择象限放大至 4K">
            <el-button
              v-for="quadrant in midjourneyQuadrants"
              :key="quadrant"
              class="upscaleIndexButton"
              :type="isQuadrantUpscaled(quadrant) ? 'success' : 'primary'"
              :plain="isQuadrantUpscaled(quadrant)"
              size="small"
              :disabled="generating || pendingRecovery || deleting || uploading || toolDialog?.busy || lighting?.generating || multiAngle?.generating || panorama?.busy || gridSplit?.splitting"
              :title="isQuadrantUpscaled(quadrant) ? `重新放大第 ${quadrant} 张至 4K` : `选图放大第 ${quadrant} 张至 4K`"
              :aria-label="`选图放大第 ${quadrant} 张至 4K${isQuadrantUpscaled(quadrant) ? '（已放大）' : ''}`"
              @click="upscaleMidjourneyQuadrant(quadrant).catch(error => showNodeError(error, '选图放大 4K 失败'))">
              {{ quadrant }}
            </el-button>
          </div>
        </div>
        <el-button v-if="inpaintGuideUrl && editor?.mode !== 'inpaint'" class="inpaintInfo" text :icon="IconBrush" @click="inpaintPreviewVisible = true">查看重绘标注</el-button>
        <referenceItem
          v-if="refList.length"
          v-model="refList"
          @preview="setReferencePreview"
          @remove="removeReference" />
        <promptInput v-if="editor?.mode === 'inpaint'" v-model="data.inpaintPromptModel" v-model:text="data.inpaintPrompt" :references="referenceMentions" :materials="materialMentions" :selectMaterial="selectMaterialReference" :selectAsset="selectAssetReference" expandable />
        <promptInput v-else v-model="data.promptModel" v-model:text="data.prompt" :references="referenceMentions" :materials="materialMentions" :selectMaterial="selectMaterialReference" :selectAsset="selectAssetReference" expandable />
        <div class="promptFooter">
          <modelSelect
            v-if="editor?.mode !== 'inpaint'"
            :empty="!models.length"
            :modelValue="selectedModel ? data.model : ''"
            class="modelSelect"
            filterable
            :loading="modelsLoading"
            :disabled="generating || deleting"
            placeholder="选择模型"
            aria-label="生成模型"
            noDataText="暂无可用图片模型，请先登录账号"
            placement="top-start"
            @update:modelValue="selectModel"
            @visibleChange="(visible: boolean) => visible && loadModels(true).catch((error) => showNodeError(error, '模型读取失败'))">
            <template v-if="!selectedModel" #prefix><icon-sparkles :size="17" /></template>
            <template #label="{ label }"><modelLabel :label="label" :providerId="selectedModel?.providerId" :modelId="selectedModel?.modelId" /></template>
            <el-option-group v-for="provider in modelGroups" :key="provider.id" :label="provider.label">
              <el-option
                v-for="item in provider.models"
                :key="item.modelId"
                :label="item.label"
                :value="getNodeModelKey(item)">
                <modelLabel :label="item.label" :providerId="item.providerId" :modelId="item.modelId" />
              </el-option>
            </el-option-group>
          </modelSelect>
          <imageGenerationSettings
            v-if="editor?.mode !== 'inpaint'"
            v-model:size="data.size"
            v-model:ratio="data.ratio"
            v-model:other="data.other"
            :model="selectedModel"
            :sizes="sizeOptions"
            :ratios="ratioOptions"
            :disabled="generating || deleting || !selectedModel" />
          <el-button v-if="editor?.mode === 'inpaint'" class="confirmButton" type="primary" :icon="IconCheck" :loading="editor.busy" :disabled="deleting || uploading || !generationPrompt" @click="confirmInpaint().catch(error => showNodeError(error, '重绘节点创建失败'))">确认</el-button>
          <div v-else class="generationActions">
            <mediaPrice v-if="priceInput" :quote="mediaQuote" />
            <el-button
              class="sendButton"
              :icon="running ? IconPlayerStop : IconArrowUp"
              :disabled="costBlocked || toolDialog?.busy || cancelling || deleting || uploading || (!generating && (editor?.busy || (!pendingRecovery && ((!generationPrompt && !isLayerDecompose) || !selectedModel))))"
              :title="running ? '停止生成' : pendingRecovery ? '复查任务' : '生成图片'"
              :aria-label="running ? '停止生成' : pendingRecovery ? '复查任务' : '生成图片'"
              @click="running ? generationState.cancel().catch(error => showNodeError(error, '停止生成失败')) : startGeneration().catch((error) => showNodeError(error, '图片生成失败'))" />
          </div>
        </div>
      </el-card>
    </template>
  </nodeSkeleton>
  <mediaToolDialog ref="toolDialog" :file="outputFile" :src="imagePreviewUrl" :disabled="toolsDisabled" :run="runImageTool" />
  <imageLighting v-if="lightingVisible" ref="lighting" :src="imagePreviewUrl" :source="outputFile" :target="lightingTarget" :disabled="generating || deleting || uploading || gridSplit?.splitting" @close="lightingVisible = false" />
  <imageMultiAngle v-if="multiAngleVisible" ref="multiAngle" :src="imagePreviewUrl" :source="outputFile" :target="multiAngleTarget" :disabled="generating || deleting || uploading || gridSplit?.splitting" @close="multiAngleVisible = false" />
  <imagePanorama ref="panorama" :src="imagePreviewUrl" :source="outputFile" :disabled="generating || deleting || uploading || editor?.busy || lighting?.generating || multiAngle?.generating || gridSplit?.splitting" @open="openPanorama" />
  <imageGridSplit ref="gridSplit" :src="imagePreviewUrl" :disabled="generating || deleting || uploading || lighting?.generating || multiAngle?.generating || panorama?.busy" :active="node.selected && !toolDialog?.visible" />
  <el-image-viewer v-if="inpaintPreviewVisible && inpaintGuideUrl" :urlList="[inpaintGuideUrl]" teleported @close="inpaintPreviewVisible = false" />
  <el-image-viewer
    v-if="previewVisible && previewUrl"
    :urlList="[imagePreviewUrl]"
    teleported
    @close="previewVisible = false" />
</template>

<script setup lang="ts">
import mediaNodePreview from "@wauleflow/node-shared/mediaNodePreview";
import { computed, inject, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useVueFlow, type Node } from "@vue-flow/core";
import { ElButton, ElCard, ElMessage, ElOption, ElOptionGroup, ElImageViewer } from "element-plus";
import { IconCheck, IconPhotoAi, IconSparkles, IconArrowUp, IconPlayerStop, IconTransfer, IconLayoutGrid, IconBrush, IconSun, IconCameraRotate, IconPanoramaHorizontal, IconChevronDown } from "@tabler/icons-vue";
import { findNodeModel, getNodeModelIdentity, getNodeModelKey, nodeSkeleton, nodeTools, uploadNodeFile, useNode, useNodeModelMemory, useNodeModelSelection, z, type NodeMediaModel, type NodeImageRequest, type NodeHandle } from "@wauleflow/nodes-scaffold/runtime";
import { groupNodeModels } from "@wauleflow/node-shared/groupNodeModels";
import { getMediaMimeType } from "@wauleflow/node-shared/mediaTypes";
import mediaToolMenu from "@wauleflow/node-shared/mediaToolMenu";
import mediaToolDialog from "@wauleflow/node-shared/mediaToolDialog";
import type { MediaToolSelection } from "@wauleflow/node-shared/mediaTools";
import { imageTools, runImageTool } from "@wauleflow/node-image/imageTools";
import modelLabel from "@wauleflow/node-shared/modelLabel";
import modelSelect from "@wauleflow/node-shared/modelSelect";
import { showNodeError } from "@wauleflow/node-shared/showNodeError";
import { useNodeGeneration } from "@wauleflow/node-shared/useNodeGeneration";
import { useNodeReferences } from "@wauleflow/node-shared/useNodeReferences";
import { getImageSizeOptions, getModelFormValues, useImageModelForm } from "@wauleflow/node-shared/useModelForm";
import promptInput from "@wauleflow/node-shared/promptInput";
import referenceItem from "@wauleflow/node-shared/referenceItem";
import mediaHistory from "@wauleflow/node-shared/mediaHistory";
import mediaPrice from "@wauleflow/node-shared/mediaPrice";
import { useMediaPrice } from "@wauleflow/node-shared/useMediaPrice";
import imageGridSplit from "@wauleflow/node-image/imageGridSplit";
import imageEditor from "@wauleflow/node-image/imageEditor";
import { buildInpaintRequest, useImageInpaint, type ImageInpaint } from "@wauleflow/node-image/imageInpaint";
import imageLighting from "@wauleflow/node-image/imageLighting";
import imagePanorama from "@wauleflow/node-image/imagePanorama";
import imageMultiAngle from "@wauleflow/node-image/imageMultiAngle";
import { registerImageNodeTools } from "@wauleflow/node-image/registerImageNodeTools";
import imageGenerationSettings from "@wauleflow/node-shared/imageGenerationSettings";

defineOptions({
  inheritAttrs: false,
  icon: IconPhotoAi,
  handles: [
    { id: "in", type: "target", dataType: ["IMAGE", "STRING"], label: "图片、文本输入" },
    { id: "image", type: "source", dataType: "IMAGE", label: "图片输出" },
  ] satisfies NodeHandle[],
});
const { id, node, nodeProps, nodeEvent, outputs, files, ai, updateNodeInternals } = useNode({
  label: "图片生成",
  onModelsChanged: () => void refreshProviderModels(),
});
const { addNodes, findNode, getNodes, nodeTypes } = useVueFlow();
const batchHistory = inject<(action: () => Promise<void>) => Promise<void>>("batchCanvasHistory", action => action());
type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;
type MidjourneyGridState = {
  fileUrl: string;
  taskId: string;
  providerId: string;
  modelId: string;
  expiresAt?: string;
  upscaledIndices: number[];
};
type MidjourneyUpscaleRecovery = {
  kind: "midjourneyUpscale";
  sourceTaskId: string;
  upscaleIndex: number;
};
type SavedMediaTaskMeta = {
  providerId?: string;
  modelId?: string;
  state?: string;
  applied?: boolean;
  recoveryData?: unknown;
  providerData?: {
    remoteTaskId?: string;
    midjourney?: {
      stage?: string;
      can_upscale?: boolean;
      grid_count?: number;
      upscaled_indices?: number[];
      expires_at?: string;
      source_task_id?: string;
      upscale_index?: number;
    };
  };
};
const midjourneyQuadrants = [1, 2, 3, 4] as const;
const data = computed(() => node.data as { prompt: string; promptModel: PromptModel; inpaintPrompt: string; inpaintPromptModel: PromptModel; model: string; size: string; ratio: string; other: Record<string, unknown>; inpaint?: ImageInpaint; midjourneyGrid?: MidjourneyGridState; mediaTask?: SavedMediaTaskMeta | SavedMediaTaskMeta[] });
data.value.prompt ??= "";
data.value.promptModel ??= [];
data.value.inpaintPrompt ??= "";
data.value.inpaintPromptModel ??= [];
data.value.model ??= "";
data.value.size ??= "";
data.value.ratio ??= "16:9";
data.value.other ??= {};
const { refList, referenceMentions, materialMentions, selectMaterialReference, selectAssetReference, setReferencePreview, removeReference } = useNodeReferences();
const models = shallowRef<NodeMediaModel[]>([]);
const modelsLoading = ref(false);
const uploading = ref(false);
const toolMenu = ref<InstanceType<typeof mediaToolMenu>>();
const toolDialog = ref<InstanceType<typeof mediaToolDialog>>();
const history = ref<InstanceType<typeof mediaHistory>>();
const toolsDisabled = computed(() => !!(generating.value || deleting.value || uploading.value || editor.value?.busy || lighting.value?.generating || multiAngle.value?.generating || gridSplit.value?.splitting || panorama.value?.busy));
const gridSplit = ref<InstanceType<typeof imageGridSplit>>();
const editor = ref<InstanceType<typeof imageEditor>>();
const generateInpaint = useImageInpaint((input, signal, recoveryData) => generationState.generate("image", input, signal, recoveryData));
const paintToolbar = ref<HTMLElement>();
const lighting = ref<InstanceType<typeof imageLighting>>();
const lightingTarget = ref<HTMLElement>();
const lightingVisible = ref(false);
const multiAngle = ref<InstanceType<typeof imageMultiAngle>>();
const multiAngleTarget = ref<HTMLElement>();
const multiAngleVisible = ref(false);
const panorama = ref<InstanceType<typeof imagePanorama>>();
let disposed = false;
const deleting = ref(false);
const previewVisible = ref(false);
const inpaintPreviewVisible = ref(false);
const imageAspect = ref(0);
const resolution = ref("");
let generationController: AbortController | undefined;
let generation: Promise<void> | undefined;
let modelsRequest: Promise<void> | undefined;
const selectedModel = useNodeModelSelection(models, computed({ get: () => data.value.model, set: value => { data.value.model = value; } }));
const modelMemory = useNodeModelMemory("image");
const { sizeOptions, ratioOptions } = useImageModelForm(data, selectedModel);
const modelGroups = computed(() => groupNodeModels(models.value));
const isLayerDecompose = computed(() => data.value.other?.layer === true && !data.value.inpaint);
const generationPrompt = computed(() =>
  [
    (editor.value?.mode === "inpaint" ? data.value.inpaintPrompt : data.value.prompt).trim(),
    ...refList.value.flatMap((item, index) => (item.dataType === "STRING" && item.value?.trim() ? [`参考 ${index + 1}：\n${item.value.trim()}`] : [])),
  ]
    .filter(Boolean)
    .join("\n\n")
);
const generationInput = computed<Omit<NodeImageRequest, "directory"> | undefined>(() => {
  const choice = selectedModel.value;
  if (!choice) return;
  const inpaint = data.value.inpaint;
  const references = refList.value.filter(item => !inpaint || item.dataType !== "IMAGE" || item.value?.url !== inpaint.source);
  const input = {
    ...getNodeModelIdentity(choice),
    prompt: generationPrompt.value,
    size: data.value.size,
    ratio: data.value.ratio,
    other: Object.keys(data.value.other).length ? { ...data.value.other } : undefined,
    outputDirectory: `assets/${id}`,
    images: references.flatMap(item => item.dataType === "IMAGE" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []),
  };
  if (inpaint) {
    let imageIndex = 3 + (inpaint.images?.length ?? 0);
    const mapping = refList.value.flatMap((item, index) => item.dataType === "IMAGE" && item.value
      ? [`参考 ${index + 1} / {{ref ${index + 1}}} 对应第 ${item.value.url === inpaint.source ? 1 : imageIndex++} 张图`] : []);
    if (mapping.length) input.prompt += `\n当前节点参考编号对应关系：${mapping.join("；")}。`;
  }
  return input;
});
const priceInput = computed(() => {
  const input = generationInput.value;
  const inpaint = data.value.inpaint;
  if (!input || inpaint && !Array.isArray(inpaint.images)) return;
  return inpaint ? buildInpaintRequest(input, inpaint) : input;
});
const mediaQuote = useMediaPrice(ai, "image", () => priceInput.value, () => selectedModel.value?.supportsPrice === true);
const generationState = useNodeGeneration(outputs, () => generationController?.abort(), {
  ai,
  models,
  quote: mediaQuote,
  async recover([results = []], [task], signal) {
    const rawRecovery = task?.recoveryData as (MidjourneyUpscaleRecovery | { input: NodeImageRequest; inpaint: ImageInpaint } | undefined);
    if (!rawRecovery || ("kind" in rawRecovery && rawRecovery.kind === "midjourneyUpscale")) {
      const imageResults = results.filter(result => result.mediaType === "image");
      if (imageResults[0]) {
        const fallbackUpscale = rawRecovery && "kind" in rawRecovery
          ? { sourceTaskId: rawRecovery.sourceTaskId, upscaleIndex: rawRecovery.upscaleIndex }
          : undefined;
        syncMidjourneyGridStateFromTask(task as SavedMediaTaskMeta | undefined, imageResults[0].path, task?.providerId, task?.modelId, fallbackUpscale);
      }
      if (imageResults.length > 1) {
        await spawnExtraImageNodes(imageResults.slice(1), data.value.other?.layer === true, signal);
      }
      return results;
    }
    const recovery = rawRecovery as { input: NodeImageRequest; inpaint: ImageInpaint };
    if (!recovery.input || !recovery.inpaint) throw new Error("局部重绘任务缺少恢复素材");
    return generateInpaint(recovery.input, recovery.inpaint, signal, results.filter(result => result.mediaType === "image"));
  },
});
const { generating, running, progress, costBlocked, pendingRecovery, cancelling } = generationState;
const activeUpscaleIndex = ref<number>();
watch(generating, value => { if (!value) activeUpscaleIndex.value = undefined; });
const activeMidjourneyUpscaleIndex = computed(() => {
  if (activeUpscaleIndex.value !== undefined) return activeUpscaleIndex.value;
  const savedTask = Array.isArray(data.value.mediaTask) ? data.value.mediaTask[0] : data.value.mediaTask;
  if (!savedTask || savedTask.applied || savedTask.state === "failed" || savedTask.state === "cancelled") return undefined;
  const recovery = savedTask.recoveryData as Partial<MidjourneyUpscaleRecovery> | undefined;
  return recovery?.kind === "midjourneyUpscale" && typeof recovery.upscaleIndex === "number" ? recovery.upscaleIndex : undefined;
});
const nodeProcessing = computed(() => {
  if (running.value) {
    const percent = progress.value !== undefined && progress.value > 0 ? ` ${progress.value}%` : "";
    const text = activeMidjourneyUpscaleIndex.value !== undefined
      ? (percent ? `正在选图放大至 4K${percent}` : "正在选图放大至 4K…")
      : (percent ? `生成中${percent}` : "生成中…");
    return {
      text,
      cancelling: cancelling.value,
      cancel: () => void generationState.cancel().catch(error => showNodeError(error, "停止生成失败")),
    };
  }
  return uploading.value;
});
watch(generating, value => { if (!value && !disposed && !deleting.value && !models.value.length) void loadModels().catch(error => showNodeError(error, "模型读取失败")); });
const outputFile = computed(() => outputs.value.image?.dataType === "IMAGE" ? outputs.value.image.value : undefined);
const activeMidjourneyGrid = computed(() => {
  const grid = data.value.midjourneyGrid;
  if (!grid || !grid.taskId || !grid.fileUrl) return undefined;
  if (outputFile.value?.url !== grid.fileUrl) return undefined;
  if (grid.expiresAt) {
    const exp = Date.parse(grid.expiresAt);
    if (Number.isFinite(exp) && Date.now() > exp) return undefined;
  }
  return grid;
});
const activeGridExpiresLabel = computed(() => {
  const raw = activeMidjourneyGrid.value?.expiresAt;
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
});
const inpaintGuideUrl = files.useFileUrl(
  () => data.value.inpaint?.guide ? { url: data.value.inpaint.guide, mimeType: "image/png" } : undefined,
  error => showNodeError(error, "重绘标注读取失败")
);
const previewUrl = files.useFileUrl(
  outputFile,
  (error) => showNodeError(error, "图片读取失败")
);
const imagePreviewUrl = computed(() => editor.value?.previewSrc || previewUrl.value);
const showMidjourneyGridOverlay = computed(() =>
  Boolean(
    activeMidjourneyGrid.value
    && previewUrl.value
    && !editor.value?.mode
    && !editor.value?.preparingPreview
    && !editor.value?.previewError
    && !generating.value
    && !pendingRecovery.value
    && !uploading.value
    && !deleting.value
    && !toolDialog.value?.busy
    && !lightingVisible.value
    && !multiAngleVisible.value
    && !panorama.value?.visible
    && !gridSplit.value?.splitting
  ),
);

function normalizeUpscaledIndices(indices?: readonly number[]): number[] {
  if (!Array.isArray(indices)) return [];
  return [...new Set(indices.filter(item => Number.isInteger(item) && item >= 1 && item <= 4))].sort((left, right) => left - right);
}

function isQuadrantUpscaled(index: number) {
  return Boolean(activeMidjourneyGrid.value?.upscaledIndices?.includes(index));
}

function markGridQuadrantUpscaled(sourceTaskId: string, upscaleIndex: number) {
  const current = data.value.midjourneyGrid;
  if (!current || current.taskId !== sourceTaskId) return;
  if (!Number.isInteger(upscaleIndex) || upscaleIndex < 1 || upscaleIndex > 4) return;
  data.value.midjourneyGrid = {
    ...current,
    upscaledIndices: normalizeUpscaledIndices([...(current.upscaledIndices ?? []), upscaleIndex]),
  };
}

function syncMidjourneyGridStateFromTask(
  savedTask: SavedMediaTaskMeta | undefined,
  fileUrl: string,
  fallbackProviderId?: string,
  fallbackModelId?: string,
  fallbackUpscale?: { sourceTaskId: string; upscaleIndex: number },
) {
  const providerData = savedTask?.providerData;
  const mjMeta = providerData?.midjourney;
  const remoteTaskId = typeof providerData?.remoteTaskId === "string" ? providerData.remoteTaskId.trim() : "";
  if (mjMeta?.stage === "upscaled" || fallbackUpscale) {
    const sourceTaskId = mjMeta?.source_task_id?.trim() || fallbackUpscale?.sourceTaskId || "";
    const upscaleIndex = typeof mjMeta?.upscale_index === "number" ? mjMeta.upscale_index : (fallbackUpscale?.upscaleIndex ?? 0);
    if (sourceTaskId && upscaleIndex >= 1 && upscaleIndex <= 4) {
      markGridQuadrantUpscaled(sourceTaskId, upscaleIndex);
    }
    return;
  }
  if (mjMeta?.stage === "grid" && mjMeta.can_upscale !== false && remoteTaskId) {
    data.value.midjourneyGrid = {
      fileUrl,
      taskId: remoteTaskId,
      providerId: fallbackProviderId || savedTask?.providerId || selectedModel.value?.providerId || "newYingzo",
      modelId: fallbackModelId || savedTask?.modelId || selectedModel.value?.modelId || "midjourney-v9",
      expiresAt: mjMeta.expires_at || undefined,
      upscaledIndices: normalizeUpscaledIndices(mjMeta.upscaled_indices),
    };
  }
}

onMounted(() => {
  window.addEventListener("wauleflow:plugin-installed", refreshProviderModels);
  window.addEventListener("wauleflow:provider-config-changed", refreshProviderModels);
  void loadModels().catch(error => { if (!disposed) showNodeError(error, "模型读取失败"); });
});
onScopeDispose(() => {
  disposed = true;
  window.removeEventListener("wauleflow:plugin-installed", refreshProviderModels);
  window.removeEventListener("wauleflow:provider-config-changed", refreshProviderModels);
  generationController?.abort();
});

async function refreshProviderModels(event?: Event) {
  if (event?.type === "wauleflow:plugin-installed" && (event as CustomEvent<{ type?: string }>).detail?.type !== "provider") return;
  try {
    await generation;
    if (!disposed && !deleting.value) await loadModels();
  } catch (error) {
    if (!disposed) showNodeError(error, "模型读取失败");
  }
}

async function setImageFile(file: File, canCommit?: () => boolean): Promise<string | void> {
  if (canCommit && !canCommit()) return;
  if (toolDialog.value?.busy || generating.value || deleting.value || uploading.value || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy || disposed) return;
  const mimeType = getMediaMimeType(file);
  if (!mimeType.startsWith("image/")) return void showNodeError("请选择图片文件", "图片替换失败");
  if (!file.size) return void showNodeError("图片不能为空", "图片替换失败");
  uploading.value = true;
  try {
    const workspace = files.getWorkspaceFiles();
    const url = await files.uploadFile(file);
    if (canCommit && (disposed || !canCommit())) return;
    if (disposed) {
      await workspace.remove(url);
      return;
    }
    // ACT: 保留历史输出文件，避免破坏撤销记录和复制节点的引用。
    outputs.value.image = { dataType: "IMAGE", value: { url, mimeType } };
    return url;
  } catch (error) {
    showNodeError(error, "图片替换失败");
  } finally {
    uploading.value = false;
  }
}

function loadModels(fresh = false) {
  if (modelsRequest) return modelsRequest;
  modelsLoading.value = true;
  modelsRequest = ai.getMediaModels(undefined, fresh).then((items) => {
    if (disposed || generating.value || deleting.value) return;
    models.value = items.filter((item) => item.type === "image");
    // ACT: 只给空配置选默认模型（优先上次手动选择的），保留暂时不可用的旧选择及其参数。
    if (!data.value.model) {
      const choice = findNodeModel(models.value, modelMemory.get()) ?? modelGroups.value[0]?.models[0];
      data.value.model = choice ? getNodeModelKey(choice) : "";
    }
  }).finally(() => {
    modelsLoading.value = false;
    modelsRequest = undefined;
  });
  return modelsRequest;
}

function selectModel(value: string) {
  data.value.model = value;
  if (value) modelMemory.set(value);
}

async function confirmInpaint() {
  const inpaintEditor = editor.value;
  if (!inpaintEditor || inpaintEditor.mode !== "inpaint") throw new Error("请先进入局部重绘");
  if (inpaintEditor.busy || generating.value || deleting.value || uploading.value) return;
  if (!generationPrompt.value) throw new Error("请输入重绘提示词");
  if (refList.value.some(item => item.value === undefined)) throw new Error("引用节点暂无内容，请先补充引用内容");
  let prompt = generationPrompt.value.replace(/\{\{ref (\d+)\}\}/g, "重绘参考 $1").replace(/^参考 (\d+)：/gm, "重绘参考 $1：");
  const images = refList.value.flatMap(item => item.dataType === "IMAGE" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []);
  const imageReferences = refList.value.flatMap((item, index) => item.dataType === "IMAGE" && item.value ? [index + 1] : []);
  if (imageReferences.length) prompt += `\n重绘参考编号对应关系（前两张为原图和区域引导图）：${imageReferences.map((reference, index) => `重绘参考 ${reference} 对应第 ${index + 3} 张图`).join("；")}。`;
  await inpaintEditor.createInpaint({ prompt, images }, new AbortController().signal);
}

function imageExtensionFromMime(mimeType: string): string {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";
  if (normalized === "image/avif") return "avif";
  if (normalized === "image/bmp") return "bmp";
  return "png";
}

async function spawnExtraImageNodes(
  extraResults: { path: string; mimeType: string }[],
  isLayer: boolean,
  signal: AbortSignal,
) {
  if (!extraResults.length || !nodeTypes?.value?.["remote-imageNode"]) return;
  const pendingIds: string[] = [];
  const createdNodes: Node[] = [];
  let workspace: ReturnType<typeof files.getWorkspaceFiles> | undefined;
  let committed = false;
  try {
    workspace = files.getWorkspaceFiles();
    for (let index = 0; index < extraResults.length; index++) {
      signal.throwIfAborted();
      const item = extraResults[index]!;
      const content = await workspace.read(item.path);
      signal.throwIfAborted();
      const childId = crypto.randomUUID();
      pendingIds.push(childId);
      const mimeType = item.mimeType || "image/png";
      const ext = imageExtensionFromMime(mimeType);
      const childPath = await uploadNodeFile(workspace, childId, new File([content], `layer-${index + 1}.${ext}`, { type: mimeType }));
      signal.throwIfAborted();
      createdNodes.push({
        id: childId,
        type: "remote-imageNode",
        position: { x: 0, y: 0 },
        data: {
          label: isLayer ? `图层 ${index + 1}` : `${node.data?.label || "图片生成"} · ${index + 2}`,
          outputs: { image: { dataType: "IMAGE", value: { url: childPath, mimeType } } },
        },
      });
    }
    const current = findNode(id);
    if (!current || !nodeTypes?.value?.["remote-imageNode"]) return;
    const columnCount = Math.min(3, createdNodes.length);
    const rowCount = Math.ceil(createdNodes.length / columnCount);
    const tileWidth = 320;
    const gapX = 40;
    const rowHeight = 320;
    const gridWidth = columnCount * (tileWidth + gapX) - gapX;
    const gridHeight = rowCount * rowHeight - 20;
    const x = current.computedPosition.x + (current.dimensions.width || 320) + 80;
    let y = current.computedPosition.y;
    for (const other of [...getNodes.value].sort((left, right) => left.computedPosition.y - right.computedPosition.y)) {
      const position = other.computedPosition;
      const otherWidth = other.dimensions.width || 320;
      const otherHeight = other.dimensions.height || 300;
      if (position.x < x + gridWidth && position.x + otherWidth > x && position.y < y + gridHeight && position.y + otherHeight > y) {
        y = position.y + otherHeight + 40;
      }
    }
    createdNodes.forEach((item, index) => {
      item.position = {
        x: x + (index % columnCount) * (tileWidth + gapX),
        y: y + Math.floor(index / columnCount) * rowHeight,
      };
    });
    await batchHistory(async () => {
      signal.throwIfAborted();
      addNodes(createdNodes);
      committed = true;
    });
    ElMessage.success(isLayer
      ? `图层拆解完成，已展开 ${createdNodes.length} 个前景图层节点`
      : `已展开 ${createdNodes.length} 个图片节点`);
  } finally {
    if (!committed && workspace && pendingIds.length) {
      await Promise.allSettled(pendingIds.map(childId => workspace!.remove(`assets/${childId}`, true)));
    }
  }
}

async function startGeneration() {
  if (toolDialog.value?.busy) throw new Error("图片处理中，请稍后重试");
  if (cancelling.value) throw new Error("任务正在取消，请稍后重试");
  if (generating.value) throw new Error("图片正在生成，请等待完成");
  if (panorama.value?.visible) throw new Error("请先关闭全景图，再启动图片生成");
  if (uploading.value) throw new Error("图片正在替换，请等待完成");
  if (deleting.value) throw new Error("节点正在删除");
  if (lightingVisible.value) throw new Error("请先退出打光，再启动图片生成");
  if (multiAngleVisible.value) throw new Error("请先退出多角度，再启动图片生成");
  if (editor.value?.busy || editor.value?.mode === "mark") throw new Error("请先完成图片标记");
  if (editor.value?.mode === "inpaint") throw new Error("请先确认局部重绘，再到子节点生成");
  if (pendingRecovery.value) {
    generation = generationState.resume().catch(error => showNodeError(error, "图片任务复查失败"));
    return { status: "generating" };
  }
  const input = generationInput.value;
  const inpaintData: ImageInpaint | undefined = data.value.inpaint && JSON.parse(JSON.stringify(data.value.inpaint));
  const layerDecompose = data.value.other?.layer === true && !inpaintData;
  if (!generationPrompt.value && !layerDecompose) throw new Error("请输入生成提示词");
  const references = refList.value.filter(item => !data.value.inpaint || item.dataType !== "IMAGE" || item.value?.url !== data.value.inpaint.source);
  if (references.some(item => item.value === undefined)) throw new Error("引用节点暂无内容，请先补充引用内容");
  if (!input) throw new Error("请先选择图片模型");
  if (layerDecompose && (input.images?.length ?? 0) !== 1) {
    throw new Error("透明图层拆解模式必须且只能连接 1 张参考图片");
  }
  const controller = new AbortController();
  generationController = controller;
  // ACT: 工具立即返回；任务身份先保存，卸载只停止等待，重新打开后复查。
  generation = generationState.run(async directory => {
    const results = inpaintData
      ? await generateInpaint({ ...JSON.parse(JSON.stringify(input)), directory }, inpaintData, controller.signal)
      : await generationState.generate("image", { ...input, directory }, controller.signal);
    controller.signal.throwIfAborted();
    const [result, ...extraResults] = results;
    if (!result) throw new Error("供应商未返回图片");
    outputs.value.image = { dataType: "IMAGE", value: { url: result.path, mimeType: result.mimeType } };
    const savedTask = Array.isArray(data.value.mediaTask) ? data.value.mediaTask[0] : data.value.mediaTask;
    syncMidjourneyGridStateFromTask(savedTask, result.path, input.providerId, input.modelId);
    if (extraResults.length) {
      await spawnExtraImageNodes(extraResults, layerDecompose, controller.signal);
    }
  })
    .catch((error) => showNodeError(error, "图片生成失败"))
    .finally(() => {
      generationController = undefined;
    });
  return { status: "generating" };
}

function startMidjourneyUpscale(index: 1 | 2 | 3 | 4) {
  if (toolDialog.value?.busy) throw new Error("图片处理中，请稍后重试");
  if (cancelling.value) throw new Error("任务正在取消，请稍后重试");
  if (generating.value) throw new Error("图片正在生成，请等待完成");
  if (pendingRecovery.value) throw new Error("当前节点有待复查的生成任务，请先完成复查或取消");
  if (panorama.value?.visible) throw new Error("请先关闭全景图，再进行选图放大");
  if (uploading.value) throw new Error("图片正在替换，请等待完成");
  if (deleting.value) throw new Error("节点正在删除");
  if (lightingVisible.value) throw new Error("请先退出打光，再进行选图放大");
  if (multiAngleVisible.value) throw new Error("请先退出多角度，再进行选图放大");
  if (editor.value?.busy || editor.value?.mode) throw new Error("请先退出图片编辑，再进行选图放大");
  if (gridSplit.value?.splitting) throw new Error("分格切图进行中，请稍后重试");
  const grid = activeMidjourneyGrid.value;
  if (!grid) throw new Error("当前图片不是可放大的四宫格，或已超过放大有效期");
  const controller = new AbortController();
  generationController = controller;
  activeUpscaleIndex.value = index;
  const upscaleInput: Omit<NodeImageRequest, "directory"> = {
    providerId: grid.providerId,
    modelId: grid.modelId,
    prompt: "",
    other: {
      action: "upscale",
      source_task_id: grid.taskId,
      upscale_index: index,
    },
    outputDirectory: `assets/${id}`,
  };
  const recovery: MidjourneyUpscaleRecovery = {
    kind: "midjourneyUpscale",
    sourceTaskId: grid.taskId,
    upscaleIndex: index,
  };
  let succeeded = false;
  let upscaledOutput: { url: string; mimeType: string } | undefined;
  let failure: unknown;
  const taskPromise = generationState.run(async directory => {
    const [result] = await generationState.generate("image", { ...upscaleInput, directory }, controller.signal, recovery);
    controller.signal.throwIfAborted();
    if (!result) throw new Error("供应商未返回 4K 放大图片");
    upscaledOutput = { url: result.path, mimeType: result.mimeType };
    outputs.value.image = { dataType: "IMAGE", value: upscaledOutput };
    const savedTask = Array.isArray(data.value.mediaTask) ? data.value.mediaTask[0] : data.value.mediaTask;
    syncMidjourneyGridStateFromTask(savedTask, result.path, grid.providerId, grid.modelId, { sourceTaskId: grid.taskId, upscaleIndex: index });
    succeeded = true;
  })
    .catch((error) => {
      failure = error;
      showNodeError(error, "选图放大 4K 失败");
    })
    .finally(() => {
      generationController = undefined;
      activeUpscaleIndex.value = undefined;
    });
  generation = taskPromise;
  const waitDone = () => taskPromise.then(() => {
    if (failure !== undefined) throw failure;
    if (!succeeded) return { status: "cancelled" as const, sourceTaskId: grid.taskId, upscaleIndex: index };
    return {
      status: "succeeded" as const,
      sourceTaskId: grid.taskId,
      upscaleIndex: index,
      output: upscaledOutput ?? outputFile.value ?? null,
      midjourneyGrid: getMidjourneyGridSummary(),
    };
  });
  return {
    started: { status: "generating" as const, sourceTaskId: grid.taskId, upscaleIndex: index },
    waitDone,
  };
}

async function upscaleMidjourneyQuadrant(index: 1 | 2 | 3 | 4) {
  return startMidjourneyUpscale(index).started;
}

nodeEvent.on("copy", () => ({ midjourneyGrid: undefined }));

nodeEvent.on("save", (reason) => {
  if (reason === "reload" && (generating.value || uploading.value || deleting.value || editor.value?.busy || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy)) throw new Error("图片处理中，请完成后再刷新节点");
});
nodeEvent.on("delete", async () => {
  if (uploading.value || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy || (editor.value?.busy && !generating.value)) throw new Error("图片处理中，请稍后删除节点");
  deleting.value = true;
  try {
    await generationState.cancel(false);
    await generation;
    await files.removeNodeFiles();
  } finally {
    deleting.value = false;
  }
});

async function resizeImage(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  if (!image.naturalWidth || !image.naturalHeight) return;
  imageAspect.value = image.naturalWidth / image.naturalHeight;
  await nextTick();
  updateNodeInternals();
}

function openTool(choice: MediaToolSelection) {
  if (toolsDisabled.value || toolDialog.value?.busy || !outputFile.value) return;
  editor.value?.cancel();
  lightingVisible.value = false;
  multiAngleVisible.value = false;
  toolDialog.value?.open(choice);
}

function openPanorama() {
  editor.value?.cancel();
  lightingVisible.value = false;
  multiAngleVisible.value = false;
}

function openLighting() {
  if (generating.value || deleting.value || uploading.value || editor.value?.busy || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy || gridSplit.value?.splitting || !previewUrl.value) return;
  editor.value?.cancel();
  multiAngleVisible.value = false;
  lightingVisible.value = true;
}

function openMultiAngle() {
  if (generating.value || deleting.value || uploading.value || editor.value?.busy || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy || gridSplit.value?.splitting || !previewUrl.value) return;
  editor.value?.cancel();
  lightingVisible.value = false;
  multiAngleVisible.value = true;
}

function startEditor(mode: "inpaint" | "mark") {
  if (generating.value || deleting.value || uploading.value || editor.value?.busy || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy || gridSplit.value?.splitting) return;
  lightingVisible.value = false;
  multiAngleVisible.value = false;
  editor.value?.start(mode);
}

function getMidjourneyGridSummary() {
  const grid = data.value.midjourneyGrid;
  if (!grid || !grid.taskId || !grid.fileUrl) return undefined;
  const exp = grid.expiresAt ? Date.parse(grid.expiresAt) : Number.NaN;
  const expired = Number.isFinite(exp) && Date.now() > exp;
  return {
    canUpscale: Boolean(activeMidjourneyGrid.value && !pendingRecovery.value),
    taskId: grid.taskId,
    providerId: grid.providerId,
    modelId: grid.modelId,
    fileUrl: grid.fileUrl,
    ...(grid.expiresAt ? { expiresAt: grid.expiresAt } : {}),
    upscaledIndices: normalizeUpscaledIndices(grid.upscaledIndices),
    ...(expired ? { expired: true } : {}),
  };
}

function getConfig() {
  const midjourneyGrid = getMidjourneyGridSummary();
  return {
    config: {
      providerId: selectedModel.value?.providerId ?? "",
      modelId: selectedModel.value?.modelId ?? "",
      size: data.value.size,
      ratio: data.value.ratio,
      other: { ...data.value.other },
    },
    models: models.value,
    ...(midjourneyGrid ? { midjourneyGrid } : {}),
  };
}

nodeTools.register({
  name: "getConfig",
  description: "读取此图片生成节点的当前模型、分辨率、比例、自定义配置 other、可选图片模型能力及 Midjourney 四宫格状态 midjourneyGrid（含 canUpscale/taskId/expiresAt/upscaledIndices/fileUrl），models 中的 rules 声明自定义字段，不含密钥；未声明分辨率或比例时分别使用 2K、16:9",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    signal?.throwIfAborted();
    await loadModels();
    signal?.throwIfAborted();
    return getConfig();
  },
});

nodeTools.register({
  name: "setConfig",
  description: "修改此图片生成节点的模型、分辨率、比例或自定义配置 other；先用 getConfig 查询可选能力，providerId 与 modelId 必须同时提供；other 按目标模型 rules 的 field 和值要求填写，仅更新传入字段，其余保留，切换模型时使用新模型默认值；不修改提示词、不启动生成",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    size: z.string().min(1).optional(),
    ratio: z.string().min(1).optional(),
    other: z.record(z.string(), z.json()).optional(),
  }).refine((args) => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    if (generating.value || deleting.value) throw new Error("节点正在生成或删除，请稍后修改配置");
    await loadModels();
    signal?.throwIfAborted();
    if (generating.value || deleting.value) throw new Error("节点正在生成或删除，请稍后修改配置");
    const choice = args.modelId === undefined ? selectedModel.value
      : findNodeModel(models.value, { providerId: args.providerId ?? "", modelId: args.modelId });
    if (!choice) throw new Error("请选择 getConfig 返回的有效图片模型");
    const sizes = getImageSizeOptions(choice);
    const ratios = choice.imageRatios?.length ? choice.imageRatios : ["16:9"];
    if (args.size !== undefined && !sizes.includes(args.size)) throw new Error(`当前模型不支持分辨率 ${args.size}，可选：${sizes.join("、")}`);
    if (args.ratio !== undefined && !ratios.includes(args.ratio)) throw new Error(`当前模型不支持比例 ${args.ratio}，可选：${ratios.join("、")}`);
    const other = getModelFormValues(choice, choice === selectedModel.value ? data.value.other : {}, args.other);
    data.value.model = getNodeModelKey(choice);
    if (args.size !== undefined) data.value.size = args.size;
    if (args.ratio !== undefined) data.value.ratio = args.ratio;
    data.value.other = other;
    return getConfig();
  },
});

nodeTools.register({
  name: "setPrompt",
  description: "修改此节点的普通图片生成提示词，仅接收 prompt，支持 {{ref 1}} 等参考标记；分辨率 size、比例 ratio 等配置须先用 node:getConfig 查询能力，再单独调用 node:setConfig；不修改局部重绘提示词，不启动生成",
  parameters: z.strictObject({ prompt: z.string() }),
  execute({ prompt: value }) {
    if (deleting.value) throw new Error("节点正在删除，请稍后修改");
    data.value.prompt = value;
    data.value.promptModel = value.split("\n").map((text) => [{ type: "Write", text }]);
    return { prompt: value };
  },
});

nodeTools.register({
  name: "generateImage",
  description: "启动此节点的后台普通图片生成，使用普通生成提示词、模型、分辨率、比例和参考图片；局部重绘模式下须先退出；立即返回已开始，用 getGenerationStatus 查询完成结果，cancelGeneration 停止生成",
  parameters: z.strictObject({}),
  execute(_args, { signal }) {
    signal?.throwIfAborted();
    return startGeneration();
  },
});

nodeTools.register({
  name: "upscaleMidjourney",
  description: "对当前节点输出的 Midjourney 四宫格选定象限（1=左上、2=右上、3=左下、4=右下）发起二阶段一步 4K 放大并自动更新输出流向下游；要求当前输出为未过期的四宫格（可先用 getConfig 查看 midjourneyGrid，若已切到放大图可先用 selectHistory 切回 midjourneyGrid.fileUrl）。默认立即返回已开始状态，传 wait: true 可等待放大完成后返回最终输出",
  parameters: z.strictObject({
    index: z.number().int().min(1).max(4).describe("四宫格象限序号：1=左上，2=右上，3=左下，4=右下"),
    wait: z.boolean().optional().describe("是否等待 4K 放大完成后再返回；默认 false 立即返回已开始，可用 getGenerationStatus 查询进度与输出"),
  }),
  async execute({ index, wait }, { signal }) {
    signal?.throwIfAborted();
    const { started, waitDone } = startMidjourneyUpscale(index as 1 | 2 | 3 | 4);
    if (!wait) return started;
    const done = waitDone();
    if (!signal) return done;
    // ACT: 信号提前中止脱离 race 后，后台任务仍可能失败，抑制已脱离分支的未捕获 rejection，不影响 race 正常透传错误。
    void done.catch(() => {});
    let onAbort = () => {};
    try {
      return await Promise.race([
        done,
        new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(signal.reason ?? new DOMException("等待已取消", "AbortError"));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  },
});

nodeTools.register({
  name: "configureAndGenerateImage",
  description: "一步配置此图片生成节点的提示词、模型（未传则沿用当前选中或首个可用模型）、分辨率 size、比例 ratio、扩展参数 other 并立即启动后台生成；减少多轮往返，返回已开始状态与实际生效配置",
  parameters: z.strictObject({
    prompt: z.string().optional(),
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    size: z.string().min(1).optional(),
    ratio: z.string().min(1).optional(),
    other: z.record(z.string(), z.json()).optional(),
  }).refine(args => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    if (generating.value || deleting.value) throw new Error("节点正在生成或删除，请稍后重试");
    await loadModels();
    signal?.throwIfAborted();
    if (generating.value || deleting.value) throw new Error("节点正在生成或删除，请稍后重试");
    const choice = args.modelId !== undefined
      ? findNodeModel(models.value, { providerId: args.providerId ?? "", modelId: args.modelId })
      : (selectedModel.value ?? models.value[0]);
    if (!choice) throw new Error("当前没有可用的图片模型，请先登录账号同步云端模型");
    const sizes = getImageSizeOptions(choice);
    const ratios = choice.imageRatios?.length ? choice.imageRatios : ["16:9"];
    if (args.size !== undefined && !sizes.includes(args.size)) throw new Error(`当前模型不支持分辨率 ${args.size}，可选：${sizes.join("、")}`);
    if (args.ratio !== undefined && !ratios.includes(args.ratio)) throw new Error(`当前模型不支持比例 ${args.ratio}，可选：${ratios.join("、")}`);
    const other = getModelFormValues(choice, choice === selectedModel.value ? data.value.other : {}, args.other);
    data.value.model = getNodeModelKey(choice);
    if (args.size !== undefined) data.value.size = args.size;
    else if (!sizes.includes(data.value.size)) data.value.size = sizes[0]!;
    if (args.ratio !== undefined) data.value.ratio = args.ratio;
    else if (!ratios.includes(data.value.ratio)) data.value.ratio = ratios[0]!;
    data.value.other = other;
    if (args.prompt !== undefined && (args.prompt.trim().length > 0 || !data.value.prompt.trim())) {
      data.value.prompt = args.prompt;
      data.value.promptModel = args.prompt.split("\n").map(text => [{ type: "Write", text }]);
    }
    const started = await startGeneration();
    return { ...started, config: getConfig().config };
  },
});

nodeTools.register({
  name: "setImage",
  description: "选择工作区内已有的图片文件作为此节点的输出，path 使用工作区相对路径",
  parameters: z.strictObject({
    path: z.string().min(1).max(4096),
    mimeType: z.string().regex(/^image\/[a-zA-Z0-9.+-]+$/).optional(),
  }),
  async execute({ path, mimeType }, { signal }) {
    signal?.throwIfAborted();
    if (toolDialog.value?.busy || generating.value || deleting.value || uploading.value || editor.value?.busy || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy) throw new Error("图片处理中，请稍后重试");
    const normalized = path.trim().replaceAll("\\", "/");
    const resolvedMime = mimeType ?? getMediaMimeType({ name: normalized, type: "" });
    if (!resolvedMime.startsWith("image/")) throw new Error("无法识别有效的图片 MIME 类型，请显式传入 mimeType（如 image/png）");
    uploading.value = true;
    try {
      const content = await files.getWorkspaceFiles().read(normalized);
      signal?.throwIfAborted();
      if (!content.byteLength) throw new Error("图片不能为空");
      outputs.value.image = { dataType: "IMAGE", value: { url: normalized, mimeType: resolvedMime } };
      return outputs.value.image;
    } finally {
      uploading.value = false;
    }
  },
});

async function listImageHistoryItems() {
  if (history.value) return history.value.listItems();
  const { entries } = await files.getWorkspaceFiles().list(`assets/${id}`).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
    if (error.response?.data?.data?.code !== "ENOENT") throw error;
    return { entries: [] };
  });
  const results = new Map<string, { url: string; mimeType: string }>();
  for (const entry of entries) {
    const mimeType = getMediaMimeType({ name: entry.name, type: "" });
    if (entry.type === "file" && mimeType?.startsWith("image/")) {
      const url = entry.path.replaceAll("\\", "/");
      results.set(url, { url, mimeType });
    }
  }
  const current = outputFile.value && { ...outputFile.value, url: outputFile.value.url.replaceAll("\\", "/") };
  if (current) results.set(current.url, current);
  return [...results.values()].sort((left, right) => left.url.localeCompare(right.url, "zh-CN", { numeric: true }));
}

nodeTools.register({
  name: "listHistory",
  description: "列出此图片生成节点已生成的全部历史图片记录与当前选中结果",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    signal?.throwIfAborted();
    const items = await listImageHistoryItems();
    signal?.throwIfAborted();
    return { current: outputFile.value ?? null, total: items.length, items };
  },
});

nodeTools.register({
  name: "selectHistory",
  description: "将历史记录中的指定图片切换为当前节点输出，url 支持完整工作区相对路径或文件名",
  parameters: z.strictObject({
    url: z.string().trim().min(1).max(4096),
  }),
  async execute({ url }, { signal }) {
    signal?.throwIfAborted();
    if (toolDialog.value?.busy || generating.value || deleting.value || uploading.value || lighting.value?.generating || multiAngle.value?.generating || panorama.value?.busy) {
      throw new Error("图片处理中，请稍后切换历史记录");
    }
    if (history.value) {
      const selected = await history.value.selectItem(url);
      return { selected };
    }
    const normalized = url.trim().replaceAll("\\", "/");
    const items = await listImageHistoryItems();
    signal?.throwIfAborted();
    const matched = items.find(item => item.url === normalized) ?? items.find(item => item.url.split("/").at(-1) === normalized);
    if (!matched) throw new Error(`未找到匹配的历史记录：${url}`);
    outputs.value.image = { dataType: "IMAGE", value: { ...matched } };
    return { selected: { ...matched } };
  },
});

registerImageNodeTools({
  getSource: () => outputFile.value,
  getAspect: () => imageAspect.value,
  getDisabled: () => toolsDisabled.value || !!toolDialog.value?.busy,
  getGridSplit: () => gridSplit.value,
  getPanorama: () => panorama.value,
  getEditor: () => editor.value,
  getToolDialog: () => toolDialog.value,
});
</script>

<style scoped lang="scss">
.panoramaButton {
  &[aria-expanded="true"] .menuChevron { transform: rotate(180deg); }
}

.imageContent {
  .nodeSkeleton.resized & {
    height: 100%;
    min-height: 0;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);

    .inpaintGuide,
    .imageEmpty {
      height: 100%;
      min-height: 0;
    }

    .inpaintGuide img { height: 100%; object-fit: contain; }
  }

  position: relative;
  display: grid;
  place-items: center;
  min-height: 144px;
  overflow: hidden;
  border-radius: var(--el-border-radius-base);

  .inpaintGuide {
    position: relative;
    width: 100%;
    img { display: block; width: 100%; }
    span { position: absolute; bottom: 8px; left: 8px; padding: 4px 8px; border-radius: 4px; background: #0009; color: #fff; font-size: 12px; }
  }

  .imageEmpty {
    display: grid;
    place-items: center;
    min-height: 144px;
    color: var(--el-text-color-placeholder);
  }

  .midjourneyGridOverlay {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: repeat(2, minmax(0, 1fr));

    .gridQuadrant {
      position: relative;
      display: grid;
      place-items: center;
      box-sizing: border-box;
      transition: background-color 0.16s ease, box-shadow 0.16s ease;

      .quadrantIndex {
        position: absolute;
        top: 6px;
        left: 6px;
        display: inline-grid;
        place-items: center;
        min-width: 18px;
        height: 18px;
        padding: 0 4px;
        border-radius: 4px;
        background: rgb(0 0 0 / 56%);
        color: #fff;
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.16s ease;
      }

      .quadrantUpscaledTag {
        position: absolute;
        top: 6px;
        right: 6px;
        padding: 2px 6px;
        border-radius: 4px;
        background: color-mix(in srgb, var(--el-color-success) 82%, #000);
        color: #fff;
        font-size: 10px;
        font-weight: 600;
        line-height: 1.2;
        pointer-events: none;
      }

      .quadrantButton {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 5px 10px;
        border: 1px solid rgb(255 255 255 / 24%);
        border-radius: 999px;
        background: rgb(16 18 24 / 78%);
        color: #fff;
        font-size: 12px;
        font-weight: 500;
        line-height: 1.2;
        white-space: nowrap;
        cursor: pointer;
        opacity: 0;
        transform: scale(0.96);
        pointer-events: none;
        transition: opacity 0.16s ease, transform 0.16s ease, background-color 0.16s ease, border-color 0.16s ease;

        &:hover {
          background: var(--el-color-primary);
          border-color: var(--el-color-primary);
        }

        &:focus-visible {
          outline: 2px solid #fff;
          outline-offset: 2px;
        }
      }

      &:hover,
      &:focus-within {
        background: rgb(0 0 0 / 24%);
        box-shadow: inset 0 0 0 2px var(--el-color-primary);

        .quadrantIndex { opacity: 1; }

        .quadrantButton {
          opacity: 1;
          transform: scale(1);
          pointer-events: auto;
        }
      }
    }
  }

}

.promptCard {
  .midjourneyUpscaleBar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
    padding: 8px 10px;
    border: 1px solid color-mix(in srgb, var(--el-color-primary) 28%, var(--el-border-color-light));
    border-radius: 8px;
    background: color-mix(in srgb, var(--el-color-primary) 8%, var(--el-fill-color-light));

    .upscaleInfo {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;

      .gridBadge {
        flex-shrink: 0;
        padding: 1px 6px;
        border-radius: 4px;
        background: color-mix(in srgb, var(--el-color-primary) 16%, transparent);
        color: var(--el-color-primary);
        font-size: 11px;
        font-weight: 600;
      }

      .upscaleLabel {
        flex-shrink: 0;
        color: var(--el-text-color-primary);
        font-size: 12px;
        font-weight: 500;
      }

      .gridExpires {
        overflow: hidden;
        color: var(--el-text-color-secondary);
        font-size: 12px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .upscaleButtons {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;

      .upscaleIndexButton {
        min-width: 30px;
        margin: 0;
        padding: 4px 10px;
      }
    }
  }

  .inpaintInfo { margin-bottom: 8px; }
  .promptFooter {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 12px;

    .modelSelect {
      width: 280px;
      min-width: 0;

      &:deep(.el-select__wrapper) {
        gap: 6px;
        padding: 0;
        box-shadow: none;
        background: transparent;
      }
    }

    .confirmButton { margin-left: auto; }

    .generationActions {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-left: auto;

      .sendButton {
        width: 32px;
        height: 32px;
        margin-left: 0;
        padding: 0;
        --el-button-bg-color: var(--el-text-color-primary);
        --el-button-border-color: transparent;
        --el-button-text-color: var(--el-bg-color);
        --el-button-hover-bg-color: var(--el-text-color-regular);
        --el-button-hover-border-color: transparent;
        --el-button-hover-text-color: var(--el-bg-color);
      }
    }
  }
}
</style>
