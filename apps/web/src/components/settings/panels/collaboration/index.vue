<template>
  <section class="collaborationPanel" aria-label="协作与网络" :aria-busy="loading">
    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />

    <section class="settingCard" aria-labelledby="transportModeTitle">
      <div class="cardHeader">
        <div>
          <h3 id="transportModeTitle">传输与发现模式</h3>
          <p class="cardDesc">控制多设备内容投送与共享素材库的路由策略；同局域网直传零云端流量消耗。</p>
        </div>
        <el-tag size="small" :type="form.mode === 'lanOnly' ? 'success' : form.mode === 'wanOnly' ? 'primary' : 'info'">
          {{ modeSummary }}
        </el-tag>
      </div>

      <el-segmented v-model="form.mode" :options="modeOptions" :disabled="saving" block aria-label="协作传输模式" @change="persistConfig" />

      <div class="settingRow">
        <div class="rowInfo">
          <strong>启用跨设备协作与局域网发现</strong>
          <p>开启后在同一 Wi-Fi 或企业内网自动发现其他 WauleFlow 设备，并在跨网时自动接入云端信令通道。</p>
        </div>
        <el-switch v-model="form.enabled" :disabled="saving" aria-label="启用跨设备协作" @change="persistConfig" />
      </div>

      <div class="settingRow">
        <div class="rowInfo">
          <strong>协作直连监听端口</strong>
          <p>仅暴露经过 Ed25519 票据双向鉴权的 <code>/peer/v1/*</code> 隔离端口，不开放工作区主服务。</p>
        </div>
        <el-input-number v-model="form.peerPort" :min="1024" :max="65535" :controls="false" :disabled="saving" class="portInput" @change="persistConfig" />
      </div>
    </section>

    <section class="settingCard" aria-labelledby="peersTitle">
      <div class="cardHeader">
        <div>
          <h3 id="peersTitle">在线用户</h3>
          <p class="cardDesc">{{ peersBoundaryDesc }}</p>
        </div>
        <el-button size="small" :icon="IconRefresh" :loading="peersLoading" @click="loadPeers">刷新列表</el-button>
      </div>

      <div v-if="!collabContacts.length && !peersLoading" class="emptyBox">暂未发现协作成员</div>
      <div v-else class="peerList">
        <div v-for="user in collabContacts" :key="user.userId" class="peerItem" :class="{ offlineItem: !user.online }">
          <div class="peerLeft">
            <userAvatar
              :avatarUrl="user.avatarUrl"
              :name="user.username"
              :email="user.email"
              :size="36"
              :offline="!user.online" />
            <div class="peerMeta">
              <div class="peerTitleRow">
                <span class="onlineDot" :class="{ online: user.online }" aria-hidden="true" />
                <strong>{{ userDisplayName(user) }}</strong>
              </div>
              <span class="peerAddress">
                {{ user.email }}
                <template v-if="user.channel === 'lan' && user.lanIp"> · {{ user.lanIp }}</template>
              </span>
            </div>
          </div>
          <div class="peerStatus">
            <el-tag size="small" :type="user.channel === 'lan' ? 'success' : user.channel === 'wan' ? 'primary' : 'info'" effect="plain">
              {{ user.channel === "lan" ? "LAN 直连" : user.channel === "wan" ? "WAN 在线" : "离线" }}
              <template v-if="user.channel === 'lan' && user.rttMs !== undefined"> · {{ user.rttMs }}ms</template>
            </el-tag>
          </div>
        </div>
      </div>
    </section>

    <section class="settingCard" aria-labelledby="policyTitle">
      <div class="cardHeader">
        <div>
          <h3 id="policyTitle">接收与授权策略</h3>
          <p class="cardDesc">管理允许向本机投送素材或请求共享库访问的对象范围。</p>
        </div>
      </div>

      <div class="settingRow">
        <div class="rowInfo">
          <strong>默认接收策略</strong>
          <p>控制收到其他设备或团队成员内容投送时的接收方式。</p>
        </div>
        <el-select v-model="form.receivePolicy" class="policySelect" :disabled="saving" aria-label="默认接收策略" @change="persistConfig">
          <el-option label="仅接收同团队成员与同账号设备" value="teamOnly" />
          <el-option label="每次收到投送先在收件箱确认" value="ask" />
          <el-option label="自动接收已授权设备投送" value="autoAccept" />
        </el-select>
      </div>
    </section>

    <section class="settingCard" aria-labelledby="cacheTitle">
      <div class="cardHeader">
        <div>
          <h3 id="cacheTitle">共享素材本机缓存空间（CAS）</h3>
          <p class="cardDesc">按文件哈希（SHA-256）去重缓存他方共享素材；超限时按 LRU 自动淘汰未锁定副本，<strong>绝不删除您的本地私有素材与工作区文件</strong>。</p>
        </div>
        <el-button size="small" :icon="IconRefresh" :loading="cacheLoading" @click="loadCacheStats">刷新占用</el-button>
      </div>

      <div v-if="cacheStats" class="cacheMetrics">
        <div class="progressHeader">
          <span>已使用 {{ formatBytes(cacheStats.usedBytes) }} / 上限 {{ formatBytes(cacheStats.maxBytes) }}</span>
          <span>{{ cacheUsagePercent }}%</span>
        </div>
        <el-progress :percentage="cacheUsagePercent" :status="cacheUsagePercent >= 90 ? 'warning' : undefined" :showText="false" />
        <div class="cacheBreakdown">
          <span>缓存文件数：{{ cacheStats.blobCount }}</span>
          <span>可淘汰副本：{{ formatBytes(cacheStats.evictableBytes) }}</span>
          <span>已固定（Pin）：{{ formatBytes(cacheStats.pinnedBytes) }}</span>
        </div>
      </div>

      <div class="cacheActions">
        <el-button size="small" type="warning" plain :icon="IconTrash" :loading="clearing" :disabled="clearing" @click="clearCache">
          清空未锁定共享缓存
        </el-button>
      </div>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconRefresh, IconTrash } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { accountSession } from "@/stores/accountSession";
import {
  collabConfig,
  collabContacts,
  refreshCollabConfig,
  refreshPeers,
  saveCollabConfig,
  type CollabContact,
  type PeerCollabConfig,
  type SharedCacheStats,
} from "@/stores/collaboration";
import userAvatar from "@/components/collaboration/userAvatar.vue";

const props = withDefaults(defineProps<{ visible?: boolean }>(), { visible: true });

const hasActiveTeam = computed(() => {
  const team = accountSession.value.team;
  return Boolean(team && team.teamId > 0 && team.status === "active");
});
const peersBoundaryDesc = computed(() => (hasActiveTeam.value
  ? translate("团队成员仅允许在团队内部共享；此处展示同团队协作成员的在线与离线状态。")
  : translate("个人账号之间可互相共享素材（AI 额度各自独立）；此处展示已建立共享关系的协作成员状态。")));

let peerPollTimer: ReturnType<typeof setInterval> | undefined;

function userDisplayName(user: CollabContact) {
  if (user.username?.trim()) return user.username.trim();
  const atIndex = user.email.indexOf("@");
  return atIndex > 0 ? user.email.slice(0, atIndex) : (user.email || translate("协作成员"));
}

function stopPeerPolling() {
  if (peerPollTimer) {
    clearInterval(peerPollTimer);
    peerPollTimer = undefined;
  }
}

function startPeerPolling() {
  stopPeerPolling();
  peerPollTimer = setInterval(() => {
    if (props.visible && document.visibilityState === "visible") {
      void refreshPeers();
    }
  }, 5_000);
}

const form = reactive<PeerCollabConfig>({ ...collabConfig.value });
const modeOptions = [
  { label: "自动（LAN 优先）", value: "auto" },
  { label: "仅局域网（LAN）", value: "lanOnly" },
  { label: "仅跨网（WAN）", value: "wanOnly" },
];
const loading = ref(false);
const peersLoading = ref(false);
const cacheLoading = ref(false);
const saving = ref(false);
const clearing = ref(false);
const errorMessage = ref("");
const cacheStats = ref<SharedCacheStats>();

const modeSummary = computed(() => form.mode === "lanOnly"
  ? translate("离线内网直连")
  : form.mode === "wanOnly"
    ? translate("云端加速中转")
    : translate("局域网优先 · 自动回落"));

const cacheUsagePercent = computed(() => {
  const stats = cacheStats.value;
  if (!stats || !stats.maxBytes) return 0;
  return Math.min(100, Math.round((stats.usedBytes / Math.max(1, stats.maxBytes)) * 100));
});

function formatBytes(bytes?: number) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

async function loadPeers() {
  peersLoading.value = true;
  try {
    await refreshPeers();
  } finally {
    peersLoading.value = false;
  }
}

async function loadCacheStats() {
  cacheLoading.value = true;
  try {
    cacheStats.value = await http<SharedCacheStats>({
      method: "GET",
      url: "/api/sharedAssets/cacheStats",
    });
  } catch {
    // 缓存引擎尚未生成统计时静默回退
  } finally {
    cacheLoading.value = false;
  }
}

async function loadAll() {
  loading.value = true;
  errorMessage.value = "";
  try {
    await refreshCollabConfig();
    Object.assign(form, collabConfig.value);
    await Promise.all([loadPeers(), loadCacheStats()]);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("读取协作配置失败");
  } finally {
    loading.value = false;
  }
}

async function persistConfig() {
  if (saving.value) return;
  saving.value = true;
  errorMessage.value = "";
  try {
    const saved = await saveCollabConfig({ ...form });
    Object.assign(form, saved);
    ElMessage.success(translate("协作与网络配置已保存"));
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("保存配置失败");
    Object.assign(form, collabConfig.value);
  } finally {
    saving.value = false;
  }
}

async function clearCache() {
  if (clearing.value) return;
  const confirmed = await ElMessageBox.confirm(
    translate("确定清空所有未锁定的共享素材本地缓存？清理后再次浏览共享素材时会自动重新按需拉取，绝不影响您的本地私有文件与画布项目。"),
    translate("清理本地缓存"),
    { confirmButtonText: translate("确认清理"), cancelButtonText: translate("取消"), type: "warning" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  clearing.value = true;
  try {
    await http({ method: "POST", url: "/api/sharedAssets/clearCache" });
    ElMessage.success(translate("本地缓存已清理"));
    await loadCacheStats();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("清理缓存失败"));
  } finally {
    clearing.value = false;
  }
}

watch(() => props.visible, open => {
  if (open) {
    void loadAll();
    startPeerPolling();
  } else {
    stopPeerPolling();
  }
}, { immediate: true });

onBeforeUnmount(stopPeerPolling);
</script>

<style lang="scss" scoped>
.collaborationPanel {
  display: grid;
  gap: 16px;
  min-width: 0;

  .settingCard {
    display: grid;
    gap: 14px;
    padding: 18px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    .cardHeader {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;

      h3 { margin: 0 0 4px; font-size: 15px; }
      .cardDesc { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
    }

    .settingRow {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--el-border-color-lighter);

      .rowInfo {
        flex: 1;
        min-width: 220px;

        strong { display: block; font-size: 13px; margin-bottom: 2px; }
        p { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
      }

      .portInput { width: 110px; }
      .policySelect { width: 220px; }
      .limitSliderWrap { width: 200px; padding-inline: 6px; }
    }

    .emptyBox {
      padding: 20px;
      text-align: center;
      color: var(--el-text-color-secondary);
      font-size: 13px;
    }

    .peerList {
      display: grid;
      gap: 8px;

      .peerItem {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        border: 1px solid var(--el-border-color-lighter);
        border-radius: var(--ui-radius);
        background: var(--el-bg-color);

        .peerLeft {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }

        .peerMeta {
          display: grid;
          gap: 2px;
          min-width: 0;

          .peerTitleRow {
            display: flex;
            align-items: center;
            gap: 8px;

            .onlineDot {
              width: 8px;
              height: 8px;
              border-radius: 50%;
              flex-shrink: 0;
              background: var(--el-text-color-placeholder);

              &.online { background: var(--el-color-success); }
            }
          }

          .peerAddress {
            color: var(--el-text-color-secondary);
            font-size: 12px;
          }
        }

        &.offlineItem {
          .peerMeta .peerTitleRow strong {
            color: var(--el-text-color-secondary);
          }
        }
      }
    }

    .cacheMetrics {
      display: grid;
      gap: 8px;

      .progressHeader {
        display: flex;
        justify-content: space-between;
        font-size: 12px;
        color: var(--el-text-color-regular);
        font-variant-numeric: tabular-nums;
      }

      .cacheBreakdown {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 16px;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      .cachePath {
        margin: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
        overflow-wrap: anywhere;
      }
    }

    .libraryCacheList {
      display: grid;
      gap: 6px;

      .libraryCacheRow {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 10px;
        border-radius: var(--ui-radius-small);
        background: var(--el-bg-color);
        font-size: 12px;

        .pinTag { margin-inline-start: 6px; }
        .sizeText { font-variant-numeric: tabular-nums; color: var(--el-text-color-secondary); }
      }
    }

    .cacheActions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;

      .el-button + .el-button { margin-left: 0; }
    }
  }
}
</style>
