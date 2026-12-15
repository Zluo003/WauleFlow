<template>
  <div
    class="teamAudioPlayer nodrag nopan nowheel"
    @pointerdown.stop
    @mousedown.stop
    @click.stop
    @dblclick.stop>
    <audio
      ref="audioElement"
      :src="playbackSrc || undefined"
      preload="auto"
      :aria-label="name"
      @loadedmetadata="syncMetadata"
      @durationchange="syncMetadata"
      @loadeddata="onLoadedData"
      @timeupdate="syncTime"
      @play="playing = true"
      @pause="playing = false"
      @ended="playing = false"
      @volumechange="syncVolume"
      @error="onAudioError" />

    <div class="audioTopRow">
      <icon-music class="audioIcon" :size="16" aria-hidden="true" />
      <span class="audioName" :title="name">{{ name }}</span>
      <span class="audioTime">{{ formatTime(currentTime) }} / {{ formatTime(duration) }}</span>
    </div>

    <div v-if="preparing || previewError" class="audioStatus">
      {{ preparing ? "正在生成兼容音频预览…" : previewError }}
    </div>

    <div class="audioControls">
      <el-button
        class="playButton"
        size="small"
        type="primary"
        circle
        :disabled="(!ready && !duration) || preparing"
        :aria-label="playing ? '暂停音频' : '播放音频'"
        :title="playing ? '暂停' : '播放'"
        @click.stop="togglePlayback">
        <icon-player-pause v-if="playing" :size="14" aria-hidden="true" />
        <icon-player-play v-else :size="14" aria-hidden="true" />
      </el-button>

      <el-slider
        class="progressSlider"
        :modelValue="currentTime"
        :min="0"
        :max="duration || 1"
        :step="0.01"
        :disabled="!duration || preparing"
        :showTooltip="false"
        aria-label="音频播放进度"
        @input="seek" />

      <el-button
        class="muteButton"
        size="small"
        text
        circle
        :aria-label="muted ? '取消静音' : '静音'"
        :title="muted ? '取消静音' : '静音'"
        @click.stop="toggleMute">
        <icon-volume-off v-if="muted" :size="15" aria-hidden="true" />
        <icon-volume v-else :size="15" aria-hidden="true" />
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { IconMusic, IconPlayerPause, IconPlayerPlay, IconVolume, IconVolumeOff } from "@tabler/icons-vue";
import { useMediaPreview } from "@wauleflow/node-shared/mediaPreview";

const props = defineProps<{
  src: string;
  name: string;
}>();

const emit = defineEmits<{
  fallback: [];
}>();

const audioElement = ref<HTMLAudioElement>();
const ready = ref(false);
const playing = ref(false);
const muted = ref(false);
const currentTime = ref(0);
const duration = ref(0);
let fallbackTriggered = false;
let disposed = false;

const { src: playbackSrc, preparing, error: previewError, handleError, handleLoaded } = useMediaPreview(() => props.src, "audio");

watch(playbackSrc, () => {
  audioElement.value?.pause();
  ready.value = false;
  playing.value = false;
  currentTime.value = 0;
  duration.value = 0;
}, { flush: "sync" });

watch(() => props.src, value => {
  if (!value.startsWith("blob:")) {
    fallbackTriggered = false;
  }
});

onBeforeUnmount(() => {
  disposed = true;
  audioElement.value?.pause();
});

function formatTime(value: number): string {
  const seconds = Math.floor(Number.isFinite(value) ? Math.max(0, value) : 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function syncMetadata() {
  const el = audioElement.value;
  if (!el) return;
  const total = el.duration;
  duration.value = Number.isFinite(total) && total > 0 ? total : 0;
  if (duration.value > 0) ready.value = true;
}

function onLoadedData(event: Event) {
  if (handleLoaded(event)) {
    ready.value = true;
    syncMetadata();
  }
}

function syncTime() {
  currentTime.value = audioElement.value?.currentTime ?? 0;
}

function syncVolume() {
  if (!audioElement.value) return;
  muted.value = audioElement.value.muted || audioElement.value.volume === 0;
}

async function togglePlayback() {
  const el = audioElement.value;
  if (!el) return;
  if (!el.paused) {
    el.pause();
    return;
  }
  try {
    await el.play();
  } catch (error) {
    if (!disposed && !(error instanceof DOMException && error.name === "AbortError")) {
      ElMessage.error("音频播放失败");
    }
  }
}

function seek(value: number | number[]) {
  const el = audioElement.value;
  const next = Array.isArray(value) ? value[0] : value;
  if (!el || typeof next !== "number" || !Number.isFinite(next)) return;
  el.currentTime = Math.min(duration.value || next, Math.max(0, next));
  currentTime.value = el.currentTime;
}

function toggleMute() {
  const el = audioElement.value;
  if (!el) return;
  el.muted = !el.muted;
  syncVolume();
}

function onAudioError(event: Event) {
  ready.value = false;
  playing.value = false;
  if (!fallbackTriggered && !props.src.startsWith("blob:")) {
    fallbackTriggered = true;
    emit("fallback");
    return;
  }
  handleError(event);
}
</script>

<style lang="scss" scoped>
.teamAudioPlayer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);

  .audioTopRow {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 12px;

    .audioIcon {
      flex-shrink: 0;
      color: var(--el-color-primary);
    }

    .audioName {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }

    .audioTime {
      flex-shrink: 0;
      font-size: 11px;
      color: var(--el-text-color-secondary);
      font-variant-numeric: tabular-nums;
    }
  }

  .audioStatus {
    font-size: 11px;
    color: var(--el-text-color-secondary);
  }

  .audioControls {
    display: flex;
    align-items: center;
    gap: 10px;

    .playButton {
      flex-shrink: 0;
      width: 30px;
      height: 30px;
      padding: 0;
    }

    .progressSlider {
      flex: 1;
      min-width: 0;
      --el-slider-height: 3px;
      --el-slider-button-size: 10px;
    }

    .muteButton {
      flex-shrink: 0;
      width: 28px;
      height: 28px;
      padding: 0;
      color: var(--el-text-color-regular);
    }
  }
}
</style>
