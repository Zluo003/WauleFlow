<template>
  <el-dropdown-menu>
    <el-dropdown-item v-if="canInsert" command="insert">插入到画布</el-dropdown-item>
    <el-dropdown-item v-if="isFile" command="sendToPeer" :disabled="busy" :divided="canInsert">发送给用户…</el-dropdown-item>
    <template v-else-if="isSharedDirectory">
      <el-dropdown-item command="manageShare" :disabled="busy">管理共享授权…</el-dropdown-item>
      <el-dropdown-item class="deleteAction" command="unshareFolder" :disabled="busy">取消共享</el-dropdown-item>
    </template>
    <el-dropdown-item v-else command="shareFolder" :disabled="busy">共享此目录…</el-dropdown-item>
    <el-dropdown-item command="move" :disabled="busy" divided>
      <slot name="move"><span class="moveLabel">移动到<icon-chevron-right :size="14" aria-hidden="true" /></span></slot>
    </el-dropdown-item>
    <el-dropdown-item v-if="isFile" command="download" divided>下载</el-dropdown-item>
    <el-dropdown-item command="rename" :disabled="busy">重命名</el-dropdown-item>
    <el-dropdown-item class="deleteAction" command="delete" :disabled="busy">删除</el-dropdown-item>
  </el-dropdown-menu>
</template>

<script setup lang="ts">
import { IconChevronRight } from "@tabler/icons-vue";

defineProps<{ canInsert: boolean; isFile: boolean; isSharedDirectory?: boolean; busy?: boolean }>();
</script>

<style scoped lang="scss">
.moveLabel { display: flex; justify-content: space-between; align-items: center; gap: 24px; width: 100%; }
.deleteAction:not(.is-disabled) { color: var(--el-color-danger); }
</style>
