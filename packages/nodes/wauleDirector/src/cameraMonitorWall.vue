<template>
  <section class="cameraMonitorWall floatingPanel" :class="{ columnsThree: columns === 3 }" role="region" aria-label="多机位同屏监看墙" @keydown.stop @pointerdown.stop @wheel.stop>
    <header class="wallHeader">
      <div class="wallTitle">
        <icon-layout-grid :size="15" />
        <strong>多机位监看</strong>
        <span class="wallCount">{{ enabledCameras.length }} 机位</span>
      </div>
      <div class="wallControls">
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
    <div v-if="!enabledCameras.length" class="wallEmpty">
      <p>当前没有启用中的机位</p>
      <button type="button" :disabled="disabled" @click="emit('addCamera')"><icon-camera-plus :size="15" />新建机位</button>
    </div>
    <div v-else class="wallGrid" :style="{ '--wallColumns': columns }">
      <article v-for="camera in enabledCameras" :key="camera.id" class="monitorCell" :class="{ selected: selectedCameraId === camera.id, live: programCameraId === camera.id }" :style="{ '--cameraColor': colorOf(camera.id) }" @click="handleCellClick(camera.id)">
        <div class="cellFrame" :style="{ aspectRatio: String(aspect) }">
          <canvas :ref="el => bindCanvas(camera.id, el)" :width="canvasSize.width" :height="canvasSize.height" aria-hidden="true" />
          <div class="cellTop">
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
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { IconBroadcast, IconCameraPlus, IconLayoutGrid, IconX } from "@tabler/icons-vue";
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
}>(), {
  selectedCameraId: "",
  programCameraId: "",
  time: 0,
  aspect: 16 / 9,
  running: false,
  disabled: false,
});

const emit = defineEmits<{
  bindCanvas: [cameraId: string, element: HTMLCanvasElement | null];
  selectCamera: [cameraId: string];
  cutToCamera: [cameraId: string];
  addCamera: [];
  close: [];
}>();

const columns = ref<2 | 3>(props.cameras.length > 4 ? 3 : 2);
const liveSwitch = ref(false);
const bound = new Map<string, HTMLCanvasElement>();

const enabledCameras = computed(() => props.cameras.filter(camera => camera.enabled !== false).slice(0, 12));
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

watch(enabledCameras, list => {
  const activeIds = new Set(list.map(item => item.id));
  for (const id of [...bound.keys()]) {
    if (!activeIds.has(id)) {
      bound.delete(id);
      emit("bindCanvas", id, null);
    }
  }
});

onBeforeUnmount(() => {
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
  width: min(560px, calc(100% - 108px));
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

  &.columnsThree { width: min(740px, calc(100% - 108px)); }

  .wallHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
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

      .cellName {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        max-width: 65%;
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
