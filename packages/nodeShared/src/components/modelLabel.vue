<template>
  <span class="modelLabel">
    <modelIcon v-if="modelId && modelIcon" :model="modelId" aria-hidden="true" />
    <span class="labelText">{{ label }}</span>
    <el-tag v-if="showOfficialTag" class="officialTag" type="info" size="small" effect="plain">官方</el-tag>
  </span>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { ElTag } from "element-plus";
import * as modelIcons from "@wauleflow/model-icons";

const props = defineProps<{ label: string; providerId?: string; modelId?: string }>();
// ACT: 旧宿主缺少图标模块时保留文字标签，不让装饰图标阻断节点运行。
const modelIcon = modelIcons?.modelIcon;
const showOfficialTag = computed(() => {
  if (!["wauleflow", "yingzo", "newyingzo"].includes(props.providerId?.toLowerCase() ?? "")) return false;
  const normalizedId = props.modelId?.trim().toLowerCase() ?? "";
  if (normalizedId.endsWith("-eco") || props.label.includes("特价")) return false;
  return true;
});
</script>

<style scoped lang="scss">
.modelLabel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  vertical-align: middle;

  .labelText {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .officialTag {
    flex-shrink: 0;
    height: 16px;
    padding: 0 4px;
    border-color: var(--el-border-color-lighter);
    background: transparent;
    color: var(--el-text-color-secondary);
    font-size: 11px;
    font-weight: 400;
  }
}
</style>
