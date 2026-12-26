<template>
  <el-dialog
    v-model="visible"
    title="支付宝提现申请"
    width="min(480px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <div class="withdrawDialogBody">
      <el-alert
        :title="`最低提现门槛 ${formatBalanceMoney(minAmount)}，提交后由管理员线下转账至您的支付宝账户。`"
        type="info"
        :closable="false"
        showIcon />
      <div class="availableRow">
        <span class="availableLabel">当前可提现金额</span>
        <strong class="availableValue">{{ formatBalanceMoney(availableQuota) }}</strong>
      </div>
      <el-form labelPosition="top" :disabled="submitting" @submit.prevent="submitWithdraw">
        <el-form-item label="提现金额（元）" required :error="amountError">
          <div class="amountInputRow">
            <el-input
              v-model="amountText"
              dir="ltr"
              inputmode="decimal"
              :placeholder="`请输入提现金额（至少 ${minAmount.toFixed(2)} 元）`"
              aria-label="支付宝提现金额" />
            <el-button :disabled="submitting || maxWithdrawableAmount < minAmount" @click="fillAll">全部提现</el-button>
          </div>
        </el-form-item>
        <el-form-item label="支付宝账号" required :error="accountError">
          <el-input
            v-model="alipayAccount"
            dir="ltr"
            :maxlength="128"
            placeholder="请输入手机号或邮箱格式的支付宝账号"
            aria-label="支付宝账号" />
        </el-form-item>
        <el-form-item label="支付宝实名姓名" required :error="realNameError">
          <el-input
            v-model="alipayRealName"
            :maxlength="64"
            placeholder="请输入与支付宝账号一致的实名姓名"
            aria-label="支付宝实名姓名" />
        </el-form-item>
      </el-form>
    </div>
    <template #footer>
      <div class="dialogFooter">
        <el-button :disabled="submitting" @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" :disabled="!canSubmit" @click="submitWithdraw">
          提交提现申请
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import type { AffiliateWithdrawRequestResult } from "@wauleflow/server/channel";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";

const props = withDefaults(defineProps<{
  availableQuota: number;
  minAmount?: number;
}>(), {
  minAmount: 100,
});

const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{
  submitted: [result: AffiliateWithdrawRequestResult];
}>();

const amountText = ref("");
const alipayAccount = ref("");
const alipayRealName = ref("");
const touched = ref(false);
const submitting = ref(false);
const amountPattern = /^\d+(?:\.\d{1,2})?$/;

function floorToCents(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor((value + 1e-9) * 100) / 100;
}

const maxWithdrawableAmount = computed(() => floorToCents(props.availableQuota));

watch(visible, open => {
  if (open) {
    touched.value = false;
    amountText.value = maxWithdrawableAmount.value >= props.minAmount ? maxWithdrawableAmount.value.toFixed(2) : "";
  }
});

const amountError = computed(() => {
  if (maxWithdrawableAmount.value < props.minAmount) {
    return t`当前可提现金额不足 ${formatBalanceMoney(props.minAmount)}`;
  }
  const trimmed = amountText.value.trim();
  if (!trimmed) return touched.value ? translate("请输入提现金额") : "";
  if (!amountPattern.test(trimmed)) return translate("请输入有效金额，最多保留两位小数");
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < props.minAmount) {
    return t`支付宝提现最低金额为 ${formatBalanceMoney(props.minAmount)}`;
  }
  if (value > maxWithdrawableAmount.value + 1e-9) return translate("提现金额不能超过当前可提现金额");
  return "";
});

const accountError = computed(() => {
  const trimmed = alipayAccount.value.trim();
  if (!trimmed) return touched.value ? translate("请输入支付宝账号") : "";
  if (trimmed.length < 3 || trimmed.length > 128) return translate("支付宝账号长度应为 3 至 128 个字符");
  return "";
});

const realNameError = computed(() => {
  const trimmed = alipayRealName.value.trim();
  if (!trimmed) return touched.value ? translate("请输入支付宝实名姓名") : "";
  if (trimmed.length < 2 || trimmed.length > 64) return translate("支付宝实名姓名长度应为 2 至 64 个字符");
  return "";
});

const canSubmit = computed(() => {
  if (submitting.value || maxWithdrawableAmount.value < props.minAmount) return false;
  const trimmedAmount = amountText.value.trim();
  const trimmedAccount = alipayAccount.value.trim();
  const trimmedName = alipayRealName.value.trim();
  if (!trimmedAmount || !amountPattern.test(trimmedAmount)) return false;
  const value = Number(trimmedAmount);
  if (!Number.isFinite(value) || value < props.minAmount || value > maxWithdrawableAmount.value + 1e-9) return false;
  if (trimmedAccount.length < 3 || trimmedAccount.length > 128) return false;
  if (trimmedName.length < 2 || trimmedName.length > 64) return false;
  return true;
});

function fillAll() {
  if (maxWithdrawableAmount.value < props.minAmount) return;
  amountText.value = maxWithdrawableAmount.value.toFixed(2);
}

async function submitWithdraw() {
  touched.value = true;
  if (!canSubmit.value) return;
  submitting.value = true;
  try {
    const amount = Number(amountText.value.trim());
    const result = await http<AffiliateWithdrawRequestResult>({
      method: "POST",
      url: "/api/channel/affiliate/withdrawRequest",
      data: {
        amount,
        alipayAccount: alipayAccount.value.trim(),
        alipayRealName: alipayRealName.value.trim(),
      },
    });
    ElMessage.success(translate("提现申请已提交，请等待管理员转账"));
    visible.value = false;
    emit("submitted", result);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("提交提现申请失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.withdrawDialogBody {
  display: grid;
  gap: 14px;

  .availableRow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 14px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--el-border-radius-base);
    background: var(--el-fill-color-extra-light);

    .availableLabel {
      color: var(--el-text-color-secondary);
      font-size: 13px;
    }

    .availableValue {
      font-size: 18px;
      font-variant-numeric: tabular-nums;
      color: var(--el-color-primary);
    }
  }

  .amountInputRow {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
  }
}

.dialogFooter {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
