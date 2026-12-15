<template>
  <section v-if="team" class="teamMemberCard" aria-label="所属团队信息">
    <header class="cardHeader">
      <div class="teamHeading">
        <div class="titleRow">
          <icon-users-group :size="20" aria-hidden="true" />
          <h3>{{ team.teamName }}</h3>
          <el-tag size="small" type="primary" effect="light">团队成员</el-tag>
          <el-tag v-if="team.status === 'leaving'" size="small" type="warning">退团结算中</el-tag>
        </div>
        <p class="ownerMeta">主账号：{{ team.ownerEmail }}</p>
      </div>
      <el-button type="danger" plain size="small" :icon="IconLogout" :loading="leaving" @click="leaveDialogVisible = true">
        退出团队
      </el-button>
    </header>

    <div class="quotaGrid">
      <div class="quotaItem primaryQuota">
        <span class="quotaLabel">团队可用额度</span>
        <strong class="quotaValue">{{ formatMoney(team.availableBalance) }}</strong>
      </div>
      <div class="quotaItem">
        <span class="quotaLabel">在途任务冻结</span>
        <strong class="quotaValue" :class="{ hasFrozen: team.frozenBalance > 0 }">{{ formatMoney(team.frozenBalance) }}</strong>
      </div>
      <div class="quotaItem">
        <span class="quotaLabel">当前分配总额</span>
        <strong class="quotaValue">{{ formatMoney(team.totalAllocatedBalance) }}</strong>
      </div>
      <div class="quotaItem">
        <span class="quotaLabel">个人留存余额（停用中）</span>
        <strong class="quotaValue mutedValue">{{ formatMoney(accountSession.personalBalance) }}</strong>
      </div>
    </div>

    <el-alert
      title="您在团队期间的 AI 消耗由团队分配额度支付，个人充值与兑换码入口已暂停；如需追加额度请联系团队主账号。"
      type="info"
      :closable="false"
      showIcon />

    <el-dialog
      v-model="leaveDialogVisible"
      title="确认退出团队"
      width="min(460px, calc(100vw - 32px))"
      alignCenter
      appendToBody
      destroyOnClose
      :closeOnClickModal="!leaving">
      <div class="leaveConfirmBody">
        <p>退出团队 <strong>{{ team.teamName }}</strong> 后：</p>
        <ul>
          <li>当前未冻结的团队可用额度 <strong>{{ formatMoney(team.availableBalance) }}</strong> 将自动退回至团队主账号；</li>
          <li>您的个人原账户余额 <strong>{{ formatMoney(accountSession.personalBalance) }}</strong> 与自主充值权限将立即恢复；</li>
          <li>您此前已导入到本机项目画布中的文件不受影响。</li>
        </ul>
        <el-alert
          v-if="team.frozenBalance > 0 || team.activeTaskCount > 0"
          :title="`当前存在 ${team.activeTaskCount || 1} 笔在途异步任务（冻结 ${formatMoney(team.frozenBalance)}）。退出后未冻结额度将立即退回主账号，冻结部分待任务完成后由系统自动结算退回，不影响您立即恢复个人账户使用。`"
          type="warning"
          :closable="false"
          showIcon />
        <el-alert v-if="leaveError" :title="leaveError" type="error" :closable="false" showIcon />
      </div>
      <template #footer>
        <el-button :disabled="leaving" @click="leaveDialogVisible = false">取消</el-button>
        <el-button type="danger" :loading="leaving" @click="confirmLeave">确认退出团队</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage } from "element-plus";
import { IconLogout, IconUsersGroup } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import { accountSession, refreshAccountSession } from "@/stores/accountSession";
import { refreshPeers, refreshSharedGrants, refreshSharedLibraries } from "@/stores/collaboration";

const emit = defineEmits<{ left: [] }>();
const team = computed(() => accountSession.value.team);
const leaveDialogVisible = ref(false);
const leaving = ref(false);
const leaveError = ref("");

function formatMoney(value?: number) {
  return formatBalanceMoney(value);
}

async function confirmLeave() {
  if (leaving.value) return;
  leaving.value = true;
  leaveError.value = "";
  try {
    await http({ method: "POST", url: "/api/channel/team/leave" });
    leaveDialogVisible.value = false;
    await refreshAccountSession();
    void Promise.all([refreshPeers(), refreshSharedLibraries(), refreshSharedGrants()]);
    ElMessage.success(translate("已退出团队，个人账户与充值权限已恢复"));
    emit("left");
  } catch (error) {
    leaveError.value = error instanceof Error ? error.message : translate("退出团队失败，请重试");
  } finally {
    leaving.value = false;
  }
}
</script>

<style lang="scss" scoped>
.teamMemberCard {
  display: grid;
  gap: 16px;
  padding: 18px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--ui-radius-large);
  background: var(--el-fill-color-extra-light);

  .cardHeader {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;

    .teamHeading {
      display: grid;
      gap: 4px;

      .titleRow {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;

        h3 {
          margin: 0;
          font-size: 16px;
        }
      }

      .ownerMeta {
        margin: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }
    }
  }

  .quotaGrid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 12px;

    .quotaItem {
      display: grid;
      gap: 6px;
      padding: 12px 14px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: var(--ui-radius);
      background: var(--el-bg-color);

      .quotaLabel {
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      .quotaValue {
        font-size: 18px;
        font-variant-numeric: tabular-nums;

        &.hasFrozen {
          color: var(--el-color-warning);
        }

        &.mutedValue {
          color: var(--el-text-color-secondary);
        }
      }

      &.primaryQuota .quotaValue {
        color: var(--el-color-primary);
      }
    }
  }
}

.leaveConfirmBody {
  display: grid;
  gap: 12px;
  line-height: 1.6;

  p, ul {
    margin: 0;
  }

  ul {
    padding-inline-start: 18px;
    display: grid;
    gap: 6px;
    font-size: 13px;
    color: var(--el-text-color-regular);
  }
}
</style>
