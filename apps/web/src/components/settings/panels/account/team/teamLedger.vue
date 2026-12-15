<template>
  <section class="teamLedgerSection" aria-label="团队消费与额度台账" :aria-busy="loading">
    <div class="ledgerToolbar">
      <el-segmented v-model="ledgerTab" :options="tabOptions" aria-label="台账类型" />
      <div class="filterGroup">
        <el-select
          v-model="selectedMemberUserId"
          clearable
          :valueOnClear="0"
          placeholder="筛选成员（全部）"
          aria-label="按成员筛选"
          class="memberFilter"
          @clear="selectedMemberUserId = 0">
          <el-option label="全部成员" :value="0" />
          <el-option v-for="item in memberOptions" :key="item.userId" :label="formatMemberOptionLabel(item)" :value="item.userId" />
        </el-select>
        <el-button :icon="IconRefresh" :loading="loading" @click="refresh">刷新</el-button>
      </div>
    </div>

    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon>
      <el-button size="small" @click="refresh">重试</el-button>
    </el-alert>

    <div v-if="ledgerTab === 'usage'" v-loading="loading" class="tableWrap">
      <el-table :data="usageRows" rowKey="id" emptyText="暂无团队消费记录">
        <el-table-column label="成员" minWidth="165">
          <template #default="{ row }">
            <div class="cellStack">
              <strong>{{ row.memberName || row.memberEmail || "团队成员" }}</strong>
              <span v-if="row.memberEmail">{{ row.memberEmail }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="模型" minWidth="170">
          <template #default="{ row }">
            <div class="cellStack">
              <strong>{{ row.modelName }}</strong>
              <span v-if="row.taskId">{{ row.taskId }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="128">
          <template #default="{ row }">
            <el-tag :type="usageStatusType(row as TeamUsageItem)" size="small">{{ usageStatusLabel(row as TeamUsageItem) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="消费金额" minWidth="155">
          <template #default="{ row }">
            <div class="cellStack">
              <span class="amountText">{{ usagePrimaryAmount(row as TeamUsageItem) }}</span>
              <span v-if="usageBillingNote(row as TeamUsageItem)">{{ usageBillingNote(row as TeamUsageItem) }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="165">
          <template #default="{ row }"><time class="timeText">{{ formatTime(row.createdAt) }}</time></template>
        </el-table-column>
      </el-table>
    </div>

    <div v-else v-loading="loading" class="tableWrap">
      <el-table :data="ledgerRows" rowKey="id" emptyText="暂无额度变动台账">
        <el-table-column label="成员" minWidth="160">
          <template #default="{ row }">
            <div class="cellStack">
              <strong>{{ row.memberName || row.memberEmail || "团队成员" }}</strong>
              <span v-if="row.memberEmail">{{ row.memberEmail }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="变动类型" width="130">
          <template #default="{ row }">
            <el-tag :type="actionTagType(row.action)" size="small">{{ actionLabel(row.action) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="变动金额" width="125">
          <template #default="{ row }"><span class="amountText">{{ formatSignedAmount(row as TeamLedgerItem) }}</span></template>
        </el-table-column>
        <el-table-column label="备注" minWidth="150">
          <template #default="{ row }"><span>{{ row.note || "—" }}</span></template>
        </el-table-column>
        <el-table-column label="时间" width="165">
          <template #default="{ row }"><time class="timeText">{{ formatTime(row.createdAt) }}</time></template>
        </el-table-column>
      </el-table>
    </div>

    <el-pagination
      v-if="!errorMessage"
      class="ledgerPagination"
      :currentPage="page"
      :pageSize="pageSize"
      :pageSizes="[10, 20, 50]"
      :total="total"
      :disabled="loading"
      :pagerCount="5"
      layout="total, sizes, prev, pager, next"
      size="small"
      @update:currentPage="changePage"
      @update:pageSize="changePageSize" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { IconRefresh } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney, formatUsageMoney } from "@/lib/moneyFormat";
import type { TeamLedgerItem, TeamMemberItem, TeamUsageItem } from "@/stores/accountSession";

interface MemberFilterOption {
  userId: number;
  email: string;
  username?: string;
  status?: string;
}

const props = defineProps<{ visible: boolean; members: TeamMemberItem[]; initialMemberUserId?: number }>();
const ledgerTab = ref<"usage" | "quota">("usage");
const tabOptions = [
  { label: "团队消费明细", value: "usage" },
  { label: "额度变动台账", value: "quota" },
];
const selectedMemberUserId = ref<number | undefined>(0);
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);
const loading = ref(false);
const errorMessage = ref("");
const usageRows = ref<TeamUsageItem[]>([]);
const ledgerRows = ref<TeamLedgerItem[]>([]);
const usageMembers = ref<MemberFilterOption[]>([]);
const memberOptions = computed<MemberFilterOption[]>(() => {
  const map = new Map<number, MemberFilterOption>();
  for (const member of props.members) {
    if (member.userId > 0) {
      map.set(member.userId, {
        userId: member.userId,
        email: member.email,
        username: member.username,
        status: member.status,
      });
    }
  }
  for (const member of usageMembers.value) {
    if (member.userId > 0 && !map.has(member.userId)) map.set(member.userId, member);
  }
  return Array.from(map.values());
});
const numberFormat = new Intl.NumberFormat("zh-CN");
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
let controller: AbortController | undefined;

function formatMemberOptionLabel(item: MemberFilterOption) {
  const base = item.username ? `${item.username} (${item.email})` : item.email;
  return item.status === "left" || item.status === "removed" ? `${base}（${translate("已退出")}）` : base;
}

function formatMoney(value?: number) {
  return formatBalanceMoney(value);
}

function formatUsageAmount(value?: number) {
  return formatUsageMoney(value);
}

function usageStatusLabel(row: TeamUsageItem) {
  if (row.billingStage === "precharged") return translate("预扣费 · 进行中");
  if (row.billingStage === "settled") return translate("已结算");
  if (row.billingStage === "refunded") {
    return row.status === "cancelled_refunded" ? translate("已取消 · 已退还") : translate("失败 · 已退还");
  }
  return translate("已完成");
}

function usageStatusType(row: TeamUsageItem) {
  if (row.billingStage === "precharged") return "warning";
  if (row.billingStage === "refunded") return row.status === "cancelled_refunded" ? "info" : "danger";
  return "success";
}

function usagePrimaryAmount(row: TeamUsageItem) {
  if (row.billingStage === "precharged") return `${translate("预扣")} ${formatUsageAmount(row.prechargedAmount ?? row.amount)}`;
  if (row.billingStage === "refunded") return formatUsageAmount(0);
  return formatUsageAmount(row.amount);
}

function usageBillingNote(row: TeamUsageItem) {
  if (row.billingStage && row.prechargedAmount !== null && row.prechargedAmount !== undefined) {
    if (row.billingStage === "refunded") return `${translate("预扣")} ${formatUsageAmount(row.prechargedAmount)} ${translate("已全额退还")}`;
    if (row.billingStage === "settled") {
      if ((row.refundedAmount ?? 0) > 0) return `${translate("预扣")} ${formatUsageAmount(row.prechargedAmount)} · ${translate("退还")} ${formatUsageAmount(row.refundedAmount ?? 0)}`;
      if ((row.supplementAmount ?? 0) > 0) return `${translate("预扣")} ${formatUsageAmount(row.prechargedAmount)} · ${translate("补扣")} ${formatUsageAmount(row.supplementAmount ?? 0)}`;
      return `${translate("预扣")} ${formatUsageAmount(row.prechargedAmount)} ${translate("已结算")}`;
    }
    return "";
  }
  const inputTokens = row.inputTokens ?? 0;
  const outputTokens = row.outputTokens ?? 0;
  if (inputTokens + outputTokens > 0) {
    return `${translate("输入")} ${numberFormat.format(inputTokens)} · ${translate("输出")} ${numberFormat.format(outputTokens)} Tokens`;
  }
  return "";
}

function formatTime(value?: number | string) {
  if (!value) return "";
  const ts = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ts) ? timeFormat.format(ts) : "";
}

function actionLabel(action: string) {
  return ({
    allocate: translate("主账号划拨"),
    reclaim: translate("主账号回收"),
    leave_refund: translate("成员退团退回"),
    remove_refund: translate("移除成员回收"),
    leaving_hold_refund: translate("在途冻结退回"),
    leaving_overdraft_absorb: translate("退团透支结清"),
    post_leave_usage_settle: translate("退团后扣结算"),
  } as Record<string, string>)[action] ?? action;
}

function actionTagType(action: string) {
  if (action === "allocate") return "success";
  if (action === "reclaim" || action === "leave_refund" || action === "remove_refund" || action === "leaving_hold_refund") return "warning";
  if (action === "leaving_overdraft_absorb" || action === "post_leave_usage_settle") return "danger";
  return "info";
}

function formatSignedAmount(row: TeamLedgerItem) {
  const sign = row.action === "allocate" ? "+" : "-";
  const isUsageSettlement = row.action === "post_leave_usage_settle" || row.action === "leaving_overdraft_absorb";
  return `${sign}${isUsageSettlement ? formatUsageAmount(Math.abs(row.amount)) : formatMoney(Math.abs(row.amount))}`;
}

async function refresh() {
  controller?.abort();
  if (!props.visible) return;
  const request = new AbortController();
  controller = request;
  loading.value = true;
  errorMessage.value = "";
  const memberUserId = typeof selectedMemberUserId.value === "number" && selectedMemberUserId.value > 0
    ? selectedMemberUserId.value
    : undefined;
  const params = {
    page: page.value,
    limit: pageSize.value,
    ...(memberUserId ? { memberUserId } : {}),
  };
  try {
    if (ledgerTab.value === "usage") {
      const result = await http<{ list?: TeamUsageItem[]; total?: number; byMember?: MemberFilterOption[] }>({
        method: "GET",
        url: "/api/channel/team/usage",
        params,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      usageRows.value = result?.list ?? [];
      total.value = result?.total ?? usageRows.value.length;
      if (Array.isArray(result?.byMember)) {
        usageMembers.value = result.byMember.filter(item => typeof item?.userId === "number" && item.userId > 0);
      }
    } else {
      const result = await http<{ list?: TeamLedgerItem[]; total?: number }>({
        method: "GET",
        url: "/api/channel/team/ledger",
        params,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      ledgerRows.value = result?.list ?? [];
      total.value = result?.total ?? ledgerRows.value.length;
    }
  } catch (error) {
    if (!request.signal.aborted) errorMessage.value = error instanceof Error ? error.message : translate("加载团队台账失败");
  } finally {
    if (controller === request) loading.value = false;
  }
}

function changePage(value: number) {
  page.value = value;
  void refresh();
}

function changePageSize(value: number) {
  pageSize.value = value;
  page.value = 1;
  void refresh();
}

watch(() => props.initialMemberUserId, value => {
  if (typeof value === "number" && value >= 0) {
    selectedMemberUserId.value = value;
    page.value = 1;
  }
});

watch([() => props.visible, ledgerTab, selectedMemberUserId], () => {
  page.value = 1;
  void refresh();
}, { immediate: true });

function selectMember(userId: number, tab: "usage" | "quota" = "usage") {
  const changed = selectedMemberUserId.value !== userId || ledgerTab.value !== tab || page.value !== 1;
  ledgerTab.value = tab;
  selectedMemberUserId.value = userId;
  page.value = 1;
  if (!changed && props.visible) void refresh();
}

onBeforeUnmount(() => controller?.abort());
defineExpose({ refresh, selectMember });
</script>

<style lang="scss" scoped>
.teamLedgerSection {
  display: grid;
  gap: 14px;
  min-width: 0;

  .ledgerToolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;

    .filterGroup {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;

      .memberFilter {
        width: 220px;
      }
    }
  }

  .tableWrap {
    min-height: 120px;
    overflow: hidden;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
  }

  .cellStack {
    display: grid;
    gap: 2px;

    span {
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  .amountText, .timeText {
    font-variant-numeric: tabular-nums;
    font-size: 13px;
  }

  .ledgerPagination {
    justify-content: flex-end;
  }
}
</style>
