<template>
  <assetBrowser
    v-if="visible && expanded"
    v-model:folder="folder"
    v-model:searchQuery="searchQuery"
    v-model:newFolderName="newFolderName"
    v-model:libraryScope="libraryScope"
    v-model:selectedLibraryId="selectedLibraryId"
    v-model:sharedFolder="sharedFolder"
    :entries="entries"
    :loading="loading"
    :uploading="uploading"
    :newFolderParent="newFolderParent"
    :folderSaving="folderSaving"
    :mediaKind="mediaKind"
    :assetUrl="assetUrl"
    :accept="accept"
    :selectionOrder="selectionOrder"
    :canSelect="canSelect"
    :selecting="selecting"
    :expandedFolders="expandedFolders"
    :sharedLibraries="sharedLibraries"
    :sharedItems="sharedItems"
    :sharedLoading="sharedLoading"
    :sharedUploading="sharedUploading"
    :unsharing="unsharing"
    :pendingGrantCount="pendingGrantCount"
    :canInsertShared="!!insertSharedCanvasAsset"
    @select="emit('select', $event)"
    @upload="fileInput?.click()"
    @startFolder="startFolder"
    @saveFolder="saveFolder"
    @cancelFolder="cancelFolder"
    @preview="openPreview"
    @menu="openItemMenu"
    @drag="startAssetDrag"
    @expandFolder="expandFolder"
    @collapseFolder="collapseFolder"
    @openShareAuth="shareAuthVisible = true"
    @createLibrary="openShareFolder()"
    @syncLibrary="syncSharedLibrary"
    @unshareLibrary="unshareSharedLibrary"
    @uploadShared="triggerSharedUpload"
    @createSharedFolder="promptCreateSharedFolder"
    @sharedMenu="openSharedItemMenu"
    @previewShared="openSharedPreview"
    @insertShared="insertSharedItem"
    @dragShared="handleSharedDrag" />
  <el-card v-else-if="visible" class="assetLibrary" shadow="never" :bodyStyle="{ padding: '8px' }" role="region" aria-label="素材库" @dblclick.stop>
    <div class="libraryScopeBar">
      <el-segmented v-model="libraryScope" :options="compactScopeOptions" size="small" block aria-label="素材库分类" />
    </div>
    <div class="libraryToolbar">
      <el-input v-model="searchQuery" class="searchInput" :prefixIcon="IconSearch" placeholder="搜索素材" aria-label="搜索素材" clearable @keydown.esc.stop="searchQuery = ''" />
      <template v-if="libraryScope === 'local'">
        <el-button class="toolbarButton" text :icon="IconUpload" title="本地上传" aria-label="本地上传" :loading="uploading" :disabled="loading || newFolderParent !== undefined" @click="fileInput?.click()" />
        <el-button class="toolbarButton" text :icon="IconFolderPlus" title="新建文件夹" aria-label="新建文件夹" :disabled="newFolderParent !== undefined" @click="startFolder" />
        <el-badge isDot :hidden="!pendingGrantCount">
          <el-button class="toolbarButton" text :icon="IconShare" title="共享授权管理" aria-label="共享授权管理" @click="shareAuthVisible = true" />
        </el-badge>
      </template>
      <template v-else>
        <el-button
          v-if="canUploadToActiveShared"
          class="toolbarButton"
          text
          :icon="IconUpload"
          title="添加素材到共享库"
          aria-label="添加素材到共享库"
          :loading="sharedUploading"
          @click="activeSharedLibrary && triggerSharedUpload(activeSharedLibrary, sharedFolder)" />
        <el-button class="toolbarButton" text :icon="IconRefresh" title="同步共享库" aria-label="同步共享库" :loading="sharedLoading" @click="refreshActiveShared" />
        <el-badge isDot :hidden="!pendingGrantCount">
          <el-button class="toolbarButton" text :icon="IconShare" title="共享授权管理" aria-label="共享授权管理" @click="shareAuthVisible = true" />
        </el-badge>
      </template>
      <el-button class="toolbarButton" text :icon="IconX" title="关闭素材库" aria-label="关闭素材库" @click="visible = false" />
    </div>
    <div v-if="libraryScope !== 'local' && scopedLibraries.length" class="compactLibraryBar">
      <el-select
        v-model="selectedLibraryId"
        class="compactLibrarySelect"
        size="small"
        aria-label="选择共享素材库">
        <el-option v-for="lib in scopedLibraries" :key="lib.libraryId" :label="`${lib.name} (${lib.itemCount})`" :value="lib.libraryId" />
      </el-select>
    </div>
    <div v-if="libraryScope !== 'local' && activeSharedLibrary && sharedFolder" class="compactFolderNav">
      <el-button text size="small" :icon="IconChevronLeft" @click="navigateSharedFolderUp">返回上级</el-button>
      <span class="compactFolderPath" :title="sharedFolder">{{ sharedFolder }}</span>
    </div>
    <el-scrollbar v-if="libraryScope === 'local'" class="libraryScroll" maxHeight="min(440px, calc(100dvh - 230px))">
      <el-tree ref="assetTree" class="assetTree" :data="displayEntries" nodeKey="path" :props="{ label: 'name' }" :icon="IconChevronRight" :currentNodeKey="folder === '.' ? undefined : folder" :filterNodeMethod="filterEntry" :defaultExpandAll="generalSettings.assetFoldersExpanded" :defaultExpandedKeys="expandedFolders" :autoExpandParent="false" highlightCurrent :emptyText="loading ? '' : searchQuery.trim() ? '没有找到匹配的素材' : '暂无素材'" @nodeClick="selectFolder" @nodeExpand="(entry: AssetEntry) => expandFolder(entry.path)" @nodeCollapse="(entry: AssetEntry) => collapseFolder(entry.path)">
        <template #default="{ data, node }">
          <div class="assetEntry" :title="data.type === 'file' ? formatAssetDisplayName(data.name) : data.name" :draggable="data.type === 'file'" @dragstart.stop="startAssetDrag($event, data)" @dblclick.stop="openPreview(data)" @contextmenu="openItemMenu($event, data)">
            <span v-if="data.type === 'directory'" class="fileIcon"><component :is="node.expanded && !node.isLeaf ? IconFolderOpen : IconFolder" :size="18" aria-hidden="true" /></span>
            <mentionThumbnail v-else-if="mediaKind(data) === 'image'" class="assetThumbnail" :thumbnail="{ url: data.path, mimeType: getMediaMimeType({ name: data.path, type: '' }) }" globalAsset @click.stop="openPreview(data)"><icon-photo :size="18" /></mentionThumbnail>
            <mentionThumbnail v-else-if="mediaKind(data) === 'video'" class="assetThumbnail" :thumbnail="{ url: data.path, mimeType: mentionAssetType(data.path).mimeType }" globalAsset @click.stop="openPreview(data)"><icon-video :size="18" /></mentionThumbnail>
            <span v-else class="fileIcon">
              <icon-music v-if="mediaKind(data) === 'audio'" :size="18" />
              <icon-file v-else :size="18" />
            </span>
            <el-input v-if="data.draft" ref="folderInput" v-model="newFolderName" class="folderNameInput" size="small" aria-label="文件夹名称" :disabled="folderSaving" @click.stop @keydown.stop @keydown.enter.prevent="saveFolder" @keydown.esc.prevent="cancelFolder" @blur="saveFolder" />
            <span v-else class="assetName">{{ data.type === 'file' ? formatAssetDisplayName(data.name) : data.name }}</span>
            <span v-if="data.type === 'directory' && !data.draft && ownedSharedByFolder.has(data.path)" class="sharedTag" title="已共享给协作成员">已共享</span>
            <el-button v-if="mediaKind(data)" class="moreButton" text :icon="IconEye" :aria-label="'预览 ' + formatAssetDisplayName(data.name)" title="预览（也可双击素材）" @click.stop="openPreview(data)" />
            <el-button v-if="!data.draft" class="moreButton" text :icon="IconDots" :aria-label="'更多 ' + formatAssetDisplayName(data.name)" title="更多" @click.stop="openItemMenu($event, data)" />
          </div>
        </template>
      </el-tree>
    </el-scrollbar>
    <el-scrollbar v-else v-loading="sharedLoading" class="libraryScroll" maxHeight="min(420px, calc(100dvh - 260px))">
      <div v-if="filteredCompactSharedItems.length || (!searchQuery.trim() && compactSharedSubfolders.length)" class="compactSharedList">
        <div
          v-for="sub in searchQuery.trim() ? [] : compactSharedSubfolders"
          :key="'folder:' + sub.path"
          class="compactSharedRow folderRow"
          @click="sharedFolder = sub.path">
          <span class="fileIcon"><icon-folder :size="18" aria-hidden="true" /></span>
          <div class="compactMeta">
            <span class="assetName" :title="sub.name">{{ sub.name }}</span>
            <span class="compactStatus">{{ sub.itemCount }} 个素材</span>
          </div>
          <icon-chevron-right :size="14" class="folderArrow" aria-hidden="true" />
        </div>
        <div
          v-for="item in filteredCompactSharedItems"
          :key="item.itemId"
          class="compactSharedRow"
          draggable="true"
          @dragstart.stop="handleSharedDrag($event, item)"
          @dblclick.stop="openSharedPreview(item)"
          @contextmenu.prevent.stop="activeSharedLibrary && openSharedItemMenu($event, item, activeSharedLibrary)">
          <img
            v-if="(item.assetKind === 'image' || item.assetKind === 'video') && !failedSharedThumbs.has(item.itemId)"
            class="compactThumb"
            :src="sharedThumbUrl(item)"
            :alt="formatAssetDisplayName(item.name, item.displayName)"
            loading="lazy"
            @error="markSharedThumbFailed(item.itemId)" />
          <span v-else class="fileIcon">
            <icon-photo v-if="item.assetKind === 'image'" :size="18" />
            <icon-video v-else-if="item.assetKind === 'video'" :size="18" />
            <icon-music v-else-if="item.assetKind === 'audio'" :size="18" />
            <icon-file v-else :size="18" />
          </span>
          <div class="compactMeta">
            <span class="assetName" :title="formatAssetDisplayName(item.name, item.displayName)">{{ formatAssetDisplayName(item.name, item.displayName) }}</span>
            <span class="compactStatus">
              {{ item.cachedLocally ? "已缓存" : item.fetchState === "waitingSourceOnline" ? "源离线待同步" : (item.channel === "lan" ? "LAN" : "WAN") }}
              <template v-if="searchQuery.trim() && item.folderPath"> · {{ item.folderPath }}</template>
            </span>
          </div>
          <el-button v-if="insertSharedCanvasAsset" class="moreButton" text :icon="IconArrowBarToDown" title="插入到画布" aria-label="插入到画布" @click.stop="insertSharedItem(item)" />
          <el-button v-if="activeSharedLibrary" class="moreButton" text :icon="IconDots" title="更多操作" aria-label="更多操作" @click.stop="openSharedItemMenu($event, item, activeSharedLibrary)" />
        </div>
      </div>
      <div v-else-if="!sharedLoading" class="compactEmpty">
        {{ scopedLibraries.length ? (sharedFolder ? "当前子文件夹暂无素材" : "当前共享库暂无素材") : "暂无共享素材库" }}
      </div>
    </el-scrollbar>
    <div v-if="previewAsset?.kind === 'audio'" class="audioPreview">
      <div class="audioHeader">
        <span :title="previewAsset.name">{{ previewAsset.name }}</span>
        <el-button text :icon="IconX" aria-label="关闭音频预览" @click="previewAsset = undefined" />
      </div>
      <el-alert v-if="previewError" :title="previewError" type="error" :closable="false" showIcon />
      <audio v-else :src="mediaSrc" :aria-label="previewAsset.name" controls preload="auto" @loadeddata="handleLoaded" @error="handleError" />
      <p v-if="preparing" role="status">正在生成兼容预览…</p>
    </div>
  </el-card>

  <input ref="fileInput" type="file" multiple hidden aria-label="选择本地素材" :disabled="uploading" @change="uploadFiles" />
  <input ref="sharedFileInput" type="file" multiple hidden aria-label="选择素材上传到共享库" :disabled="sharedUploading" @change="uploadSharedFiles" />
  <assetMenu
    v-if="visible"
    ref="assetMenuRef"
    :entries="entries"
    :insert="canSelect ? undefined : insertCanvasAsset"
    :sharedByFolder="ownedSharedByFolder"
    @changed="refreshAssets"
    @sendToPeer="openSendAsset"
    @shareFolder="entry => openShareFolder(entry.path, entry.name)"
    @manageShare="shareAuthVisible = true"
    @unshareFolder="unshareSharedLibrary" />
  <sharedAssetMenu
    v-if="visible"
    ref="sharedAssetMenuRef"
    :canInsert="!!insertSharedCanvasAsset"
    @insert="insertSharedItem"
    @preview="openSharedPreview"
    @changed="handleSharedLibraryItemsMutated" />
  <shareAuthDrawer v-model="shareAuthVisible" @changed="handleSharedChanged" />
  <shareFolderDialog v-model="shareFolderVisible" :folderPath="shareTargetPath" :folderName="shareTargetName" @shared="handleSharedChanged" />
  <sendToPeerDialog v-model="sendAssetVisible" :items="sendAssetItems" />

  <el-image-viewer v-if="previewAsset?.kind === 'image'" :urlList="[mediaSrc]" teleported @error="handleError" @close="previewAsset = undefined" />

  <el-dialog :modelValue="previewAsset?.kind === 'video'" :title="previewAsset?.name" width="min(800px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose @update:modelValue="previewAsset = undefined">
    <div v-if="previewAsset?.kind === 'video'" class="assetPreview">
      <el-alert v-if="previewError" :title="previewError" type="error" :closable="false" showIcon />
      <video v-else class="previewVideo" :src="mediaSrc" :aria-label="previewAsset.name" controls playsinline preload="auto" @loadeddata="handleLoaded" @error="handleError" />
      <p v-if="preparing" role="status">正在生成兼容预览…</p>
    </div>
  </el-dialog>

  <el-dialog v-if="expanded" :modelValue="previewAsset?.kind === 'audio'" :title="previewAsset?.name" width="min(560px, calc(100vw - 32px))" alignCenter appendToBody destroyOnClose @update:modelValue="previewAsset = undefined">
    <div v-if="previewAsset?.kind === 'audio'" class="assetPreview">
      <el-alert v-if="previewError" :title="previewError" type="error" :closable="false" showIcon />
      <audio v-else class="previewAudio" :src="mediaSrc" :aria-label="previewAsset.name" controls preload="auto" @loadeddata="handleLoaded" @error="handleError" />
      <p v-if="preparing" role="status">正在生成兼容预览…</p>
    </div>
  </el-dialog>

  <el-dialog v-model="saveVisible" title="保存到素材库" width="460px" alignCenter appendToBody destroyOnClose :closeOnClickModal="false" @opened="assetNameInput?.select()">
    <el-form class="saveForm" labelPosition="top" @submit.prevent="saveAsset">
      <el-form-item v-if="!batchOutputs.length" :label="choosingFolder ? '文件夹名称' : '素材名称'">
        <el-input
          ref="assetNameInput"
          v-model="assetName"
          :aria-label="choosingFolder ? '文件夹名称' : '素材名称'"
          :placeholder="choosingFolder ? '' : '输入素材名称（无需输入文件后缀）'"
          :disabled="saving"
          @keydown.enter.prevent="saveAsset" />
      </el-form-item>
      <el-form-item v-if="outputs.length > 1" label="节点输出">
        <el-select v-model="selectedOutput" aria-label="节点输出" :disabled="saving">
          <el-option v-for="(item, index) in outputs" :key="index" :label="item.label" :value="index" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="!choosingFolder && writableMountedSharedLibraries.length" label="目标素材库">
        <el-select v-model="saveTargetLibraryId" aria-label="目标素材库" :disabled="saving">
          <el-option label="我的素材库（含已共享目录）" value="local" />
          <el-option
            v-for="lib in writableMountedSharedLibraries"
            :key="lib.libraryId"
            :label="`${lib.name}（共享给我 · 可修改）`"
            :value="lib.libraryId" />
        </el-select>
      </el-form-item>
      <div class="saveLocation">
        <div class="locationHeader">
          <span>保存位置</span>
          <el-button v-if="canCreateSaveFolder" text :icon="IconFolderPlus" :disabled="saving || saveFolderName !== undefined" @click="startSaveFolder">新建文件夹</el-button>
        </div>
        <div class="locationPath" :title="saveLocationLabel">{{ saveLocationLabel }}</div>
        <el-scrollbar class="saveFolderScroll" maxHeight="220px">
          <el-tree
            class="saveFolderTree"
            :data="saveFolderTreeData"
            nodeKey="path"
            :props="{ label: 'name' }"
            :icon="IconChevronRight"
            :currentNodeKey="saveDirectory"
            :expandOnClickNode="false"
            :defaultExpandAll="generalSettings.assetFoldersExpanded"
            :defaultExpandedKeys="saveExpandedKeys"
            highlightCurrent
            @nodeClick="(entry: AssetEntry) => { if (!saving && saveFolderName === undefined) saveDirectory = entry.path; }">
            <template #default="{ data, node }">
              <span class="saveFolderEntry">
                <component :is="node.expanded && !node.isLeaf ? IconFolderOpen : IconFolder" :size="18" aria-hidden="true" />
                <span>{{ data.name }}</span>
                <span v-if="saveTargetLibraryId === 'local' && ownedSharedByFolder.has(data.path)" class="sharedTag">已共享</span>
              </span>
            </template>
          </el-tree>
        </el-scrollbar>
        <p v-if="!canCreateSaveFolder" class="sharedFolderTip">被共享素材库仅允许保存到根目录或已有子文件夹，不支持新建子文件夹。</p>
        <div v-if="saveFolderName !== undefined" class="createFolderRow">
          <el-input ref="saveFolderInput" v-model="saveFolderName" aria-label="新文件夹名称" :disabled="folderSaving" @keydown.enter.prevent="createFolder" @keydown.esc.stop="saveFolderName = undefined" />
          <el-button :loading="folderSaving" :disabled="!saveFolderName.trim()" @click="createFolder">创建</el-button>
          <el-button text :disabled="folderSaving" @click="saveFolderName = undefined">取消</el-button>
        </div>
      </div>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="saveVisible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="(!batchOutputs.length && (!assetName.trim() || /[\\/]/.test(assetName))) || saveFolderName !== undefined" @click="saveAsset">保存</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import axios from "axios";
import { t } from "@wauleflow/i18n/vue";
import { ElMessage, ElMessageBox, ElTree, type InputInstance, type TreeNodeData } from "element-plus";
import { IconArrowBarToDown, IconChevronLeft, IconChevronRight, IconDots, IconEye, IconFile, IconFolder, IconFolderOpen, IconFolderPlus, IconMusic, IconPhoto, IconRefresh, IconSearch, IconShare, IconUpload, IconVideo, IconX } from "@tabler/icons-vue";
import type { NodeOutput } from "@wauleflow/nodes-scaffold/values";
import { mentionAssetType } from "@wauleflow/server/agent/mentionSources";
import mentionThumbnail from "@/components/agent/mentionThumbnail.vue";
import { startAssetDrag, startSharedAssetDrag, type SharedAssetDragPayload } from "../canvasDrop";
import { composeAssetFilename, formatAssetDisplayName, splitAssetFilename } from "@/lib/assetName";
import http from "@/lib/http";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { generalSettings } from "@/stores/settings";
import { normalizeSharedItem, ownedSharedByFolder, pendingGrantCount, refreshSharedGrants, refreshSharedLibraries, sharedLibraries, type SharedAssetItem, type SharedAssetLibrary } from "@/stores/collaboration";
import shareAuthDrawer from "@/components/collaboration/shareAuthDrawer.vue";
import shareFolderDialog from "@/components/collaboration/shareFolderDialog.vue";
import sendToPeerDialog, { type SendPeerPayloadItem } from "@/components/collaboration/sendToPeerDialog.vue";
import assetMenu from "./assetMenu.vue";
import sharedAssetMenu from "./sharedAssetMenu.vue";
import assetBrowser from "./assetBrowser.vue";
import { useMediaPreview } from "@wauleflow/node-shared/mediaPreview";
import { getMediaMimeType } from "@wauleflow/node-shared/mediaTypes";

type AssetEntry = { name: string; path: string; type: "file" | "directory"; children?: AssetEntry[]; draft?: boolean };
type AssetOutput = { label: string; output: NodeOutput };

const props = defineProps<{ directory?: string; expanded?: boolean; accept?: string; selectionOrder?: Map<string, number>; canSelect?: (entry: AssetEntry) => boolean; selecting?: boolean }>();
const emit = defineEmits<{ select: [entry: AssetEntry] }>();
const visible = defineModel<boolean>({ default: false });
const saveVisible = ref(false);
const saving = ref(false);
const entries = ref<AssetEntry[]>([]);
const loading = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement>();
const sharedFileInput = ref<HTMLInputElement>();
const sharedUploading = ref(false);
const pendingSharedUploadTarget = ref<{ libraryId: string; folder: string }>();
const folder = ref(".");
const assetName = ref("");
const assetNameInput = ref<InputInstance>();
const saveTargetLibraryId = ref<string>("local");
const saveDirectory = ref(".");
const saveFolderName = ref<string>();
const saveFolderInput = ref<InputInstance>();
const writableMountedSharedLibraries = computed(() => sharedLibraries.value.filter(lib => lib.scope === "sharedWithMe" && lib.permission === "write"));
const activeSaveSharedLibrary = computed(() => saveTargetLibraryId.value === "local"
  ? undefined
  : writableMountedSharedLibraries.value.find(lib => lib.libraryId === saveTargetLibraryId.value));
const canCreateSaveFolder = computed(() => saveTargetLibraryId.value === "local");
const saveLocationLabel = computed(() => {
  if (activeSaveSharedLibrary.value) {
    const base = activeSaveSharedLibrary.value.name;
    return !saveDirectory.value || saveDirectory.value === "." ? `${base}（根目录）` : `${base} / ${saveDirectory.value.split("/").join(" / ")}`;
  }
  return saveDirectory.value === "." ? "我的素材库" : `我的素材库 / ${saveDirectory.value.split("/").join(" / ")}`;
});
const saveExpandedKeys = computed(() => [saveDirectory.value]);
const expandedFolders = ref<string[]>([]);
const searchQuery = ref("");
const assetTree = ref<InstanceType<typeof ElTree>>();
const folderInput = ref<InputInstance>();
const newFolderParent = ref<string>();
const newFolderName = ref("");
const folderSaving = ref(false);
const assetMenuRef = ref<InstanceType<typeof assetMenu>>();
const sharedAssetMenuRef = ref<InstanceType<typeof sharedAssetMenu>>();
const insertCanvasAsset = inject<((path: string) => Promise<void>) | undefined>("insertCanvasAsset", undefined);
const insertSharedCanvasAsset = inject<((payload: SharedAssetDragPayload) => Promise<void>) | undefined>("insertSharedCanvasAsset", undefined);
const libraryScope = ref<"local" | "sharedWithMe">("local");
const compactScopeOptions = [
  { label: "我的素材库", value: "local" },
  { label: "共享给我", value: "sharedWithMe" },
];
const selectedLibraryId = ref("");
const sharedFolder = ref("");
const sharedItems = ref<SharedAssetItem[]>([]);
const sharedLoading = ref(false);
const unsharing = ref(false);
const shareAuthVisible = ref(false);
const shareFolderVisible = ref(false);
const shareTargetPath = ref("");
const shareTargetName = ref("");
const sendAssetVisible = ref(false);
const sendAssetItems = ref<SendPeerPayloadItem[]>([]);
const scopedLibraries = computed(() => sharedLibraries.value.filter(lib => lib.scope === "sharedWithMe"));
const activeSharedLibrary = computed(() => scopedLibraries.value.find(lib => lib.libraryId === selectedLibraryId.value) ?? scopedLibraries.value[0]);
const canUploadToActiveShared = computed(() => {
  const lib = activeSharedLibrary.value;
  return Boolean(lib && (lib.permission === "owner" || lib.permission === "write"));
});
const compactSharedFoldersAll = computed(() => {
  const set = new Set<string>();
  const add = (dir: string) => {
    const clean = dir.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!clean || clean === ".") return;
    const parts = clean.split("/");
    for (let i = 0; i < parts.length; i++) set.add(parts.slice(0, i + 1).join("/"));
  };
  for (const f of activeSharedLibrary.value?.folders ?? []) add(f);
  for (const item of sharedItems.value) {
    if (item.folderPath) add(item.folderPath);
  }
  return [...set].sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
});
const compactSharedSubfolders = computed(() => {
  const parent = sharedFolder.value;
  const prefix = parent ? `${parent}/` : "";
  return compactSharedFoldersAll.value
    .filter(path => (prefix ? path.startsWith(prefix) && !path.slice(prefix.length).includes("/") : !path.includes("/")))
    .map(path => ({
      name: prefix ? path.slice(prefix.length) : path,
      path,
      itemCount: sharedItems.value.filter(item => item.folderPath === path || item.folderPath.startsWith(`${path}/`)).length,
    }));
});
const filteredCompactSharedItems = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase();
  if (query) {
    return sharedItems.value.filter(item =>
      formatAssetDisplayName(item.name, item.displayName).toLocaleLowerCase().includes(query)
      || item.name.toLocaleLowerCase().includes(query)
      || item.folderPath.toLocaleLowerCase().includes(query),
    );
  }
  return sharedItems.value.filter(item => item.folderPath === sharedFolder.value);
});

function navigateSharedFolderUp() {
  if (!sharedFolder.value) return;
  const idx = sharedFolder.value.lastIndexOf("/");
  sharedFolder.value = idx > 0 ? sharedFolder.value.slice(0, idx) : "";
}

function openSharedItemMenu(event: MouseEvent, item: SharedAssetItem, library: SharedAssetLibrary) {
  sharedAssetMenuRef.value?.openMenu(event, item, library);
}

function triggerSharedUpload(library: SharedAssetLibrary, targetFolder: string) {
  if (sharedUploading.value) return;
  pendingSharedUploadTarget.value = { libraryId: library.libraryId, folder: targetFolder || "" };
  sharedFileInput.value?.click();
}

async function uploadSharedFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  const target = pendingSharedUploadTarget.value;
  if (!files.length || !target || sharedUploading.value) return;
  sharedUploading.value = true;
  let uploaded = 0;
  try {
    for (const file of files) {
      try {
        const displayName = splitAssetFilename(file.name).baseName || file.name;
        await axios.put("/api/sharedAssets/uploadItem", file, {
          params: {
            libraryId: target.libraryId,
            filename: file.name,
            displayName,
            ...(target.folder ? { folder: target.folder } : {}),
            ...(file.type ? { mimeType: file.type } : {}),
          },
          headers: { "Content-Type": "application/octet-stream" },
        });
        uploaded++;
      } catch (error) {
        showError(error, file.name);
      }
    }
    if (uploaded) {
      ElMessage.success(t`已添加 ${uploaded} 个素材到共享素材库`);
      await handleSharedLibraryItemsMutated(target.libraryId);
    }
  } finally {
    sharedUploading.value = false;
  }
}

async function promptCreateSharedFolder(library: SharedAssetLibrary, parentFolder: string) {
  if (library.permission !== "owner") return;
  try {
    const { value } = await ElMessageBox.prompt(
      parentFolder ? `将在「${parentFolder}」下新建子文件夹` : "将在共享素材库根目录新建子文件夹",
      "新建子文件夹",
      {
        inputValue: "新建文件夹",
        inputPattern: /^[^\\/]+$/,
        inputValidator: val => !!val?.trim() || "请输入子文件夹名称",
        inputErrorMessage: "名称不能包含斜杠",
        confirmButtonText: "创建",
        cancelButtonText: "取消",
      },
    );
    const name = value.trim();
    const folderPath = parentFolder ? `${parentFolder}/${name}` : name;
    await http({
      method: "POST",
      url: "/api/sharedAssets/createFolder",
      data: { libraryId: library.libraryId, folderPath },
    });
    ElMessage.success("子文件夹已创建");
    await handleSharedLibraryItemsMutated(library.libraryId);
  } catch (error) {
    if (error !== "cancel" && error !== "close") showError(error);
  }
}

async function handleSharedLibraryItemsMutated(libraryId: string) {
  await refreshSharedLibraries();
  if (libraryScope.value !== "local" && selectedLibraryId.value === libraryId) {
    await loadSharedItems(libraryId);
  }
}

const failedSharedThumbs = ref(new Set<string>());

function markSharedThumbFailed(itemId: string) {
  if (failedSharedThumbs.value.has(itemId)) return;
  const next = new Set(failedSharedThumbs.value);
  next.add(itemId);
  failedSharedThumbs.value = next;
}

function sharedThumbUrl(item: SharedAssetItem) {
  return `/api/sharedAssets/thumb?libraryId=${encodeURIComponent(item.libraryId)}&itemId=${encodeURIComponent(item.itemId)}`;
}

function openShareFolder(path = "", name = "") {
  shareTargetPath.value = path;
  shareTargetName.value = name;
  shareFolderVisible.value = true;
}

function openSendAsset(entry: AssetEntry) {
  if (entry.type !== "file") return;
  sendAssetItems.value = [{
    sourceType: "assetFile",
    path: entry.path,
    filename: entry.name,
    mimeType: getMediaMimeType({ name: entry.name, type: "" }),
  }];
  sendAssetVisible.value = true;
}

async function loadSharedItems(libraryId: string) {
  if (!libraryId) {
    sharedItems.value = [];
    return;
  }
  sharedLoading.value = true;
  try {
    const result = await http<Record<string, unknown>[] | { list?: Record<string, unknown>[]; items?: Record<string, unknown>[] }>({
      method: "GET",
      url: "/api/sharedAssets/items",
      params: { libraryId },
    });
    const list = Array.isArray(result) ? result : (result?.list ?? result?.items ?? []);
    failedSharedThumbs.value = new Set();
    sharedItems.value = list.map(normalizeSharedItem);
    const targetLib = sharedLibraries.value.find(lib => lib.libraryId === libraryId);
    if (targetLib && targetLib.itemCount !== sharedItems.value.length) {
      targetLib.itemCount = sharedItems.value.length;
    }
  } catch (error) {
    showError(error);
    sharedItems.value = [];
  } finally {
    sharedLoading.value = false;
  }
}

async function syncSharedLibrary(libraryId: string) {
  if (!libraryId) return;
  sharedLoading.value = true;
  try {
    await http({ method: "POST", url: "/api/sharedAssets/syncLibrary", data: { libraryId } });
    await Promise.all([
      refreshSharedLibraries(),
      loadEntries().catch(() => {}),
      libraryScope.value !== "local" && selectedLibraryId.value === libraryId ? loadSharedItems(libraryId) : Promise.resolve(),
    ]);
    ElMessage.success("共享素材库同步完成");
  } catch (error) {
    showError(error);
  } finally {
    sharedLoading.value = false;
  }
}

function refreshActiveShared() {
  if (selectedLibraryId.value) void syncSharedLibrary(selectedLibraryId.value);
  else void refreshSharedLibraries();
}

async function handleSharedChanged() {
  await Promise.all([refreshSharedLibraries(), refreshSharedGrants()]);
  if (libraryScope.value !== "local") {
    if (selectedLibraryId.value && scopedLibraries.value.some(lib => lib.libraryId === selectedLibraryId.value)) {
      await loadSharedItems(selectedLibraryId.value);
    } else {
      selectedLibraryId.value = scopedLibraries.value[0]?.libraryId ?? "";
      if (!selectedLibraryId.value) sharedItems.value = [];
    }
  }
}

async function unshareSharedLibrary(lib: SharedAssetLibrary) {
  if (unsharing.value || !lib.libraryId) return;
  const confirmed = await ElMessageBox.confirm(
    `确定取消共享素材库「${lib.name}」吗？取消后，其他成员将无法再查看或使用该共享库；已缓存到本地及已导入画布的文件不会被删除。`,
    "取消共享素材库",
    { confirmButtonText: "确认取消共享", cancelButtonText: "暂不取消", type: "warning" },
  ).then(() => true, () => false);
  if (!confirmed) return;
  unsharing.value = true;
  try {
    await http({
      method: "POST",
      url: "/api/sharedAssets/unshareLibrary",
      data: { libraryId: lib.libraryId },
    });
    if (selectedLibraryId.value === lib.libraryId) {
      selectedLibraryId.value = "";
      sharedItems.value = [];
    }
    await Promise.all([refreshSharedLibraries(), refreshSharedGrants()]);
    ElMessage.success("已取消共享，本地及已缓存文件均已保留");
  } catch (error) {
    showError(error);
  } finally {
    unsharing.value = false;
  }
}

function handleExternalSharedChanged() {
  if (visible.value) {
    // 协同成员往「我共享的本地文件夹」新增/改名/移动/删除素材时，自动刷新本地素材树
    void loadEntries().catch(() => {});
  }
  if (libraryScope.value === "local") return;
  if (!scopedLibraries.value.some(lib => lib.libraryId === selectedLibraryId.value)) {
    selectedLibraryId.value = scopedLibraries.value[0]?.libraryId ?? "";
    if (!selectedLibraryId.value) sharedItems.value = [];
  } else if (selectedLibraryId.value && visible.value) {
    void loadSharedItems(selectedLibraryId.value);
  }
}

function openSharedPreview(item: SharedAssetItem) {
  if (item.assetKind !== "image" && item.assetKind !== "video" && item.assetKind !== "audio") return;
  previewError.value = "";
  previewAsset.value = {
    name: item.name,
    url: `/api/sharedAssets/stream?libraryId=${encodeURIComponent(item.libraryId)}&itemId=${encodeURIComponent(item.itemId)}`,
    kind: item.assetKind,
  };
}

function handleSharedDrag(event: DragEvent, item: SharedAssetItem) {
  startSharedAssetDrag(event, {
    libraryId: item.libraryId,
    itemId: item.itemId,
    filename: item.name,
    mimeType: item.mimeType,
    assetKind: item.assetKind,
  });
}

async function insertSharedItem(item: SharedAssetItem) {
  await insertSharedCanvasAsset?.({
    libraryId: item.libraryId,
    itemId: item.itemId,
    filename: item.name,
    mimeType: item.mimeType,
    assetKind: item.assetKind,
  });
}
const previewAsset = ref<{ name: string; url: string; kind: "image" | "audio" | "video" }>();
const { src: mediaSrc, preparing, error: previewError, handleError, handleLoaded } = useMediaPreview(() => previewAsset.value?.url, () => previewAsset.value?.kind ?? "image");
watch(previewError, error => { if (error && previewAsset.value?.kind === "image") ElMessage.error(error); });
let loadRequest = 0;
onMounted(() => window.addEventListener("wauleflow:shared-libraries-changed", handleExternalSharedChanged));
onBeforeUnmount(() => {
  loadRequest++;
  window.removeEventListener("wauleflow:shared-libraries-changed", handleExternalSharedChanged);
});

function assetUrl(path: string) {
  return `/api/assets/read?path=${encodeURIComponent(path)}`;
}

function mediaKind(entry: AssetEntry) {
  if (entry.type !== "file" || entry.draft) return;
  const mimeType = getMediaMimeType({ name: entry.name, type: "" });
  if (mimeType === "audio/pcm") return;
  const kind = mimeType.split("/")[0];
  if (kind === "image" || kind === "video" || kind === "audio") return kind;
}

function openPreview(entry: AssetEntry) {
  const kind = mediaKind(entry);
  if (!kind) return;
  previewError.value = "";
  previewAsset.value = { name: entry.name, url: assetUrl(entry.path), kind };
}

function openItemMenu(event: MouseEvent, entry: AssetEntry) {
  if (entry.draft) return;
  event.preventDefault();
  event.stopPropagation();
  assetMenuRef.value?.openMenu(event, entry);
}

async function refreshAssets(path?: string, target?: string) {
  if (path && (folder.value === path || folder.value.startsWith(path + "/"))) {
    folder.value = target ? target + folder.value.slice(path.length) : ".";
  }
  if (path) {
    expandedFolders.value = expandedFolders.value.flatMap(key => key !== path && !key.startsWith(path + "/") ? [key] : target ? [target + key.slice(path.length)] : []);
  }
  try { await loadEntries(); } catch (error) { showError(error); }
}

// 树数据刷新后会重建节点，展开状态由这里保存；自身及父级一并记录，收起只移除自身。
function expandFolder(path: string) {
  const parts = path === "." ? [] : path.split("/");
  expandedFolders.value = [...new Set([...expandedFolders.value, ...parts.map((_name, index) => parts.slice(0, index + 1).join("/"))])];
}

function collapseFolder(path: string) {
  expandedFolders.value = expandedFolders.value.filter(key => key !== path);
}
const displayEntries = computed(() => {
  function withDraft(items: AssetEntry[], parent: string): AssetEntry[] {
    const children = items.map(item => item.children ? { ...item, children: withDraft(item.children, item.path) } : item);
    if (newFolderParent.value === parent) children.push({ name: "新建文件夹", path: `${parent}/:newFolder`, type: "directory", draft: true });
    return children;
  }
  return newFolderParent.value === undefined ? entries.value : withDraft(entries.value, ".");
});

function filterEntry(query: string, entry: TreeNodeData) {
  return !!entry.draft || entry.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

watch(searchQuery, query => assetTree.value?.filter(query));

async function startFolder() {
  searchQuery.value = "";
  expandFolder(folder.value);
  newFolderParent.value = folder.value;
  newFolderName.value = "新建文件夹";
  await nextTick();
  await nextTick();
  folderInput.value?.select();
}

function cancelFolder() {
  newFolderParent.value = undefined;
}

async function saveFolder() {
  if (newFolderParent.value === undefined || folderSaving.value) return;
  const name = newFolderName.value.trim();
  if (!name) return cancelFolder();
  const parent = newFolderParent.value;
  folderSaving.value = true;
  try {
    await createAssetFolder(parent, name);
    cancelFolder();
    await loadEntries();
  } catch (error) {
    showError(error);
    await nextTick();
    folderInput.value?.focus();
  } finally {
    folderSaving.value = false;
  }
}

const outputs = ref<AssetOutput[]>([]);
const batchOutputs = shallowRef<AssetOutput[]>([]);
const selectedOutput = ref(0);
let sourceDirectory: string | undefined;
// 只选位置和命名（如白模预演导出整包）：沿用保存对话框，确认时只交回素材库内路径，由调用方写入；关闭对话框交回 undefined。
const choosingFolder = ref(false);
let folderChoice: ((path?: string) => void) | undefined;
watch(saveVisible, open => {
  if (open) return;
  folderChoice?.();
  folderChoice = undefined;
});
const folders = computed(() => directoryEntries(entries.value));
const saveFolderTreeData = computed<AssetEntry[]>(() => {
  if (!activeSaveSharedLibrary.value) return folders.value;
  return buildSharedFolderTree(activeSaveSharedLibrary.value.folders ?? []);
});

function buildSharedFolderTree(folderPaths: string[]): AssetEntry[] {
  const root: AssetEntry = { name: "共享库根目录", path: ".", type: "directory", children: [] };
  const map = new Map<string, AssetEntry>([[".", root]]);
  const sorted = [...new Set(folderPaths.map(p => p.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
  for (const fullPath of sorted) {
    const parts = fullPath.split("/");
    let parentKey = ".";
    for (let i = 0; i < parts.length; i++) {
      const currentPath = parts.slice(0, i + 1).join("/");
      if (!map.has(currentPath)) {
        const node: AssetEntry = { name: parts[i]!, path: currentPath, type: "directory", children: [] };
        map.set(currentPath, node);
        map.get(parentKey)?.children?.push(node);
      }
      parentKey = currentPath;
    }
  }
  return [root];
}

watch(saveTargetLibraryId, () => {
  saveDirectory.value = ".";
  saveFolderName.value = undefined;
});

watch([selectedLibraryId, libraryScope], () => {
  sharedFolder.value = "";
});

function outputExtension(output?: NodeOutput) {
  if (!output) return "";
  if (typeof output.value !== "object") return output.dataType === "STRING" ? ".txt" : ".json";
  return output.value.url.match(/\.[^./\\]+$/)?.[0] ?? "";
}

function directoryEntries(items: AssetEntry[]): AssetEntry[] {
  return items.filter(item => item.type === "directory").map(item => ({ ...item, children: directoryEntries(item.children ?? []) }));
}

function findEntry(items: AssetEntry[], path: string): AssetEntry | undefined {
  for (const item of items) {
    if (item.path === path) return item;
    if (path.startsWith(item.path + "/")) return findEntry(item.children ?? [], path);
  }
}

async function loadEntries() {
  const request = ++loadRequest;
  loading.value = true;
  try {
    const { data } = await axios.get<{ data: { entries: AssetEntry[] } }>("/api/assets/list");
    if (request !== loadRequest) return;
    entries.value = data.data.entries;
    await nextTick();
    if (request === loadRequest) assetTree.value?.filter(searchQuery.value);
  } catch (error) {
    if (request === loadRequest) throw error;
  } finally {
    if (request === loadRequest) loading.value = false;
  }
}

function showError(error: unknown, name?: string) {
  const message = axios.isAxiosError<{ message: string }>(error) ? error.response?.data.message || error.message : (error as Error).message;
  ElMessage.error(name ? `${name}：${message}` : message);
}

async function uploadFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (!files.length || uploading.value) return;
  const directory = folder.value;
  let uploaded = 0;
  uploading.value = true;
  try {
    for (const file of files) {
      try {
        const path = directory === "." ? file.name : `${directory}/${file.name}`;
        await axios.put("/api/assets/save", file, { params: { path }, headers: { "Content-Type": "application/octet-stream" } });
        uploaded++;
      } catch (error) {
        showError(error, file.name);
      }
    }
    if (uploaded) {
      ElMessage.success(t`已上传 ${uploaded} 个素材`);
      await refreshAssets();
    }
  } finally {
    uploading.value = false;
  }
}

watch(visible, opened => {
  if (opened) {
    loadEntries().catch(showError);
    void Promise.all([refreshSharedLibraries(), refreshSharedGrants()]);
  } else {
    cancelFolder();
    previewAsset.value = undefined;
    expandedFolders.value = [];
  }
}, { immediate: true });

watch([libraryScope, scopedLibraries], ([scope, libs]) => {
  if (scope === "local") return;
  if (!libs.some(lib => lib.libraryId === selectedLibraryId.value)) {
    selectedLibraryId.value = libs[0]?.libraryId ?? "";
  }
});

watch([libraryScope, selectedLibraryId, visible], ([scope, libId, open]) => {
  if (!open || scope === "local") return;
  if (libId) void loadSharedItems(libId);
  else sharedItems.value = [];
});

function selectFolder(entry: AssetEntry) {
  if (entry.draft) return;
  const path = entry.type === "directory" ? entry.path : entry.path.split("/").slice(0, -1).join("/") || ".";
  folder.value = folder.value === path ? "." : path;
}

async function startSaveFolder() {
  saveFolderName.value = "新建文件夹";
  await nextTick();
  saveFolderInput.value?.select();
}

async function createFolder() {
  const name = saveFolderName.value?.trim();
  if (!name || folderSaving.value || !canCreateSaveFolder.value) return;
  folderSaving.value = true;
  try {
    if (activeSaveSharedLibrary.value) {
      if (/[\\/]/.test(name)) throw new Error("文件夹名称不能包含斜杠");
      const folderPath = !saveDirectory.value || saveDirectory.value === "." ? name : `${saveDirectory.value}/${name}`;
      await http({
        method: "POST",
        url: "/api/sharedAssets/createFolder",
        data: { libraryId: activeSaveSharedLibrary.value.libraryId, folderPath },
      });
      await refreshSharedLibraries();
      saveDirectory.value = folderPath;
      saveFolderName.value = undefined;
      return;
    }
    const path = await createAssetFolder(saveDirectory.value, name);
    await loadEntries();
    saveDirectory.value = path;
    saveFolderName.value = undefined;
  } catch (error) {
    showError(error);
  } finally {
    folderSaving.value = false;
  }
}

async function createAssetFolder(parent: string, name: string) {
  if (/[\\/]/.test(name)) throw new Error("文件夹名称不能包含斜杠");
  const path = parent === "." ? name : `${parent}/${name}`;
  await axios.post("/api/assets/mkdir", { path });
  return path;
}

async function openSave(nodes: { label: string; outputs: AssetOutput[] }[]) {
  const node = nodes.length === 1 ? nodes[0] : undefined;
  // 多个节点按节点名称逐个保存，节点有多个输出时追加输出名称。
  batchOutputs.value = node ? [] : nodes.flatMap(item => item.outputs.map(({ label, output }) => ({ label: item.outputs.length > 1 ? `${item.label}-${label}` : item.label, output })));
  outputs.value = node?.outputs ?? [];
  selectedOutput.value = 0;
  // 素材名称不再包含文件后缀，底层保存时自动保留输出对应的真实扩展名。
  assetName.value = node ? (splitAssetFilename(node.label).baseName || node.label) : "";
  if (libraryScope.value === "sharedWithMe" && activeSharedLibrary.value?.permission === "write") {
    saveTargetLibraryId.value = activeSharedLibrary.value.libraryId;
    saveDirectory.value = sharedFolder.value || ".";
  } else {
    saveTargetLibraryId.value = "local";
    saveDirectory.value = folder.value;
  }
  saveFolderName.value = undefined;
  sourceDirectory = props.directory;
  choosingFolder.value = false;
  saveVisible.value = true;
  void refreshSharedLibraries();
  try {
    await loadEntries();
  } catch (error) {
    showError(error);
  }
}

function chooseFolder(name: string) {
  folderChoice?.();
  const choice = new Promise<string | undefined>(resolve => { folderChoice = resolve; });
  batchOutputs.value = [];
  outputs.value = [];
  assetName.value = name;
  saveTargetLibraryId.value = "local";
  saveDirectory.value = folder.value;
  saveFolderName.value = undefined;
  choosingFolder.value = true;
  saveVisible.value = true;
  loadEntries().catch(error => showError(error));
  return choice;
}

async function saveAsset() {
  const output = outputs.value[selectedOutput.value]?.output;
  const name = assetName.value.trim();
  const batch = batchOutputs.value;
  if (choosingFolder.value) {
    if (saving.value || saveFolderName.value !== undefined || !name || /[\\/]/.test(name)) return;
    folderChoice?.(saveDirectory.value === "." ? name : `${saveDirectory.value}/${name}`);
    folderChoice = undefined;
    saveVisible.value = false;
    return;
  }
  if (saving.value || saveFolderName.value !== undefined || (!batch.length && (!output || !name || /[\\/]/.test(name)))) return;
  const directory = saveDirectory.value;
  const targetSharedLib = activeSaveSharedLibrary.value;

  if (targetSharedLib) {
    const targetFolder = directory === "." ? "" : directory;
    const sharedPayloads = batch.length
      ? batch.map(item => {
        const cleanDisplay = splitAssetFilename(item.label).baseName.replace(/[\\/]/g, "_") || "素材";
        const ext = outputExtension(item.output);
        return { displayName: cleanDisplay, fileName: composeAssetFilename(cleanDisplay, ext), output: item.output };
      })
      : output
        ? [{ displayName: name, fileName: composeAssetFilename(name, outputExtension(output)), output }]
        : [];
    let saved = 0;
    saving.value = true;
    try {
      for (const item of sharedPayloads) {
        try {
          if (typeof item.output.value === "object" && item.output.value?.url) {
            await http({
              method: "POST",
              url: "/api/sharedAssets/upsertItem",
              data: {
                libraryId: targetSharedLib.libraryId,
                directory: sourceDirectory,
                path: item.output.value.url,
                ...(targetFolder ? { folder: targetFolder } : {}),
                filename: item.fileName,
                displayName: item.displayName,
                mimeType: item.output.value.mimeType,
              },
            });
          } else {
            await http({
              method: "POST",
              url: "/api/sharedAssets/upsertItem",
              data: {
                libraryId: targetSharedLib.libraryId,
                textContent: String(item.output.value),
                ...(targetFolder ? { folder: targetFolder } : {}),
                filename: item.fileName,
                displayName: item.displayName,
                mimeType: "text/plain",
              },
            });
          }
          saved++;
        } catch (error) {
          showError(error, batch.length ? item.displayName : undefined);
        }
      }
      if (!saved) return;
      saveVisible.value = false;
      ElMessage.success(batch.length ? t`已保存 ${saved} 个素材到共享素材库` : "已保存到共享素材库");
      await handleSharedLibraryItemsMutated(targetSharedLib.libraryId);
    } catch (error) {
      showError(error);
    } finally {
      saving.value = false;
    }
    return;
  }

  // ACT: 批量保存按已加载的目录列表顺延编号，服务端仍拒绝覆盖；列表过期导致的同名冲突按单项失败提示，不自动重试。
  const names = new Set((directory === "." ? entries.value : findEntry(entries.value, directory)?.children ?? []).map(item => item.name.toLocaleLowerCase()));
  const items = batch.map(item => {
    const base = splitAssetFilename(item.label).baseName.replace(/[\\/]/g, "_") || "素材";
    const fileExtension = outputExtension(item.output);
    let fileName = composeAssetFilename(base, fileExtension);
    for (let number = 2; names.has(fileName.toLocaleLowerCase()); number++) fileName = composeAssetFilename(`${base} (${number})`, fileExtension);
    names.add(fileName.toLocaleLowerCase());
    return { name: fileName, output: item.output };
  });
  if (!batch.length && output) {
    items.push({ name: composeAssetFilename(name, outputExtension(output)), output });
  }
  let saved = 0;
  saving.value = true;
  try {
    for (const item of items) {
      try {
        const content = typeof item.output.value === "object"
          ? await useWorkspaceFiles(() => sourceDirectory).read(item.output.value.url)
          : new Blob([String(item.output.value)]);
        await axios.put("/api/assets/save", content, { params: { path: directory === "." ? item.name : `${directory}/${item.name}` }, headers: { "Content-Type": "application/octet-stream" } });
        saved++;
      } catch (error) {
        showError(error, batch.length ? item.name : undefined);
      }
    }
    if (!saved) return;
    saveVisible.value = false;
    if (batch.length) ElMessage.success(t`已保存 ${saved} 个素材到素材库`);
    else ElMessage.success("已保存到素材库");
    await loadEntries();
  } catch (error) {
    showError(error);
  } finally {
    saving.value = false;
  }
}

defineExpose({ openSave, chooseFolder });
</script>

<style lang="scss" scoped>
.assetLibrary {
  width: min(320px, calc(100vw - 30px));
  max-height: calc(100dvh - 140px);

  :deep(.el-card__body) {
    display: flex;
    flex-direction: column;
    max-height: inherit;
    box-sizing: border-box;
  }

  .libraryScopeBar {
    margin-bottom: 8px;
  }

  .compactLibraryBar {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;

    .compactLibrarySelect {
      flex: 1;
      min-width: 0;
    }

    .unshareButton {
      flex-shrink: 0;
      width: 26px;
      height: 26px;
      margin: 0;
      padding: 0;
    }
  }

  .compactFolderNav {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
    padding: 2px 4px;
    border-radius: var(--el-border-radius-base);
    background: var(--el-fill-color-light);
    font-size: 12px;

    .el-button {
      padding: 2px 4px;
      height: 22px;
      flex-shrink: 0;
    }

    .compactFolderPath {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--el-text-color-secondary);
    }
  }

  .compactSharedList {
    display: grid;
    gap: 4px;

    .compactSharedRow {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px;
      border-radius: var(--el-border-radius-base);
      cursor: grab;

      &.folderRow {
        cursor: pointer;
      }

      &:hover { background: var(--el-fill-color-light); }

      .compactThumb {
        width: 28px;
        height: 28px;
        flex-shrink: 0;
        border-radius: 4px;
        object-fit: cover;
      }

      .compactMeta {
        display: grid;
        flex: 1;
        min-width: 0;
        gap: 2px;

        .compactStatus {
          color: var(--el-text-color-secondary);
          font-size: 11px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }

      .folderArrow {
        flex-shrink: 0;
        color: var(--el-text-color-placeholder);
      }
    }
  }

  .compactEmpty {
    padding: 24px 8px;
    text-align: center;
    color: var(--el-text-color-placeholder);
    font-size: 12px;
  }

  .libraryToolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    gap: 8px;
    height: 32px;
    margin-bottom: 8px;

    .toolbarButton {
      flex-shrink: 0;
      width: 28px;
      height: 28px;
      margin: 0;
      padding: 0;
    }

    .searchInput {
      flex: 1;
      min-width: 0;
    }
  }

  .libraryScroll {
    min-height: 0;
    max-height: 440px;
  }

  .audioPreview {
    flex-shrink: 0;
    margin-top: 8px;

    .audioHeader {
      display: flex;
      align-items: center;
      gap: 8px;

      span {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--el-font-size-small);
      }
    }

    audio { display: block; width: 100%; }
  }

  .assetTree {
    :deep(.el-tree-node__content) {
      height: 36px;
      padding-right: 6px;
      border-radius: var(--el-border-radius-base);
    }

    .assetEntry {
      display: flex;
      flex: 1;
      align-items: center;
      gap: 8px;
      min-width: 0;
      overflow: hidden;

      &[draggable="true"] {
        cursor: grab;
      }

      .assetThumbnail,
      .fileIcon {
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        width: 32px;
        height: 32px;
        border-radius: var(--el-border-radius-base);
        color: var(--el-text-color-secondary);
      }

      .assetThumbnail { background: var(--el-fill-color-light); }

      .moreButton {
        flex-shrink: 0;
        width: 24px;
        height: 24px;
        margin: 0;
        padding: 0;
        color: var(--el-text-color-secondary);

        @media (any-pointer: coarse) {
          width: 32px;
          height: 32px;
        }
      }

      .assetName {
        flex: 1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--el-font-size-base);
      }

      .sharedTag {
        flex-shrink: 0;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--el-color-success-light-9);
        color: var(--el-color-success);
        font-size: 10px;
        line-height: 1.4;
      }

      .folderNameInput {
        flex: 1;
        min-width: 0;
      }
    }
  }
}

.assetPreview {
  .previewAudio { display: block; width: 100%; }
  .previewVideo {
    display: block;
    width: 100%;
    max-height: 65dvh;
    background: #000;
  }

}

.saveForm {
  .saveLocation {
    .locationHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: var(--el-font-size-base);
      color: var(--el-text-color-regular);
    }

    .locationPath {
      margin: 4px 0 10px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: var(--el-font-size-small);
      color: var(--el-text-color-secondary);
    }

    .saveFolderScroll {
      height: auto;
      max-height: 220px;
    }

    .saveFolderTree {
      :deep(.el-tree-node__content) {
        height: 36px;
        border-radius: var(--el-border-radius-base);
      }

      .saveFolderEntry {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;

        svg { flex-shrink: 0; color: var(--el-text-color-secondary); }
        span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .sharedTag {
          flex-shrink: 0;
          padding: 1px 5px;
          border-radius: 4px;
          background: var(--el-color-success-light-9);
          color: var(--el-color-success);
          font-size: 10px;
          line-height: 1.4;
        }
      }
    }

    .sharedFolderTip {
      margin: 8px 0 0;
      font-size: 12px;
      color: var(--el-text-color-secondary);
    }

    .createFolderRow {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 10px;

      .el-input { flex: 1; min-width: 0; }
      .el-button { margin: 0; }
    }
  }
}
</style>
