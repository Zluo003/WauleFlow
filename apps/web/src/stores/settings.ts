import axios from "axios";
import { normalizeLocale } from "@wauleflow/i18n";
import { computed, nextTick, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { getNodeModelKey, readNodeModels, subscribeNodeModels } from "@wauleflow/nodes-scaffold/nodeAi";
import { canvasShortcutFields, defaultCanvasShortcuts, getShortcutBindings, isShortcutAllowed, normalizeShortcut, type CanvasShortcuts } from "@/lib/canvasShortcuts";
import { resolveCanvasLayout } from "@/lib/canvasLayouts";
import { normalizeNodeMenu, type StoredNodeMenuItem } from "@wauleflow/server/nodeMenu";
import { nodeToolPermissionsSchema } from "@wauleflow/tool-canvas/runtime";
import type { ThinkingLevel } from "@wauleflow/server/modelReasoning";
import "element-plus/es/components/message/style/css";

export const settings = ref<Record<string, unknown>>({});
export const agentNodeToolPermissions = computed(() => nodeToolPermissionsSchema.parse(settings.value.agentNodeTools ?? {}));
// ACT: 页面在 loadSettings 完成后才挂载，加载标记仅保留在设置初始化与自动保存内部。
let settingsReady = false;
let saveQueue = Promise.resolve();
let applyingSettings = false;
let settingsRevision: number | undefined;

export const settingsStorage = {
  getItem(key: string) {
    const stores = settings.value.stores as Record<string, unknown> | undefined;
    if (stores && Object.hasOwn(stores, key)) return JSON.stringify(stores[key]);
    // ACT: 兼容读取更名前遗留的旧键名，并迁入新键。
    const legacyKeys = key.startsWith("wauleflow.")
      ? [`yingflow.${key.slice("wauleflow.".length)}`, `toonflow.${key.slice("wauleflow.".length)}`]
      : [];
    for (const legacyKey of legacyKeys) {
      if (stores && Object.hasOwn(stores, legacyKey)) {
        const serialized = JSON.stringify(stores[legacyKey]);
        settingsStorage.setItem(key, serialized);
        return serialized;
      }
    }
    // ACT: 只迁移当前来源可读取的旧缓存，保留原值；不同端口的 localStorage 不能互读。
    let value = localStorage.getItem(key);
    for (const legacyKey of legacyKeys) {
      if (value !== null) break;
      value = localStorage.getItem(legacyKey);
    }
    if (value !== null) settingsStorage.setItem(key, value);
    return value;
  },
  setItem(key: string, value: string) {
    settings.value.stores = { ...(settings.value.stores as Record<string, unknown> | undefined), [key]: JSON.parse(value) };
  },
};

export const defaultUiSettings = { theme: "dark", language: "system", primaryColor: "#409eff", fontScale: 100, mobileScale: 75, radius: 8, startupAnimation: true };
export const uiSettings = computed(() => {
  const raw = settings.value.ui;
  const ui = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    language: normalizeLocale(ui.language) ?? "system" as const,
    theme: ui.theme === "light" || ui.theme === "dark" || ui.theme === "system" ? ui.theme : defaultUiSettings.theme,
    primaryColor: typeof ui.primaryColor === "string" && /^#[\da-f]{6}$/i.test(ui.primaryColor) ? ui.primaryColor : defaultUiSettings.primaryColor,
    fontScale: typeof ui.fontScale === "number" && Number.isFinite(ui.fontScale) ? Math.min(125, Math.max(85, ui.fontScale)) : defaultUiSettings.fontScale,
    mobileScale: typeof ui.mobileScale === "number" && Number.isFinite(ui.mobileScale) ? Math.min(100, Math.max(50, ui.mobileScale)) : defaultUiSettings.mobileScale,
    radius: typeof ui.radius === "number" && Number.isFinite(ui.radius) ? Math.min(16, Math.max(0, ui.radius)) : defaultUiSettings.radius,
    startupAnimation: ui.startupAnimation !== false,
  };
});

export function updateUiSettings(patch: Partial<typeof defaultUiSettings>) {
  const current = settings.value.ui;
  settings.value = { ...settings.value, ui: { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}), ...patch } };
}

export const generalSettings = computed(() => {
  const raw = settings.value.general;
  const general = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const shortcuts = general.canvasShortcuts && typeof general.canvasShortcuts === "object" && !Array.isArray(general.canvasShortcuts)
    ? general.canvasShortcuts as Record<string, unknown> : {};
  const wheelZoomMigrated = general.wheelZoomMigrated === true;
  const savedBindings = new Map(canvasShortcutFields.flatMap(field => {
    const value = shortcuts[field.id];
    const binding = typeof value === "string" ? normalizeShortcut(value) : undefined;
    // ACT: 默认滚轮缩放改为直接滚轮（None）后，对升级前顺带持久化过旧默认值 Ctrl 的存量配置做一次平滑迁移。
    if (field.id === "zoom" && binding === "Ctrl" && !wheelZoomMigrated) return [];
    return binding !== undefined && isShortcutAllowed(field, binding) ? [[field.id, binding] as const] : [];
  }));
  return {
    nodeMenu: normalizeNodeMenu(general.nodeMenu),
    agentNotificationsEnabled: general.agentNotificationsEnabled !== false,
    assetFoldersExpanded: general.assetFoldersExpanded === true,
    canvasLayoutMode: resolveCanvasLayout(general.canvasLayoutMode),
    canvasCompositingEnabled: general.canvasCompositingEnabled === true,
    canvasEdgeAnimationEnabled: general.canvasEdgeAnimationEnabled !== false,
    canvasEdgeColorMode: general.canvasEdgeColorMode === "none" || general.canvasEdgeColorMode === "custom" ? general.canvasEdgeColorMode : "theme",
    canvasEdgeColor: typeof general.canvasEdgeColor === "string" && /^#[\da-f]{6}$/i.test(general.canvasEdgeColor) ? general.canvasEdgeColor : defaultUiSettings.primaryColor,
    canvasShortcuts: Object.fromEntries(canvasShortcutFields.map(field => {
      if (savedBindings.has(field.id)) return [field.id, savedBindings.get(field.id)];
      const binding = defaultCanvasShortcuts[field.id];
      const conflicts = canvasShortcutFields.some(other => other.gesture === field.gesture
        && getShortcutBindings(savedBindings.get(other.id) ?? "").some(value => getShortcutBindings(binding).includes(value)));
      return [field.id, conflicts ? "" : binding];
    })) as CanvasShortcuts,
  };
});

export function updateGeneralSettings(patch: Omit<Partial<typeof generalSettings.value>, "nodeMenu"> & { nodeMenu?: StoredNodeMenuItem[] }) {
  const current = settings.value.general;
  const nextGeneral = {
    ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
    ...patch,
    ...(patch.canvasShortcuts ? { wheelZoomMigrated: true } : {}),
  };
  settings.value = { ...settings.value, general: nextGeneral };
}

type MediaCostReminder = { remindersEnabled: boolean; reminderAmount: number };

function isSettingsRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function getMediaCostReminder(providerId?: string): MediaCostReminder {
  const reminders = settings.value.mediaCostReminders;
  const saved = providerId !== undefined && isSettingsRecord(reminders) && Object.hasOwn(reminders, providerId) ? reminders[providerId] : undefined;
  const preference = isSettingsRecord(saved) ? saved : {};
  const amount = preference.reminderAmount;
  return {
    remindersEnabled: preference.remindersEnabled !== false,
    reminderAmount: typeof amount === "number" && Number.isFinite(amount) && amount >= 0 ? amount : 30,
  };
}

export async function saveMediaCostReminder(providerId: string, preference: MediaCostReminder) {
  if (typeof providerId !== "string" || !providerId.trim()) throw new Error("供应商 ID 无效");
  if (!preference || typeof preference.remindersEnabled !== "boolean" || !Number.isFinite(preference.reminderAmount) || preference.reminderAmount < 0) {
    throw new Error("当前供应商配置格式无效");
  }
  const { remindersEnabled, reminderAmount } = preference;
  await saveSettings(current => {
    const reminders = current.mediaCostReminders;
    if (reminders !== undefined && !isSettingsRecord(reminders)) throw new Error("媒体供应商配置格式无效");
    const saved = reminders && Object.hasOwn(reminders, providerId) ? reminders[providerId] : undefined;
    if (isSettingsRecord(saved) && saved.remindersEnabled === remindersEnabled && saved.reminderAmount === reminderAmount) return;
    return { mediaCostReminders: { ...reminders, [providerId]: { remindersEnabled, reminderAmount } } };
  });
}

export const privacySettings = computed(() => {
  const raw = settings.value.privacy;
  const privacy = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return {
    dataCollectionEnabled: privacy.dataCollectionEnabled !== false,
    anonymousId: typeof privacy.anonymousId === "string" ? privacy.anonymousId : "",
  };
});

type ResolvedAiModel = { providerId: string; providerLabel: string; modelId: string; routeId?: string; label: string; contextWindow: number; reasoningLevels: ThinkingLevel[] };
const availableModels = ref<ResolvedAiModel[]>([]);
export const modelChoices = computed(() => availableModels.value.map(model => ({ ...model, value: getNodeModelKey(model) })));

function applyModelReasoning(models: ResolvedAiModel[]) {
  availableModels.value = models;
}

let modelRefreshSeq = 0;
let pendingModelRefresh = false;
let modelRefreshScheduled = false;

export async function refreshModelChoices(fresh = false, signal?: AbortSignal) {
  if (fresh) pendingModelRefresh = false;
  const seq = ++modelRefreshSeq;
  const models = await readNodeModels<ResolvedAiModel>("language", signal, fresh);
  if (seq === modelRefreshSeq) applyModelReasoning(models);
}

subscribeNodeModels(type => {
  if (type !== "language") return;
  if (!settingsReady) {
    pendingModelRefresh = true;
    return;
  }
  if (modelRefreshScheduled) return;
  modelRefreshScheduled = true;
  queueMicrotask(() => {
    modelRefreshScheduled = false;
    void refreshModelChoices(true).catch(error => { ElMessage.error(error instanceof Error ? error.message : "读取模型推理等级失败"); });
  });
});

export async function loadSettings() {
  if (settingsReady) return;
  const { data, headers } = await axios.get("/api/settings/get", { headers: { "Cache-Control": "no-cache", "x-wauleflow-workspace": "1" } });
  if (settingsReady) return;
  if (data.code !== 200 || !data.data || typeof data.data !== "object" || Array.isArray(data.data)) {
    throw new Error("读取设置失败");
  }
  settings.value = data.data;
  settingsRevision = headers["x-wauleflow-settings-revision"] === undefined ? undefined : Number(headers["x-wauleflow-settings-revision"]);
  const forceFresh = pendingModelRefresh;
  pendingModelRefresh = false;
  try {
    await refreshModelChoices(forceFresh);
  } catch (error) {
    // ACT: 启动阶段网关暂时不可达时降级为空列表，不阻塞应用进入界面。
    console.warn("初始化模型目录失败，已降级为空列表：", error);
  }
  // 等初始化引发的监听执行完，再允许自动保存。
  await nextTick();
  settingsReady = true;
  if (pendingModelRefresh) {
    pendingModelRefresh = false;
    void refreshModelChoices(true).catch(() => {});
  }
}

export function saveSettings(update?: (current: Record<string, unknown>) => Record<string, unknown> | undefined, signal?: AbortSignal) {
  // ACT: 队列内读取最新配置再计算变更，确认成功后发布；仅协调当前页面的保存。
  const saving = saveQueue.then(async () => {
    signal?.throwIfAborted();
    const patch = update?.(settings.value);
    if (update && !patch) return false;
    const requestedSettings = { ...settings.value, ...patch };
    const requestedNodeMenu = JSON.stringify(((patch?.general ?? settings.value.general) as { nodeMenu?: unknown } | undefined)?.nodeMenu);
    const { data, headers } = await axios.put<{ code: number; data: { nodeMenu?: StoredNodeMenuItem[] | null; aiModels?: ResolvedAiModel[] } | null }>(
      "/api/settings/save", { settings: requestedSettings, ...(settingsRevision === undefined ? {} : { expectedRevision: settingsRevision }) }, { signal, headers: { "x-wauleflow-workspace": "1" } },
    );
    signal?.throwIfAborted();
    if (data.code !== 200) throw new Error("保存设置失败");
    if (headers["x-wauleflow-settings-revision"] !== undefined) settingsRevision = Number(headers["x-wauleflow-settings-revision"]);
    const savedPatch = { ...patch };
    if (Object.keys(savedPatch).length) {
      applyingSettings = true;
      try { settings.value = { ...settings.value, ...savedPatch }; }
      finally { applyingSettings = false; }
    }
    if (data.data && Object.hasOwn(data.data, "nodeMenu")
      && requestedNodeMenu === JSON.stringify((settings.value.general as { nodeMenu?: unknown } | undefined)?.nodeMenu)
      && requestedNodeMenu !== JSON.stringify(data.data.nodeMenu ?? undefined)) {
      applyingSettings = true;
      try {
        const general = { ...(settings.value.general as Record<string, unknown> | undefined) };
        if (data.data.nodeMenu?.length) general.nodeMenu = data.data.nodeMenu;
        else delete general.nodeMenu;
        settings.value = { ...settings.value, general };
      } finally { applyingSettings = false; }
    }
    return true;
  });
  saveQueue = saving.then(() => {}, () => {});
  return saving;
}

watch(settings, () => {
  if (!settingsReady || applyingSettings) return;
  void saveSettings().catch(error => {
    ElMessage.error(axios.isAxiosError(error) && error.response?.status === 409
      ? "设置已更新，请重新读取后保存" : "设置保存失败，请稍后重试");
  });
}, { deep: true, flush: "sync" });
