<template>
  <nodeSkeleton
    v-bind="nodeProps"
    :titleDetail="metadata.width && metadata.height ? `${metadata.width}x${metadata.height}` : ''"
    v-model:bottomVisible="node.selected"
    :topVisible="node.selected"
    topWidth="max-content"
    :bottomWidth="660"
    :style="{ width: `${nodeWidth}px` }">
    <template #top>
      <el-card class="mediaToolbar" shadow="never" :bodyStyle="{ padding: '6px', display: 'flex', alignItems: 'center' }">
        <el-button :icon="IconTransfer" text :disabled="busy || connected" @click="fileInput?.click()">替换视频</el-button>
        <el-button :icon="IconMaximize" text :disabled="!player?.ready" @click="player?.enterFullscreen()">全屏</el-button>
        <el-button :icon="IconFileText" text :disabled="!lastResultMatches" @click="openReport">查看结果</el-button>
      </el-card>
    </template>
    <div class="analysisContent">
      <div class="videoArea nodrag nopan nowheel" @pointerdown.stop @dblclick.stop>
        <videoPlayer v-if="previewUrl" ref="player" :src="previewUrl" label="视频" @loadedmetadata="readMetadata" />
        <el-button v-else class="uploadButton" text :loading="uploading" :disabled="busy || connected" @click="fileInput?.click()">
          <icon-upload :size="40" stroke="1.5" aria-hidden="true" />
          <span>{{ connected ? '等待上游视频' : '选择视频' }}</span>
        </el-button>
        <input ref="fileInput" class="fileInput" type="file" accept="video/*,.mkv,.mov,.avi,.m4v,.ts" aria-label="选择视频" :disabled="busy || connected" @change="uploadVideo" />
      </div>
      <el-button v-if="!previewUrl && !connected && files.pickAsset" class="assetButton nodrag nopan" :icon="IconFolder" text :disabled="busy" @dblclick.stop @click="selectAsset">从素材库选择</el-button>
      <div v-if="metadata.width" class="sourceInfo">
        <span>{{ formatDuration(metadata.duration) }}</span>
      </div>
      <p v-if="previewFailed" class="statusText">当前格式无法预览，仍可尝试本地处理</p>
      <div v-if="processing" class="progressArea" role="status" aria-live="polite">
        <el-progress :percentage="progress" :strokeWidth="4" :showText="false" />
        <p class="statusText">{{ cancelling ? '正在取消…' : progressLabel }} · {{ progress }}%</p>
      </div>
      <div v-else-if="lastResultMatches" class="resultSummary">
        <span>{{ lastResult!.scenes.length }} 个镜头<span v-if="lastResult!.audio"> · 原音轨</span></span>
      </div>
      <p v-if="errorMessage" class="errorMessage nodrag nopan nowheel" role="alert">{{ errorMessage }}</p>
      <p v-else-if="lastResultMatches && lastResult?.ai?.overviewError" class="warningMessage">镜头分析已保存，全片总结失败：{{ lastResult.ai.overviewError }}</p>
      <p v-else-if="lastResultMatches && lastResult?.warning" class="warningMessage">{{ lastResult.warning }}</p>
    </div>
    <template #bottom>
      <el-card class="promptCard nodrag nopan nowheel" shadow="never" :bodyStyle="{ padding: '14px 16px 12px' }" @pointerdown.stop @dblclick.stop>
        <div class="promptHeader">
          <div class="dimensionOptions">
            <el-checkbox v-model="settings.frames" :disabled="busy" title="每个镜头提取一张关键帧"><icon-photo :size="15" />关键帧</el-checkbox>
            <el-checkbox v-model="settings.clips" :disabled="busy" title="按镜头边界切割视频片段"><icon-movie :size="15" />视频片段</el-checkbox>
            <el-checkbox v-model="settings.audio" :disabled="busy" title="保留完整原声，包含人声、音乐和环境声"><icon-wave-sine :size="15" />原音轨</el-checkbox>
          </div>
          <el-popover placement="top-end" :width="300" trigger="click">
            <template #reference><el-button :icon="IconAdjustmentsHorizontal" text size="small">检测设置</el-button></template>
            <div class="settingsFields nodrag nopan nowheel" @pointerdown.stop @dblclick.stop>
              <label class="settingRow"><span>识别方式</span><el-select v-model="settings.method" :disabled="busy" aria-label="识别方式"><el-option value="adaptive" label="自动调整" /><el-option value="content" label="固定数值" /></el-select></label>
              <label class="settingRow"><span>画面变化幅度</span><el-input-number v-model="settings.threshold" :min="0.1" :max="255" :step="settings.method === 'adaptive' ? 0.1 : 1" controlsPosition="right" :disabled="busy" aria-label="画面变化幅度" /></label>
              <label class="settingRow"><span>最短镜头（秒）</span><el-input-number v-model="settings.minSceneSeconds" :min="0" :max="60" :step="0.1" controlsPosition="right" :disabled="busy" aria-label="最短镜头秒数" /></label>
              <p class="settingHint">数值越小，越容易识别出镜头切换。</p>
            </div>
          </el-popover>
        </div>
        <template v-if="settings.aiEnabled">
          <promptInput v-model="focusModel" v-model:text="settings.focus" :references="[]" placeholder="填写分析重点，例如：镜头如何推动叙事、节奏如何变化…" />
          <div class="promptHint"><span>逐镜头观察，再归纳叙事、节奏与剪辑 · 模型需支持图片理解</span><span :class="{ overLimit: settings.focus.length > 2000 }">{{ settings.focus.length }}/2000</span></div>
        </template>
        <p v-else class="localHint">勾选想提取的素材，分析完成后会放到画布上。</p>
        <div class="promptFooter">
          <modelSelect v-if="settings.aiEnabled" :modelValue="selectedModel ? settings.aiModel : ''" :empty="!models.length" class="modelSelect" :loading="modelsLoading" :disabled="busy" filterable placeholder="选择语言模型" aria-label="选择语言模型" noDataText="暂无可用语言模型，请先登录账号" placement="top-start" @update:modelValue="settings.aiModel = $event" @visibleChange="(visible: boolean) => visible && loadModels(true).catch(() => {})">
            <template v-if="!selectedModel" #prefix><icon-sparkles :size="17" /></template>
            <template #label="{ label }"><modelLabel :label="label" :providerId="selectedModel?.providerId" :modelId="selectedModel?.modelId" /></template>
            <el-option-group v-for="provider in modelGroups" :key="provider.id" :label="provider.label">
              <el-option v-for="item in provider.models" :key="item.modelId" :value="getNodeModelKey(item)" :label="item.label">
                <modelLabel :label="item.label" :providerId="item.providerId" :modelId="item.modelId" />
              </el-option>
            </el-option-group>
          </modelSelect>
          <span v-else class="localLabel"><icon-scissors :size="17" />本地分析</span>
          <div class="promptActions">
            <el-switch v-model="settings.aiEnabled" :disabled="busy" activeText="AI 辅助" aria-label="AI 辅助" />
            <el-button v-if="processing" :icon="IconPlayerStop" :disabled="cancelling" @click="cancel">{{ cancelling ? '正在取消' : '取消' }}</el-button>
            <template v-else>
              <el-button v-if="settings.aiEnabled && lastResultMatches" :icon="IconSparkles" text :disabled="busy || !selectedModel || settings.focus.length > 2000" @click="runAi">{{ retryOverview ? '重试总结' : 'AI 分析' }}</el-button>
              <el-button class="sendButton" :icon="IconArrowUp" :disabled="busy || !source || !hasDimensions || (settings.aiEnabled && (!selectedModel || settings.focus.length > 2000))" @click="run">{{ lastResultMatches ? '重新分析' : '开始分析' }}</el-button>
            </template>
          </div>
        </div>
        <p v-if="settings.aiEnabled && modelError" class="errorMessage" role="alert">{{ modelError }}</p>
      </el-card>
    </template>
  </nodeSkeleton>
  <analysisReport v-if="lastResultMatches && lastResult" v-model="reportVisible" :result="lastResult" />
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onScopeDispose, reactive, ref, shallowRef, watch } from "vue";
import { IconMovie, IconPhoto, IconUpload, IconFolder, IconWaveSine, IconScissors, IconAdjustmentsHorizontal, IconSparkles, IconTransfer, IconMaximize, IconFileText, IconArrowUp, IconPlayerStop } from "@tabler/icons-vue";
import { ElMessage, ElSelect, ElOption, ElOptionGroup, ElButton, ElCard, ElCheckbox, ElPopover, ElInputNumber, ElSwitch, ElProgress } from "element-plus";
import {
  findNodeModel, getNodeModelKey, isNodeOutput, nodeSkeleton, nodeTools, useNode, useNodeInputs, useNodeModelSelection, uploadNodeFile, z,
  type NodeHandle, type NodeMediaValue, type WorkspaceFiles, type NodeAiModel, type BrowserFfmpegFactory,
} from "@wauleflow/nodes-scaffold/runtime";
import { analyzeVideo, type AnalysisResult } from "./videoAnalysis";
import { useResultNodes } from "./resultNodes";
import { analyzeSceneDescriptions } from "./aiAnalysis";
import analysisReport from "./analysisReport.vue";
import videoPlayer from "@wauleflow/node-video/videoPlayer";
import promptInput from "@wauleflow/node-shared/promptInput";
import { getMediaMimeType } from "@wauleflow/node-shared/mediaTypes";
import { groupNodeModels } from "@wauleflow/node-shared/groupNodeModels";
import modelLabel from "@wauleflow/node-shared/modelLabel";
import modelSelect from "@wauleflow/node-shared/modelSelect";

defineOptions({
  inheritAttrs: false,
  icon: IconMovie,
  handles: [
    { id: "in", type: "target", dataType: "VIDEO", label: "视频素材" },
  ] satisfies NodeHandle[],
});

type AnalysisSettings = {
  method: "adaptive" | "content";
  threshold: number;
  minSceneSeconds: number;
  frames: boolean;
  clips: boolean;
  audio: boolean;
  aiEnabled: boolean;
  aiModel: string;
  focus: string;
};
type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;
type AnalysisState = AnalysisSettings & { source?: NodeMediaValue; lastResult?: AnalysisResult; resultSource?: string };

const { id, node, nodeProps, ai, nodeEvent, files, ffmpeg: loadFfmpeg, updateNodeInternals } = useNode({ label: "逐帧拉片", onModelsChanged: () => void loadModels().catch(() => {}) });
const nodeData = node.data as typeof node.data & { frameAnalysis?: AnalysisState };
const saved = nodeData.frameAnalysis;
const settings = reactive<AnalysisSettings>({
  method: saved?.method === "content" ? "content" : "adaptive",
  threshold: typeof saved?.threshold === "number" && saved.threshold > 0 && saved.threshold <= 255 ? saved.threshold : saved?.method === "content" ? 27 : 3,
  minSceneSeconds: typeof saved?.minSceneSeconds === "number" && saved.minSceneSeconds >= 0 && saved.minSceneSeconds <= 60 ? saved.minSceneSeconds : 0.6,
  frames: typeof saved?.frames === "boolean" ? saved.frames : true,
  clips: typeof saved?.clips === "boolean" ? saved.clips : true,
  audio: typeof saved?.audio === "boolean" ? saved.audio : true,
  aiEnabled: typeof saved?.aiEnabled === "boolean" ? saved.aiEnabled : false,
  aiModel: typeof saved?.aiModel === "string" ? saved.aiModel : "",
  focus: typeof saved?.focus === "string" ? saved.focus : "",
});
const focusModel = ref<PromptModel>([[{ type: "Write", text: settings.focus }]]);
const uploadedSource = shallowRef<NodeMediaValue | undefined>(isNodeOutput({ dataType: "VIDEO", value: saved?.source }) ? saved?.source : undefined);
const lastResult = shallowRef<AnalysisResult | undefined>(saved?.lastResult && Array.isArray(saved.lastResult.scenes) ? saved.lastResult : undefined);
const resultSource = ref(typeof saved?.resultSource === "string" ? saved.resultSource : "");
const inputs = useNodeInputs();
const incoming = computed(() => inputs.getTargetValues(id, "in"));
const connected = computed(() => incoming.value.length > 0);
const source = computed<NodeMediaValue | undefined>(() => {
  if (!connected.value) return uploadedSource.value;
  const value = incoming.value[0];
  return value?.dataType === "VIDEO" && value.value && typeof value.value === "object" && "url" in value.value ? value.value as NodeMediaValue : undefined;
});
const player = ref<InstanceType<typeof videoPlayer>>();
let preview: HTMLVideoElement | undefined;
const fileInput = ref<HTMLInputElement>();
const previewFailed = ref(false);
const metadata = reactive({ duration: 0, width: 0, height: 0 });
const processing = ref(false);
const uploading = ref(false);
const cancelling = ref(false);
const progress = ref(0);
const progressLabel = ref("");
const errorMessage = ref("");
const previewUrl = files.useFileUrl(source, error => { previewFailed.value = true; errorMessage.value = readError(error, "视频读取失败"); });
const busy = computed(() => processing.value || uploading.value || !!player.value?.capturing);
const hasDimensions = computed(() => settings.frames || settings.clips || settings.audio);
const lastResultMatches = computed(() => !!lastResult.value && resultSource.value === source.value?.url);
const nodeWidth = computed(() => metadata.width && metadata.height ? 240 * metadata.width / metadata.height + 18 : 240);
const reportVisible = ref(false);
const models = ref<NodeAiModel[]>([]);
const modelsLoading = ref(false);
const modelError = ref("");
const selectedModel = useNodeModelSelection(models, computed({ get: () => settings.aiModel, set: value => { settings.aiModel = value; } }));
const modelGroups = computed(() => groupNodeModels(models.value));
const retryOverview = computed(() => !!lastResult.value?.ai?.overviewError
  && !!selectedModel.value && !!findNodeModel([selectedModel.value], lastResult.value.ai)
  && lastResult.value.ai.focus === settings.focus.trim());
const resultNodes = useResultNodes();
const getCanvas = inject<(() => { id: string } | undefined) | undefined>("canvas", undefined);
const getDirectory = inject<(() => string) | undefined>("workspaceDirectory", undefined);
const batchHistory = inject<(action: () => Promise<void>) => Promise<void>>("batchCanvasHistory", action => action());
let controller: AbortController | undefined;
let job: Promise<void> | undefined;
let uploadJob: Promise<void> | undefined;
let modelsRequest: Promise<void> | undefined;
let suppressMethodThresholdReset = false;
let disposed = false;

function persist() {
  nodeData.frameAnalysis = { ...settings, source: uploadedSource.value, lastResult: lastResult.value, resultSource: resultSource.value };
}
watch([settings, uploadedSource, lastResult, resultSource], persist, { deep: true, flush: "sync", immediate: true });
watch(() => settings.method, method => {
  if (suppressMethodThresholdReset) return;
  settings.threshold = method === "adaptive" ? 3 : 27;
}, { flush: "sync" });
watch(() => settings.aiEnabled, enabled => {
  if (!enabled) return;
  if (!settings.frames && !settings.clips) settings.frames = true;
  void loadModels().catch(() => {});
}, { immediate: true });
watch([() => source.value?.url, () => getCanvas?.()?.id, readDirectory], () => {
  cancel();
  preview?.pause();
  preview = undefined;
  reportVisible.value = false;
  metadata.duration = metadata.width = metadata.height = 0;
  previewFailed.value = false;
  errorMessage.value = "";
}, { flush: "sync" });
onScopeDispose(() => { disposed = true; cancel(); preview?.pause(); });

nodeEvent.on("canConnect", (connection, context) => inputs.getConnectionValues("in", connection, context).length <= 1);
nodeEvent.on("save", reason => {
  if (reason === "reload" && busy.value) throw new Error("正在分析镜头，请等待完成或取消后再刷新节点");
  if (uploading.value) throw new Error("视频上传中，请稍后切换画布或删除节点");
  if (player.value?.capturing) throw new Error("截图保存中，请稍后切换画布或删除节点");
});
// ACT: 结果文件由多个生成节点及撤销历史引用，删除本节点仅停止任务，保留已提交素材。
nodeEvent.on("delete", cancelAndWait);
nodeEvent.on("copy", () => ({ frameAnalysis: { ...settings, source: uploadedSource.value, lastResult: lastResult.value, resultSource: resultSource.value } }));

function readDirectory() {
  try { return getDirectory?.(); } catch { return undefined; }
}

function readError(error: unknown, fallback: string) {
  const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
  return message || (error instanceof Error ? error.message : fallback);
}

function loadModels(fresh = false) {
  if (disposed) return Promise.resolve();
  if (modelsRequest) return modelsRequest;
  modelsLoading.value = true;
  modelError.value = "";
  modelsRequest = ai.getModels(undefined, fresh).then(available => {
    if (!disposed) {
      models.value = available;
      const first = modelGroups.value[0]?.models[0];
      if (!settings.aiModel && first) settings.aiModel = getNodeModelKey(first);
    }
  }).catch(error => {
    if (!disposed) modelError.value = readError(error, "模型列表加载失败");
    throw error;
  }).finally(() => {
    modelsLoading.value = false;
    modelsRequest = undefined;
  });
  return modelsRequest;
}

function readMetadata(event: Event) {
  const video = event.currentTarget as HTMLVideoElement;
  preview = video;
  metadata.duration = Number.isFinite(video.duration) ? video.duration : 0;
  metadata.width = video.videoWidth;
  metadata.height = video.videoHeight;
  previewFailed.value = false;
}

function formatDuration(value: number) {
  const seconds = Math.max(0, Math.floor(value));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function openReport() {
  reportVisible.value = true;
}

function uploadVideo(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (file) startImport(file);
}

async function selectAsset() {
  const file = await files.pickAsset?.("video");
  if (file) startImport(file);
}

function startImport(file: File) {
  if (busy.value || connected.value) return;
  if (!file.size) return void ElMessage.error("视频文件不能为空");
  if (!file.type.startsWith("video/") && !/\.(mp4|m4v|mov|mkv|webm|avi|ts)$/i.test(file.name)) return void ElMessage.error("请选择视频文件");
  uploadJob = importVideo(file);
}

async function importVideo(file: File) {
  uploading.value = true;
  errorMessage.value = "";
  const directory = readDirectory();
  const canvasId = getCanvas?.()?.id;
  let workspace: WorkspaceFiles | undefined;
  let path: string | undefined;
  let committed = false;
  try {
    workspace = files.getWorkspaceFiles();
    path = await uploadNodeFile(workspace, id, file);
    if (disposed || directory !== readDirectory() || canvasId !== getCanvas?.()?.id || connected.value) return;
    const extension = file.name.split(".").at(-1)?.toLowerCase();
    const types: Record<string, string> = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska", webm: "video/webm", avi: "video/x-msvideo", ts: "video/mp2t" };
    uploadedSource.value = { url: path, mimeType: file.type || types[extension ?? ""] || "video/mp4" };
    committed = true;
  } catch (error) {
    if (!disposed) errorMessage.value = readError(error, "视频导入失败");
  } finally {
    if (!committed && workspace && path) {
      try { await workspace.remove(path); } catch (error) { ElMessage.error(readError(error, "未完成的视频导入清理失败")); }
    }
    uploading.value = false;
    uploadJob = undefined;
  }
}

function cancel() {
  if (!controller) return;
  cancelling.value = true;
  controller.abort();
}

async function cancelAndWait() {
  cancel();
  await job;
  await uploadJob;
}

function serializeAnalysisResult(result: AnalysisResult) {
  return {
    duration: result.duration,
    width: result.width,
    height: result.height,
    manifest: result.manifest,
    audio: result.audio ?? null,
    warning: result.warning ?? null,
    sceneCount: result.scenes.length,
    scenes: result.scenes.map(scene => ({
      index: scene.index,
      start: Number(scene.start.toFixed(3)),
      end: Number(scene.end.toFixed(3)),
      duration: Number((scene.end - scene.start).toFixed(3)),
      image: scene.image ?? null,
      video: scene.video ?? null,
      annotation: scene.annotation ?? null,
    })),
    overview: result.overview ?? null,
    ai: result.ai ?? null,
  };
}

function getConfig() {
  return {
    config: {
      method: settings.method,
      threshold: settings.threshold,
      minSceneSeconds: settings.minSceneSeconds,
      frames: settings.frames,
      clips: settings.clips,
      audio: settings.audio,
      aiEnabled: settings.aiEnabled,
      providerId: selectedModel.value?.providerId ?? "",
      modelId: selectedModel.value?.modelId ?? "",
      focus: settings.focus,
    },
    connected: connected.value,
    source: source.value ?? null,
    hasResult: lastResultMatches.value,
    models: models.value,
  };
}

function run() {
  if (busy.value || disposed || !source.value || !hasDimensions.value) return;
  job = executeAnalysis({ programmatic: false }).then(() => {}, () => {});
}

function runAi() {
  if (busy.value || disposed || !source.value || !lastResultMatches.value || !selectedModel.value) return;
  job = executeAiSummary({ programmatic: false }).then(() => {}, () => {});
}

async function enhanceResult(result: AnalysisResult, workspace: WorkspaceFiles, ffmpeg: BrowserFfmpegFactory, signal: AbortSignal, model: NodeAiModel, focus: string) {
  const { directory: workspaceDirectory } = await workspace.list();
  signal.throwIfAborted();
  const annotated = await analyzeSceneDescriptions({
    ai, model, ffmpeg, workspace, workspaceDirectory, source: source.value!.url, result, focus, signal,
    onProgress: (value, label) => {
      if (signal.aborted) return;
      progress.value = Math.max(0, Math.min(99, Math.round(value)));
      progressLabel.value = label;
    },
  });
  let applied = false;
  try {
    signal.throwIfAborted();
    await batchHistory(async () => {
      signal.throwIfAborted();
      resultNodes.annotate(annotated, result.manifest);
      lastResult.value = annotated;
      persist();
      applied = true;
    });
  } finally {
    if (!applied) await workspace.remove(annotated.manifest).catch(() => {});
  }
}

async function executeAiSummary(options: {
  providerId?: string;
  modelId?: string;
  focus?: string;
  signal?: AbortSignal;
  programmatic: boolean;
}) {
  options.signal?.throwIfAborted();
  if (disposed) throw new Error("节点已关闭");
  if (busy.value) throw new Error("逐帧拉片正在处理中，请稍后重试");
  if (!source.value) throw new Error("请先连接或设置要分析的视频");
  if (!lastResultMatches.value || !lastResult.value) throw new Error("请先执行本地分镜分析（runAnalysis），再执行 AI 总结");
  if (options.modelId !== undefined || !selectedModel.value) {
    await loadModels();
    options.signal?.throwIfAborted();
  }
  let model = selectedModel.value;
  if (options.modelId !== undefined) {
    model = findNodeModel(models.value, { providerId: options.providerId ?? "", modelId: options.modelId });
    if (!model) throw new Error("请选择 getConfig 返回的有效语言模型");
    settings.aiModel = getNodeModelKey(model);
  } else if (!model) {
    const first = modelGroups.value[0]?.models[0] ?? models.value[0];
    if (first) {
      model = first;
      settings.aiModel = getNodeModelKey(first);
    }
  }
  if (!model) throw new Error("请先选择支持图片理解的语言模型");
  if (options.focus !== undefined && (options.focus.trim().length > 0 || !settings.focus.trim())) {
    if (options.focus.trim().length > 2000) throw new Error("分析重点最多填写 2000 字");
    settings.focus = options.focus;
    focusModel.value = [[{ type: "Write", text: options.focus }]];
  } else if (settings.focus.trim().length > 2000) {
    throw new Error("分析重点最多填写 2000 字");
  }
  const result = lastResult.value;
  const focus = settings.focus;
  const externalSignal = options.signal;
  const current = controller = new AbortController();
  const forwardAbort = () => current.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) forwardAbort();
    else externalSignal.addEventListener("abort", forwardAbort, { once: true });
  }
  processing.value = true;
  cancelling.value = false;
  progress.value = 0;
  progressLabel.value = "准备 AI 辅助分析";
  errorMessage.value = "";
  const task = (async () => {
    try {
      const workspace = files.getWorkspaceFiles();
      const ffmpeg = await loadFfmpeg(current.signal);
      await enhanceResult(result, workspace, ffmpeg, current.signal, model, focus);
      progress.value = 100;
      if (!options.programmatic) {
        if (lastResult.value?.ai?.overviewError) ElMessage.warning("镜头分析已保存，可重试全片总结");
        else ElMessage.success("AI 分析报告已生成");
      }
      return {
        source: source.value!.url,
        result: serializeAnalysisResult(lastResult.value!),
        overviewError: lastResult.value?.ai?.overviewError ?? null,
      };
    } catch (error) {
      if (!current.signal.aborted) errorMessage.value = `本地结果已保留；${readError(error, "AI 分析失败")}`;
      if (options.programmatic) throw error;
    } finally {
      externalSignal?.removeEventListener("abort", forwardAbort);
      processing.value = false;
      cancelling.value = false;
      if (controller === current) controller = undefined;
      await nextTick();
      updateNodeInternals();
    }
  })();
  if (options.programmatic) job = task.then(() => {}, () => {});
  return task;
}

async function executeAnalysis(options: { signal?: AbortSignal; programmatic: boolean }) {
  options.signal?.throwIfAborted();
  if (disposed) throw new Error("节点已关闭");
  if (busy.value) throw new Error("逐帧拉片正在处理中，请稍后重试");
  if (!source.value) throw new Error("请先连接或设置要分析的视频");
  if (!hasDimensions.value) throw new Error("请至少勾选关键帧、视频片段或原音轨之一");
  if (settings.aiEnabled && !selectedModel.value) {
    await loadModels();
    options.signal?.throwIfAborted();
  }
  const video = source.value;
  const runSettings = { ...settings };
  const model = selectedModel.value;
  if (runSettings.aiEnabled && (!model || (!runSettings.frames && !runSettings.clips))) {
    const message = !model ? "请选择支持图片理解的模型" : "使用 AI 分析时，请勾选关键帧或视频片段";
    errorMessage.value = message;
    if (options.programmatic) throw new Error(message);
    return;
  }
  if (runSettings.aiEnabled && runSettings.focus.trim().length > 2000) {
    const message = "分析重点最多填写 2000 字";
    errorMessage.value = message;
    if (options.programmatic) throw new Error(message);
    return;
  }
  if (!Number.isFinite(runSettings.threshold) || runSettings.threshold <= 0 || runSettings.threshold > 255
    || !Number.isFinite(runSettings.minSceneSeconds) || runSettings.minSceneSeconds < 0 || runSettings.minSceneSeconds > 60) {
    const message = "请填写有效的画面变化幅度和最短镜头时长";
    errorMessage.value = message;
    if (options.programmatic) throw new Error(message);
    return;
  }
  const externalSignal = options.signal;
  const current = controller = new AbortController();
  const forwardAbort = () => current.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) forwardAbort();
    else externalSignal.addEventListener("abort", forwardAbort, { once: true });
  }
  processing.value = true;
  cancelling.value = false;
  progress.value = 0;
  progressLabel.value = "准备本地分析";
  errorMessage.value = "";
  preview?.pause();
  const directory = `assets/${id}/analysis${crypto.randomUUID().replaceAll("-", "")}`;
  let workspace: WorkspaceFiles | undefined;
  let directoryCreated = false;
  let committed = false;
  let createdIds: string[] = [];
  const previousResult = lastResult.value;
  const previousSource = resultSource.value;
  const task = (async () => {
    try {
      resultNodes.verify(runSettings);
      workspace = files.getWorkspaceFiles();
      const ffmpeg = await loadFfmpeg(current.signal);
      current.signal.throwIfAborted();
      for (const parent of ["assets", `assets/${id}`]) {
        await workspace.mkdir(parent).catch(error => { if (error?.response?.data?.data?.code !== "EEXIST") throw error; });
      }
      current.signal.throwIfAborted();
      await workspace.mkdir(directory);
      directoryCreated = true;
      const result = await analyzeVideo({
        ffmpeg, workspace, source: video.url, directory, ...runSettings, signal: current.signal,
        onProgress: (value, label) => {
          if (current.signal.aborted) return;
          progress.value = Math.max(0, Math.min(99, Math.round(value)));
          progressLabel.value = label;
        },
      });
      current.signal.throwIfAborted();
      await batchHistory(async () => {
        current.signal.throwIfAborted();
        try {
          createdIds = resultNodes.create(result);
          lastResult.value = result;
          resultSource.value = video.url;
          persist();
          committed = true;
        } catch (error) {
          resultNodes.remove(createdIds);
          lastResult.value = previousResult;
          resultSource.value = previousSource;
          persist();
          throw error;
        }
      });
      metadata.duration = result.duration;
      metadata.width = result.width;
      metadata.height = result.height;
      if (runSettings.aiEnabled && model) {
        progress.value = 0;
        progressLabel.value = "本地分镜已保存，开始 AI 分析";
        await enhanceResult(result, workspace, ffmpeg, current.signal, model, runSettings.focus);
      }
      progress.value = 100;
      if (!options.programmatic) {
        if (lastResult.value?.ai?.overviewError) ElMessage.warning("镜头分析已保存，可重试全片总结");
        else ElMessage.success(`分析完成，已识别 ${result.scenes.length} 个镜头`);
      }
      return {
        source: video.url,
        createdNodeIds: createdIds,
        result: serializeAnalysisResult(lastResult.value!),
      };
    } catch (error) {
      if (!current.signal.aborted) errorMessage.value = `${committed ? "本地结果已保留；" : ""}${readError(error, "") || "分析镜头失败"}`;
      if (options.programmatic) {
        if (current.signal.aborted) throw error;
        throw new Error(errorMessage.value || readError(error, "分析镜头失败"));
      }
    } finally {
      externalSignal?.removeEventListener("abort", forwardAbort);
      if (!committed && workspace && directoryCreated) {
        try { await workspace.remove(directory, true); }
        catch (error) {
          if ((error as { response?: { data?: { data?: { code?: string } } } })?.response?.data?.data?.code !== "ENOENT") {
            const cleanupError = readError(error, "临时文件清理失败");
            errorMessage.value = `${errorMessage.value ? `${errorMessage.value}；` : ""}${cleanupError}`;
          }
        }
      }
      processing.value = false;
      cancelling.value = false;
      if (controller === current) controller = undefined;
      await nextTick();
      updateNodeInternals();
    }
  })();
  if (options.programmatic) job = task.then(() => {}, () => {});
  return task;
}

nodeTools.register({
  name: "getConfig",
  description: "读取逐帧拉片节点的检测参数、提取维度、AI 辅助设置、当前视频来源与可选语言模型列表",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    signal?.throwIfAborted();
    await loadModels().catch(error => {
      if (signal?.aborted) throw error;
    });
    signal?.throwIfAborted();
    return {
      ...getConfig(),
      ...(modelError.value ? { modelError: modelError.value } : {}),
    };
  },
});

nodeTools.register({
  name: "setConfig",
  description: "修改逐帧拉片节点的分镜检测方式（adaptive/content）、变化幅度阈值 threshold、最短镜头秒数 minSceneSeconds、提取维度（frames/clips/audio）以及 AI 辅助开关、模型与分析重点 focus；不启动分析",
  parameters: z.strictObject({
    method: z.enum(["adaptive", "content"]).optional(),
    threshold: z.number().finite().gt(0).max(255).optional(),
    minSceneSeconds: z.number().finite().min(0).max(60).optional(),
    frames: z.boolean().optional(),
    clips: z.boolean().optional(),
    audio: z.boolean().optional(),
    aiEnabled: z.boolean().optional(),
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    focus: z.string().max(2000).optional(),
  }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    if (busy.value || disposed) throw new Error("逐帧拉片正在处理或节点已关闭，请稍后修改配置");
    // ACT: 严格模型常把未改的可选布尔/数值/字符串字段全部补为 false / 0 / ""；三项提取维度全 false 在业务上恒非法，据此识别整套占位并保留原设置。
    const allDimensionsFalse = args.frames === false && args.clips === false && args.audio === false;
    const effectiveFrames = allDimensionsFalse ? undefined : args.frames;
    const effectiveClips = allDimensionsFalse ? undefined : args.clips;
    const effectiveAudio = allDimensionsFalse ? undefined : args.audio;
    const effectiveAiEnabled = allDimensionsFalse && args.aiEnabled === false ? undefined : args.aiEnabled;
    const effectiveMinSceneSeconds = allDimensionsFalse && args.minSceneSeconds === 0 ? undefined : args.minSceneSeconds;
    const effectiveFocus = allDimensionsFalse && args.focus === "" ? undefined : args.focus;
    if (args.modelId !== undefined || effectiveAiEnabled) {
      await loadModels();
      signal?.throwIfAborted();
      if (busy.value || disposed) throw new Error("逐帧拉片正在处理或节点已关闭，请稍后修改配置");
    }
    const nextFrames = effectiveFrames ?? settings.frames;
    const nextClips = effectiveClips ?? settings.clips;
    const nextAudio = effectiveAudio ?? settings.audio;
    const nextAiEnabled = effectiveAiEnabled ?? settings.aiEnabled;
    if (!nextFrames && !nextClips && !nextAudio) {
      throw new Error("请至少启用 frames、clips、audio 中的一项");
    }
    if (nextAiEnabled && !nextFrames && !nextClips) {
      throw new Error("开启 AI 辅助分析时，必须至少启用 frames 或 clips");
    }
    let nextModelKey = settings.aiModel;
    if (args.modelId !== undefined) {
      const choice = findNodeModel(models.value, { providerId: args.providerId ?? "", modelId: args.modelId });
      if (!choice) throw new Error("请选择 getConfig 返回的有效语言模型");
      nextModelKey = getNodeModelKey(choice);
    }
    if (args.method !== undefined) {
      suppressMethodThresholdReset = args.threshold !== undefined;
      try {
        settings.method = args.method;
      } finally {
        suppressMethodThresholdReset = false;
      }
    }
    if (args.threshold !== undefined) settings.threshold = args.threshold;
    if (effectiveMinSceneSeconds !== undefined) settings.minSceneSeconds = effectiveMinSceneSeconds;
    settings.frames = nextFrames;
    settings.clips = nextClips;
    settings.audio = nextAudio;
    settings.aiEnabled = nextAiEnabled;
    settings.aiModel = nextModelKey;
    if (effectiveFocus !== undefined) {
      settings.focus = effectiveFocus;
      focusModel.value = [[{ type: "Write", text: effectiveFocus }]];
    }
    persist();
    return getConfig();
  },
});

nodeTools.register({
  name: "setVideo",
  description: "为未连线的逐帧拉片节点直接设置工作区内的视频文件，path 使用工作区相对路径",
  parameters: z.strictObject({
    path: z.string().min(1).max(4096),
    mimeType: z.string().regex(/^video\/[a-zA-Z0-9.+-]+$/).optional(),
  }),
  async execute({ path, mimeType }, { signal }) {
    signal?.throwIfAborted();
    if (busy.value || disposed) throw new Error("逐帧拉片正在处理或节点已关闭，请稍后重试");
    if (connected.value) throw new Error("已连接上游视频节点，请先断开连线后再直接设置视频");
    const normalized = path.trim().replaceAll("\\", "/");
    const resolvedMime = mimeType ?? getMediaMimeType({ name: normalized, type: "" });
    if (!resolvedMime.startsWith("video/")) throw new Error("无法识别有效的视频 MIME 类型，请显式传入 mimeType（如 video/mp4）");
    uploading.value = true;
    try {
      const content = await files.getWorkspaceFiles().read(normalized);
      signal?.throwIfAborted();
      if (!content.byteLength) throw new Error("视频文件不能为空");
      uploadedSource.value = { url: normalized, mimeType: resolvedMime };
      persist();
      return { source: uploadedSource.value };
    } finally {
      uploading.value = false;
    }
  },
});

nodeTools.register({
  name: "runAnalysis",
  description: "执行逐帧拉片分析，按当前配置切分镜头并在画布右侧生成关键帧/视频片段/原音轨节点（若启用 AI 辅助则一并完成逐镜头观察与全片总结），返回结构化分析结果与新建节点 ID",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    return executeAnalysis({ signal, programmatic: true });
  },
});

nodeTools.register({
  name: "runAiSummary",
  description: "基于当前视频已完成的本地分镜结果执行（或重试）逐镜头 AI 观察与全片叙事/节奏/剪辑总结；可选指定语言模型与分析重点 focus，返回完整结构化分析结果",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    focus: z.string().max(2000).optional(),
  }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
  async execute(args, { signal }) {
    return executeAiSummary({ ...args, signal, programmatic: true });
  },
});

nodeTools.register({
  name: "getAnalysisResult",
  description: "读取逐帧拉片节点最近一次保存的结构化分析结果，包括镜头时间表、关键帧/视频片段/音轨路径、逐镜头 AI 描述与全片总结",
  parameters: z.strictObject({}),
  execute() {
    if (!lastResult.value) {
      return {
        hasResult: false,
        matchesCurrentSource: false,
        source: source.value ?? null,
        resultSource: resultSource.value || null,
        result: null,
      };
    }
    return {
      hasResult: true,
      matchesCurrentSource: lastResultMatches.value,
      source: source.value ?? null,
      resultSource: resultSource.value || null,
      result: serializeAnalysisResult(lastResult.value),
    };
  },
});
</script>

<style scoped lang="scss">
.analysisContent {
  .nodeSkeleton.resized & {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;

    .videoArea {
      display: grid;
      flex: 1;
      min-height: 80px;
      grid-template: minmax(0, 1fr) / minmax(0, 1fr);
      --nodeMediaHeight: 100%;

      .uploadButton { height: 100%; }
    }

    > :not(.videoArea) { flex-shrink: 0; }
  }

  .videoArea {
    min-height: 144px;
    border-radius: var(--el-border-radius-base);
    overflow: hidden;
    .uploadButton {
      width: 100%; height: 144px; padding: 0; color: var(--el-text-color-secondary);
      :deep(> span) { display: flex; flex-direction: column; gap: 10px; }
    }
    .fileInput { display: none; }
  }
  .assetButton { width: 100%; margin: 4px 0 0; }
  .sourceInfo, .resultSummary { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--el-text-color-secondary); font-size: 11px; }
  .sourceInfo { padding: 8px 2px 2px; }
  .resultSummary { flex-wrap: wrap; padding: 4px 0 0; }
  .progressArea { padding: 10px 2px 0; }
  .statusText { margin: 6px 0 2px; color: var(--el-text-color-secondary); font-size: 11px; line-height: 1.5; }
  .warningMessage { margin: 6px 0 2px; color: var(--el-color-warning); font-size: 12px; line-height: 1.6; }
}
.promptCard {
  .promptHeader {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px;
    .dimensionOptions {
      display: flex; align-items: center; gap: 20px;
      .el-checkbox { margin-right: 0; }
      :deep(.el-checkbox__label) { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; }
    }
  }
  .promptHint { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--el-text-color-placeholder); font-size: 11px; line-height: 1.6; margin: 6px 0 10px; }
  .overLimit { color: var(--el-color-danger); }
  .localHint { margin: 12px 0 18px; color: var(--el-text-color-secondary); font-size: 12px; }
  .promptFooter {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    .modelSelect { width: 190px; min-width: 0; flex-shrink: 0;
      :deep(.el-select__wrapper) { gap: 6px; padding: 0; box-shadow: none; background: transparent; }
    }
    .localLabel { display: inline-flex; align-items: center; gap: 6px; color: var(--el-text-color-secondary); font-size: 12px; }
    .promptActions {
      display: flex; align-items: center; gap: 12px;
      .el-button { margin: 0; }
      .sendButton {
        height: 32px; padding: 0 12px;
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
.settingsFields {
  display: grid; gap: 12px; padding: 4px;
  .settingRow { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12px;
    .el-select, .el-input-number { width: 154px; }
  }
  .settingHint { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
}
.errorMessage { margin: 8px 0 2px; color: var(--el-color-danger); overflow-wrap: anywhere; font-size: 12px; line-height: 1.6; }
</style>
