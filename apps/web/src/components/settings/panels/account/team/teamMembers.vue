<template>
  <section class="teamMembersSection" aria-label="成员与邀请管理" :aria-busy="loading">
    <div class="sectionToolbar">
      <el-segmented v-model="subView" :options="subViewOptions" aria-label="成员与邀请视图" />
      <div class="toolbarRight">
        <el-button :icon="IconRefresh" :loading="loading" @click="refresh()">刷新</el-button>
        <el-button type="primary" :icon="IconUserPlus" @click="inviteVisible = true">邀请成员</el-button>
      </div>
    </div>

    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon>
      <el-button size="small" @click="refresh()">重试</el-button>
    </el-alert>

    <div v-if="subView === 'members'" v-loading="membersLoading" class="tableWrap">
      <el-table :data="members" rowKey="memberId" emptyText="暂无团队成员，点击右上角「邀请成员」通过邮箱邀请加入">
        <el-table-column label="成员" minWidth="180">
          <template #default="{ row }">
            <div class="memberIdentity">
              <div class="nameRow">
                <strong>{{ row.username || row.email }}</strong>
                <el-tag v-if="row.role === 'owner'" size="small" type="success" effect="light">主账号</el-tag>
                <el-tag v-else-if="row.status === 'leaving'" size="small" type="warning">退出清算中</el-tag>
              </div>
              <span class="memberEmail">{{ row.email }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="可用额度" minWidth="115">
          <template #default="{ row }">
            <span class="amountText">{{ row.role === "owner" ? "使用总池" : formatMoney(row.availableBalance) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="在途冻结" minWidth="110">
          <template #default="{ row }">
            <span class="amountText" :class="{ warningText: row.frozenBalance > 0 }">
              {{ row.role === "owner" ? "—" : formatMoney(row.frozenBalance) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="分配总额" minWidth="115">
          <template #default="{ row }">
            <span class="amountText">{{ row.role === "owner" ? "—" : formatMoney(row.totalAllocatedBalance) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="累计消耗" minWidth="110">
          <template #default="{ row }">
            <span class="amountText">{{ row.totalConsumed === undefined ? "—" : formatUsageAmount(row.totalConsumed) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="210" align="right">
          <template #default="{ row }">
            <div class="rowActions">
              <el-button
                v-if="row.role !== 'owner' && row.status === 'active'"
                link
                type="primary"
                @click="openQuota(row as TeamMemberItem)">
                调整额度
              </el-button>
              <el-button link type="primary" @click="emit('inspectMember', row as TeamMemberItem)">
                明细
              </el-button>
              <el-button
                v-if="row.role !== 'owner' && row.status === 'active'"
                link
                type="danger"
                :loading="removingId === row.memberId"
                @click="removeMember(row as TeamMemberItem)">
                移除
              </el-button>
            </div>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div v-else v-loading="invitationsLoading" class="tableWrap">
      <el-table :data="invitations" rowKey="id" emptyText="暂无待确认邀请">
        <el-table-column label="受邀邮箱" minWidth="200">
          <template #default="{ row }"><strong>{{ row.inviteeEmail }}</strong></template>
        </el-table-column>
        <el-table-column label="初始分配额度" minWidth="120">
          <template #default="{ row }"><span class="amountText">{{ formatMoney(row.initialQuota) }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="invitationStatusType(row.status)" size="small">{{ invitationStatusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="发送 / 过期时间" minWidth="170">
          <template #default="{ row }">
            <div class="timeLines">
              <time>{{ formatTime(row.createdAt) }}</time>
              <time v-if="row.expiresAt">{{ formatTime(row.expiresAt) }}</time>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90" align="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status === 'pending'"
              link
              type="danger"
              :loading="revokingId === row.id"
              @click="revokeInvitation(row as TeamInvitationItem)">
              撤回
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <teamInviteDialog v-model="inviteVisible" :poolBalance="poolBalance" @invited="handleMutation" />
    <teamQuotaDialog v-model="quotaVisible" :member="selectedMember" :poolBalance="poolBalance" @adjusted="handleMutation" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconRefresh, IconUserPlus } from "@tabler/icons-vue";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatBalanceMoney, formatUsageMoney } from "@/lib/moneyFormat";
import type { TeamInvitationItem, TeamMemberItem } from "@/stores/accountSession";
import { refreshPeers, refreshSharedGrants, refreshSharedLibraries } from "@/stores/collaboration";
import teamInviteDialog from "./teamInviteDialog.vue";
import teamQuotaDialog from "./teamQuotaDialog.vue";

const props = defineProps<{ visible: boolean; poolBalance: number }>();
const emit = defineEmits<{ changed: []; inspectMember: [member: TeamMemberItem] }>();

const subView = ref<"members" | "invitations">("members");
const members = ref<TeamMemberItem[]>([]);
const invitations = ref<TeamInvitationItem[]>([]);
const membersLoading = ref(false);
const invitationsLoading = ref(false);
const loading = computed(() => membersLoading.value || invitationsLoading.value);
const errorMessage = ref("");
const inviteVisible = ref(false);
const quotaVisible = ref(false);
const selectedMember = ref<TeamMemberItem>();
const removingId = ref<number>();
const revokingId = ref<number>();

const pendingCount = computed(() => invitations.value.filter(item => item.status === "pending").length);
const subViewOptions = computed(() => [
  { label: t`团队成员 (${members.value.length})`, value: "members" },
  { label: t`待确认邀请 (${pendingCount.value})`, value: "invitations" },
]);

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
let controller: AbortController | undefined;

function formatMoney(value?: number) {
  return formatBalanceMoney(value);
}

function formatUsageAmount(value?: number) {
  return formatUsageMoney(value);
}

function formatTime(value?: number | string | null) {
  if (!value) return "";
  const ts = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ts) ? timeFormat.format(ts) : "";
}

function invitationStatusLabel(status: TeamInvitationItem["status"]) {
  return ({
    pending: translate("待确认"),
    accepted: translate("已接受"),
    rejected: translate("已拒绝"),
    cancelled: translate("已撤回"),
    expired: translate("已过期"),
  } as Record<string, string>)[status] ?? status;
}

function invitationStatusType(status: TeamInvitationItem["status"]) {
  return status === "pending" ? "warning" : status === "accepted" ? "success" : "info";
}

function openQuota(member: TeamMemberItem) {
  selectedMember.value = member;
  quotaVisible.value = true;
}

async function refresh(force = false) {
  controller?.abort();
  if (!props.visible && force !== true) return;
  const request = new AbortController();
  controller = request;
  membersLoading.value = true;
  invitationsLoading.value = true;
  errorMessage.value = "";
  try {
    const [memberResult, invitationResult] = await Promise.all([
      http<TeamMemberItem[] | { list?: TeamMemberItem[]; items?: TeamMemberItem[] }>({ method: "GET", url: "/api/channel/team/members", signal: request.signal }),
      http<TeamInvitationItem[] | { list?: TeamInvitationItem[]; items?: TeamInvitationItem[] }>({ method: "GET", url: "/api/channel/team/listInvitations", signal: request.signal }),
    ]);
    if (request.signal.aborted) return;
    members.value = Array.isArray(memberResult) ? memberResult : (memberResult?.list ?? memberResult?.items ?? []);
    invitations.value = Array.isArray(invitationResult) ? invitationResult : (invitationResult?.list ?? invitationResult?.items ?? []);
  } catch (error) {
    if (!request.signal.aborted) errorMessage.value = error instanceof Error ? error.message : translate("加载团队成员失败");
  } finally {
    if (controller === request) {
      membersLoading.value = false;
      invitationsLoading.value = false;
    }
  }
}

async function removeMember(member: TeamMemberItem) {
  if (removingId.value !== undefined) return;
  const frozenTip = member.frozenBalance > 0
    ? t`该成员当前有 ${formatMoney(member.frozenBalance)} 在途任务冻结，未冻结余额将立即回收，冻结部分待任务完成后自动结算回收。`
    : t`该成员剩余的未冻结额度 ${formatMoney(member.availableBalance)} 将立即自动回收至团队主账号总池。`;
  const confirmed = await ElMessageBox.confirm(
    t`确定移除成员「${member.username || member.email}」？${frozenTip}`,
    translate("移除团队成员"),
    { confirmButtonText: translate("确认移除"), cancelButtonText: translate("取消"), type: "warning" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  removingId.value = member.memberId;
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/removeMember",
      data: { memberId: member.memberId },
    });
    ElMessage.success(translate("成员已移除，未使用额度已退回总池"));
    void Promise.all([refreshPeers(), refreshSharedLibraries(), refreshSharedGrants()]);
    await handleMutation();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("移除成员失败"));
  } finally {
    removingId.value = undefined;
  }
}

async function revokeInvitation(invitation: TeamInvitationItem) {
  if (revokingId.value !== undefined) return;
  const confirmed = await ElMessageBox.confirm(
    t`确定撤回发送给「${invitation.inviteeEmail}」的邀请？`,
    translate("撤回邀请"),
    { confirmButtonText: translate("确认撤回"), cancelButtonText: translate("取消"), type: "warning" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  revokingId.value = invitation.id;
  try {
    await http({
      method: "POST",
      url: "/api/channel/team/revokeInvitation",
      data: { invitationId: invitation.id },
    });
    ElMessage.success(translate("邀请已撤回"));
    await handleMutation();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("撤回邀请失败"));
  } finally {
    revokingId.value = undefined;
  }
}

async function handleMutation() {
  await refresh();
  emit("changed");
}

watch(() => props.visible, visible => {
  if (visible) void refresh();
}, { immediate: true });

function handleTeamUpdated() {
  if (props.visible) void refresh();
}

onMounted(() => window.addEventListener("wauleflow:team-updated", handleTeamUpdated));
onBeforeUnmount(() => {
  window.removeEventListener("wauleflow:team-updated", handleTeamUpdated);
  controller?.abort();
});
defineExpose({ refresh, openInvite: () => { inviteVisible.value = true; }, members });
</script>

<style lang="scss" scoped>
.teamMembersSection {
  display: grid;
  gap: 14px;
  min-width: 0;

  .sectionToolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;

    .toolbarRight {
      display: flex;
      gap: 8px;
    }
  }

  .tableWrap {
    min-height: 120px;
    overflow: hidden;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
  }

  .memberIdentity {
    display: grid;
    gap: 2px;

    .nameRow {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .memberEmail {
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  .amountText {
    font-variant-numeric: tabular-nums;

    &.warningText {
      color: var(--el-color-warning);
      font-weight: 600;
    }
  }

  .timeLines {
    display: grid;
    gap: 2px;
    font-size: 12px;
    color: var(--el-text-color-secondary);
    font-variant-numeric: tabular-nums;
  }

  .rowActions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
}
</style>
