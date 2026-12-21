<template>
  <el-popover v-model:visible="settingsVisible" trigger="click" placement="top-start" width="min(340px, calc(100vw - 24px))" :disabled="disabled" :showArrow="false" :popperStyle="{ padding: '14px' }">
    <template #reference>
      <el-button class="settingsButton" text size="small" :disabled="disabled" :aria-expanded="settingsVisible" aria-label="图片生成设置">
        <span class="ratioShape" :style="ratioStyle(ratio)" aria-hidden="true" />
        <span>{{ summaryLabel }}</span>
        <component :is="settingsVisible ? IconChevronDown : IconChevronUp" :size="14" aria-hidden="true" />
      </el-button>
    </template>
    <div class="generationSettings nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <template v-if="showSizeOptions">
        <div class="sectionLabel">分辨率</div>
        <el-radio-group v-model="size" class="sizeOptions" :disabled="disabled" aria-label="图片分辨率">
          <el-radio-button v-for="item in sizes" :key="item" :value="item">{{ item }}</el-radio-button>
        </el-radio-group>
      </template>
      <div class="sectionLabel">比例</div>
      <div class="ratioOptions" role="group" aria-label="图片比例">
        <el-button
          v-for="item in ratios"
          :key="item"
          class="ratioButton"
          :disabled="disabled"
          :aria-label="`比例 ${formatRatio(item)}`"
          :aria-pressed="ratio === item"
          @click="ratio = item">
          <span class="ratioContent">
            <span class="ratioShape" :style="ratioStyle(item)" aria-hidden="true" />
            <span>{{ formatRatio(item) }}</span>
          </span>
        </el-button>
      </div>
      <modelForm v-model="other" :rules="model?.rules" :disabled="disabled" />
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElButton, ElPopover, ElRadioGroup, ElRadioButton } from "element-plus";
import { IconChevronDown, IconChevronUp } from "@tabler/icons-vue";
import { t } from "@wauleflow/i18n/vue";
import type { NodeMediaModel } from "@wauleflow/nodes-scaffold/runtime";
import modelForm from "./modelForm.vue";

const props = defineProps<{ sizes: string[]; ratios: string[]; model?: NodeMediaModel; disabled?: boolean }>();
const settingsVisible = ref(false);
const size = defineModel<string>("size", { required: true });
const ratio = defineModel<string>("ratio", { required: true });
const other = defineModel<Record<string, unknown>>("other", { required: true });

const showSizeOptions = computed(() => !props.model?.supportsGridUpscale && props.sizes.length > 1);

const outputBadge = computed(() => {
  if (props.model?.supportsGridUpscale) return "";
  if (other.value?.layer === true) return t`图层拆解`;
  const rawCount = Number(other.value?.n ?? other.value?.count);
  const count = Number.isInteger(rawCount) && rawCount > 0 ? rawCount : 1;
  return t`${count}张`;
});

const summaryLabel = computed(() => {
  const sizeLabel = props.model?.supportsGridUpscale
    ? ""
    : showSizeOptions.value
      ? size.value
      : (props.sizes[0] ?? "");
  return [formatRatio(ratio.value), sizeLabel, outputBadge.value].filter(Boolean).join(" · ");
});

function formatRatio(value: string) {
  const normalized = value.trim().toLowerCase();
  return normalized === "auto" || normalized === "adaptive" ? t`自适应` : value;
}

function ratioStyle(value: string) {
  const parts = value.split(":");
  if (parts.length !== 2) return { display: "none" };
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const aspect = width / height;
  if (!Number.isFinite(aspect) || aspect <= 0) return { display: "none" };
  const boxWidth = Math.max(3, Math.round(16 * Math.min(aspect, 1) * 10) / 10);
  const boxHeight = Math.max(3, Math.round(16 * Math.min(1 / aspect, 1) * 10) / 10);
  return { width: `${boxWidth}px`, height: `${boxHeight}px` };
}
</script>

<style scoped lang="scss">
.ratioShape {
  display: inline-block;
  flex-shrink: 0;
  border: 1px solid currentColor;
  border-radius: 2px;
  box-sizing: border-box;
}

.settingsButton {
  flex-shrink: 0;
  :deep(> span) { gap: 6px; }
}

.generationSettings {
  max-height: min(520px, 72vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding-right: 2px;
  text-align: left;
  .sectionLabel {
    margin-bottom: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    font-weight: 500;
  }

  .sizeOptions {
    display: flex;
    gap: 8px;
    margin-bottom: 14px;
    .el-radio-button {
      flex: 1;
      --el-radio-button-checked-bg-color: var(--el-fill-color);
      --el-radio-button-checked-text-color: var(--el-text-color-primary);
      --el-radio-button-checked-border-color: var(--el-text-color-regular);

      :deep(.el-radio-button__inner) {
        width: 100%;
        padding: 8px 12px;
        border: 1px solid var(--el-border-color);
        border-radius: var(--el-border-radius-base);
        box-shadow: none;

        &:hover { color: var(--el-text-color-primary); }
      }

      &.is-active :deep(.el-radio-button__inner) {
        border-color: var(--el-text-color-regular);
      }
    }
  }

  .ratioOptions {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 8px;

    .ratioButton {
      height: 60px;
      margin: 0;
      padding: 8px 4px;
      color: var(--el-text-color-secondary);
      --el-button-bg-color: var(--el-fill-color-light);
      --el-button-hover-bg-color: var(--el-fill-color);
      --el-button-hover-text-color: var(--el-text-color-primary);
      --el-button-hover-border-color: var(--el-border-color-darker);

      &[aria-pressed="true"] {
        color: var(--el-text-color-primary);
        border-color: var(--el-text-color-regular);
        background: var(--el-fill-color);
      }

      .ratioContent {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        font-size: 12px;
      }
    }
  }
}
</style>
