<template>
  <el-popover
    v-model:visible="visible"
    trigger="click"
    placement="top-start"
    width="min(540px, calc(100vw - 24px))"
    :disabled="disabled"
    :showArrow="false"
    :popperStyle="{ padding: '14px' }">
    <template #reference>
      <el-button
        class="voiceTrigger"
        :class="{ warningTrigger: required && !voice }"
        text
        size="small"
        :disabled="disabled"
        :title="triggerTooltip"
        :aria-expanded="visible"
        aria-label="选择音色">
        <component :is="voice ? IconMicrophone : IconSparkles" :size="15" aria-hidden="true" />
        <span class="triggerLabel">{{ triggerLabel }}</span>
        <component :is="visible ? IconChevronDown : IconChevronUp" :size="14" aria-hidden="true" />
      </el-button>
    </template>
    <div class="voicePicker nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @keydown.stop @wheel.stop>
      <div class="pickerHeader">
        <div class="headerTitle">
          <icon-microphone :size="16" aria-hidden="true" />
          <span>官方音色库</span>
          <span class="countBadge">{{ hasActiveFilter ? `${filteredVoices.length} / ${normalizedVoices.length}` : `${normalizedVoices.length} 个` }}</span>
        </div>
        <el-button v-if="hasActiveFilter" text size="small" class="resetButton" @click="resetFilters">重置筛选</el-button>
      </div>

      <el-input
        v-model="query"
        class="searchInput"
        size="small"
        clearable
        placeholder="搜索音色名、风格、性别、年龄或音色 ID"
        aria-label="搜索音色">
        <template #prefix>
          <icon-search :size="14" aria-hidden="true" />
        </template>
      </el-input>

      <div class="categoryTabs" role="tablist" aria-label="音色风格分类">
        <button
          v-for="tab in categoryTabs"
          :key="tab.category"
          type="button"
          role="tab"
          class="categoryTab"
          :class="{ active: selectedCategory === tab.category }"
          :aria-selected="selectedCategory === tab.category"
          @click="selectedCategory = tab.category">
          <span>{{ tab.category }}</span>
          <span class="tabCount">{{ tab.count }}</span>
        </button>
      </div>

      <div class="filterRows">
        <div class="filterGroup" role="group" aria-label="按性别筛选">
          <span class="filterLabel">性别</span>
          <button
            v-for="item in availableGenders"
            :key="item"
            type="button"
            class="filterChip"
            :class="{ active: selectedGender === item }"
            :aria-pressed="selectedGender === item"
            @click="selectedGender = selectedGender === item ? '' : item">
            {{ item }}
          </button>
        </div>
        <div class="filterGroup" role="group" aria-label="按年龄筛选">
          <span class="filterLabel">年龄</span>
          <button
            v-for="item in availableAges"
            :key="item"
            type="button"
            class="filterChip"
            :class="{ active: selectedAge === item }"
            :aria-pressed="selectedAge === item"
            @click="selectedAge = selectedAge === item ? '' : item">
            {{ item }}
          </button>
        </div>
        <div v-if="availableLanguages.length" class="filterGroup" role="group" aria-label="按语言筛选">
          <span class="filterLabel">语言</span>
          <button
            v-for="item in availableLanguages"
            :key="item"
            type="button"
            class="filterChip"
            :class="{ active: selectedLanguage === item }"
            :aria-pressed="selectedLanguage === item"
            @click="selectedLanguage = selectedLanguage === item ? '' : item">
            {{ item }}
          </button>
        </div>
      </div>

      <div v-if="selectedVoice" class="currentVoiceBar">
        <span class="currentLabel">当前已选</span>
        <span class="currentName">{{ selectedVoice.displayLabel }}</span>
        <span v-if="currentVoiceAttrs" class="currentAttrs">{{ currentVoiceAttrs }}</span>
        <el-button v-if="!required" text size="small" class="clearVoiceButton" @click="chooseVoice('')">切回自动</el-button>
      </div>

      <button
        v-if="!required"
        type="button"
        class="autoVoiceCard"
        :class="{ selected: !voice }"
        :aria-pressed="!voice"
        @click="chooseVoice('')">
        <div class="autoVoiceIcon">
          <icon-sparkles :size="15" aria-hidden="true" />
        </div>
        <div class="autoVoiceBody">
          <div class="autoVoiceTitle">
            <span>{{ mode === 'voice-design' ? '纯描述定制（留空预设音色）' : '自动音色（推荐）' }}</span>
            <icon-check v-if="!voice" :size="14" class="selectedIcon" aria-hidden="true" />
          </div>
          <div class="autoVoiceDesc">
            {{ mode === 'voice-design' ? '不绑定预设音色，完全按音色设计描述与参考音频生成' : '由模型结合画面、参考素材与指令自动匹配或设计声音' }}
          </div>
        </div>
      </button>

      <div class="voiceList" role="listbox" aria-label="可用音色列表">
        <template v-if="groupedVoices.length">
          <div v-for="group in groupedVoices" :key="group.category" class="voiceSection">
            <div v-if="selectedCategory === '全部'" class="sectionHeader">
              <span class="sectionTitle">{{ group.category }}</span>
              <span class="sectionCount">{{ group.items.length }}</span>
            </div>
            <div class="voiceGrid">
              <button
                v-for="item in group.items"
                :key="item.voice"
                type="button"
                role="option"
                class="voiceCard"
                :class="{ selected: voice === item.voice }"
                :aria-selected="voice === item.voice"
                :title="formatVoiceTitle(item)"
                @click="chooseVoice(item.voice)">
                <div class="cardTop">
                  <span class="voiceName">{{ item.title }}</span>
                  <span v-if="item.duplicate" class="duplicateBadge">{{ item.disambiguator }}</span>
                  <icon-check v-if="voice === item.voice" :size="14" class="selectedIcon" aria-hidden="true" />
                </div>
                <div class="cardTags">
                  <template v-if="item.gender || item.age || item.language || item.style">
                    <span v-if="item.gender" class="metaTag">{{ item.gender }}</span>
                    <span v-if="item.age" class="metaTag">{{ item.age }}</span>
                    <span v-if="item.language" class="metaTag">{{ item.language }}</span>
                    <span v-if="item.style && selectedCategory === '全部'" class="metaTag styleTag">{{ item.style }}</span>
                  </template>
                  <span v-else class="metaTag classicTag">经典原版</span>
                </div>
              </button>
            </div>
          </div>
        </template>
        <div v-else class="emptyState">
          <span>未找到符合条件的音色</span>
          <div class="emptyActions">
            <el-button v-if="selectedCategory !== '全部' && allCategoryMatchCount > 0" text size="small" @click="selectedCategory = '全部'">在全部分类中查看（{{ allCategoryMatchCount }}）</el-button>
            <el-button v-if="hasActiveFilter" text size="small" @click="resetFilters">清空筛选条件</el-button>
          </div>
        </div>
      </div>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElButton, ElInput, ElPopover } from "element-plus";
import { IconCheck, IconChevronDown, IconChevronUp, IconMicrophone, IconSearch, IconSparkles } from "@tabler/icons-vue";
import type { MediaModelVoice } from "@wauleflow/nodes-scaffold/runtime";
import {
  filterAudioVoices,
  getVoiceCategoryTabs,
  groupVoicesByCategory,
  normalizeAudioVoices,
  voiceAgeOptions,
  voiceGenderOptions,
  voiceLanguageOptions,
  type NormalizedAudioVoice,
  type SeedAudioMode,
} from "../seedAudio";

const props = defineProps<{
  voices?: readonly MediaModelVoice[];
  mode: SeedAudioMode;
  required?: boolean;
  disabled?: boolean;
}>();

const voice = defineModel<string>({ required: true });
const visible = ref(false);
const query = ref("");
const selectedCategory = ref("全部");
const selectedGender = ref("");
const selectedAge = ref("");
const selectedLanguage = ref("");

const normalizedVoices = computed(() => normalizeAudioVoices(props.voices));
const selectedVoice = computed(() => normalizedVoices.value.find(item => item.voice === voice.value));

const availableGenders = computed(() => {
  const existing = new Set(normalizedVoices.value.map(item => item.gender).filter(Boolean));
  return voiceGenderOptions.filter(item => existing.has(item));
});
const availableAges = computed(() => {
  const existing = new Set(normalizedVoices.value.map(item => item.age).filter(Boolean));
  return voiceAgeOptions.filter(item => existing.has(item));
});
const availableLanguages = computed(() => {
  const existing = new Set(normalizedVoices.value.map(item => item.language).filter(Boolean));
  return voiceLanguageOptions.filter(item => existing.has(item));
});

const categoryTabs = computed(() => getVoiceCategoryTabs(normalizedVoices.value, {
  query: query.value,
  gender: selectedGender.value,
  age: selectedAge.value,
  language: selectedLanguage.value,
}));

const allCategoryMatchCount = computed(() => categoryTabs.value[0]?.count ?? 0);

const currentVoiceAttrs = computed(() => {
  const item = selectedVoice.value;
  if (!item) return "";
  return [item.category, item.gender, item.age, item.language].filter(Boolean).join(" · ");
});

const filteredVoices = computed(() => filterAudioVoices(normalizedVoices.value, {
  query: query.value,
  category: selectedCategory.value,
  gender: selectedGender.value,
  age: selectedAge.value,
  language: selectedLanguage.value,
}));

const groupedVoices = computed(() => groupVoicesByCategory(filteredVoices.value));

const hasActiveFilter = computed(() => Boolean(
  query.value.trim()
  || selectedCategory.value !== "全部"
  || selectedGender.value
  || selectedAge.value
  || selectedLanguage.value,
));

const triggerLabel = computed(() => {
  if (selectedVoice.value) return selectedVoice.value.displayLabel;
  if (voice.value) return `音色 ${voice.value.slice(-6)}`;
  if (props.required) return "请选择音色";
  return props.mode === "voice-design" ? "自动定制声线" : "自动音色";
});

const triggerTooltip = computed(() => {
  if (selectedVoice.value) return formatVoiceTitle(selectedVoice.value);
  if (props.required) return "文本朗读模式必须选择一个官方音色";
  return props.mode === "voice-design"
    ? "留空预设音色，完全按音色设计定制；也可点击叠加基础官方音色"
    : "自动音色：由模型结合画面与指令自动设计声音，点击可指定官方音色";
});

function formatVoiceTitle(item: NormalizedAudioVoice) {
  const attrs = [item.category, item.gender, item.age, item.language].filter(Boolean).join(" / ");
  return `${item.displayLabel}${attrs ? `（${attrs}）` : ""} · ID: ${item.voice}`;
}

function chooseVoice(value: string) {
  voice.value = value;
  visible.value = false;
}

function resetFilters() {
  query.value = "";
  selectedCategory.value = "全部";
  selectedGender.value = "";
  selectedAge.value = "";
  selectedLanguage.value = "";
}
</script>

<style scoped lang="scss">
.voiceTrigger {
  flex-shrink: 0;
  max-width: 196px;

  :deep(> span) {
    gap: 5px;
    min-width: 0;
  }

  .triggerLabel {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &.warningTrigger {
    color: var(--el-color-warning);
  }
}

.voicePicker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  text-align: left;

  .pickerHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;

    .headerTitle {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--el-text-color-primary);
      font-size: 13px;
      font-weight: 600;

      .countBadge {
        padding: 1px 6px;
        border-radius: 999px;
        background: var(--el-fill-color);
        color: var(--el-text-color-secondary);
        font-size: 11px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
      }
    }

    .resetButton {
      height: 22px;
      padding: 0 6px;
      font-size: 11px;
    }
  }

  .searchInput {
    :deep(.el-input__wrapper) {
      border-radius: 8px;
    }
  }

  .categoryTabs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;

    .categoryTab {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 4px 9px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: 999px;
      background: var(--el-fill-color-light);
      color: var(--el-text-color-secondary);
      font-family: inherit;
      font-size: 11px;
      line-height: 16px;
      cursor: pointer;
      transition: background-color 0.15s, border-color 0.15s, color 0.15s;

      .tabCount {
        opacity: 0.72;
        font-variant-numeric: tabular-nums;
      }

      &:hover {
        border-color: var(--el-border-color);
        color: var(--el-text-color-primary);
      }

      &.active {
        border-color: var(--el-text-color-primary);
        background: var(--el-text-color-primary);
        color: var(--el-bg-color);

        .tabCount {
          opacity: 0.85;
        }
      }
    }
  }

  .filterRows {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 12px;
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--el-fill-color-lighter);

    .filterGroup {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;

      .filterLabel {
        color: var(--el-text-color-placeholder);
        font-size: 11px;
        margin-right: 2px;
      }

      .filterChip {
        padding: 2px 7px;
        border: 1px solid transparent;
        border-radius: 6px;
        background: transparent;
        color: var(--el-text-color-secondary);
        font-family: inherit;
        font-size: 11px;
        line-height: 16px;
        cursor: pointer;

        &:hover {
          background: var(--el-fill-color);
          color: var(--el-text-color-primary);
        }

        &.active {
          border-color: var(--el-border-color-darker);
          background: var(--el-bg-color);
          color: var(--el-text-color-primary);
          font-weight: 500;
        }
      }
    }
  }

  .currentVoiceBar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 9px;
    border-radius: 7px;
    background: var(--el-color-primary-light-9);
    font-size: 11px;
    line-height: 16px;

    .currentLabel {
      flex-shrink: 0;
      color: var(--el-text-color-secondary);
    }

    .currentName {
      flex-shrink: 0;
      color: var(--el-color-primary);
      font-weight: 600;
    }

    .currentAttrs {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--el-text-color-secondary);
    }

    .clearVoiceButton {
      margin-left: auto;
      flex-shrink: 0;
      height: 20px;
      padding: 0 5px;
      font-size: 11px;
    }
  }

  .autoVoiceCard {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border: 1px dashed var(--el-border-color);
    border-radius: 8px;
    background: var(--el-fill-color-lighter);
    color: var(--el-text-color-primary);
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    transition: border-color 0.15s, background-color 0.15s;

    &:hover {
      border-color: var(--el-text-color-secondary);
      background: var(--el-fill-color-light);
    }

    &.selected {
      border-style: solid;
      border-color: var(--el-color-primary);
      background: var(--el-color-primary-light-9);
    }

    .autoVoiceIcon {
      display: grid;
      place-items: center;
      flex-shrink: 0;
      width: 28px;
      height: 28px;
      border-radius: 7px;
      background: var(--el-bg-color);
      color: var(--el-color-primary);
    }

    .autoVoiceBody {
      flex: 1;
      min-width: 0;

      .autoVoiceTitle {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 12px;
        font-weight: 600;
      }

      .autoVoiceDesc {
        margin-top: 2px;
        color: var(--el-text-color-secondary);
        font-size: 11px;
        line-height: 15px;
      }
    }
  }

  .voiceList {
    max-height: 296px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-right: 2px;

    .voiceSection {
      display: flex;
      flex-direction: column;
      gap: 6px;

      .sectionHeader {
        display: flex;
        align-items: center;
        gap: 6px;
        position: sticky;
        top: 0;
        z-index: 1;
        padding: 2px 0;
        background: var(--el-bg-color-overlay);

        .sectionTitle {
          color: var(--el-text-color-secondary);
          font-size: 11px;
          font-weight: 600;
        }

        .sectionCount {
          color: var(--el-text-color-placeholder);
          font-size: 11px;
          font-variant-numeric: tabular-nums;
        }
      }

      .voiceGrid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;

        .voiceCard {
          display: flex;
          flex-direction: column;
          gap: 5px;
          min-width: 0;
          padding: 8px 9px;
          border: 1px solid var(--el-border-color-lighter);
          border-radius: 8px;
          background: var(--el-bg-color);
          color: var(--el-text-color-primary);
          font-family: inherit;
          text-align: left;
          cursor: pointer;
          transition: border-color 0.15s, background-color 0.15s;

          &:hover {
            border-color: var(--el-border-color-darker);
            background: var(--el-fill-color-lighter);
          }

          &.selected {
            border-color: var(--el-color-primary);
            background: var(--el-color-primary-light-9);
          }

          .cardTop {
            display: flex;
            align-items: center;
            gap: 5px;
            min-width: 0;

            .voiceName {
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
              font-size: 12px;
              font-weight: 500;
            }

            .duplicateBadge {
              flex-shrink: 0;
              padding: 0 5px;
              border-radius: 4px;
              background: var(--el-color-primary-light-8);
              color: var(--el-color-primary);
              font-size: 10px;
              line-height: 16px;
            }
          }

          .cardTags {
            display: flex;
            flex-wrap: wrap;
            gap: 4px;

            .metaTag {
              padding: 0 5px;
              border-radius: 4px;
              background: var(--el-fill-color);
              color: var(--el-text-color-secondary);
              font-size: 10px;
              line-height: 16px;

              &.styleTag {
                background: var(--el-fill-color-darker);
              }

              &.classicTag {
                background: var(--el-fill-color-light);
                color: var(--el-text-color-placeholder);
              }
            }
          }
        }
      }
    }

    .emptyState {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 28px 12px;
      color: var(--el-text-color-placeholder);
      font-size: 12px;

      .emptyActions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
    }
  }

  .selectedIcon {
    margin-left: auto;
    flex-shrink: 0;
    color: var(--el-color-primary);
  }
}
</style>
