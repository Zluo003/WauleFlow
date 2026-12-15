<template>
  <div class="assetBrowser" role="region" aria-label="素材库">
    <aside class="browserSidebar" aria-label="素材目录">
      <div v-if="!canSelect" class="libraryScopeNav" role="tablist" aria-label="素材库分类">
        <button
          v-for="item in scopeTabs"
          :key="item.value"
          type="button"
          class="scopeTab"
          :class="{ active: libraryScope === item.value }"
          :aria-selected="libraryScope === item.value"
          @click="libraryScope = item.value">
          <component :is="item.icon" :size="16" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
      </div>

      <template v-if="libraryScope === 'local'">
        <button class="allAssets" :class="{ active: folder === '.' }" type="button" :disabled="navigationLocked" @click="navigateTo('.')">
          <icon-layout-grid :size="19" aria-hidden="true" />
          <span>全部素材</span>
          <span class="assetCount">{{ allFiles.length }}</span>
        </button>
        <div class="directoryHeading"><span>文件夹</span><span>{{ allEntries.length - allFiles.length }}</span></div>
        <el-scrollbar class="directoryScroll">
          <el-tree class="directoryTree" :data="directoryTree" nodeKey="path" :props="{ label: 'name' }" :icon="IconChevronRight" :currentNodeKey="folder === '.' ? undefined : folder" :expandOnClickNode="false" :defaultExpandAll="generalSettings.assetFoldersExpanded" :defaultExpandedKeys="expandedFolders" :autoExpandParent="false" highlightCurrent emptyText="" @nodeClick="selectDirectory" @nodeExpand="(entry: DirectoryEntry) => emit('expandFolder', entry.path)" @nodeCollapse="(entry: DirectoryEntry) => emit('collapseFolder', entry.path)">
            <template #default="{ data, node }">
              <span class="directoryEntry" :title="data.name" :aria-disabled="navigationLocked" @contextmenu.prevent.stop="!canSelect && emit('menu', $event, data.source)">
                <component :is="node.expanded && !node.isLeaf ? IconFolderOpen : IconFolder" :size="17" aria-hidden="true" />
                <span class="directoryName">{{ data.name }}</span>
                <span v-if="ownedSharedMap.has(data.path)" class="sharedFolderBadge" title="已共享">
                  <icon-cloud-share :size="13" aria-hidden="true" />
                </span>
              </span>
            </template>
          </el-tree>
        </el-scrollbar>
      </template>

      <template v-else>
        <div class="directoryHeading">
          <span>共享给我的库</span>
          <span>{{ scopedLibraries.length }}</span>
        </div>
        <el-scrollbar class="directoryScroll">
          <div class="sharedLibraryList">
            <button
              v-for="lib in scopedLibraries"
              :key="lib.libraryId"
              type="button"
              class="sharedLibraryItem"
              :class="{ active: selectedLibraryId === lib.libraryId }"
              @click="selectedLibraryId = lib.libraryId">
              <div class="libRowTop">
                <icon-folders :size="16" aria-hidden="true" />
                <span class="libName" :title="lib.name">{{ lib.name }}</span>
                <span class="libCount">{{ lib.itemCount }}</span>
              </div>
              <div class="libRowMeta">
                <span>{{ lib.ownerName || lib.ownerEmail || "协作成员" }}</span>
                <span class="channelDot" :class="lib.channel || 'offline'">
                  {{ lib.channel === "lan" ? "LAN" : lib.channel === "wan" ? "WAN" : "离线" }}
                </span>
              </div>
            </button>
            <div v-if="!scopedLibraries.length" class="emptySidebarHint">
              暂无他方共享给您的库
            </div>
          </div>
        </el-scrollbar>
      </template>
    </aside>

    <section v-if="libraryScope === 'local'" class="browserMain">
      <header class="browserHeader">
        <nav class="breadcrumb" aria-label="当前目录">
          <button type="button" :disabled="navigationLocked" @click="navigateTo('.')">素材库</button>
          <template v-for="part in breadcrumb" :key="part.path">
            <icon-chevron-right :size="13" aria-hidden="true" />
            <button type="button" :disabled="navigationLocked" :aria-current="part.path === folder ? 'page' : undefined" @click="navigateTo(part.path)">{{ part.name }}</button>
          </template>
        </nav>
        <div class="headingRow">
          <div class="directoryTitle">
            <div class="titleLine">
              <h2>{{ currentDirectory?.name ?? '全部素材' }}</h2>
              <el-tag v-if="activeLocalSharedLibrary" size="small" type="success" effect="light">已共享</el-tag>
              <el-button v-if="currentDirectory && !canSelect" class="directoryMore" text :icon="IconDots" :aria-label="'更多 ' + currentDirectory.name" title="目录操作" @click="emit('menu', $event, currentDirectory)" />
            </div>
            <p>
              {{ scopeFiles.length }} 个素材<span v-if="scopeDirectories.length"> · {{ scopeDirectories.length }} 个文件夹</span>
              <span v-if="activeLocalSharedLibrary"> · 已与协作成员实时同步</span>
            </p>
          </div>
          <div class="headerActions">
            <el-input v-model="searchQuery" class="searchInput" :prefixIcon="IconSearch" :placeholder="folder === '.' ? '搜索全部素材' : '搜索当前文件夹'" aria-label="搜索素材" clearable @keydown.esc="clearSearch" />
            <el-button v-if="activeLocalSharedLibrary && !canSelect" :icon="IconRefresh" :loading="sharedLoading" @click="emit('syncLibrary', activeLocalSharedLibrary.libraryId)">同步共享</el-button>
            <el-button v-if="activeLocalSharedLibrary && !canSelect" type="danger" plain :icon="IconShareOff" :loading="unsharing" @click="emit('unshareLibrary', activeLocalSharedLibrary)">取消共享</el-button>
            <el-badge v-if="!canSelect" :value="pendingGrantCount" :hidden="!pendingGrantCount" :max="99">
              <el-button :icon="IconShare" @click="emit('openShareAuth')">共享管理</el-button>
            </el-badge>
            <el-button v-if="!canSelect" class="createButton" :icon="IconFolderPlus" :disabled="newFolderParent !== undefined || loading" @click="emit('startFolder')">新建文件夹</el-button>
            <el-button v-if="!canSelect" class="uploadButton" type="primary" :icon="IconUpload" :loading="uploading" :disabled="newFolderParent !== undefined || loading || selecting" @click="emit('upload')">本地上传</el-button>
          </div>
        </div>
        <div v-if="!accept || filters.length > 2" class="filterRow" role="group" aria-label="素材类型">
          <button v-for="item in filters" :key="item.value" class="filterButton" :class="{ active: selectedKind === item.value }" type="button" :aria-pressed="selectedKind === item.value" @click="selectedKind = item.value">
            {{ item.label }}<span>{{ item.count }}</span>
          </button>
        </div>
      </header>

      <form v-if="newFolderParent !== undefined" class="newFolderRow" @submit.prevent="emit('saveFolder')">
        <icon-folder-plus :size="20" aria-hidden="true" />
        <el-input ref="folderInput" v-model="newFolderName" class="folderNameInput" aria-label="新文件夹名称" :disabled="folderSaving" @keydown.esc.prevent.stop="emit('cancelFolder')" />
        <el-button type="primary" nativeType="submit" :loading="folderSaving" :disabled="!newFolderName.trim()">创建</el-button>
        <el-button text :disabled="folderSaving" @click="emit('cancelFolder')">取消</el-button>
      </form>

      <el-scrollbar v-loading="loading" class="assetScroll" aria-label="素材列表">
        <div v-if="displayEntries.length" class="assetGrid">
          <article v-for="entry in displayEntries" :key="entry.path" class="assetCard" :class="{ picked: selectionOrder?.has(entry.path) }" :draggable="!canSelect && entry.type === 'file'" @dragstart="emit('drag', $event, entry)" @contextmenu.prevent.stop="!canSelect && emit('menu', $event, entry)">
            <component :is="canSelect || entry.type === 'directory' || mediaKind(entry) ? 'button' : 'div'" class="assetOpen" :type="canSelect || entry.type === 'directory' || mediaKind(entry) ? 'button' : undefined" :disabled="entry.type === 'directory' ? navigationLocked : canSelect && (selecting || !canSelect(entry))" :aria-pressed="entry.type === 'file' && selectionOrder ? selectionOrder.has(entry.path) : undefined" :aria-label="entry.type === 'directory' ? '打开文件夹 ' + entry.name : canSelect ? '引用素材 ' + entry.name : mediaKind(entry) ? '预览素材 ' + entry.name : undefined" @click="openEntry(entry)">
              <span class="assetVisual" :class="entry.type === 'directory' ? 'folderVisual' : mediaKind(entry) + 'Visual'">
                <mentionThumbnail v-if="mediaKind(entry) === 'image'" class="assetImage" :thumbnail="{ url: entry.path, mimeType: getMediaMimeType({ name: entry.path, type: '' }) }" globalAsset><span class="imageError"><icon-photo :size="38" aria-hidden="true" /></span></mentionThumbnail>
                <icon-folder v-else-if="entry.type === 'directory'" :size="58" stroke="1.25" aria-hidden="true" />
                <template v-else-if="mediaKind(entry) === 'video'"><mentionThumbnail class="assetVideo" :thumbnail="{ url: entry.path, mimeType: mentionAssetType(entry.path).mimeType }" globalAsset><icon-video class="mediaBackdrop" :size="76" stroke="1" aria-hidden="true" /></mentionThumbnail><span class="playButton"><icon-player-play :size="22" fill="currentColor" aria-hidden="true" /></span></template>
                <icon-music v-else-if="mediaKind(entry) === 'audio'" :size="52" stroke="1.25" aria-hidden="true" />
                <icon-file v-else :size="52" stroke="1.25" aria-hidden="true" />
                <span v-if="selectionOrder?.has(entry.path)" class="selectionBadge" aria-hidden="true">{{ selectionOrder.get(entry.path) }}</span>
                <span v-if="entry.type === 'directory' && ownedSharedMap.has(entry.path)" class="sharedStateBadge badgeSuccess">已共享</span>
                <span v-if="mediaKind(entry)" class="mediaBadge">{{ typeLabel(entry) }}</span>
              </span>
              <span class="assetName" :title="entry.type === 'file' ? formatAssetDisplayName(entry.name) : entry.name">{{ entry.type === 'file' ? formatAssetDisplayName(entry.name) : entry.name }}</span>
            </component>
            <div class="cardFooter">
              <span class="assetDetails" :title="entry.path">{{ entry.type === 'directory' ? `${entry.children?.length ?? 0} 个项目` : folder === '.' && entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : typeLabel(entry) }}</span>
              <el-button v-if="canSelect && mediaKind(entry)" class="moreButton" text :icon="IconEye" :disabled="selecting" aria-label="预览" title="预览" @click="emit('preview', entry)" />
              <el-button v-if="!canSelect" class="moreButton" text :icon="IconDots" :aria-label="'更多 ' + entry.name" title="更多操作" @click="emit('menu', $event, entry)" />
            </div>
          </article>
        </div>
        <div v-else-if="!loading" class="emptyState">
          <icon-search v-if="searchQuery.trim()" :size="40" stroke="1.25" aria-hidden="true" />
          <icon-folder v-else :size="44" stroke="1.25" aria-hidden="true" />
          <span>{{ searchQuery.trim() ? '没有找到匹配的素材' : '暂无素材' }}</span>
        </div>
      </el-scrollbar>
    </section>

    <section v-else class="browserMain">
      <header class="browserHeader">
        <nav v-if="activeSharedLibrary" class="breadcrumb" aria-label="共享库当前目录">
          <button type="button" :aria-current="!sharedFolder ? 'page' : undefined" @click="sharedFolder = ''">{{ activeSharedLibrary.name }}</button>
          <template v-for="part in sharedBreadcrumb" :key="part.path">
            <icon-chevron-right :size="13" aria-hidden="true" />
            <button type="button" :aria-current="part.path === sharedFolder ? 'page' : undefined" @click="sharedFolder = part.path">{{ part.name }}</button>
          </template>
        </nav>
        <div class="headingRow">
          <div class="directoryTitle">
            <div class="titleLine">
              <h2>{{ currentSharedFolderTitle }}</h2>
              <el-tag v-if="activeSharedLibrary" size="small" :type="activeSharedLibrary.channel === 'lan' ? 'success' : activeSharedLibrary.channel === 'wan' ? 'primary' : 'info'" effect="plain">
                {{ activeSharedLibrary.channel === "lan" ? "LAN 可直连" : activeSharedLibrary.channel === "wan" ? "WAN 云端同步" : "源设备离线" }}
              </el-tag>
              <el-tag
                v-if="activeSharedLibrary"
                size="small"
                :type="activeSharedLibrary.permission === 'owner' ? 'success' : activeSharedLibrary.permission === 'write' ? 'warning' : 'info'"
                effect="light">
                {{ activeSharedLibrary.permission === "owner" ? "完全管理" : activeSharedLibrary.permission === "write" ? "可协同修改" : "只读" }}
              </el-tag>
            </div>
            <p v-if="activeSharedLibrary">
              {{ visibleSharedItems.length }} 个共享素材
              <span v-if="!searchQuery.trim() && currentSharedSubfolders.length"> · {{ currentSharedSubfolders.length }} 个子文件夹</span>
              <span v-if="activeSharedLibrary.ownerEmail"> · 来自 {{ activeSharedLibrary.ownerName || activeSharedLibrary.ownerEmail }}</span>
            </p>
            <p v-else>选择一个共享素材库浏览内容，或前往共享管理审批授权。</p>
          </div>
          <div class="headerActions">
            <el-input v-model="searchQuery" class="searchInput" :prefixIcon="IconSearch" placeholder="搜索共享素材" aria-label="搜索共享素材" clearable @keydown.esc="clearSearch" />
            <el-button
              v-if="canUploadToActiveShared"
              type="primary"
              :icon="IconUpload"
              :loading="sharedUploading"
              @click="activeSharedLibrary && emit('uploadShared', activeSharedLibrary, sharedFolder)">添加素材</el-button>
            <el-button v-if="activeSharedLibrary" :icon="IconRefresh" :loading="sharedLoading" @click="emit('syncLibrary', activeSharedLibrary.libraryId)">增量同步</el-button>
            <el-badge :value="pendingGrantCount" :hidden="!pendingGrantCount" :max="99">
              <el-button :icon="IconShare" @click="emit('openShareAuth')">共享管理</el-button>
            </el-badge>
          </div>
        </div>
      </header>

      <el-scrollbar v-loading="sharedLoading" class="assetScroll" aria-label="共享素材列表">
        <div v-if="visibleSharedItems.length || (!searchQuery.trim() && currentSharedSubfolders.length)" class="assetGrid">
          <article
            v-for="sub in searchQuery.trim() ? [] : currentSharedSubfolders"
            :key="'folder:' + sub.path"
            class="assetCard">
            <button class="assetOpen" type="button" :aria-label="'打开子文件夹 ' + sub.name" @click="sharedFolder = sub.path">
              <span class="assetVisual folderVisual">
                <icon-folder :size="58" stroke="1.25" aria-hidden="true" />
              </span>
              <span class="assetName" :title="sub.name">{{ sub.name }}</span>
            </button>
            <div class="cardFooter">
              <span class="assetDetails">{{ sub.itemCount }} 个素材</span>
            </div>
          </article>
          <article
            v-for="item in visibleSharedItems"
            :key="item.itemId"
            class="assetCard"
            draggable="true"
            @dragstart="emit('dragShared', $event, item)"
            @contextmenu.prevent.stop="activeSharedLibrary && emit('sharedMenu', $event, item, activeSharedLibrary)">
            <button class="assetOpen" type="button" :aria-label="'预览共享素材 ' + sharedItemTitle(item)" @click="emit('previewShared', item)">
              <span class="assetVisual" :class="item.assetKind + 'Visual'">
                <img
                  v-if="(item.assetKind === 'image' || item.assetKind === 'video') && !failedSharedThumbs.has(item.itemId)"
                  class="sharedThumbImage"
                  :src="sharedThumbUrl(item)"
                  :alt="sharedItemTitle(item)"
                  loading="lazy"
                  @error="markSharedThumbFailed(item.itemId)" />
                <icon-photo v-else-if="item.assetKind === 'image'" :size="52" stroke="1.25" aria-hidden="true" />
                <icon-video v-else-if="item.assetKind === 'video'" :size="52" stroke="1.25" aria-hidden="true" />
                <icon-music v-else-if="item.assetKind === 'audio'" :size="52" stroke="1.25" aria-hidden="true" />
                <icon-file v-else :size="52" stroke="1.25" aria-hidden="true" />
                <span class="sharedStateBadge" :class="sharedBadgeClass(item)">{{ sharedBadgeLabel(item) }}</span>
              </span>
              <span class="assetName" :title="sharedItemTitle(item)">{{ sharedItemTitle(item) }}</span>
            </button>
            <div class="cardFooter">
              <span class="assetDetails" :title="item.folderPath || undefined">
                {{ searchQuery.trim() && item.folderPath ? item.folderPath : formatBytes(item.sizeBytes) }}
              </span>
              <el-button v-if="canInsertShared" class="moreButton" text :icon="IconArrowBarToDown" title="落盘并插入画布" aria-label="插入画布" @click="emit('insertShared', item)" />
              <el-button v-if="activeSharedLibrary" class="moreButton" text :icon="IconDots" :aria-label="'更多 ' + sharedItemTitle(item)" title="更多操作" @click="emit('sharedMenu', $event, item, activeSharedLibrary)" />
            </div>
          </article>
        </div>
        <div v-else-if="!sharedLoading" class="emptyState">
          <icon-folders :size="44" stroke="1.25" aria-hidden="true" />
          <span>{{ activeSharedLibrary ? (sharedFolder ? "该子文件夹暂无素材" : "该共享库暂无素材") : "暂无他人共享给您的素材库" }}</span>
        </div>
      </el-scrollbar>
    </section>
  </div>
</template>

<script setup lang="ts">
import { acceptsMediaFile, getMediaMimeType } from "@wauleflow/node-shared/mediaTypes";
import { computed, nextTick, ref, watch } from "vue";
import { t, translate } from "@wauleflow/i18n/vue";
import type { InputInstance } from "element-plus";
import { IconArrowBarToDown, IconChevronRight, IconCloudShare, IconDots, IconEye, IconFile, IconFolder, IconFolderOpen, IconFolderPlus, IconFolders, IconLayoutGrid, IconMusic, IconPhoto, IconPlayerPlay, IconRefresh, IconSearch, IconShare, IconShareOff, IconUpload, IconUsers, IconVideo } from "@tabler/icons-vue";
import { mentionAssetType } from "@wauleflow/server/agent/mentionSources";
import mentionThumbnail from "@/components/agent/mentionThumbnail.vue";
import { formatAssetDisplayName } from "@/lib/assetName";
import { generalSettings } from "@/stores/settings";
import type { SharedAssetItem, SharedAssetLibrary } from "@/stores/collaboration";

type AssetEntry = { name: string; path: string; type: "file" | "directory"; children?: AssetEntry[]; draft?: boolean };
type MediaKind = "image" | "audio" | "video";
type DirectoryEntry = { name: string; path: string; children: DirectoryEntry[]; source: AssetEntry };
type LibraryScope = "local" | "sharedWithMe";

const props = defineProps<{
  entries: AssetEntry[];
  loading?: boolean;
  uploading?: boolean;
  newFolderParent?: string;
  folderSaving?: boolean;
  mediaKind: (entry: AssetEntry) => MediaKind | undefined;
  assetUrl: (path: string) => string;
  canSelect?: (entry: AssetEntry) => boolean;
  selecting?: boolean;
  accept?: string;
  selectionOrder?: Map<string, number>;
  expandedFolders: string[];
  sharedLibraries?: SharedAssetLibrary[];
  sharedItems?: SharedAssetItem[];
  sharedLoading?: boolean;
  sharedUploading?: boolean;
  unsharing?: boolean;
  pendingGrantCount?: number;
  canInsertShared?: boolean;
}>();
const folder = defineModel<string>("folder", { default: "." });
const searchQuery = defineModel<string>("searchQuery", { default: "" });
const newFolderName = defineModel<string>("newFolderName", { default: "" });
const libraryScope = defineModel<LibraryScope>("libraryScope", { default: "local" });
const selectedLibraryId = defineModel<string>("selectedLibraryId", { default: "" });
const sharedFolder = defineModel<string>("sharedFolder", { default: "" });
const emit = defineEmits<{
  upload: [];
  startFolder: [];
  saveFolder: [];
  cancelFolder: [];
  preview: [entry: AssetEntry];
  menu: [event: MouseEvent, entry: AssetEntry];
  drag: [event: DragEvent, entry: AssetEntry];
  select: [entry: AssetEntry];
  expandFolder: [path: string];
  collapseFolder: [path: string];
  openShareAuth: [];
  createLibrary: [];
  syncLibrary: [libraryId: string];
  unshareLibrary: [library: SharedAssetLibrary];
  uploadShared: [library: SharedAssetLibrary, folder: string];
  createSharedFolder: [library: SharedAssetLibrary, parentFolder: string];
  sharedMenu: [event: MouseEvent, item: SharedAssetItem, library: SharedAssetLibrary];
  previewShared: [item: SharedAssetItem];
  insertShared: [item: SharedAssetItem];
  dragShared: [event: DragEvent, item: SharedAssetItem];
}>();

const scopeTabs = [
  { value: "local" as const, label: "我的素材库", icon: IconFolder },
  { value: "sharedWithMe" as const, label: "共享给我", icon: IconUsers },
];
const ownedSharedMap = computed(() => {
  const map = new Map<string, SharedAssetLibrary>();
  for (const lib of props.sharedLibraries ?? []) {
    if (lib.scope === "owned" && lib.localAssetFolder) {
      map.set(lib.localAssetFolder, lib);
    }
  }
  return map;
});
const activeLocalSharedLibrary = computed(() => {
  if (folder.value === ".") return undefined;
  let current = folder.value;
  while (current) {
    const hit = ownedSharedMap.value.get(current);
    if (hit) return hit;
    const slash = current.lastIndexOf("/");
    if (slash <= 0) break;
    current = current.slice(0, slash);
  }
  return undefined;
});
const scopedLibraries = computed(() => (props.sharedLibraries ?? []).filter(lib => lib.scope === "sharedWithMe"));
const activeSharedLibrary = computed(() => scopedLibraries.value.find(lib => lib.libraryId === selectedLibraryId.value) ?? scopedLibraries.value[0]);
const canUploadToActiveShared = computed(() => {
  const lib = activeSharedLibrary.value;
  return Boolean(lib && (lib.permission === "owner" || lib.permission === "write"));
});
const sharedBreadcrumb = computed(() => {
  if (!sharedFolder.value) return [];
  return sharedFolder.value.split("/").map((name, index, parts) => ({
    name,
    path: parts.slice(0, index + 1).join("/"),
  }));
});
const currentSharedFolderTitle = computed(() => {
  if (!activeSharedLibrary.value) {
    return translate("共享给我的素材库");
  }
  if (!sharedFolder.value) return activeSharedLibrary.value.name;
  const parts = sharedFolder.value.split("/");
  return parts[parts.length - 1] || activeSharedLibrary.value.name;
});
const allSharedFolders = computed(() => {
  const set = new Set<string>();
  const add = (dir: string) => {
    const clean = dir.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!clean || clean === ".") return;
    const parts = clean.split("/");
    for (let i = 0; i < parts.length; i++) set.add(parts.slice(0, i + 1).join("/"));
  };
  for (const f of activeSharedLibrary.value?.folders ?? []) add(f);
  for (const item of props.sharedItems ?? []) {
    if (item.folderPath) add(item.folderPath);
  }
  return [...set].sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
});
const currentSharedSubfolders = computed(() => {
  const parent = sharedFolder.value;
  const prefix = parent ? `${parent}/` : "";
  const direct = allSharedFolders.value.filter(path => {
    if (prefix) {
      if (!path.startsWith(prefix)) return false;
      return !path.slice(prefix.length).includes("/");
    }
    return !path.includes("/");
  });
  return direct.map(path => {
    const name = prefix ? path.slice(prefix.length) : path;
    const itemCount = (props.sharedItems ?? []).filter(item => item.folderPath === path || item.folderPath.startsWith(`${path}/`)).length;
    return { name, path, itemCount };
  });
});
const visibleSharedItems = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase();
  const list = props.sharedItems ?? [];
  if (query) {
    return list.filter(item =>
      sharedItemTitle(item).toLocaleLowerCase().includes(query)
      || item.name.toLocaleLowerCase().includes(query)
      || item.folderPath.toLocaleLowerCase().includes(query),
    );
  }
  return list.filter(item => item.folderPath === sharedFolder.value);
});

function sharedItemTitle(item: SharedAssetItem) {
  return formatAssetDisplayName(item.name, item.displayName);
}

watch([selectedLibraryId, libraryScope], () => {
  sharedFolder.value = "";
});

const failedSharedThumbs = ref(new Set<string>());

function markSharedThumbFailed(itemId: string) {
  if (failedSharedThumbs.value.has(itemId)) return;
  const next = new Set(failedSharedThumbs.value);
  next.add(itemId);
  failedSharedThumbs.value = next;
}

watch(() => props.sharedItems, () => {
  if (failedSharedThumbs.value.size) failedSharedThumbs.value = new Set();
});

function sharedThumbUrl(item: SharedAssetItem) {
  return `/api/sharedAssets/thumb?libraryId=${encodeURIComponent(item.libraryId)}&itemId=${encodeURIComponent(item.itemId)}`;
}

function sharedBadgeLabel(item: SharedAssetItem) {
  if (item.cachedLocally) return translate("已缓存");
  if (item.fetchState === "waitingSourceOnline") return translate("源离线待同步");
  if (item.channel === "lan") return "LAN";
  if (item.channel === "wan") return "WAN";
  return translate("按需拉取");
}

function sharedBadgeClass(item: SharedAssetItem) {
  if (item.cachedLocally || item.channel === "lan") return "badgeSuccess";
  if (item.fetchState === "waitingSourceOnline") return "badgeWarning";
  return "badgeInfo";
}

function formatBytes(bytes?: number) {
  if (!bytes || !Number.isFinite(bytes)) return "—";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

const folderInput = ref<InputInstance>();
const selectedKind = ref<"all" | MediaKind | "other">("all");
const navigationLocked = computed(() => props.folderSaving || props.newFolderParent !== undefined);
const allEntries = computed(() => {
  const items: AssetEntry[] = [];
  function collectEntries(entries: AssetEntry[]) {
    for (const entry of entries) {
      if (entry.draft || !matchesAccept(entry)) continue;
      items.push(entry);
      if (entry.children) collectEntries(entry.children);
    }
  }
  collectEntries(props.entries);
  return items;
});
function matchesAccept(entry: AssetEntry) {
  return !props.accept || entry.type === "directory" || acceptsMediaFile(props.accept, { name: entry.name, type: "" });
}
const allFiles = computed(() => allEntries.value.filter(entry => entry.type === "file"));
const currentDirectory = computed(() => allEntries.value.find(entry => entry.path === folder.value && entry.type === "directory"));
const scopeEntries = computed(() => folder.value === "." ? allFiles.value : (currentDirectory.value?.children ?? []).filter(entry => !entry.draft && matchesAccept(entry)));
const scopeFiles = computed(() => scopeEntries.value.filter(entry => entry.type === "file"));
const scopeDirectories = computed(() => scopeEntries.value.filter(entry => entry.type === "directory"));
const directoryTree = computed(() => {
  function foldersOnly(entries: AssetEntry[]): DirectoryEntry[] {
    return entries.filter(entry => entry.type === "directory" && !entry.draft).map(entry => ({ name: entry.name, path: entry.path, children: foldersOnly(entry.children ?? []), source: entry }));
  }
  return foldersOnly(props.entries);
});
const breadcrumb = computed(() => folder.value === "." ? [] : folder.value.split("/").map((name, index, parts) => ({ name, path: parts.slice(0, index + 1).join("/") })));
const filters = computed(() => [
  { value: "all" as const, label: translate("全部"), count: scopeFiles.value.length },
  { value: "image" as const, label: translate("图片"), count: scopeFiles.value.filter(entry => props.mediaKind(entry) === "image").length },
  { value: "video" as const, label: translate("视频"), count: scopeFiles.value.filter(entry => props.mediaKind(entry) === "video").length },
  { value: "audio" as const, label: translate("音频"), count: scopeFiles.value.filter(entry => props.mediaKind(entry) === "audio").length },
  { value: "other" as const, label: translate("其他"), count: scopeFiles.value.filter(entry => !props.mediaKind(entry)).length },
].filter(item => !props.accept || item.value === "all" || item.count > 0));
const displayEntries = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase();
  return scopeEntries.value.filter(entry => {
    if (query && !entry.name.toLocaleLowerCase().includes(query)) return false;
    if (selectedKind.value === "all") return true;
    return entry.type === "file" && (props.mediaKind(entry) ?? "other") === selectedKind.value;
  }).toSorted((left, right) => Number(right.type === "directory") - Number(left.type === "directory") || left.name.localeCompare(right.name, "zh-CN", { numeric: true }));
});

function selectDirectory(entry: DirectoryEntry) {
  navigateTo(entry.path);
}

function navigateTo(path: string) {
  if (navigationLocked.value) return;
  folder.value = path;
  selectedKind.value = "all";
}

function openEntry(entry: AssetEntry) {
  if (entry.type === "directory") navigateTo(entry.path);
  else if (props.canSelect) {
    if (!props.selecting && props.canSelect(entry)) emit("select", entry);
  }
  else if (props.mediaKind(entry)) emit("preview", entry);
}

function clearSearch(event: Event) {
  if (searchQuery.value) {
    event.stopPropagation();
    searchQuery.value = "";
  }
}

function typeLabel(entry: AssetEntry) {
  if (entry.type === "directory") return translate("文件夹");
  const kind = props.mediaKind(entry);
  return kind === "image" ? translate("图片") : kind === "video" ? translate("视频") : kind === "audio" ? translate("音频") : entry.name.split(".").length > 1 ? t`${entry.name.split(".").at(-1)?.toLocaleUpperCase()} 文件` : translate("文件");
}

watch(() => props.newFolderParent, async parent => {
  if (parent === undefined) return;
  await nextTick();
  folderInput.value?.select();
}, { immediate: true });

watch(allEntries, () => {
  if (folder.value !== "." && !currentDirectory.value) folder.value = ".";
});

// 进入子文件夹时展开其上级目录，保证目录树中的当前位置可见。
watch(folder, path => {
  const parent = path.split("/").slice(0, -1).join("/");
  if (parent) emit("expandFolder", parent);
});
</script>

<style scoped lang="scss">
.assetBrowser {
  display: flex;
  flex: 1;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  color: var(--el-text-color-primary);

  button:focus-visible {
    outline: 2px solid var(--el-color-primary);
    outline-offset: -2px;
  }

  .browserSidebar {
    display: flex;
    flex: 0 0 210px;
    flex-direction: column;
    min-width: 0;
    padding: 2px 12px 2px 2px;

    .libraryScopeNav {
      display: grid;
      gap: 4px;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--el-border-color-lighter);

      .scopeTab {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 8px 10px;
        border: 0;
        border-radius: var(--el-border-radius-base);
        background: transparent;
        color: var(--el-text-color-regular);
        font: inherit;
        font-size: 13px;
        text-align: start;
        cursor: pointer;

        &:hover { background: var(--el-fill-color-light); }
        &.active {
          background: var(--el-color-primary-light-9);
          color: var(--el-color-primary);
          font-weight: 500;
        }
      }
    }

    .sharedLibraryList {
      display: grid;
      gap: 6px;

      .sharedLibraryItem {
        display: grid;
        gap: 4px;
        width: 100%;
        padding: 8px 10px;
        border: 1px solid transparent;
        border-radius: var(--el-border-radius-base);
        background: transparent;
        color: var(--el-text-color-primary);
        font: inherit;
        text-align: start;
        cursor: pointer;

        .libRowTop {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 13px;

          .libName { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .libCount { color: var(--el-text-color-secondary); font-size: 11px; }
        }

        .libRowMeta {
          display: flex;
          align-items: center;
          justify-content: space-between;
          color: var(--el-text-color-secondary);
          font-size: 11px;

          .channelDot {
            padding: 1px 6px;
            border-radius: 999px;
            font-size: 10px;

            &.lan { background: color-mix(in srgb, var(--el-color-success) 16%, transparent); color: var(--el-color-success); }
            &.wan { background: color-mix(in srgb, var(--el-color-primary) 16%, transparent); color: var(--el-color-primary); }
            &.offline { background: var(--el-fill-color); color: var(--el-text-color-secondary); }
          }
        }

        &:hover { background: var(--el-fill-color-light); }
        &.active {
          border-color: color-mix(in srgb, var(--el-color-primary) 40%, transparent);
          background: var(--el-color-primary-light-9);
        }
      }

      .emptySidebarHint {
        padding: 16px 8px;
        color: var(--el-text-color-placeholder);
        font-size: 12px;
        text-align: center;
      }
    }

    .allAssets {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 10px 12px;
      border: 0;
      border-radius: var(--el-border-radius-base);
      color: var(--el-text-color-regular);
      background: transparent;
      font: inherit;
      font-size: 14px;
      cursor: pointer;

      &.active {
        color: var(--el-color-primary);
        background: var(--el-color-primary-light-9);
      }

      &:hover { background: var(--el-fill-color-light); }
      &.active:hover { background: var(--el-color-primary-light-9); }

      .assetCount {
        margin-left: auto;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        opacity: 0.75;
      }
    }

    .directoryHeading {
      display: flex;
      justify-content: space-between;
      margin: 14px 12px 6px;
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }

    .directoryScroll {
      flex: 1;
      min-height: 0;

      .directoryTree {
        background: transparent;
        --el-tree-node-hover-bg-color: var(--el-fill-color);

        :deep(.el-tree-node__content) {
          height: 38px;
          border-radius: var(--el-border-radius-base);
        }

        :deep(.el-tree-node.is-current > .el-tree-node__content) {
          color: var(--el-color-primary);
          background: var(--el-color-primary-light-9);
        }

        .directoryEntry {
          display: flex;
          flex: 1;
          align-items: center;
          gap: 8px;
          min-width: 0;
          padding-right: 10px;
          font-size: 13px;

          svg { flex-shrink: 0; }
          .directoryName { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .sharedFolderBadge {
            display: inline-flex;
            align-items: center;
            flex-shrink: 0;
            color: var(--el-color-success);
          }
        }
      }
    }
  }

  .browserMain {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;

    .browserHeader {
      padding: 0 20px;

      .breadcrumb {
        display: flex;
        align-items: center;
        gap: 7px;
        min-height: 20px;
        overflow-x: auto;
        color: var(--el-text-color-placeholder);
        font-size: 12px;

        svg { flex-shrink: 0; }

        button {
          flex-shrink: 0;
          max-width: 180px;
          overflow: hidden;
          padding: 2px 0;
          border: 0;
          color: var(--el-text-color-secondary);
          background: transparent;
          font: inherit;
          text-overflow: ellipsis;
          white-space: nowrap;
          cursor: pointer;

          &:hover { color: var(--el-color-primary); }
          &[aria-current="page"] { color: var(--el-text-color-primary); }
        }
      }

      .headingRow {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 20px;
        margin-top: 12px;

        .directoryTitle {
          min-width: 0;

          .titleLine {
            display: flex;
            align-items: center;
            gap: 6px;

            h2 {
              overflow: hidden;
              margin: 0;
              font-size: 18px;
              font-weight: 600;
              line-height: 1.5;
              text-overflow: ellipsis;
              white-space: nowrap;
            }

            .directoryMore { flex-shrink: 0; padding: 6px; }
          }

          p { margin: 5px 0 0; color: var(--el-text-color-secondary); font-size: 12px; }
        }

        .headerActions {
          display: flex;
          flex-shrink: 0;
          align-items: center;
          gap: 12px;

          .searchInput { width: 230px; }
          .createButton, .uploadButton { margin-left: 0; }
        }
      }

      .filterRow {
        display: flex;
        gap: 8px;
        overflow-x: auto;
        scrollbar-width: none;
        margin-top: 20px;
        padding-bottom: 0;

        &::-webkit-scrollbar { display: none; }

        .filterButton {
          display: inline-flex;
          flex-shrink: 0;
          align-items: center;
          gap: 8px;
          padding: 9px 12px;
          border: 0;
          border-radius: var(--ui-radius-large);
          color: var(--el-text-color-secondary);
          background: transparent;
          font: inherit;
          font-size: 13px;
          cursor: pointer;

          span { opacity: 0.6; font-size: 12px; font-variant-numeric: tabular-nums; }
          &:hover { color: var(--el-text-color-primary); }
          &.active { color: var(--el-text-color-primary); background: var(--el-fill-color); font-weight: 600; }
        }
      }
    }

    .newFolderRow {
      display: flex;
      flex-shrink: 0;
      align-items: center;
      gap: 10px;
      margin: 16px 20px 0;
      padding: 12px;
      border: 1px solid var(--el-border-color-light);
      border-radius: var(--el-border-radius-base);
      background: var(--el-fill-color-light);

      > svg { flex-shrink: 0; color: var(--el-text-color-secondary); }
      .folderNameInput { max-width: 320px; }
      :deep(.el-button + .el-button) { margin-left: 0; }
    }

    .assetScroll {
      flex: 1;
      min-height: 0;

      .assetGrid {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
        gap: 16px;
        padding: 20px;

        .assetCard {
          min-width: 0;
          overflow: hidden;
          border: 1px solid var(--el-border-color-lighter);
          border-radius: var(--ui-radius-large);
          background: var(--el-bg-color-overlay);
          transition: border-color 0.15s;

          &:hover { border-color: var(--el-border-color); }
          &:focus-within { border-color: var(--el-color-primary-light-5); }
          &.picked { border-color: var(--el-color-primary); box-shadow: inset 0 0 0 1px var(--el-color-primary); }

          .assetOpen {
            display: block;
            width: 100%;
            padding: 0;
            border: 0;
            color: inherit;
            background: transparent;
            font: inherit;
            text-align: left;
            cursor: default;

            &[type="button"] { cursor: pointer; }
            &:disabled { cursor: not-allowed; opacity: 0.4; }

            .assetVisual {
              position: relative;
              display: flex;
              align-items: center;
              justify-content: center;
              aspect-ratio: 4 / 3;
              overflow: hidden;
              color: var(--el-text-color-placeholder);
              background: var(--el-fill-color-light);

              &.folderVisual, &.videoVisual, &.audioVisual { color: var(--el-text-color-secondary); }

              .assetImage {
                width: 100%;
                height: 100%;

                .imageError { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; color: var(--el-text-color-placeholder); }
              }

              .assetVideo {
                position: absolute;
                inset: 0;
                width: 100%;
                height: 100%;
                border-radius: 0;

                .mediaBackdrop { opacity: 0.14; }
              }

              .playButton {
                position: absolute;
                display: flex;
                align-items: center;
                justify-content: center;
                width: 43px;
                height: 43px;
                border: 1px solid var(--el-border-color-lighter);
                border-radius: 50%;
                background: var(--el-bg-color-overlay);

                svg { margin-left: 2px; }
              }

              .selectionBadge {
                position: absolute;
                inset-block-start: 8px;
                inset-inline-end: 8px;
                display: grid;
                place-items: center;
                min-width: 24px;
                height: 24px;
                padding-inline: 5px;
                border-radius: 12px;
                background: var(--el-color-primary);
                color: var(--el-color-white);
                font-size: 12px;
                font-weight: 600;
              }

              .mediaBadge {
                position: absolute;
                bottom: 9px;
                left: 10px;
                padding: 3px 7px;
                border-radius: var(--ui-radius-small);
                color: var(--el-text-color-regular);
                background: color-mix(in srgb, var(--el-bg-color-overlay) 90%, transparent);
                font-size: 12px;
                line-height: 15px;
              }
            }

            .assetName {
              display: block;
              overflow: hidden;
              padding: 13px 13px 0;
              font-size: 14px;
              font-weight: 500;
              line-height: 20px;
              text-overflow: ellipsis;
              white-space: nowrap;
            }
          }

          .cardFooter {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 1px 7px 7px 13px;

            .assetDetails { min-width: 0; overflow: hidden; color: var(--el-text-color-secondary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
            .moreButton { flex-shrink: 0; width: 27px; height: 27px; padding: 4px; color: var(--el-text-color-secondary); }
          }
        }

        .sharedThumbImage {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }

        .sharedStateBadge {
          position: absolute;
          top: 8px;
          inset-inline-start: 8px;
          padding: 2px 6px;
          border-radius: 999px;
          font-size: 10px;
          font-weight: 500;
          backdrop-filter: blur(6px);

          &.badgeSuccess { background: rgba(22, 163, 74, 0.85); color: #ffffff; }
          &.badgeWarning { background: rgba(217, 119, 6, 0.9); color: #ffffff; }
          &.badgeInfo { background: rgba(37, 99, 235, 0.85); color: #ffffff; }
        }
      }

      .emptyState {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 14px;
        min-height: 250px;
        padding: 40px 20px;
        color: var(--el-text-color-placeholder);
        font-size: 13px;
      }
    }
  }
}

@media (max-width: 1000px) {
  .assetBrowser {
    .browserSidebar { flex-basis: 180px; }
    .browserMain {
      .browserHeader {
        padding: 0 20px;
        .headingRow {
          align-items: flex-start;
          flex-direction: column;
          gap: 14px;
          .headerActions { width: 100%; .searchInput { flex: 1; width: auto; } }
        }
        .filterRow { margin-top: 18px; }
      }
      .newFolderRow { margin-right: 20px; margin-left: 20px; }
      .assetScroll .assetGrid { gap: 14px; padding: 20px; grid-template-columns: repeat(auto-fill, minmax(158px, 1fr)); }
    }
  }
}

@media (max-width: 640px) {
  .assetBrowser {
    flex-direction: column;
    .browserSidebar {
      flex: 0 0 auto;
      padding: 10px 12px;
      .allAssets { padding: 9px 10px; }
      .directoryHeading { margin: 12px 10px 6px; }
      .directoryScroll { flex: 0 1 auto; max-height: 120px; }
    }
    .browserMain {
      .browserHeader {
        padding: 14px 14px 0;
        .headingRow .headerActions {
          flex-wrap: wrap;
          .searchInput { flex: 1 0 100%; }
        }
      }
      .newFolderRow { gap: 6px; margin-right: 14px; margin-left: 14px; padding: 8px; > svg { display: none; } }
      .assetScroll .assetGrid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; padding: 16px 14px; }
    }
  }
}
</style>
