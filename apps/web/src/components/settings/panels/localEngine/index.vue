<template>
  <div class="localEnginePanel">
    <el-segmented v-model="activeTab" class="engineTabs" :options="tabOptions" />
    <localModels v-if="activeTab === 'models'" :visible="props.visible !== false && activeTab === 'models'" />
    <ffmpeg v-else-if="activeTab === 'ffmpeg'" :visible="props.visible !== false && activeTab === 'ffmpeg'" />
    <section v-else class="skillSection" aria-label="技能管理">
      <div class="skillToolbar">
        <el-input v-model="searchQuery" class="searchInput" :prefixIcon="IconSearch" placeholder="搜索已创建或安装的技能" clearable />
        <el-button :icon="IconRefresh" :loading="loading" @click="loadUserSkills">刷新</el-button>
      </div>
      <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" showIcon />
      <div v-loading="loading" class="skillList">
        <el-card v-for="item in filteredItems" :key="item.key" class="skillCard" shadow="never">
          <div class="cardHeader">
            <div class="cardTitle">
              <h4>{{ item.displayName }}</h4>
              <el-tag size="small" type="success" effect="plain">技能</el-tag>
              <el-tag v-if="item.version" size="small" type="info" effect="plain">v{{ item.version }}</el-tag>
            </div>
            <div class="cardActions">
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
    </section>
    <skillEditorDialog v-if="editingSkill" :skill="editingSkill" @saved="loadUserSkills" @closed="editingSkill = undefined" />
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
import skillEditorDialog from "./skillEditorDialog.vue";
import type { Plugin } from "./types";

const props = defineProps<{ visible?: boolean }>();
const activeTab = ref<"models" | "ffmpeg" | "skills">("models");
const tabOptions = [
  { label: "本地模型", value: "models" },
  { label: "FFmpeg", value: "ffmpeg" },
  { label: "技能管理", value: "skills" },
];
const items = ref<Plugin[]>([]);
const loading = ref(false);
const loadError = ref("");
const searchQuery = ref("");
const togglingKey = ref("");
const exportingKey = ref("");
const removingKey = ref("");
const editingSkill = shallowRef<Plugin>();
const headers = { "x-wauleflow-workspace": "1" };

const filteredItems = computed(() => {
  const query = searchQuery.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter(item =>
    `${item.displayName} ${item.name} ${item.description ?? ""}`.toLowerCase().includes(query),
  );
});

type RawSkillEntry = {
  name: string;
  displayName?: string;
  description?: string;
  version?: string;
  enabled?: boolean;
  builtin?: boolean;
  loadError?: string;
};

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
      }));
  } catch (error) {
    loadError.value = axios.isAxiosError<{ message?: string }>(error)
      ? error.response?.data?.message || error.message
      : error instanceof Error ? error.message : "读取技能列表失败";
  } finally {
    loading.value = false;
  }
}

async function toggleEnabled(item: Plugin, enabled: boolean) {
  if (togglingKey.value) return;
  togglingKey.value = item.key;
  try {
    const { data } = await axios.put<{ code: number; message?: string }>("/api/skills/setEnabled", { name: item.name, enabled }, { headers });
    if (data.code !== 200) throw new Error(data.message || "更新状态失败");
    item.enabled = enabled;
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
  } catch (error) {
    ElMessage.error(axios.isAxiosError<{ message?: string }>(error)
      ? error.response?.data?.message || error.message
      : error instanceof Error ? error.message : "删除技能失败");
  } finally {
    removingKey.value = "";
  }
}

watch([activeTab, () => props.visible], ([tab, visible]) => {
  if (tab === "skills" && visible !== false && !loading.value) {
    void loadUserSkills();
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

    .skillToolbar {
      display: flex;
      align-items: center;
      gap: 10px;

      .searchInput {
        flex: 1;
        min-width: 0;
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
          gap: 12px;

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
          }

          .cardActions {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-shrink: 0;
          }
        }

        .cardDescription {
          margin: 8px 0 0;
          color: var(--el-text-color-secondary);
          font-size: 12px;
          line-height: 1.6;
        }

        .cardError {
          margin-top: 8px;
        }
      }
    }
  }
}
</style>
