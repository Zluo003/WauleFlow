<template>
  <span
    class="userAvatar"
    :class="{ offline, clickable }"
    :style="{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.max(12, Math.round(size * 0.42))}px`, background: showImage ? undefined : fallbackBg }">
    <img
      v-if="showImage"
      :src="avatarUrl"
      :alt="displayName"
      draggable="false"
      @error="imageFailed = true" />
    <span v-else class="avatarInitial" aria-hidden="true">{{ initial }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";

const props = withDefaults(defineProps<{
  avatarUrl?: string;
  name?: string;
  email?: string;
  size?: number;
  offline?: boolean;
  clickable?: boolean;
}>(), {
  size: 36,
  offline: false,
  clickable: false,
});

const imageFailed = ref(false);
watch(() => props.avatarUrl, () => {
  imageFailed.value = false;
});

const showImage = computed(() => Boolean(props.avatarUrl?.trim()) && !imageFailed.value);
const displayName = computed(() => props.name?.trim() || props.email?.trim() || "U");
const initial = computed(() => {
  const source = displayName.value;
  return source.slice(0, 1).toUpperCase();
});

const palette = [
  "linear-gradient(135deg, #22c55e, #16a34a)",
  "linear-gradient(135deg, #3b82f6, #2563eb)",
  "linear-gradient(135deg, #8b5cf6, #7c3aed)",
  "linear-gradient(135deg, #ec4899, #db2777)",
  "linear-gradient(135deg, #f59e0b, #d97706)",
  "linear-gradient(135deg, #06b6d4, #0891b2)",
];

const fallbackBg = computed(() => {
  const seed = props.email?.trim() || props.name?.trim() || "U";
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
});
</script>

<style lang="scss" scoped>
.userAvatar {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  overflow: hidden;
  border-radius: 50%;
  color: #ffffff;
  font-weight: 600;
  user-select: none;
  background: var(--el-fill-color);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .avatarInitial {
    line-height: 1;
  }

  &.offline {
    filter: grayscale(1);
    opacity: 0.58;
  }

  &.clickable {
    cursor: pointer;
  }
}
</style>
