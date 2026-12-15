<template>
  <el-dialog v-model="visible" class="accountRechargeDialog" title="余额充值" width="min(760px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose @closed="emit('closed')">
    <el-alert v-if="!isLoggedIn" title="请先登录 WauleFlow 账号" type="info" :closable="false" showIcon />
    <el-alert v-else-if="!rechargeAllowed" title="团队成员暂不支持个人充值，如需更多额度请联系团队主账号划拨。" type="warning" :closable="false" showIcon />
    <component v-else :is="walletPanel" :visible="visible" :balance="effectiveBalance" @balanceChanged="handleBalanceChanged" />
  </el-dialog>
</template>

<script setup lang="ts">
import { defineAsyncComponent, watch } from "vue";
import { effectiveBalance, isLoggedIn, rechargeAllowed, refreshAccountSession } from "@/stores/accountSession";

const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ balanceChanged: []; closed: [] }>();
const walletPanel = defineAsyncComponent(() => import("./wallet.vue"));

async function handleBalanceChanged() {
  await refreshAccountSession();
  emit("balanceChanged");
}

watch(visible, open => {
  if (open && isLoggedIn.value) void refreshAccountSession();
});
</script>

<style lang="scss">
.accountRechargeDialog {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 32px);
  overflow: hidden;

  .el-dialog__header { flex-shrink: 0; }

  .el-dialog__body {
    display: grid;
    flex: 1;
    gap: 16px;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
  }
}
</style>
