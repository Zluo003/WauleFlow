<template>
  <div class="localEnginePanel">
    <el-segmented v-model="activeTab" class="engineTabs" :options="tabOptions" />
    <localModels v-if="activeTab === 'models'" :visible="props.visible !== false && activeTab === 'models'" />
    <ffmpeg v-else-if="activeTab === 'ffmpeg'" :visible="props.visible !== false && activeTab === 'ffmpeg'" />
    <section v-else class="skillSection" aria-label="技能管理">
      <div class="skillSubTabs" role="tablist" aria-label="技能管理视图">
        <button
          type="button"
          role="tab"
          class="subTabButton"
          :class="{ active: skillSubTab === 'installed' }"
          :aria-selected="skillSubTab === 'installed'"
          @click="skillSubTab = 'installed'">
          <span>已安装技能</span>
          <span v-if="items.length" class="tabCount">{{ items.length }}</span>
        </button>
        <el-badge :value="updatableCount" :max="99" :hidden="updatableCount === 0" class="updateBadge">
          <button
            type="button"
            role="tab"
            class="subTabButton"
            :class="{ active: skillSubTab === 'official' }"
            :aria-selected="skillSubTab === 'official'"
            @click="switchToOfficialTab">
            <span>官方技能库</span>
          </button>
        </el-badge>
      </div>

      <template v-if="skillSubTab === 'installed'">
        <div class="skillToolbar">
          <el-input v-model="searchQuery" class="searchInput" :prefixIcon="IconSearch" placeholder="搜索已创建或安装的技能" clearable />
          <el-button :icon="IconRefresh" :loading="loading" @click="refreshAllSkills">刷新</el-button>
        </div>
        <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" showIcon />
        <div v-loading="loading" class="skillList">
          <el-card v-for="item in filteredItems" :key="item.key" class="skillCard" shadow="never">
            <div class="cardHeader">
              <div class="cardTitle">
                <h4>{{ item.displayName }}</h4>
                <template v-if="item.official">
                  <el-tag size="small" type="primary" effect="light">官方</el-tag>
                  <el-tag v-if="item.official.installedVersion || item.version" size="small" type="info" effect="plain">v{{ item.official.installedVersion || item.version }}</el-tag>
                  <el-tag v-if="item.official.locallyModified" size="small" type="warning" effect="plain">已自定义</el-tag>
                  <el-tag v-if="item.official.hasUpdate" size="small" type="danger" effect="light">有新版{{ item.official.remoteVersion ? ` v${item.official.remoteVersion}` : "" }}</el-tag>
                </template>
                <template v-else>
                  <el-tag size="small" type="success" effect="plain">技能</el-tag>
                  <el-tag v-if="item.version" size="small" type="info" effect="plain">v{{ item.version }}</el-tag>
                </template>
              </div>
              <div class="cardActions">
                <el-button
                  v-if="item.official?.updateStatus === 'update_available'"
                  size="small"
                  type="primary"
                  plain
                  :loading="installingSlug === item.official.slug"
                  :disabled="!!installingSlug"
                  @click="installOfficialSkill(item.official.slug, 'update', item.displayName)">
                  热更新
                </el-button>
                <el-button
                  v-else-if="item.official?.updateStatus === 'modified_update_available'"
                  size="small"
                  type="warning"
                  plain
                  @click="openDiffDialog(item.official.slug, item.displayName)">
                  查看新版对比
                </el-button>
                <el-button size="small" @click="editingSkill = item">编辑</el-button>
                <el-button
                  size="small"
                  :loading="exportingKey === item.key"
                  @click="exportSkill(item)">
                  导出
                </el-button>
                <el-button
                  size="small"
                  type="danger"
                  plain
                  :loading="removingKey === item.key"
                  @click="removeSkill(item)">
                  删除
                </el-button>
                <el-switch
                  :modelValue="item.enabled !== false"
                  size="small"
                  :loading="togglingKey === item.key"
                  :aria-label="`启用 ${item.displayName}`"
                  @change="(value) => toggleEnabled(item, value === true)" />
              </div>
            </div>
            <p v-if="item.description" class="cardDescription">{{ item.description }}</p>
            <el-alert v-if="item.loadError" class="cardError" :title="item.loadError" type="error" :closable="false" showIcon />
          </el-card>
          <el-empty v-if="!loading && !filteredItems.length" :description="searchQuery.trim() ? '暂无匹配的技能' : '暂无已创建或安装的技能'" />
        </div>
      </template>

      <template v-else>
        <p class="officialNotice">安装在 WauleFlow 的技能可直接自由编辑调优；未修改的官方技能会自动热更新，已调优的技能绝不会被覆盖；启用后内置 Agent 与通过 MCP 接入的外部智能体实时共享。</p>
        <div class="skillToolbar">
          <el-input v-model="officialSearchQuery" class="searchInput" :prefixIcon="IconSearch" placeholder="搜索官方技能名称、标识或简介" clearable />
          <el-select v-model="officialCategory" class="categorySelect" placeholder="全部分类" valueOnClear="" clearable aria-label="按分类筛选官方技能">
            <el-option label="全部分类" value="" />
            <el-option v-for="category in officialCategories" :key="category" :label="category" :value="category" />
          </el-select>
          <el-button :icon="IconRefresh" :loading="officialLoading" @click="loadOfficialSkills(true, true)">检查更新</el-button>
        </div>
        <el-alert v-if="officialError" :title="officialError" type="error" :closable="false" showIcon />
        <el-alert v-else-if="officialRemoteError" :title="officialRemoteError" type="warning" :closable="false" showIcon />
        <div v-loading="officialLoading" class="skillList">
          <el-card v-for="item in filteredOfficialItems" :key="item.slug" class="skillCard" shadow="never">
            <div class="cardHeader">
              <div class="cardTitle">
                <h4>{{ item.displayName }}</h4>
                <span class="skillSlug">{{ item.slug }}</span>
                <el-tag v-if="item.recommended" size="small" type="warning" effect="light">推荐</el-tag>
                <el-tag v-if="item.category" size="small" type="info" effect="plain">{{ item.category }}</el-tag>
                <el-tag size="small" type="info" effect="plain">v{{ item.version }}</el-tag>
                <el-tag v-if="item.updateStatus === 'up_to_date'" size="small" type="success" effect="plain">已安装</el-tag>
                <el-tag v-else-if="item.updateStatus === 'modified_up_to_date'" size="small" type="warning" effect="plain">已自定义</el-tag>
                <el-tag v-else-if="item.updateStatus === 'update_available'" size="small" type="primary" effect="light">有新版</el-tag>
                <el-tag v-else-if="item.updateStatus === 'modified_update_available'" size="small" type="danger" effect="light">已自定义 · 有新版</el-tag>
              </div>
              <div class="cardActions">
                <template v-if="item.updateStatus === 'not_installed'">
                  <el-button
                    size="small"
                    type="primary"
                    :loading="installingSlug === item.slug"
                    :disabled="!!installingSlug"
                    @click="installOfficialSkill(item.slug, 'install', item.displayName)">
                    安装
                  </el-button>
                </template>
                <template v-else-if="item.updateStatus === 'update_available'">
                  <el-button
                    size="small"
                    type="primary"
                    :loading="installingSlug === item.slug"
                    :disabled="!!installingSlug"
                    @click="installOfficialSkill(item.slug, 'update', item.displayName)">
                    更新至 v{{ item.version }}
                  </el-button>
                  <el-button size="small" @click="openEditorBySlug(item.slug)">编辑调优</el-button>
                </template>
                <template v-else-if="item.updateStatus === 'modified_update_available'">
                  <el-button size="small" type="warning" plain @click="openDiffDialog(item.slug, item.displayName)">查看新版对比</el-button>
                  <el-button size="small" @click="openEditorBySlug(item.slug)">编辑调优</el-button>
                </template>
                <template v-else>
                  <el-button size="small" disabled>已安装</el-button>
                  <el-button size="small" @click="openEditorBySlug(item.slug)">编辑调优</el-button>
                </template>
              </div>
            </div>
            <p v-if="item.description" class="cardDescription">{{ item.description }}</p>
            <p v-if="item.changelog" class="cardChangelog"><span>更新说明：</span>{{ item.changelog }}</p>
            <div class="cardMeta">
              <span>{{ item.fileCount }} 个文件</span>
              <span>{{ formatPackageSize(item.packageSize) }}</span>
              <span v-if="item.installedVersion && item.installedVersion !== item.version">当前 v{{ item.installedVersion }}</span>
              <span v-if="formatUpdatedAt(item.updatedAt)">更新于 {{ formatUpdatedAt(item.updatedAt) }}</span>
            </div>
          </el-card>
          <el-empty v-if="!officialLoading && !filteredOfficialItems.length" :description="officialSearchQuery.trim() || officialCategory ? '暂无匹配的官方技能' : '暂无可用官方技能'" />
        </div>
      </template>
    </section>
    <skillEditorDialog v-if="editingSkill" :skill="editingSkill" @saved="refreshAllSkills" @closed="editingSkill = undefined" />
    <officialSkillDiffDialog
      v-if="diffTarget"
      :slug="diffTarget.slug"
      :displayName="diffTarget.displayName"
      @resolved="refreshAllSkills"
      @closed="diffTarget = undefined" />
  </div>
</template>

<script setup lang="ts">
import axios from "axios";
import { computed, ref, shallowRef, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconRefresh, IconSearch } from "@tabler/icons-vue";
import saveFile from "@/lib/saveFile";
import ffmpeg from "./ffmpeg.vue";
import localModels from "./localModels.vue";
import officialSkillDiffDialog from "./officialSkillDiffDialog.vue";
import skillEditorDialog from "./skillEditorDialog.vue";
import type { LocalSkillOfficialMeta, OfficialSkillInstallMode, OfficialSkillItem, OfficialSkillUpdateStatus, Plugin } from "./types";

const props = defineProps<{ visible?: boolean }>();
const activeTab = ref<"models" | "ffmpeg" | "skills">("models");
const tabOptions = [
  { label: "本地模型", value: "models" },
  { label: "FFmpeg", value: "ffmpeg" },
  { label: "技能管理", value: "skills" },
];
const skillSubTab = ref<"installed" | "official">("installed");
const items = ref<Plugin[]>([]);
const loading = ref(false);
const loadError = ref("");
const searchQuery = ref("");
const togglingKey = ref("");
const exportingKey = ref("");
const removingKey = ref("");
const editingSkill = shallowRef<Plugin>();

const officialItems = ref<OfficialSkillItem[]>([]);
const officialLoaded = ref(false);
const officialLoading = ref(false);
const officialError = ref("");
const officialRemoteError = ref("");
const officialSearchQuery = ref("");
const officialCategory = ref("");
const installingSlug = ref("");
const diffTarget = shallowRef<{ slug: string; displayName: string }>();

const headers = { "x-wauleflow-workspace": "1" };

const filteredItems = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter(item =>
    `${item.displayName} ${item.name} ${item.description ?? ""}`.toLowerCase().includes(query),
  );
});

const officialCategories = computed(() => {
  const seen = new Set<string>();
  for (const item of officialItems.value) {
    const category = item.category.trim();
    if (category) seen.add(category);
  }
  return [...seen];
});

const filteredOfficialItems = computed(() => {
  const query = officialSearchQuery.value.trim().toLowerCase();
  const category = (officialCategory.value ?? "").trim();
  return officialItems.value.filter(item => {
    if (category && item.category.trim() !== category) return false;
    if (!query) return true;
    return `${item.displayName} ${item.slug} ${item.description} ${item.category}`.toLowerCase().includes(query);
  });
});

const updatableCount = computed(() => {
  const slugs = new Set<string>();
  for (const item of officialItems.value) {
    if (item.hasUpdate) slugs.add(item.slug);
  }
  for (const item of items.value) {
    if (item.official?.hasUpdate) slugs.add(item.official.slug);
  }
  return slugs.size;
});

type RawSkillEntry = {
  name: string;
  displayName?: string;
  description?: string;
  version?: string;
  enabled?: boolean;
  builtin?: boolean;
  loadError?: string;
  official?: Record<string, unknown>;
};

const validUpdateStatuses = new Set<OfficialSkillUpdateStatus>([
  "not_installed",
  "up_to_date",
  "update_available",
  "modified_up_to_date",
  "modified_update_available",
]);

function asString(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function asNumber(value: unknown, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback = false) {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeLocalOfficialMeta(raw: unknown): LocalSkillOfficialMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const slug = asString(record.slug).trim();
  if (!slug) return undefined;
  const locallyModified = asBoolean(record.locallyModified ?? record.locally_modified);
  const hasUpdate = asBoolean(record.hasUpdate ?? record.has_update);
  const rawStatus = asString(record.updateStatus ?? record.update_status) as OfficialSkillUpdateStatus;
  const updateStatus: LocalSkillOfficialMeta["updateStatus"] =
    rawStatus !== "not_installed" && validUpdateStatuses.has(rawStatus)
      ? rawStatus
      : hasUpdate
        ? (locallyModified ? "modified_update_available" : "update_available")
        : (locallyModified ? "modified_up_to_date" : "up_to_date");
  const remoteVersion = asString(record.remoteVersion ?? record.remote_version).trim() || undefined;
  const changelog = asString(record.changelog).trim() || undefined;
  return {
    slug,
    installedVersion: asString(record.installedVersion ?? record.installed_version).trim(),
    ...(remoteVersion ? { remoteVersion } : {}),
    ...(changelog ? { changelog } : {}),
    locallyModified,
    hasUpdate,
    updateStatus,
  };
}

function normalizeOfficialSkillItem(raw: unknown): OfficialSkillItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const slug = asString(record.slug).trim();
  if (!slug) return null;
  const installed = asBoolean(record.installed);
  const locallyModified = asBoolean(record.locallyModified ?? record.locally_modified);
  const hasUpdate = asBoolean(record.hasUpdate ?? record.has_update);
  const rawStatus = asString(record.updateStatus ?? record.update_status) as OfficialSkillUpdateStatus;
  const updateStatus: OfficialSkillUpdateStatus = validUpdateStatuses.has(rawStatus)
    ? rawStatus
    : !installed
      ? "not_installed"
      : hasUpdate
        ? (locallyModified ? "modified_update_available" : "update_available")
        : (locallyModified ? "modified_up_to_date" : "up_to_date");
  const installedVersion = asString(record.installedVersion ?? record.installed_version).trim() || undefined;
  return {
    id: asNumber(record.id),
    slug,
    displayName: asString(record.displayName ?? record.display_name, slug).trim() || slug,
    description: asString(record.description).trim(),
    category: asString(record.category).trim(),
    version: asString(record.version, "1.0.0").trim() || "1.0.0",
    changelog: asString(record.changelog).trim(),
    recommended: asBoolean(record.recommended),
    sortOrder: asNumber(record.sortOrder ?? record.sort_order),
    packageSize: asNumber(record.packageSize ?? record.package_size),
    contentSha256: asString(record.contentSha256 ?? record.content_sha256),
    fileCount: Math.max(1, asNumber(record.fileCount ?? record.file_count, 1)),
    updatedAt: asString(record.updatedAt ?? record.updated_at),
    installed,
    enabled: asBoolean(record.enabled, true),
    ...(installedVersion ? { installedVersion } : {}),
    locallyModified,
    hasUpdate,
    updateStatus,
  };
}

function formatPackageSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUpdatedAt(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (num: number) => String(num).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function loadUserSkills() {
  loading.value = true;
  loadError.value = "";
  try {
    const { data } = await axios.get<{ code: number; data: RawSkillEntry[]; message?: string }>("/api/skills/get", { headers });
    if (data.code !== 200) throw new Error(data.message || "读取技能列表失败");
    const entries = Array.isArray(data.data) ? data.data : [];
    items.value = entries
      .filter(entry => !entry.builtin)
      .map(entry => ({
        key: `skill:${entry.name}`,
        type: "skill",
        name: entry.name,
        displayName: entry.displayName || entry.name,
        description: entry.description,
        version: entry.version,
        enabled: entry.enabled !== false,
        builtin: false,
        canConfigure: false,
        canManage: true,
        loadError: entry.loadError,
        official: normalizeLocalOfficialMeta(entry.official),
      }));
  } catch (error) {
    loadError.value = axios.isAxiosError<{ message?: string }>(error)
      ? error.response?.data?.message || error.message
      : error instanceof Error ? error.message : "读取技能列表失败";
  } finally {
    loading.value = false;
  }
}

async function loadOfficialSkills(refresh = false, notifyResult = false) {
  officialLoading.value = true;
  officialError.value = "";
  officialRemoteError.value = "";
  try {
    const { data } = await axios.get<{ code: number; data?: Record<string, unknown>; message?: string }>("/api/skills/official/list", {
      params: refresh ? { refresh: 1 } : undefined,
      headers,
    });
    if (data.code !== 200 || !data.data) throw new Error(data.message || "读取官方技能库失败");
    const payload = data.data;
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    officialItems.value = rawItems
      .map(normalizeOfficialSkillItem)
      .filter((item): item is OfficialSkillItem => item !== null);
    officialLoaded.value = true;
    syncLocalOfficialStatus(officialItems.value);
    if (officialCategory.value && !officialCategories.value.includes(officialCategory.value)) {
      officialCategory.value = "";
    }
    const remoteError = asString(payload.remoteError ?? payload.remote_error).trim();
    if (remoteError) officialRemoteError.value = remoteError;
    const rawAutoUpdated = payload.autoUpdated ?? payload.auto_updated;
    const autoUpdated = Array.isArray(rawAutoUpdated)
      ? rawAutoUpdated.filter((slug): slug is string => typeof slug === "string" && slug.trim().length > 0)
      : [];
    if (autoUpdated.length > 0) {
      const displayNames = autoUpdated.map(slug => officialItems.value.find(item => item.slug === slug)?.displayName || slug);
      ElMessage.success(`已自动热更新 ${autoUpdated.length} 个官方技能：${displayNames.join("、")}`);
      void loadUserSkills();
    } else if (notifyResult && !remoteError) {
      const pendingUpdates = officialItems.value.filter(item => item.hasUpdate).length;
      if (pendingUpdates > 0) {
        ElMessage.info(`检查完成，有 ${pendingUpdates} 个官方技能可更新`);
      } else {
        ElMessage.success("检查完成，已安装官方技能均为最新版本");
      }
    }
  } catch (error) {
    officialError.value = await resolveErrorMessage(error, "读取官方技能库失败");
  } finally {
    officialLoading.value = false;
  }
}

function syncLocalOfficialStatus(remoteItems: OfficialSkillItem[]) {
  if (!remoteItems.length || !items.value.length) return;
  const bySlug = new Map(remoteItems.map(entry => [entry.slug, entry]));
  for (const item of items.value) {
    const slug = item.official?.slug || item.name;
    const remote = bySlug.get(slug);
    if (!remote || !remote.installed || remote.updateStatus === "not_installed") continue;
    // 仅更新已被识别为官方来源或具备官方安装版本的技能，不覆盖无官方记录的自建同名技能。
    if (!item.official && !remote.installedVersion) continue;
    item.official = {
      slug: remote.slug,
      installedVersion: remote.installedVersion || item.official?.installedVersion || item.version || "",
      remoteVersion: remote.version,
      ...(remote.changelog ? { changelog: remote.changelog } : {}),
      locallyModified: remote.locallyModified,
      hasUpdate: remote.hasUpdate,
      updateStatus: remote.updateStatus,
    };
  }
}

async function refreshAllSkills() {
  await Promise.all([
    loadUserSkills(),
    loadOfficialSkills(false, false),
  ]);
}

function switchToOfficialTab() {
  skillSubTab.value = "official";
  if (!officialLoaded.value && !officialLoading.value) {
    void loadOfficialSkills(false, false);
  }
}

async function openEditorBySlug(slug: string) {
  let matched = items.value.find(entry => entry.name === slug);
  if (!matched) {
    await loadUserSkills();
    matched = items.value.find(entry => entry.name === slug);
  }
  if (!matched) {
    ElMessage.warning("未找到对应的本地技能，请刷新后重试");
    return;
  }
  editingSkill.value = matched;
}

function openDiffDialog(slug: string, displayName: string) {
  diffTarget.value = { slug, displayName };
}

function isConflictError(error: unknown) {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  const code = (error.response?.data as { code?: unknown } | undefined)?.code;
  return status === 409 || code === 409;
}

async function installOfficialSkill(slug: string, mode: OfficialSkillInstallMode, displayName: string) {
  if (installingSlug.value) return;
  installingSlug.value = slug;
  try {
    const { data } = await axios.post<{ code: number; data?: { name?: string; version?: string; mode?: string }; message?: string }>("/api/skills/official/install", {
      slug,
      mode,
    }, { headers });
    if (data.code === 409 && (mode === "install" || mode === "update")) {
      installingSlug.value = "";
      await handleInstallConflict(slug, displayName, data.message);
      return;
    }
    if (data.code !== 200) throw new Error(data.message || "操作官方技能失败");
    const installedName = data.data?.name || displayName;
    const installedVersion = data.data?.version;
    if (mode === "copy") {
      ElMessage.success(`已将官方技能另存为副本「${installedName}」`);
    } else if (mode === "overwrite") {
      ElMessage.success(`已覆盖更新为官方版本${installedVersion ? ` v${installedVersion}` : ""}`);
    } else if (mode === "update") {
      ElMessage.success(`已热更新技能「${displayName}」${installedVersion ? `至 v${installedVersion}` : ""}`);
    } else {
      ElMessage.success(`已安装官方技能「${displayName}」${installedVersion ? ` v${installedVersion}` : ""}`);
    }
    await refreshAllSkills();
  } catch (error) {
    if (isConflictError(error) && (mode === "install" || mode === "update")) {
      installingSlug.value = "";
      const conflictMessage = await resolveErrorMessage(error, "");
      await handleInstallConflict(slug, displayName, conflictMessage);
      return;
    }
    ElMessage.error(await resolveErrorMessage(error, "安装或更新官方技能失败"));
  } finally {
    if (installingSlug.value === slug) installingSlug.value = "";
  }
}

async function handleInstallConflict(slug: string, displayName: string, serverMessage?: string) {
  const detail = serverMessage?.trim()
    ? `${serverMessage.trim()}。`
    : `本地已存在同名或已自定义修改的技能「${displayName}」。`;
  try {
    await ElMessageBox.confirm(
      `${detail}为保护你的本地修改，请选择「另存为副本」（保留本地版本并新增官方副本）或「覆盖本地技能」。`,
      "检测到本地技能冲突",
      {
        type: "warning",
        distinguishCancelAndClose: true,
        confirmButtonText: "另存为副本",
        cancelButtonText: "覆盖本地技能",
      },
    );
    await installOfficialSkill(slug, "copy", displayName);
  } catch (action) {
    if (action === "cancel") {
      await installOfficialSkill(slug, "overwrite", displayName);
    }
  }
}

async function toggleEnabled(item: Plugin, enabled: boolean) {
  if (togglingKey.value) return;
  togglingKey.value = item.key;
  try {
    const { data } = await axios.put<{ code: number; message?: string }>("/api/skills/setEnabled", { name: item.name, enabled }, { headers });
    if (data.code !== 200) throw new Error(data.message || "更新状态失败");
    item.enabled = enabled;
    const officialEntry = officialItems.value.find(entry => entry.slug === item.name);
    if (officialEntry) officialEntry.enabled = enabled;
  } catch (error) {
    ElMessage.error(axios.isAxiosError<{ message?: string }>(error)
      ? error.response?.data?.message || error.message
      : error instanceof Error ? error.message : "更新状态失败");
  } finally {
    togglingKey.value = "";
  }
}

async function resolveErrorMessage(error: unknown, fallback: string) {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data;
    if (data instanceof Blob) {
      try {
        const parsed = JSON.parse(await data.text()) as { message?: unknown };
        if (typeof parsed.message === "string" && parsed.message.trim()) return parsed.message;
      } catch {
        // 忽略非 JSON 错误体，回退至 Axios 消息
      }
    } else if (data && typeof data === "object" && "message" in data && typeof data.message === "string" && data.message.trim()) {
      return data.message;
    }
    return error.message || fallback;
  }
  return error instanceof Error ? error.message : fallback;
}

async function exportSkill(item: Plugin) {
  if (exportingKey.value) return;
  exportingKey.value = item.key;
  try {
    const saved = await saveFile(async () => {
      const { data } = await axios.get<Blob>("/api/skills/export", {
        params: { name: item.name },
        headers,
        responseType: "blob",
      });
      return data;
    }, `${item.name}.zip`);
    if (saved) ElMessage.success("技能已导出");
  } catch (error) {
    ElMessage.error(await resolveErrorMessage(error, "导出技能失败"));
  } finally {
    exportingKey.value = "";
  }
}

async function removeSkill(item: Plugin) {
  if (removingKey.value || item.builtin) return;
  try {
    await ElMessageBox.confirm(
      `确定删除技能「${item.displayName}」吗？删除后将无法在对话中调用该技能。`,
      "删除技能",
      { type: "warning", confirmButtonText: "确认删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  removingKey.value = item.key;
  try {
    const { data } = await axios.delete<{ code: number; message?: string }>("/api/skills/remove", {
      data: { name: item.name },
      headers,
    });
    if (data.code !== 200) throw new Error(data.message || "删除技能失败");
    items.value = items.value.filter(entry => entry.key !== item.key);
    if (editingSkill.value?.key === item.key) editingSkill.value = undefined;
    ElMessage.success("技能已删除");
    if (officialLoaded.value) void loadOfficialSkills(false, false);
  } catch (error) {
    ElMessage.error(axios.isAxiosError<{ message?: string }>(error)
      ? error.response?.data?.message || error.message
      : error instanceof Error ? error.message : "删除技能失败");
  } finally {
    removingKey.value = "";
  }
}

watch([activeTab, () => props.visible], ([tab, visible]) => {
  if (tab === "skills" && visible !== false) {
    if (!loading.value) void loadUserSkills();
    if (!officialLoading.value) void loadOfficialSkills(false, false);
  }
}, { immediate: true });
</script>

<style lang="scss" scoped>
.localEnginePanel {
  display: flex;
  flex-direction: column;
  gap: 16px;

  .engineTabs {
    align-self: flex-start;
  }

  .skillSection {
    display: flex;
    flex-direction: column;
    gap: 12px;

    .skillSubTabs {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-bottom: 4px;
      border-bottom: 1px solid var(--el-border-color-lighter);

      .updateBadge {
        display: inline-flex;
      }

      .subTabButton {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border: 1px solid transparent;
        border-radius: var(--ui-radius);
        background: transparent;
        color: var(--el-text-color-secondary);
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        transition: color 150ms ease, background-color 150ms ease, border-color 150ms ease;

        &:hover {
          color: var(--el-text-color-primary);
          background: var(--el-fill-color-light);
        }

        &.active {
          color: var(--el-text-color-primary);
          border-color: var(--el-border-color-light);
          background: var(--el-fill-color-light);
        }

        .tabCount {
          padding: 0 6px;
          border-radius: 999px;
          background: var(--el-fill-color);
          color: var(--el-text-color-secondary);
          font-size: 11px;
          line-height: 18px;
        }
      }
    }

    .officialNotice {
      margin: 0;
      padding: 10px 12px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: var(--ui-radius);
      background: var(--el-fill-color-extra-light);
      color: var(--el-text-color-secondary);
      font-size: 12px;
      line-height: 1.6;
    }

    .skillToolbar {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;

      .searchInput {
        flex: 1;
        min-width: 180px;
      }

      .categorySelect {
        width: 148px;
        flex-shrink: 0;
      }
    }

    .skillList {
      display: flex;
      flex-direction: column;
      gap: 10px;

      .skillCard {
        border-radius: var(--ui-radius);

        .cardHeader {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 10px 12px;

          .cardTitle {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 8px;
            min-width: 0;

            h4 {
              margin: 0;
              font-size: 14px;
              font-weight: 600;
            }

            .skillSlug {
              color: var(--el-text-color-secondary);
              font-family: var(--font-mono);
              font-size: 12px;
            }
          }

          .cardActions {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 8px;
            flex-shrink: 0;

            .el-button { margin-left: 0; }
          }
        }

        .cardDescription {
          margin: 8px 0 0;
          color: var(--el-text-color-secondary);
          font-size: 12px;
          line-height: 1.6;
        }

        .cardChangelog {
          margin: 8px 0 0;
          padding: 6px 10px;
          border-radius: var(--ui-radius);
          background: var(--el-fill-color-extra-light);
          color: var(--el-text-color-regular);
          font-size: 12px;
          line-height: 1.6;
          white-space: pre-wrap;

          span {
            color: var(--el-text-color-secondary);
            font-weight: 500;
          }
        }

        .cardMeta {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px 14px;
          margin-top: 8px;
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }

        .cardError {
          margin-top: 8px;
        }
      }
    }
  }
}
</style>
