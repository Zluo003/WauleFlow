<template>
  <el-dialog
    v-model="visible"
    :title="`官方新版对比 · ${displayName || slug}`"
    width="min(1080px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    :beforeClose="handleBeforeClose"
    @closed="emit('closed')">
    <div v-loading="loading" class="officialDiffBody">
      <div v-if="loadError" class="diffError">
        <el-alert :title="loadError" type="error" :closable="false" showIcon />
        <el-button size="small" :icon="IconRefresh" @click="loadDiff">重试</el-button>
      </div>
      <template v-else-if="diff">
        <div class="diffSummary">
          <div class="versionRow">
            <span class="slugText">{{ diff.slug }}</span>
            <el-tag size="small" type="info" effect="plain">{{ diff.localVersion ? `当前 v${diff.localVersion}` : "当前本地版" }}</el-tag>
            <span class="versionArrow" aria-hidden="true">→</span>
            <el-tag size="small" type="primary" effect="light">官方新版 v{{ diff.remoteVersion }}</el-tag>
            <el-tag v-if="changedFiles.length" size="small" type="warning" effect="plain">{{ changedFiles.length }} 项文件变动</el-tag>
          </div>
          <div v-if="diff.changelog" class="changelogBox">
            <span class="sectionTitle">更新说明</span>
            <p class="changelogText">{{ diff.changelog }}</p>
          </div>
          <div v-if="diff.fileChanges.length" class="fileChangesBox">
            <span class="sectionTitle">文件变动</span>
            <ul class="fileChangeList">
              <li v-for="entry in sortedFileChanges" :key="entry.path" class="fileChangeItem">
                <el-tag size="small" :type="fileStatusTagType(entry.status)" effect="plain">{{ fileStatusLabel(entry.status) }}</el-tag>
                <span class="filePath">{{ entry.path }}</span>
              </li>
            </ul>
          </div>
        </div>

        <div class="compareGrid">
          <section class="compareColumn" aria-label="我的当前版本">
            <div class="columnHeader">
              <span class="columnTitle">我的当前版本（SKILL.md）</span>
              <span class="columnMeta">{{ localLineCount }} 行</span>
            </div>
            <el-input
              class="codeViewer"
              :modelValue="diff.localSkillMd"
              type="textarea"
              :rows="18"
              resize="none"
              readonly
              :spellcheck="false"
              aria-label="我的当前版本 SKILL.md" />
          </section>

          <section class="compareColumn" aria-label="官方最新版本">
            <div class="columnHeader">
              <span class="columnTitle">官方最新版本（SKILL.md）</span>
              <div class="columnTools">
                <span class="columnMeta">{{ remoteLineCount }} 行</span>
                <el-button size="small" text :icon="IconCopy" :disabled="!diff.remoteSkillMd" @click="copyRemoteSkillMd">复制官方新版</el-button>
              </div>
            </div>
            <el-input
              class="codeViewer"
              :modelValue="diff.remoteSkillMd"
              type="textarea"
              :rows="18"
              resize="none"
              readonly
              :spellcheck="false"
              aria-label="官方最新版本 SKILL.md" />
          </section>
        </div>
      </template>
    </div>

    <template #footer>
      <div class="diffFooter">
        <el-button :disabled="!!submittingAction" @click="close">取消</el-button>
        <div class="decisionActions">
          <el-button
            :loading="submittingAction === 'skip'"
            :disabled="loading || !diff || !diff.remoteVersion || (!!submittingAction && submittingAction !== 'skip')"
            @click="skipVersion">
            保留我的版本（跳过此版）
          </el-button>
          <el-button
            type="primary"
            plain
            :loading="submittingAction === 'copy'"
            :disabled="loading || !diff || (!!submittingAction && submittingAction !== 'copy')"
            @click="installAsCopy">
            官方新版另存为副本
          </el-button>
          <el-button
            type="warning"
            :loading="submittingAction === 'overwrite'"
            :disabled="loading || !diff || (!!submittingAction && submittingAction !== 'overwrite')"
            @click="overwriteWithRemote">
            重置为官方新版
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import axios from "axios";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconCopy, IconRefresh } from "@tabler/icons-vue";
import { writeClipboardText } from "@/lib/clipboard";
import type { OfficialSkillDiff, OfficialSkillFileChange } from "./types";

const props = defineProps<{ slug: string; displayName?: string }>();
const emit = defineEmits<{ resolved: []; closed: [] }>();

const headers = { "x-wauleflow-workspace": "1" };
const visible = ref(true);
const loading = ref(true);
const loadError = ref("");
const diff = ref<OfficialSkillDiff>();
const submittingAction = ref<"" | "skip" | "copy" | "overwrite">("");
let controller = new AbortController();

const statusOrder: Record<OfficialSkillFileChange["status"], number> = {
  modified: 0,
  added: 1,
  removed: 2,
  unchanged: 3,
};

const changedFiles = computed(() => diff.value?.fileChanges.filter(item => item.status !== "unchanged") ?? []);
const sortedFileChanges = computed(() =>
  [...(diff.value?.fileChanges ?? [])].sort((left, right) => statusOrder[left.status] - statusOrder[right.status] || left.path.localeCompare(right.path)),
);
const localLineCount = computed(() => (diff.value?.localSkillMd ? diff.value.localSkillMd.split(/\r?\n/).length : 0));
const remoteLineCount = computed(() => (diff.value?.remoteSkillMd ? diff.value.remoteSkillMd.split(/\r?\n/).length : 0));

function asString(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function normalizeFileChanges(raw: unknown): OfficialSkillFileChange[] {
  if (!Array.isArray(raw)) return [];
  const validStatuses = new Set<OfficialSkillFileChange["status"]>(["added", "removed", "modified", "unchanged"]);
  return raw.flatMap(entry => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const path = asString(record.path);
    const status = asString(record.status) as OfficialSkillFileChange["status"];
    if (!path || !validStatuses.has(status)) return [];
    return [{ path, status }];
  });
}

function normalizeDiffPayload(raw: unknown): OfficialSkillDiff {
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return {
    slug: asString(record.slug, props.slug),
    localVersion: asString(record.localVersion ?? record.local_version),
    remoteVersion: asString(record.remoteVersion ?? record.remote_version),
    changelog: asString(record.changelog),
    localSkillMd: asString(record.localSkillMd ?? record.local_skill_md),
    remoteSkillMd: asString(record.remoteSkillMd ?? record.remote_skill_md),
    fileChanges: normalizeFileChanges(record.fileChanges ?? record.file_changes),
  };
}

function resolveError(error: unknown, fallback: string) {
  if (axios.isAxiosError<{ message?: unknown }>(error)) {
    const message = error.response?.data?.message;
    return typeof message === "string" && message.trim() ? message : (error.message || fallback);
  }
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

function fileStatusLabel(status: OfficialSkillFileChange["status"]) {
  if (status === "added") return "新增";
  if (status === "removed") return "移除";
  if (status === "modified") return "修改";
  return "未变";
}

function fileStatusTagType(status: OfficialSkillFileChange["status"]) {
  if (status === "added") return "success";
  if (status === "removed") return "danger";
  if (status === "modified") return "warning";
  return "info";
}

async function loadDiff() {
  controller.abort();
  controller = new AbortController();
  loading.value = true;
  loadError.value = "";
  try {
    const { data } = await axios.get<{ code: number; data: unknown; message?: string }>("/api/skills/official/diff", {
      params: { slug: props.slug },
      headers,
      signal: controller.signal,
    });
    if (data.code !== 200 || !data.data) throw new Error(data.message || "加载官方新版对比失败");
    diff.value = normalizeDiffPayload(data.data);
  } catch (error) {
    if (!controller.signal.aborted) loadError.value = resolveError(error, "加载官方新版对比失败");
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

async function copyRemoteSkillMd() {
  if (!diff.value?.remoteSkillMd) return;
  try {
    await writeClipboardText(diff.value.remoteSkillMd);
    ElMessage.success("官方新版 SKILL.md 已复制");
  } catch {
    ElMessage.error("无法自动写入剪贴板，请直接从右侧文本框选中复制");
  }
}

async function skipVersion() {
  if (!diff.value || submittingAction.value) return;
  submittingAction.value = "skip";
  try {
    const { data } = await axios.post<{ code: number; message?: string }>("/api/skills/official/skip", {
      slug: diff.value.slug,
      version: diff.value.remoteVersion,
    }, { headers });
    if (data.code !== 200) throw new Error(data.message || "跳过版本失败");
    ElMessage.success(`已保留你的当前版本，并跳过官方 v${diff.value.remoteVersion} 提醒`);
    emit("resolved");
    visible.value = false;
  } catch (error) {
    ElMessage.error(resolveError(error, "跳过版本失败"));
  } finally {
    submittingAction.value = "";
  }
}

async function installAsCopy() {
  if (!diff.value || submittingAction.value) return;
  submittingAction.value = "copy";
  try {
    const { data } = await axios.post<{ code: number; data?: { name?: string; version?: string }; message?: string }>("/api/skills/official/install", {
      slug: diff.value.slug,
      mode: "copy",
    }, { headers });
    if (data.code !== 200) throw new Error(data.message || "另存副本失败");
    const copyName = data.data?.name || `${diff.value.slug}-official`;
    ElMessage.success(`已将官方新版另存为副本「${copyName}」，你的自定义版本已完整保留`);
    emit("resolved");
    visible.value = false;
  } catch (error) {
    ElMessage.error(resolveError(error, "另存副本失败"));
  } finally {
    submittingAction.value = "";
  }
}

async function overwriteWithRemote() {
  if (!diff.value || submittingAction.value) return;
  try {
    await ElMessageBox.confirm(
      `确定用官方新版 v${diff.value.remoteVersion} 覆盖本地技能「${props.displayName || diff.value.slug}」吗？你在本地做的自定义修改将被替换，此操作不可撤销。`,
      "重置为官方新版",
      { type: "warning", confirmButtonText: "确认覆盖", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  submittingAction.value = "overwrite";
  try {
    const { data } = await axios.post<{ code: number; data?: { version?: string }; message?: string }>("/api/skills/official/install", {
      slug: diff.value.slug,
      mode: "overwrite",
    }, { headers });
    if (data.code !== 200) throw new Error(data.message || "覆盖更新失败");
    ElMessage.success(`已重置为官方新版 v${data.data?.version || diff.value.remoteVersion}`);
    emit("resolved");
    visible.value = false;
  } catch (error) {
    ElMessage.error(resolveError(error, "覆盖更新失败"));
  } finally {
    submittingAction.value = "";
  }
}

function close() {
  if (submittingAction.value) return;
  visible.value = false;
}

function handleBeforeClose(done: () => void) {
  if (submittingAction.value) return;
  done();
}

onBeforeUnmount(() => controller.abort());
onMounted(loadDiff);
</script>

<style lang="scss" scoped>
.officialDiffBody {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 240px;

  .diffError {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }

  .diffSummary {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
    border: 1px solid var(--el-border-color-lighter);
    border-radius: var(--ui-radius);
    background: var(--el-fill-color-extra-light);

    .versionRow {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;

      .slugText {
        font-family: var(--font-mono);
        font-size: 12px;
        color: var(--el-text-color-secondary);
      }

      .versionArrow {
        color: var(--el-text-color-placeholder);
        font-size: 12px;
      }
    }

    .sectionTitle {
      display: block;
      margin-bottom: 4px;
      color: var(--el-text-color-secondary);
      font-size: 12px;
      font-weight: 500;
    }

    .changelogBox {
      .changelogText {
        margin: 0;
        color: var(--el-text-color-primary);
        font-size: 12px;
        line-height: 1.6;
        white-space: pre-wrap;
      }
    }

    .fileChangesBox {
      .fileChangeList {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 12px;
        max-height: 96px;
        overflow-y: auto;
        padding: 0;
        margin: 0;
        list-style: none;

        .fileChangeItem {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          font-size: 12px;

          .filePath {
            font-family: var(--font-mono);
            color: var(--el-text-color-regular);
          }
        }
      }
    }
  }

  .compareGrid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;

    .compareColumn {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;

      .columnHeader {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 24px;

        .columnTitle {
          color: var(--el-text-color-primary);
          font-size: 12px;
          font-weight: 600;
        }

        .columnTools {
          display: flex;
          align-items: center;
          gap: 6px;
        }

        .columnMeta {
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }
      }

      .codeViewer {
        :deep(textarea) {
          font-family: var(--font-mono);
          font-size: 12px;
          line-height: 1.6;
          tab-size: 2;
        }
      }
    }
  }
}

.diffFooter {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;

  .decisionActions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;

    .el-button { margin-left: 0; }
  }
}

@media (max-width: 760px) {
  .officialDiffBody {
    .compareGrid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
}
</style>
