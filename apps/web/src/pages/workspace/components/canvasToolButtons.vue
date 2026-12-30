<template>
  <template v-for="button in buttons" :key="button">
    <el-tooltip v-if="button === 'add'" content="添加节点" :placement="placement" :showArrow="false" :hideAfter="0" :enterable="false" :triggerKeys="[]">
      <el-button class="toolButton addNodeButton" :class="{ sideAddButton: placement === 'right' }" :disabled="!ready" aria-label="添加节点" aria-haspopup="menu" @click="emit('add')">
        <icon-plus :size="18" aria-hidden="true" />
      </el-button>
    </el-tooltip>
    <el-tooltip v-else-if="button === 'pointer'" :content="toolHint" :placement="placement" :showArrow="false" :hideAfter="0" :enterable="false" :triggerKeys="[]">
      <el-button class="toolButton" text :type="selectedTool === 'move' ? 'default' : 'primary'" :aria-label="toolHint" @click="selectedTool = currentTool.next">
        <component :is="currentTool.icon" :size="18" aria-hidden="true" />
      </el-button>
    </el-tooltip>
    <el-tooltip v-else-if="button === 'search'" content="搜索节点" :placement="placement" :showArrow="false" :hideAfter="0" :enterable="false" :triggerKeys="[]">
      <el-button class="toolButton" text :disabled="!ready" aria-label="搜索节点" @click="emit('search')">
        <icon-search :size="18" aria-hidden="true" />
      </el-button>
    </el-tooltip>
    <el-tooltip v-else-if="button === 'assets' && hasCanvas" :content="assetsVisible ? '关闭素材库' : '打开素材库'" :placement="placement" :showArrow="false" :hideAfter="0" :enterable="false" :triggerKeys="[]">
      <el-button class="toolButton" text :type="assetsVisible ? 'primary' : 'default'" :aria-pressed="assetsVisible" aria-label="素材库" @click="assetsVisible = !assetsVisible">
        <icon-folders :size="18" aria-hidden="true" />
      </el-button>
    </el-tooltip>
    <el-tooltip v-else-if="button === 'help'" content="帮助" :placement="placement" :showArrow="false" :hideAfter="0" :enterable="false" :triggerKeys="[]" :disabled="helpVisible">
      <span class="toolTrigger">
        <el-popover v-model:visible="helpVisible" trigger="click" :placement="`${placement}-end`" width="max-content" popperClass="canvasToolPopover">
          <template #reference>
            <el-button class="toolButton" text aria-label="帮助"><icon-help :size="18" /></el-button>
          </template>
          <div class="helpMenu">
            <template v-if="clientHelpLinks.length">
              <el-button
                v-for="(item, index) in clientHelpLinks"
                :key="`${item.url}-${index}`"
                class="helpLinkButton"
                text
                :icon="IconBook"
                @click="openHelpLink(item.url)">
                <span class="helpLinkTitle">{{ item.title }}</span>
                <icon-external-link :size="14" class="helpLinkExternal" aria-hidden="true" />
              </el-button>
            </template>
            <el-button v-else text :icon="IconBook" @click="openGuide">快速上手提示</el-button>
          </div>
        </el-popover>
      </span>
    </el-tooltip>
  </template>
  <el-dialog v-if="hasHelp" v-model="guideVisible" title="WauleFlow 快捷使用提示" width="min(420px, calc(100vw - 32px))" alignCenter appendToBody>
    <ul class="guideList">
      <li>右键画布空白处可快速添加节点或上传本地素材。</li>
      <li>框选多个节点后可一键整理、保存到素材库或发送给在线成员与局域网设备。</li>
      <li>在“设置 → 协作与网络”可切换局域网直连、跨网加速与管理本机缓存空间。</li>
    </ul>
  </el-dialog>
</template>

<script setup lang="ts">
import { markMessages, translate } from "@wauleflow/i18n/vue";
import { computed, ref, watch } from "vue";
import { IconPointer, IconHandStop, IconMarquee2, IconPlus, IconSearch, IconFolders, IconHelp, IconBook, IconExternalLink } from "@tabler/icons-vue";
import { touchScreen } from "@/lib/platform";
import { clientHelpLinks, loadPublicSettings } from "@/stores/accountSession";

export type CanvasToolButton = "add" | "pointer" | "search" | "assets" | "help";
export type CanvasPointerTool = "move" | "hand" | "select";
const props = withDefaults(defineProps<{
  buttons: readonly CanvasToolButton[];
  placement?: "top" | "right" | "bottom";
  ready?: boolean;
  hasCanvas?: boolean;
}>(), { placement: "top" });
const emit = defineEmits<{ add: []; search: [] }>();
const selectedTool = defineModel<CanvasPointerTool>("selectedTool", { default: "move" });
const assetsVisible = defineModel<boolean>("assetsVisible", { default: false });
const canvasTools = markMessages({
  move: { label: "移动", icon: IconPointer, next: "hand" },
  hand: { label: "抓手工具", icon: IconHandStop, next: touchScreen ? "select" : "move" },
  select: { label: "框选与多选", icon: IconMarquee2, next: "move" },
} as const);
const currentTool = computed(() => canvasTools[selectedTool.value]);
const toolHint = computed(() => `${translate(currentTool.value.label)} → ${translate(canvasTools[currentTool.value.next].label)}`);

const hasHelp = computed(() => props.buttons.includes("help"));
const helpVisible = ref(false);
const guideVisible = ref(false);
watch(hasHelp, visible => {
  if (visible) {
    void loadPublicSettings();
    return;
  }
  helpVisible.value = false;
  guideVisible.value = false;
}, { immediate: true });
watch(helpVisible, visible => {
  if (visible) void loadPublicSettings(true);
});

function openGuide() {
  helpVisible.value = false;
  guideVisible.value = true;
}

function openHelpLink(url: string) {
  helpVisible.value = false;
  // Electrobun 原生主进程会拦截 window.open 并经 Utils.openExternal 拉起系统默认浏览器
  window.open(url, "_blank", "noopener,noreferrer");
}
</script>

<style scoped lang="scss">
.toolButton.el-button {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  margin: 0;
  padding: 0;

  &.addNodeButton {
    margin-right: 6px;
    color: var(--el-bg-color);
    background: var(--el-text-color-primary);
    border-color: transparent;

    &.sideAddButton { margin: 0 0 6px; }
    &:hover { opacity: 0.85; }
    &.is-disabled { opacity: 0.45; }
  }

  @media (any-pointer: coarse) {
    width: 36px;
    height: 36px;
  }
}

.toolTrigger { display: inline-flex; }

.helpMenu {
  display: flex;
  flex-direction: column;
  gap: 4px;

  .helpLinkButton.el-button {
    justify-content: flex-start;
    margin-left: 0;

    .helpLinkTitle {
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .helpLinkExternal {
      margin-left: 6px;
      opacity: 0.65;
      flex-shrink: 0;
    }
  }
}

.contactContent {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;

  .contactTip {
    margin: 0;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.7;
  }
}
</style>
