import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import axios from "axios";
import type { AgentAttachment } from "@/components/agent/types";
import { accountSession, sessionLoaded, type AccountType } from "@/stores/accountSession";

export type Project = {
  directory: string;
  name: string;
  lastOpenedAt: number;
  ownerUserId?: number;
  ownerAccountType?: AccountType;
  ownerTeamId?: number;
};

function isUnownedProject(item: Project): boolean {
  return item.ownerUserId === undefined && item.ownerAccountType === undefined && item.ownerTeamId === undefined;
}

function getCurrentAccountOwnership(): Pick<Project, "ownerUserId" | "ownerAccountType" | "ownerTeamId"> {
  const session = accountSession.value;
  if (!session.loggedIn || !session.userId) return {};
  return {
    ownerUserId: session.userId,
    ownerAccountType: session.accountType,
    ...(session.accountType !== "personal" && session.team?.teamId ? { ownerTeamId: session.team.teamId } : {}),
  };
}

function belongsToCurrentAccount(item: Project): boolean {
  const session = accountSession.value;
  if (!session.loggedIn || !session.userId) {
    return isUnownedProject(item);
  }
  if (isUnownedProject(item)) return true;
  if (item.ownerUserId !== session.userId) return false;
  if (session.accountType === "personal") {
    return item.ownerAccountType === "personal" || (item.ownerAccountType === undefined && item.ownerTeamId === undefined);
  }
  if (item.ownerAccountType === "personal") return false;
  if (session.team?.teamId && item.ownerTeamId && item.ownerTeamId !== session.team.teamId) return false;
  return true;
}

export const useWorkspaceStore = defineStore("workspace", () => {
  const project = ref<Project | null>(null);
  // 底层持久化全量列表（含同机多账号的项目归属字段），对外通过 projectList 按当前登录账号隔离过滤。
  const storedProjects = ref<Project[]>([]);
  const projectList = computed<Project[]>(() => storedProjects.value.filter(belongsToCurrentAccount));
  const projectLoading = ref(false);
  const projectLoadingDrawn = ref(false);
  const projectLoadingVisible = ref(false);
  const pendingAgentMessage = ref<{ directory: string; prompt: string; attachments?: AgentAttachment[]; model: string; reasoningEffort: string } | null>(null);
  // 白模预演打开过的场景文件夹，与普通项目列表分开；最近打开的排在最前。
  const sceneList = ref<Project[]>([]);

  function claimUnownedProjects() {
    const ownership = getCurrentAccountOwnership();
    if (!sessionLoaded.value || !ownership.ownerUserId) return;
    if (!storedProjects.value.some(isUnownedProject)) return;
    storedProjects.value = storedProjects.value.map(item => (
      isUnownedProject(item) ? { ...item, ...ownership } : item
    ));
    if (project.value && isUnownedProject(project.value)) {
      project.value = { ...project.value, ...ownership };
    }
  }

  watch(
    [
      () => sessionLoaded.value,
      () => accountSession.value.loggedIn,
      () => accountSession.value.userId,
      () => accountSession.value.accountType,
      () => accountSession.value.team?.teamId,
    ],
    () => {
      claimUnownedProjects();
      if (project.value && !belongsToCurrentAccount(project.value)) {
        project.value = null;
        pendingAgentMessage.value = null;
      }
    },
    { immediate: true },
  );

  // directory 须为服务端规范化后的目录，避免同一文件夹不同写法重复入列。
  function addScene(directory: string) {
    const existing = sceneList.value.find(item => item.directory === directory);
    const name = existing?.name || directory.split(/[\\/]/).filter(Boolean).at(-1) || directory;
    sceneList.value = [{ directory, name, lastOpenedAt: Date.now() }, ...sceneList.value.filter(item => item.directory !== directory)];
  }

  function renameScene(path: string, name: string) {
    const target = sceneList.value.find(item => item.directory === path);
    if (target && name.trim()) target.name = name.trim();
  }

  // 只从列表移除，不删除场景文件夹。
  function removeScene(path: string) {
    sceneList.value = sceneList.value.filter(item => item.directory !== path);
  }

  async function addProject(path: string, name?: string, signal?: AbortSignal, previousDirectory = path) {
    const { data } = await axios.get<{ code: number; data?: { directory: string }; message?: string }>("/api/workspaces/check", {
      params: { directory: path }, headers: { "x-wauleflow-workspace": "1" }, signal,
    });
    signal?.throwIfAborted();
    if (data.code !== 200 || !data.data?.directory) throw new Error(data.message || "工作目录校验失败");
    const checkedDirectory = data.data.directory;
    const ownership = getCurrentAccountOwnership();
    const existing = projectList.value.find(item => item.directory === previousDirectory)
      ?? projectList.value.find(item => item.directory === checkedDirectory);
    const added: Project = {
      directory: checkedDirectory,
      name: name?.trim() || existing?.name || checkedDirectory.split(/[\\/]/).filter(Boolean).at(-1) || checkedDirectory,
      lastOpenedAt: Date.now(),
      ...ownership,
    };
    storedProjects.value = [
      added,
      ...storedProjects.value.filter(item => (
        !belongsToCurrentAccount(item)
        || (item.directory !== previousDirectory && item.directory !== checkedDirectory)
      )),
    ];
    return added;
  }

  async function openProject(path: string, previousDirectory = path, signal?: AbortSignal) {
    project.value = await addProject(path, undefined, signal, previousDirectory);
    pendingAgentMessage.value = null;
  }

  function renameProject(path: string, name: string) {
    const target = storedProjects.value.find(item => belongsToCurrentAccount(item) && item.directory === path);
    if (!target || !name.trim()) return;
    target.name = name.trim();
    if (project.value?.directory === path) project.value = { ...target };
  }

  function removeProject(path: string) {
    storedProjects.value = storedProjects.value.filter(item => !(belongsToCurrentAccount(item) && item.directory === path));
    if (project.value?.directory === path) project.value = null;
  }

  return {
    project,
    storedProjects,
    projectList,
    sceneList,
    projectLoading,
    projectLoadingDrawn,
    projectLoadingVisible,
    pendingAgentMessage,
    addProject,
    addScene,
    renameScene,
    removeScene,
    openProject,
    renameProject,
    removeProject,
  };
}, {
  persist: {
    key: "wauleflow.projectList",
    pick: ["project", "storedProjects", "sceneList"],
    serializer: {
      serialize(state) {
        return JSON.stringify({
          project: state.project,
          projectList: state.storedProjects,
          sceneList: state.sceneList,
        });
      },
      deserialize(raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return {
          project: parsed.project ?? null,
          storedProjects: Array.isArray(parsed.storedProjects)
            ? parsed.storedProjects
            : Array.isArray(parsed.projectList) ? parsed.projectList : [],
          sceneList: Array.isArray(parsed.sceneList) ? parsed.sceneList : [],
        };
      },
    },
  },
});
