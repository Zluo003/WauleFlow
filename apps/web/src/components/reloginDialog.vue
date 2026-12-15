<template>
  <el-dialog
    v-model="reloginVisible"
    title="登录状态已失效"
    width="min(420px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="false"
    :closeOnPressEscape="false">
    <div class="reloginDialog">
      <el-alert
        title="您的登录凭证已过期，请重新验证身份。当前页面与画布编辑内容已为您完整保留。"
        type="warning"
        :closable="false"
        showIcon />
      <el-form v-if="!pending2faToken" class="reloginForm" labelPosition="top" :disabled="submitting" @submit.prevent="submitLogin">
        <el-form-item label="邮箱">
          <el-input v-model="email" type="email" autocomplete="email" placeholder="请输入邮箱" />
        </el-form-item>
        <el-form-item label="密码">
          <el-input v-model="password" type="password" autocomplete="current-password" showPassword placeholder="请输入密码" />
        </el-form-item>
        <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
        <el-button class="submitButton" type="primary" nativeType="submit" :loading="submitting" :disabled="!email.trim() || !password">
          重新登录
        </el-button>
      </el-form>
      <el-form v-else class="reloginForm" labelPosition="top" :disabled="submitting" @submit.prevent="submitTwoFactor">
        <el-form-item label="两步验证码（TOTP）">
          <el-input v-model="totpCode" autocomplete="one-time-code" placeholder="请输入 6 位动态验证码" :maxlength="8" />
        </el-form-item>
        <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
        <div class="twoFactorActions">
          <el-button :disabled="submitting" @click="pending2faToken = ''; totpCode = ''; errorMessage = ''">返回</el-button>
          <el-button type="primary" nativeType="submit" :loading="submitting" :disabled="!totpCode.trim()">验证并继续</el-button>
        </div>
      </el-form>
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { accountSession, applyLoggedInSession, reloginVisible, type AccountSessionProfile } from "@/stores/accountSession";

type LoginResponse = {
  requires2fa?: boolean;
  tempToken?: string;
  session?: AccountSessionProfile;
} & Partial<AccountSessionProfile>;

const email = ref("");
const password = ref("");
const totpCode = ref("");
const pending2faToken = ref("");
const submitting = ref(false);
const errorMessage = ref("");

watch(reloginVisible, open => {
  if (!open) return;
  email.value = accountSession.value.email || "";
  password.value = "";
  totpCode.value = "";
  pending2faToken.value = "";
  errorMessage.value = "";
});

async function submitLogin() {
  if (submitting.value || !email.value.trim() || !password.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    const result = await http<LoginResponse>({
      method: "POST",
      url: "/api/channel/user/login",
      skipAuthGuard: true,
      data: { email: email.value.trim(), password: password.value },
    });
    if (result?.requires2fa && result.tempToken) {
      pending2faToken.value = result.tempToken;
      return;
    }
    await applyLoggedInSession(result?.session ?? result);
    ElMessage.success(translate("已恢复登录状态"));
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("重新登录失败");
  } finally {
    submitting.value = false;
  }
}

async function submitTwoFactor() {
  if (submitting.value || !pending2faToken.value || !totpCode.value.trim()) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    const result = await http<LoginResponse>({
      method: "POST",
      url: "/api/channel/user/login2fa",
      skipAuthGuard: true,
      data: { tempToken: pending2faToken.value, totpCode: totpCode.value.trim() },
    });
    await applyLoggedInSession(result?.session ?? result);
    ElMessage.success(translate("已恢复登录状态"));
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("两步验证失败");
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.reloginDialog {
  display: grid;
  gap: 16px;

  .reloginForm {
    display: grid;
    gap: 12px;

    :deep(.el-form-item) {
      margin-bottom: 0;
    }

    .submitButton {
      width: 100%;
    }

    .twoFactorActions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
  }
}
</style>
