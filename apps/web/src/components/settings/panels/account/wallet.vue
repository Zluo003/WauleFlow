<template>
  <section class="walletPanel" aria-label="钱包与充值" :aria-busy="loading">
    <el-alert
      v-if="isTeamMember || (checkoutInfo && !checkoutInfo.rechargeAllowed)"
      :title="blockedHint"
      type="warning"
      :closable="false"
      showIcon />

    <template v-else>
      <section class="balanceCard" aria-label="余额概览">
        <div class="balanceHeader">
          <div class="balanceTitle">
            <span>{{ isTeamOwner ? "团队总池可用余额" : "账户可用余额" }}</span>
            <el-tag v-if="isTeamOwner" size="small" type="success" effect="light">充入主账号总池</el-tag>
          </div>
          <el-button size="small" :icon="IconReceipt" @click="ordersVisible = true">充值记录</el-button>
        </div>
        <div class="balanceValues">
          <strong class="balanceAmount">{{ formatMoney(displayBalance) }}</strong>
          <span v-if="effectiveFrozenBalance > 0" class="frozenHint">
            在途任务冻结：{{ formatMoney(effectiveFrozenBalance) }}
          </span>
        </div>
      </section>

      <redeemCodePanel @redeemed="handleRedeemed" />

      <section class="rechargeSection" aria-labelledby="rechargeTitle">
        <div class="sectionHeading">
          <h3 id="rechargeTitle">{{ isTeamOwner ? "团队总池在线充值" : "账户余额充值" }}</h3>
          <el-button text size="small" :icon="IconRefresh" :loading="checkoutLoading" @click="loadCheckoutInfo">刷新渠道</el-button>
        </div>

        <el-alert v-if="checkoutError" :title="checkoutError" type="error" :closable="false" showIcon>
          <el-button size="small" @click="loadCheckoutInfo">重试</el-button>
        </el-alert>

        <div v-else-if="!checkoutLoading && !availableMethods.length" class="emptyMethods">
          <el-alert
            title="管理员暂未开启在线支付渠道，您可使用上方余额兑换码或联系管理员开通。"
            type="info"
            :closable="false"
            showIcon />
        </div>

        <template v-else>
          <div v-loading="checkoutLoading" class="checkoutBody">
            <div class="fieldBlock">
              <span class="fieldLabel">选择支付方式</span>
              <div class="methodsGrid" role="radiogroup" aria-label="支付方式">
                <button
                  v-for="method in availableMethods"
                  :key="method.type"
                  class="methodCard"
                  type="button"
                  :class="{ selected: selectedPaymentType === method.type }"
                  :aria-pressed="selectedPaymentType === method.type"
                  :disabled="mutationBusy"
                  @click="selectedPaymentType = method.type">
                  <div class="methodTop">
                    <strong>{{ method.label }}</strong>
                    <el-tag size="small" effect="plain">{{ (method.currency || "CNY").toUpperCase() }}</el-tag>
                  </div>
                  <div class="methodMeta">
                    <span>{{ interactionLabel(method.interactionMode) }}</span>
                    <span v-if="method.feeRate && method.feeRate > 0">手续费 {{ formatPercent(method.feeRate) }}</span>
                  </div>
                </button>
              </div>
            </div>

            <div class="fieldBlock">
              <span class="fieldLabel">充值金额（{{ activeCurrency }}）</span>
              <div v-if="presetAmounts.length" class="presetGrid" role="group" aria-label="快捷充值金额">
                <button
                  v-for="preset in presetAmounts"
                  :key="preset"
                  class="presetButton"
                  type="button"
                  :class="{ selected: amount === preset }"
                  :disabled="mutationBusy"
                  @click="amount = preset">
                  <strong>{{ formatCurrency(preset, activeCurrency) }}</strong>
                </button>
              </div>
              <div class="customAmountRow">
                <el-input-number
                  v-model="amount"
                  :min="minAmount"
                  :max="maxAmount ?? Infinity"
                  :precision="2"
                  :step="0.01"
                  :controls="false"
                  :disabled="mutationBusy"
                  placeholder="输入自定义充值金额" />
                <span class="limitText">
                  <template v-if="maxAmount !== undefined">
                    单笔限额：{{ formatCurrency(minAmount, activeCurrency) }} – {{ formatCurrency(maxAmount, activeCurrency) }}
                  </template>
                  <template v-else>
                    单笔最低：{{ formatCurrency(minAmount, activeCurrency) }}（不限上限）
                  </template>
                </span>
              </div>
            </div>

            <div v-if="checkoutInfo?.rechargeBonusNotice || bonusTiers.length" class="bonusInfoCard">
              <div class="bonusTitle"><icon-gift :size="16" aria-hidden="true" /><span>满额赠金 / 优惠说明</span></div>
              <p v-if="checkoutInfo?.rechargeBonusNotice" class="bonusNotice">{{ checkoutInfo.rechargeBonusNotice }}</p>
              <div v-if="bonusTiers.length" class="tierList">
                <span
                  v-for="(tier, index) in bonusTiers"
                  :key="index"
                  class="tierChip"
                  :class="{ active: matchedTierIndex === index }">
                  满 {{ formatCurrency(tier.minAmount, activeCurrency) }}
                  <template v-if="tier.bonusAmount"> 赠 {{ formatCurrency(tier.bonusAmount, activeCurrency) }}</template>
                  <template v-else-if="tier.bonusRate"> 赠 {{ formatPercent(tier.bonusRate) }}</template>
                  <template v-else-if="tier.discountRate"> 享 {{ formatPercent(tier.discountRate) }} 优惠</template>
                </span>
              </div>
            </div>

            <div v-if="hasAgreement" class="agreementActions">
              <el-checkbox v-model="agreementAccepted" :disabled="mutationBusy || checkoutLoading">我已阅读并同意</el-checkbox>
              <el-button link type="primary" @click="agreementVisible = true">《充值服务协议》</el-button>
            </div>

            <div v-if="checkoutInfo?.helpText" class="helpHint">
              <p>{{ checkoutInfo.helpText }}</p>
            </div>

            <div class="payBar">
              <div class="paySummary">
                <span>应付金额：</span>
                <strong>{{ amountValid ? formatCurrency(payableAmount, activeCurrency) : "—" }}</strong>
                <span v-if="activeFeeRate > 0 && amountValid" class="feeDetail">（含手续费 {{ formatPercent(activeFeeRate) }}）</span>
              </div>
              <el-button type="primary" :loading="paying" :disabled="!canSubmitPayment" @click="createPayment">
                {{ amountValid ? `立即充值 ${formatCurrency(payableAmount, activeCurrency)}` : "立即充值" }}
              </el-button>
            </div>
            <el-alert v-if="paymentError" :title="paymentError" type="error" :closable="false" showIcon />
          </div>
        </template>
      </section>
    </template>

    <el-dialog v-model="agreementVisible" title="充值服务协议" width="min(720px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose>
      <div class="agreementContent" v-html="agreementHtml" />
      <template #footer><el-button @click="agreementVisible = false">关闭</el-button></template>
    </el-dialog>

    <el-dialog v-model="ordersVisible" title="充值记录" width="min(960px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose>
      <div class="ordersSection" :aria-busy="ordersLoading">
        <el-alert v-if="ordersError" :title="ordersError" type="error" :closable="false" showIcon>
          <el-button size="small" @click="loadOrders()">重试</el-button>
        </el-alert>
        <div v-loading="ordersLoading" class="ordersList">
          <el-table :data="orders" rowKey="id" emptyText="暂无充值记录" maxHeight="min(460px, calc(100dvh - 260px))">
            <el-table-column label="订单号" minWidth="210">
              <template #default="{ row }">
                <div class="orderIdentity">
                  <strong>{{ row.name || "余额充值" }}</strong>
                  <span>{{ row.orderNumber || row.orderId }}</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="支付方式" minWidth="120">
              <template #default="{ row }">{{ row.paymentMethod || row.paymentType || "—" }}</template>
            </el-table-column>
            <el-table-column label="充值金额" width="120">
              <template #default="{ row }"><span class="numText">{{ formatMoney(row.amount) }}</span></template>
            </el-table-column>
            <el-table-column label="状态" width="100">
              <template #default="{ row }">
                <el-tag :type="orderStatusType(row.status)" size="small">{{ orderStatusLabel(row.status) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="创建 / 支付时间" minWidth="170">
              <template #default="{ row }">
                <div class="orderFields">
                  <time>{{ formatTime(row.createdAt) }}</time>
                  <time v-if="row.paidAt">{{ formatTime(row.paidAt) }}</time>
                </div>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <el-pagination
          v-if="!ordersError"
          class="ordersPagination"
          :currentPage="page"
          :pageSize="pageSize"
          :pageSizes="[10, 20, 50]"
          :total="total"
          :disabled="ordersLoading"
          :pagerCount="5"
          layout="total, sizes, prev, pager, next"
          size="small"
          @update:currentPage="changePage"
          @update:pageSize="changePageSize" />
      </div>
      <template #footer>
        <el-button @click="ordersVisible = false">关闭</el-button>
        <el-button type="primary" :loading="ordersLoading" @click="loadOrders()">刷新</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="paymentVisible" title="完成支付" width="min(420px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose>
      <div v-if="activePayment" class="paymentDialog">
        <p class="paymentAmount">{{ formatCurrency(activePayment.amount, activePayment.currency || activeCurrency) }}</p>

        <template v-if="activePayment.qrCodeImage && !qrImageError">
          <img class="paymentQr" :src="activePayment.qrCodeImage" alt="支付二维码" referrerpolicy="no-referrer" @error="qrImageError = true" />
          <p class="paymentHint">请使用对应支付应用扫描二维码完成支付</p>
        </template>
        <template v-else-if="activePayment.qrCode">
          <div class="qrBox">
            <q-r-code :value="activePayment.qrCode" :size="196" type="svg" color="#000000" bgColor="#ffffff" borderless role="img" aria-label="支付二维码" />
          </div>
          <p class="paymentHint">请使用对应支付应用扫描二维码完成支付</p>
        </template>
        <template v-else-if="activePayment.payUrl">
          <el-alert title="已在系统浏览器打开收银台页面，完成支付后将自动同步余额。" type="info" :closable="false" showIcon />
        </template>

        <el-button v-if="activePayment.payUrl" type="primary" plain :icon="IconExternalLink" @click="openExternalPay(activePayment.payUrl)">
          在浏览器中打开收银台
        </el-button>
        <p class="paymentOrder">订单号：{{ activePayment.outTradeNo || activePayment.orderNumber || activePayment.orderId }}</p>
        <el-alert v-if="paymentNotice" :title="paymentNotice" :type="paymentConfirmed ? 'success' : 'info'" :closable="false" showIcon />
        <el-alert v-if="checkError" :title="checkError" type="error" :closable="false" showIcon />
      </div>
      <template #footer>
        <el-button @click="paymentVisible = false">关闭</el-button>
        <el-button type="primary" :loading="checking" :disabled="!activePayment || paymentConfirmed" @click="verifyPaymentManually">
          我已支付，立即核验
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { QRCode } from "tdesign-vue-next";
import { IconExternalLink, IconGift, IconReceipt, IconRefresh } from "@tabler/icons-vue";
import { Marked } from "marked";
import DOMPurify from "dompurify";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import {
  effectiveBalance,
  effectiveFrozenBalance,
  isLoggedIn,
  isTeamMember,
  isTeamOwner,
  rechargeAllowed,
  refreshAccountSession,
  type CheckoutInfo,
  type CreateOrderResult,
  type OrderStatusResult,
  type WalletOrderItem,
  type WalletOrdersPage,
} from "@/stores/accountSession";
import redeemCodePanel from "./redeemCodePanel.vue";

const props = defineProps<{ visible: boolean; balance?: number }>();
const emit = defineEmits<{ balanceChanged: [] }>();
const loading = defineModel<boolean>("loading", { default: false });

const checkoutInfo = ref<CheckoutInfo>();
const checkoutLoading = ref(false);
const checkoutError = ref("");
const selectedPaymentType = ref("");
const amount = ref<number | undefined>(50);
const agreementAccepted = ref(false);
const agreementVisible = ref(false);
const paying = ref(false);
const paymentError = ref("");
const activePayment = ref<CreateOrderResult>();
const paymentVisible = ref(false);
const paymentNotice = ref("");
const paymentConfirmed = ref(false);
const checking = ref(false);
const checkError = ref("");
const qrImageError = ref(false);

const ordersVisible = ref(false);
const ordersLoading = ref(false);
const ordersError = ref("");
const orders = ref<WalletOrderItem[]>([]);
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);

const displayBalance = computed(() => (typeof props.balance === "number" && Number.isFinite(props.balance) ? props.balance : effectiveBalance.value));
const blockedHint = computed(() => {
  if (isTeamMember.value || checkoutInfo.value?.rechargeBlockedReason === "TEAM_MEMBER_RECHARGE_DISABLED") {
    return translate("团队成员暂不支持个人充值与兑换码操作，如需增加额度请联系团队主账号划拨。");
  }
  return checkoutInfo.value?.rechargeBlockedReason || translate("当前账户暂不支持在线充值。");
});
const availableMethods = computed(() => (checkoutInfo.value?.methods ?? []).filter(item => item.enabled !== false));
const selectedMethod = computed(() => availableMethods.value.find(item => item.type === selectedPaymentType.value) ?? availableMethods.value[0]);
const activeCurrency = computed(() => (selectedMethod.value?.currency || "CNY").toUpperCase());
const activeFeeRate = computed(() => selectedMethod.value?.feeRate ?? checkoutInfo.value?.rechargeFeeRate ?? 0);
const minAmount = computed(() => {
  const candidates = [checkoutInfo.value?.globalMin, selectedMethod.value?.minAmount].filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  return candidates.length ? Math.max(...candidates) : 0.01;
});
const maxAmount = computed<number | undefined>(() => {
  const candidates = [checkoutInfo.value?.globalMax, selectedMethod.value?.maxAmount].filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  return candidates.length ? Math.min(...candidates) : undefined;
});
const presetAmounts = computed(() => {
  const presets = checkoutInfo.value?.presetAmounts?.length ? checkoutInfo.value.presetAmounts : [10, 50, 100, 500];
  return presets.filter(val => Number.isFinite(val) && val >= minAmount.value && (maxAmount.value === undefined || val <= maxAmount.value));
});
const bonusTiers = computed(() => checkoutInfo.value?.rechargeBonusTiers ?? []);
const matchedTierIndex = computed(() => {
  if (typeof amount.value !== "number" || !Number.isFinite(amount.value)) return -1;
  let best = -1;
  bonusTiers.value.forEach((tier, index) => {
    if (amount.value! >= tier.minAmount) best = index;
  });
  return best;
});
const hasAgreement = computed(() => !!checkoutInfo.value?.agreementMarkdown?.trim());
const markdown = new Marked({ renderer: { html: () => "" } });
const agreementHtml = computed(() => DOMPurify.sanitize(markdown.parse(checkoutInfo.value?.agreementMarkdown ?? "", { async: false }), {
  ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "ul", "ol", "li", "h1", "h2", "h3", "h4", "blockquote", "pre", "code", "table", "thead", "tbody", "tr", "th", "td", "a", "hr"],
  ALLOWED_ATTR: ["href", "title"],
}));
const amountValid = computed(() => typeof amount.value === "number" && Number.isFinite(amount.value)
  && amount.value >= minAmount.value && (maxAmount.value === undefined || amount.value <= maxAmount.value));
const payableAmount = computed(() => {
  const base = amount.value ?? 0;
  return activeFeeRate.value > 0 ? Number((base * (1 + activeFeeRate.value)).toFixed(2)) : Number(base.toFixed(2));
});
const mutationBusy = computed(() => paying.value || checking.value);
const canSubmitPayment = computed(() => rechargeAllowed.value && !!selectedMethod.value && amountValid.value
  && (!hasAgreement.value || agreementAccepted.value) && !mutationBusy.value && !checkoutLoading.value);

const percentFormat = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

let checkoutController: AbortController | undefined;
let ordersController: AbortController | undefined;
let statusController: AbortController | undefined;
let pollTimer: ReturnType<typeof setTimeout> | undefined;

function formatMoney(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? formatBalanceMoney(value) : "—";
}

function formatCurrency(value: number, _currency?: string) {
  return formatBalanceMoney(value);
}

function formatPercent(value: number) {
  return percentFormat.format(value);
}

function formatTime(value?: number | null) {
  return value ? timeFormat.format(value) : "";
}

function interactionLabel(mode: string) {
  if (mode === "qrcode") return translate("弹窗扫码支付");
  if (mode === "stripe_hosted") return translate("浏览器安全收银台");
  return translate("浏览器跳转支付");
}

function orderStatusLabel(status: string | number) {
  const normalized = String(status).toUpperCase();
  if (normalized === "COMPLETED" || normalized === "PAID" || normalized === "2") return translate("已支付");
  if (normalized === "PENDING" || normalized === "0" || normalized === "1") return translate("待支付");
  if (normalized === "EXPIRED" || normalized === "6") return translate("已过期");
  if (normalized === "CANCELLED" || normalized === "4") return translate("已取消");
  if (normalized === "REFUNDED" || normalized === "5") return translate("已退款");
  if (normalized === "FAILED" || normalized === "3" || normalized === "-1") return translate("失败");
  return String(status);
}

function orderStatusType(status: string | number) {
  const normalized = String(status).toUpperCase();
  if (normalized === "COMPLETED" || normalized === "PAID" || normalized === "2") return "success";
  if (normalized === "PENDING" || normalized === "0" || normalized === "1") return "warning";
  if (normalized === "FAILED" || normalized === "3" || normalized === "-1") return "danger";
  return "info";
}

function openExternalPay(url: string) {
  // Electrobun 原生主进程会拦截 window.open 并经 Utils.openExternal 拉起系统默认浏览器
  window.open(url, "_blank", "noopener,noreferrer");
}

async function loadCheckoutInfo() {
  checkoutController?.abort();
  if (!props.visible || !isLoggedIn.value || isTeamMember.value) return;
  const request = new AbortController();
  checkoutController = request;
  checkoutLoading.value = true;
  checkoutError.value = "";
  try {
    const result = await http<CheckoutInfo>({
      method: "GET",
      url: "/api/channel/wallet/checkoutInfo",
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    checkoutInfo.value = result;
    const enabledMethods = (result.methods ?? []).filter(item => item.enabled !== false);
    if (!enabledMethods.some(item => item.type === selectedPaymentType.value)) {
      selectedPaymentType.value = enabledMethods[0]?.type ?? "";
    }
    if (typeof amount.value !== "number" || amount.value < minAmount.value || (maxAmount.value !== undefined && amount.value > maxAmount.value)) {
      amount.value = presetAmounts.value[0] ?? minAmount.value;
    }
  } catch (error) {
    if (!request.signal.aborted) checkoutError.value = error instanceof Error ? error.message : translate("获取支付渠道配置失败");
  } finally {
    if (checkoutController === request) checkoutLoading.value = false;
  }
}

async function createPayment() {
  if (!canSubmitPayment.value || !selectedMethod.value || typeof amount.value !== "number") return;
  paying.value = true;
  paymentError.value = "";
  try {
    const result = await http<CreateOrderResult>({
      method: "POST",
      url: "/api/channel/wallet/createOrder",
      data: {
        amount: Number(amount.value.toFixed(2)),
        paymentType: selectedMethod.value.type,
      },
    });
    activePayment.value = result;
    paymentConfirmed.value = false;
    paymentNotice.value = translate("订单已创建，等待支付结果确认…");
    checkError.value = "";
    qrImageError.value = false;
    paymentVisible.value = true;
    if (!result.qrCode && !result.qrCodeImage && result.payUrl) {
      openExternalPay(result.payUrl);
    }
    schedulePoll();
  } catch (error) {
    paymentError.value = error instanceof Error ? error.message : translate("创建支付订单失败");
  } finally {
    paying.value = false;
  }
}

function schedulePoll() {
  clearTimeout(pollTimer);
  if (!props.visible || !paymentVisible.value || !activePayment.value || paymentConfirmed.value || document.hidden) return;
  pollTimer = setTimeout(() => { void pollOrderStatus(true); }, 3000);
}

async function finalizePaymentSuccess() {
  paymentConfirmed.value = true;
  paymentNotice.value = translate("支付成功，余额已更新");
  clearTimeout(pollTimer);
  await refreshAccountSession();
  emit("balanceChanged");
  if (ordersVisible.value) void loadOrders(true);
}

async function pollOrderStatus(automatic = false) {
  const current = activePayment.value;
  if (!current || paymentConfirmed.value || checking.value) return;
  clearTimeout(pollTimer);
  statusController?.abort();
  const request = new AbortController();
  statusController = request;
  checking.value = true;
  checkError.value = "";
  let shouldContinue = false;
  try {
    const result = await http<OrderStatusResult>({
      method: "GET",
      url: "/api/channel/wallet/orderStatus",
      params: {
        ...(current.orderId !== undefined ? { orderId: String(current.orderId) } : {}),
        ...(current.outTradeNo ? { outTradeNo: current.outTradeNo } : {}),
      },
      signal: request.signal,
    });
    if (request.signal.aborted || activePayment.value?.orderId !== current.orderId) return;
    const status = String(result.status).toUpperCase();
    if (result.paid === true || status === "COMPLETED" || status === "PAID" || status === "2") {
      await finalizePaymentSuccess();
      return;
    }
    if (status === "PENDING" || status === "0" || status === "1") {
      shouldContinue = true;
      if (!automatic) paymentNotice.value = translate("订单仍在等待支付完成，请稍候…");
      return;
    }
    paymentNotice.value = result.message || orderStatusLabel(status);
  } catch (error) {
    if (!request.signal.aborted) checkError.value = error instanceof Error ? error.message : translate("查询支付状态失败");
  } finally {
    if (statusController === request) {
      checking.value = false;
      if (shouldContinue && paymentVisible.value && !paymentConfirmed.value) schedulePoll();
    }
  }
}

async function verifyPaymentManually() {
  const current = activePayment.value;
  if (!current || paymentConfirmed.value || checking.value) return;
  clearTimeout(pollTimer);
  checking.value = true;
  checkError.value = "";
  try {
    const result = await http<OrderStatusResult>({
      method: "POST",
      url: "/api/channel/wallet/verifyOrder",
      data: { outTradeNo: current.outTradeNo || current.orderNumber || String(current.orderId) },
    });
    const status = String(result.status).toUpperCase();
    if (result.paid === true || status === "COMPLETED" || status === "PAID" || status === "2") {
      await finalizePaymentSuccess();
      ElMessage.success(translate("支付已确认到账"));
      return;
    }
    paymentNotice.value = result.message || translate("暂未查询到到账记录，请稍后重试或继续等待自动同步");
    schedulePoll();
  } catch (error) {
    checkError.value = error instanceof Error ? error.message : translate("核验订单失败");
  } finally {
    checking.value = false;
  }
}

async function loadOrders(force = false) {
  ordersController?.abort();
  if (!props.visible || (!ordersVisible.value && !force) || !isLoggedIn.value || isTeamMember.value) return;
  const request = new AbortController();
  ordersController = request;
  ordersLoading.value = true;
  ordersError.value = "";
  try {
    const result = await http<WalletOrdersPage>({
      method: "GET",
      url: "/api/channel/wallet/getOrders",
      params: { page: page.value, limit: pageSize.value },
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    orders.value = result?.list ?? [];
    total.value = result?.total ?? orders.value.length;
  } catch (error) {
    if (!request.signal.aborted) ordersError.value = error instanceof Error ? error.message : translate("加载充值记录失败");
  } finally {
    if (ordersController === request) ordersLoading.value = false;
  }
}

function changePage(value: number) {
  page.value = value;
  void loadOrders();
}

function changePageSize(value: number) {
  pageSize.value = value;
  page.value = 1;
  void loadOrders();
}

async function handleRedeemed() {
  emit("balanceChanged");
  if (ordersVisible.value) void loadOrders(true);
}

function handleVisibilityOrFocus() {
  if (document.hidden || !paymentVisible.value || !activePayment.value || paymentConfirmed.value) return;
  void pollOrderStatus(true);
}

function handleProtocolPaymentResult(event: WindowEventMap["wauleflow:payment-result"]) {
  const orderId = event.detail?.order_id;
  if (paymentVisible.value && activePayment.value && (!orderId || orderId === activePayment.value.orderId)) {
    void verifyPaymentManually();
  } else {
    void refreshAccountSession().then(() => emit("balanceChanged"));
  }
}

async function refresh() {
  await Promise.all([loadCheckoutInfo(), ordersVisible.value ? loadOrders() : Promise.resolve()]);
}

watch([checkoutLoading, ordersLoading, paying, checking], values => {
  loading.value = values.some(Boolean);
}, { flush: "sync" });

watch(paymentVisible, open => {
  if (open) {
    schedulePoll();
    return;
  }
  clearTimeout(pollTimer);
  statusController?.abort();
  activePayment.value = undefined;
  paymentConfirmed.value = false;
  paymentNotice.value = "";
  checkError.value = "";
});

watch(ordersVisible, open => {
  if (open) void loadOrders();
});

watch([() => props.visible, isLoggedIn, isTeamMember], ([visible, loggedIn, member]) => {
  if (visible && loggedIn && !member) void loadCheckoutInfo();
}, { immediate: true });

onMounted(() => {
  document.addEventListener("visibilitychange", handleVisibilityOrFocus);
  window.addEventListener("focus", handleVisibilityOrFocus);
  window.addEventListener("wauleflow:payment-result", handleProtocolPaymentResult);
});

onBeforeUnmount(() => {
  clearTimeout(pollTimer);
  checkoutController?.abort();
  ordersController?.abort();
  statusController?.abort();
  document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
  window.removeEventListener("focus", handleVisibilityOrFocus);
  window.removeEventListener("wauleflow:payment-result", handleProtocolPaymentResult);
});

defineExpose({ refresh });
</script>

<style lang="scss" scoped>
.walletPanel {
  display: grid;
  gap: 16px;
  min-width: 0;

  .balanceCard {
    display: grid;
    gap: 10px;
    padding: 18px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    .balanceHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;

      .balanceTitle {
        display: flex;
        align-items: center;
        gap: 8px;
        color: var(--el-text-color-secondary);
        font-size: 13px;
      }
    }

    .balanceValues {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 8px 16px;

      .balanceAmount {
        font-size: 28px;
        font-variant-numeric: tabular-nums;
      }

      .frozenHint {
        color: var(--el-color-warning);
        font-size: 12px;
        font-variant-numeric: tabular-nums;
      }
    }
  }

  .rechargeSection {
    display: grid;
    gap: 14px;
    padding: 18px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    .sectionHeading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;

      h3 {
        margin: 0;
        font-size: 15px;
      }
    }

    .checkoutBody {
      display: grid;
      gap: 16px;
    }

    .fieldBlock {
      display: grid;
      gap: 10px;

      .fieldLabel {
        color: var(--el-text-color-secondary);
        font-size: 13px;
      }
    }

    .methodsGrid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
      gap: 10px;

      .methodCard {
        display: grid;
        gap: 6px;
        padding: 12px;
        border: 1px solid var(--el-border-color);
        border-radius: var(--ui-radius);
        background: var(--el-bg-color);
        color: var(--el-text-color-primary);
        text-align: start;
        cursor: pointer;
        transition: border-color 140ms ease, background-color 140ms ease;

        .methodTop {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 14px;
        }

        .methodMeta {
          display: flex;
          flex-wrap: wrap;
          gap: 4px 10px;
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }

        &:hover:not(:disabled) {
          border-color: var(--el-color-primary);
        }

        &.selected {
          border-color: var(--el-color-primary);
          background: var(--el-color-primary-light-9);
        }
      }
    }

    .presetGrid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(110px, 1fr));
      gap: 8px;

      .presetButton {
        padding: 10px 12px;
        border: 1px solid var(--el-border-color);
        border-radius: var(--ui-radius);
        background: var(--el-bg-color);
        color: var(--el-text-color-primary);
        font-size: 14px;
        font-variant-numeric: tabular-nums;
        cursor: pointer;

        &:hover:not(:disabled) {
          border-color: var(--el-color-primary);
        }

        &.selected {
          border-color: var(--el-color-primary);
          background: var(--el-color-primary-light-9);
          color: var(--el-color-primary);
        }
      }
    }

    .customAmountRow {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;

      :deep(.el-input-number) {
        width: 220px;
      }

      .limitText {
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }
    }

    .bonusInfoCard {
      display: grid;
      gap: 8px;
      padding: 12px 14px;
      border-radius: var(--ui-radius);
      background: color-mix(in srgb, var(--el-color-success) 8%, var(--el-bg-color));

      .bonusTitle {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--el-color-success);
        font-size: 13px;
        font-weight: 600;
      }

      .bonusNotice {
        margin: 0;
        color: var(--el-text-color-regular);
        font-size: 12px;
        line-height: 1.5;
      }

      .tierList {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;

        .tierChip {
          padding: 4px 10px;
          border: 1px solid var(--el-border-color);
          border-radius: 999px;
          background: var(--el-bg-color);
          font-size: 12px;

          &.active {
            border-color: var(--el-color-success);
            color: var(--el-color-success);
            font-weight: 600;
          }
        }
      }
    }

    .agreementActions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .helpHint p {
      margin: 0;
      color: var(--el-text-color-secondary);
      font-size: 12px;
      line-height: 1.5;
    }

    .payBar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-top: 8px;
      border-top: 1px solid var(--el-border-color-lighter);

      .paySummary {
        font-size: 13px;
        color: var(--el-text-color-secondary);

        strong {
          color: var(--el-text-color-primary);
          font-size: 18px;
          font-variant-numeric: tabular-nums;
        }

        .feeDetail {
          margin-inline-start: 6px;
          font-size: 12px;
        }
      }
    }
  }
}

.agreementContent {
  max-height: 60dvh;
  overflow: auto;
  line-height: 1.7;
  font-size: 13px;
}

.ordersSection {
  display: grid;
  gap: 12px;

  .orderIdentity, .orderFields {
    display: grid;
    gap: 2px;

    span, time {
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  .numText {
    font-variant-numeric: tabular-nums;
  }

  .ordersPagination {
    justify-content: flex-end;
  }
}

.paymentDialog {
  display: grid;
  justify-items: center;
  gap: 12px;
  text-align: center;

  .paymentAmount {
    margin: 0;
    font-size: 26px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .paymentQr {
    width: 204px;
    height: 204px;
    object-fit: contain;
    border-radius: var(--ui-radius);
    background: #ffffff;
    padding: 6px;
  }

  .qrBox {
    padding: 8px;
    border-radius: var(--ui-radius);
    background: #ffffff;
  }

  .paymentHint, .paymentOrder {
    margin: 0;
    color: var(--el-text-color-secondary);
    font-size: 12px;
  }
}
</style>
