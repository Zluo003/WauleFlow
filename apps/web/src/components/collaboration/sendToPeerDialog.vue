<template>
  <el-dialog
    v-model="visible"
    title="发送给用户"
    width="min(520px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!sending">
    <div class="sendPeerDialog" :aria-busy="loading || sending">
      <div class="payloadSummary">
        <icon-send :size="16" aria-hidden="true" />
        <span>待发送内容：<strong>{{ payloadLabel }}</strong></span>
      </div>

      <div class="peerToolbar">
        <span class="modeBadge">当前通道模式：{{ modeText }}</span>
        <el-button size="small" text :icon="IconRefresh" :loading="loading" @click="loadPeers">刷新用户列表</el-button>
      </div>

      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />

      <div v-if="!onlineUsers.length && !offlineUsers.length && !loading" class="emptyPeers">
        <p>暂未发现可协作的用户。</p>
        <span>团队成员仅限向同团队成员发送；个人账号可向已建立共享关系的成员发送。</span>
      </div>

      <el-scrollbar v-else maxHeight="300px" class="peerGroupsScroll">
        <div class="peerGroups">
          <section v-if="onlineUsers.length" class="peerGroup">
            <h4>在线用户（同局域网优先直传，跨网经云端加速）</h4>
            <button
              v-for="user in onlineUsers"
              :key="user.userId"
              type="button"
              class="peerRow"
              :class="{ selected: selectedUserIds.has(user.userId) }"
              :disabled="sending"
              @click="toggleUser(user.userId)">
              <div class="peerLeft">
                <userAvatar
                  :avatarUrl="user.avatarUrl"
                  :name="user.username"
                  :email="user.email"
                  :size="36" />
                <div class="peerIdentity">
                  <strong>{{ userDisplayName(user) }}</strong>
                  <span>{{ user.email }}</span>
                </div>
              </div>
              <div class="peerBadges">
                <el-tag
                  size="small"
                  :type="user.channel === 'lan' ? 'success' : 'primary'"
                  effect="light">
                  {{ user.channel === "lan" ? "LAN 直连" : "WAN 在线" }}<template v-if="user.channel === 'lan' && user.rttMs !== undefined"> · {{ user.rttMs }}ms</template>
                </el-tag>
                <icon-check v-if="selectedUserIds.has(user.userId)" class="checkIcon" :size="16" aria-hidden="true" />
              </div>
            </button>
          </section>

          <section v-if="offlineUsers.length" class="peerGroup">
            <h4>离线用户（经云端中转，上线后自动接收）</h4>
            <button
              v-for="user in offlineUsers"
              :key="user.userId"
              type="button"
              class="peerRow offlineRow"
              :class="{ selected: selectedUserIds.has(user.userId) }"
              :disabled="sending"
              @click="toggleUser(user.userId)">
              <div class="peerLeft">
                <userAvatar
                  :avatarUrl="user.avatarUrl"
                  :name="user.username"
                  :email="user.email"
                  :size="36"
                  offline />
                <div class="peerIdentity">
                  <strong>{{ userDisplayName(user) }}</strong>
                  <span>{{ user.email }}</span>
                </div>
              </div>
              <div class="peerBadges">
                <el-tag size="small" type="info" effect="plain">离线 · 上线后接收</el-tag>
                <icon-check v-if="selectedUserIds.has(user.userId)" class="checkIcon" :size="16" aria-hidden="true" />
              </div>
            </button>
          </section>
        </div>
      </el-scrollbar>

      <el-input
        v-model="note"
        type="textarea"
        :rows="2"
        :maxlength="200"
        :disabled="sending"
        placeholder="附言（选填，例如：第 3 镜成片请审核）" />
    </div>
    <template #footer>
      <el-button :disabled="sending" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="sending" :disabled="!selectedUserIds.size || !items.length" @click="submitSend">
        发送（已选 {{ selectedUserIds.size }}）
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { IconCheck, IconRefresh, IconSend } from "@tabler/icons-vue";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { collabConfig, collabContacts, refreshPeers, type CollabContact } from "@/stores/collaboration";
import userAvatar from "./userAvatar.vue";

export interface SendPeerPayloadItem {
  sourceType: "workspaceFile" | "assetFile" | "text";
  directory?: string;
  path?: string;
  textContent?: string;
  filename: string;
  mimeType?: string;
}

const props = defineProps<{ items: SendPeerPayloadItem[] }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ sent: [] }>();

const loading = ref(false);
const sending = ref(false);
const errorMessage = ref("");
const note = ref("");
const selectedUserIds = ref(new Set<number>());
let pollTimer: ReturnType<typeof setInterval> | undefined;

const modeText = computed(() => collabConfig.value.mode === "lanOnly"
  ? translate("仅局域网（LAN）")
  : collabConfig.value.mode === "wanOnly"
    ? translate("仅跨网（WAN）")
    : translate("自动（LAN 优先）"));

const onlineUsers = computed(() => collabContacts.value.filter(user => user.online));
const offlineUsers = computed(() => collabContacts.value.filter(user => !user.online));

const payloadLabel = computed(() => {
  if (!props.items.length) return translate("未选择文件");
  if (props.items.length === 1) return props.items[0]!.filename;
  return t`${props.items[0]!.filename} 等 ${props.items.length} 项内容`;
});

function userDisplayName(user: CollabContact) {
  if (user.username?.trim()) return user.username.trim();
  const atIndex = user.email.indexOf("@");
  return atIndex > 0 ? user.email.slice(0, atIndex) : (user.email || translate("协作成员"));
}

function toggleUser(userId: number) {
  const next = new Set(selectedUserIds.value);
  if (next.has(userId)) next.delete(userId);
  else next.add(userId);
  selectedUserIds.value = next;
}

async function loadPeers() {
  loading.value = true;
  errorMessage.value = "";
  try {
    await refreshPeers();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("刷新用户列表失败");
  } finally {
    loading.value = false;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (visible.value && !sending.value && document.visibilityState === "visible") {
      void refreshPeers();
    }
  }, 5_000);
}

async function submitSend() {
  if (sending.value || !selectedUserIds.value.size || !props.items.length) return;
  sending.value = true;
  errorMessage.value = "";
  const targetUsers = collabContacts.value.filter(user => selectedUserIds.value.has(user.userId));
  const sendableItems = props.items.filter(item =>
    (item.sourceType === "workspaceFile" && item.directory && item.path)
    || (item.sourceType === "assetFile" && item.path)
    || (item.sourceType === "text" && typeof item.textContent === "string" && item.textContent.length > 0),
  );
  if (!sendableItems.length) {
    errorMessage.value = translate("仅支持发送已落盘的文件素材或非空文本内容");
    sending.value = false;
    return;
  }
  try {
    const channels = new Set<string>();
    let hasOfflineTarget = false;
    let hasOnlineTarget = false;
    for (const user of targetUsers) {
      if (user.online) hasOnlineTarget = true;
      else hasOfflineTarget = true;
      for (const item of sendableItems) {
        const sourcePayload = item.sourceType === "workspaceFile"
          ? { directory: item.directory, path: item.path }
          : item.sourceType === "assetFile"
            ? { assetPath: item.path }
            : { textContent: item.textContent };
        const result = await http<{ channel?: string }>({
          method: "POST",
          url: "/api/inbox/send",
          data: {
            ...sourcePayload,
            targetUserId: user.userId,
            ...(user.email ? { targetEmail: user.email } : {}),
            ...(user.online && user.primaryDeviceId ? { targetDeviceId: user.primaryDeviceId } : {}),
            filename: item.filename,
            mimeType: item.mimeType,
            note: note.value.trim() || undefined,
          },
        });
        if (result?.channel) channels.add(result.channel);
      }
    }
    const hint = hasOfflineTarget && !hasOnlineTarget
      ? translate("已通过云端通道发送，对方上线后将自动接收")
      : hasOfflineTarget
        ? translate("已发送，离线用户上线后将自动接收")
        : channels.has("lan")
          ? translate("已通过局域网极速直传发送")
          : translate("已通过云端加速通道发送");
    ElMessage.success(hint);
    emit("sent");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("发送失败，请检查网络连接");
  } finally {
    sending.value = false;
  }
}

watch(visible, open => {
  if (!open) {
    stopPolling();
    return;
  }
  selectedUserIds.value = new Set();
  note.value = "";
  errorMessage.value = "";
  void loadPeers();
  startPolling();
});

onBeforeUnmount(stopPolling);
</script>

<style lang="scss" scoped>
.sendPeerDialog {
  display: grid;
  gap: 12px;

  .payloadSummary {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--ui-radius);
    background: var(--el-fill-color-light);
    font-size: 13px;
  }

  .peerToolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;

    .modeBadge {
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  .emptyPeers {
    display: grid;
    gap: 4px;
    padding: 24px 12px;
    text-align: center;
    color: var(--el-text-color-secondary);
    border: 1px dashed var(--el-border-color);
    border-radius: var(--ui-radius);

    p { margin: 0; font-size: 13px; color: var(--el-text-color-primary); }
    span { font-size: 12px; }
  }

  .peerGroups {
    display: grid;
    gap: 12px;

    .peerGroup {
      display: grid;
      gap: 6px;

      h4 {
        margin: 0;
        color: var(--el-text-color-secondary);
        font-size: 12px;
        font-weight: 500;
      }

      .peerRow {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        padding: 10px 12px;
        border: 1px solid var(--el-border-color-light);
        border-radius: var(--ui-radius);
        background: var(--el-bg-color);
        color: var(--el-text-color-primary);
        text-align: start;
        cursor: pointer;

        .peerLeft {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }

        .peerIdentity {
          display: grid;
          gap: 2px;
          min-width: 0;

          strong { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          span { color: var(--el-text-color-secondary); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        }

        .peerBadges {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-shrink: 0;

          .checkIcon { color: var(--el-color-primary); }
        }

        &.offlineRow {
          .peerIdentity strong { color: var(--el-text-color-regular); }
        }

        &:hover:not(:disabled) { border-color: var(--el-color-primary); }
        &.selected {
          border-color: var(--el-color-primary);
          background: var(--el-color-primary-light-9);
        }
      }
    }
  }
}
</style>
