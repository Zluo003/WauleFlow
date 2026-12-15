<template>
  <el-dialog v-model="visible" title="重置密码" width="min(440px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose :closeOnClickModal="false">
    <el-form :id="formId" class="forgotPasswordForm" labelPosition="top" :disabled="submitting" @submit.prevent="submit">
      <el-form-item label="邮箱">
        <el-input v-model="form.email" type="email" autocomplete="email" placeholder="请输入注册邮箱" />
      </el-form-item>
      <el-form-item label="邮箱验证码">
        <div class="verificationRow">
          <el-input v-model="form.verifyCode" autocomplete="one-time-code" placeholder="请输入邮箱验证码" />
          <emailCodeButton :email="form.email" scene="reset_password" :publicSettings="publicSettings" :disabled="submitting" :visible="visible" />
        </div>
      </el-form-item>
      <el-form-item label="新密码" :error="form.newPassword && form.newPassword.length < 6 ? '新密码至少 6 位' : ''">
        <el-input v-model="form.newPassword" type="password" autocomplete="new-password" showPassword placeholder="请输入至少 6 位的新密码" />
      </el-form-item>
      <el-form-item label="确认密码" :error="form.confirmPassword && form.confirmPassword !== form.newPassword ? '两次输入的密码不一致' : ''">
        <el-input v-model="form.confirmPassword" type="password" autocomplete="new-password" showPassword placeholder="请再次输入新密码" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" nativeType="submit" :form="formId" :loading="submitting" :disabled="!ready">重置密码</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, useId, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import type { PublicAuthSettings } from "@/stores/accountSession";
import emailCodeButton from "./emailCodeButton.vue";

const props = defineProps<{ email?: string; publicSettings?: PublicAuthSettings }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ reset: [email: string] }>();
const formId = useId();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const form = reactive({ email: "", verifyCode: "", newPassword: "", confirmPassword: "" });
const submitting = ref(false);
const ready = computed(() => emailPattern.test(form.email.trim()) && !!form.verifyCode.trim() && form.newPassword.length >= 6
  && form.confirmPassword === form.newPassword && !submitting.value);
let controller: AbortController | undefined;

async function submit() {
  if (!visible.value || !ready.value) return;
  const request = new AbortController();
  controller = request;
  submitting.value = true;
  const email = form.email.trim();
  try {
    const message = await http<string | { message?: string }>({
      method: "POST",
      url: "/api/channel/user/resetPassword",
      signal: request.signal,
      data: {
        email,
        verifyCode: form.verifyCode.trim(),
        newPassword: form.newPassword,
      },
    });
    if (request.signal.aborted) return;
    const text = typeof message === "string" ? message : message?.message;
    ElMessage.success(text || translate("密码重置成功，请重新登录"));
    emit("reset", email);
    visible.value = false;
  } catch (error) {
    if (!request.signal.aborted) ElMessage.error(error instanceof Error ? error.message : translate("重置密码失败"));
  } finally {
    if (controller === request) submitting.value = false;
  }
}

watch(visible, isVisible => {
  controller?.abort();
  controller = undefined;
  submitting.value = false;
  const initialEmail = props.email?.trim() ?? "";
  Object.assign(form, {
    email: isVisible && emailPattern.test(initialEmail) ? initialEmail : "",
    verifyCode: "",
    newPassword: "",
    confirmPassword: "",
  });
}, { immediate: true, flush: "sync" });

onBeforeUnmount(() => controller?.abort());
</script>

<style lang="scss" scoped>
.forgotPasswordForm {
  .verificationRow {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 124px;
    align-items: center;
    gap: 8px;
    width: 100%;

    .el-input { min-width: 0; }
  }
}
</style>
