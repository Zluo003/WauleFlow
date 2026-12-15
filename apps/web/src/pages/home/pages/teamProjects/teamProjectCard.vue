<template>
  <button class="teamProjectCard" type="button" @click="$emit('open', project)">
    <span ref="coverElement" class="projectCover" aria-hidden="true">
      <img v-if="coverUrl && !coverFailed" :src="coverUrl" alt="" draggable="false" decoding="async" @error="handleCoverError" />
      <icon-folder v-else :size="36" />
      <span v-if="project.canvasCount > 0" class="canvasBadge">{{ project.canvasCount }} 个画布</span>
    </span>
    <span class="projectMeta">
      <span class="projectName" :title="project.name">{{ project.name }}</span>
      <span class="projectSub">
        <span class="deviceLabel" :title="project.deviceName">
          <icon-device-desktop :size="13" aria-hidden="true" />
          {{ project.deviceName }}
        </span>
        <span v-if="formattedTime" class="timeLabel">{{ formattedTime }}</span>
      </span>
    </span>
  </button>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { IconDeviceDesktop, IconFolder } from "@tabler/icons-vue";
import { acquireTeamProjectStreamUrl, fetchTeamProjectBlobUrl, type TeamRemoteProject } from "@/lib/teamProjects";

const props = defineProps<{
  userId: number;
  project: TeamRemoteProject;
}>();

defineEmits<{
  open: [project: TeamRemoteProject];
}>();

const coverElement = ref<HTMLElement>();
const visible = ref(false);
const coverUrl = ref("");
const coverFailed = ref(false);
let coverBlobUrl = "";
let coverFallbackAttempted = false;
let observer: IntersectionObserver | undefined;

function revokeCoverBlob() {
  if (!coverBlobUrl) return;
  URL.revokeObjectURL(coverBlobUrl);
  coverBlobUrl = "";
}

const formattedTime = computed(() => {
  const ts = props.project.lastOpenedAt;
  if (!ts || !Number.isFinite(ts) || ts <= 0) return "";
  const date = new Date(ts);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
});

onMounted(() => {
  observer = new IntersectionObserver(([entry]) => {
    if (!entry?.isIntersecting) return;
    visible.value = true;
    observer?.disconnect();
  }, { rootMargin: "200px" });
  if (coverElement.value) observer.observe(coverElement.value);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  revokeCoverBlob();
});

async function handleCoverError() {
  const coverPath = props.project.coverPath;
  if (coverFallbackAttempted || !coverPath || coverUrl.value.startsWith("blob:")) {
    coverFailed.value = true;
    return;
  }
  coverFallbackAttempted = true;
  try {
    const blobUrl = await fetchTeamProjectBlobUrl({
      userId: props.userId,
      deviceId: props.project.deviceId,
      projectId: props.project.projectId,
    }, coverPath);
    revokeCoverBlob();
    coverBlobUrl = blobUrl;
    coverUrl.value = blobUrl;
    coverFailed.value = false;
  } catch {
    coverFailed.value = true;
  }
}

watch(
  [visible, () => props.userId, () => props.project.deviceId, () => props.project.projectId, () => props.project.coverPath],
  async ([isVisible, userId, deviceId, projectId, coverPath], _prev, onCleanup) => {
    revokeCoverBlob();
    coverFallbackAttempted = false;
    coverUrl.value = "";
    coverFailed.value = false;
    if (!isVisible || !coverPath) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    try {
      const url = await acquireTeamProjectStreamUrl({ userId, deviceId, projectId }, coverPath, controller.signal);
      if (!controller.signal.aborted) coverUrl.value = url;
    } catch {
      if (!controller.signal.aborted) coverFailed.value = true;
    }
  },
);
</script>

<style lang="scss" scoped>
.teamProjectCard {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 0;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: calc(var(--ui-radius) * 1.5);
  background: var(--el-bg-color);
  color: inherit;
  font: inherit;
  text-align: start;
  overflow: hidden;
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

  .projectCover {
    position: relative;
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 4 / 3;
    overflow: hidden;
    background: var(--el-fill-color-light);
    color: var(--el-text-color-secondary);

    img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      pointer-events: none;
    }

    .canvasBadge {
      position: absolute;
      top: 10px;
      right: 10px;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.72);
      color: #fff;
      font-size: 11px;
      font-weight: 500;
      backdrop-filter: blur(6px);
    }
  }

  .projectMeta {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px 14px 14px;
    min-width: 0;

    .projectName {
      font-size: 14px;
      font-weight: 600;
      color: var(--el-text-color-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .projectSub {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--el-text-color-secondary);

      .deviceLabel {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .timeLabel {
        flex-shrink: 0;
      }
    }
  }
}
</style>
