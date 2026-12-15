<template>
  <section v-if="invitations.length" class="teamInvitationsBanner" aria-label="待处理的团队邀请">
    <div class="bannerHeader">
      <div class="bannerTitle">
        <icon-mail-opened :size="18" aria-hidden="true" />
        <strong>收到 {{ invitations.length }} 条团队邀请</strong>
      </div>
      <el-button text size="small" :icon="IconRefresh" :loading="loading" @click="loadInvitations">刷新</el-button>
    </div>
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
    <div class="invitationList">
      <article v-for="item in invitations" :key="item.id" class="invitationCard">
        <div class="invitationInfo">
          <h4>{{ item.teamName }}</h4>
          <p class="invitationMeta">
            <span>邀请人：{{ item.ownerEmail || item.inviterEmail || "团队主账号" }}</span>
            <span>初始分配额度：<strong>{{ formatMoney(item.initialQuota) }}</strong></span>
            <span v-if="item.expiresAt">有效期至：{{ formatTime(item.expiresAt) }}</span>
          </p>
        </div>
        <div class="invitationActions">
          <el-button size="small" :disabled="actingId !== undefined" :loading="actingId === item.id && actionType === 'reject'" @click="rejectInvitation(item)">
            拒绝
          </el-button>
          <el-button size="small" type="primary" :disabled="actingId !== undefined" :loading="actingId === item.id && actionType === 'accept'" @click="acceptInvitation(item)">
            同意加入
          </el-button>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconMailOpened, IconRefresh } from "@tabler/icons-vue";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney } from "@/lib/moneyFormat";
import { isPersonalAccount, refreshAccountSession, type TeamInvitationItem } from "@/stores/accountSession";
import { refreshPeers, refreshSharedGrants, refreshSharedLibraries } from "@/stores/collaboration";

const props = withDefaults(defineProps<{ visible?: boolean }>(), { visible: true });
const emit = defineEmits<{ updated: [] }>();
const invitations = ref<TeamInvitationItem[]>([]);
const loading = ref(false);
const errorMessage = ref("");
const actingId = ref<number>();
const actionType = ref<"accept" | "reject">();
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
let controller: AbortController | undefined;

function formatMoney(value: number) {
  return formatBalanceMoney(value);
}

function formatTime(value: number | string) {
  const ts = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ts) ? timeFormat.format(ts) : "";
}

async function loadInvitations() {
  controller?.abort();
  if (!props.visible || !isPersonalAccount.value) {
    invitations.value = [];
    return;
  }
  const request = new AbortController();
  controller = request;
  loading.value = true;
  errorMessage.value = "";
  try {
    const result = await http<TeamInvitationItem[] | { list?: TeamInvitationItem[]; items?: TeamInvitationItem[] }>({
      method: "GET",
      url: "/api/channel/team/receivedInvitations",
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    const list = Array.isArray(result) ? result : (result?.list ?? result?.items ?? []);
    invitations.value = list.filter(item => item.status === "pending");
  } catch (error) {
    if (!request.signal.aborted) errorMessage.value = error instanceof Error ? error.message : translate("加载团队邀请失败");
  } finally {
    if (controller === request) loading.value = false;
  }
}

async function acceptInvitation(item: TeamInvitationItem) {
  if (actingId.value !== undefined) return;
  const confirmed = await ElMessageBox.confirm(
    t`确定加入团队「${item.teamName}」？加入后：1. 您的 AI 消费将从团队分配额度中扣除；2. 个人原有余额将完整保留不动，期间暂停个人充值与兑换码入口；3. 退出团队时未使用的分配额度自动退回主账号，并立即恢复个人账户与充值权限。`,
    translate("确认加入团队"),
    { confirmButtonText: translate("确认加入"), cancelButtonText: translate("取消"), type: "warning" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  actingId.value = item.id;
  actionType.value = "accept";
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/acceptInvitation",
      data: { invitationId: item.id },
    });
    ElMessage.success(t`已成功加入团队「${item.teamName}」`);
    await refreshAccountSession();
    void Promise.all([refreshPeers(), refreshSharedLibraries(), refreshSharedGrants()]);
    emit("updated");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("加入团队失败"));
  } finally {
    actingId.value = undefined;
    actionType.value = undefined;
  }
}

async function rejectInvitation(item: TeamInvitationItem) {
  if (actingId.value !== undefined) return;
  const confirmed = await ElMessageBox.confirm(
    t`确定拒绝来自「${item.teamName}」的团队邀请？`,
    translate("拒绝邀请"),
    { confirmButtonText: translate("确认拒绝"), cancelButtonText: translate("取消"), type: "info" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  actingId.value = item.id;
  actionType.value = "reject";
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/rejectInvitation",
      data: { invitationId: item.id },
    });
    ElMessage.success(translate("已拒绝邀请"));
    await Promise.all([loadInvitations(), refreshAccountSession()]);
    emit("updated");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("操作失败"));
  } finally {
    actingId.value = undefined;
    actionType.value = undefined;
  }
}

watch([() => props.visible, isPersonalAccount], () => {
  void loadInvitations();
}, { immediate: true });

function handleTeamUpdated() {
  void loadInvitations();
}

onMounted(() => window.addEventListener("wauleflow:team-updated", handleTeamUpdated));
onBeforeUnmount(() => {
  window.removeEventListener("wauleflow:team-updated", handleTeamUpdated);
  controller?.abort();
});
defineExpose({ refresh: loadInvitations });
</script>

<style lang="scss" scoped>
.teamInvitationsBanner {
  display: grid;
  gap: 12px;
  padding: 16px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 35%, var(--el-border-color-light));
  border-radius: var(--ui-radius-large);
  background: color-mix(in srgb, var(--el-color-primary) 8%, var(--el-fill-color-extra-light));

  .bannerHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;

    .bannerTitle {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--el-color-primary);
      font-size: 14px;
    }
  }

  .invitationList {
    display: grid;
    gap: 10px;
  }

  .invitationCard {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--ui-radius);
    background: var(--el-bg-color);

    .invitationInfo {
      display: grid;
      gap: 4px;
      min-width: 0;

      h4 {
        margin: 0;
        font-size: 14px;
      }

      .invitationMeta {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 16px;
        margin: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }
    }

    .invitationActions {
      display: flex;
      gap: 8px;
      flex-shrink: 0;
    }
  }
}
</style>
