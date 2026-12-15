<template>
  <section class="teamOverviewPanel" aria-label="团队管理" :aria-busy="loading">
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon>
      <el-button size="small" @click="refresh">重试</el-button>
    </el-alert>

    <div class="overviewHeaderCard">
      <div class="teamMeta">
        <div class="teamTitleRow">
          <icon-users-group :size="20" aria-hidden="true" />
          <h3>{{ overview?.teamName || accountSession.team?.teamName || "我的团队" }}</h3>
          <el-tag size="small" type="success" effect="light">团队主账号</el-tag>
          <span v-if="overview" class="memberQuotaTag">成员 {{ overview.memberCount }} / {{ overview.maxMembers }}</span>
        </div>
        <p class="teamSubtitle">主账号账户余额作为团队总池，可随时向成员增加或扣减可用额度。</p>
      </div>
      <div class="headerActions">
        <el-button size="small" :icon="IconRefresh" :loading="loading" @click="refresh">刷新</el-button>
        <el-button size="small" type="primary" :icon="IconCreditCard" @click="emit('goRecharge')">总池充值</el-button>
      </div>
    </div>

    <div class="metricsGrid">
      <div class="metricCard highlightCard">
        <span>团队总池可用余额</span>
        <strong>{{ formatMoney(poolBalance) }}</strong>
      </div>
      <div class="metricCard">
        <span>成员已分配可用总额</span>
        <strong>{{ formatMoney(overview?.totalMemberAllocatedBalance) }}</strong>
      </div>
      <div class="metricCard">
        <span>成员在途冻结总额</span>
        <strong :class="{ warningValue: (overview?.totalMemberFrozenBalance ?? 0) > 0 }">
          {{ formatMoney(overview?.totalMemberFrozenBalance) }}
        </strong>
      </div>
      <div class="metricCard">
        <span>待确认邀请</span>
        <strong>{{ overview?.pendingInvitationCount ?? 0 }}</strong>
      </div>
    </div>

    <el-segmented v-model="activeTab" :options="tabOptions" aria-label="团队管理视图" />

    <teamMembers
      v-show="activeTab === 'members'"
      ref="membersRef"
      :visible="visible && activeTab === 'members'"
      :poolBalance="poolBalance"
      @changed="handleChanged"
      @inspectMember="inspectMemberLedger" />
    <teamLedger
      v-show="activeTab === 'ledger'"
      ref="ledgerRef"
      :visible="visible && activeTab === 'ledger'"
      :members="membersList"
      :initialMemberUserId="selectedMemberUserId" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { IconCreditCard, IconRefresh, IconUsersGroup } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import { accountSession, isTeamOwner, refreshAccountSession, type TeamMemberItem, type TeamOverviewData } from "@/stores/accountSession";
import teamMembers from "./teamMembers.vue";
import teamLedger from "./teamLedger.vue";

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{ goRecharge: []; balanceChanged: [] }>();
const loading = defineModel<boolean>("loading", { default: false });

const activeTab = ref<"members" | "ledger">("members");
const tabOptions = [
  { label: "成员与邀请", value: "members" },
  { label: "团队账单与台账", value: "ledger" },
];
const overview = ref<TeamOverviewData>();
const errorMessage = ref("");
const membersRef = ref<InstanceType<typeof teamMembers>>();
const ledgerRef = ref<InstanceType<typeof teamLedger>>();
const selectedMemberUserId = ref(0);
const membersList = computed(() => membersRef.value?.members ?? []);
const poolBalance = computed(() => overview.value?.poolBalance ?? accountSession.value.team?.poolBalance ?? accountSession.value.effectiveBalance);
let controller: AbortController | undefined;

function formatMoney(value?: number) {
  return formatBalanceMoney(value);
}

async function loadOverview() {
  controller?.abort();
  if (!props.visible || !isTeamOwner.value) return;
  const request = new AbortController();
  controller = request;
  loading.value = true;
  errorMessage.value = "";
  try {
    const result = await http<TeamOverviewData>({
      method: "GET",
      url: "/api/channel/team/overview",
      signal: request.signal,
    });
    if (!request.signal.aborted) overview.value = result;
  } catch (error) {
    if (!request.signal.aborted) errorMessage.value = error instanceof Error ? error.message : translate("加载团队概览失败");
  } finally {
    if (controller === request) loading.value = false;
  }
}

async function refresh() {
  await Promise.all([
    loadOverview(),
    membersRef.value?.refresh(true),
    activeTab.value === "ledger" ? ledgerRef.value?.refresh() : Promise.resolve(),
  ]);
}

async function handleChanged() {
  await Promise.all([loadOverview(), refreshAccountSession()]);
  emit("balanceChanged");
}

function inspectMemberLedger(member: TeamMemberItem) {
  selectedMemberUserId.value = member.userId;
  activeTab.value = "ledger";
  ledgerRef.value?.selectMember(member.userId, "usage");
}

watch([() => props.visible, isTeamOwner], ([visible, owner]) => {
  if (visible && owner) {
    void loadOverview();
    if (activeTab.value === "ledger") void membersRef.value?.refresh(true);
  }
}, { immediate: true });

function handleTeamUpdated() {
  if (props.visible && isTeamOwner.value) void loadOverview();
}

onMounted(() => window.addEventListener("wauleflow:team-updated", handleTeamUpdated));
onBeforeUnmount(() => {
  window.removeEventListener("wauleflow:team-updated", handleTeamUpdated);
  controller?.abort();
});
defineExpose({ refresh });
</script>

<style lang="scss" scoped>
.teamOverviewPanel {
  display: grid;
  gap: 16px;
  min-width: 0;

  .overviewHeaderCard {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 18px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    .teamMeta {
      display: grid;
      gap: 4px;

      .teamTitleRow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;

        h3 {
          margin: 0;
          font-size: 16px;
        }

        .memberQuotaTag {
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }
      }

      .teamSubtitle {
        margin: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }
    }

    .headerActions {
      display: flex;
      gap: 8px;
    }
  }

  .metricsGrid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px;

    .metricCard {
      display: grid;
      gap: 6px;
      padding: 14px;
      border: 1px solid var(--el-border-color-light);
      border-radius: var(--ui-radius-large);
      background: var(--el-fill-color-extra-light);

      span {
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      strong {
        font-size: 20px;
        font-variant-numeric: tabular-nums;

        &.warningValue {
          color: var(--el-color-warning);
        }
      }

      &.highlightCard strong {
        color: var(--el-color-primary);
      }
    }
  }
}
</style>
