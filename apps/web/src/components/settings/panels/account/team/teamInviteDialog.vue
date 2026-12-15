<template>
  <el-dialog
    v-model="visible"
    title="邀请成员加入团队"
    width="min(460px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <el-form :id="formId" class="teamInviteForm" labelPosition="top" :disabled="submitting" @submit.prevent="submit">
      <el-form-item label="成员注册邮箱" required :error="emailError">
        <el-input v-model="form.email" type="email" autocomplete="off" placeholder="请输入对方的 WauleFlow 注册邮箱" />
      </el-form-item>
      <el-form-item label="初始分配额度（元）">
        <el-input-number
          v-model="form.initialQuota"
          :min="0"
          :max="maxInitialQuota"
          :precision="2"
          :step="10"
          :controls="false"
          placeholder="0 表示入团后再分配" />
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
const form = reactive<{ email: string; initialQuota: number }>({ email: "", initialQuota: 0 });
const submitting = ref(false);
const errorMessage = ref("");
const maxInitialQuota = computed(() => Math.max(0, Number.isFinite(props.poolBalance) ? props.poolBalance : 0));
const emailError = computed(() => form.email.trim() && !emailPattern.test(form.email.trim()) ? translate("请输入有效的邮箱地址") : "");
const ready = computed(() => emailPattern.test(form.email.trim()) && Number.isFinite(form.initialQuota)
  && form.initialQuota >= 0 && form.initialQuota <= maxInitialQuota.value && !submitting.value);

function formatMoney(value: number) {
  return formatBalanceMoney(value);
}

watch(visible, open => {
  if (!open) return;
  form.email = "";
  form.initialQuota = 0;
  errorMessage.value = "";
});

async function submit() {
  if (!ready.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/invite",
      data: {
        email: form.email.trim(),
        initialQuota: Number(form.initialQuota.toFixed(2)),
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

  :deep(.el-input-number) {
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
