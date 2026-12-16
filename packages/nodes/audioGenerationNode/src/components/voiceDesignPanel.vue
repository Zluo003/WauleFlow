<template>
  <div class="voiceDesignPanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop>
    <div class="designHeader">
      <button type="button" class="headerToggle" :aria-expanded="!collapsed" @click="collapsed = !collapsed">
        <icon-wand :size="15" aria-hidden="true" />
        <span class="headerTitle">音色特征设计</span>
        <span v-if="summaryText" class="summaryText">{{ summaryText }}</span>
        <span v-else class="summaryPlaceholder">选择声线维度或输入自定义特征</span>
        <component :is="collapsed ? IconChevronDown : IconChevronUp" :size="14" class="toggleIcon" aria-hidden="true" />
      </button>
      <div class="headerActions">
        <el-button v-if="hasDesign" text size="small" class="clearButton" :disabled="disabled" @click="clearDesign">清空</el-button>
      </div>
    </div>

    <div v-show="!collapsed" class="designBody">
      <div class="presetRow" role="group" aria-label="快捷音色预设">
        <span class="rowLabel">灵感预设</span>
        <div class="chipWrap">
          <button
            v-for="preset in voiceDesignPresets"
            :key="preset.id"
            type="button"
            class="presetChip"
            :disabled="disabled"
            @click="applyPreset(preset.config)">
            <icon-sparkles :size="12" aria-hidden="true" />
            <span>{{ preset.label }}</span>
          </button>
        </div>
      </div>

      <div class="compactGrid">
        <div class="dimensionRow" role="group" aria-label="音色性别">
          <span class="rowLabel">性别</span>
          <div class="chipWrap">
            <button
              v-for="item in voiceDesignGenders"
              :key="item"
              type="button"
              class="optionChip"
              :class="{ active: design.gender === item }"
              :disabled="disabled"
              :aria-pressed="design.gender === item"
              @click="toggleSingle('gender', item)">
              {{ item }}
            </button>
          </div>
        </div>

        <div class="dimensionRow" role="group" aria-label="音色年龄段">
          <span class="rowLabel">年龄段</span>
          <div class="chipWrap">
            <button
              v-for="item in voiceDesignAges"
              :key="item"
              type="button"
              class="optionChip"
              :class="{ active: design.age === item }"
              :disabled="disabled"
              :aria-pressed="design.age === item"
              @click="toggleSingle('age', item)">
              {{ item }}
            </button>
          </div>
        </div>
      </div>

      <div class="dimensionRow" role="group" aria-label="语种与口音">
        <span class="rowLabel">语种口音</span>
        <div class="chipWrap">
          <button
            v-for="item in voiceDesignAccents"
            :key="item"
            type="button"
            class="optionChip"
            :class="{ active: design.accent === item }"
            :disabled="disabled"
            :aria-pressed="design.accent === item"
            @click="toggleSingle('accent', item)">
            {{ item }}
          </button>
        </div>
      </div>

      <div class="dimensionRow" role="group" aria-label="情感风格">
        <span class="rowLabel">情感风格</span>
        <div class="chipWrap">
          <button
            v-for="item in voiceDesignEmotions"
            :key="item"
            type="button"
            class="optionChip"
            :class="{ active: design.emotion === item }"
            :disabled="disabled"
            :aria-pressed="design.emotion === item"
            @click="toggleSingle('emotion', item)">
            {{ item }}
          </button>
        </div>
      </div>

      <div class="dimensionRow" role="group" aria-label="音色质感与表现力">
        <span class="rowLabel">音色质感</span>
        <div class="chipWrap">
          <button
            v-for="item in voiceDesignTraits"
            :key="item"
            type="button"
            class="optionChip"
            :class="{ active: design.traits.includes(item) }"
            :disabled="disabled"
            :aria-pressed="design.traits.includes(item)"
            @click="toggleTrait(item)">
            {{ item }}
          </button>
        </div>
      </div>

      <div class="descriptionRow">
        <span class="rowLabel">特征补充</span>
        <el-input
          :modelValue="design.description"
          type="textarea"
          :rows="2"
          resize="none"
          size="small"
          :maxlength="500"
          :disabled="disabled"
          placeholder="补充声线细节（如：略带烟嗓、吐字沉稳、语速偏慢、带一丝笑意）；朗读台词请写在下方输入框"
          aria-label="自定义音色特征描述"
          @update:modelValue="updateField('description', String($event ?? ''))" />
      </div>

      <div class="designTip">
        <icon-info-circle :size="13" aria-hidden="true" />
        <span v-if="audioReferenceCount > 0">已关联 {{ audioReferenceCount }}/6 条参考音频塑造声线，生成时会自动结合上方特征与下方台词。</span>
        <span v-else-if="selectedVoiceLabel">当前叠加基础音色「{{ selectedVoiceLabel }}」，如需完全自由定制可点击清除基础音色。</span>
        <span v-else>可留空基础音色完全按描述定制，或连入最多 6 条参考音频塑造声线；下方请填写待朗读台词与表演指令。</span>
        <el-button v-if="selectedVoiceLabel" text size="small" class="inlineAction" :disabled="disabled" @click="emit('clearVoice')">清除基础音色</el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElButton, ElInput } from "element-plus";
import { IconChevronDown, IconChevronUp, IconInfoCircle, IconSparkles, IconWand } from "@tabler/icons-vue";
import {
  buildVoiceDesignSummary,
  createEmptyVoiceDesign,
  hasVoiceDesignContent,
  voiceDesignAccents,
  voiceDesignAges,
  voiceDesignEmotions,
  voiceDesignGenders,
  voiceDesignPresets,
  voiceDesignTraits,
  type VoiceDesignConfig,
} from "../seedAudio";

defineProps<{
  disabled?: boolean;
  audioReferenceCount: number;
  selectedVoiceLabel?: string;
}>();

const emit = defineEmits<{ clearVoice: [] }>();
const design = defineModel<VoiceDesignConfig>({ required: true });
const collapsed = ref(false);

const hasDesign = computed(() => hasVoiceDesignContent(design.value));
const summaryText = computed(() => buildVoiceDesignSummary(design.value));

function updateField<K extends keyof VoiceDesignConfig>(key: K, value: VoiceDesignConfig[K]) {
  design.value = { ...design.value, [key]: value };
}

function toggleSingle(key: "gender" | "age" | "accent" | "emotion", value: string) {
  updateField(key, design.value[key] === value ? "" : value);
}

function toggleTrait(value: string) {
  const exists = design.value.traits.includes(value);
  const next = exists
    ? design.value.traits.filter(item => item !== value)
    : [...design.value.traits, value];
  updateField("traits", next);
}

function applyPreset(preset: VoiceDesignConfig) {
  design.value = {
    gender: preset.gender,
    age: preset.age,
    accent: preset.accent,
    emotion: preset.emotion,
    traits: [...preset.traits],
    description: preset.description,
  };
  collapsed.value = false;
}

function clearDesign() {
  design.value = createEmptyVoiceDesign();
}
</script>

<style scoped lang="scss">
.voiceDesignPanel {
  margin-bottom: 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-fill-color-lighter);
  text-align: left;

  .designHeader {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;

    .headerToggle {
      display: flex;
      align-items: center;
      gap: 6px;
      flex: 1;
      min-width: 0;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--el-text-color-primary);
      font-family: inherit;
      font-size: 12px;
      text-align: left;
      cursor: pointer;

      .headerTitle {
        flex-shrink: 0;
        font-weight: 600;
      }

      .summaryText {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--el-color-primary);
        font-size: 11px;
      }

      .summaryPlaceholder {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--el-text-color-placeholder);
        font-size: 11px;
      }

      .toggleIcon {
        margin-left: auto;
        flex-shrink: 0;
        color: var(--el-text-color-secondary);
      }
    }

    .headerActions {
      display: flex;
      align-items: center;
      flex-shrink: 0;

      .clearButton {
        height: 20px;
        padding: 0 5px;
        font-size: 11px;
      }
    }
  }

  .designBody {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px 10px;
    border-top: 1px solid var(--el-border-color-lighter);

    .compactGrid {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 8px 16px;
    }

    .presetRow,
    .dimensionRow,
    .descriptionRow {
      display: flex;
      align-items: flex-start;
      gap: 8px;

      .rowLabel {
        flex: 0 0 52px;
        padding-top: 3px;
        color: var(--el-text-color-secondary);
        font-size: 11px;
        line-height: 18px;
      }

      .chipWrap {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        flex: 1;
        min-width: 0;
      }
    }

    .presetChip {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 2px 8px;
      border: 1px dashed var(--el-border-color);
      border-radius: 999px;
      background: var(--el-bg-color);
      color: var(--el-text-color-regular);
      font-family: inherit;
      font-size: 11px;
      line-height: 18px;
      cursor: pointer;
      transition: border-color 0.15s, color 0.15s;

      &:hover:not(:disabled) {
        border-color: var(--el-color-primary);
        color: var(--el-color-primary);
      }

      &:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
    }

    .optionChip {
      padding: 2px 8px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: 6px;
      background: var(--el-bg-color);
      color: var(--el-text-color-secondary);
      font-family: inherit;
      font-size: 11px;
      line-height: 18px;
      cursor: pointer;
      transition: background-color 0.15s, border-color 0.15s, color 0.15s;

      &:hover:not(:disabled) {
        border-color: var(--el-border-color-darker);
        color: var(--el-text-color-primary);
      }

      &.active {
        border-color: var(--el-color-primary);
        background: var(--el-color-primary-light-9);
        color: var(--el-color-primary);
        font-weight: 500;
      }

      &:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
    }

    .descriptionRow {
      :deep(.el-textarea__inner) {
        font-size: 12px;
        line-height: 1.5;
        border-radius: 8px;
      }
    }

    .designTip {
      display: flex;
      align-items: center;
      gap: 5px;
      color: var(--el-text-color-secondary);
      font-size: 11px;
      line-height: 16px;

      > svg {
        flex-shrink: 0;
        color: var(--el-text-color-placeholder);
      }

      .inlineAction {
        margin-left: auto;
        flex-shrink: 0;
        height: 20px;
        padding: 0 6px;
        font-size: 11px;
      }
    }
  }
}
</style>
