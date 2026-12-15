<template>
  <el-dropdown
    ref="menu"
    trigger="contextmenu"
    virtualTriggering
    :virtualRef="menuAnchor"
    placement="bottom-start"
    :showArrow="false"
    :hideOnClick="false"
    popperClass="sharedAssetActionMenu"
    @command="handleCommand"
    @visibleChange="(opened: boolean) => { if (!opened) moveVisible = false; }">
    <template #dropdown>
      <el-dropdown-menu v-if="activeItem && activeLibrary">
        <el-dropdown-item v-if="canInsert" command="insert" :disabled="busy">
          <icon-arrow-bar-to-down :size="16" aria-hidden="true" />
          <span>插入到画布</span>
        </el-dropdown-item>
        <el-dropdown-item v-if="canPreview" command="preview" :disabled="busy">
          <icon-eye :size="16" aria-hidden="true" />
          <span>预览</span>
        </el-dropdown-item>
        <template v-if="canManageItem">
          <el-dropdown-item command="rename" :disabled="busy" :divided="canInsert || canPreview">
            <icon-pencil :size="16" aria-hidden="true" />
            <span>重命名</span>
          </el-dropdown-item>
          <el-dropdown-item command="move" :disabled="busy">
            <el-popover
              v-model:visible="moveVisible"
              trigger="hover"
              placement="right-start"
              :width="230"
              :offset="0"
              :showArrow="false"
              :showAfter="0"
              :hideAfter="150"
              appendTo=".sharedAssetActionMenu">
              <template #reference>
                <span class="moveTrigger">
                  <icon-folder-share :size="16" aria-hidden="true" />
                  <span class="moveLabel">移动到子文件夹</span>
                  <icon-chevron-right :size="14" aria-hidden="true" />
                </span>
              </template>
              <div class="moveDestinations" role="menu" aria-label="移动到子文件夹" @click.stop @keydown.stop>
                <el-button
                  v-if="isLibraryOwner"
                  text
                  :icon="IconFolderPlus"
                  :disabled="busy"
                  role="menuitem"
                  @click="createFolderAndMove">
                  新建子文件夹
                </el-button>
                <el-scrollbar maxHeight="260px">
                  <el-button
                    v-for="dest in moveDestinations"
                    :key="dest.path || '__root__'"
                    text
                    :icon="IconFolder"
                    :disabled="busy || dest.path === activeItem.folderPath"
                    role="menuitem"
                    :title="dest.label"
                    @click="moveToFolder(dest.path)">
                    {{ dest.label }}
                  </el-button>
                </el-scrollbar>
              </div>
            </el-popover>
          </el-dropdown-item>
          <el-dropdown-item command="delete" :disabled="busy" divided class="dangerItem">
            <icon-trash :size="16" aria-hidden="true" />
            <span>删除素材</span>
          </el-dropdown-item>
        </template>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from "vue";
import { ElMessage, ElMessageBox, type DropdownInstance } from "element-plus";
import { IconArrowBarToDown, IconChevronRight, IconEye, IconFolder, IconFolderPlus, IconFolderShare, IconPencil, IconTrash } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { formatAssetDisplayName } from "@/lib/assetName";
import { accountSession } from "@/stores/accountSession";
import type { SharedAssetItem, SharedAssetLibrary } from "@/stores/collaboration";

const props = defineProps<{ canInsert?: boolean }>();
const emit = defineEmits<{
  insert: [item: SharedAssetItem];
  preview: [item: SharedAssetItem];
  changed: [libraryId: string];
}>();

const menu = ref<DropdownInstance>();
const menuAnchor = shallowRef({ getBoundingClientRect: () => new DOMRect() });
const activeItem = shallowRef<SharedAssetItem>();
const activeLibrary = shallowRef<SharedAssetLibrary>();
const moveVisible = ref(false);
const busy = ref(false);

const isLibraryOwner = computed(() => activeLibrary.value?.permission === "owner");
const canManageItem = computed(() => {
  const lib = activeLibrary.value;
  const item = activeItem.value;
  if (!lib || !item) return false;
  if (lib.permission === "owner") return true;
  if (lib.permission === "write") {
    const uid = accountSession.value.userId;
    return Boolean(uid && item.createdByUserId && item.createdByUserId === uid);
  }
  return false;
});
const canPreview = computed(() => {
  const kind = activeItem.value?.assetKind;
  return kind === "image" || kind === "video" || kind === "audio";
});

const moveDestinations = computed(() => {
  const lib = activeLibrary.value;
  const list = [{ label: translate("共享库根目录"), path: "" }];
  if (!lib) return list;
  for (const folder of lib.folders ?? []) {
    if (folder) list.push({ label: folder, path: folder });
  }
  return list;
});

async function openMenu(event: MouseEvent, item: SharedAssetItem, library: SharedAssetLibrary) {
  menu.value?.handleClose();
  moveVisible.value = false;
  activeItem.value = item;
  activeLibrary.value = library;
  const target = event.currentTarget as HTMLElement;
  const rect = event.type === "contextmenu" ? new DOMRect(event.clientX, event.clientY, 0, 0) : target.getBoundingClientRect();
  menuAnchor.value = { getBoundingClientRect: () => rect };
  await nextTick();
  menu.value?.handleOpen();
}

function closeMenu() {
  moveVisible.value = false;
  menu.value?.handleClose();
}

function showError(error: unknown) {
  if (error === "cancel" || error === "close") return;
  ElMessage.error(error instanceof Error ? error.message : translate("操作失败"));
}

async function moveToFolder(targetFolder: string) {
  const item = activeItem.value;
  const lib = activeLibrary.value;
  if (!item || !lib || busy.value) return;
  closeMenu();
  busy.value = true;
  try {
    await http({
      method: "POST",
      url: "/api/sharedAssets/updateItem",
      data: {
        libraryId: lib.libraryId,
        itemId: item.itemId,
        targetFolder,
      },
    });
    ElMessage.success(translate("已移动到目标子文件夹"));
    emit("changed", lib.libraryId);
  } catch (error) {
    showError(error);
  } finally {
    busy.value = false;
  }
}

async function createFolderAndMove() {
  const item = activeItem.value;
  const lib = activeLibrary.value;
  if (!item || !lib || !isLibraryOwner.value || busy.value) return;
  closeMenu();
  try {
    const { value } = await ElMessageBox.prompt(
      translate("新子文件夹将创建在当前共享库根目录"),
      translate("新建子文件夹"),
      {
        inputValue: translate("新建文件夹"),
        inputPattern: /^[^\\/]+$/,
        inputValidator: val => !!val?.trim() || translate("请输入子文件夹名称"),
        inputErrorMessage: translate("名称不能包含斜杠"),
        confirmButtonText: translate("创建并移动"),
        cancelButtonText: translate("取消"),
      },
    );
    const folderPath = value.trim();
    busy.value = true;
    await http({
      method: "POST",
      url: "/api/sharedAssets/createFolder",
      data: { libraryId: lib.libraryId, folderPath },
    });
    await http({
      method: "POST",
      url: "/api/sharedAssets/updateItem",
      data: { libraryId: lib.libraryId, itemId: item.itemId, targetFolder: folderPath },
    });
    ElMessage.success(translate("已创建子文件夹并移动素材"));
    emit("changed", lib.libraryId);
  } catch (error) {
    showError(error);
  } finally {
    busy.value = false;
  }
}

async function handleCommand(command: string) {
  if (command === "move") {
    moveVisible.value = true;
    return;
  }
  const item = activeItem.value;
  const lib = activeLibrary.value;
  if (!item || !lib) return;
  closeMenu();
  try {
    if (command === "insert") {
      emit("insert", item);
      return;
    }
    if (command === "preview") {
      emit("preview", item);
      return;
    }
    if (command === "rename") {
      const currentName = formatAssetDisplayName(item.name, item.displayName);
      const { value } = await ElMessageBox.prompt(
        translate("素材名称（无需输入文件后缀）"),
        translate("重命名素材"),
        {
          inputValue: currentName,
          inputPattern: /^[^\\/]+$/,
          inputValidator: val => !!val?.trim() || translate("请输入素材名称"),
          inputErrorMessage: translate("名称不能包含斜杠"),
          confirmButtonText: translate("保存"),
          cancelButtonText: translate("取消"),
        },
      );
      busy.value = true;
      try {
        await http({
          method: "POST",
          url: "/api/sharedAssets/updateItem",
          data: {
            libraryId: lib.libraryId,
            itemId: item.itemId,
            displayName: value.trim(),
          },
        });
        ElMessage.success(translate("素材名称已更新"));
        emit("changed", lib.libraryId);
      } finally {
        busy.value = false;
      }
      return;
    }
    if (command === "delete") {
      const display = formatAssetDisplayName(item.name, item.displayName);
      await ElMessageBox.confirm(
        `确定从共享素材库中删除「${display}」吗？该操作不会删除原设备的本地文件。`,
        translate("删除共享素材"),
        { type: "warning", confirmButtonText: translate("删除"), cancelButtonText: translate("取消") },
      );
      busy.value = true;
      try {
        await http({
          method: "POST",
          url: "/api/sharedAssets/removeItem",
          data: { libraryId: lib.libraryId, itemId: item.itemId },
        });
        ElMessage.success(translate("已从共享素材库移除"));
        emit("changed", lib.libraryId);
      } finally {
        busy.value = false;
      }
    }
  } catch (error) {
    showError(error);
  }
}

defineExpose({ openMenu });
</script>

<style lang="scss" scoped>
.moveTrigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;

  .moveLabel {
    flex: 1;
    min-width: 112px;
  }
}

.moveDestinations {
  .el-button {
    display: flex;
    justify-content: flex-start;
    width: 100%;
    margin: 0;
    padding: 8px;
    font-weight: normal;

    :deep(> span) {
      display: block;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  }
}

:deep(.dangerItem) {
  color: var(--el-color-danger);
}
</style>
