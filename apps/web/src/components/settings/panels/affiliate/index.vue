<template>
  <section class="affiliatePanel" aria-label="邀请返利" :aria-busy="overviewLoading">
    <div v-if="!isLoggedIn" class="emptyStateCard" aria-label="未登录引导">
      <div class="emptyIcon" aria-hidden="true">
        <icon-gift :size="28" />
      </div>
      <h3>登录后开启邀请返利</h3>
      <p>登录后即可获取专属邀请码，好友使用您的邀请码注册并充值消费后，您将按比例获得现金返利，支持转入账户余额或满 100 元支付宝提现。</p>
      <el-button type="primary" :icon="IconLogin" @click="goToLogin">前往登录</el-button>
    </div>

    <template v-else>
      <el-alert v-if="overviewError" :title="overviewError" type="error" :closable="false" showIcon>
        <el-button size="small" @click="refreshAll">重试</el-button>
      </el-alert>

      <div v-else-if="overview && !overview.enabled" class="emptyStateCard" aria-label="活动未开启">
        <div class="emptyIcon" aria-hidden="true">
          <icon-gift :size="28" />
        </div>
        <h3>当前暂未开启邀请返利活动</h3>
        <p>平台管理员暂未开启邀请返利，您可稍后再来查看。</p>
        <el-button :icon="IconRefresh" :loading="overviewLoading" @click="refreshAll">刷新状态</el-button>
      </div>

      <div v-else v-loading="overviewLoading && !overview" class="affiliateContent">
        <section class="inviteCodeCard" aria-label="专属邀请码">
          <div class="inviteCardHeader">
            <div class="inviteTitleGroup">
              <icon-gift :size="18" aria-hidden="true" />
              <h3>我的专属邀请码</h3>
              <el-tag v-if="overview" size="small" type="success" effect="light">
                返利比例 {{ formatRate(overview.effectiveRebateRatePercent) }}%
              </el-tag>
            </div>
            <el-button text :icon="IconRefresh" :loading="overviewLoading" @click="refreshAll">刷新</el-button>
          </div>
          <div class="inviteCodeRow">
            <code class="inviteCodeValue" dir="ltr">{{ overview?.affCode || "—" }}</code>
            <el-button type="primary" :icon="IconCopy" :disabled="!overview?.affCode" @click="copyInviteCode">
              复制邀请码
            </el-button>
          </div>
          <p class="inviteHint">
            好友注册时填写您的邀请码，充值后按比例返利，冻结 {{ overview?.freezeHours ?? 0 }} 小时后自动计入可提现金额。
          </p>
        </section>

        <div class="summaryGrid">
          <section class="summaryCard primaryCard" aria-label="可提现金额">
            <div class="summaryLabel">
              <span>可提现金额</span>
              <icon-wallet :size="18" aria-hidden="true" />
            </div>
            <strong class="primaryAmount">{{ formatBalanceMoney(availableQuota) }}</strong>
            <p class="summaryNote">仅含已解冻金额（不含冻结期内返利）</p>
            <div class="summaryActions">
              <el-tooltip
                :disabled="!isTeamMember"
                content="团队成员不可转入个人余额，可使用支付宝提现"
                placement="top">
                <span class="actionButtonWrap">
                  <el-button
                    type="primary"
                    size="small"
                    :icon="IconArrowsExchange"
                    :disabled="isTeamMember || availableQuota <= 0"
                    @click="transferDialogVisible = true">
                    转入账户余额
                  </el-button>
                </span>
              </el-tooltip>
              <el-button
                plain
                size="small"
                :icon="IconCash"
                :disabled="maxWithdrawableAmount < minWithdrawAmount"
                @click="withdrawDialogVisible = true">
                支付宝提现（满 {{ formatWholeYuan(minWithdrawAmount) }} 起提）
              </el-button>
            </div>
            <p v-if="isTeamMember" class="teamMemberTip">团队成员不可转入个人余额，可使用支付宝提现</p>
          </section>

          <section class="summaryCard" aria-label="冻结中金额">
            <div class="summaryLabel">
              <span>冻结中金额</span>
              <icon-clock :size="18" aria-hidden="true" />
            </div>
            <strong :class="{ warningAmount: frozenQuota > 0 }">{{ formatBalanceMoney(frozenQuota) }}</strong>
            <p class="summaryNote">冻结期满 {{ overview?.freezeHours ?? 0 }} 小时后自动解冻</p>
          </section>

          <section v-if="pendingWithdrawQuota > 0" class="summaryCard" aria-label="待打款金额">
            <div class="summaryLabel">
              <span>待打款金额</span>
              <icon-hourglass :size="18" aria-hidden="true" />
            </div>
            <strong class="warningAmount">{{ formatBalanceMoney(pendingWithdrawQuota) }}</strong>
            <p class="summaryNote">等待管理员线下支付宝转账</p>
          </section>

          <section class="summaryCard" aria-label="累计邀请与返利">
            <div class="summaryLabel">
              <span>累计邀请 / 返利总额</span>
              <icon-users :size="18" aria-hidden="true" />
            </div>
            <strong>{{ overview?.affCount ?? 0 }} 人</strong>
            <p class="summaryNote">累计返利 {{ formatBalanceMoney(overview?.affHistoryQuota ?? 0) }}</p>
          </section>
        </div>

        <section class="recordsCard" aria-label="邀请返利明细">
          <div class="recordsHeader">
            <el-segmented v-model="activeTab" class="recordsTabs" :options="recordTabOptions" aria-label="记录分类" />
          </div>

          <div v-if="activeTab === 'invitees'" class="tableWrap">
            <el-table :data="invitees" rowKey="userId" emptyText="暂无邀请注册记录">
              <el-table-column label="被邀请人" minWidth="200">
                <template #default="{ row }">
                  <div class="userCell">
                    <strong>{{ row.username || row.email || `用户 #${row.userId}` }}</strong>
                    <span v-if="row.username && row.email" class="subText" dir="ltr">{{ row.email }}</span>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="注册时间" minWidth="165">
                <template #default="{ row }">
                  <time>{{ formatTime(row.createdAt) }}</time>
                </template>
              </el-table-column>
              <el-table-column label="累计返利" minWidth="120" align="right">
                <template #default="{ row }">
                  <span class="amountText">{{ formatBalanceMoney(row.totalRebate) }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div v-else-if="activeTab === 'rebates'" class="tableWrap">
            <el-alert v-if="rebatesError" :title="rebatesError" type="error" :closable="false" showIcon>
              <el-button size="small" @click="loadRebates">重试</el-button>
            </el-alert>
            <div v-else v-loading="rebatesLoading">
              <el-table :data="rebates" rowKey="id" emptyText="暂无返利明细记录">
                <el-table-column label="被邀请人" minWidth="180">
                  <template #default="{ row }">
                    <div class="userCell">
                      <strong>{{ row.inviteeUsername || row.inviteeEmail || "—" }}</strong>
                      <span v-if="row.inviteeUsername && row.inviteeEmail" class="subText" dir="ltr">{{ row.inviteeEmail }}</span>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column label="充值基数" minWidth="110" align="right">
                  <template #default="{ row }">
                    <span class="amountText">{{ row.orderAmount !== null ? formatBalanceMoney(row.orderAmount) : "—" }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="返利金额" minWidth="110" align="right">
                  <template #default="{ row }">
                    <span class="amountText positiveAmount">+{{ formatBalanceMoney(row.rebateAmount) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="状态" minWidth="165">
                  <template #default="{ row }">
                    <div class="statusCell">
                      <el-tag size="small" :type="row.status === 'frozen' ? 'warning' : 'success'">
                        {{ row.status === "frozen" ? "冻结中" : "可提现" }}
                      </el-tag>
                      <span v-if="row.status === 'frozen' && row.frozenUntil" class="subText">
                        预计 {{ formatTime(row.frozenUntil) }} 解冻
                      </span>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column label="入账时间" minWidth="160">
                  <template #default="{ row }">
                    <time>{{ formatTime(row.createdAt) }}</time>
                  </template>
                </el-table-column>
              </el-table>
              <el-pagination
                v-if="rebatesTotal > 0"
                class="tablePagination"
                :currentPage="rebatesPage"
                :pageSize="rebatesPageSize"
                :pageSizes="[10, 20, 50]"
                :total="rebatesTotal"
                :disabled="rebatesLoading"
                :pagerCount="5"
                layout="total, sizes, prev, pager, next"
                size="small"
                @update:currentPage="changeRebatesPage"
                @update:pageSize="changeRebatesPageSize" />
            </div>
          </div>

          <div v-else class="tableWrap">
            <el-alert v-if="withdrawalsError" :title="withdrawalsError" type="error" :closable="false" showIcon>
              <el-button size="small" @click="loadWithdrawals">重试</el-button>
            </el-alert>
            <div v-else v-loading="withdrawalsLoading">
              <el-table :data="withdrawals" :rowKey="withdrawalRowKey" emptyText="暂无提现与转出记录">
                <el-table-column label="方式" minWidth="120">
                  <template #default="{ row }">
                    <span>{{ withdrawalTypeLabel(row as AffiliateWithdrawalRecord) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="金额" minWidth="110" align="right">
                  <template #default="{ row }">
                    <span class="amountText">{{ formatBalanceMoney(row.amount) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="收款信息" minWidth="170">
                  <template #default="{ row }">
                    <div v-if="row.alipayAccount || row.alipayRealName" class="userCell">
                      <span dir="ltr">{{ row.alipayAccount || "—" }}</span>
                      <span v-if="row.alipayRealName" class="subText">{{ row.alipayRealName }}</span>
                    </div>
                    <span v-else class="subText">—</span>
                  </template>
                </el-table-column>
                <el-table-column label="状态与备注" minWidth="180">
                  <template #default="{ row }">
                    <div class="statusCell">
                      <el-tag size="small" :type="withdrawalStatusType(row as AffiliateWithdrawalRecord)">
                        {{ withdrawalStatusLabel(row as AffiliateWithdrawalRecord) }}
                      </el-tag>
                      <span v-if="row.adminNote" class="subText">{{ row.adminNote }}</span>
                    </div>
                  </template>
                </el-table-column>
                <el-table-column label="提交 / 处理时间" minWidth="165">
                  <template #default="{ row }">
                    <div class="timeCell">
                      <time>{{ formatTime(row.createdAt) }}</time>
                      <time v-if="row.processedAt" class="subText">{{ formatTime(row.processedAt) }}</time>
                    </div>
                  </template>
                </el-table-column>
              </el-table>
              <el-pagination
                v-if="withdrawalsTotal > 0"
                class="tablePagination"
                :currentPage="withdrawalsPage"
                :pageSize="withdrawalsPageSize"
                :pageSizes="[10, 20, 50]"
                :total="withdrawalsTotal"
                :disabled="withdrawalsLoading"
                :pagerCount="5"
                layout="total, sizes, prev, pager, next"
                size="small"
                @update:currentPage="changeWithdrawalsPage"
                @update:pageSize="changeWithdrawalsPageSize" />
            </div>
          </div>
        </section>
      </div>
    </template>

    <transferBalanceDialog
      v-model="transferDialogVisible"
      :availableQuota="availableQuota"
      @transferred="handleBalanceTransferred" />

    <alipayWithdrawDialog
      v-model="withdrawDialogVisible"
      :availableQuota="availableQuota"
      :minAmount="minWithdrawAmount"
      @submitted="handleWithdrawSubmitted" />

    <el-dialog
      v-model="manualCopyVisible"
      title="手动复制邀请码"
      width="min(420px, calc(100vw - 32px))"
      alignCenter
      appendToBody
      destroyOnClose>
      <div class="manualCopyBody">
        <p class="manualCopyHint">系统剪贴板不可用，请手动复制下方邀请码。</p>
        <el-input ref="manualCopyInput" :modelValue="manualCopyText" dir="ltr" readonly aria-label="专属邀请码" />
      </div>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ElMessage, type InputInstance } from "element-plus";
import type {
  AffiliateOverview,
  AffiliateRebateRecord,
  AffiliateRebatesPage,
  AffiliateWithdrawalRecord,
  AffiliateWithdrawalsPage,
} from "@wauleflow/server/channel";
import { translate } from "@wauleflow/i18n/vue";
import {
  IconArrowsExchange,
  IconCash,
  IconClock,
  IconCopy,
  IconGift,
  IconHourglass,
  IconLogin,
  IconRefresh,
  IconUsers,
  IconWallet,
} from "@tabler/icons-vue";
import http from "@/lib/http";
import { writeClipboardText } from "@/lib/clipboard";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import { isLoggedIn, isTeamMember, refreshAccountSession } from "@/stores/accountSession";
import transferBalanceDialog from "./transferBalanceDialog.vue";
import alipayWithdrawDialog from "./alipayWithdrawDialog.vue";

const props = withDefaults(defineProps<{ visible?: boolean }>(), { visible: true });
const emit = defineEmits<{ disabled: [] }>();

type RecordTab = "invitees" | "rebates" | "withdrawals";

const overview = ref<AffiliateOverview | null>(null);
const overviewLoading = ref(false);
const overviewError = ref("");

const activeTab = ref<RecordTab>("invitees");
const recordTabOptions = computed(() => [
  { label: translate("邀请注册记录"), value: "invitees" },
  { label: translate("返利明细记录"), value: "rebates" },
  { label: translate("提现与转出记录"), value: "withdrawals" },
]);

const rebates = ref<AffiliateRebateRecord[]>([]);
const rebatesTotal = ref(0);
const rebatesPage = ref(1);
const rebatesPageSize = ref(20);
const rebatesLoading = ref(false);
const rebatesError = ref("");
const rebatesLoaded = ref(false);

const withdrawals = ref<AffiliateWithdrawalRecord[]>([]);
const withdrawalsTotal = ref(0);
const withdrawalsPage = ref(1);
const withdrawalsPageSize = ref(20);
const withdrawalsLoading = ref(false);
const withdrawalsError = ref("");
const withdrawalsLoaded = ref(false);

const transferDialogVisible = ref(false);
const withdrawDialogVisible = ref(false);

const manualCopyVisible = ref(false);
const manualCopyText = ref("");
const manualCopyInput = ref<InputInstance>();

let overviewRequest: AbortController | undefined;
let rebatesRequest: AbortController | undefined;
let withdrawalsRequest: AbortController | undefined;

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const availableQuota = computed(() => Math.max(0, overview.value?.affQuota ?? 0));
const maxWithdrawableAmount = computed(() => Math.floor((availableQuota.value + 1e-9) * 100) / 100);
const frozenQuota = computed(() => Math.max(0, overview.value?.affFrozenQuota ?? 0));
const pendingWithdrawQuota = computed(() => Math.max(0, overview.value?.pendingWithdrawQuota ?? 0));
const minWithdrawAmount = computed(() => {
  const value = overview.value?.alipayMinWithdrawAmount;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 100;
});
const invitees = computed(() => overview.value?.invitees ?? []);

function formatTime(value: number | null | undefined) {
  if (!value || !Number.isFinite(value)) return "—";
  return timeFormat.format(value);
}

function formatRate(value: number) {
  if (!Number.isFinite(value)) return "0";
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, "");
}

function formatWholeYuan(value: number) {
  return Number.isInteger(value) ? `¥${value}` : formatBalanceMoney(value);
}

function withdrawalRowKey(row: AffiliateWithdrawalRecord) {
  return `${row.recordType}-${row.id}`;
}

function withdrawalTypeLabel(row: AffiliateWithdrawalRecord) {
  if (row.recordType === "balance_transfer") return translate("转入账户余额");
  if (row.recordType === "alipay_withdraw") return translate("支付宝提现");
  return translate("线下提现");
}

function withdrawalStatusLabel(row: AffiliateWithdrawalRecord) {
  if (row.recordType === "balance_transfer") return translate("已到账");
  if (row.status === "pending") return translate("待管理员转账");
  if (row.status === "paid") return translate("已转账");
  if (row.status === "rejected") return translate("已驳回");
  return translate("已完成");
}

function withdrawalStatusType(row: AffiliateWithdrawalRecord) {
  if (row.status === "pending") return "warning";
  if (row.status === "rejected") return "danger";
  return "success";
}

function goToLogin() {
  window.dispatchEvent(new CustomEvent("wauleflow:open-settings", { detail: { panel: "account" } }));
}

async function copyInviteCode() {
  const code = overview.value?.affCode?.trim();
  if (!code) return;
  try {
    await writeClipboardText(code);
    ElMessage.success(translate("邀请码已复制"));
    return;
  } catch {
    // ACT: 剪贴板不可用时提供只读弹窗供手动复制。
  }
  manualCopyText.value = code;
  manualCopyVisible.value = true;
  await nextTick();
  manualCopyInput.value?.select();
}

async function loadOverview() {
  overviewRequest?.abort();
  overviewError.value = "";
  if (!props.visible || !isLoggedIn.value) return;
  const request = new AbortController();
  overviewRequest = request;
  overviewLoading.value = true;
  try {
    const result = await http<AffiliateOverview>({
      method: "GET",
      url: "/api/channel/affiliate/overview",
      signal: request.signal,
    });
    if (!request.signal.aborted) {
      overview.value = result;
      if (!result.enabled) {
        emit("disabled");
      }
    }
  } catch (error) {
    if (!request.signal.aborted) {
      overviewError.value = error instanceof Error ? error.message : translate("加载邀请返利信息失败");
    }
  } finally {
    if (overviewRequest === request) overviewLoading.value = false;
  }
}

async function loadRebates() {
  rebatesRequest?.abort();
  rebatesError.value = "";
  if (!props.visible || !isLoggedIn.value) return;
  const request = new AbortController();
  rebatesRequest = request;
  rebatesLoading.value = true;
  try {
    const result = await http<AffiliateRebatesPage>({
      method: "GET",
      url: "/api/channel/affiliate/rebates",
      signal: request.signal,
      params: { page: rebatesPage.value, pageSize: rebatesPageSize.value },
    });
    if (!request.signal.aborted) {
      rebates.value = result.items;
      rebatesTotal.value = result.total;
      rebatesLoaded.value = true;
    }
  } catch (error) {
    if (!request.signal.aborted) {
      rebatesError.value = error instanceof Error ? error.message : translate("加载返利明细失败");
    }
  } finally {
    if (rebatesRequest === request) rebatesLoading.value = false;
  }
}

async function loadWithdrawals() {
  withdrawalsRequest?.abort();
  withdrawalsError.value = "";
  if (!props.visible || !isLoggedIn.value) return;
  const request = new AbortController();
  withdrawalsRequest = request;
  withdrawalsLoading.value = true;
  try {
    const result = await http<AffiliateWithdrawalsPage>({
      method: "GET",
      url: "/api/channel/affiliate/withdrawals",
      signal: request.signal,
      params: { page: withdrawalsPage.value, pageSize: withdrawalsPageSize.value },
    });
    if (!request.signal.aborted) {
      withdrawals.value = result.items;
      withdrawalsTotal.value = result.total;
      withdrawalsLoaded.value = true;
    }
  } catch (error) {
    if (!request.signal.aborted) {
      withdrawalsError.value = error instanceof Error ? error.message : translate("加载提现记录失败");
    }
  } finally {
    if (withdrawalsRequest === request) withdrawalsLoading.value = false;
  }
}

function changeRebatesPage(value: number) {
  if (rebatesPage.value === value) return;
  rebatesPage.value = value;
  void loadRebates();
}

function changeRebatesPageSize(value: number) {
  rebatesPageSize.value = value;
  rebatesPage.value = 1;
  void loadRebates();
}

function changeWithdrawalsPage(value: number) {
  if (withdrawalsPage.value === value) return;
  withdrawalsPage.value = value;
  void loadWithdrawals();
}

function changeWithdrawalsPageSize(value: number) {
  withdrawalsPageSize.value = value;
  withdrawalsPage.value = 1;
  void loadWithdrawals();
}

function refreshAll() {
  void loadOverview();
  if (activeTab.value === "rebates" || rebatesLoaded.value) void loadRebates();
  if (activeTab.value === "withdrawals" || withdrawalsLoaded.value) void loadWithdrawals();
}

async function handleBalanceTransferred() {
  withdrawalsPage.value = 1;
  await Promise.all([
    loadOverview(),
    loadWithdrawals(),
    refreshAccountSession(),
  ]);
}

async function handleWithdrawSubmitted() {
  withdrawalsPage.value = 1;
  activeTab.value = "withdrawals";
  await Promise.all([
    loadOverview(),
    loadWithdrawals(),
  ]);
}

watch([() => props.visible, isLoggedIn], ([visible, loggedIn]) => {
  if (!loggedIn) {
    overview.value = null;
    rebates.value = [];
    rebatesTotal.value = 0;
    rebatesLoaded.value = false;
    withdrawals.value = [];
    withdrawalsTotal.value = 0;
    withdrawalsLoaded.value = false;
    overviewRequest?.abort();
    rebatesRequest?.abort();
    withdrawalsRequest?.abort();
    return;
  }
  if (!visible) return;
  void loadOverview();
  if (activeTab.value === "rebates") void loadRebates();
  else if (activeTab.value === "withdrawals") void loadWithdrawals();
}, { immediate: true });

watch(activeTab, tab => {
  if (!props.visible || !isLoggedIn.value) return;
  if (tab === "rebates" && !rebatesLoaded.value) void loadRebates();
  if (tab === "withdrawals" && !withdrawalsLoaded.value) void loadWithdrawals();
});

onBeforeUnmount(() => {
  overviewRequest?.abort();
  rebatesRequest?.abort();
  withdrawalsRequest?.abort();
});
</script>

<style lang="scss" scoped>
.affiliatePanel {
  display: grid;
  gap: 16px;
  min-width: 0;

  .emptyStateCard {
    display: grid;
    justify-items: center;
    gap: 12px;
    padding: 36px 24px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);
    text-align: center;

    .emptyIcon {
      display: grid;
      place-items: center;
      width: 52px;
      height: 52px;
      border-radius: 50%;
      background: var(--el-color-primary-light-9);
      color: var(--el-color-primary);
    }

    h3 {
      margin: 0;
      font-size: 16px;
    }

    p {
      margin: 0;
      max-width: 440px;
      color: var(--el-text-color-secondary);
      font-size: 13px;
      line-height: 1.6;
    }
  }

  .affiliateContent {
    display: grid;
    gap: 16px;
    min-width: 0;

    .inviteCodeCard {
      display: grid;
      gap: 12px;
      padding: 18px;
      border: 1px solid var(--el-border-color-light);
      border-radius: var(--ui-radius-large);
      background: var(--el-fill-color-extra-light);

      .inviteCardHeader {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;

        .inviteTitleGroup {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;

          h3 {
            margin: 0;
            font-size: 15px;
          }
        }
      }

      .inviteCodeRow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 16px;
        border: 1px dashed var(--el-border-color);
        border-radius: var(--el-border-radius-base);
        background: var(--el-bg-color);

        .inviteCodeValue {
          font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          font-size: 22px;
          font-weight: 700;
          letter-spacing: 0.08em;
          color: var(--el-text-color-primary);
          word-break: break-all;
        }
      }

      .inviteHint {
        margin: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
        line-height: 1.5;
      }
    }

    .summaryGrid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 12px;

      .summaryCard {
        display: grid;
        gap: 8px;
        align-content: start;
        padding: 16px 18px;
        border: 1px solid var(--el-border-color-light);
        border-radius: var(--ui-radius-large);
        background: var(--el-fill-color-extra-light);

        &.primaryCard {
          grid-column: span 2;

          @media (max-width: 720px) {
            grid-column: span 1;
          }
        }

        .summaryLabel {
          display: flex;
          align-items: center;
          justify-content: space-between;
          color: var(--el-text-color-secondary);
          font-size: 13px;
        }

        strong {
          font-size: 24px;
          font-variant-numeric: tabular-nums;

          &.primaryAmount {
            color: var(--el-color-primary);
          }

          &.warningAmount {
            color: var(--el-color-warning);
          }
        }

        .summaryNote {
          margin: 0;
          color: var(--el-text-color-secondary);
          font-size: 12px;
          line-height: 1.45;
        }

        .summaryActions {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px;
          margin-top: 4px;

          .actionButtonWrap {
            display: inline-flex;
          }

          .el-button + .el-button {
            margin-left: 0;
          }
        }

        .teamMemberTip {
          margin: 2px 0 0;
          color: var(--el-color-warning);
          font-size: 12px;
        }
      }
    }

    .recordsCard {
      display: grid;
      gap: 14px;
      padding: 18px;
      border: 1px solid var(--el-border-color-light);
      border-radius: var(--ui-radius-large);
      background: var(--el-fill-color-extra-light);
      min-width: 0;

      .recordsHeader {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        min-width: 0;

        .recordsTabs {
          max-width: 100%;
          overflow-x: auto;
        }
      }

      .tableWrap {
        display: grid;
        gap: 12px;
        min-width: 0;

        .userCell, .statusCell, .timeCell {
          display: grid;
          gap: 2px;
          justify-items: start;
        }

        .subText {
          color: var(--el-text-color-secondary);
          font-size: 12px;
          line-height: 1.4;
          word-break: break-word;
        }

        .amountText {
          font-variant-numeric: tabular-nums;
          font-weight: 500;

          &.positiveAmount {
            color: var(--el-color-success);
          }
        }

        .tablePagination {
          display: flex;
          justify-content: flex-end;
          margin-top: 12px;
        }
      }
    }
  }

  .manualCopyBody {
    display: grid;
    gap: 10px;

    .manualCopyHint {
      margin: 0;
      color: var(--el-text-color-secondary);
      font-size: 13px;
    }
  }
}
</style>
