<template>
  <div class="homeAccount" :class="{ collapsed }">
    <button
      v-if="isLoggedIn"
      class="collabStatusPill"
      type="button"
      :title="collabSummaryTitle"
      :aria-label="collabSummaryTitle"
      @click="emit('openCollaboration')">
      <span class="statusDot" :class="collabModeClass" aria-hidden="true" />
      <span class="pillText">{{ collabStatusLabel }}</span>
    </button>

    <div class="accountBarRow">
      <el-dropdown class="accountDropdown" trigger="click" placement="top-start" popperClass="homeAccountMenu" @command="handleCommand" @visibleChange="(opened: boolean) => { if (opened) refreshBalance(); }">
        <button class="accountTrigger" type="button" :aria-label="isLoggedIn ? '账号与余额' : '更多'" :title="isLoggedIn ? accountDisplayTitle : '更多'" aria-haspopup="menu">
          <el-badge v-if="isLoggedIn" isDot :hidden="pendingInvitationsCount <= 0" class="accountAvatarBadge">
            <span class="accountIdentityRow">
              <userAvatar
                :avatarUrl="accountSession.avatarUrl"
                :name="displayAccountName"
                :email="accountSession.email"
                :size="30" />
              <span class="accountInfo">
                <span class="nameLine">
                  <span class="accountName">{{ displayAccountName || accountSession.email }}</span>
                  <el-tag v-if="isTeamOwner" size="small" type="success" effect="plain">主账号</el-tag>
                  <el-tag v-else-if="isTeamMember" size="small" type="primary" effect="plain">团队</el-tag>
                </span>
                <span class="accountBalance" :title="balanceLabelTitle">
                  <span>{{ balanceCaption }}</span>
                  <span>{{ formatMoney(displayAvailableBalance) }}</span>
                </span>
              </span>
            </span>
          </el-badge>
          <template v-else>
            <icon-dots class="moreIcon" :size="18" aria-hidden="true" />
            <span class="moreLabel">更多</span>
          </template>
          <icon-chevron-up v-if="isLoggedIn" class="accountChevron" :size="14" aria-hidden="true" />
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item class="accountMenuItem" :icon="IconUserCircle" command="account">
              <span>账号与余额</span>
              <el-tag v-if="pendingInvitationsCount > 0" size="small" type="danger" round>{{ pendingInvitationsCount }} 条邀请</el-tag>
            </el-dropdown-item>
            <el-dropdown-item class="accountMenuItem" :icon="IconDevices" command="collaboration">协作与网络</el-dropdown-item>
            <el-dropdown-item class="accountMenuItem" :icon="IconSettings" command="settings">设置</el-dropdown-item>
            <el-dropdown-item v-if="isLoggedIn" class="accountMenuItem" :icon="IconLogout" command="logout" :disabled="loggingOut" divided>退出登录</el-dropdown-item>
            <el-dropdown-item v-else class="accountMenuItem" :icon="IconLogin" command="account">登录</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <el-badge v-if="updateDownloading || hasDesktopUpdate" class="updateBadge" isDot :hidden="updateDownloading">
        <el-button v-if="updateDownloading" class="updateButton" type="primary" plain size="small" loading title="正在下载" aria-label="正在下载" @click="emit('openUpdate')">
          <span class="updateLabel">{{ updatePercentage === undefined ? "正在下载" : `${updatePercentage}%` }}</span>
        </el-button>
        <el-button v-else class="updateButton" type="primary" plain size="small" :icon="IconDownload" title="发现新版本" aria-label="发现新版本" @click="emit('openUpdate')"><span class="updateLabel">新版</span></el-button>
      </el-badge>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { IconChevronUp, IconDevices, IconDots, IconDownload, IconLogin, IconLogout, IconSettings, IconUserCircle } from "@tabler/icons-vue";
import { t, translate } from "@wauleflow/i18n/vue";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import userAvatar from "@/components/collaboration/userAvatar.vue";
import {
  accountSession,
  displayAccountName,
  effectiveBalance,
  isLoggedIn,
  isTeamMember,
  isTeamOwner,
  logoutAccountSession,
  pendingInvitationsCount,
  refreshAccountSession,
} from "@/stores/accountSession";
import { collabConfig, onlinePeerCount } from "@/stores/collaboration";
import { desktopUpdateAction, desktopUpdateSnapshot, hasDesktopUpdate } from "@/stores/desktopUpdate";

defineProps<{ collapsed: boolean }>();
const emit = defineEmits<{ openSettings: []; openAccount: []; openCollaboration: []; openUpdate: [] }>();
const router = useRouter();
const loggingOut = ref(false);

const displayAvailableBalance = computed(() => (isTeamMember.value && accountSession.value.team
  ? accountSession.value.team.availableBalance
  : effectiveBalance.value));
const balanceCaption = computed(() => {
  if (isTeamMember.value) return accountSession.value.team?.teamName ? `${accountSession.value.team.teamName}` : translate("团队额度");
  if (isTeamOwner.value) return translate("总池余额");
  return translate("余额");
});
const balanceLabelTitle = computed(() => `${balanceCaption.value}：${formatMoney(displayAvailableBalance.value)}`);
const accountDisplayTitle = computed(() => `${displayAccountName.value || accountSession.value.email} · ${balanceLabelTitle.value}`);

const collabModeText = computed(() => {
  const mode = collabConfig.value.mode;
  if (mode === "lanOnly") return translate("仅局域网");
  if (mode === "wanOnly") return translate("仅跨网");
  return translate("自动协作");
});
const collabStatusLabel = computed(() => onlinePeerCount.value > 0
  ? t`${collabModeText.value} · ${onlinePeerCount.value} 在线`
  : collabModeText.value);
const collabSummaryTitle = computed(() => `${collabStatusLabel.value}（点击配置多设备协作与网络）`);
const collabModeClass = computed(() => onlinePeerCount.value > 0 ? "online" : collabConfig.value.mode === "lanOnly" ? "lan" : "idle");

const updateDownloading = computed(() => desktopUpdateAction.value === "download"
  || (!!desktopUpdateSnapshot.value?.updating && !desktopUpdateSnapshot.value.updateReady));
const updatePercentage = computed(() => {
  const progress = desktopUpdateSnapshot.value?.updateProgress;
  return progress?.total ? Math.min(100, Math.floor(progress.received / progress.total * 100)) : undefined;
});

function formatMoney(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? formatBalanceMoney(value) : "—";
}

function refreshBalance() {
  if (!isLoggedIn.value || document.hidden) return;
  void refreshAccountSession();
}

async function handleCommand(command: string) {
  if (command === "settings") emit("openSettings");
  if (command === "account") emit("openAccount");
  if (command === "collaboration") emit("openCollaboration");
  if (command !== "logout" || loggingOut.value) return;
  loggingOut.value = true;
  try {
    await logoutAccountSession();
    ElMessage.success(translate("已退出登录"));
    await router.replace("/hello");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("退出登录失败"));
  } finally {
    loggingOut.value = false;
  }
}

onMounted(() => {
  window.addEventListener("focus", refreshBalance);
  document.addEventListener("visibilitychange", refreshBalance);
});

onBeforeUnmount(() => {
  window.removeEventListener("focus", refreshBalance);
  document.removeEventListener("visibilitychange", refreshBalance);
});
</script>

<style lang="scss" scoped>
.homeAccount {
  display: grid;
  gap: 8px;
  min-width: 0;

  .collabStatusPill {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-width: 0;
    padding: 6px 10px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--ui-radius);
    background: var(--el-fill-color-extra-light);
    color: var(--el-text-color-secondary);
    font: inherit;
    font-size: 12px;
    cursor: pointer;

    .statusDot {
      width: 7px;
      height: 7px;
      flex-shrink: 0;
      border-radius: 50%;
      background: var(--el-text-color-placeholder);

      &.online { background: var(--el-color-success); }
      &.lan { background: var(--el-color-primary); }
    }

    .pillText {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &:hover {
      border-color: var(--el-border-color);
      color: var(--el-text-color-primary);
    }
  }

  .accountBarRow {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .accountDropdown { flex: 1; min-width: 0; }

  .accountTrigger {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-width: 0;
    min-height: 48px;
    padding: 8px;
    border: 0;
    border-radius: var(--ui-radius);
    background: transparent;
    color: var(--el-text-color-primary);
    font: inherit;
    font-size: 13px;
    text-align: start;
    cursor: pointer;

    .accountAvatarBadge {
      flex: 1;
      min-width: 0;
      display: block;
    }

    .accountIdentityRow {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .accountInfo {
      flex: 1;
      display: grid;
      min-width: 0;
      gap: 4px;

      .nameLine {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;

        .accountName { min-width: 0; overflow: hidden; font-size: 14px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
      }

      .accountBalance {
        display: flex;
        align-items: baseline;
        gap: 6px;
        min-width: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
        font-variant-numeric: tabular-nums;

        span:first-child { max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      }
    }
    .accountChevron, .moreIcon { flex-shrink: 0; color: var(--el-text-color-secondary); }
    .moreLabel { color: var(--el-text-color-regular); font-size: 14px; }
    &:hover { background: var(--el-fill-color-light); }
    &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
  }

  .updateBadge {
    flex-shrink: 0;

    .updateButton { min-height: 32px; margin: 0; padding-inline: 8px; }
  }

  &.collapsed {
    .collabStatusPill {
      justify-content: center;
      padding: 8px 0;
      .pillText { display: none; }
    }

    .accountBarRow { flex-direction: column; }
    .accountDropdown { width: 100%; }
    .accountTrigger {
      justify-content: center;
      min-height: 42px;
      padding: 0;
      .accountInfo, .moreLabel { display: none; }
    }
    .updateLabel { display: none; }
    .updateBadge .updateButton { width: 42px; min-height: 36px; padding: 0; :deep(.el-icon + span) { margin-left: 0; } }
  }

  @media (max-width: 900px) {
    .collabStatusPill {
      justify-content: center;
      padding: 8px 0;
      .pillText { display: none; }
    }

    .accountBarRow { flex-direction: column; }
    .accountDropdown { width: 100%; }
    .accountTrigger {
      justify-content: center;
      min-height: 42px;
      padding: 0;
      .accountInfo, .moreLabel { display: none; }
    }
    .updateLabel { display: none; }
    .updateBadge .updateButton { width: 42px; min-height: 36px; padding: 0; :deep(.el-icon + span) { margin-left: 0; } }
  }
}
</style>

<style lang="scss">
.homeAccountMenu {
  min-width: 224px;
  max-width: calc(100vw - 24px);

  .el-dropdown-menu { padding: 6px; }

  .accountMenuItem {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 40px;
    padding: 8px 12px;
    border-radius: var(--ui-radius);
    font-size: 14px;

    > .el-icon { margin-right: 0; }
  }
}
</style>
