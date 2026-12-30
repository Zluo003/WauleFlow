<template>
  <el-popover v-model:visible="settingsVisible" trigger="click" placement="top-start" width="min(340px, calc(100vw - 24px))" :disabled="disabled" :showArrow="false" :popperStyle="{ padding: '14px' }">
    <template #reference>
      <el-button class="settingsButton" text size="small" :disabled="disabled" :aria-expanded="settingsVisible" aria-label="视频生成设置">
        <span v-if="!omitRatio && !retake" class="ratioShape" :style="ratioStyle(ratio)" aria-hidden="true" />
        <span>{{ [omitRatio || retake ? '' : formatRatio(ratio), formatSummaryResolution(resolution), duration && !retake ? `${duration}秒` : ''].filter(Boolean).join(' · ') }}</span>
        <component :is="settingsVisible ? IconChevronDown : IconChevronUp" :size="14" aria-hidden="true" />
      </el-button>
    </template>
    <div class="generationSettings nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <div v-if="modes.length" class="sectionLabel">生成模式</div>
      <el-select v-if="modes.length" v-model="mode" :disabled="disabled" :teleported="false" aria-label="视频生成模式">
        <el-option v-for="item in modes" :key="item.value" :value="item.value" :label="item.label" />
      </el-select>
      <div v-if="durations.length || resolutions.length" class="outputOptions">
        <div v-if="durations.length" class="outputField">
          <div class="sectionLabel">时长</div>
          <el-select v-model="duration" :disabled="disabled" :filterable="durations.length > 15" :teleported="false" aria-label="视频时长">
            <el-option v-for="item in durations" :key="item" :value="item" :label="`${item}秒`" />
          </el-select>
        </div>
        <div v-if="resolutions.length" class="outputField">
          <div class="sectionLabel">分辨率</div>
          <el-select :modelValue="resolution" :disabled="disabled" :teleported="false" aria-label="视频分辨率" @update:modelValue="selectResolution">
            <el-option v-for="item in resolutions" :key="item" :value="item" :label="formatResolutionOption(item)" />
          </el-select>
        </div>
      </div>
      <template v-if="!retake">
        <template v-if="omitRatio">
          <div class="sectionLabel">视频比例</div>
          <div class="settingsNotice">首尾帧模式下由首尾帧自动决定画幅，不传递比例</div>
        </template>
        <template v-else-if="ratios.length">
          <div class="sectionLabel">视频比例</div>
          <div class="ratioOptions" role="group" aria-label="视频比例">
            <el-button v-for="item in ratios" :key="item" class="ratioButton" :disabled="disabled" :aria-label="`比例 ${formatRatio(item)}`" :aria-pressed="ratio === item" @click="ratio = item">
              <span class="ratioContent">
                <span class="ratioShape" :style="ratioStyle(item)" aria-hidden="true" />
                <span>{{ formatRatio(item) }}</span>
              </span>
            </el-button>
          </div>
        </template>
      </template>
      <div v-if="model?.supportsDraftMode && !retake" class="draftOption">
        <div class="draftLabelGroup">
          <span class="sectionLabel">样片模式（480p 预演）</span>
          <span class="draftHint">先低成本生成 480p 样片，满意后一键转 1080p 正片</span>
        </div>
        <el-switch :modelValue="draftEnabled" :disabled="disabled" aria-label="样片模式" @update:modelValue="toggleDraftMode" />
      </div>
      <modelForm v-model="other" :rules="filteredRules" :disabled="disabled" />
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElButton, ElPopover, ElSelect, ElOption, ElSwitch } from "element-plus";
import { IconChevronDown, IconChevronUp } from "@tabler/icons-vue";
import type { NodeMediaModel } from "@wauleflow/nodes-scaffold/runtime";
import modelForm from "@wauleflow/node-shared/modelForm";

// 片段重拍的时长由选区决定、比例跟随原视频，不提供这两项选择。
const props = defineProps<{ model?: NodeMediaModel; disabled?: boolean; ratios: string[]; omitRatio?: boolean; retake?: boolean }>();
const settingsVisible = ref(false);
const duration = defineModel<number | undefined>("duration", { required: true });
const resolution = defineModel<string>("resolution", { required: true });
const ratio = defineModel<string>("ratio", { required: true });
const mode = defineModel<string>("mode", { required: true });
const other = defineModel<Record<string, unknown>>("other", { required: true });
const disallowedRuleFields = new Set(["seed", "generate_audio", "generateaudio", "audio", "sound"]);

function filterVideoRules(rules: NodeMediaModel["rules"]): NodeMediaModel["rules"] {
  if (!Array.isArray(rules)) return undefined;
  const filtered: NonNullable<NodeMediaModel["rules"]> = [];
  for (const entry of rules) {
    if (!entry || typeof entry !== "object") continue;
    const field = typeof entry.field === "string" ? entry.field.trim().toLowerCase() : "";
    if (field && disallowedRuleFields.has(field)) continue;
    let next = entry;
    if (Array.isArray(entry.children)) {
      const children = filterVideoRules(entry.children as NodeMediaModel["rules"]) ?? [];
      if (!children.length && !field) continue;
      next = { ...next, children };
    }
    if (Array.isArray(entry.control)) {
      next = {
        ...next,
        control: entry.control.map(branch => (
          branch && typeof branch === "object" && Array.isArray(branch.rule)
            ? { ...branch, rule: filterVideoRules(branch.rule as NodeMediaModel["rules"]) ?? [] }
            : branch
        )),
      };
    }
    filtered.push(next);
  }
  return filtered.length ? filtered : undefined;
}

const filteredRules = computed(() => filterVideoRules(props.model?.rules));
const modeLabels: Record<string, string> = {
  text: "文生视频", singleImage: "单图参考", startEndRequired: "首尾帧必填", endFrameOptional: "首尾帧", startFrameOptional: "首帧可选",
};
function formatArrayModeLabel(items: string[]) {
  const hasNonImageReference = items.some(entry => /^(videoReference|audioReference):[1-9]\d*$/.test(entry));
  return hasNonImageReference ? "混合参考" : "多图参考";
}
const modes = computed(() => (props.model?.mode ?? []).map(item => ({
  value: JSON.stringify(item),
  label: Array.isArray(item) ? formatArrayModeLabel(item) : modeLabels[item] ?? item,
})));
const mappings = computed(() => props.model?.durationResolutionMap ?? []);
const durations = computed(() => props.retake ? [] : [...new Set(mappings.value.flatMap(item => item.duration))].sort((a, b) => a - b));
const resolutions = computed(() => resolutionsFor(duration.value));
const draftEnabled = computed(() => props.model?.supportsDraftMode === true && resolution.value === "480p");

function selectResolution(value: string) {
  resolution.value = value;
}

function toggleDraftMode(enabled: string | number | boolean) {
  const active = enabled === true;
  if (active) {
    if (resolutions.value.includes("480p")) resolution.value = "480p";
    return;
  }
  if (resolutions.value.includes("1080p")) resolution.value = "1080p";
}

function formatResolutionOption(value: string) {
  if (!props.model?.supportsDraftMode) return value;
  if (value === "480p") return "480p（样片）";
  if (value === "1080p") return "1080p（正片）";
  return value;
}

function formatSummaryResolution(value: string) {
  if (props.model?.supportsDraftMode && value === "480p") return "样片 480p";
  return value;
}

function resolutionRank(value: string) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([kp]?)\s*$/i.exec(value);
  if (!match) return Number.parseFloat(value) || Infinity;
  const size = Number(match[1]);
  return match[2]?.toLowerCase() === "k" ? size * 1000 : size;
}

function resolutionsFor(value: number | undefined) {
  return [...new Set(mappings.value.filter(item => value !== undefined && item.duration.includes(value)).flatMap(item => item.resolution))]
    .sort((left, right) => resolutionRank(left) - resolutionRank(right));
}

function formatRatio(value: string) {
  return value === "adaptive" ? "自适应" : value;
}

function ratioStyle(value: string) {
  const [width, height] = value.split(":").map(Number);
  const aspect = width / height;
  if (!Number.isFinite(aspect) || aspect <= 0) return { display: "none" };
  return { width: `${16 * Math.min(aspect, 1)}px`, height: `${16 * Math.min(1 / aspect, 1)}px` };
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
  text-align: left;

  .sectionLabel {
    margin-bottom: 8px;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    font-weight: 500;
  }

  > .el-select { margin-bottom: 14px; }

  .outputOptions {
    display: flex;
    gap: 12px;
    margin-bottom: 14px;
    .outputField { flex: 1; min-width: 0; }
  }

  .settingsNotice {
    margin-bottom: 14px;
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--el-fill-color-light);
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.45;
    &:last-child { margin-bottom: 0; }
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

  .draftOption {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 14px;

    .draftLabelGroup {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;

      .sectionLabel { margin: 0; }
      .draftHint {
        color: var(--el-text-color-placeholder);
        font-size: 11px;
        line-height: 1.35;
      }
    }
  }
}
</style>
