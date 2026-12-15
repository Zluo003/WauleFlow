<template>
  <div class="composer" :class="{ dragOver: draggingFiles }" @dragenter.prevent="handleDragEnter" @dragover.prevent="handleDragOver" @dragleave="handleDragLeave" @drop.prevent="handleDrop">
    <div v-if="draggingFiles" class="dropHint" role="status">
      <icon-photo :size="18" aria-hidden="true" />
      <span>松开添加参考图（PNG、JPEG、WebP、GIF）</span>
    </div>
    <input ref="imageInput" class="imageInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple tabindex="-1" aria-label="上传参考图" @change="handleSelectImages" />
    <attachmentList v-if="attachments?.length" class="referenceImages" :attachments="attachments" removable :disabled="busy" @remove="emit('remove', $event)" />
    <el-input v-model="prompt" type="textarea" :autosize="{ minRows: 3, maxRows: 8 }" resize="none" :disabled="busy" placeholder="描述场景布局、人物走位与镜头运动，或上传/拖入/粘贴 1~4 张参考图生成 3D 白模…" aria-label="预演描述" @paste.capture="emit('paste', $event)" />
    <div class="composerBar">
      <div class="composerTools">
        <workspacePicker ref="folderPicker" v-model="sceneDirectory" :disabled="busy" />
        <button class="uploadImageButton" type="button" :disabled="busy || (attachments?.length ?? 0) >= 4" title="上传 1~4 张参考图（PNG、JPEG、WebP、GIF），支持拖入或粘贴" aria-label="上传参考图" @click="imageInput?.click()">
          <icon-photo :size="15" aria-hidden="true" />
          <span>参考图{{ attachments?.length ? ` (${attachments.length}/4)` : "" }}</span>
        </button>
        <modelPopover v-if="!hideModelPicker" v-model="selectedModel" v-model:reasoningEffort="reasoningEffort" class="modelPill" />
        <el-select v-model="aspectRatio" class="toolPill" aria-label="画面比例">
          <template #prefix><icon-aspect-ratio :size="15" aria-hidden="true" /></template>
          <el-option v-for="ratio in aspectRatios" :key="ratio" :label="ratio" :value="ratio" />
        </el-select>
        <el-select v-model="duration" class="toolPill" aria-label="预演时长">
          <template #prefix><icon-clock-hour-4 :size="15" aria-hidden="true" /></template>
          <el-option v-for="option in durationOptions" :key="option.value" :label="translate(option.label)" :value="option.value" />
        </el-select>
      </div>
      <button v-if="!sceneDirectory" class="generateButton" type="button" :disabled="busy" @click="folderPicker?.chooseDirectory()">
        <icon-folder :size="14" aria-hidden="true" />
        <span>选择文件夹</span>
      </button>
      <button v-else class="generateButton" type="button" :disabled="!canGenerate" :aria-busy="generating" @click="emit('generate')">
        <icon-player-play-filled :size="14" aria-hidden="true" />
        <span>生成预演</span>
      </button>
    </div>
  </div>
</template>

<script lang="ts">
import { markMessages } from "@wauleflow/i18n";

export const durationOptions = markMessages([
  { value: "auto", label: "自动时长" },
  { value: "5", label: "5 秒" },
  { value: "10", label: "10 秒" },
  { value: "15", label: "15 秒" },
]);
</script>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { translate } from "@wauleflow/i18n/vue";
import attachmentList from "@/components/agent/attachmentList.vue";
import type { AgentAttachment } from "@/components/agent/types";
import modelPopover from "@/components/modelPopover.vue";
import workspacePicker from "../../workspacePicker.vue";

const props = defineProps<{ attachments?: AgentAttachment[]; busy?: boolean; generating?: boolean; canGenerate?: boolean; hideModelPicker?: boolean }>();
const emit = defineEmits<{ paste: [event: ClipboardEvent]; addFiles: [files: File[]]; remove: [index: number]; generate: [] }>();
const prompt = defineModel<string>({ default: "" });
const sceneDirectory = defineModel<string>("directory", { default: "" });
const selectedModel = defineModel<string>("selectedModel", { default: "" });
const reasoningEffort = defineModel<string>("reasoningEffort", { default: "" });
const aspectRatios = ["16:9", "9:16", "2.39:1", "1.85:1", "4:3"];
const aspectRatio = defineModel<string>("aspectRatio", { default: "16:9" });
const duration = defineModel<string>("duration", { default: "auto" });
const folderPicker = ref<InstanceType<typeof workspacePicker>>();
const imageInput = ref<HTMLInputElement>();
const draggingFiles = ref(false);
let dragDepth = 0;

function hasDraggedFiles(event: DragEvent) {
  return !!event.dataTransfer?.types.includes("Files");
}

function handleDragEnter(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  dragDepth++;
  draggingFiles.value = !props.busy;
}

function handleDragOver(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  draggingFiles.value = !props.busy;
  if (event.dataTransfer) event.dataTransfer.dropEffect = draggingFiles.value ? "copy" : "none";
}

function handleDragLeave(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    draggingFiles.value = false;
  }
}

function handleDrop(event: DragEvent) {
  if (!hasDraggedFiles(event)) return;
  dragDepth = 0;
  draggingFiles.value = false;
  if (props.busy) return;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length) emit("addFiles", files);
}

function handleSelectImages(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length) emit("addFiles", files);
}

watch(() => props.busy, value => {
  if (value) {
    dragDepth = 0;
    draggingFiles.value = false;
  }
});

defineExpose({ selecting: computed(() => !!folderPicker.value?.selecting) });
</script>

<style scoped lang="scss">
.composer {
  position: relative;
  max-width: 800px;
  margin-inline: auto;
  padding: 16px 18px 12px;
  border: 1px solid color-mix(in srgb, var(--el-text-color-primary) 12%, transparent);
  border-radius: 22px;
  background: color-mix(in srgb, var(--el-bg-color-overlay) 78%, transparent);
  box-shadow: 0 30px 60px -30px rgb(0 0 0 / 45%), inset 0 1px 0 color-mix(in srgb, var(--el-text-color-primary) 6%, transparent);
  backdrop-filter: blur(16px);
  transition: border-color 0.2s, box-shadow 0.2s;

  &:focus-within {
    border-color: color-mix(in srgb, var(--el-color-primary) 55%, transparent);
    box-shadow: 0 30px 60px -30px rgb(0 0 0 / 45%), 0 0 0 4px color-mix(in srgb, var(--el-color-primary) 10%, transparent);
  }

  &.dragOver {
    border-style: dashed;
    border-color: var(--el-color-primary);
    box-shadow: 0 30px 60px -30px rgb(0 0 0 / 45%), 0 0 0 4px color-mix(in srgb, var(--el-color-primary) 16%, transparent);
  }

  @media (prefers-reduced-motion: reduce) { transition: none; }

  .dropHint {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border-radius: inherit;
    background: color-mix(in srgb, var(--el-bg-color-overlay) 88%, transparent);
    color: var(--el-color-primary);
    font-size: 14px;
    font-weight: 500;
    pointer-events: none;
    backdrop-filter: blur(6px);
  }

  .imageInput { display: none; }

  .referenceImages { margin-bottom: 10px; }

  :deep(.el-textarea__inner) {
    padding: 2px 2px 6px;
    box-shadow: none;
    background: transparent;
    font-size: 15px;
    line-height: 1.85;
  }

  .composerBar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 6px;

    .composerTools {
      display: flex;
      align-items: center;
      flex: 1 1 280px;
      flex-wrap: wrap;
      min-width: 0;
      gap: 6px;

      :deep(.workspaceButton) {
        max-width: 200px;
        height: 32px;
        margin: 0;
        padding: 0 12px;
        border-radius: 999px;
        background: var(--el-fill-color-light);
        color: var(--el-text-color-regular);

        &:hover { background: var(--el-fill-color); }
      }

      .uploadImageButton {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px;
        border: 0;
        border-radius: 999px;
        background: var(--el-fill-color-light);
        color: var(--el-text-color-regular);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
        transition: background-color 0.2s, color 0.2s;

        &:hover:not(:disabled) {
          background: var(--el-fill-color);
          color: var(--el-text-color-primary);
        }

        &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
        &:disabled { cursor: not-allowed; opacity: 0.45; }

        @media (prefers-reduced-motion: reduce) { transition: none; }
      }

      .modelPill {
        min-width: 0;
        max-width: 230px;

        :deep(.modelButton) {
          height: 32px;
          padding: 0 12px;
          border-radius: 999px;
          background: var(--el-fill-color-light);
        }
      }

      .toolPill {
        width: 124px;

        :deep(.el-select__wrapper) {
          min-height: 32px;
          padding: 0 12px;
          border-radius: 999px;
          background: var(--el-fill-color-light);
          box-shadow: none;

          &:hover { background: var(--el-fill-color); }
        }
      }
    }

    .generateButton {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 38px;
      margin-inline-start: auto;
      padding: 0 18px;
      border: 0;
      border-radius: 999px;
      background: var(--el-text-color-primary);
      color: var(--el-bg-color);
      font: inherit;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 0.2s, transform 0.2s;

      &:hover:not(:disabled) { transform: translateY(-1px); }
      &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 3px; }
      &:disabled { cursor: not-allowed; opacity: 0.32; }

      @media (prefers-reduced-motion: reduce) { transition: none; }
    }
  }
}
@container (max-width: 640px) { .composer { padding: 14px 14px 10px; } }
</style>
