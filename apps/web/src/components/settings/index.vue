<template>
  <el-dialog v-model="visible" title="设置" width="min(1080px, calc(100vw - 32px))" alignCenter appendToBody>
    <div class="settings">
      <aside class="sidebar" aria-label="设置分类">
        <template v-for="item in settingsPanels" :key="item.id">
          <h3 v-if="item.groupLabel" class="settingsGroupLabel">{{ item.groupLabel }}</h3>
          <button
            class="settingsItem"
            type="button"
            :title="item.label"
            :aria-label="item.id === 'about' && hasDesktopUpdate ? `${item.label}，有新版本可用` : item.label"
            :aria-pressed="activePanel.id === item.id"
            @click="activePanel = item">
            <el-badge class="panelIcon" isDot :hidden="!(item.id === 'about' && hasDesktopUpdate) && !(item.id === 'account' && pendingInvitationsCount > 0)">
              <component :is="item.icon" :size="18" aria-hidden="true" />
            </el-badge>
            <span class="itemLabel">{{ item.label }}</span>
          </button>
        </template>
      </aside>
      <section class="content" :aria-label="activePanel.label" tabindex="0">
        <h2 class="panelTitle">{{ activePanel.label }}</h2>
        <div class="panelContent">
          <keep-alive include="personalization">
            <component
              :is="activePanel.component"
              v-bind="['account', 'affiliate', 'localEngine', 'collaboration', 'personalization'].includes(activePanel.id) ? { visible } : {}"
              v-on="activePanel.id === 'affiliate' ? { disabled: handleAffiliateDisabled, restricted: handleAffiliateRestricted } : {}" />
          </keep-alive>
        </div>
      </section>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import http from "@/lib/http";
import { isLoggedIn, isTeamMember, loadAccountSession, pendingInvitationsCount, type PublicAuthSettings } from "@/stores/accountSession";
import { hasDesktopUpdate } from "@/stores/desktopUpdate";
import {
  IconSettings,
  IconCpu,
  IconDevices,
  IconGift,
  IconInfoCircle,
  IconPlugConnected,
  IconUserCog,
  IconUserCircle,
} from "@tabler/icons-vue";

const affiliateEnabled = ref(false);
let publicSettingsRequest: AbortController | undefined;

const accountPanelComponent = defineAsyncComponent(() => import("./panels/account/index.vue"));
const affiliatePanelComponent = defineAsyncComponent(() => import("./panels/affiliate/index.vue"));
const generalPanelComponent = defineAsyncComponent(() => import("./panels/general/index.vue"));
const localEnginePanelComponent = defineAsyncComponent(() => import("./panels/localEngine/index.vue"));
const collaborationPanelComponent = defineAsyncComponent(() => import("./panels/collaboration/index.vue"));
const mcpPanelComponent = defineAsyncComponent(() => import("./panels/mcp/index.vue"));
const personalizationPanelComponent = defineAsyncComponent(() => import("./panels/personalization/index.vue"));
const aboutPanelComponent = defineAsyncComponent(() => import("./panels/about/index.vue"));

const settingsPanels = computed(() => [
  { id: "account", label: "账号与余额", icon: IconUserCircle, component: accountPanelComponent },
  ...(affiliateEnabled.value && !isTeamMember.value
    ? [{ id: "affiliate", label: "邀请返利", icon: IconGift, component: affiliatePanelComponent }]
    : []),
  { id: "general", label: "通用设置", icon: IconSettings, component: generalPanelComponent },
  {
    id: "localEngine",
    label: "本地引擎",
    icon: IconCpu,
    groupLabel: "引擎",
    component: localEnginePanelComponent,
  },
  {
    id: "collaboration",
    label: "协作与网络",
    icon: IconDevices,
    groupLabel: "通讯",
    component: collaborationPanelComponent,
  },
  { id: "mcp", label: "MCP", icon: IconPlugConnected, component: mcpPanelComponent },
  {
    id: "personalization",
    label: "个性化",
    icon: IconUserCog,
    groupLabel: "其他",
    component: personalizationPanelComponent,
  },
  { id: "about", label: "关于", icon: IconInfoCircle, component: aboutPanelComponent },
]);
const activePanel = shallowRef(settingsPanels.value[0]!);
const visible = defineModel<boolean>({ default: false });

async function syncAffiliateEnabled() {
  publicSettingsRequest?.abort();
  const request = new AbortController();
  publicSettingsRequest = request;
  try {
    const result = await http<PublicAuthSettings>({
      method: "GET",
      url: "/api/channel/user/publicSettings",
      signal: request.signal,
      skipAuthGuard: true,
    });
    if (!request.signal.aborted) {
      affiliateEnabled.value = result?.affiliateEnabled === true;
    }
  } catch {
    if (!request.signal.aborted) {
      affiliateEnabled.value = false;
    }
  }
}

function handleAffiliateDisabled() {
  affiliateEnabled.value = false;
}

function handleAffiliateRestricted() {
  if (activePanel.value.id === "affiliate") {
    activePanel.value = settingsPanels.value[0]!;
  }
}

watch(visible, open => {
  if (open) {
    void loadAccountSession(isLoggedIn.value);
    void syncAffiliateEnabled();
  } else {
    publicSettingsRequest?.abort();
  }
}, { immediate: true });

watch(settingsPanels, panels => {
  activePanel.value = panels.find(item => item.id === activePanel.value.id) ?? panels[0]!;
});

function openPanel(id: string) {
  const panel = settingsPanels.value.find(item => item.id === id);
  if (!panel) return false;
  activePanel.value = panel;
  visible.value = true;
  return true;
}

function handleOpenSettingsEvent(event: Event) {
  const detail = (event as CustomEvent<{ panel?: string }>).detail;
  if (detail?.panel) {
    openPanel(detail.panel);
  } else {
    visible.value = true;
  }
}

onMounted(() => window.addEventListener("wauleflow:open-settings", handleOpenSettingsEvent));
onBeforeUnmount(() => {
  window.removeEventListener("wauleflow:open-settings", handleOpenSettingsEvent);
  publicSettingsRequest?.abort();
});

defineExpose({ openPanel });
</script>

<style lang="scss" scoped>
.settings {
  display: grid;
  grid-template-columns: fit-content(32%) minmax(0, 1fr);
  height: min(72vh, calc(100dvh - 140px));
  overflow: hidden;

  .sidebar {
    min-width: 160px;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: 2px;

    .settingsGroupLabel {
      margin: 14px 12px 6px;
      color: var(--el-text-color-secondary);
      font-size: 12px;
      font-weight: 400;
      line-height: 1.5;
    }

    .settingsItem {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 10px 12px;
      margin-bottom: 4px;
      border: 0;
      border-radius: var(--el-border-radius-base);
      background: transparent;
      color: var(--el-text-color-regular);
      font: inherit;
      text-align: start;
      cursor: pointer;

      .panelIcon {
        display: inline-flex;
        flex-shrink: 0;
      }

      .itemLabel {
        min-width: 0;
        overflow-wrap: break-word;
      }

      &:hover {
        background: var(--el-fill-color-light);
      }

      &[aria-pressed="true"] {
        background: var(--el-color-primary-light-9);
        color: var(--el-color-primary);
      }

      &:focus-visible {
        outline: 2px solid var(--el-color-primary);
      }
    }
  }

  .content {
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 0 20px;
    overflow: hidden;

    .panelTitle {
      flex-shrink: 0;
      margin: 0 0 20px;
      font-size: 18px;
    }

    .panelContent {
      flex: 1;
      min-height: 0;
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding-left: 5px;
      padding-right: 5px;
      padding-bottom: 50px;
    }
  }

  @media (max-width: 700px) {
    grid-template-columns: 44px minmax(0, 1fr);

    .sidebar {
      min-width: 0;
      scrollbar-gutter: auto;

      .settingsGroupLabel, .settingsItem .itemLabel {
        display: none;
      }

      .settingsGroupLabel + .settingsItem {
        margin-top: 12px;
      }

      .settingsItem {
        justify-content: center;
        padding: 12px 0;
      }
    }

    .content {
      padding-inline: 16px 8px;
    }
  }
}
</style>
