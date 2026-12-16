<template>
  <nodeSkeleton
    v-bind="nodeProps"
    :processing="running || uploading"
    :topVisible="node.selected"
    :bottomVisible="node.selected"
    :bottomWidth="660"
    topWidth="max-content"
    :downloadUrl="previewUrl"
    :downloadName="outputFile?.url.split(/[\\/]/).at(-1)"
    :fullscreenVisible="false"
    style="width: 360px">
    <template #topActions>
      <el-button :icon="IconTextRecognition" :loading="transcribing" :disabled="busy || !outputFile" text title="语音转文字" aria-label="语音转文字" @click.stop="transcribe">语音转文字</el-button>
      <el-button v-if="transcribing" :icon="IconPlayerStop" text title="取消转文字" aria-label="取消转文字" @click.stop="cancelTranscription">取消</el-button>
      <el-button :icon="IconScissors" :disabled="busy || !previewUrl" text title="剪辑音频" aria-label="剪辑音频" @click.stop="actions?.open('audioClip', $event)">剪辑音频</el-button>
      <el-button :icon="IconGauge" :disabled="busy || !previewUrl" text title="调整播放速度" aria-label="调整播放速度" @click.stop="actions?.open('audioSpeed', $event)">调整播放速度</el-button>
      <el-button :icon="IconTransfer" :loading="uploading" :disabled="busy" text title="替换音频" aria-label="替换音频" @click.stop="toolMenu?.replaceSource('替换音频')">替换音频</el-button>
      <mediaToolMenu ref="toolMenu" :tools="actions?.audioSourceTools ?? []" :source="outputFile" sourceKind="audio" :importSource="setAudioFile" :disabled="busy" @select="actions?.openTool($event)" />
    </template>
    <div class="audioContent nopan">
      <audioPlayer v-if="previewUrl" ref="player" v-model:pcmOptions="pcmOptions" class="audioPreview" :src="previewUrl" :mimeType="outputFile?.mimeType" @loadedmetadata="updateNodeInternals" />
      <div v-else class="audioEmpty" role="img" aria-label="暂无生成音频"><icon-music-bolt :size="48" stroke="1.25" aria-hidden="true" /></div>
    </div>
    <template #bottom>
      <el-card class="promptCard" shadow="never" :bodyStyle="{ padding: '14px 16px 12px' }">
        <div v-if="isSeedAudio" class="seedAudioHeader nodrag nopan" @pointerdown.stop @mousedown.stop @dblclick.stop>
          <el-segmented
            v-model="data.audioMode"
            class="modeSegmented"
            size="small"
            :options="seedModeSegmentOptions"
            :disabled="busy"
            aria-label="Seed Audio 生成模式" />
          <div class="headerMeta">
            <span v-if="seedReferenceSummaryText" class="metaChip">{{ seedReferenceSummaryText }}</span>
            <span class="charCounter" :class="{ overLimit: seedPromptOverLimit }" :title="`当前共 ${seedPromptLength} 字，上限 ${seedMaxPromptLength} 字`">
              {{ seedPromptLength }} / {{ seedMaxPromptLength }}
            </span>
          </div>
        </div>

        <referenceItem v-if="refList.length" v-model="refList" @preview="setReferencePreview" @remove="removeReference" />

        <div v-if="activeNotice" class="referenceNotice nodrag nopan" :class="activeNotice.level" role="status" @pointerdown.stop @mousedown.stop>
          <component :is="activeNotice.level === 'info' ? IconInfoCircle : IconAlertTriangle" :size="14" class="noticeIcon" aria-hidden="true" />
          <span class="noticeText">{{ activeNotice.text }}</span>
          <el-button
            v-if="activeNotice.actionLabel"
            text
            size="small"
            class="noticeAction"
            :disabled="busy"
            @click="activeNotice.onAction?.()">
            {{ activeNotice.actionLabel }}
          </el-button>
        </div>

        <voiceDesignPanel
          v-if="isSeedAudio && data.audioMode === 'voice-design'"
          v-model="data.voiceDesign"
          :disabled="busy"
          :audioReferenceCount="referenceSummary.audioCount"
          :selectedVoiceLabel="selectedVoiceMeta?.displayLabel"
          @clearVoice="data.voice = ''" />

        <div v-if="isSeedAudio && data.audioMode === 'voice-design'" class="scriptSectionLabel">
          <span>朗读台词与表演指令</span>
          <span class="scriptHint">上方定义音色特征，下方填写台词与停顿/情绪要求</span>
        </div>

        <promptInput
          v-model="data.promptModel"
          v-model:text="data.prompt"
          :references="referenceMentions"
          :materials="materialMentions"
          :selectMaterial="selectMaterialReference"
          :selectAsset="selectAssetReference"
          :placeholder="promptPlaceholder"
          expandable />

        <div class="promptFooter">
          <modelSelect
            :empty="!models.length"
            :modelValue="selectedModel ? data.model : ''"
            class="modelSelect"
            :class="{ compactSelect: isSeedAudio }"
            filterable
            :loading="modelsLoading"
            :disabled="busy"
            placeholder="选择模型"
            aria-label="音频生成模型"
            noDataText="暂无可用音频模型，请先登录账号"
            placement="top-start"
            @update:modelValue="selectModel"
            @visibleChange="(visible: boolean) => visible && loadModels(true).catch(error => showNodeError(error, '模型读取失败'))">
            <template v-if="!selectedModel" #prefix><icon-music-bolt :size="17" /></template>
            <template #label="{ label }"><modelLabel :label="label" :providerId="selectedModel?.providerId" :modelId="selectedModel?.modelId" /></template>
            <el-option-group v-for="provider in modelGroups" :key="provider.id" :label="provider.label">
              <el-option v-for="item in provider.models" :key="item.modelId" :label="item.label" :value="getNodeModelKey(item)">
                <modelLabel :label="item.label" :providerId="item.providerId" :modelId="item.modelId" />
              </el-option>
            </el-option-group>
          </modelSelect>

          <template v-if="isSeedAudio">
            <span class="seedStatusBadge" :class="{ activeDesign: data.audioMode === 'voice-design' && hasVoiceDesign }" :title="seedFooterStatusTitle">
              <component :is="seedFooterStatusIcon" :size="13" aria-hidden="true" />
              <span>{{ seedFooterStatusText }}</span>
            </span>
            <voicePicker
              v-model="data.voice"
              :voices="selectedModel?.voices"
              :mode="data.audioMode"
              :required="seedScenario === 'text-reading'"
              :disabled="busy || !selectedModel" />
            <generationSettings
              v-if="selectedModel?.rules?.length"
              v-model:language="data.language"
              v-model:sampleRate="data.sampleRate"
              v-model:format="data.format"
              v-model:other="data.other"
              :model="selectedModel"
              hideBasicControls
              :disabled="busy || !selectedModel" />
          </template>
          <generationSettings
            v-else
            v-model:language="data.language"
            v-model:sampleRate="data.sampleRate"
            v-model:format="data.format"
            v-model:other="data.other"
            :model="selectedModel"
            :disabled="busy || !selectedModel" />

          <div class="generationActions">
            <mediaPrice v-if="generationInput" :quote="mediaQuote" />
            <el-button
              class="sendButton"
              :icon="running ? IconPlayerStop : IconArrowUp"
              :disabled="costBlocked || cancelling || deleting || uploading || transcribing || actions?.processing || (!generating && !pendingRecovery && (!canSubmitBase || !selectedModel))"
              :title="sendButtonTitle"
              :aria-label="sendButtonTitle"
              @click="running ? generationState.cancel().catch(error => showNodeError(error, '停止生成失败')) : startGeneration().catch(error => showNodeError(error, '音频生成失败'))" />
          </div>
        </div>
      </el-card>
    </template>
  </nodeSkeleton>
  <audioActions ref="actions" v-model:pcmOptions="pcmOptions" :file="outputFile" :src="previewUrl" :disabled="generating || deleting || uploading || transcribing" @pause="player?.pause()" />
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from "vue";
import { ElButton, ElCard, ElOption, ElOptionGroup, ElSegmented } from "element-plus";
import {
  IconAlertTriangle,
  IconArrowUp,
  IconFileText,
  IconGauge,
  IconInfoCircle,
  IconMovie,
  IconMusicBolt,
  IconPlayerStop,
  IconScissors,
  IconTextRecognition,
  IconTransfer,
  IconWand,
} from "@tabler/icons-vue";
import {
  findNodeModel,
  getNodeModelIdentity,
  getNodeModelKey,
  nodeSkeleton,
  nodeTools,
  useNode,
  useNodeInputs,
  useNodeModelMemory,
  useNodeModelSelection,
  z,
  type AudioScenario,
  type NodeAudioRequest,
  type NodeHandle,
  type NodeInputValue,
  type NodeMediaModel,
} from "@wauleflow/nodes-scaffold/runtime";
import { groupNodeModels } from "@wauleflow/node-shared/groupNodeModels";
import modelLabel from "@wauleflow/node-shared/modelLabel";
import modelSelect from "@wauleflow/node-shared/modelSelect";
import { showNodeError } from "@wauleflow/node-shared/showNodeError";
import { useNodeGeneration } from "@wauleflow/node-shared/useNodeGeneration";
import { useAudioTranscription } from "@wauleflow/node-shared/useAudioTranscription";
import { getMediaMimeType } from "@wauleflow/node-shared/mediaTypes";
import type { PcmOptions } from "@wauleflow/node-shared/pcmPreview";
import { useNodeReferences } from "@wauleflow/node-shared/useNodeReferences";
import { getModelFormValues, useModelForm } from "@wauleflow/node-shared/useModelForm";
import audioPlayer from "@wauleflow/node-audio/audioPlayer";
import audioActions from "@wauleflow/node-audio/audioActions";
import { registerAudioNodeTools } from "@wauleflow/node-audio/registerAudioNodeTools";
import mediaToolMenu from "@wauleflow/node-shared/mediaToolMenu";
import promptInput from "@wauleflow/node-shared/promptInput";
import referenceItem from "@wauleflow/node-shared/referenceItem";
import mediaPrice from "@wauleflow/node-shared/mediaPrice";
import { useMediaPrice } from "@wauleflow/node-shared/useMediaPrice";
import generationSettings from "./components/generationSettings.vue";
import voicePicker from "./components/voicePicker.vue";
import voiceDesignPanel from "./components/voiceDesignPanel.vue";
import { formatOptions, languageOptions, sampleRateOptions } from "./audioSettings";
import {
  buildVoiceDesignPayload,
  buildVoiceDesignSummary,
  canConnectAudioReferences,
  composeBasePrompt,
  composeSeedAudioPrompt,
  countPromptChars,
  getScenarioForMode,
  getScenarioLimit,
  getVoiceCategoryTabs,
  hasVoiceDesignContent,
  isSeedAudioMode,
  isSeedAudioModel,
  normalizeAudioVoices,
  normalizeVoiceDesign,
  resolveDefaultVoiceId,
  resolveSeedAudioConfigPatch,
  resolveVoiceSelection,
  sanitizeVoiceDesignPatch,
  seedAudioModeOptions,
  summarizeAudioReferences,
  validateSeedAudioGeneration,
  type SeedAudioMode,
  type VoiceDesignConfig,
  type VoiceDesignPatch,
} from "./seedAudio";

defineOptions({
  inheritAttrs: false,
  icon: IconMusicBolt,
  handles: [
    { id: "in", type: "target", dataType: ["IMAGE", "VIDEO", "AUDIO", "STRING"], label: "图片、视频、音频、文本输入" },
    { id: "audio", type: "source", dataType: "AUDIO", label: "音频输出" },
  ] satisfies NodeHandle[],
});

const { id, node, nodeProps, nodeEvent, outputs, files, ai, updateNodeInternals } = useNode({ label: "音频生成", onModelsChanged: () => void refreshProviderModels() });
type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;
type AudioNodeData = {
  prompt: string;
  promptModel: PromptModel;
  model: string;
  language: string;
  sampleRate: number;
  format: string;
  audioMode: SeedAudioMode;
  voice: string;
  voiceDesign: VoiceDesignConfig;
  other: Record<string, unknown>;
};

const data = computed(() => node.data as AudioNodeData);
data.value.prompt ??= "";
data.value.promptModel ??= [];
data.value.model ??= "";
data.value.language ??= "zh-CN";
data.value.sampleRate ??= 24000;
data.value.format ??= "wav";
data.value.audioMode = isSeedAudioMode(data.value.audioMode) ? data.value.audioMode : "omni-dubbing";
data.value.voice = typeof data.value.voice === "string" ? data.value.voice : "";
data.value.voiceDesign = normalizeVoiceDesign(data.value.voiceDesign);
data.value.other ??= {};

const { refList, referenceMentions, materialMentions, selectMaterialReference, selectAssetReference, setReferencePreview, removeReference } = useNodeReferences();
const models = shallowRef<NodeMediaModel[]>([]);
const modelsLoading = ref(false);
const uploading = ref(false);
const deleting = ref(false);
const toolMenu = ref<InstanceType<typeof mediaToolMenu>>();
const player = ref<InstanceType<typeof audioPlayer>>();
const actions = ref<InstanceType<typeof audioActions>>();
const outputFile = computed(() => outputs.value.audio?.dataType === "AUDIO" ? outputs.value.audio.value : undefined);
const pcmOptions = ref<Partial<PcmOptions>>({});
watch(() => outputFile.value?.url, () => { pcmOptions.value = {}; }, { flush: "sync" });
const { processing: transcribing, transcribe, transcribeAsync, cancel: cancelTranscription, cancelAndWait: cancelTranscriptionAndWait } = useAudioTranscription(outputFile);

let disposed = false;
let generationController: AbortController | undefined;
let generation: Promise<void> | undefined;
let modelsRequest: Promise<void> | undefined;
let modelsRefreshPending = false;

const selectedModel = useNodeModelSelection(models, computed({ get: () => data.value.model, set: value => { data.value.model = value; } }));
const modelMemory = useNodeModelMemory("audio");
useModelForm(data, selectedModel);
const modelGroups = computed(() => groupNodeModels(models.value));
const isSeedAudio = computed(() => isSeedAudioModel(selectedModel.value));
const seedScenario = computed<AudioScenario>(() => getScenarioForMode(data.value.audioMode));
const seedLimit = computed(() => getScenarioLimit(selectedModel.value, seedScenario.value));
const normalizedVoices = computed(() => normalizeAudioVoices(selectedModel.value?.voices));
const selectedVoiceMeta = computed(() => normalizedVoices.value.find(item => item.voice === data.value.voice));
const seedModeSegmentOptions = seedAudioModeOptions.map(item => ({ label: item.label, value: item.value }));
const hasVoiceDesign = computed(() => hasVoiceDesignContent(data.value.voiceDesign));
const referenceSummary = computed(() => summarizeAudioReferences(refList.value));

watch([selectedModel, () => data.value.audioMode], ([choice, mode]) => {
  if (!choice || !isSeedAudioModel(choice)) return;
  const voices = normalizeAudioVoices(choice.voices);
  if (data.value.voice && voices.length && !voices.some(item => item.voice === data.value.voice)) {
    data.value.voice = "";
  }
  const scenario = getScenarioForMode(mode);
  const limit = getScenarioLimit(choice, scenario);
  if (scenario === "text-reading" && limit.voiceRequired && !data.value.voice && voices.length) {
    data.value.voice = resolveDefaultVoiceId(voices);
  }
}, { immediate: true, flush: "sync" });

const basePrompt = computed(() => composeBasePrompt(data.value.prompt, refList.value));
const generationPrompt = computed(() => isSeedAudio.value
  ? composeSeedAudioPrompt(data.value.audioMode, data.value.prompt, refList.value, data.value.voiceDesign)
  : basePrompt.value);

const seedPromptLength = computed(() => countPromptChars(generationPrompt.value));
const seedMaxPromptLength = computed(() => seedLimit.value.maxPromptLength);
const seedPromptOverLimit = computed(() => isSeedAudio.value && seedPromptLength.value > seedMaxPromptLength.value);
const canSubmitBase = computed(() => Boolean(basePrompt.value));

const seedValidation = computed(() => {
  if (!isSeedAudio.value || !selectedModel.value) return undefined;
  return validateSeedAudioGeneration({
    model: selectedModel.value,
    mode: data.value.audioMode,
    userPrompt: data.value.prompt,
    voice: data.value.voice,
    voiceDesign: data.value.voiceDesign,
    references: refList.value,
  });
});

const promptPlaceholder = computed(() => {
  if (!isSeedAudio.value) return "描述您想要的音频效果或输入待朗读文本";
  if (data.value.audioMode === "text-reading") return "输入待朗读的文本内容（最多 300 字，需选择官方音色）";
  if (data.value.audioMode === "voice-design") return "输入需要该音色朗读的台词与停顿、情绪等表演指令（最多 10,000 字）";
  return "描述配音内容、情感、节奏与环境音效，可用 @ 引用已连入的参考视频/音频/图片或文本（最多 10,000 字）";
});

const seedReferenceSummaryText = computed(() => {
  if (!isSeedAudio.value) return "";
  const summary = referenceSummary.value;
  if (data.value.audioMode === "text-reading") {
    return summary.mediaCount > 0 ? `已连 ${summary.mediaCount} 个素材（将忽略）` : "纯文本朗读";
  }
  const parts: string[] = [];
  if (summary.videoCount > 0) parts.push(`视频 ${summary.videoCount}/${seedLimit.value.maxVideos}`);
  if (summary.audioCount > 0) parts.push(`音频 ${summary.audioCount}/${seedLimit.value.maxAudios}`);
  if (summary.imageCount > 0) parts.push(`图片 ${summary.imageCount}/${seedLimit.value.maxImages}`);
  if (parts.length) return parts.join(" · ");
  return data.value.audioMode === "voice-design" ? "可连 1–6 条参考音频" : "可连 1视频 / 6音频 或 1图片";
});

const seedFooterStatusIcon = computed(() => {
  if (data.value.audioMode === "voice-design") return IconWand;
  if (data.value.audioMode === "text-reading") return IconFileText;
  return IconMovie;
});

const seedFooterStatusText = computed(() => {
  if (data.value.audioMode === "text-reading") return "文本朗读";
  if (data.value.audioMode === "voice-design") {
    return hasVoiceDesign.value ? "已设计声线" : "音色设计";
  }
  return referenceSummary.value.videoCount > 0 ? "视频配音" : "多模态配音";
});

const seedFooterStatusTitle = computed(() => {
  if (data.value.audioMode === "voice-design") {
    const summary = buildVoiceDesignSummary(data.value.voiceDesign);
    return summary ? `音色设计：${summary}` : "音色设计模式（omni-dubbing）";
  }
  if (data.value.audioMode === "text-reading") return "文本朗读模式（text-reading），上限 300 字";
  return referenceSummary.value.videoCount > 0
    ? "多模态配音模式（omni-dubbing，含参考视频计费档）"
    : "多模态配音模式（omni-dubbing）";
});

type ReferenceNotice = {
  level: "error" | "warning" | "info";
  text: string;
  actionLabel?: string;
  onAction?: () => void;
};

const activeNotice = computed<ReferenceNotice | null>(() => {
  const summary = referenceSummary.value;
  if (!isSeedAudio.value) {
    if (summary.videoCount > 0) {
      return { level: "error", text: "当前音频模型不支持参考视频，请移除参考视频或切换至 Seed Audio 1.5 模型" };
    }
    if (summary.imageCount + summary.audioCount > 1) {
      return { level: "error", text: "图片和音频不能同时引用，且合计最多引用 1 个；文本数量不限" };
    }
    return null;
  }

  if (seedScenario.value === "text-reading") {
    if (seedPromptOverLimit.value) {
      return {
        level: "error",
        text: `当前文本共 ${seedPromptLength.value} 字，超过文本朗读 ${seedMaxPromptLength.value} 字上限`,
        actionLabel: "切至多模态配音",
        onAction: () => { data.value.audioMode = "omni-dubbing"; },
      };
    }
    if (summary.mediaCount > 0) {
      return {
        level: "warning",
        text: "文本朗读不支持参考素材，可切换至多模态配音（继续朗读将忽略已连入素材）",
        actionLabel: "切换至多模态配音",
        onAction: () => { data.value.audioMode = "omni-dubbing"; },
      };
    }
    return null;
  }

  if (seedLimit.value.imageExclusiveWithAudioVideo && summary.imageCount > 0 && (summary.videoCount > 0 || summary.audioCount > 0)) {
    return { level: "error", text: "参考图片与参考视频、参考音频互斥，请移除参考图片或音视频后再生成" };
  }
  if (summary.imageCount > seedLimit.value.maxImages) {
    return { level: "error", text: `参考图片最多支持 ${seedLimit.value.maxImages} 张，当前已连接 ${summary.imageCount} 张` };
  }
  if (summary.videoCount > seedLimit.value.maxVideos) {
    return { level: "error", text: `参考视频最多支持 ${seedLimit.value.maxVideos} 条，当前已连接 ${summary.videoCount} 条` };
  }
  if (summary.audioCount > seedLimit.value.maxAudios) {
    return { level: "error", text: `参考音频最多支持 ${seedLimit.value.maxAudios} 条，当前已连接 ${summary.audioCount} 条` };
  }
  if (seedPromptOverLimit.value) {
    return { level: "error", text: `当前提示词共 ${seedPromptLength.value} 字，超过 ${seedMaxPromptLength.value} 字上限，请精简内容` };
  }
  if (data.value.audioMode === "omni-dubbing" && summary.videoCount > 0) {
    return { level: "info", text: "已关联参考视频（按含参考视频档位计费），支持叠加最多 6 条参考音频，与参考图片互斥" };
  }
  if (data.value.audioMode === "omni-dubbing" && summary.imageCount > 0) {
    return { level: "info", text: "已关联参考图片（1/1），参考图片与参考视频、参考音频互斥" };
  }
  return null;
});

const generationInput = computed<Omit<NodeAudioRequest, "directory"> | undefined>(() => {
  const choice = selectedModel.value;
  if (!choice) return;
  if (isSeedAudio.value) {
    const scenario = seedScenario.value;
    const allowMedia = scenario === "omni-dubbing";
    const images = allowMedia ? refList.value.flatMap(item => item.dataType === "IMAGE" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []) : [];
    const videos = allowMedia ? refList.value.flatMap(item => item.dataType === "VIDEO" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []) : [];
    const audios = allowMedia ? refList.value.flatMap(item => item.dataType === "AUDIO" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []) : [];
    const voiceDesignPayload = data.value.audioMode === "voice-design" ? buildVoiceDesignPayload(data.value.voiceDesign) : undefined;
    const other: Record<string, unknown> = {
      ...data.value.other,
      scenario,
      ...(voiceDesignPayload ? { voiceDesign: voiceDesignPayload } : {}),
    };
    return {
      ...getNodeModelIdentity(choice),
      prompt: generationPrompt.value,
      ...(data.value.voice.trim() ? { voice: data.value.voice.trim() } : {}),
      other,
      outputDirectory: `assets/${id}`,
      ...(images.length ? { images } : {}),
      ...(videos.length ? { videos } : {}),
      ...(audios.length ? { audios } : {}),
    };
  }
  return {
    ...getNodeModelIdentity(choice),
    prompt: generationPrompt.value,
    language: data.value.language,
    sampleRate: data.value.sampleRate,
    format: data.value.format,
    ...(data.value.voice.trim() && choice.voices?.length ? { voice: data.value.voice.trim() } : {}),
    other: Object.keys(data.value.other).length ? { ...data.value.other } : undefined,
    outputDirectory: `assets/${id}`,
    images: refList.value.flatMap(item => item.dataType === "IMAGE" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []),
    audios: refList.value.flatMap(item => item.dataType === "AUDIO" && item.value ? [{ path: item.value.url, mimeType: item.value.mimeType }] : []),
  };
});

const mediaQuote = useMediaPrice(ai, "audio", () => generationInput.value, () => selectedModel.value?.supportsPrice === true);
const generationState = useNodeGeneration(outputs, () => generationController?.abort(), { ai, models, quote: mediaQuote });
const { generating, running, costBlocked, pendingRecovery, cancelling } = generationState;
const busy = computed(() => generating.value || uploading.value || deleting.value || transcribing.value || !!actions.value?.processing);
watch(busy, value => { if (!value && modelsRefreshPending) void refreshProviderModels(); });
const previewUrl = files.useFileUrl(outputFile, error => showNodeError(error, "音频读取失败"));

const sendButtonTitle = computed(() => {
  if (running.value) return "停止生成";
  if (pendingRecovery.value) return "复查任务";
  if (isSeedAudio.value && seedValidation.value && !seedValidation.value.valid) {
    return seedValidation.value.errors[0] || "生成音频";
  }
  return "生成音频";
});

function referencesAllowed(values: NodeInputValue[]) {
  return canConnectAudioReferences(selectedModel.value, data.value.audioMode, values);
}

const inputs = useNodeInputs();
nodeEvent.on("canConnect", (connection, context) => referencesAllowed(inputs.getConnectionValues("in", connection, context)));

onMounted(() => {
  window.addEventListener("wauleflow:plugin-installed", refreshProviderModels);
  window.addEventListener("wauleflow:provider-config-changed", refreshProviderModels);
  void refreshProviderModels();
});
onScopeDispose(() => {
  disposed = true;
  window.removeEventListener("wauleflow:plugin-installed", refreshProviderModels);
  window.removeEventListener("wauleflow:provider-config-changed", refreshProviderModels);
  generationController?.abort();
});

async function refreshProviderModels(event?: Event) {
  if (event?.type === "wauleflow:plugin-installed" && (event as CustomEvent<{ type?: string }>).detail?.type !== "provider") return;
  modelsRefreshPending = true;
  if (disposed || busy.value) return;
  try {
    await modelsRequest;
    if (disposed || busy.value) return;
    modelsRefreshPending = false;
    await loadModels();
  } catch (error) {
    if (!disposed) showNodeError(error, "模型读取失败");
  }
}

function loadModels(fresh = false) {
  if (modelsRequest) return modelsRequest;
  modelsLoading.value = true;
  modelsRequest = ai.getMediaModels(undefined, fresh).then(items => {
    if (disposed) return;
    if (busy.value) {
      modelsRefreshPending = true;
      return;
    }
    models.value = items.filter(item => item.type === "audio");
    // ACT: 仅空配置选择默认模型（优先上次手动选择的），临时不可用的模型保持原选择，避免静默换供应商。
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

async function startGeneration() {
  if (cancelling.value) throw new Error("任务正在取消，请稍后重试");
  if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后重试");
  if (pendingRecovery.value) {
    generation = generationState.resume().catch(error => showNodeError(error, "音频任务复查失败"));
    return { status: "generating" };
  }
  const choice = selectedModel.value;
  const input = generationInput.value;
  if (!choice || !input) throw new Error("请先选择音频模型");

  if (isSeedAudio.value) {
    const validation = validateSeedAudioGeneration({
      model: choice,
      mode: data.value.audioMode,
      userPrompt: data.value.prompt,
      voice: data.value.voice,
      voiceDesign: data.value.voiceDesign,
      references: refList.value,
    });
    if (!validation.valid) throw new Error(validation.errors[0]);
  } else {
    if (!generationPrompt.value) throw new Error("请输入生成提示词或待朗读文本");
    if (referenceSummary.value.videoCount > 0) throw new Error("当前音频模型不支持参考视频，请移除参考视频或切换至 Seed Audio 1.5 模型");
    if (!referencesAllowed(refList.value)) throw new Error("图片和音频不能同时引用，且合计最多引用一个；文本数量不限");
    if (refList.value.some(item => item.value === undefined)) throw new Error("引用节点暂无内容，请先补充引用内容");
    if (!languageOptions.some(item => item.value === data.value.language) || !sampleRateOptions.includes(data.value.sampleRate) || !formatOptions.includes(data.value.format)) {
      throw new Error("请重新选择有效的语种、采样率和输出格式");
    }
  }

  const controller = new AbortController();
  generationController = controller;
  generation = generationState.run(async directory => {
    const [result] = await generationState.generate("audio", { ...input, directory }, controller.signal);
    controller.signal.throwIfAborted();
    if (!result) throw new Error("供应商未返回音频");
    outputs.value.audio = { dataType: "AUDIO", value: { url: result.path, mimeType: result.mimeType } };
  }).catch(error => showNodeError(error, "音频生成失败")).finally(() => {
    generationController = undefined;
  });
  return { status: "generating" };
}

async function setAudioFile(file: File, canCommit?: () => boolean): Promise<string | void> {
  if (canCommit && !canCommit()) return;
  if (busy.value || disposed) return;
  const mimeType = getMediaMimeType(file);
  if (!mimeType.startsWith("audio/")) return void showNodeError("请选择音频文件", "音频替换失败");
  if (!file.size) return void showNodeError("音频不能为空", "音频替换失败");
  uploading.value = true;
  try {
    const workspace = files.getWorkspaceFiles();
    const url = await files.uploadFile(file);
    if (canCommit && (disposed || !canCommit())) return;
    if (disposed) {
      await workspace.remove(url);
      return;
    }
    // ACT: 替换不删除旧音频，保留复制节点与撤销记录的文件引用。
    outputs.value.audio = { dataType: "AUDIO", value: { url, mimeType } };
    return url;
  } catch (error) {
    showNodeError(error, "音频替换失败");
  } finally {
    uploading.value = false;
  }
}

nodeEvent.on("save", reason => {
  if (uploading.value || (reason === "reload" && busy.value)) throw new Error("音频处理中，请完成或取消后再刷新节点");
});
nodeEvent.on("delete", async () => {
  if (uploading.value) throw new Error("音频正在替换，请稍后删除节点");
  deleting.value = true;
  try {
    await generationState.cancel(false);
    await Promise.all([generation, actions.value?.cancelAndWait(), cancelTranscriptionAndWait()]);
    await files.removeNodeFiles();
  } finally {
    deleting.value = false;
  }
});

function getConfig() {
  const seedActive = isSeedAudio.value;
  const currentLimit = seedLimit.value;
  const currentScenario = seedScenario.value;
  return {
    config: {
      providerId: selectedModel.value?.providerId ?? "",
      modelId: selectedModel.value?.modelId ?? "",
      language: data.value.language,
      sampleRate: data.value.sampleRate,
      format: data.value.format,
      ...(seedActive ? {
        mode: data.value.audioMode,
        scenario: currentScenario,
        voice: data.value.voice,
        voiceLabel: selectedVoiceMeta.value?.displayLabel ?? "",
        voiceDesign: { ...data.value.voiceDesign, traits: [...data.value.voiceDesign.traits] },
      } : (data.value.voice ? { voice: data.value.voice } : {})),
      other: { ...data.value.other },
    },
    models: models.value,
    languages: languageOptions,
    sampleRates: sampleRateOptions,
    formats: formatOptions,
    inputLimits: seedActive
      ? {
          text: "unlimited",
          scenario: currentScenario,
          maxPromptLength: currentLimit.maxPromptLength,
          voiceRequired: currentLimit.voiceRequired,
          maxImages: currentLimit.maxImages,
          maxAudios: currentLimit.maxAudios,
          maxVideos: currentLimit.maxVideos,
          imageExclusiveWithAudioVideo: currentLimit.imageExclusiveWithAudioVideo,
        }
      : { text: "unlimited", imageOrAudio: 1, videos: 0 },
    ...(seedActive ? {
      seedAudio: {
        modes: seedAudioModeOptions,
        voiceCategories: getVoiceCategoryTabs(normalizedVoices.value, {}),
        currentReferences: referenceSummary.value,
      },
    } : {}),
  };
}

const voiceDesignToolSchema = z.strictObject({
  gender: z.string().min(1).max(32).optional(),
  age: z.string().min(1).max(32).optional(),
  accent: z.string().min(1).max(64).optional(),
  emotion: z.string().min(1).max(64).optional(),
  traits: z.array(z.string().min(1).max(32)).min(1).max(12).optional(),
  description: z.string().min(1).max(500).optional(),
  reset: z.boolean().optional(),
});

type AudioConfigPatch = {
  providerId?: string;
  modelId?: string;
  language?: string;
  sampleRate?: number;
  format?: string;
  mode?: SeedAudioMode;
  scenario?: AudioScenario;
  voice?: string;
  voiceDesign?: VoiceDesignPatch;
  other?: Record<string, unknown>;
};

async function applyAudioConfig(args: AudioConfigPatch, signal: AbortSignal | undefined, allowFallbackModel: boolean) {
  signal?.throwIfAborted();
  if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后修改配置");
  await loadModels();
  signal?.throwIfAborted();
  if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后修改配置");
  const choice = args.modelId === undefined
    ? (selectedModel.value ?? (allowFallbackModel ? (modelGroups.value[0]?.models[0] ?? models.value[0]) : undefined))
    : findNodeModel(models.value, { providerId: args.providerId ?? "", modelId: args.modelId });
  if (!choice) throw new Error(allowFallbackModel ? "暂无可用的音频模型，请先登录账号同步云端模型" : "请选择 getConfig 返回的有效音频模型");

  const sameModel = choice === selectedModel.value;
  const targetIsSeedAudio = isSeedAudioModel(choice);

  if (args.language !== undefined && !languageOptions.some(item => item.value === args.language)) throw new Error("请选择 getConfig 返回的有效语种");
  if (args.sampleRate !== undefined && !sampleRateOptions.includes(args.sampleRate)) throw new Error("请选择 getConfig 返回的有效采样率");
  if (args.format !== undefined && !formatOptions.includes(args.format)) throw new Error("请选择 getConfig 返回的有效输出格式");

  if (targetIsSeedAudio) {
    const resolved = resolveSeedAudioConfigPatch(
      choice,
      { audioMode: data.value.audioMode, voice: data.value.voice, voiceDesign: data.value.voiceDesign },
      { mode: args.mode, scenario: args.scenario, voice: args.voice, voiceDesign: args.voiceDesign, other: args.other },
      sameModel,
    );
    const other = getModelFormValues(choice, sameModel ? data.value.other : {}, resolved.remainingOther);
    data.value.model = getNodeModelKey(choice);
    data.value.audioMode = resolved.audioMode;
    data.value.voice = resolved.voice;
    data.value.voiceDesign = resolved.voiceDesign;
    if (args.language !== undefined) data.value.language = args.language;
    if (args.sampleRate !== undefined) data.value.sampleRate = args.sampleRate;
    if (args.format !== undefined) data.value.format = args.format;
    data.value.other = other;
    return getConfig();
  }

  if (args.mode !== undefined || args.scenario !== undefined || sanitizeVoiceDesignPatch(args.voiceDesign) !== undefined) {
    throw new Error("当前模型不支持 Seed Audio 场景或音色设计配置，请先选择 seed-audio-1.5 模型");
  }
  let nextVoice = sameModel ? data.value.voice : "";
  if (args.voice !== undefined) {
    const voices = normalizeAudioVoices(choice.voices);
    if (!voices.length) throw new Error("当前模型不支持指定音色");
    nextVoice = resolveVoiceSelection(voices, args.voice).voice;
  }
  const other = getModelFormValues(choice, sameModel ? data.value.other : {}, args.other);
  data.value.model = getNodeModelKey(choice);
  if (args.language !== undefined) data.value.language = args.language;
  if (args.sampleRate !== undefined) data.value.sampleRate = args.sampleRate;
  if (args.format !== undefined) data.value.format = args.format;
  data.value.voice = nextVoice;
  data.value.other = other;
  return getConfig();
}

nodeTools.register({
  name: "getConfig",
  description: "读取此音频生成节点的配置、自定义配置 other、可选音频模型、语种、采样率、输出格式与输入数量限制；当模型为 seed-audio-1.5 时额外返回 mode（omni-dubbing/voice-design/text-reading）、scenario、voice、voiceDesign、可用音色分类统计及多模态参考限制（支持参考视频≤1、参考音频≤6 或参考图片≤1且互斥）",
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
  description: "修改音频生成模型、Seed Audio 模式（omni-dubbing/voice-design/text-reading）/场景（scenario）、官方音色（voice，可传 voice_id、唯一音色名或 auto 切回自动）、音色设计（voiceDesign）、语种、采样率、格式或自定义配置 other；先用 getConfig 查询选项，providerId 与 modelId 必须同时提供；不修改提示词、不启动生成",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    mode: z.enum(["omni-dubbing", "voice-design", "text-reading"]).optional(),
    scenario: z.enum(["text-reading", "omni-dubbing"]).optional(),
    voice: z.string().min(1).max(256).optional(),
    voiceDesign: voiceDesignToolSchema.optional(),
    language: z.string().min(1).optional(),
    sampleRate: z.number().int().positive().optional(),
    format: z.string().min(1).optional(),
    other: z.record(z.string(), z.json()).optional(),
  }).refine(args => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  execute(args, { signal }) {
    return applyAudioConfig(args, signal, false);
  },
});

nodeTools.register({
  name: "setPrompt",
  description: "修改此节点的音频生成提示词或待朗读文本，仅接收 prompt，支持 {{ref 1}} 等参考标记；音色设计模式下 prompt 填写待朗读台词与表演指令，音色特征通过 setConfig 的 voiceDesign 配置；不启动生成",
  parameters: z.strictObject({ prompt: z.string() }),
  execute({ prompt }) {
    if (deleting.value || disposed) throw new Error("节点正在删除或已关闭，请稍后修改");
    data.value.prompt = prompt;
    data.value.promptModel = prompt.split("\n").map(text => [{ type: "Write", text }]);
    return { prompt };
  },
});

nodeTools.register({
  name: "generateAudio",
  description: "使用当前提示词、模型、模式/音色/音色设计（seed-audio-1.5）或语种/采样率/格式（普通模型）以及已连入的参考视频、参考音频、参考图片和文本启动后台生成；立即返回已开始，用 getGenerationStatus 查询结果、cancelGeneration 停止",
  parameters: z.strictObject({}),
  execute(_args, { signal }) {
    signal?.throwIfAborted();
    return startGeneration();
  },
});

nodeTools.register({
  name: "configureAndGenerateAudio",
  description: "一步设置音频生成参数（模型、Seed Audio 模式 mode / 场景 scenario、音色 voice、音色设计 voiceDesign、语种 language、采样率 sampleRate、输出格式 format、自定义配置 other 与提示词/台词 prompt）并立即启动后台音频生成；参考视频/音频/图片需提前连入本节点输入端口 in；未传模型时沿用当前选中模型或首个可用模型；立即返回已开始，用 getGenerationStatus 查询结果",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    mode: z.enum(["omni-dubbing", "voice-design", "text-reading"]).optional(),
    scenario: z.enum(["text-reading", "omni-dubbing"]).optional(),
    voice: z.string().min(1).max(256).optional(),
    voiceDesign: voiceDesignToolSchema.optional(),
    language: z.string().min(1).optional(),
    sampleRate: z.number().int().positive().optional(),
    format: z.string().min(1).optional(),
    other: z.record(z.string(), z.json()).optional(),
    prompt: z.string().optional(),
  }).refine(args => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    const { prompt: promptValue, ...configPatch } = args;
    const configResult = await applyAudioConfig(configPatch, signal, true);
    if (promptValue !== undefined && (promptValue.trim().length > 0 || !data.value.prompt.trim())) {
      data.value.prompt = promptValue;
      data.value.promptModel = promptValue.split("\n").map(text => [{ type: "Write", text }]);
    }
    signal?.throwIfAborted();
    const started = await startGeneration();
    return { ...started, config: configResult.config, prompt: data.value.prompt };
  },
});

nodeTools.register({
  name: "setAudio",
  description: "选择工作区内已有的音频文件作为此节点的输出，path 使用工作区相对路径",
  parameters: z.strictObject({
    path: z.string().min(1).max(4096),
    mimeType: z.string().regex(/^audio\/[a-zA-Z0-9.+-]+$/).optional(),
  }),
  async execute({ path, mimeType }, { signal }) {
    signal?.throwIfAborted();
    if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后重试");
    const normalized = path.trim().replaceAll("\\", "/");
    const resolvedMime = mimeType ?? getMediaMimeType({ name: normalized, type: "" });
    if (!resolvedMime.startsWith("audio/")) throw new Error("无法识别有效的音频 MIME 类型，请显式传入 mimeType（如 audio/mpeg）");
    uploading.value = true;
    try {
      const content = await files.getWorkspaceFiles().read(normalized);
      signal?.throwIfAborted();
      if (!content.byteLength) throw new Error("音频不能为空");
      outputs.value.audio = { dataType: "AUDIO", value: { url: normalized, mimeType: resolvedMime } };
      return outputs.value.audio;
    } finally {
      uploading.value = false;
    }
  },
});

registerAudioNodeTools({
  getActions: () => actions.value,
  getSource: () => outputFile.value,
  transcribeAsync,
  ensureIdle() {
    if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后重试");
  },
});
</script>

<style scoped lang="scss">
.audioContent {
  position: relative;
  min-height: 144px;
  display: flex;
  align-items: center;

  .nodeSkeleton.resized & {
    height: 100%;
    min-height: 0;
    align-items: flex-start;

    .audioEmpty { height: 100%; min-height: 0; }
  }

  .audioPreview { display: block; width: 100%; border-radius: var(--el-border-radius-base); }
  .audioEmpty { display: grid; place-items: center; width: 100%; min-height: 144px; color: var(--el-text-color-placeholder); }
}

.promptCard {
  .seedAudioHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;

    .modeSegmented {
      flex-shrink: 0;
      --el-border-radius-base: 8px;
      --el-segmented-item-selected-bg-color: var(--el-fill-color-darker);
      --el-segmented-item-selected-color: var(--el-text-color-primary);

      :deep(.el-segmented__item) {
        padding: 0 10px;
      }

      :deep(.el-segmented__item-label) {
        font-size: 12px;
      }
    }

    .headerMeta {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;

      .metaChip {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--el-fill-color-light);
        color: var(--el-text-color-secondary);
        font-size: 11px;
        line-height: 16px;
      }

      .charCounter {
        flex-shrink: 0;
        color: var(--el-text-color-placeholder);
        font-size: 11px;
        font-variant-numeric: tabular-nums;

        &.overLimit {
          color: var(--el-color-danger);
          font-weight: 600;
        }
      }
    }
  }

  .referenceNotice {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 6px 0 8px;
    padding: 6px 10px;
    border-radius: 8px;
    font-size: 11px;
    line-height: 16px;
    text-align: left;

    .noticeIcon {
      flex-shrink: 0;
    }

    .noticeText {
      flex: 1;
      min-width: 0;
    }

    .noticeAction {
      flex-shrink: 0;
      height: 20px;
      padding: 0 6px;
      font-size: 11px;
    }

    &.error {
      background: var(--el-color-danger-light-9);
      color: var(--el-color-danger);
    }

    &.warning {
      background: var(--el-color-warning-light-9);
      color: var(--el-color-warning-dark-2, var(--el-color-warning));
    }

    &.info {
      background: var(--el-fill-color-light);
      color: var(--el-text-color-secondary);
    }
  }

  .scriptSectionLabel {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
    color: var(--el-text-color-secondary);
    font-size: 11px;
    font-weight: 600;

    .scriptHint {
      color: var(--el-text-color-placeholder);
      font-weight: 400;
    }
  }

  .promptFooter {
    display: flex;
    align-items: center;
    gap: 8px;

    .modelSelect {
      width: 280px;
      min-width: 0;

      &.compactSelect {
        width: 184px;
      }

      &:deep(.el-select__wrapper) { gap: 6px; padding: 0; box-shadow: none; background: transparent; }
    }

    .seedStatusBadge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
      max-width: 110px;
      padding: 3px 8px;
      border-radius: 999px;
      background: var(--el-fill-color-light);
      color: var(--el-text-color-secondary);
      font-size: 11px;
      line-height: 16px;
      white-space: nowrap;

      > span {
        overflow: hidden;
        text-overflow: ellipsis;
      }

      &.activeDesign {
        background: var(--el-color-primary-light-9);
        color: var(--el-color-primary);
      }
    }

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
