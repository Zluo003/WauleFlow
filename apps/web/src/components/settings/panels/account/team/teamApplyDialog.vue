<template>
  <el-dialog
    v-model="visible"
    title="申请成为团队主账号"
    width="min(480px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <el-form :id="formId" class="teamApplyForm" labelPosition="top" :disabled="submitting" @submit.prevent="submit">
      <el-alert
        title="成为团队主账号后，您的账户余额将作为团队资金池，可邀请成员并随时调整成员可用额度、查看团队汇总账单。"
        type="info"
        :closable="false"
        showIcon />
      <el-form-item label="团队名称" required>
        <el-input v-model="form.teamName" :maxlength="128" showWordLimit placeholder="例如：星海视觉工作室" />
      </el-form-item>
      <el-form-item label="申请说明（选填）">
        <el-input
          v-model="form.reason"
          type="textarea"
          :rows="3"
          :maxlength="500"
          showWordLimit
          placeholder="简要介绍团队规模与创作使用场景" />
      </el-form-item>
      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
    </el-form>
    <template #footer>
      <el-button :disabled="submitting" @click="visible = false">取消</el-button>
      <el-button type="primary" nativeType="submit" :form="formId" :loading="submitting" :disabled="!form.teamName.trim()">
        提交申请
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { reactive, ref, useId, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { refreshAccountSession } from "@/stores/accountSession";

const props = defineProps<{ initialTeamName?: string; initialReason?: string }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ submitted: [] }>();
const formId = useId();
const form = reactive({ teamName: "", reason: "" });
const submitting = ref(false);
const errorMessage = ref("");

watch(visible, open => {
  if (!open) return;
  form.teamName = props.initialTeamName ?? "";
  form.reason = props.initialReason ?? "";
  errorMessage.value = "";
});

async function submit() {
  if (submitting.value || !form.teamName.trim()) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    const result = await http<{ autoApproved?: boolean; status?: string }>({
      method: "POST",
      url: "/api/channel/team/apply",
      data: {
        teamName: form.teamName.trim(),
        reason: form.reason.trim(),
      },
    });
    await refreshAccountSession();
    ElMessage.success(result?.autoApproved || result?.status === "approved"
      ? translate("团队主账号已开通")
      : translate("申请已提交，请等待管理员审核"));
    emit("submitted");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("提交申请失败，请重试");
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.teamApplyForm {
  display: grid;
  gap: 14px;

  :deep(.el-form-item) {
    margin-bottom: 0;
  }
}
</style>
