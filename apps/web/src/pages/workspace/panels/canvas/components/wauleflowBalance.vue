<template>
  <el-card class="balanceCard wauleflowBalance" shadow="never" :bodyStyle="{ padding: '0' }">
    <el-popover v-model:visible="balanceVisible" trigger="click" placement="bottom-end" :width="340" :popperStyle="{ maxWidth: 'calc(100vw - 32px)' }" :showArrow="false" @show="refreshBalance">
      <template #reference>
        <el-button class="balanceTrigger" text :aria-busy="sessionLoading" :aria-expanded="balanceVisible" :title="triggerTitle" aria-label="账号与余额">
          <span class="balanceRow">
            <span class="providerLabel">{{ providerTitle }}</span>
            <span class="balanceAmount">{{ formatMoney(displayAvailableBalance) }}</span>
          </span>
          <span v-if="displayFrozenBalance > 0" class="frozenRow">
            <span>在途冻结</span>
            <span>{{ formatMoney(displayFrozenBalance) }}</span>
          </span>
        </el-button>
      </template>

      <div class="accountOverview" :aria-busy="sessionLoading">
        <div class="accountHeader">
          <div class="accountBalance">
            <div class="labelRow">
              <el-text size="small" type="info">{{ balanceCaption }}</el-text>
              <el-tag v-if="isTeamMember" size="small" type="primary" effect="light">团队成员</el-tag>
              <el-tag v-else-if="isTeamOwner" size="small" type="success" effect="light">团队主账号</el-tag>
            </div>
            <strong>{{ formatMoney(displayAvailableBalance) }}</strong>
          </div>
          <div class="accountActions">
            <el-button text circle :icon="IconRefresh" :loading="sessionLoading" aria-label="刷新" title="刷新" @click="refreshBalance" />
            <el-button v-if="rechargeAllowed" size="small" :icon="IconCreditCard" @click="openRecharge">充值</el-button>
            <el-button v-if="isTeamOwner && openSettingsPanel" size="small" plain :icon="IconUsersGroup" @click="openTeamSettings">管理</el-button>
          </div>
        </div>

        <el-text v-if="sessionError" class="accountError" size="small" type="danger" role="alert">{{ sessionError }}</el-text>

        <div v-if="isTeamMember && accountSession.team" class="accountDetails">
          <div><el-text size="small" type="info">所属团队</el-text><span>{{ accountSession.team.teamName }}</span></div>
          <div><el-text size="small" type="info">当前分配总额</el-text><span>{{ formatMoney(accountSession.team.totalAllocatedBalance) }}</span></div>
          <div><el-text size="small" type="info">在途任务冻结</el-text><span class="warningText">{{ formatMoney(accountSession.team.frozenBalance) }}</span></div>
          <div><el-text size="small" type="info">个人留存余额</el-text><span>{{ formatMoney(accountSession.personalBalance) }}</span></div>
        </div>
        <div v-else class="accountDetails">
          <div><el-text size="small" type="info">在途任务冻结</el-text><span>{{ formatMoney(displayFrozenBalance) }}</span></div>
          <div v-if="isTeamOwner && accountSession.team"><el-text size="small" type="info">所属团队</el-text><span>{{ accountSession.team.teamName }}</span></div>
        </div>

        <p v-if="isTeamMember" class="memberHint">团队成员暂不支持个人充值，额度不足请联系团队主账号划拨。</p>
      </div>
    </el-popover>
  </el-card>
  <component v-if="rechargeAllowed" :is="rechargeDialog" v-model="rechargeVisible" @balanceChanged="refreshBalance" @closed="refreshBalance" />
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onBeforeUnmount, onMounted, ref } from "vue";
import { IconCreditCard, IconRefresh, IconUsersGroup } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import {
  accountSession,
  effectiveBalance,
  effectiveFrozenBalance,
  isLoggedIn,
  isTeamMember,
  isTeamOwner,
  rechargeAllowed,
  refreshAccountSession,
  sessionError,
  sessionLoading,
} from "@/stores/accountSession";

const rechargeDialog = defineAsyncComponent(() => import("@/components/settings/panels/account/rechargeDialog.vue"));
const openSettingsPanel = inject<((id: string) => void) | undefined>("openSettingsPanel", undefined);
const balanceVisible = ref(false);
const rechargeVisible = ref(false);

// 严格直接使用后端三字段，严禁前端二次相减
const displayAvailableBalance = computed(() => (isTeamMember.value && accountSession.value.team
  ? accountSession.value.team.availableBalance
  : effectiveBalance.value));
const displayFrozenBalance = computed(() => (isTeamMember.value && accountSession.value.team
  ? accountSession.value.team.frozenBalance
  : effectiveFrozenBalance.value));
const providerTitle = computed(() => {
  if (isTeamMember.value) return accountSession.value.team?.teamName || translate("团队额度");
  if (isTeamOwner.value) return translate("团队总池");
  return "WauleFlow";
});
const balanceCaption = computed(() => {
  if (isTeamMember.value) return translate("团队可用额度");
  if (isTeamOwner.value) return translate("团队总池可用余额");
  return translate("账户可用余额");
});
const triggerTitle = computed(() => sessionError.value || balanceCaption.value);

function formatMoney(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? formatBalanceMoney(value) : "—";
}

function refreshBalance() {
  if (!isLoggedIn.value || document.hidden) return;
  void refreshAccountSession();
}

function openRecharge() {
  if (!rechargeAllowed.value) return;
  balanceVisible.value = false;
  rechargeVisible.value = true;
}

function openTeamSettings() {
  balanceVisible.value = false;
  openSettingsPanel?.("account");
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
.wauleflowBalance {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;

  .balanceTrigger {
    width: fit-content;
    height: auto;
    padding: 5px 8px;
    font-size: 12px;
    line-height: 1.25;

    :deep(> span) {
      display: grid;
      gap: 2px;
    }

    .balanceRow, .frozenRow {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      white-space: nowrap;
    }

    .balanceRow {
      .providerLabel { color: var(--el-text-color-secondary); font-size: 11px; max-width: 96px; overflow: hidden; text-overflow: ellipsis; }
      .balanceAmount { color: var(--el-text-color-primary); font-size: 12px; font-weight: 600; }
    }

    .frozenRow {
      color: var(--el-color-warning);
      font-size: 11px;
    }
  }
}

.accountOverview {
  padding: 14px;
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-light);

  .accountHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;

    .accountBalance {
      display: grid;
      gap: 4px;
      min-width: 0;

      .labelRow {
        display: flex;
        align-items: center;
        gap: 6px;
      }

      strong { color: var(--el-text-color-primary); font-size: 22px; line-height: 1.3; overflow-wrap: anywhere; }
    }

    .accountActions {
      display: flex;
      align-items: center;
      gap: 6px;
      .el-button + .el-button { margin-left: 0; }
    }
  }

  .accountError { display: block; margin-top: 10px; overflow-wrap: anywhere; }

  .accountDetails {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
    margin-top: 14px;

    > div {
      display: grid;
      gap: 3px;
      min-width: 0;
      font-size: 12px;
      overflow-wrap: anywhere;

      .warningText { color: var(--el-color-warning); font-weight: 600; }
    }
  }

  .memberHint {
    margin: 12px 0 0;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.5;
  }
}
</style>
