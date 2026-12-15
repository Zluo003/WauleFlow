<template>
  <el-dialog
    v-model="visible"
    title="邀请成员加入团队"
    width="min(460px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <el-form :id="formId" class="teamInviteForm" labelPosition="top" novalidate :disabled="submitting" @submit.prevent="submit">
      <el-form-item label="成员注册邮箱" required :error="emailError">
        <el-input v-model="form.email" type="email" autocomplete="off" placeholder="请输入对方的 WauleFlow 注册邮箱" />
      </el-form-item>
      <el-form-item label="初始分配额度（元）" :error="quotaError">
        <el-input
          v-model="form.initialQuotaInput"
          inputmode="decimal"
          autocomplete="off"
          clearable
          placeholder="留空或 0 表示入团后再分配（支持整数和小数）" />
        <p class="quotaHint">
          主账号总池可用余额：<strong>{{ formatMoney(poolBalance) }}</strong>。发送邀请时不预扣余额，对方同意加入时实时从总池划拨。
        </p>
      </el-form-item>
      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
    </el-form>
    <template #footer>
      <el-button :disabled="submitting" @click="visible = false">取消</el-button>
      <el-button type="primary" nativeType="submit" :form="formId" :loading="submitting" :disabled="!ready">发送邀请</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";

const props = defineProps<{ poolBalance: number }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ invited: [] }>();
const formId = useId();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const quotaPattern = /^\d+(?:\.\d{1,2})?$/;
const partialQuotaPattern = /^\d+\.$/;
const excessDecimalPattern = /^\d+\.\d{3,}$/;
const form = reactive<{ email: string; initialQuotaInput: string }>({ email: "", initialQuotaInput: "" });
const submitting = ref(false);
const errorMessage = ref("");
const maxInitialQuota = computed(() => Math.max(0, Number.isFinite(props.poolBalance) ? props.poolBalance : 0));
const emailError = computed(() => form.email.trim() && !emailPattern.test(form.email.trim()) ? translate("请输入有效的邮箱地址") : "");
const trimmedQuotaInput = computed(() => form.initialQuotaInput.trim());
const parsedInitialQuota = computed<number | undefined>(() => {
  const text = trimmedQuotaInput.value;
  if (!text) return 0;
  if (!quotaPattern.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
});
const quotaError = computed(() => {
  const text = trimmedQuotaInput.value;
  if (!text || partialQuotaPattern.test(text)) return "";
  if (excessDecimalPattern.test(text)) return "最多支持 2 位小数";
  if (parsedInitialQuota.value === undefined) return "请输入有效的整数或小数";
  if (parsedInitialQuota.value > maxInitialQuota.value) return `初始额度不能超过可用余额 ${formatMoney(maxInitialQuota.value)}`;
  return "";
});
const ready = computed(() => emailPattern.test(form.email.trim())
  && parsedInitialQuota.value !== undefined && parsedInitialQuota.value >= 0
  && parsedInitialQuota.value <= maxInitialQuota.value && !submitting.value);

function formatMoney(value: number) {
  return formatBalanceMoney(value);
}

watch(visible, open => {
  if (!open) return;
  form.email = "";
  form.initialQuotaInput = "";
  errorMessage.value = "";
});

async function submit() {
  if (!ready.value || parsedInitialQuota.value === undefined) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/invite",
      data: {
        email: form.email.trim(),
        initialQuota: parsedInitialQuota.value,
      },
    });
    ElMessage.success(translate("团队邀请已发送"));
    emit("invited");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("发送邀请失败");
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.teamInviteForm {
  display: grid;
  gap: 14px;

  :deep(.el-form-item) {
    margin-bottom: 0;
  }

  :deep(.el-input) {
    width: 100%;
  }

  .quotaHint {
    margin: 6px 0 0;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.5;
  }
}
</style>
