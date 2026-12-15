<template>
  <section class="teamProjectsPanel" :class="{ canvasMode: viewMode === 'canvas' }" aria-label="团队项目">
    <teamCanvasViewer
      v-if="viewMode === 'canvas' && selectedUser && selectedProject"
      :key="`${selectedUser.userId}:${selectedProject.deviceId}:${selectedProject.projectId}`"
      :user="selectedUser"
      :project="selectedProject"
      @back="backToProjects" />

    <el-scrollbar v-else class="panelScroll">
      <div class="panelInner">
        <template v-if="viewMode === 'users'">
          <header class="sectionHeader">
            <div class="headerInfo">
              <h2 class="sectionTitle">团队项目</h2>
              <p class="sectionDesc">仅展示当前登录团队账号且处于局域网在线的团队成员；成员个人账号的在线情况与项目不开放。</p>
            </div>
            <el-button :loading="usersLoading" @click="loadOnlineUsers">
              <icon-refresh :size="16" aria-hidden="true" />
              <span class="buttonText">刷新在线成员</span>
            </el-button>
          </header>

          <div v-if="usersError" class="stateCard errorCard">
            <p class="stateTitle">加载局域网在线成员失败</p>
            <p class="stateDesc">{{ usersError }}</p>
            <el-button type="primary" size="small" @click="loadOnlineUsers">重试</el-button>
          </div>

          <div v-else-if="usersLoading && onlineUsers.length === 0" class="stateCard">
            <p class="stateDesc">正在发现同一局域网内在线的团队成员...</p>
          </div>

          <div v-else-if="onlineUsers.length === 0" class="stateCard">
            <icon-users-group class="emptyIcon" :size="40" aria-hidden="true" />
            <p class="stateTitle">暂无局域网在线的团队成员</p>
            <p class="stateDesc">请确认团队成员已使用团队账号登录客户端，并与本机处于同一局域网环境。</p>
            <el-button size="small" @click="loadOnlineUsers">重新扫描</el-button>
          </div>

          <div v-else class="userGrid">
            <button
              v-for="user in onlineUsers"
              :key="user.userId"
              class="teamUserCard"
              type="button"
              @click="openUserProjects(user)">
              <div class="userIdentity">
                <el-avatar class="userAvatar" :size="44" :src="user.avatarUrl">
                  {{ getUserInitial(user) }}
                </el-avatar>
                <div class="userText">
                  <div class="userName" :title="user.username || user.email">
                    {{ user.username || user.email || `用户 ${user.userId}` }}
                  </div>
                  <div class="userEmail" :title="user.email">{{ user.email }}</div>
                </div>
              </div>
              <div class="userFooter">
                <span class="lanStatus">
                  <span class="statusDot" aria-hidden="true" />
                  <span>局域网在线</span>
                  <span v-if="user.rttMs !== undefined" class="rttText">{{ user.rttMs }}ms</span>
                </span>
                <span class="deviceCount">{{ user.deviceCount }} 台设备</span>
              </div>
            </button>
          </div>
        </template>

        <template v-else-if="viewMode === 'projects' && selectedUser">
          <header class="sectionHeader">
            <div class="memberHeaderLeft">
              <el-button text class="backLink" @click="backToUsers">
                <icon-arrow-left :size="16" aria-hidden="true" />
                <span class="buttonText">返回成员列表</span>
              </el-button>
              <div class="memberBadge">
                <el-avatar :size="36" :src="selectedUser.avatarUrl">
                  {{ getUserInitial(selectedUser) }}
                </el-avatar>
                <div class="memberMeta">
                  <h2 class="memberName">{{ selectedUser.username || selectedUser.email }}</h2>
                  <p class="memberSub">
                    {{ selectedUser.email }}
                    <span v-if="!projectsLoading && !projectsError"> · 共 {{ memberProjects.length }} 个团队项目</span>
                  </p>
                </div>
              </div>
            </div>
            <el-button :loading="projectsLoading" @click="loadMemberProjects">
              <icon-refresh :size="16" aria-hidden="true" />
              <span class="buttonText">刷新项目</span>
            </el-button>
          </header>

          <div v-if="projectsError" class="stateCard errorCard">
            <p class="stateTitle">无法读取该成员的团队项目</p>
            <p class="stateDesc">{{ projectsError }}</p>
            <div class="stateActions">
              <el-button type="primary" size="small" @click="loadMemberProjects">重新尝试</el-button>
              <el-button size="small" @click="backToUsers">返回成员列表</el-button>
            </div>
          </div>

          <div v-else-if="projectsLoading && memberProjects.length === 0" class="stateCard">
            <p class="stateDesc">正在通过局域网获取成员项目列表...</p>
          </div>

          <div v-else-if="memberProjects.length === 0" class="stateCard">
            <icon-folder class="emptyIcon" :size="40" aria-hidden="true" />
            <p class="stateTitle">该成员暂无可查看的团队项目</p>
            <p class="stateDesc">仅展示该成员使用团队账号创建或打开的项目，其个人账号项目不对外开放。</p>
          </div>

          <div v-else class="projectGrid">
            <teamProjectCard
              v-for="project in memberProjects"
              :key="`${project.deviceId}:${project.projectId}`"
              :userId="selectedUser.userId"
              :project="project"
              @open="openProjectCanvas" />
          </div>
        </template>
      </div>
    </el-scrollbar>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { IconArrowLeft, IconFolder, IconRefresh, IconUsersGroup } from "@tabler/icons-vue";
import { accountSession } from "@/stores/accountSession";
import { peers } from "@/stores/collaboration";
import {
  clearTeamStreamLinkCache,
  fetchOnlineTeamUsers,
  fetchTeamUserProjects,
  type TeamOnlineUser,
  type TeamRemoteProject,
} from "@/lib/teamProjects";
import teamProjectCard from "./teamProjectCard.vue";
import teamCanvasViewer from "./teamCanvasViewer.vue";

const props = defineProps<{
  active: boolean;
}>();

const viewMode = ref<"users" | "projects" | "canvas">("users");
const onlineUsers = ref<TeamOnlineUser[]>([]);
const usersLoading = ref(false);
const usersError = ref("");

const selectedUser = ref<TeamOnlineUser | null>(null);
const memberProjects = ref<TeamRemoteProject[]>([]);
const projectsLoading = ref(false);
const projectsError = ref("");

const selectedProject = ref<TeamRemoteProject | null>(null);

let usersController: AbortController | null = null;
let projectsController: AbortController | null = null;
let presenceRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function getUserInitial(user: TeamOnlineUser): string {
  const label = (user.username || user.email || "U").trim();
  return label.slice(0, 1).toUpperCase();
}

async function loadOnlineUsers() {
  usersController?.abort();
  const controller = new AbortController();
  usersController = controller;
  usersLoading.value = true;
  usersError.value = "";
  try {
    const users = await fetchOnlineTeamUsers(controller.signal);
    if (controller.signal.aborted) return;
    onlineUsers.value = users;
  } catch (error) {
    if (controller.signal.aborted) return;
    usersError.value = error instanceof Error ? error.message : "获取局域网在线团队成员失败";
  } finally {
    if (usersController === controller) {
      usersLoading.value = false;
    }
  }
}

async function loadMemberProjects() {
  if (!selectedUser.value) return;
  projectsController?.abort();
  const controller = new AbortController();
  projectsController = controller;
  projectsLoading.value = true;
  projectsError.value = "";
  try {
    const result = await fetchTeamUserProjects(selectedUser.value.userId, controller.signal);
    if (controller.signal.aborted) return;
    selectedUser.value = result.user;
    memberProjects.value = result.projects;
  } catch (error) {
    if (controller.signal.aborted) return;
    memberProjects.value = [];
    projectsError.value = error instanceof Error ? error.message : "获取团队成员项目失败";
  } finally {
    if (projectsController === controller) {
      projectsLoading.value = false;
    }
  }
}

function openUserProjects(user: TeamOnlineUser) {
  selectedUser.value = user;
  selectedProject.value = null;
  memberProjects.value = [];
  projectsError.value = "";
  viewMode.value = "projects";
  void loadMemberProjects();
}

function openProjectCanvas(project: TeamRemoteProject) {
  selectedProject.value = project;
  viewMode.value = "canvas";
}

function backToUsers() {
  projectsController?.abort();
  selectedProject.value = null;
  selectedUser.value = null;
  memberProjects.value = [];
  projectsError.value = "";
  viewMode.value = "users";
  void loadOnlineUsers();
}

function backToProjects() {
  selectedProject.value = null;
  viewMode.value = "projects";
}

watch(
  () => props.active,
  active => {
    if (!active) return;
    if (viewMode.value === "users") {
      void loadOnlineUsers();
    } else if (viewMode.value === "projects" && selectedUser.value) {
      void loadMemberProjects();
    }
  },
  { immediate: true },
);

watch(
  peers,
  () => {
    if (!props.active || viewMode.value !== "users") return;
    if (presenceRefreshTimer) clearTimeout(presenceRefreshTimer);
    presenceRefreshTimer = setTimeout(() => {
      presenceRefreshTimer = null;
      if (props.active && viewMode.value === "users") {
        void loadOnlineUsers();
      }
    }, 600);
  },
);

const accountIdentityKey = computed(() => (
  `${accountSession.value.loggedIn}:${accountSession.value.userId ?? 0}:${accountSession.value.accountType}:${accountSession.value.team?.teamId ?? 0}`
));

watch(
  accountIdentityKey,
  (nextKey, prevKey) => {
    if (nextKey === prevKey) return;
    clearTeamStreamLinkCache();
    usersController?.abort();
    projectsController?.abort();
    onlineUsers.value = [];
    selectedUser.value = null;
    selectedProject.value = null;
    memberProjects.value = [];
    usersError.value = "";
    projectsError.value = "";
    viewMode.value = "users";
  },
);

onBeforeUnmount(() => {
  usersController?.abort();
  projectsController?.abort();
  if (presenceRefreshTimer) clearTimeout(presenceRefreshTimer);
});
</script>

<style lang="scss" scoped>
.teamProjectsPanel {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;

  .panelScroll {
    flex: 1;
    min-width: 0;
    min-height: 0;
    height: 100%;

    .panelInner {
      max-width: 1240px;
      margin-inline: auto;
      padding: 28px clamp(20px, 4vw, 56px) 56px;

      .sectionHeader {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        margin-bottom: 24px;

        .headerInfo {
          display: flex;
          flex-direction: column;
          gap: 6px;
          min-width: 0;

          .sectionTitle {
            margin: 0;
            font-size: 22px;
            font-weight: 600;
            line-height: 1.4;
          }

          .sectionDesc {
            margin: 0;
            font-size: 13px;
            color: var(--el-text-color-secondary);
            line-height: 1.5;
          }
        }

        .memberHeaderLeft {
          display: flex;
          flex-direction: column;
          gap: 12px;
          min-width: 0;

          .backLink {
            align-self: flex-start;
            padding-inline: 4px;
          }

          .memberBadge {
            display: flex;
            align-items: center;
            gap: 12px;
            min-width: 0;

            .memberMeta {
              display: flex;
              flex-direction: column;
              gap: 2px;
              min-width: 0;

              .memberName {
                margin: 0;
                font-size: 18px;
                font-weight: 600;
                line-height: 1.3;
              }

              .memberSub {
                margin: 0;
                font-size: 12px;
                color: var(--el-text-color-secondary);
              }
            }
          }
        }

        .buttonText {
          margin-left: 6px;
        }
      }

      .stateCard {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: 56px 24px;
        border: 1px dashed var(--el-border-color);
        border-radius: calc(var(--ui-radius) * 1.5);
        background: color-mix(in srgb, var(--el-bg-color) 75%, transparent);
        text-align: center;

        .emptyIcon {
          color: var(--el-text-color-placeholder);
        }

        .stateTitle {
          margin: 0;
          font-size: 15px;
          font-weight: 600;
          color: var(--el-text-color-primary);
        }

        .stateDesc {
          margin: 0;
          max-width: 460px;
          font-size: 13px;
          color: var(--el-text-color-secondary);
          line-height: 1.6;
        }

        .stateActions {
          display: flex;
          gap: 8px;
          margin-top: 6px;
        }

        &.errorCard .stateTitle {
          color: var(--el-color-danger);
        }
      }

      .userGrid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
        gap: 16px;

        .teamUserCard {
          display: flex;
          flex-direction: column;
          gap: 16px;
          min-width: 0;
          padding: 16px;
          border: 1px solid var(--el-border-color-lighter);
          border-radius: calc(var(--ui-radius) * 1.5);
          background: var(--el-bg-color);
          color: inherit;
          font: inherit;
          text-align: start;
          cursor: pointer;
          transition: border-color 160ms ease, box-shadow 160ms ease, transform 160ms ease;

          &:hover {
            border-color: var(--el-color-primary-light-5);
            box-shadow: 0 8px 24px color-mix(in srgb, var(--el-text-color-primary) 8%, transparent);
            transform: translateY(-2px);
          }

          &:focus-visible {
            outline: 2px solid var(--el-color-primary);
            outline-offset: 2px;
          }

          .userIdentity {
            display: flex;
            align-items: center;
            gap: 12px;
            min-width: 0;

            .userAvatar {
              flex-shrink: 0;
              background: var(--el-color-primary-light-8);
              color: var(--el-color-primary);
              font-weight: 600;
            }

            .userText {
              display: flex;
              flex-direction: column;
              gap: 3px;
              min-width: 0;

              .userName {
                font-size: 15px;
                font-weight: 600;
                color: var(--el-text-color-primary);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
              }

              .userEmail {
                font-size: 12px;
                color: var(--el-text-color-secondary);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
              }
            }
          }

          .userFooter {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding-top: 10px;
            border-top: 1px solid var(--el-border-color-extra-light);
            font-size: 12px;

            .lanStatus {
              display: inline-flex;
              align-items: center;
              gap: 6px;
              color: var(--el-color-success);
              font-weight: 500;

              .statusDot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: var(--el-color-success);
                box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-success) 20%, transparent);
              }

              .rttText {
                color: var(--el-text-color-secondary);
                font-weight: 400;
              }
            }

            .deviceCount {
              color: var(--el-text-color-secondary);
            }
          }
        }
      }

      .projectGrid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
        gap: 18px;
      }
    }
  }
}
</style>
