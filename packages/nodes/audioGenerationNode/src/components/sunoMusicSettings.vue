<template>
  <el-popover
    v-model:visible="settingsVisible"
    trigger="click"
    placement="top-start"
    width="min(360px, calc(100vw - 24px))"
    :disabled="disabled"
    :showArrow="false"
    :popperStyle="{ padding: '16px' }">
    <template #reference>
      <el-button class="settingsButton" text size="small" :disabled="disabled" :aria-expanded="settingsVisible" aria-label="音乐可选设置">
        <icon-adjustments-horizontal :size="15" aria-hidden="true" />
        <span>{{ summaryText }}</span>
        <component :is="settingsVisible ? IconChevronDown : IconChevronUp" :size="14" aria-hidden="true" />
      </el-button>
    </template>
    <div class="musicSettings nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <div class="settingsHeader">
        <icon-adjustments-horizontal :size="16" aria-hidden="true" />
        <span>音乐可选设置</span>
        <el-button v-if="hasOptionalValues" text size="small" class="resetButton" :disabled="disabled" @click="resetOptional">重置</el-button>
      </div>
      <div class="settingsFields">
        <div v-if="!instrumental" class="settingField">
          <span class="fieldLabel">人声性别</span>
          <el-segmented
            :modelValue="vocalGender"
            :options="sunoVocalGenderOptions"
            :disabled="disabled"
            block
            aria-label="人声性别"
            @update:modelValue="vocalGender = ($event as SunoVocalGender)" />
        </div>
        <div v-if="custom" class="settingField">
          <span class="fieldLabel">目标时长</span>
          <div class="durationRow">
            <el-input-number
              :modelValue="duration"
              :min="limits.minDurationSeconds"
              :max="limits.maxDurationSeconds"
              :step="10"
              :precision="0"
              :disabled="disabled"
              controlsPosition="right"
              placeholder="自动"
              aria-label="目标时长（秒）"
              @update:modelValue="updateDuration" />
            <span class="unitText">秒（{{ limits.minDurationSeconds }}–{{ limits.maxDurationSeconds }}）</span>
          </div>
        </div>
        <div v-if="custom" class="settingField verticalField">
          <span class="fieldLabel">排除风格</span>
          <el-input
            :modelValue="negativeTags"
            :maxlength="limits.negativeTagsMaxChars"
            :disabled="disabled"
            clearable
            size="small"
            placeholder="不希望出现的风格或元素，如：metal, screaming"
            aria-label="排除风格"
            @update:modelValue="negativeTags = String($event ?? '')" />
        </div>
      </div>
      <div class="settingsTip">未填写的可选项将省略不发送，由模型自动决定。</div>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElButton, ElInput, ElInputNumber, ElPopover, ElSegmented } from "element-plus";
import { IconAdjustmentsHorizontal, IconChevronDown, IconChevronUp } from "@tabler/icons-vue";
import type { AudioMusicLimits } from "@wauleflow/nodes-scaffold/runtime";
import { sunoVocalGenderOptions, type SunoVocalGender } from "../sunoMusic";

const props = defineProps<{
  custom: boolean;
  instrumental: boolean;
  limits: Required<AudioMusicLimits>;
  disabled?: boolean;
}>();

const settingsVisible = ref(false);
const vocalGender = defineModel<SunoVocalGender>("vocalGender", { required: true });
const negativeTags = defineModel<string>("negativeTags", { required: true });
const duration = defineModel<number | undefined>("duration", { required: true });

const hasOptionalValues = computed(() =>
  (!props.instrumental && Boolean(vocalGender.value))
  || (props.custom && (duration.value !== undefined || Boolean(negativeTags.value.trim()))),
);

const summaryText = computed(() => {
  const parts: string[] = [];
  if (!props.instrumental && vocalGender.value) {
    parts.push(vocalGender.value === "Male" ? "男声" : "女声");
  }
  if (props.custom && duration.value !== undefined) {
    parts.push(`${duration.value}秒`);
  }
  if (props.custom && negativeTags.value.trim()) {
    parts.push("排除风格");
  }
  return parts.length ? parts.join(" · ") : "音乐设置";
});

function updateDuration(value: number | null | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) {
    duration.value = Math.round(value);
    return;
  }
  duration.value = undefined;
}

function resetOptional() {
  if (!props.instrumental) vocalGender.value = "";
  if (props.custom) {
    duration.value = undefined;
    negativeTags.value = "";
  }
}
</script>

<style scoped lang="scss">
.settingsButton {
  flex-shrink: 0;
  :deep(> span) { gap: 6px; }
}

.musicSettings {
  text-align: left;

  .settingsHeader {
    display: flex;
    align-items: center;
    gap: 8px;
    padding-bottom: 10px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
    color: var(--el-text-color-primary);
    font-size: 13px;
    font-weight: 600;

    .resetButton {
      margin-left: auto;
      height: 20px;
      padding: 0 6px;
      font-size: 11px;
    }
  }

  .settingsFields {
    display: flex;
    flex-direction: column;
    gap: 12px;

    .settingField {
      display: flex;
      align-items: center;
      gap: 12px;

      &.verticalField {
        flex-direction: column;
        align-items: stretch;
        gap: 6px;

        .fieldLabel { flex: none; }
      }

      .fieldLabel {
        flex: 0 0 58px;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      .el-segmented {
        flex: 1;
        min-width: 0;
        --el-border-radius-base: 8px;
        --el-segmented-item-selected-bg-color: var(--el-fill-color-darker);
        --el-segmented-item-selected-color: var(--el-text-color-primary);

        :deep(.el-segmented__item) { min-width: 0; padding: 0 8px; }
        :deep(.el-segmented__item-label) { font-size: 12px; }
      }

      .durationRow {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
        min-width: 0;

        .el-input-number {
          width: 112px;
        }

        .unitText {
          color: var(--el-text-color-placeholder);
          font-size: 11px;
          white-space: nowrap;
        }
      }
    }
  }

  .settingsTip {
    margin-top: 12px;
    color: var(--el-text-color-placeholder);
    font-size: 11px;
    line-height: 16px;
  }
}
</style>
