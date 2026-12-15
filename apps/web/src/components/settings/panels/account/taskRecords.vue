<template>
  <section class="taskRecords" aria-label="消费明细" :aria-busy="loading">
    <div class="recordsToolbar">
      <el-form class="searchForm" @submit.prevent="submitSearch">
        <el-input v-model="search" class="taskSearch" :prefixIcon="IconSearch" placeholder="搜索任务 ID 或模型名" aria-label="搜索任务 ID 或模型名" clearable @clear="clearSearch" />
        <el-button type="primary" nativeType="submit" :disabled="loading">查询</el-button>
        <el-button :disabled="loading || (!search && !activeSearch)" @click="clearSearch">清除</el-button>
      </el-form>
      <el-button :icon="IconRefresh" :loading="loading" @click="refresh">刷新</el-button>
    </div>
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon>
      <el-button size="small" @click="refresh">重试</el-button>
    </el-alert>
    <div v-loading="loading" class="recordsList">
      <el-table :data="records" rowKey="id" emptyText="暂无使用记录">
        <el-table-column label="模型与任务" minWidth="220">
          <template #default="{ row }">
            <div class="taskIdentity">
              <div class="modelHeading">
                <div class="modelAvatar" aria-hidden="true"><modelIcon :model="row.modelName" :size="24" /></div>
                <div class="modelLabels">
                  <strong>{{ row.modelName }}</strong>
                  <span v-if="row.memberEmail" class="memberName">{{ row.memberName || row.memberEmail }}</span>
                </div>
              </div>
              <span class="taskId">{{ row.taskId }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="132">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="消费 / 耗时" minWidth="165">
          <template #default="{ row }">
            <div class="recordMetrics">
              <span :class="{ refundedAmount: row.billingStage === 'refunded' }">{{ primaryAmountText(row as TaskRecordItem) }}</span>
              <span v-if="billingNoteText(row as TaskRecordItem)" class="billingNote" :class="{ refundedNote: row.billingStage === 'refunded' }">
                {{ billingNoteText(row as TaskRecordItem) }}
              </span>
              <span v-if="row.duration !== null" class="duration">{{ numberFormat.format(row.duration) }} 秒</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="创建 / 完成时间" minWidth="165">
          <template #default="{ row }">
            <div class="recordTimes">
              <time>{{ formatTime(row.createdAt) }}</time>
              <time v-if="row.completedAt !== null" class="completedTime">{{ formatTime(row.completedAt) }}</time>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="详情" width="65" align="right">
          <template #default="{ row }">
            <el-button link type="primary" :aria-label="`查看任务 ${row.taskId} 的详情`" @click="openDetails(row as TaskRecordItem)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <el-pagination
      v-if="!errorMessage"
      class="recordsPagination"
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
    <el-dialog v-model="detailsVisible" title="任务详情" width="min(640px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose>
      <div v-if="selectedRecord" class="taskDetails">
        <div class="detailHeading">
          <div class="modelAvatar" aria-hidden="true"><modelIcon :model="selectedRecord.modelName" :size="28" /></div>
          <h3>{{ selectedRecord.modelName }}</h3>
          <el-tag :type="statusType(selectedRecord.status)">{{ statusLabel(selectedRecord.status) }}</el-tag>
        </div>
        <dl class="detailFields">
          <div class="fullWidth"><dt>任务 ID</dt><dd>{{ selectedRecord.taskId }}</dd></div>
          <div v-if="selectedRecord.memberEmail"><dt>执行成员</dt><dd>{{ selectedRecord.memberName || selectedRecord.memberEmail }}</dd></div>
          <template v-if="selectedRecord.billingStage">
            <div><dt>计费方式</dt><dd>先扣费后结算</dd></div>
            <div><dt>预扣金额</dt><dd>{{ formatAmount(selectedRecord.prechargedAmount ?? selectedRecord.amount) }}</dd></div>
            <div>
              <dt>结算金额</dt>
              <dd>{{ selectedRecord.billingStage === "precharged" ? "待结算" : formatAmount(selectedRecord.settledAmount ?? selectedRecord.amount) }}</dd>
            </div>
            <div v-if="(selectedRecord.refundedAmount ?? 0) > 0">
              <dt>退还金额</dt>
              <dd class="refundedDetail">
                {{ formatAmount(selectedRecord.refundedAmount ?? 0) }}{{ selectedRecord.billingStage === "refunded" ? "（已全额退还）" : "（差额退还）" }}
              </dd>
            </div>
            <div v-else-if="(selectedRecord.supplementAmount ?? 0) > 0">
              <dt>补扣差额</dt>
              <dd>{{ formatAmount(selectedRecord.supplementAmount ?? 0) }}</dd>
            </div>
            <div v-if="selectedRecord.pricingRule" class="fullWidth"><dt>计费规则</dt><dd>{{ selectedRecord.pricingRule }}</dd></div>
          </template>
          <div v-else><dt>消费金额</dt><dd>{{ formatAmount(selectedRecord.amount) }}</dd></div>
          <div><dt>耗时</dt><dd>{{ selectedRecord.duration === null ? "" : `${numberFormat.format(selectedRecord.duration)} 秒` }}</dd></div>
          <div><dt>创建时间</dt><dd>{{ formatTime(selectedRecord.createdAt) }}</dd></div>
          <div><dt>完成时间</dt><dd>{{ selectedRecord.billingStage === "precharged" ? "进行中" : formatTime(selectedRecord.completedAt) }}</dd></div>
          <div v-if="selectedRecord.errorReason" class="fullWidth failureReason"><dt>失败原因</dt><dd>{{ selectedRecord.errorReason }}</dd></div>
        </dl>
        <el-button v-if="resultUrl" class="resultButton" tag="a" :href="resultUrl" target="_blank" rel="noopener noreferrer" type="primary" :icon="IconExternalLink">查看结果</el-button>
        <section v-else-if="resultText" class="resultData"><h4>结果数据</h4><pre>{{ resultText }}</pre></section>
      </div>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { translate } from "@wauleflow/i18n/vue";
import { IconExternalLink, IconRefresh, IconSearch } from "@tabler/icons-vue";
import { modelIcon } from "@wauleflow/model-icons";
import http from "@/lib/http";
import { formatUsageMoney } from "@/lib/moneyFormat";
import { isLoggedIn, type TaskRecordItem, type TaskRecordsPage } from "@/stores/accountSession";

const props = defineProps<{ visible: boolean }>();
const loading = defineModel<boolean>("loading", { default: false });
const search = ref("");
const activeSearch = ref("");
const page = ref(1);
const pageSize = ref(10);
const records = ref<TaskRecordItem[]>([]);
const total = ref(0);
const errorMessage = ref("");
const selectedRecord = ref<TaskRecordItem>();
const detailsVisible = ref(false);

const numberFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 6 });
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

const resultUrl = computed(() => {
  const value = selectedRecord.value?.resultUrl;
  if (!value || !URL.canParse(value)) return "";
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
});
const resultText = computed(() => {
  const result = selectedRecord.value?.result ?? "";
  try {
    return JSON.stringify(JSON.parse(result), null, 2);
  } catch {
    return result;
  }
});
let recordsRequest: AbortController | undefined;

function statusLabel(status: string | number) {
  const normalized = String(status).toLowerCase();
  if (normalized === "settled") return translate("已结算");
  if (normalized === "precharged") return translate("预扣费 · 进行中");
  if (normalized === "failed_refunded") return translate("失败 · 已退还");
  if (normalized === "cancelled_refunded") return translate("已取消 · 已退还");
  if (normalized === "2" || normalized === "succeeded" || normalized === "completed") return translate("已完成");
  if (normalized === "1" || normalized === "running" || normalized === "queued" || normalized === "pending") return translate("进行中");
  if (normalized === "-1" || normalized === "failed" || normalized === "error") return translate("失败");
  if (normalized === "cancelled") return translate("已取消");
  return String(status);
}

function statusType(status: string | number) {
  const normalized = String(status).toLowerCase();
  if (normalized === "settled" || normalized === "2" || normalized === "succeeded" || normalized === "completed") return "success";
  if (normalized === "precharged" || normalized === "1" || normalized === "running" || normalized === "queued" || normalized === "pending") return "warning";
  if (normalized === "failed_refunded" || normalized === "-1" || normalized === "failed" || normalized === "error") return "danger";
  if (normalized === "cancelled_refunded" || normalized === "cancelled") return "info";
  return "info";
}

function formatAmount(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(value) ? "" : formatUsageMoney(value);
}

function primaryAmountText(row: TaskRecordItem) {
  if (row.billingStage === "precharged") {
    return `${translate("预扣")} ${formatAmount(row.prechargedAmount ?? row.amount)}`;
  }
  if (row.billingStage === "refunded") {
    return formatAmount(0);
  }
  return formatAmount(row.amount);
}

function billingNoteText(row: TaskRecordItem) {
  if (!row.billingStage) return "";
  const precharged = row.prechargedAmount;
  const refunded = row.refundedAmount ?? 0;
  const supplement = row.supplementAmount ?? 0;
  if (row.billingStage === "refunded") {
    return precharged !== null && precharged !== undefined
      ? `${translate("预扣")} ${formatAmount(precharged)} ${translate("已全额退还")}`
      : translate("已全额退还");
  }
  if (row.billingStage === "settled" && precharged !== null && precharged !== undefined) {
    if (refunded > 0) return `${translate("预扣")} ${formatAmount(precharged)} · ${translate("退还")} ${formatAmount(refunded)}`;
    if (supplement > 0) return `${translate("预扣")} ${formatAmount(precharged)} · ${translate("补扣")} ${formatAmount(supplement)}`;
    return `${translate("预扣")} ${formatAmount(precharged)} ${translate("已结算")}`;
  }
  return "";
}

function formatTime(value: number | null) {
  return value === null ? "" : timeFormat.format(value);
}

function openDetails(record: TaskRecordItem) {
  selectedRecord.value = record;
  detailsVisible.value = true;
}

function submitSearch() {
  activeSearch.value = search.value.trim();
  page.value = 1;
  void refresh();
}

function clearSearch() {
  search.value = "";
  submitSearch();
}

function changePage(value: number) {
  if (page.value === value) return;
  page.value = value;
  void refresh();
}

function changePageSize(value: number) {
  pageSize.value = value;
  page.value = 1;
  void refresh();
}

async function refresh() {
  recordsRequest?.abort();
  loading.value = false;
  errorMessage.value = "";
  records.value = [];
  detailsVisible.value = false;
  selectedRecord.value = undefined;
  if (!props.visible || !isLoggedIn.value) return;
  const request = new AbortController();
  recordsRequest = request;
  loading.value = true;
  try {
    const result = await http<TaskRecordsPage>({
      method: "GET",
      url: "/api/channel/account/getTaskRecords",
      signal: request.signal,
      params: { page: page.value, limit: pageSize.value, ...(activeSearch.value ? { taskId: activeSearch.value } : {}) },
    });
    if (request.signal.aborted || !isLoggedIn.value) return;
    records.value = result?.list ?? [];
    total.value = result?.total ?? records.value.length;
  } catch (error) {
    if (!request.signal.aborted) {
      errorMessage.value = error instanceof Error ? error.message : translate("获取使用记录失败");
    }
  } finally {
    if (recordsRequest === request) loading.value = false;
  }
}

watch([() => props.visible, isLoggedIn], ([visible, loggedIn]) => {
  if (!visible || !loggedIn) {
    recordsRequest?.abort();
    loading.value = false;
    return;
  }
  void refresh();
}, { immediate: true, flush: "sync" });

onBeforeUnmount(() => {
  recordsRequest?.abort();
  loading.value = false;
});

defineExpose({ refresh });
</script>

<style lang="scss" scoped>
.taskRecords {
  display: grid;
  gap: 14px;
  min-width: 0;

  .recordsToolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;

    .searchForm {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;

      .taskSearch { width: 240px; max-width: 100%; }
    }
  }

  .recordsList {
    min-height: 120px;
    overflow: hidden;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);

    .taskIdentity {
      display: grid;
      gap: 4px;

      .modelHeading {
        display: flex;
        align-items: center;
        gap: 8px;

        .modelAvatar { display: inline-flex; flex-shrink: 0; }
        .modelLabels {
          display: grid;
          gap: 2px;
          .memberName { color: var(--el-text-color-secondary); font-size: 12px; }
        }
      }

      .taskId { color: var(--el-text-color-secondary); font-size: 12px; font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
    }

    .recordMetrics, .recordTimes {
      display: grid;
      gap: 2px;
      font-size: 12px;
      font-variant-numeric: tabular-nums;

      .refundedAmount { color: var(--el-text-color-secondary); }
      .billingNote { color: var(--el-text-color-secondary); font-size: 11px; }
      .refundedNote { color: var(--el-color-success); }
      .duration, .completedTime { color: var(--el-text-color-secondary); }
    }
  }

  .recordsPagination { justify-content: flex-end; }
}

.taskDetails {
  display: grid;
  gap: 16px;

  .detailHeading {
    display: flex;
    align-items: center;
    gap: 10px;
    h3 { margin: 0; flex: 1; font-size: 16px; }
  }

  .detailFields {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    margin: 0;

    > div {
      display: grid;
      gap: 4px;
      &.fullWidth { grid-column: 1 / -1; }
      &.failureReason dd { color: var(--el-color-danger); }
      .refundedDetail { color: var(--el-color-success); font-weight: 500; }
      dt { color: var(--el-text-color-secondary); font-size: 12px; }
      dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
    }
  }

  .resultData {
    h4 { margin: 0 0 8px; font-size: 13px; }
    pre {
      margin: 0;
      padding: 12px;
      max-height: 260px;
      overflow: auto;
      border-radius: var(--ui-radius);
      background: var(--el-fill-color-light);
      font-size: 12px;
    }
  }
}
</style>
