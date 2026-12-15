<template>
  <el-popover
    v-model:visible="popoverVisible"
    placement="bottom-start"
    trigger="click"
    :width="310"
    :showArrow="false"
    popperClass="collabUsersPopper">
    <template #reference>
      <el-button
        class="toolButton"
        text
        :aria-label="triggerAriaLabel"
        :title="triggerTitle">
        <el-badge isDot :hidden="onlineUserCount <= 0" type="success">
          <icon-users :size="18" aria-hidden="true" />
        </el-badge>
      </el-button>
    </template>

    <div class="collabUsersPanel" :aria-busy="loading">
      <header class="panelHeader">
        <div class="headerTitle">
          <strong>在线用户</strong>
          <span class="headerCount">{{ onlineUserCount }} 在线 / 共 {{ collabContacts.length }} 人</span>
        </div>
        <div class="headerActions">
          <el-button
            class="iconAction"
            text
            size="small"
            :icon="IconRefresh"
            :loading="loading"
            title="刷新在线状态"
            aria-label="刷新在线状态"
            @click="loadUsers" />
          <el-button
            class="iconAction"
            text
            size="small"
            :icon="IconSettings"
            title="协作与网络设置"
            aria-label="协作与网络设置"
            @click="openCollabSettings" />
        </div>
      </header>

      <div v-if="!collabContacts.length && !loading" class="emptyUsers">
        <p>暂无协作成员</p>
        <span>加入团队或建立素材库共享后，将在此显示在线与离线成员。</span>
      </div>

      <el-scrollbar v-else maxHeight="320px" class="usersScroll">
        <div class="usersList">
          <div
            v-for="user in collabContacts"
            :key="user.userId"
            class="userRow"
            :class="{ offline: !user.online }">
            <div class="avatarWrap">
              <userAvatar
                :avatarUrl="user.avatarUrl"
                :name="user.username"
                :email="user.email"
                :size="34"
                :offline="!user.online" />
              <span class="statusDot" :class="{ online: user.online }" aria-hidden="true" />
            </div>
            <div class="userIdentity">
              <strong :title="userDisplayName(user)">{{ userDisplayName(user) }}</strong>
              <span :title="user.email">{{ user.email }}</span>
            </div>
            <el-tag
              class="channelTag"
              size="small"
              :type="user.channel === 'lan' ? 'success' : user.channel === 'wan' ? 'primary' : 'info'"
              effect="plain">
              {{ user.channel === "lan" ? "LAN" : user.channel === "wan" ? "WAN" : "离线" }}<template v-if="user.channel === 'lan' && user.rttMs !== undefined"> {{ user.rttMs }}ms</template>
            </el-tag>
          </div>
        </div>
      </el-scrollbar>
    </div>
  </el-popover>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { IconRefresh, IconSettings, IconUsers } from "@tabler/icons-vue";
import { t, translate } from "@wauleflow/i18n/vue";
import { collabContacts, onlineUserCount, refreshPeers, type CollabContact } from "@/stores/collaboration";
import userAvatar from "./userAvatar.vue";

const emit = defineEmits<{ openSettings: [] }>();
const popoverVisible = ref(false);
const loading = ref(false);
let pollTimer: ReturnType<typeof setInterval> | undefined;

const triggerTitle = computed(() => (onlineUserCount.value > 0
  ? t`在线用户 · ${onlineUserCount.value} 人在线`
  : translate("在线用户")));
const triggerAriaLabel = computed(() => triggerTitle.value);

function userDisplayName(user: CollabContact) {
  if (user.username?.trim()) return user.username.trim();
  const atIndex = user.email.indexOf("@");
  return atIndex > 0 ? user.email.slice(0, atIndex) : (user.email || translate("协作成员"));
}

async function loadUsers() {
  if (loading.value) return;
  loading.value = true;
  try {
    await refreshPeers();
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
    if (popoverVisible.value && document.visibilityState === "visible") {
      void refreshPeers();
    }
  }, 5_000);
}

function openCollabSettings() {
  popoverVisible.value = false;
  emit("openSettings");
}

watch(popoverVisible, open => {
  if (open) {
    void loadUsers();
    startPolling();
  } else {
    stopPolling();
  }
});

onBeforeUnmount(stopPolling);
</script>

<style lang="scss" scoped>
.toolButton {
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0;
}

.collabUsersPanel {
  display: grid;
  gap: 10px;

  .panelHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--el-border-color-lighter);

    .headerTitle {
      display: grid;
      gap: 2px;

      strong {
        font-size: 13px;
        line-height: 1.2;
      }

      .headerCount {
        color: var(--el-text-color-secondary);
        font-size: 11px;
      }
    }

    .headerActions {
      display: flex;
      align-items: center;
      gap: 2px;

      .iconAction {
        width: 26px;
        height: 26px;
        margin: 0;
        padding: 0;
      }
    }
  }

  .emptyUsers {
    display: grid;
    gap: 4px;
    padding: 18px 8px;
    text-align: center;
    color: var(--el-text-color-secondary);

    p {
      margin: 0;
      font-size: 13px;
      color: var(--el-text-color-primary);
    }

    span {
      font-size: 12px;
      line-height: 1.5;
    }
  }

  .usersList {
    display: grid;
    gap: 6px;

    .userRow {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 8px;
      border-radius: var(--ui-radius);
      background: var(--el-fill-color-extra-light);

      .avatarWrap {
        position: relative;
        flex-shrink: 0;

        .statusDot {
          position: absolute;
          right: -1px;
          bottom: -1px;
          width: 9px;
          height: 9px;
          border-radius: 50%;
          border: 1.5px solid var(--el-bg-color);
          background: var(--el-text-color-placeholder);

          &.online {
            background: var(--el-color-success);
          }
        }
      }

      .userIdentity {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 1px;

        strong {
          font-size: 13px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        span {
          color: var(--el-text-color-secondary);
          font-size: 11px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }

      .channelTag {
        flex-shrink: 0;
      }

      &.offline {
        background: transparent;

        .userIdentity {
          strong {
            color: var(--el-text-color-secondary);
            font-weight: 500;
          }

          span {
            color: var(--el-text-color-placeholder);
          }
        }
      }
    }
  }
}
</style>
