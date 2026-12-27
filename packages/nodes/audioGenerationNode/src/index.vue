<template>
  <nodeSkeleton
    v-bind="nodeProps"
    :processing="nodeProcessing"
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
      <mediaHistory ref="history" mediaType="audio" :current="outputFile" :disabled="busy" @select="outputs.audio = { dataType: 'AUDIO', value: $event }" />
      <el-button :icon="IconTransfer" :loading="uploading" :disabled="busy" text title="替换音频" aria-label="替换音频" @click.stop="toolMenu?.replaceSource('替换音频')">替换音频</el-button>
      <mediaToolMenu ref="toolMenu" :tools="actions?.audioSourceTools ?? []" :source="outputFile" sourceKind="audio" :importSource="setAudioFile" :disabled="busy" @select="actions?.openTool($event)" />
    </template>
    <div class="audioContent nopan">
      <template v-if="previewUrl">
        <audioPlayer :key="outputFile?.url" ref="player" v-model:pcmOptions="pcmOptions" class="audioPreview" :src="previewUrl" :mimeType="outputFile?.mimeType" @loadedmetadata="updateNodeInternals" />
        <div v-if="activeMusicTracks.length" class="musicTracksBar nodrag nopan" @pointerdown.stop @mousedown.stop @dblclick.stop>
          <div v-if="activeMusicTracks.length > 1" class="trackSwitchRow">
            <div class="trackTabs" role="tablist" aria-label="切换音乐版本">
              <button
                v-for="(track, idx) in activeMusicTracks"
                :key="track.fileUrl"
                type="button"
                role="tab"
                class="trackTab"
                :class="{ active: track.fileUrl === outputFile?.url }"
                :aria-selected="track.fileUrl === outputFile?.url"
                :disabled="busy"
                @click="selectMusicTrack(track)">
                <span>版本 {{ idx + 1 }}</span>
                <span v-if="track.durationMs" class="trackDuration">{{ formatTrackDuration(track.durationMs) }}</span>
              </button>
            </div>
            <el-button
              v-if="canSpawnOtherTracks"
              text
              size="small"
              class="spawnButton"
              :icon="IconCopyPlus"
              :loading="spawningTracks"
              :disabled="busy"
              title="将其余版本派生为独立音频节点"
              aria-label="派发其余版本为节点"
              @click="spawnOtherMusicTracks().catch(error => showNodeError(error, '派发音频节点失败'))">
              派发节点
            </el-button>
          </div>
          <div v-if="activeMusicTrackMeta" class="trackMetaRow">
            <div class="trackMetaText">
              <span v-if="activeMusicTrackMeta.title" class="trackTitle" :title="activeMusicTrackMeta.title">{{ activeMusicTrackMeta.title }}</span>
              <span v-if="activeMusicTrackMeta.tags" class="trackTags" :title="activeMusicTrackMeta.tags">{{ activeMusicTrackMeta.tags }}</span>
            </div>
            <el-button
              v-if="activeMusicTrackMeta.lyrics"
              text
              size="small"
              class="lyricsToggle"
              :aria-expanded="lyricsExpanded"
              @click="lyricsExpanded = !lyricsExpanded">
              {{ lyricsExpanded ? "收起歌词" : "歌词" }}
            </el-button>
          </div>
          <pre v-if="lyricsExpanded && activeMusicTrackMeta?.lyrics" class="trackLyrics nowheel" @wheel.stop>{{ activeMusicTrackMeta.lyrics }}</pre>
        </div>
      </template>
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

        <div v-else-if="isSunoMusic" class="sunoHeader nodrag nopan" @pointerdown.stop @mousedown.stop @dblclick.stop>
          <div class="sunoControls">
            <el-segmented
              :modelValue="data.sunoMusic.custom"
              class="modeSegmented"
              size="small"
              :options="sunoModeSegmentOptions"
              :disabled="busy"
              aria-label="音乐创作模式"
              @update:modelValue="updateSunoCustom($event === true)" />
            <label class="instrumentalSwitch">
              <span>纯音乐</span>
              <el-switch
                v-model="data.sunoMusic.instrumental"
                size="small"
                :disabled="busy"
                aria-label="纯音乐无人声" />
            </label>
          </div>
          <div class="headerMeta">
            <span class="metaChip">{{ sunoHeaderModeChip }}</span>
            <span class="charCounter" :class="{ overLimit: sunoPrimaryCounter.overLimit }" :title="`当前共 ${sunoPrimaryCounter.current} 字，上限 ${sunoPrimaryCounter.max} 字`">
              {{ sunoPrimaryCounter.current }} / {{ sunoPrimaryCounter.max }}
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

        <div v-if="isSunoMusic && data.sunoMusic.custom" class="sunoCustomPanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop>
          <div class="sunoTitleRow">
            <span class="titleLabel">歌曲标题</span>
            <el-input
              v-model="data.sunoMusic.title"
              size="small"
              clearable
              :maxlength="sunoLimits.titleMaxChars"
              :disabled="busy"
              placeholder="选填，如：深夜驾驶（最多 80 字）"
              aria-label="歌曲标题" />
          </div>
          <div class="sunoTabHeader">
            <div class="sunoPromptTabs" role="tablist" aria-label="自定义音乐提示词分页">
              <button
                v-for="tab in sunoPromptTabItems"
                :key="tab.value"
                type="button"
                role="tab"
                class="sunoPromptTab"
                :class="{ active: sunoPromptTab === tab.value }"
                :aria-selected="sunoPromptTab === tab.value"
                @click="sunoPromptTab = tab.value">
                <span>{{ tab.label }}</span>
                <span v-if="tab.required" class="requiredMark" aria-hidden="true">*</span>
                <span v-else-if="tab.optionalTag" class="optionalTag">选填</span>
                <span v-if="tab.overLimit" class="statusDot errorDot" aria-hidden="true" />
                <span v-else-if="tab.filled" class="statusDot filledDot" aria-hidden="true" />
              </button>
            </div>
            <span class="sunoTabHint">{{ sunoActiveTabHint }}</span>
          </div>
          <div v-if="sunoPromptTab === 'style'" class="sunoTextareaWrap">
            <el-input
              v-model="data.sunoMusic.style"
              type="textarea"
              :rows="4"
              resize="none"
              size="small"
              :maxlength="sunoLimits.styleMaxChars"
              :disabled="busy"
              :placeholder="data.sunoMusic.instrumental ? '必填，例如：cinematic orchestral, warm strings, emotional piano, slow build, 85 bpm' : '必填，例如：synthwave, female vocal, cinematic, dreamy pads, nocturnal'"
              aria-label="音乐风格词" />
          </div>
          <div v-else-if="sunoPromptTab === 'negativeTags'" class="sunoTextareaWrap">
            <el-input
              v-model="data.sunoMusic.negativeTags"
              type="textarea"
              :rows="4"
              resize="none"
              size="small"
              :maxlength="sunoLimits.negativeTagsMaxChars"
              :disabled="busy"
              placeholder="选填，不希望出现的风格或元素，例如：vocals, singing, lyrics, pop, EDM, heavy distortion, harsh drums"
              aria-label="排除风格" />
          </div>
        </div>

        <promptInput
          v-if="showPromptInput"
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
            :class="{ compactSelect: isSeedAudio || isSunoMusic }"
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
          <template v-else-if="isSunoMusic">
            <sunoMusicSettings
              v-if="data.sunoMusic.custom || !data.sunoMusic.instrumental"
              v-model:vocalGender="data.sunoMusic.vocalGender"
              v-model:duration="data.sunoMusic.duration"
              :custom="data.sunoMusic.custom"
              :instrumental="data.sunoMusic.instrumental"
              :limits="sunoLimits"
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
              :disabled="costBlocked || cancelling || deleting || uploading || spawningTracks || transcribing || actions?.processing || (!generating && !pendingRecovery && (!canSubmitBase || !selectedModel))"
              :title="sendButtonTitle"
              :aria-label="sendButtonTitle"
              @click="running ? generationState.cancel().catch(error => showNodeError(error, '停止生成失败')) : startGeneration().catch(error => showNodeError(error, '音频生成失败'))" />
          </div>
        </div>
      </el-card>
    </template>
  </nodeSkeleton>
  <audioActions ref="actions" v-model:pcmOptions="pcmOptions" :file="outputFile" :src="previewUrl" :disabled="generating || deleting || uploading || spawningTracks || transcribing" @pause="player?.pause()" />
</template>

<script setup lang="ts">
import { computed, inject, onMounted, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useVueFlow, type Node } from "@vue-flow/core";
import { ElButton, ElCard, ElInput, ElMessage, ElOption, ElOptionGroup, ElSegmented, ElSwitch } from "element-plus";
import {
  IconAlertTriangle,
  IconArrowUp,
  IconCopyPlus,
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
  uploadNodeFile,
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
  type NodeMediaResult,
  type NodeMediaValue,
} from "@wauleflow/nodes-scaffold/runtime";
import { groupNodeModels } from "@wauleflow/node-shared/groupNodeModels";
import mediaHistory from "@wauleflow/node-shared/mediaHistory";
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
import sunoMusicSettings from "./components/sunoMusicSettings.vue";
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
import {
  buildMusicTracksFromResults,
  buildSunoMusicOtherPayload,
  composeSunoPrompt,
  composeSunoStyle,
  formatTrackDuration,
  getMusicLimits,
  isSunoMusicModel,
  normalizeSunoMusicConfig,
  resolveSunoMusicConfigPatch,
  sunoModeOptions,
  validateSunoMusicGeneration,
  type MusicTrackItem,
  type SunoMusicConfig,
  type SunoPromptTab,
} from "./sunoMusic";

defineOptions({
  inheritAttrs: false,
  icon: IconMusicBolt,
  handles: [
    { id: "in", type: "target", dataType: ["IMAGE", "VIDEO", "AUDIO", "STRING"], label: "图片、视频、音频、文本输入" },
    { id: "audio", type: "source", dataType: "AUDIO", label: "音频输出" },
  ] satisfies NodeHandle[],
});

const { id, node, nodeProps, nodeEvent, outputs, files, ai, updateNodeInternals } = useNode({ label: "音频生成", onModelsChanged: () => void refreshProviderModels() });
const { addNodes, findNode, getNodes, nodeTypes } = useVueFlow();
const batchHistory = inject<(action: () => Promise<void>) => Promise<void>>("batchCanvasHistory", action => action());

type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;
type SavedMediaTaskMeta = {
  providerData?: {
    remoteTaskId?: string;
    music?: {
      tracks?: { index?: number; title?: string; tags?: string; lyrics?: string; duration_ms?: number }[];
    };
  };
};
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
  sunoMusic: SunoMusicConfig;
  musicTracks?: MusicTrackItem[];
  mediaTask?: SavedMediaTaskMeta | SavedMediaTaskMeta[];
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
data.value.sunoMusic = normalizeSunoMusicConfig(data.value.sunoMusic);
data.value.other ??= {};

const { refList, referenceMentions, materialMentions, selectMaterialReference, selectAssetReference, setReferencePreview, removeReference } = useNodeReferences();
const models = shallowRef<NodeMediaModel[]>([]);
const modelsLoading = ref(false);
const uploading = ref(false);
const spawningTracks = ref(false);
const deleting = ref(false);
const lyricsExpanded = ref(false);
const sunoPromptTab = ref<SunoPromptTab>("prompt");
const toolMenu = ref<InstanceType<typeof mediaToolMenu>>();
const history = ref<InstanceType<typeof mediaHistory>>();
const player = ref<InstanceType<typeof audioPlayer>>();
const actions = ref<InstanceType<typeof audioActions>>();
const outputFile = computed(() => outputs.value.audio?.dataType === "AUDIO" ? outputs.value.audio.value : undefined);
const pcmOptions = ref<Partial<PcmOptions>>({});
watch(() => outputFile.value?.url, () => {
  pcmOptions.value = {};
  lyricsExpanded.value = false;
}, { flush: "sync" });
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
const isSunoMusic = computed(() => isSunoMusicModel(selectedModel.value));
const seedScenario = computed<AudioScenario>(() => getScenarioForMode(data.value.audioMode));
const seedLimit = computed(() => getScenarioLimit(selectedModel.value, seedScenario.value));
const sunoLimits = computed(() => getMusicLimits(selectedModel.value));
const normalizedVoices = computed(() => normalizeAudioVoices(selectedModel.value?.voices));
const selectedVoiceMeta = computed(() => normalizedVoices.value.find(item => item.voice === data.value.voice));
const seedModeSegmentOptions = seedAudioModeOptions.map(item => ({ label: item.label, value: item.value }));
const sunoModeSegmentOptions = sunoModeOptions.map(item => ({ label: item.label, value: item.value }));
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
const sunoStyleText = computed(() => composeSunoStyle(data.value.sunoMusic.style));
const sunoPromptText = computed(() => composeSunoPrompt(data.value.sunoMusic, data.value.prompt, refList.value));
const generationPrompt = computed(() => isSeedAudio.value
  ? composeSeedAudioPrompt(data.value.audioMode, data.value.prompt, refList.value, data.value.voiceDesign)
  : isSunoMusic.value
    ? sunoPromptText.value
    : basePrompt.value);

const seedPromptLength = computed(() => countPromptChars(generationPrompt.value));
const seedMaxPromptLength = computed(() => seedLimit.value.maxPromptLength);
const seedPromptOverLimit = computed(() => isSeedAudio.value && seedPromptLength.value > seedMaxPromptLength.value);
const sunoStyleLength = computed(() => countPromptChars(sunoStyleText.value));
const sunoStyleOverLimit = computed(() => isSunoMusic.value && data.value.sunoMusic.custom && sunoStyleLength.value > sunoLimits.value.styleMaxChars);
const sunoNegativeTagsLength = computed(() => countPromptChars(data.value.sunoMusic.negativeTags));
const sunoNegativeTagsOverLimit = computed(() => isSunoMusic.value && data.value.sunoMusic.custom && sunoNegativeTagsLength.value > sunoLimits.value.negativeTagsMaxChars);
const sunoPromptLength = computed(() => countPromptChars(sunoPromptText.value));
const sunoMaxPromptLength = computed(() => data.value.sunoMusic.custom ? sunoLimits.value.lyricsMaxChars : sunoLimits.value.promptMaxChars);
const sunoPromptOverLimit = computed(() => isSunoMusic.value && sunoPromptLength.value > sunoMaxPromptLength.value);
const sunoPrimaryCounter = computed(() => {
  if (data.value.sunoMusic.custom) {
    if (sunoPromptTab.value === "style") {
      return { current: sunoStyleLength.value, max: sunoLimits.value.styleMaxChars, overLimit: sunoStyleOverLimit.value };
    }
    if (sunoPromptTab.value === "negativeTags") {
      return { current: sunoNegativeTagsLength.value, max: sunoLimits.value.negativeTagsMaxChars, overLimit: sunoNegativeTagsOverLimit.value };
    }
  }
  return {
    current: sunoPromptLength.value,
    max: sunoMaxPromptLength.value,
    overLimit: sunoPromptOverLimit.value,
  };
});
const sunoPromptTabItems = computed(() => [
  {
    value: "prompt" as SunoPromptTab,
    label: data.value.sunoMusic.instrumental ? "结构指令" : "歌词 / 结构",
    required: !data.value.sunoMusic.instrumental,
    optionalTag: data.value.sunoMusic.instrumental,
    filled: sunoPromptLength.value > 0,
    overLimit: sunoPromptOverLimit.value,
  },
  {
    value: "style" as SunoPromptTab,
    label: "风格词",
    required: true,
    optionalTag: false,
    filled: sunoStyleLength.value > 0,
    overLimit: sunoStyleOverLimit.value,
  },
  {
    value: "negativeTags" as SunoPromptTab,
    label: "排除风格",
    required: false,
    optionalTag: false,
    filled: sunoNegativeTagsLength.value > 0,
    overLimit: sunoNegativeTagsOverLimit.value,
  },
]);
const sunoActiveTabHint = computed(() => {
  if (sunoPromptTab.value === "style") return "逗号分隔曲风、乐器、情绪与音色";
  if (sunoPromptTab.value === "negativeTags") return "填写不希望出现的曲风或元素";
  return data.value.sunoMusic.instrumental
    ? "选填 [Intro]/[Build]/[Climax]/[Outro] 段落结构，支持 @"
    : "支持 [Verse]/[Chorus]/[Bridge] 段落标记与 @ 引用文本";
});
const sunoHeaderModeChip = computed(() => {
  if (data.value.sunoMusic.custom) {
    return data.value.sunoMusic.instrumental ? "自定义纯音乐" : "自定义歌词歌曲";
  }
  return data.value.sunoMusic.instrumental ? "灵感纯音乐" : "灵感歌曲";
});
const showPromptInput = computed(() => !(isSunoMusic.value && data.value.sunoMusic.custom && sunoPromptTab.value !== "prompt"));

const canSubmitBase = computed(() => {
  if (isSunoMusic.value) {
    if (!data.value.sunoMusic.custom) return Boolean(sunoPromptText.value);
    return Boolean(sunoStyleText.value || sunoPromptText.value);
  }
  return Boolean(basePrompt.value);
});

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

const sunoValidation = computed(() => {
  if (!isSunoMusic.value || !selectedModel.value) return undefined;
  return validateSunoMusicGeneration({
    model: selectedModel.value,
    config: data.value.sunoMusic,
    userPrompt: data.value.prompt,
    references: refList.value,
  });
});

const promptPlaceholder = computed(() => {
  if (isSunoMusic.value) {
    if (data.value.sunoMusic.custom) {
      return data.value.sunoMusic.instrumental
        ? "选填纯音乐编曲与段落结构指令（最多 5,000 字），如：\n[Intro - Quiet Tension, Sparse Strings]\n[Build 1 - Rising Percussion]\n[Climax - Full Orchestra]\n[Outro - Soft Piano Fade]"
        : "输入歌词与结构标记（最多 5,000 字），如：\n[Verse]\n雨夜霓虹灯下的街道\n[Chorus]\n...";
    }
    return data.value.sunoMusic.instrumental
      ? "描述纯音乐风格、乐器、情绪与氛围，如：深夜城市 lo-fi 钢琴配雨声（最多 3,000 字）"
      : "描述歌曲主题、风格与情绪，AI 将自动作词作曲（最多 3,000 字）";
  }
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
  if (isSunoMusic.value) {
    if (summary.mediaCount > 0) {
      return { level: "error", text: "Suno 音乐模型不支持参考图片、视频或音频，请移除非文本参考素材（仅支持连入文本节点）" };
    }
    if (sunoStyleOverLimit.value) {
      return {
        level: "error",
        text: `风格词共 ${sunoStyleLength.value} 字，超过 ${sunoLimits.value.styleMaxChars} 字上限`,
        actionLabel: sunoPromptTab.value !== "style" ? "切至风格词" : undefined,
        onAction: () => { sunoPromptTab.value = "style"; },
      };
    }
    if (sunoNegativeTagsOverLimit.value) {
      return {
        level: "error",
        text: `排除风格共 ${sunoNegativeTagsLength.value} 字，超过 ${sunoLimits.value.negativeTagsMaxChars} 字上限`,
        actionLabel: sunoPromptTab.value !== "negativeTags" ? "切至排除风格" : undefined,
        onAction: () => { sunoPromptTab.value = "negativeTags"; },
      };
    }
    if (!data.value.sunoMusic.custom && sunoPromptOverLimit.value) {
      return { level: "error", text: `灵感描述共 ${sunoPromptLength.value} 字，超过 ${sunoLimits.value.promptMaxChars} 字上限` };
    }
    if (data.value.sunoMusic.custom && sunoPromptOverLimit.value) {
      return {
        level: "error",
        text: `${data.value.sunoMusic.instrumental ? "结构指令" : "歌词"}共 ${sunoPromptLength.value} 字，超过 ${sunoLimits.value.lyricsMaxChars} 字上限`,
        actionLabel: sunoPromptTab.value !== "prompt" ? (data.value.sunoMusic.instrumental ? "切至结构指令" : "切至歌词") : undefined,
        onAction: () => { sunoPromptTab.value = "prompt"; },
      };
    }
    return null;
  }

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
  if (isSunoMusic.value) {
    return {
      ...getNodeModelIdentity(choice),
      prompt: sunoPromptText.value,
      other: buildSunoMusicOtherPayload(data.value.sunoMusic, sunoStyleText.value),
      outputDirectory: `assets/${id}`,
    };
  }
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

function syncMusicTracksFromTask(savedTask: SavedMediaTaskMeta | undefined, results: readonly NodeMediaResult[]) {
  const tracks = buildMusicTracksFromResults(results, savedTask?.providerData);
  const hasRichMeta = tracks.some(track => Boolean(track.title || track.tags || track.lyrics || track.durationMs));
  if (tracks.length > 1 || hasRichMeta || isSunoMusic.value) {
    data.value.musicTracks = tracks;
    return;
  }
  delete data.value.musicTracks;
}

const mediaQuote = useMediaPrice(ai, "audio", () => generationInput.value, () => selectedModel.value?.supportsPrice === true);
const generationState = useNodeGeneration(outputs, () => generationController?.abort(), {
  ai,
  models,
  quote: mediaQuote,
  recover(results, tasks) {
    const recovered = results[0] ?? [];
    if (recovered.length) {
      syncMusicTracksFromTask(tasks[0] as SavedMediaTaskMeta | undefined, recovered);
    }
    return Promise.resolve(recovered);
  },
});
const { generating, running, progress, costBlocked, pendingRecovery, cancelling } = generationState;
const busy = computed(() => generating.value || uploading.value || spawningTracks.value || deleting.value || transcribing.value || !!actions.value?.processing);
watch(busy, value => { if (!value && modelsRefreshPending) void refreshProviderModels(); });
const previewUrl = files.useFileUrl(outputFile, error => showNodeError(error, "音频读取失败"));

const nodeProcessing = computed(() => {
  if (running.value) {
    const percent = progress.value !== undefined && progress.value > 0 ? ` ${progress.value}%` : "";
    const text = isSunoMusic.value
      ? (percent ? `正在生成音乐${percent}` : "正在生成音乐…")
      : (percent ? `生成中${percent}` : "生成中…");
    return {
      text,
      cancelling: cancelling.value,
      cancel: () => void generationState.cancel().catch(error => showNodeError(error, "停止生成失败")),
    };
  }
  return uploading.value || spawningTracks.value;
});

const activeMusicTracks = computed(() => {
  const tracks = Array.isArray(data.value.musicTracks) ? data.value.musicTracks : [];
  const currentUrl = outputFile.value?.url;
  if (!tracks.length || !currentUrl) return [];
  return tracks.some(track => track.fileUrl === currentUrl) ? tracks : [];
});

const activeMusicTrack = computed(() => activeMusicTracks.value.find(track => track.fileUrl === outputFile.value?.url));
const activeMusicTrackMeta = computed(() => {
  const track = activeMusicTrack.value;
  if (!track) return undefined;
  if (!track.title && !track.tags && !track.lyrics) return undefined;
  return track;
});
const otherMusicTracks = computed(() => activeMusicTracks.value.filter(track => track.fileUrl !== outputFile.value?.url));
const canSpawnOtherTracks = computed(() => otherMusicTracks.value.length > 0 && Boolean(nodeTypes?.value?.["remote-audioNode"]));

const sendButtonTitle = computed(() => {
  if (running.value) return "停止生成";
  if (pendingRecovery.value) return "复查任务";
  if (isSunoMusic.value && sunoValidation.value && !sunoValidation.value.valid) {
    return sunoValidation.value.errors[0] || "生成音乐";
  }
  if (isSeedAudio.value && seedValidation.value && !seedValidation.value.valid) {
    return seedValidation.value.errors[0] || "生成音频";
  }
  return isSunoMusic.value ? "生成音乐" : "生成音频";
});

function updateSunoCustom(value: boolean) {
  data.value.sunoMusic.custom = value;
}

function selectMusicTrack(track: MusicTrackItem) {
  if (busy.value) return;
  player.value?.pause();
  outputs.value.audio = { dataType: "AUDIO", value: { url: track.fileUrl, mimeType: track.mimeType || "audio/mpeg" } };
}

function audioExtensionFromMime(mimeType: string, fallbackUrl?: string): string {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized === "audio/wav" || normalized === "audio/x-wav") return "wav";
  if (normalized === "audio/mp4" || normalized === "audio/x-m4a" || normalized === "audio/m4a") return "m4a";
  if (normalized === "audio/aac") return "aac";
  if (normalized === "audio/ogg") return "ogg";
  if (normalized === "audio/flac") return "flac";
  const extFromUrl = fallbackUrl?.split(".").at(-1)?.toLowerCase();
  if (extFromUrl && /^[a-z0-9]{2,5}$/.test(extFromUrl)) return extFromUrl;
  return "mp3";
}

async function spawnOtherMusicTracks(targetIndices?: number[], signal?: AbortSignal) {
  if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后重试");
  if (!nodeTypes?.value?.["remote-audioNode"]) throw new Error("当前画布未启用音频节点插件");
  const tracks = activeMusicTracks.value;
  if (!tracks.length) throw new Error("当前没有可派发的音乐曲目版本");
  const selectedTracks = targetIndices?.length
    ? targetIndices.map(index => {
        const found = tracks[index];
        if (!found) throw new Error(`未找到第 ${index + 1} 个音乐版本`);
        return found;
      })
    : otherMusicTracks.value;
  if (!selectedTracks.length) throw new Error("没有其余曲目版本需要派发");

  spawningTracks.value = true;
  const pendingIds: string[] = [];
  const createdNodes: Node[] = [];
  let workspace: ReturnType<typeof files.getWorkspaceFiles> | undefined;
  let committed = false;
  try {
    workspace = files.getWorkspaceFiles();
    for (const track of selectedTracks) {
      signal?.throwIfAborted();
      const content = await workspace.read(track.fileUrl);
      signal?.throwIfAborted();
      const childId = crypto.randomUUID();
      pendingIds.push(childId);
      const mimeType = track.mimeType || getMediaMimeType({ name: track.fileUrl, type: "" }) || "audio/mpeg";
      const ext = audioExtensionFromMime(mimeType, track.fileUrl);
      const childPath = await uploadNodeFile(workspace, childId, new File([content], `track-${track.index + 1}.${ext}`, { type: mimeType }));
      signal?.throwIfAborted();
      const versionLabel = `版本 ${track.index + 1}`;
      const label = track.title ? `${track.title}（${versionLabel}）` : `${node.data?.label || "音乐生成"} · ${versionLabel}`;
      createdNodes.push({
        id: childId,
        type: "remote-audioNode",
        position: { x: 0, y: 0 },
        data: {
          label,
          outputs: { audio: { dataType: "AUDIO", value: { url: childPath, mimeType } } },
        },
      });
    }
    const current = findNode(id);
    if (!current || !nodeTypes?.value?.["remote-audioNode"]) return { nodeIds: [] as string[] };
    const tileWidth = 360;
    const rowHeight = 200;
    const x = current.computedPosition.x + (current.dimensions.width || 360) + 80;
    let y = current.computedPosition.y;
    const totalHeight = createdNodes.length * rowHeight;
    for (const other of [...getNodes.value].sort((left, right) => left.computedPosition.y - right.computedPosition.y)) {
      const position = other.computedPosition;
      const otherWidth = other.dimensions.width || 360;
      const otherHeight = other.dimensions.height || 180;
      if (position.x < x + tileWidth && position.x + otherWidth > x && position.y < y + totalHeight && position.y + otherHeight > y) {
        y = position.y + otherHeight + 36;
      }
    }
    createdNodes.forEach((item, idx) => {
      item.position = { x, y: y + idx * rowHeight };
    });
    await batchHistory(async () => {
      signal?.throwIfAborted();
      addNodes(createdNodes);
      committed = true;
    });
    ElMessage.success(`已派发 ${createdNodes.length} 个独立音频节点`);
    return { nodeIds: createdNodes.map(item => item.id) };
  } finally {
    spawningTracks.value = false;
    if (!committed && workspace && pendingIds.length) {
      await Promise.allSettled(pendingIds.map(childId => workspace!.remove(`assets/${childId}`, true)));
    }
  }
}

function referencesAllowed(values: NodeInputValue[]) {
  if (isSunoMusicModel(selectedModel.value)) {
    return values.every(item => item.dataType === "STRING");
  }
  return canConnectAudioReferences(selectedModel.value, data.value.audioMode, values);
}

const inputs = useNodeInputs();
nodeEvent.on("canConnect", (connection, context) => referencesAllowed(inputs.getConnectionValues("in", connection, context)));
nodeEvent.on("copy", () => ({ mediaTask: undefined, musicTracks: undefined }));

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

function startGenerationJob() {
  if (cancelling.value) throw new Error("任务正在取消，请稍后重试");
  if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后重试");
  if (pendingRecovery.value) {
    const rawResume = generationState.resume();
    generation = rawResume.catch(error => showNodeError(error, "音频任务复查失败"));
    return {
      started: { status: "generating" as const },
      waitDone: async () => {
        await rawResume;
        return {
          status: "succeeded" as const,
          config: getConfig().config,
          prompt: data.value.prompt,
          output: outputFile.value ?? null,
          ...(activeMusicTracks.value.length ? { musicTracks: activeMusicTracks.value } : {}),
        };
      },
    };
  }
  const choice = selectedModel.value;
  const input = generationInput.value;
  if (!choice || !input) throw new Error("请先选择音频模型");

  if (isSunoMusic.value) {
    const validation = validateSunoMusicGeneration({
      model: choice,
      config: data.value.sunoMusic,
      userPrompt: data.value.prompt,
      references: refList.value,
    });
    if (!validation.valid) {
      if (data.value.sunoMusic.custom && validation.invalidTab) {
        sunoPromptTab.value = validation.invalidTab;
      }
      throw new Error(validation.errors[0]);
    }
  } else if (isSeedAudio.value) {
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
  let completed = false;
  const rawTask = generationState.run(async directory => {
    const results = await generationState.generate("audio", { ...input, directory }, controller.signal);
    controller.signal.throwIfAborted();
    const first = results[0];
    if (!first) throw new Error("供应商未返回音频");
    outputs.value.audio = { dataType: "AUDIO", value: { url: first.path, mimeType: first.mimeType } };
    const savedTask = Array.isArray(data.value.mediaTask) ? data.value.mediaTask[0] : data.value.mediaTask;
    syncMusicTracksFromTask(savedTask, results);
    completed = true;
  });
  generation = rawTask.catch(error => showNodeError(error, isSunoMusic.value ? "音乐生成失败" : "音频生成失败")).finally(() => {
    generationController = undefined;
  });
  return {
    started: { status: "generating" as const },
    waitDone: async () => {
      await rawTask;
      return {
        status: completed ? ("succeeded" as const) : ("cancelled" as const),
        config: getConfig().config,
        prompt: data.value.prompt,
        output: outputFile.value ?? null,
        ...(activeMusicTracks.value.length ? { musicTracks: activeMusicTracks.value } : {}),
      };
    },
  };
}

async function startGeneration() {
  return startGenerationJob().started;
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

async function listHistoryItemsFallback(): Promise<NodeMediaValue[]> {
  const { entries } = await files.getWorkspaceFiles().list(`assets/${id}`).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
    if (error.response?.data?.data?.code !== "ENOENT") throw error;
    return { entries: [] };
  });
  const results = new Map<string, NodeMediaValue>();
  for (const entry of entries) {
    const mimeType = getMediaMimeType({ name: entry.name, type: "" });
    if (entry.type === "file" && mimeType.startsWith("audio/")) {
      const url = entry.path.replaceAll("\\", "/");
      results.set(url, { url, mimeType });
    }
  }
  const current = outputFile.value && { ...outputFile.value, url: outputFile.value.url.replaceAll("\\", "/") };
  if (current) results.set(current.url, current);
  return [...results.values()].sort((left, right) => left.url.localeCompare(right.url, "zh-CN", { numeric: true }));
}

nodeEvent.on("save", reason => {
  if (uploading.value || spawningTracks.value || (reason === "reload" && busy.value)) throw new Error("音频处理中，请完成或取消后再刷新节点");
});
nodeEvent.on("delete", async () => {
  if (uploading.value || spawningTracks.value) throw new Error("音频正在处理，请稍后删除节点");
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
  const sunoActive = isSunoMusic.value;
  const currentLimit = seedLimit.value;
  const currentScenario = seedScenario.value;
  return {
    config: {
      providerId: selectedModel.value?.providerId ?? "",
      modelId: selectedModel.value?.modelId ?? "",
      ...(sunoActive ? {
        custom: data.value.sunoMusic.custom,
        instrumental: data.value.sunoMusic.instrumental,
        prompt: data.value.prompt,
        style: data.value.sunoMusic.style,
        title: data.value.sunoMusic.title,
        negativeTags: data.value.sunoMusic.negativeTags,
        vocalGender: data.value.sunoMusic.vocalGender,
        ...(data.value.sunoMusic.duration !== undefined ? { duration: data.value.sunoMusic.duration } : {}),
      } : seedActive ? {
        language: data.value.language,
        sampleRate: data.value.sampleRate,
        format: data.value.format,
        mode: data.value.audioMode,
        scenario: currentScenario,
        voice: data.value.voice,
        voiceLabel: selectedVoiceMeta.value?.displayLabel ?? "",
        voiceDesign: { ...data.value.voiceDesign, traits: [...data.value.voiceDesign.traits] },
      } : {
        language: data.value.language,
        sampleRate: data.value.sampleRate,
        format: data.value.format,
        ...(data.value.voice ? { voice: data.value.voice } : {}),
      }),
      other: { ...data.value.other },
    },
    models: models.value,
    ...(sunoActive ? {
      musicLimits: sunoLimits.value,
      ...(activeMusicTracks.value.length ? { musicTracks: activeMusicTracks.value } : {}),
    } : {
      languages: languageOptions,
      sampleRates: sampleRateOptions,
      formats: formatOptions,
    }),
    inputLimits: sunoActive
      ? { text: "unlimited", images: 0, audios: 0, videos: 0 }
      : seedActive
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
  custom?: boolean;
  instrumental?: boolean;
  style?: string;
  tags?: string;
  title?: string;
  negativeTags?: string;
  negative_tags?: string;
  vocalGender?: string;
  vocal_gender?: string;
  duration?: number | null;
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
  const targetIsSunoMusic = isSunoMusicModel(choice);

  if (targetIsSunoMusic) {
    if (args.mode !== undefined || args.scenario !== undefined || sanitizeVoiceDesignPatch(args.voiceDesign) !== undefined || args.voice !== undefined) {
      throw new Error("Suno 音乐模型不支持语音音色或 Seed Audio 场景配置");
    }
    const nextMusic = resolveSunoMusicConfigPatch(
      choice,
      data.value.sunoMusic,
      {
        custom: args.custom,
        instrumental: args.instrumental,
        style: args.style,
        tags: args.tags,
        title: args.title,
        negativeTags: args.negativeTags,
        negative_tags: args.negative_tags,
        vocalGender: args.vocalGender,
        vocal_gender: args.vocal_gender,
        duration: args.duration,
        other: args.other,
      },
      sameModel,
    );
    data.value.model = getNodeModelKey(choice);
    data.value.sunoMusic = nextMusic;
    data.value.other = {};
    return getConfig();
  }

  // ACT: 严格模型在非 Suno 模型上常对未使用的可选 Suno 字段填 false / "" / null 占位；仅非空/true/数值才视为显式传入。
  const hasExplicitSunoParam = args.custom === true
    || args.instrumental === true
    || (typeof args.style === "string" && args.style.trim().length > 0)
    || (typeof args.tags === "string" && args.tags.trim().length > 0)
    || (typeof args.title === "string" && args.title.trim().length > 0)
    || (typeof args.negativeTags === "string" && args.negativeTags.trim().length > 0)
    || (typeof args.negative_tags === "string" && args.negative_tags.trim().length > 0)
    || (typeof args.vocalGender === "string" && args.vocalGender.trim().length > 0)
    || (typeof args.vocal_gender === "string" && args.vocal_gender.trim().length > 0)
    || typeof args.duration === "number";
  if (hasExplicitSunoParam) {
    throw new Error("当前模型不支持 Suno 音乐生成参数，请先选择 suno-v6 或 suno-v6.1 模型");
  }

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
  description: "读取此音频生成节点的配置、可选音频模型与输入数量限制；当模型为 suno-v6/suno-v6.1 时完整返回音乐参数（custom/instrumental/prompt 歌词或结构指令/style/title/negativeTags/vocalGender/duration）、musicLimits 与本次多首曲目列表 musicTracks；当模型为 seed-audio-1.5 时返回 mode/scenario/voice/voiceDesign 与音色分类统计",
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
  description: "修改音频生成模型及参数：Suno V6 / V6.1 支持 custom（false 灵感模式 / true 自定义模式）、instrumental（true 纯音乐）、style（兼容 tags，风格词，自定义必填）、title（标题，可选）、negativeTags（兼容 negative_tags，排除风格）、vocalGender（兼容 vocal_gender，Male/Female/留空）、duration（10–360 秒整数）；Seed Audio 支持 mode/scenario/voice/voiceDesign；先用 getConfig 查询，仅传 modelId 唯一匹配时可省略 providerId；不修改提示词、不启动生成",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    custom: z.boolean().optional(),
    instrumental: z.boolean().optional(),
    style: z.string().max(1000).optional(),
    tags: z.string().max(1000).optional(),
    title: z.string().max(80).optional(),
    negativeTags: z.string().max(1000).optional(),
    negative_tags: z.string().max(1000).optional(),
    vocalGender: z.string().max(32).optional(),
    vocal_gender: z.string().max(32).optional(),
    duration: z.number().int().min(10).max(360).nullable().optional(),
    mode: z.enum(["omni-dubbing", "voice-design", "text-reading"]).optional(),
    scenario: z.enum(["text-reading", "omni-dubbing"]).optional(),
    voice: z.string().min(1).max(256).optional(),
    voiceDesign: voiceDesignToolSchema.optional(),
    language: z.string().min(1).optional(),
    sampleRate: z.number().int().positive().optional(),
    format: z.string().min(1).optional(),
    other: z.record(z.string(), z.json()).optional(),
  }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
  execute(args, { signal }) {
    return applyAudioConfig(args, signal, false);
  },
});

nodeTools.register({
  name: "setPrompt",
  description: "修改此节点的提示词、歌词/结构指令或待朗读文本（仅接收 prompt，支持 {{ref 1}} 等文本引用标记）；Suno 灵感模式填灵感描述（≤3000 字），自定义歌曲模式填歌词（≤5000 字），自定义纯音乐模式可选填结构指令（如 [Intro]/[Build]/[Climax]/[Outro]，≤5000 字，留空则省略）；不启动生成",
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
  description: "使用当前配置与提示词/歌词/风格词启动后台音频或音乐生成；立即返回已开始，用 getGenerationStatus 查询进度与结果（含脱敏 music 曲目元数据）、cancelGeneration 停止",
  parameters: z.strictObject({}),
  execute(_args, { signal }) {
    signal?.throwIfAborted();
    return startGeneration();
  },
});

nodeTools.register({
  name: "configureAndGenerateAudio",
  description: "一步设置音频或音乐生成参数（Suno V6 / V6.1 的 custom/instrumental/style(兼容 tags)/title/negativeTags(兼容 negative_tags)/vocalGender(兼容 vocal_gender)/duration，或 Seed Audio 的 mode/scenario/voice/voiceDesign）与 prompt（灵感描述/歌词/纯音乐结构指令/台词）并立即启动后台生成；自定义纯音乐允许省略 prompt，也支持传入结构指令（≤5000 字）原样透传；默认立即返回已开始（用 getGenerationStatus 查询进度与结果），传 wait: true 可等待生成完成后返回输出与 musicTracks",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    custom: z.boolean().optional(),
    instrumental: z.boolean().optional(),
    style: z.string().max(1000).optional(),
    tags: z.string().max(1000).optional(),
    title: z.string().max(80).optional(),
    negativeTags: z.string().max(1000).optional(),
    negative_tags: z.string().max(1000).optional(),
    vocalGender: z.string().max(32).optional(),
    vocal_gender: z.string().max(32).optional(),
    duration: z.number().int().min(10).max(360).nullable().optional(),
    mode: z.enum(["omni-dubbing", "voice-design", "text-reading"]).optional(),
    scenario: z.enum(["text-reading", "omni-dubbing"]).optional(),
    voice: z.string().min(1).max(256).optional(),
    voiceDesign: voiceDesignToolSchema.optional(),
    language: z.string().min(1).optional(),
    sampleRate: z.number().int().positive().optional(),
    format: z.string().min(1).optional(),
    other: z.record(z.string(), z.json()).optional(),
    prompt: z.string().optional(),
    wait: z.boolean().optional(),
  }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    const { prompt: promptValue, wait, ...configPatch } = args;
    const configResult = await applyAudioConfig(configPatch, signal, true);
    if (promptValue !== undefined && (promptValue.trim().length > 0 || (isSunoMusic.value && data.value.sunoMusic.custom && data.value.sunoMusic.instrumental) || !data.value.prompt.trim())) {
      data.value.prompt = promptValue;
      data.value.promptModel = promptValue ? promptValue.split("\n").map(text => [{ type: "Write", text }]) : [];
    }
    signal?.throwIfAborted();
    const { started, waitDone } = startGenerationJob();
    if (!wait) return { ...started, config: configResult.config, prompt: data.value.prompt };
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
  name: "selectMusicTrack",
  description: "切换当前节点由 Suno 一次生成的多首音乐版本（传入 0 基 index 或 fileUrl），立即更新当前节点 audio 输出并流向下游",
  parameters: z.strictObject({
    index: z.number().int().min(0).optional(),
    fileUrl: z.string().trim().min(1).max(4096).optional(),
  }).refine(args => args.index !== undefined || args.fileUrl !== undefined, "请传入 index 或 fileUrl"),
  execute({ index, fileUrl }) {
    if (busy.value || disposed) throw new Error("音频正在处理或节点已关闭，请稍后切换");
    const tracks = activeMusicTracks.value;
    if (!tracks.length) throw new Error("当前节点没有可切换的音乐曲目版本");
    const normalizedFileUrl = fileUrl?.trim().replaceAll("\\", "/");
    // ACT: 严格模型按 fileUrl 切轨时常给可选 index 填占位 0；同时传入非空 fileUrl 与 index=0 时优先按 fileUrl 匹配。
    const useFileUrl = Boolean(normalizedFileUrl) && (index === undefined || index === 0);
    const matched = useFileUrl
      ? tracks.find(item => item.fileUrl === normalizedFileUrl)
      : index !== undefined
        ? tracks[index]
        : undefined;
    if (!matched) throw new Error("未找到对应的音乐曲目版本");
    selectMusicTrack(matched);
    return { selected: matched, total: tracks.length };
  },
});

nodeTools.register({
  name: "spawnMusicTrackNodes",
  description: "将当前 Suno 生成结果中的其余版本（或指定 0 基 indices）派生为画布右侧独立的音频节点（remote-audioNode）",
  parameters: z.strictObject({
    indices: z.array(z.number().int().min(0)).min(1).max(16).optional(),
  }),
  execute({ indices }, { signal }) {
    return spawnOtherMusicTracks(indices, signal);
  },
});

nodeTools.register({
  name: "listHistory",
  description: "列出当前音频生成节点保存的所有历史输出音频记录",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    signal?.throwIfAborted();
    const items = history.value ? await history.value.listItems() : await listHistoryItemsFallback();
    signal?.throwIfAborted();
    return {
      current: outputFile.value ?? null,
      total: items.length,
      items,
    };
  },
});

nodeTools.register({
  name: "selectHistory",
  description: "将历史记录中的指定音频（传入 listHistory 返回的 url 或文件名）切换为当前节点输出",
  parameters: z.strictObject({
    url: z.string().trim().min(1).max(4096),
  }),
  async execute({ url }, { signal }) {
    signal?.throwIfAborted();
    if (busy.value || disposed) throw new Error("当前节点正在处理中，无法切换历史记录");
    if (history.value) {
      const selected = await history.value.selectItem(url);
      return { selected };
    }
    const normalized = url.trim().replaceAll("\\", "/");
    const items = await listHistoryItemsFallback();
    signal?.throwIfAborted();
    const matched = items.find(item => item.url === normalized)
      ?? items.find(item => item.url.split("/").at(-1) === normalized);
    if (!matched) throw new Error(`未找到匹配的历史记录：${url}`);
    const selected = { ...matched };
    outputs.value.audio = { dataType: "AUDIO", value: selected };
    return { selected };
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
  flex-direction: column;
  justify-content: center;
  gap: 8px;

  .nodeSkeleton.resized & {
    height: 100%;
    min-height: 0;
    justify-content: flex-start;

    .audioEmpty { height: 100%; min-height: 0; }
  }

  .audioPreview { display: block; width: 100%; border-radius: var(--el-border-radius-base); }
  .audioEmpty { display: grid; place-items: center; width: 100%; min-height: 144px; color: var(--el-text-color-placeholder); }

  .musicTracksBar {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--el-border-color-lighter);
    background: var(--el-fill-color-lighter);
    text-align: left;

    .trackSwitchRow {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;

      .trackTabs {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        min-width: 0;

        .trackTab {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 3px 8px;
          border: 1px solid var(--el-border-color-lighter);
          border-radius: 6px;
          background: var(--el-bg-color);
          color: var(--el-text-color-secondary);
          font-family: inherit;
          font-size: 11px;
          line-height: 16px;
          cursor: pointer;
          transition: border-color 0.15s, background-color 0.15s, color 0.15s;

          &:hover:not(:disabled) {
            border-color: var(--el-border-color-darker);
            color: var(--el-text-color-primary);
          }

          &.active {
            border-color: var(--el-color-primary);
            background: var(--el-color-primary-light-9);
            color: var(--el-color-primary);
            font-weight: 600;
          }

          &:disabled {
            opacity: 0.55;
            cursor: not-allowed;
          }

          .trackDuration {
            opacity: 0.78;
            font-variant-numeric: tabular-nums;
          }
        }
      }

      .spawnButton {
        flex-shrink: 0;
        height: 22px;
        padding: 0 6px;
        font-size: 11px;
      }
    }

    .trackMetaRow {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;

      .trackMetaText {
        display: flex;
        flex-direction: column;
        gap: 2px;
        flex: 1;
        min-width: 0;

        .trackTitle {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          color: var(--el-text-color-primary);
          font-size: 12px;
          font-weight: 600;
          line-height: 16px;
        }

        .trackTags {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          color: var(--el-text-color-secondary);
          font-size: 11px;
          line-height: 15px;
        }
      }

      .lyricsToggle {
        flex-shrink: 0;
        height: 20px;
        padding: 0 6px;
        font-size: 11px;
      }
    }

    .trackLyrics {
      margin: 2px 0 0;
      padding: 8px;
      max-height: 140px;
      overflow: auto;
      border-radius: 6px;
      background: var(--el-bg-color);
      border: 1px solid var(--el-border-color-lighter);
      color: var(--el-text-color-regular);
      font-family: inherit;
      font-size: 11px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
    }
  }
}

.promptCard {
  .seedAudioHeader,
  .sunoHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;

    .sunoControls {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;

      .instrumentalSwitch {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--el-text-color-regular);
        font-size: 12px;
        white-space: nowrap;
        cursor: pointer;
        user-select: none;
      }
    }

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

  .sunoCustomPanel {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 8px;
    text-align: left;

    .sunoTitleRow {
      display: flex;
      align-items: center;
      gap: 8px;

      .titleLabel {
        flex: 0 0 54px;
        color: var(--el-text-color-secondary);
        font-size: 11px;
        font-weight: 600;
      }
    }

    .sunoTabHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--el-border-color-lighter);

      .sunoPromptTabs {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;

        .sunoPromptTab {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 10px;
          border: 1px solid transparent;
          border-radius: 7px;
          background: transparent;
          color: var(--el-text-color-secondary);
          font-family: inherit;
          font-size: 12px;
          line-height: 16px;
          cursor: pointer;
          transition: background-color 0.15s, border-color 0.15s, color 0.15s;

          &:hover {
            background: var(--el-fill-color-light);
            color: var(--el-text-color-primary);
          }

          &.active {
            border-color: var(--el-border-color);
            background: var(--el-fill-color-light);
            color: var(--el-text-color-primary);
            font-weight: 600;
          }

          .optionalTag {
            color: var(--el-text-color-placeholder);
            font-size: 10px;
            font-weight: 400;
          }

          .statusDot {
            width: 6px;
            height: 6px;
            border-radius: 50%;
            flex-shrink: 0;

            &.filledDot {
              background: var(--el-color-primary);
            }

            &.errorDot {
              background: var(--el-color-danger);
            }
          }
        }
      }

      .sunoTabHint {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: right;
        color: var(--el-text-color-placeholder);
        font-size: 11px;
      }
    }

    .sunoTextareaWrap {
      :deep(.el-textarea__inner) {
        font-size: 13px;
        line-height: 1.55;
        border-radius: 8px;
      }
    }
  }

  .requiredMark {
    margin-left: 2px;
    color: var(--el-color-danger);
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
