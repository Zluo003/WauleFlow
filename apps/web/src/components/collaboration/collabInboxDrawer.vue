<template>
  <el-drawer
    v-model="visible"
    title="协作收件箱"
    size="min(460px, 94vw)"
    appendToBody
    destroyOnClose>
    <div class="collabInbox" :aria-busy="loading">
      <div class="inboxToolbar">
        <span class="inboxCount">共 {{ inboxItems.length }} 项（未读 {{ unreadInboxCount }}）</span>
        <el-button size="small" :icon="IconRefresh" :loading="loading" @click="loadInbox">刷新</el-button>
      </div>

      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />

      <div v-if="!inboxItems.length && !loading" class="emptyInbox">
        <icon-inbox :size="40" stroke="1.25" aria-hidden="true" />
        <p>暂未收到协作内容</p>
        <span>同局域网设备或团队成员向您发送的图片、视频、音频和文本会实时出现在这里。</span>
      </div>

      <el-scrollbar v-else class="inboxListScroll">
        <div class="inboxList">
          <article v-for="item in inboxItems" :key="item.itemId" class="inboxCard" :class="{ unread: item.status === 'unread' }">
            <div class="cardTop">
              <div class="mediaPreview">
                <img v-if="item.assetKind === 'image'" :src="streamUrl(item.itemId)" :alt="item.filename" loading="lazy" />
                <icon-video v-else-if="item.assetKind === 'video'" :size="24" aria-hidden="true" />
                <icon-music v-else-if="item.assetKind === 'audio'" :size="24" aria-hidden="true" />
                <icon-file-text v-else-if="item.assetKind === 'text'" :size="24" aria-hidden="true" />
                <icon-file v-else :size="24" aria-hidden="true" />
              </div>
              <div class="itemInfo">
                <div class="titleRow">
                  <strong :title="item.filename">{{ item.title || item.filename }}</strong>
                  <el-tag size="small" :type="item.channel === 'lan' ? 'success' : 'primary'" effect="plain">
                    {{ item.channel === "lan" ? "LAN 直传" : "云端中转" }}
                  </el-tag>
                </div>
                <p class="senderMeta">
                  <span>来自：{{ item.fromName || item.fromEmail || item.fromDeviceName || "在线设备" }}</span>
                  <span>{{ formatBytes(item.sizeBytes) }}</span>
                  <span>{{ formatTime(item.createdAt) }}</span>
                </p>
                <p v-if="item.note" class="itemNote">{{ item.note }}</p>
              </div>
            </div>

            <div class="cardActions">
              <el-button
                v-if="workspaceDirectory"
                size="small"
                type="primary"
                :icon="IconArrowBarToDown"
                :loading="actingId === item.itemId && actingType === 'canvas'"
                :disabled="!!actingId"
                @click="materializeToCanvas(item)">
                插入当前画布
              </el-button>
              <el-button
                size="small"
                plain
                :icon="IconLibraryPhoto"
                :loading="actingId === item.itemId && actingType === 'library'"
                :disabled="!!actingId"
                @click="saveToLibrary(item)">
                保存到素材库
              </el-button>
              <el-button
                v-if="item.status === 'unread'"
                size="small"
                text
                :loading="actingId === item.itemId && actingType === 'ack'"
                :disabled="!!actingId"
                @click="ackItem(item)">
                标为已读
              </el-button>
            </div>
          </article>
        </div>
      </el-scrollbar>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { IconArrowBarToDown, IconFile, IconFileText, IconInbox, IconLibraryPhoto, IconMusic, IconRefresh, IconVideo } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { inboxItems, refreshInbox, unreadInboxCount, type CollabInboxItem } from "@/stores/collaboration";

export interface MaterializedCanvasAsset {
  relativePath: string;
  filename: string;
  mimeType: string;
  assetKind: "image" | "video" | "audio" | "text" | "file";
  textContent?: string;
}

const props = defineProps<{ workspaceDirectory?: string }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ insertCanvas: [asset: MaterializedCanvasAsset] }>();

const loading = ref(false);
const errorMessage = ref("");
const actingId = ref("");
const actingType = ref<"canvas" | "library" | "ack">();
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function streamUrl(id: string) {
  return `/api/inbox/stream?id=${encodeURIComponent(id)}`;
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatTime(value: number) {
  return value ? timeFormat.format(value) : "";
}

async function loadInbox() {
  loading.value = true;
  errorMessage.value = "";
  try {
    await refreshInbox();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("加载收件箱失败");
  } finally {
    loading.value = false;
  }
}

async function materializeToCanvas(item: CollabInboxItem) {
  if (!props.workspaceDirectory || actingId.value) return;
  actingId.value = item.itemId;
  actingType.value = "canvas";
  try {
    const result = await http<{ path?: string; relativePath?: string; workspacePath?: string; filename?: string; mimeType?: string; textContent?: string }>({
      method: "POST",
      url: "/api/inbox/materializeToWorkspace",
      data: {
        id: item.id,
        directory: props.workspaceDirectory,
      },
    });
    const relPath = result.relativePath || result.workspacePath || result.path || "";
    if (!relPath) throw new Error(translate("未能获取落盘后的工作区文件路径"));
    emit("insertCanvas", {
      relativePath: relPath,
      filename: result.filename || item.filename,
      mimeType: result.mimeType || item.mimeType,
      assetKind: item.assetKind,
      textContent: result.textContent,
    });
    ElMessage.success(translate("已落盘本机工作区并插入画布"));
    void refreshInbox();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("导入到画布失败"));
  } finally {
    actingId.value = "";
    actingType.value = undefined;
  }
}

async function saveToLibrary(item: CollabInboxItem) {
  if (actingId.value) return;
  actingId.value = item.itemId;
  actingType.value = "library";
  try {
    await http({
      method: "POST",
      url: "/api/inbox/saveToLibrary",
      data: { id: item.id },
    });
    ElMessage.success(translate("已保存到我的本地素材库"));
    void refreshInbox();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("保存到素材库失败"));
  } finally {
    actingId.value = "";
    actingType.value = undefined;
  }
}

async function ackItem(item: CollabInboxItem) {
  if (actingId.value) return;
  actingId.value = item.itemId;
  actingType.value = "ack";
  try {
    await http({
      method: "POST",
      url: "/api/inbox/ack",
      data: { id: item.id, action: "accept" },
    });
    await refreshInbox();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("标记已读失败"));
  } finally {
    actingId.value = "";
    actingType.value = undefined;
  }
}

watch(visible, open => {
  if (open) void loadInbox();
});
</script>

<style lang="scss" scoped>
.collabInbox {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;

  .inboxToolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;

    .inboxCount {
      color: var(--el-text-color-secondary);
      font-size: 13px;
    }
  }

  .emptyInbox {
    display: grid;
    justify-items: center;
    align-content: center;
    flex: 1;
    gap: 8px;
    padding: 40px 16px;
    color: var(--el-text-color-secondary);
    text-align: center;

    p { margin: 0; font-size: 14px; color: var(--el-text-color-primary); }
    span { font-size: 12px; line-height: 1.6; max-width: 300px; }
  }

  .inboxListScroll {
    flex: 1;
    min-height: 0;
  }

  .inboxList {
    display: grid;
    gap: 10px;
    padding-bottom: 16px;
  }

  .inboxCard {
    display: grid;
    gap: 12px;
    padding: 14px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    &.unread {
      border-color: color-mix(in srgb, var(--el-color-primary) 45%, var(--el-border-color-light));
    }

    .cardTop {
      display: flex;
      gap: 12px;

      .mediaPreview {
        display: grid;
        place-items: center;
        flex-shrink: 0;
        width: 56px;
        height: 56px;
        overflow: hidden;
        border-radius: var(--ui-radius);
        background: var(--el-fill-color-light);
        color: var(--el-text-color-secondary);

        img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
      }

      .itemInfo {
        display: grid;
        gap: 4px;
        flex: 1;
        min-width: 0;

        .titleRow {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;

          strong {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-size: 14px;
          }
        }

        .senderMeta {
          display: flex;
          flex-wrap: wrap;
          gap: 4px 10px;
          margin: 0;
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }

        .itemNote {
          margin: 2px 0 0;
          padding: 6px 8px;
          border-radius: var(--ui-radius-small);
          background: var(--el-bg-color);
          color: var(--el-text-color-regular);
          font-size: 12px;
          line-height: 1.5;
        }
      }
    }

    .cardActions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;

      .el-button + .el-button { margin-left: 0; }
    }
  }
}
</style>
