<template>
  <section v-if="rechargeAllowed" class="redeemCodePanel" aria-label="余额兑换码">
    <div class="redeemHeader">
      <h4>{{ isTeamOwner ? "团队总池兑换码充值" : "余额兑换码" }}</h4>
      <span class="redeemHint">输入余额兑换码后即时入账，仅用于按量扣费消费。</span>
    </div>
    <el-form class="redeemForm" :disabled="submitting" @submit.prevent="submitExchange">
      <el-input
        v-model="code"
        type="password"
        showPassword
        autocomplete="off"
        placeholder="请输入余额兑换码"
        aria-label="余额兑换码" />
      <el-button nativeType="submit" type="primary" plain :loading="submitting" :disabled="!code.trim() || submitting">
        兑换余额
      </el-button>
    </el-form>
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
  </section>
</template>

<script setup lang="ts">
import { ref } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { isTeamOwner, rechargeAllowed, refreshAccountSession } from "@/stores/accountSession";

const emit = defineEmits<{ redeemed: [] }>();
const code = ref("");
const submitting = ref(false);
const errorMessage = ref("");

async function submitExchange() {
  if (!rechargeAllowed.value || !code.value.trim() || submitting.value) return;
  submitting.value = true;
  errorMessage.value = "";
  try {
    const result = await http<{ message?: string; amount?: number } | string | null>({
      method: "POST",
      url: "/api/channel/wallet/exchange",
      data: { code: code.value.trim() },
    });
    code.value = "";
    await refreshAccountSession();
    const message = typeof result === "string" ? result : result?.message;
    ElMessage.success(message || translate("余额兑换成功"));
    emit("redeemed");
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("兑换失败，请核对兑换码后重试");
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.redeemCodePanel {
  display: grid;
  gap: 10px;
  padding: 16px 18px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--ui-radius-large);
  background: var(--el-fill-color-extra-light);

  .redeemHeader {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px 12px;

    h4 {
      margin: 0;
      font-size: 14px;
    }

    .redeemHint {
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  .redeemForm {
    display: flex;
    gap: 10px;

    .el-input {
      flex: 1;
      min-width: 0;
    }
  }
}
</style>
