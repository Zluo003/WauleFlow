<template>
  <section class="cameraMonitorWall floatingPanel" :class="{ columnsThree: columns === 3 }" role="region" aria-label="多机位同屏监看墙" @keydown="handleSectionKeyDown" @pointerdown.stop @wheel.stop>
    <header class="wallHeader">
      <div class="wallTitle">
        <icon-layout-grid :size="15" />
        <strong>多机位监看</strong>
        <span class="wallCount">{{ enabledCameras.length }} 机位</span>
      </div>
      <div class="wallControls">
        <button type="button" class="autoLiveToggle" :class="{ active: autoLive }" :disabled="disabled || !enabledCameras.length" :aria-pressed="autoLive" title="Auto-Live 自动导播：播放时按剧情节拍与剪辑语法实时切换机位，按 1~9 可随时接管" @click="emit('toggleAutoLive', !autoLive)">
          <icon-sparkles :size="14" />
          <span>{{ autoLive ? "Auto-Live 运行中" : "Auto-Live" }}</span>
        </button>
        <button type="button" class="autoCutButton" :disabled="disabled || !enabledCameras.length" title="按电影剪辑语法在当前多机位间一键生成成片剪辑轨" @click="emit('generateAutoCut')">
          <icon-wand :size="14" />
          <span>一键自动剪辑</span>
        </button>
        <button type="button" class="liveSwitchToggle" :class="{ active: liveSwitch }" :aria-pressed="liveSwitch" title="导播切镜模式：点击任意机位画面立即切入成片切镜轨" @click="liveSwitch = !liveSwitch">
          <icon-broadcast :size="14" />
          <span>{{ liveSwitch ? "导播切镜中" : "导播切镜" }}</span>
        </button>
        <div class="layoutSwitch" role="group" aria-label="监看网格列数">
          <button type="button" :class="{ active: columns === 2 }" :aria-pressed="columns === 2" title="2×2 宫格" @click="columns = 2">2×2</button>
          <button type="button" :class="{ active: columns === 3 }" :aria-pressed="columns === 3" title="3×2 宫格" @click="columns = 3">3×2</button>
        </div>
        <button type="button" class="iconBtn" :disabled="disabled || cameras.length >= 24" aria-label="新建机位" title="以当前视角新建机位" @click="emit('addCamera')"><icon-camera-plus :size="15" /></button>
        <button type="button" class="iconBtn" aria-label="关闭监看墙" title="关闭监看墙" @click="emit('close')"><icon-x :size="15" /></button>
      </div>
    </header>
    <div v-if="reasonSummary" class="liveReasonBar" role="status" aria-live="polite">
      <div class="liveReasonPill" :class="{ active: autoLive }" :title="reasonSummary">
        <i class="reasonDot" aria-hidden="true" />
        <span class="reasonText">{{ reasonSummary }}</span>
      </div>
      <span v-if="enabledCameras.length" class="shortcutHint">键盘 1~{{ Math.min(9, enabledCameras.length) }} 接管切镜</span>
    </div>
    <div v-if="!enabledCameras.length" class="wallEmpty">
      <p>当前没有启用中的机位</p>
      <button type="button" :disabled="disabled" @click="emit('addCamera')"><icon-camera-plus :size="15" />新建机位</button>
    </div>
    <div v-else class="wallGrid" :style="{ '--wallColumns': columns }">
      <article v-for="(camera, index) in enabledCameras" :key="camera.id" class="monitorCell" :class="{ selected: selectedCameraId === camera.id, live: programCameraId === camera.id }" :style="{ '--cameraColor': colorOf(camera.id) }" @click="handleCellClick(camera.id)">
        <div class="cellFrame" :style="{ aspectRatio: String(aspect) }">
          <canvas :ref="el => bindCanvas(camera.id, el)" :width="canvasSize.width" :height="canvasSize.height" aria-hidden="true" />
          <div class="cellTop">
            <span v-if="index < 9" class="hotkeyBadge" :class="{ live: programCameraId === camera.id }" :title="`按键盘 ${index + 1} 切入 ${camera.name}`">{{ index + 1 }}</span>
            <span class="cellName"><i class="cameraDot" aria-hidden="true" />{{ camera.name }}</span>
            <span v-if="programCameraId === camera.id" class="liveBadge">LIVE</span>
            <span class="cellFocal">{{ Math.round(sampleContinuousCamera(camera, time).focalLength) }}mm</span>
          </div>
          <div class="cellActions" @click.stop>
            <button type="button" class="cutButton" :disabled="disabled" title="在当前播放头切入此机位至成片" @click="emit('cutToCamera', camera.id)">
              <icon-broadcast :size="12" />
              <span>切入成片</span>
            </button>
            <button type="button" class="focusButton" :disabled="disabled" title="激活编辑此机位" @click="emit('selectCamera', camera.id)">编辑</button>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { IconBroadcast, IconCameraPlus, IconLayoutGrid, IconSparkles, IconWand, IconX } from "@tabler/icons-vue";
import { sampleContinuousCamera, type SceneCamera } from "./cameraDocument";
import { performanceColor } from "./performanceOverlay";

const props = withDefaults(defineProps<{
  cameras: readonly SceneCamera[];
  selectedCameraId?: string;
  programCameraId?: string;
  time?: number;
  aspect?: number;
  running?: boolean;
  disabled?: boolean;
  autoLive?: boolean;
  liveReason?: string;
}>(), {
  selectedCameraId: "",
  programCameraId: "",
  time: 0,
  aspect: 16 / 9,
  running: false,
  disabled: false,
  autoLive: false,
  liveReason: "",
});

const emit = defineEmits<{
  bindCanvas: [cameraId: string, element: HTMLCanvasElement | null];
  selectCamera: [cameraId: string];
  cutToCamera: [cameraId: string];
  toggleAutoLive: [enabled: boolean];
  generateAutoCut: [];
  addCamera: [];
  close: [];
}>();

const columns = ref<2 | 3>(props.cameras.length > 4 ? 3 : 2);
const liveSwitch = ref(false);
const bound = new Map<string, HTMLCanvasElement>();

const enabledCameras = computed(() => props.cameras.filter(camera => camera.enabled !== false).slice(0, 12));
const reasonSummary = computed(() => {
  const text = props.liveReason.trim();
  if (text) return text;
  if (props.autoLive) return "Auto-Live 自动导播待命中，播放时按剪辑语法实时切镜";
  return "";
});
const canvasSize = computed(() => {
  const ratio = Number.isFinite(props.aspect) && props.aspect > 0 ? props.aspect : 16 / 9;
  const longEdge = 560;
  return ratio >= 1
    ? { width: longEdge, height: Math.max(2, Math.round(longEdge / ratio / 2) * 2) }
    : { width: Math.max(2, Math.round(longEdge * ratio / 2) * 2), height: longEdge };
});

function colorOf(id: string) {
  return performanceColor("camera:" + id);
}

function bindCanvas(cameraId: string, element: unknown) {
  const canvas = element instanceof HTMLCanvasElement ? element : null;
  if (bound.get(cameraId) === canvas) return;
  if (canvas) bound.set(cameraId, canvas);
  else bound.delete(cameraId);
  emit("bindCanvas", cameraId, canvas);
}

function handleCellClick(cameraId: string) {
  if (props.disabled) return;
  if (liveSwitch.value || props.running) emit("cutToCamera", cameraId);
  else emit("selectCamera", cameraId);
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return !!target.closest("input,textarea,select,[contenteditable='true'],[role='textbox']");
}

function resolveDigitShortcutIndex(event: KeyboardEvent) {
  if (event.key >= "1" && event.key <= "9") return Number(event.key) - 1;
  if (/^Digit[1-9]$/.test(event.code)) return Number(event.code.slice(5)) - 1;
  if (/^Numpad[1-9]$/.test(event.code)) return Number(event.code.slice(6)) - 1;
  return -1;
}

function handleCameraShortcut(event: KeyboardEvent) {
  if (props.disabled || event.isComposing || event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
  if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return false;
  const index = resolveDigitShortcutIndex(event);
  if (index < 0 || index >= 9) return false;
  const target = enabledCameras.value[index];
  if (!target) return false;
  event.preventDefault();
  emit("cutToCamera", target.id);
  return true;
}

function handleSectionKeyDown(event: KeyboardEvent) {
  handleCameraShortcut(event);
  event.stopPropagation();
}

function handleWindowKeyDown(event: KeyboardEvent) {
  if (handleCameraShortcut(event)) event.stopPropagation();
}

watch(enabledCameras, list => {
  const activeIds = new Set(list.map(item => item.id));
  for (const id of [...bound.keys()]) {
    if (!activeIds.has(id)) {
      bound.delete(id);
      emit("bindCanvas", id, null);
    }
  }
});

onMounted(() => {
  window.addEventListener("keydown", handleWindowKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleWindowKeyDown);
  for (const id of bound.keys()) emit("bindCanvas", id, null);
  bound.clear();
});
</script>

<style scoped lang="scss">
.cameraMonitorWall {
  position: absolute;
  z-index: 12;
  top: 68px;
  right: 16px;
  display: flex;
  flex-direction: column;
  width: min(620px, calc(100% - 108px));
  max-height: calc(100% - 110px - var(--performanceBottom, 0px));
  padding: 8px;
  border-radius: 14px;
  background: var(--studioGlassBackground);
  outline: 1px solid var(--studioBorderColor);
  outline-offset: -1px;
  backdrop-filter: blur(8px);
  color: var(--el-text-color-primary);
  font-size: 12px;
  user-select: none;

  &.columnsThree { width: min(760px, calc(100% - 108px)); }

  .wallHeader {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px 8px;
    padding: 2px 4px 8px;

    .wallTitle {
      display: flex;
      align-items: center;
      gap: 6px;
      strong { font-size: 13px; font-weight: 600; }
      .wallCount { padding: 1px 6px; border-radius: 999px; background: var(--studioControlBackground); color: var(--el-text-color-secondary); font-size: 10px; }
    }

    .wallControls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;

      button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 26px;
        padding: 0 8px;
        border: 0;
        border-radius: 7px;
        background: var(--studioControlBackground);
        color: var(--el-text-color-regular);
        font: inherit;
        font-size: 11px;
        cursor: pointer;

        &:hover:not(:disabled) { background: var(--studioHoverBackground); color: var(--el-text-color-primary); }
        &:disabled { opacity: 0.45; cursor: default; }
      }

      .autoLiveToggle.active {
        background: var(--el-color-primary);
        color: #fff;
        font-weight: 600;
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-primary) 26%, transparent);
      }

      .autoCutButton:hover:not(:disabled) {
        color: var(--el-color-primary);
      }

      .liveSwitchToggle.active { background: var(--el-color-danger); color: #fff; font-weight: 600; }
      .layoutSwitch {
        display: inline-flex;
        gap: 2px;
        padding: 2px;
        border-radius: 8px;
        background: var(--studioControlBackground);
        > button { height: 22px; padding: 0 7px; background: transparent; &.active { background: var(--studioActiveBackground); color: var(--el-color-primary); font-weight: 600; } }
      }
      .iconBtn { width: 26px; padding: 0; }
    }
  }

  .liveReasonBar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 4px 8px;

    .liveReasonPill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      max-width: 100%;
      padding: 3px 9px;
      border-radius: 999px;
      background: var(--studioControlBackground);
      color: var(--el-text-color-regular);
      font-size: 11px;

      &.active {
        background: color-mix(in srgb, var(--el-color-primary) 16%, var(--studioControlBackground));
        color: var(--el-text-color-primary);
        .reasonDot { background: var(--el-color-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 25%, transparent); }
      }

      .reasonDot {
        flex-shrink: 0;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--el-color-success);
      }

      .reasonText {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .shortcutHint {
      flex-shrink: 0;
      color: var(--el-text-color-secondary);
      font-size: 10px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
  }

  .wallEmpty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 28px 16px;
    color: var(--el-text-color-secondary);
    button { display: inline-flex; align-items: center; gap: 5px; height: 30px; padding: 0 12px; border: 0; border-radius: 8px; background: var(--el-color-primary); color: #fff; font: inherit; cursor: pointer; }
  }

  .wallGrid {
    display: grid;
    grid-template-columns: repeat(var(--wallColumns, 2), minmax(0, 1fr));
    gap: 8px;
    overflow-y: auto;
    padding: 2px;
  }

  .monitorCell {
    position: relative;
    overflow: hidden;
    border-radius: 9px;
    outline: 2px solid transparent;
    background: #101318;
    cursor: pointer;
    transition: outline-color 140ms ease, transform 140ms ease;

    &:hover { outline-color: color-mix(in srgb, var(--cameraColor) 70%, transparent); }
    &.selected { outline-color: var(--cameraColor); }
    &.live { outline-color: var(--el-color-danger); box-shadow: 0 0 0 2px color-mix(in srgb, var(--el-color-danger) 28%, transparent); }

    .cellFrame {
      position: relative;
      width: 100%;
      background: #0b0d12;
      > canvas { display: block; width: 100%; height: 100%; object-fit: cover; }
    }

    .cellTop {
      position: absolute;
      inset: 6px 6px auto;
      display: flex;
      align-items: center;
      gap: 4px;
      pointer-events: none;

      .hotkeyBadge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        min-width: 18px;
        height: 18px;
        padding: 0 4px;
        border-radius: 5px;
        background: rgb(0 0 0 / 72%);
        outline: 1px solid rgb(255 255 255 / 22%);
        outline-offset: -1px;
        color: #fff;
        font-size: 10px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;

        &.live {
          background: var(--el-color-danger);
          outline-color: transparent;
        }
      }

      .cellName {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        max-width: 58%;
        padding: 2px 6px;
        border-radius: 5px;
        background: rgb(0 0 0 / 62%);
        color: #fff;
        font-size: 11px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .cameraDot { flex-shrink: 0; width: 7px; height: 7px; border-radius: 50%; background: var(--cameraColor); }
      .liveBadge { padding: 2px 5px; border-radius: 4px; background: var(--el-color-danger); color: #fff; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; }
      .cellFocal { margin-inline-start: auto; padding: 2px 5px; border-radius: 4px; background: rgb(0 0 0 / 56%); color: rgb(255 255 255 / 90%); font-size: 10px; font-variant-numeric: tabular-nums; }
    }

    .cellActions {
      position: absolute;
      inset: auto 6px 6px;
      display: flex;
      justify-content: flex-end;
      gap: 4px;

      button {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        height: 22px;
        padding: 0 7px;
        border: 0;
        border-radius: 5px;
        background: rgb(0 0 0 / 68%);
        color: #fff;
        font: inherit;
        font-size: 10px;
        cursor: pointer;

        &:hover:not(:disabled) { background: rgb(0 0 0 / 85%); }
        &.cutButton:hover:not(:disabled) { background: var(--el-color-danger); }
      }
    }
  }
}
</style>
