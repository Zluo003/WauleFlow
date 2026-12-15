<template>
  <el-drawer
    v-model="visible"
    title="共享素材库授权管理"
    size="min(520px, 95vw)"
    appendToBody
    destroyOnClose>
    <div class="shareAuthDrawer" :aria-busy="loading">
      <div class="drawerTop">
        <el-segmented v-model="activeTab" :options="tabOptions" aria-label="共享授权分类" />
        <el-button size="small" text :icon="IconRefresh" :loading="loading" @click="refreshAll">刷新</el-button>
      </div>

      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />

      <el-scrollbar class="drawerScroll">
        <div v-if="activeTab === 'pending'" class="grantList">
          <div v-if="!incomingPending.length && !loading" class="emptyBox">暂无待审批的共享库邀请</div>
          <article v-for="grant in incomingPending" :key="grant.grantId" class="grantCard">
            <div class="grantHeader">
              <strong>{{ grant.libraryName }}</strong>
              <el-tag size="small" type="warning">待审批</el-tag>
            </div>
            <p class="grantMeta">
              <span>共享方：{{ grant.ownerName || grant.ownerEmail || "协作成员" }}</span>
              <span>权限：{{ grant.permission === "write" ? "可读写" : "只读引用" }}</span>
              <span v-if="grant.itemCount !== undefined">{{ grant.itemCount }} 个素材</span>
            </p>
            <div class="grantActions">
              <el-button size="small" :disabled="!!actingKey" @click="respond(grant, 'reject')">拒绝</el-button>
              <el-button size="small" type="primary" :loading="actingKey === `accept:${grant.grantId}`" :disabled="!!actingKey" @click="respond(grant, 'accept')">
                同意并挂载
              </el-button>
            </div>
          </article>
        </div>

        <div v-else-if="activeTab === 'outgoing'" class="grantList">
          <div v-if="!outgoingGrants.length && !loading" class="emptyBox">暂未向其他成员或团队发出共享授权</div>
          <article v-for="grant in outgoingGrants" :key="grant.grantId" class="grantCard">
            <div class="grantHeader">
              <strong>{{ grant.libraryName }}</strong>
              <el-tag size="small" :type="grant.status === 'active' ? 'success' : 'info'">
                {{ grant.status === "active" ? "生效中" : grant.status === "pending" ? "等待对方同意" : "已撤销" }}
              </el-tag>
            </div>
            <p class="grantMeta">
              <span>授权对象：{{ formatGrantTarget(grant) }}</span>
              <span>权限：{{ grant.permission === "write" ? "可读写" : "只读引用" }}</span>
            </p>
            <div v-if="grant.status === 'active' || grant.status === 'pending'" class="grantActions">
              <el-button
                size="small"
                type="danger"
                plain
                :loading="actingKey === `revoke:${grant.grantId}`"
                :disabled="!!actingKey"
                @click="revoke(grant)">
                撤销授权
              </el-button>
            </div>
          </article>
        </div>

        <div v-else class="grantList">
          <div v-if="!mountedLibraries.length && !loading" class="emptyBox">暂无已挂载的他方共享库</div>
          <article v-for="library in mountedLibraries" :key="library.libraryId" class="grantCard">
            <div class="grantHeader">
              <strong>{{ library.name }}</strong>
              <div class="tagGroup">
                <el-tag size="small" :type="library.channel === 'lan' ? 'success' : library.channel === 'wan' ? 'primary' : 'info'" effect="plain">
                  {{ library.channel === "lan" ? "LAN 可直连" : library.channel === "wan" ? "云端可用" : "源离线" }}
                </el-tag>
                <el-tag size="small" effect="light">{{ library.itemCount }} 项</el-tag>
              </div>
            </div>
            <p class="grantMeta">
              <span>来自：{{ library.ownerName || library.ownerEmail || "协作成员" }}</span>
              <span>同步策略：{{ library.syncMode === "autoSync" || library.pinned ? "整库自动同步（已 Pin）" : "按需懒加载" }}</span>
            </p>
            <div class="grantActions">
              <el-button
                size="small"
                :icon="IconRefresh"
                :loading="actingKey === `sync:${library.libraryId}`"
                :disabled="!!actingKey"
                @click="syncLibrary(library)">
                增量同步
              </el-button>
              <el-button
                size="small"
                plain
                :loading="actingKey === `pin:${library.libraryId}`"
                :disabled="!!actingKey"
                @click="toggleAutoSync(library)">
                {{ library.syncMode === "autoSync" || library.pinned ? "改为按需加载" : "整库自动同步" }}
              </el-button>
            </div>
          </article>
        </div>
      </el-scrollbar>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconRefresh } from "@tabler/icons-vue";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import {
  refreshSharedGrants,
  refreshSharedLibraries,
  sharedGrants,
  sharedLibraries,
  type SharedAssetLibrary,
  type SharedLibraryGrant,
} from "@/stores/collaboration";

const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ changed: [] }>();

const activeTab = ref<"pending" | "outgoing" | "mounted">("pending");
const loading = ref(false);
const errorMessage = ref("");
const actingKey = ref("");

const incomingPending = computed(() => sharedGrants.value.filter(item => item.direction === "incoming" && item.status === "pending"));
const outgoingGrants = computed(() => sharedGrants.value.filter(item => item.direction === "outgoing"));
const mountedLibraries = computed(() => sharedLibraries.value.filter(item => item.scope === "sharedWithMe"));

const tabOptions = computed(() => [
  { label: t`待我审批 (${incomingPending.value.length})`, value: "pending" },
  { label: t`我发出的 (${outgoingGrants.value.length})`, value: "outgoing" },
  { label: t`已挂载 (${mountedLibraries.value.length})`, value: "mounted" },
]);

async function refreshAll() {
  loading.value = true;
  errorMessage.value = "";
  try {
    await Promise.all([refreshSharedGrants(), refreshSharedLibraries()]);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("加载共享授权信息失败");
  } finally {
    loading.value = false;
  }
}

async function respond(grant: SharedLibraryGrant, action: "accept" | "reject") {
  actingKey.value = `${action}:${grant.grantId}`;
  try {
    await http({
      method: "POST",
      url: "/api/sharedAssets/respondGrant",
      data: { libraryId: grant.libraryId, grantId: grant.grantId, action },
    });
    ElMessage.success(action === "accept" ? translate("已同意并挂载共享素材库") : translate("已拒绝共享邀请"));
    await refreshAll();
    emit("changed");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("处理共享邀请失败"));
  } finally {
    actingKey.value = "";
  }
}

function formatGrantTarget(grant: SharedLibraryGrant) {
  if (grant.targetType === "team") {
    if (grant.targetName) return `团队 · ${grant.targetName}`;
    if (grant.targetId !== undefined && grant.targetId !== "") return `团队 #${grant.targetId}`;
    return "整个当前团队";
  }
  return grant.targetName || grant.targetEmail || (grant.targetId !== undefined && grant.targetId !== "" ? `用户 #${grant.targetId}` : "协作成员");
}

async function revoke(grant: SharedLibraryGrant) {
  const confirmed = await ElMessageBox.confirm(
    t`确定撤销「${formatGrantTarget(grant)}」对「${grant.libraryName}」的共享授权？撤销后将立即切断实时访问与局域网同步。`,
    translate("撤销共享授权"),
    { confirmButtonText: translate("确认撤销"), cancelButtonText: translate("取消"), type: "warning" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  actingKey.value = `revoke:${grant.grantId}`;
  try {
    await http({
      method: "POST",
      url: "/api/sharedAssets/revokeGrant",
      data: { libraryId: grant.libraryId, grantId: grant.grantId },
    });
    ElMessage.success(translate("共享授权已即时撤销"));
    await refreshAll();
    emit("changed");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("撤销授权失败"));
  } finally {
    actingKey.value = "";
  }
}

async function syncLibrary(library: SharedAssetLibrary) {
  actingKey.value = `sync:${library.libraryId}`;
  try {
    await http({
      method: "POST",
      url: "/api/sharedAssets/syncLibrary",
      data: { libraryId: library.libraryId },
    });
    ElMessage.success(translate("已完成增量同步"));
    await refreshSharedLibraries();
    emit("changed");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("同步失败"));
  } finally {
    actingKey.value = "";
  }
}

async function toggleAutoSync(library: SharedAssetLibrary) {
  const nextAutoSync = !(library.syncMode === "autoSync" || library.pinned);
  actingKey.value = `pin:${library.libraryId}`;
  try {
    await http({
      method: "POST",
      url: "/api/sharedAssets/respondGrant",
      data: {
        libraryId: library.libraryId,
        grantId: library.grantId || "",
        action: nextAutoSync ? "pin" : "unpin",
      },
    });
    ElMessage.success(nextAutoSync ? translate("已开启整库自动同步并固定本地缓存") : translate("已切换为按需懒加载"));
    await refreshSharedLibraries();
    emit("changed");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("更新同步策略失败"));
  } finally {
    actingKey.value = "";
  }
}

watch(visible, open => {
  if (open) void refreshAll();
});
</script>

<style lang="scss" scoped>
.shareAuthDrawer {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;

  .drawerTop {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .drawerScroll {
    flex: 1;
    min-height: 0;
  }

  .grantList {
    display: grid;
    gap: 10px;
    padding-bottom: 16px;
  }

  .emptyBox {
    padding: 36px 16px;
    text-align: center;
    color: var(--el-text-color-secondary);
    font-size: 13px;
  }

  .grantCard {
    display: grid;
    gap: 10px;
    padding: 14px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    .grantHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;

      .tagGroup {
        display: flex;
        gap: 6px;
      }
    }

    .grantMeta {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 14px;
      margin: 0;
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }

    .grantActions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;

      .el-button + .el-button { margin-left: 0; }
    }
  }
}
</style>
