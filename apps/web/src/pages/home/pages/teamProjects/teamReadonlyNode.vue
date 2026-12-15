<template>
  <div class="teamReadonlyNode" :style="nodeCardStyle">
    <handle
      v-for="(port, index) in targetHandles"
      :id="port.id"
      :key="`target-${port.id}`"
      class="nodeHandle targetHandle"
      type="target"
      :position="Position.Left"
      :connectable="false"
      :style="handleOffsetStyle(index, targetHandles.length)" />
    <handle
      v-for="(port, index) in sourceHandles"
      :id="port.id"
      :key="`source-${port.id}`"
      class="nodeHandle sourceHandle"
      type="source"
      :position="Position.Right"
      :connectable="false"
      :style="handleOffsetStyle(index, sourceHandles.length)" />

    <div class="nodeHeader">
      <div class="nodeTitleGroup">
        <component :is="typeMeta.icon" class="nodeTypeIcon" :size="15" aria-hidden="true" />
        <span class="nodeLabel" :title="displayLabel">{{ displayLabel }}</span>
      </div>
      <div v-if="downloadableItems.length > 0" class="nodeActions nodrag nopan" @pointerdown.stop @mousedown.stop @click.stop>
        <el-button
          v-if="downloadableItems.length === 1"
          size="small"
          type="primary"
          plain
          :loading="downloadingPath === downloadableItems[0]!.path"
          @click="handleDownload(downloadableItems[0]!)">
          <icon-download :size="14" aria-hidden="true" />
          <span class="downloadText">下载</span>
        </el-button>
        <el-dropdown v-else trigger="click" @command="handleDropdownDownload">
          <el-button size="small" type="primary" plain :loading="!!downloadingPath">
            <icon-download :size="14" aria-hidden="true" />
            <span class="downloadText">下载 ({{ downloadableItems.length }})</span>
            <icon-chevron-down :size="13" aria-hidden="true" />
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="item in downloadableItems" :key="item.path" :command="item.path">
                <span>{{ item.kindLabel }} · {{ item.name }}</span>
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>

    <div class="nodeBody">
      <div v-if="primaryMedia" class="mediaStage">
        <template v-if="primaryMedia.kind === 'image'">
          <button
            v-if="resolvedUrls[primaryMedia.path] && !failedPaths[primaryMedia.path]"
            class="imagePreviewButton nodrag nopan"
            type="button"
            aria-label="放大预览图片"
            @pointerdown.stop
            @click.stop="openImageViewer(primaryMedia.path)">
            <img :src="resolvedUrls[primaryMedia.path]" :alt="displayLabel" draggable="false" decoding="async" @error="handleMediaLoadError(primaryMedia.path)" />
            <span class="imageHoverHint">
              <icon-eye :size="16" aria-hidden="true" />
              查看大图
            </span>
          </button>
          <div v-else class="mediaPlaceholder">
            {{ failedPaths[primaryMedia.path] ? "图片加载失败" : "正在加载图片..." }}
          </div>
        </template>

        <template v-else-if="primaryMedia.kind === 'video'">
          <div
            v-if="resolvedUrls[primaryMedia.path] && !failedPaths[primaryMedia.path]"
            class="videoStageWrapper nodrag nopan"
            @pointerdown.stop
            @mousedown.stop
            @click.stop="handleVideoSurfaceClick"
            @dblclick.stop>
            <videoPlayer
              ref="videoPlayerRef"
              :src="resolvedUrls[primaryMedia.path]"
              :label="displayLabel"
              readOnly
              @ready="videoReady = $event" />
            <button
              v-if="videoReady && !videoPlayerRef?.playing"
              class="centerPlayOverlay"
              type="button"
              aria-label="播放视频"
              title="点击播放视频"
              @click.stop="toggleVideoPlayback">
              <icon-player-play :size="22" aria-hidden="true" />
            </button>
          </div>
          <div v-else class="mediaPlaceholder">
            {{ failedPaths[primaryMedia.path] ? "视频加载失败" : "正在加载视频..." }}
          </div>
        </template>

        <template v-else-if="primaryMedia.kind === 'audio'">
          <teamAudioPlayer
            v-if="resolvedUrls[primaryMedia.path] && !failedPaths[primaryMedia.path]"
            :src="resolvedUrls[primaryMedia.path]"
            :name="primaryMedia.name"
            @fallback="handleMediaLoadError(primaryMedia.path)" />
          <div v-else class="mediaPlaceholder compact">
            {{ failedPaths[primaryMedia.path] ? "音频加载失败" : "正在加载音频..." }}
          </div>
        </template>
      </div>

      <div v-if="extraImages.length > 0" class="extraStrip nodrag nopan" @pointerdown.stop @mousedown.stop>
        <div v-for="img in extraImages" :key="img.path" class="extraThumbCard">
          <button class="extraThumbButton" type="button" :title="img.name" @click.stop="openImageViewer(img.path)">
            <img v-if="resolvedUrls[img.path] && !failedPaths[img.path]" :src="resolvedUrls[img.path]" :alt="img.name" draggable="false" decoding="async" @error="handleMediaLoadError(img.path)" />
            <icon-photo v-else :size="18" />
          </button>
          <button
            class="extraDownloadButton"
            type="button"
            aria-label="下载图片"
            title="下载"
            :disabled="downloadingPath === img.path"
            @click.stop="handleDownload(img)">
            <icon-download :size="12" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div v-if="displayText" class="textContent nodrag nopan" @pointerdown.stop @mousedown.stop @wheel.stop>
        {{ displayText }}
      </div>

      <div v-if="displayPrompt && displayPrompt !== displayText" class="promptBox nodrag nopan" @pointerdown.stop @mousedown.stop @wheel.stop>
        <div class="promptLabel">提示词</div>
        <div class="promptText">{{ displayPrompt }}</div>
      </div>

      <div v-if="!primaryMedia && !displayText && !displayPrompt && extraImages.length === 0" class="emptyBody">
        暂无内容
      </div>
    </div>

    <el-image-viewer
      v-if="imageViewerVisible && viewerImageUrls.length > 0"
      :urlList="viewerImageUrls"
      :initialIndex="imageViewerIndex"
      teleported
      hideOnClickModal
      @close="imageViewerVisible = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch, type Component } from "vue";
import { Handle, Position, type NodeProps } from "@vue-flow/core";
import { ElMessage } from "element-plus";
import {
  IconCameraAi,
  IconChevronDown,
  IconCube3dSphere,
  IconDownload,
  IconEye,
  IconFileText,
  IconLayoutGrid,
  IconMovie,
  IconMusic,
  IconMusicBolt,
  IconPhoto,
  IconPhotoAi,
  IconPlayerPlay,
  IconVideo,
} from "@tabler/icons-vue";
import videoPlayer from "@wauleflow/node-video/videoPlayer";
import teamAudioPlayer from "./teamAudioPlayer.vue";
import {
  acquireTeamProjectStreamUrl,
  downloadTeamProjectMedia,
  fetchTeamProjectBlobUrl,
  readTeamProjectText,
  type TeamProjectContext,
} from "@/lib/teamProjects";

type ReadonlyHandleDef = {
  id: string;
  type: "source" | "target";
};

type ReadonlyMediaItem = {
  kind: "image" | "video" | "audio";
  kindLabel: string;
  path: string;
  name: string;
  key: string;
};

type NodeTypeMeta = {
  label: string;
  icon: Component;
  defaultWidth: number;
  handles: ReadonlyHandleDef[];
};

const defaultNodeMetaMap: Record<string, NodeTypeMeta> = {
  "remote-imageNode": {
    label: "图片",
    icon: IconPhoto,
    defaultWidth: 300,
    handles: [
      { id: "in", type: "target" },
      { id: "image", type: "source" },
    ],
  },
  "remote-imageGenerationNode": {
    label: "图片生成",
    icon: IconPhotoAi,
    defaultWidth: 320,
    handles: [
      { id: "in", type: "target" },
      { id: "image", type: "source" },
    ],
  },
  "remote-videoNode": {
    label: "视频",
    icon: IconVideo,
    defaultWidth: 340,
    handles: [
      { id: "video", type: "source" },
    ],
  },
  "remote-videoGenerationNode": {
    label: "视频生成",
    icon: IconCameraAi,
    defaultWidth: 340,
    handles: [
      { id: "in", type: "target" },
      { id: "video", type: "source" },
    ],
  },
  "remote-audioNode": {
    label: "音频",
    icon: IconMusic,
    defaultWidth: 300,
    handles: [
      { id: "audio", type: "source" },
    ],
  },
  "remote-audioGenerationNode": {
    label: "音频生成",
    icon: IconMusicBolt,
    defaultWidth: 310,
    handles: [
      { id: "in", type: "target" },
      { id: "audio", type: "source" },
    ],
  },
  "remote-textNode": {
    label: "文本",
    icon: IconFileText,
    defaultWidth: 320,
    handles: [
      { id: "in", type: "target" },
      { id: "text", type: "source" },
    ],
  },
  "remote-frameAnalysisNode": {
    label: "视频拆帧",
    icon: IconMovie,
    defaultWidth: 340,
    handles: [
      { id: "in", type: "target" },
    ],
  },
  "remote-wauleDirector": {
    label: "白模预演 WauleDirector",
    icon: IconCube3dSphere,
    defaultWidth: 320,
    handles: [
      { id: "in", type: "target" },
      { id: "video", type: "source" },
      { id: "image", type: "source" },
      { id: "text", type: "source" },
    ],
  },
};

const fallbackMeta: NodeTypeMeta = {
  label: "节点",
  icon: IconLayoutGrid,
  defaultWidth: 280,
  handles: [
    { id: "in", type: "target" },
    { id: "out", type: "source" },
  ],
};

const props = defineProps<NodeProps & { context: TeamProjectContext }>();

const resolvedUrls = reactive<Record<string, string>>({});
const failedPaths = reactive<Record<string, boolean>>({});
const blobFallbackAttempted = reactive<Record<string, boolean>>({});
const createdBlobUrls = new Set<string>();
let unmounted = false;
const externalText = ref("");
const downloadingPath = ref("");
const imageViewerVisible = ref(false);
const imageViewerIndex = ref(0);
const videoReady = ref(false);
const videoPlayerRef = ref<InstanceType<typeof videoPlayer>>();

const rawData = computed<Record<string, unknown>>(() => (
  props.data && typeof props.data === "object" ? props.data as Record<string, unknown> : {}
));

const typeMeta = computed<NodeTypeMeta>(() => defaultNodeMetaMap[props.type] ?? fallbackMeta);

const displayLabel = computed(() => {
  const label = rawData.value.label;
  return typeof label === "string" && label.trim() ? label.trim() : typeMeta.value.label;
});

function parseDimension(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 140) return value;
  if (typeof value === "string") {
    const match = /^(\d+(?:\.\d+)?)px$/i.exec(value.trim());
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed >= 140) return parsed;
    }
  }
  return undefined;
}

const nodeCardStyle = computed(() => {
  const widthFromData = parseDimension(rawData.value.width);
  const width = Math.min(540, Math.max(240, widthFromData ?? typeMeta.value.defaultWidth));
  return { width: `${width}px` };
});

const allHandles = computed<ReadonlyHandleDef[]>(() => {
  const list: ReadonlyHandleDef[] = [];
  const seen = new Set<string>();
  const append = (rawList: unknown) => {
    if (!Array.isArray(rawList)) return;
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const record = item as { id?: unknown; type?: unknown };
      if (typeof record.id !== "string" || !record.id.trim()) continue;
      if (record.type !== "source" && record.type !== "target") continue;
      const key = `${record.type}:${record.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ id: record.id, type: record.type });
    }
  };
  append(rawData.value.handles);
  if (list.length === 0) append(typeMeta.value.handles);
  append(rawData.value.extraHandles);
  return list;
});

const targetHandles = computed(() => allHandles.value.filter(item => item.type === "target"));
const sourceHandles = computed(() => allHandles.value.filter(item => item.type === "source"));

function handleOffsetStyle(index: number, total: number) {
  const percent = total <= 1 ? 50 : ((index + 1) / (total + 1)) * 100;
  return { top: `${percent}%` };
}

function normalizeRelativePath(value: unknown): string {
  if (typeof value !== "string") return "";
  const clean = value.replaceAll("\\", "/").replace(/^\.?\//, "").trim();
  if (!clean || /^https?:\/\//i.test(clean) || clean.startsWith("data:") || clean.startsWith("blob:")) return "";
  return clean;
}

function inferKindFromPathOrMime(path: string, mimeType = "", dataType = ""): "image" | "video" | "audio" | null {
  const upper = dataType.toUpperCase();
  if (upper === "IMAGE" || upper === "MASK") return "image";
  if (upper === "VIDEO") return "video";
  if (upper === "AUDIO") return "audio";
  const mime = mimeType.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (/\.(avif|apng|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(path)) return "image";
  if (/\.(mp4|webm|mov|mkv|m4v)$/i.test(path)) return "video";
  if (/\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(path)) return "audio";
  return null;
}

function getKindLabel(kind: "image" | "video" | "audio"): string {
  if (kind === "video") return "视频";
  if (kind === "audio") return "音频";
  return "图片";
}

const mediaItems = computed<ReadonlyMediaItem[]>(() => {
  const list: ReadonlyMediaItem[] = [];
  const seen = new Set<string>();
  const pushItem = (key: string, pathRaw: unknown, mimeRaw?: unknown, dataTypeRaw?: unknown) => {
    const path = normalizeRelativePath(pathRaw);
    if (!path || seen.has(path)) return;
    const kind = inferKindFromPathOrMime(
      path,
      typeof mimeRaw === "string" ? mimeRaw : "",
      typeof dataTypeRaw === "string" ? dataTypeRaw : "",
    );
    if (!kind) return;
    seen.add(path);
    const name = path.split("/").filter(Boolean).at(-1) || `${key}.${kind}`;
    list.push({ kind, kindLabel: getKindLabel(kind), path, name, key });
  };

  const outputs = rawData.value.outputs;
  if (outputs && typeof outputs === "object" && !Array.isArray(outputs)) {
    for (const [key, entry] of Object.entries(outputs as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { dataType?: unknown; value?: unknown };
      if (record.value && typeof record.value === "object") {
        const mediaVal = record.value as { url?: unknown; mimeType?: unknown };
        pushItem(key, mediaVal.url, mediaVal.mimeType, record.dataType);
      } else if (typeof record.value === "string") {
        pushItem(key, record.value, undefined, record.dataType);
      }
    }
  }

  // 兼容 frameAnalysisNode 的 source 视频字段
  const source = rawData.value.source;
  if (typeof source === "string") {
    pushItem("source", source);
  } else if (source && typeof source === "object") {
    const sourceRec = source as { url?: unknown; path?: unknown; mimeType?: unknown };
    pushItem("source", sourceRec.url ?? sourceRec.path, sourceRec.mimeType, "VIDEO");
  }

  // 兼容 wauleDirector 场景预览封面（data.wauleDirectorCover / data.yingMapCover / data.trumanMapCover）及默认 assets/<id>/cover.jpg
  const wauleDirectorCover = rawData.value.wauleDirectorCover ?? rawData.value.yingMapCover ?? rawData.value.trumanMapCover;
  if (typeof wauleDirectorCover === "string") {
    pushItem("cover", wauleDirectorCover, "image/jpeg", "IMAGE");
  } else if (props.type === "remote-wauleDirector" && list.length === 0) {
    pushItem("cover", `assets/${props.id}/cover.jpg`, "image/jpeg", "IMAGE");
  }

  const priority = (kind: "image" | "video" | "audio") => (kind === "video" ? 0 : kind === "image" ? 1 : 2);
  return list.sort((left, right) => priority(left.kind) - priority(right.kind));
});

const primaryMedia = computed(() => {
  const first = mediaItems.value[0];
  if (!first) return null;
  if (props.type === "remote-wauleDirector" && first.key === "cover" && failedPaths[first.path]) return null;
  return first;
});

const extraImages = computed(() => mediaItems.value.filter(item => item.kind === "image" && item.path !== primaryMedia.value?.path));

const downloadableItems = computed(() => mediaItems.value.filter(item => !(props.type === "remote-wauleDirector" && item.key === "cover" && failedPaths[item.path])));

const allImageItems = computed(() => downloadableItems.value.filter(item => item.kind === "image"));
const viewerImageUrls = computed(() => allImageItems.value.map(item => resolvedUrls[item.path]).filter((url): url is string => Boolean(url)));

const inlineOutputText = computed(() => {
  const outputs = rawData.value.outputs;
  if (outputs && typeof outputs === "object" && !Array.isArray(outputs)) {
    const textOut = (outputs as Record<string, { dataType?: unknown; value?: unknown }>).text;
    if (textOut && textOut.dataType === "STRING" && typeof textOut.value === "string" && textOut.value.trim()) {
      return textOut.value.trim();
    }
  }
  const content = rawData.value.text;
  return typeof content === "string" && content.trim() ? content.trim() : "";
});

const displayText = computed(() => inlineOutputText.value || externalText.value);

const displayPrompt = computed(() => {
  const prompt = rawData.value.prompt;
  return typeof prompt === "string" && prompt.trim() ? prompt.trim() : "";
});

// 懒加载节点内全部媒体文件的流式 URL
watch(
  [() => props.context, () => mediaItems.value.map(item => item.path).join("|")],
  async ([context], _prev, onCleanup) => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    await Promise.all(mediaItems.value.map(async item => {
      if (resolvedUrls[item.path]) return;
      try {
        const url = await acquireTeamProjectStreamUrl(context, item.path, controller.signal);
        if (!controller.signal.aborted) {
          resolvedUrls[item.path] = url;
        }
      } catch {
        if (!controller.signal.aborted) {
          failedPaths[item.path] = true;
        }
      }
    }));
  },
  { immediate: true },
);

// 兼容 remote-textNode 外部正文文件（404 静默忽略）
watch(
  [() => props.context, () => props.type, () => props.id, () => rawData.value.textPath, inlineOutputText],
  async ([context, nodeType, nodeId, textPath, inline], _prev, onCleanup) => {
    externalText.value = "";
    if (inline || nodeType !== "remote-textNode") return;
    const targetPath = normalizeRelativePath(textPath) || `assets/${nodeId}/content.md`;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    try {
      const text = await readTeamProjectText(context, targetPath, 64 * 1024, controller.signal);
      if (!controller.signal.aborted && text.trim()) {
        externalText.value = text.trim();
      }
    } catch {
      // 无外部正文文件时静默留空
    }
  },
  { immediate: true },
);

async function handleMediaLoadError(path: string) {
  if (blobFallbackAttempted[path] || resolvedUrls[path]?.startsWith("blob:")) {
    failedPaths[path] = true;
    return;
  }
  blobFallbackAttempted[path] = true;
  try {
    const blobUrl = await fetchTeamProjectBlobUrl(props.context, path);
    if (unmounted) {
      URL.revokeObjectURL(blobUrl);
      return;
    }
    createdBlobUrls.add(blobUrl);
    resolvedUrls[path] = blobUrl;
    failedPaths[path] = false;
  } catch {
    if (!unmounted) failedPaths[path] = true;
  }
}

onBeforeUnmount(() => {
  unmounted = true;
  for (const url of createdBlobUrls) {
    URL.revokeObjectURL(url);
  }
  createdBlobUrls.clear();
});

function toggleVideoPlayback() {
  const player = videoPlayerRef.value;
  if (!player) return;
  if (player.playing) player.pause();
  else void player.playVideo();
}

function handleVideoSurfaceClick(event: MouseEvent) {
  const target = event.target as Element | null;
  if (target?.closest(".playerControls")) return;
  if (!videoReady.value) return;
  toggleVideoPlayback();
}

watch(() => primaryMedia.value?.path, () => {
  videoReady.value = false;
});

function openImageViewer(path: string) {
  const targetUrl = resolvedUrls[path];
  if (!targetUrl) return;
  const idx = viewerImageUrls.value.indexOf(targetUrl);
  imageViewerIndex.value = idx >= 0 ? idx : 0;
  imageViewerVisible.value = true;
}

async function handleDownload(item: ReadonlyMediaItem) {
  if (downloadingPath.value) return;
  downloadingPath.value = item.path;
  try {
    const ext = item.name.includes(".") ? item.name.slice(item.name.lastIndexOf(".")) : "";
    const baseLabel = displayLabel.value.replace(/[\\/:*?"<>|]/g, "_").trim();
    const preferredName = baseLabel && ext && !item.name.startsWith(baseLabel) ? `${baseLabel}-${item.name}` : item.name;
    const saved = await downloadTeamProjectMedia(props.context, item.path, preferredName);
    if (saved) ElMessage.success(`已保存：${preferredName}`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "下载文件失败");
  } finally {
    downloadingPath.value = "";
  }
}

function handleDropdownDownload(command: string | number | object) {
  if (typeof command !== "string") return;
  const target = downloadableItems.value.find(item => item.path === command);
  if (target) void handleDownload(target);
}
</script>

<style lang="scss" scoped>
.teamReadonlyNode {
  position: relative;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--el-border-color);
  border-radius: calc(var(--ui-radius) * 1.4);
  background: var(--el-bg-color);
  box-shadow: 0 6px 20px color-mix(in srgb, var(--el-text-color-primary) 8%, transparent);
  color: var(--el-text-color-primary);

  .nodeHandle {
    width: 10px;
    height: 10px;
    border: 2px solid var(--el-bg-color);
    background: var(--el-color-primary);
    pointer-events: none;
  }

  .nodeHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 9px 12px;
    border-bottom: 1px solid var(--el-border-color-lighter);
    background: color-mix(in srgb, var(--el-fill-color-light) 70%, transparent);
    border-radius: calc(var(--ui-radius) * 1.4) calc(var(--ui-radius) * 1.4) 0 0;

    .nodeTitleGroup {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;

      .nodeTypeIcon {
        flex-shrink: 0;
        color: var(--el-color-primary);
      }

      .nodeLabel {
        font-size: 13px;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    }

    .nodeActions {
      flex-shrink: 0;

      .downloadText {
        margin-left: 4px;
      }
    }
  }

  .nodeBody {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px;

    .mediaStage {
      position: relative;
      border-radius: var(--ui-radius);
      overflow: hidden;
      background: var(--el-fill-color-darker);

      .imagePreviewButton {
        position: relative;
        display: block;
        width: 100%;
        padding: 0;
        border: 0;
        background: transparent;
        cursor: zoom-in;

        img {
          display: block;
          width: 100%;
          max-height: 280px;
          object-fit: contain;
          background: color-mix(in srgb, var(--el-bg-color) 60%, var(--el-fill-color));
        }

        .imageHoverHint {
          position: absolute;
          right: 8px;
          bottom: 8px;
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 8px;
          border-radius: 999px;
          background: rgba(15, 23, 42, 0.72);
          color: #fff;
          font-size: 11px;
          opacity: 0;
          transition: opacity 150ms ease;
        }

        &:hover .imageHoverHint {
          opacity: 1;
        }
      }

      .videoStageWrapper {
        position: relative;
        width: 100%;
        min-height: 150px;
        background: var(--el-fill-color-darker);

        :deep(.videoPlayer) {
          cursor: default;

          .videoPreview {
            min-height: 150px;
            max-height: 280px;
          }

          .playerControls {
            opacity: 1;
            pointer-events: auto;
          }
        }

        .centerPlayOverlay {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          display: grid;
          place-items: center;
          width: 44px;
          height: 44px;
          padding: 0 0 0 2px;
          border: 1px solid rgba(255, 255, 255, 0.35);
          border-radius: 50%;
          background: rgba(15, 23, 42, 0.62);
          color: #fff;
          cursor: pointer;
          backdrop-filter: blur(4px);
          transition: transform 150ms ease, background-color 150ms ease;

          &:hover {
            transform: translate(-50%, -50%) scale(1.08);
            background: var(--el-color-primary);
          }
        }
      }

      .mediaPlaceholder {
        display: grid;
        place-items: center;
        min-height: 120px;
        font-size: 12px;
        color: var(--el-text-color-secondary);
        background: var(--el-fill-color-light);

        &.compact {
          min-height: 40px;
        }
      }
    }

    .extraStrip {
      display: flex;
      gap: 6px;
      overflow-x: auto;
      padding-bottom: 2px;

      .extraThumbCard {
        position: relative;
        flex: 0 0 64px;
        height: 48px;
        border-radius: 6px;
        overflow: hidden;
        border: 1px solid var(--el-border-color-lighter);
        background: var(--el-fill-color-light);

        .extraThumbButton {
          display: grid;
          place-items: center;
          width: 100%;
          height: 100%;
          padding: 0;
          border: 0;
          background: transparent;
          cursor: zoom-in;

          img {
            width: 100%;
            height: 100%;
            object-fit: cover;
          }
        }

        .extraDownloadButton {
          position: absolute;
          right: 2px;
          bottom: 2px;
          display: grid;
          place-items: center;
          width: 20px;
          height: 20px;
          padding: 0;
          border: 0;
          border-radius: 4px;
          background: rgba(15, 23, 42, 0.75);
          color: #fff;
          cursor: pointer;

          &:hover {
            background: var(--el-color-primary);
          }
        }
      }
    }

    .textContent {
      max-height: 220px;
      overflow-y: auto;
      padding: 8px 10px;
      border-radius: var(--ui-radius);
      background: var(--el-fill-color-light);
      font-size: 12px;
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
      user-select: text;
    }

    .promptBox {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 140px;
      overflow-y: auto;
      padding: 8px 10px;
      border-radius: var(--ui-radius);
      background: color-mix(in srgb, var(--el-fill-color-light) 85%, transparent);
      border: 1px dashed var(--el-border-color);
      user-select: text;

      .promptLabel {
        font-size: 11px;
        font-weight: 600;
        color: var(--el-text-color-secondary);
      }

      .promptText {
        font-size: 12px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-break: break-word;
      }
    }

    .emptyBody {
      padding: 18px 8px;
      text-align: center;
      font-size: 12px;
      color: var(--el-text-color-placeholder);
    }
  }
}
</style>
