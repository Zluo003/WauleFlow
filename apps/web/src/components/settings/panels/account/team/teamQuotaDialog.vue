<template>
  <el-dialog
    v-model="visible"
    :title="member ? `调整额度 · ${member.username || member.email}` : '调整成员额度'"
    width="min(500px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <div v-if="member" class="teamQuotaBody">
      <el-segmented v-model="mode" :options="modeOptions" :disabled="submitting" block aria-label="额度调整方向" />

      <dl class="balanceSnapshot">
        <div>
          <dt>主账号总池可用</dt>
          <dd>{{ formatMoney(poolBalance) }}</dd>
        </div>
        <div>
          <dt>成员当前可用额度</dt>
          <dd class="primaryText">{{ formatMoney(member.availableBalance) }}</dd>
        </div>
        <div>
          <dt>成员在途冻结额度</dt>
          <dd :class="{ warningText: member.frozenBalance > 0 }">{{ formatMoney(member.frozenBalance) }}</dd>
        </div>
      </dl>

      <el-alert
        v-if="mode === 'reclaim' && member.frozenBalance > 0"
        :title="`该成员当前有 ${formatMoney(member.frozenBalance)} 正在异步任务冻结中，冻结部分不可扣减；本次最多可扣减未冻结可用余额 ${formatMoney(maxAmount)}。`"
        type="warning"
        :closable="false"
        showIcon />
      <el-alert
        v-if="maxAmount <= 0"
        :title="mode === 'allocate' ? '主账号总池暂无可划拨余额，请先充值后再分配。' : '该成员暂无未冻结的可用额度可扣减。'"
        type="info"
        :closable="false"
        showIcon />

      <el-form :id="formId" class="quotaForm" labelPosition="top" novalidate :disabled="submitting || maxAmount <= 0" @submit.prevent="submit">
        <el-form-item :label="mode === 'allocate' ? '本次增加金额（元）' : '本次扣减金额（元）'" :error="amountError">
          <div class="amountControls">
            <el-input
              v-model="amountInput"
              inputmode="decimal"
              autocomplete="off"
              clearable
              placeholder="输入整数或小数金额" />
            <div class="ratioButtons">
              <el-button v-for="ratio in ratios" :key="ratio.label" size="small" plain @click="applyRatio(ratio.value)">
                {{ ratio.label }}
              </el-button>
            </div>
          </div>
          <el-slider
            v-model="sliderAmount"
            class="amountSlider"
            :min="0"
            :max="sliderMax"
            :step="sliderStep"
            :disabled="submitting || maxAmount <= 0"
            :showTooltip="false" />
        </el-form-item>

        <div class="previewBar">
          <span>调整后成员可用额度：</span>
          <strong>{{ formatMoney(previewAvailableBalance) }}</strong>
          <span class="previewSeparator">·</span>
          <span>主账号总池余额：</span>
          <strong>{{ formatMoney(previewPoolBalance) }}</strong>
        </div>

        <el-form-item label="备注（选填）">
          <el-input v-model="note" :maxlength="200" placeholder="例如：补充本周期视频生成预算" />
        </el-form-item>
      </el-form>

      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
    </div>
    <template #footer>
      <el-button :disabled="submitting" @click="visible = false">取消</el-button>
      <el-button type="primary" nativeType="submit" :form="formId" :loading="submitting" :disabled="!ready">
        {{ mode === "allocate" ? "确认增加额度" : "确认扣减额度" }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import type { TeamMemberItem } from "@/stores/accountSession";

const props = defineProps<{ member?: TeamMemberItem; poolBalance: number }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ adjusted: [] }>();
const formId = useId();
const mode = ref<"allocate" | "reclaim">("allocate");
const modeOptions = [
  { label: "增加额度", value: "allocate" },
  { label: "扣减额度", value: "reclaim" },
];
const ratios = [
  { label: "25%", value: 0.25 },
  { label: "50%", value: 0.5 },
  { label: "全部", value: 1 },
];
const amountPattern = /^\d+(?:\.\d{1,2})?$/;
const partialAmountPattern = /^\d+\.$/;
const excessDecimalPattern = /^\d+\.\d{3,}$/;
const amountInput = ref("");
const note = ref("");
const submitting = ref(false);
const errorMessage = ref("");

// 严格直接使用后端 availableBalance（绝不做二次相减）
const maxAmount = computed(() => {
  if (!props.member) return 0;
  const raw = mode.value === "allocate" ? props.poolBalance : props.member.availableBalance;
  return Math.max(0, Math.floor((Number.isFinite(raw) ? raw : 0) * 100) / 100);
});
const sliderMax = computed(() => (maxAmount.value > 0 ? maxAmount.value : 1));
const sliderStep = computed(() => (maxAmount.value >= 100 ? 1 : 0.01));
const trimmedAmountInput = computed(() => amountInput.value.trim());
const parsedAmount = computed<number | undefined>(() => {
  const text = trimmedAmountInput.value;
  if (!text || !amountPattern.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
});
const amountError = computed(() => {
  const text = trimmedAmountInput.value;
  if (!text || partialAmountPattern.test(text)) return "";
  if (excessDecimalPattern.test(text)) return "最多支持 2 位小数";
  if (parsedAmount.value === undefined) return "请输入有效的整数或小数";
  if (parsedAmount.value <= 0) return "调整金额必须大于 0";
  if (parsedAmount.value > maxAmount.value) return `金额不能超过可用上限 ${formatMoney(maxAmount.value)}`;
  return "";
});
const validAmount = computed(() => (parsedAmount.value !== undefined ? Math.min(Math.max(0, parsedAmount.value), maxAmount.value) : 0));
const sliderAmount = computed({
  get: () => validAmount.value,
  set: (value: number) => {
    amountInput.value = formatEditableAmount(value);
  },
});
const previewAvailableBalance = computed(() => {
  const base = props.member?.availableBalance ?? 0;
  return mode.value === "allocate" ? base + validAmount.value : Math.max(0, base - validAmount.value);
});
const previewPoolBalance = computed(() => {
  const base = Number.isFinite(props.poolBalance) ? props.poolBalance : 0;
  return mode.value === "allocate" ? Math.max(0, base - validAmount.value) : base + validAmount.value;
});
const ready = computed(() => !!props.member && !submitting.value && maxAmount.value > 0
  && parsedAmount.value !== undefined && parsedAmount.value > 0 && parsedAmount.value <= maxAmount.value);

function formatMoney(value?: number) {
  return formatBalanceMoney(value);
}

function formatEditableAmount(value: number) {
  if (!Number.isFinite(value) || value <= 0) return "";
  return String(Math.round(value * 100) / 100);
}

function applyRatio(ratio: number) {
  amountInput.value = formatEditableAmount(Math.floor(maxAmount.value * ratio * 100) / 100);
}

watch([visible, () => props.member?.memberId], ([open]) => {
  if (!open) return;
  mode.value = "allocate";
  amountInput.value = "";
  note.value = "";
  errorMessage.value = "";
});

watch(mode, () => {
  amountInput.value = "";
  errorMessage.value = "";
});

async function submit() {
  if (!ready.value || !props.member || parsedAmount.value === undefined) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/adjustQuota",
      data: {
        memberId: props.member.memberId,
        action: mode.value,
        amount: parsedAmount.value,
        idempotencyKey: crypto.randomUUID(),
        note: note.value.trim(),
      },
    });
    ElMessage.success(mode.value === "allocate" ? translate("成员额度已增加") : translate("成员额度已扣减并退回总池"));
    emit("adjusted");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("调整额度失败，请重试");
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.teamQuotaBody {
  display: grid;
  gap: 14px;

  .balanceSnapshot {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    margin: 0;
    padding: 12px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--ui-radius);
    background: var(--el-fill-color-extra-light);

    > div {
      display: grid;
      gap: 4px;
      min-width: 0;

      dt {
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      dd {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;

        &.primaryText { color: var(--el-color-primary); }
        &.warningText { color: var(--el-color-warning); }
      }
    }
  }

  .quotaForm {
    display: grid;
    gap: 12px;

    :deep(.el-form-item) {
      margin-bottom: 0;
    }

    .amountControls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      width: 100%;

      :deep(.el-input) {
        flex: 1;
        min-width: 140px;
      }

      .ratioButtons {
        display: flex;
        gap: 6px;
        flex-shrink: 0;

        .el-button + .el-button {
          margin-left: 0;
        }
      }
    }

    .amountSlider {
      width: 100%;
      margin-top: 8px;
    }

    .previewBar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 10px 12px;
      border-radius: var(--ui-radius);
      background: var(--el-fill-color-light);
      color: var(--el-text-color-secondary);
      font-size: 12px;
      font-variant-numeric: tabular-nums;

      strong {
        color: var(--el-text-color-primary);
      }

      .previewSeparator {
        margin-inline: 4px;
      }
    }
  }
}
</style>
