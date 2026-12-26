<template>
  <el-dialog
    v-model="visible"
    title="转入 WauleFlow 余额"
    width="min(460px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <div class="transferDialogBody">
      <el-alert
        title="转入后将自动实时到账您的个人可用余额，仅可转出已解冻的可提现金额。"
        type="info"
        :closable="false"
        showIcon />
      <div class="availableRow">
        <span class="availableLabel">当前可转入金额</span>
        <strong class="availableValue">{{ formatBalanceMoney(availableQuota) }}</strong>
      </div>
      <el-form labelPosition="top" :disabled="submitting" @submit.prevent="submitTransfer">
        <el-form-item label="转入金额（元）" :error="amountError">
          <div class="amountInputRow">
            <el-input
              v-model="amountText"
              dir="ltr"
              inputmode="decimal"
              placeholder="留空则全部转入，或输入具体金额"
              aria-label="转入金额" />
            <el-button :disabled="submitting || availableQuota <= 0" @click="fillAll">全部转入</el-button>
          </div>
        </el-form-item>
      </el-form>
    </div>
    <template #footer>
      <div class="dialogFooter">
        <el-button :disabled="submitting" @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" :disabled="!canSubmit" @click="submitTransfer">
          确认转入余额
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import type { AffiliateTransferResult } from "@wauleflow/server/channel";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";

const props = defineProps<{
  availableQuota: number;
}>();

const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{
  transferred: [result: AffiliateTransferResult];
}>();

const amountText = ref("");
const submitting = ref(false);
const amountPattern = /^\d+(?:\.\d{1,2})?$/;

function floorToCents(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.floor((value + 1e-9) * 100) / 100;
}

watch(visible, open => {
  if (open) {
    // 留空默认向网关传 {} 精确全额转出（含 2 位小数后的零头，避免四舍五入超额）。
    amountText.value = "";
  }
});

const parsedAmount = computed<number | undefined>(() => {
  const trimmed = amountText.value.trim();
  if (!trimmed) return undefined;
  if (!amountPattern.test(trimmed)) return Number.NaN;
  return Number(trimmed);
});

const amountError = computed(() => {
  if (props.availableQuota <= 0) return translate("当前暂无可转入的返利金额");
  const trimmed = amountText.value.trim();
  if (!trimmed) return "";
  if (!amountPattern.test(trimmed)) return translate("请输入有效金额，最多保留两位小数");
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return translate("转入金额必须大于 0");
  if (value > props.availableQuota + 1e-6) return translate("转入金额不能超过当前可提现金额");
  return "";
});

const canSubmit = computed(() => !submitting.value && props.availableQuota > 0 && !amountError.value);

function fillAll() {
  if (props.availableQuota <= 0) return;
  // 清空输入框即走精确全额转出（含分以下零头）；若用户仅想填入整数分，也避免向上进位超额。
  const floored = floorToCents(props.availableQuota);
  amountText.value = Math.abs(floored - props.availableQuota) < 1e-9 && floored > 0
    ? floored.toFixed(2)
    : "";
}

async function submitTransfer() {
  if (!canSubmit.value) return;
  submitting.value = true;
  try {
    const amount = parsedAmount.value;
    const result = await http<AffiliateTransferResult>({
      method: "POST",
      url: "/api/channel/affiliate/transfer",
      data: amount !== undefined && Number.isFinite(amount) ? { amount } : {},
    });
    ElMessage.success(t`已成功转入 ${formatBalanceMoney(result.transferredQuota)} 到账户余额`);
    visible.value = false;
    emit("transferred", result);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("转入余额失败"));
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.transferDialogBody {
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
