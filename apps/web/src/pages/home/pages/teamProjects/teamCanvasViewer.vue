<template>
  <section ref="viewerRoot" class="teamCanvasViewer" :class="{ pseudoFullscreen }" aria-label="团队项目只读工作流画布">
    <header class="viewerHeader">
      <div class="headerLeft">
        <el-button class="backButton" text @click="$emit('back')">
          <icon-arrow-left :size="16" aria-hidden="true" />
          <span class="buttonText">返回项目列表</span>
        </el-button>
        <span class="headerDivider" aria-hidden="true" />
        <div class="breadcrumb">
          <span class="ownerName" :title="ownerDisplayName">{{ ownerDisplayName }}</span>
          <span class="separator">/</span>
          <span class="projectTitle" :title="project.name">{{ project.name }}</span>
        </div>
        <el-tag class="readonlyTag" size="small" type="info" effect="plain">
          <icon-lock :size="12" aria-hidden="true" />
          <span>只读预览</span>
        </el-tag>
      </div>

      <div class="headerRight">
        <el-select
          v-if="canvases.length > 1"
          v-model="selectedCanvasId"
          class="canvasSelect"
          size="small"
          placeholder="选择画布">
          <el-option v-for="canvas in canvases" :key="canvas.id" :label="canvas.name" :value="canvas.id" />
        </el-select>
        <span v-else-if="activeCanvas" class="singleCanvasName" :title="activeCanvas.name">{{ activeCanvas.name }}</span>

        <span v-if="activeCanvas" class="zoomBadge" title="当前缩放比例">{{ zoomPercent }}%</span>

        <el-button size="small" :disabled="!activeCanvas" title="适应屏幕" @click="fitCanvasView">
          <icon-focus-centered :size="15" aria-hidden="true" />
          <span class="buttonText">适应屏幕</span>
        </el-button>
        <el-button size="small" :loading="loading" title="刷新画布" @click="loadCanvases">
          <icon-refresh :size="15" aria-hidden="true" />
          <span class="buttonText">刷新</span>
        </el-button>
        <el-button size="small" :title="isFullscreen ? '退出全屏' : '全屏查看'" @click="toggleFullscreen">
          <icon-minimize v-if="isFullscreen" :size="15" aria-hidden="true" />
          <icon-maximize v-else :size="15" aria-hidden="true" />
        </el-button>
      </div>
    </header>

    <div class="viewerBody">
      <div v-if="loading && !activeCanvas" class="viewerState">
        正在通过局域网加载项目画布...
      </div>

      <div v-else-if="errorMessage" class="viewerState errorState">
        <p class="stateTitle">无法加载项目画布</p>
        <p class="stateDesc">{{ errorMessage }}</p>
        <div class="stateActions">
          <el-button type="primary" size="small" @click="loadCanvases">重试</el-button>
          <el-button size="small" @click="$emit('back')">返回项目列表</el-button>
        </div>
      </div>

      <div v-else-if="!activeCanvas" class="viewerState">
        <p class="stateTitle">该项目暂无工作流画布</p>
        <p class="stateDesc">未在项目目录中检测到有效的画布文件。</p>
      </div>

      <vue-flow
        v-else
        :id="flowId"
        class="readonlyFlow"
        :nodes="flowNodes"
        :edges="flowEdges"
        :onlyRenderVisibleElements="false"
        :nodesDraggable="false"
        :nodesConnectable="false"
        :elementsSelectable="true"
        :edgesUpdatable="false"
        :nodesFocusable="false"
        :edgesFocusable="false"
        :disableKeyboardA11y="true"
        :zoomOnScroll="true"
        :zoomOnPinch="true"
        :zoomOnDoubleClick="false"
        :panOnDrag="true"
        :minZoom="0.15"
        :maxZoom="6"
        :deleteKeyCode="null"
        :selectionKeyCode="null"
        :multiSelectionKeyCode="null"
        :defaultEdgeOptions="defaultEdgeOptions">
        <template #node-canvasGroup="nodeProps">
          <groupNode v-bind="nodeProps" readOnly />
        </template>
        <template v-for="nodeType in customNodeTypes" :key="nodeType" #[`node-${nodeType}`]="nodeProps">
          <teamReadonlyNode v-bind="nodeProps" :context="projectContext" />
        </template>
        <background :gap="16" patternColor="var(--el-border-color)" />
      </vue-flow>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { VueFlow, useVueFlow, type DefaultEdgeOptions, type Edge, type Node } from "@vue-flow/core";
import { Background } from "@vue-flow/background";
import {
  IconArrowLeft,
  IconFocusCentered,
  IconLock,
  IconMaximize,
  IconMinimize,
  IconRefresh,
} from "@tabler/icons-vue";
import groupNode from "@/pages/workspace/panels/canvas/components/groupNode.vue";
import teamReadonlyNode from "./teamReadonlyNode.vue";
import {
  scanTeamProjectCanvases,
  type TeamCanvasDocument,
  type TeamOnlineUser,
  type TeamProjectContext,
  type TeamRemoteProject,
} from "@/lib/teamProjects";
import "@vue-flow/core/dist/style.css";
import "@vue-flow/core/dist/theme-default.css";

const props = defineProps<{
  user: TeamOnlineUser;
  project: TeamRemoteProject;
}>();

defineEmits<{
  back: [];
}>();

const viewerRoot = ref<HTMLElement>();
const loading = ref(false);
const errorMessage = ref("");
const canvases = shallowRef<TeamCanvasDocument[]>([]);
const selectedCanvasId = ref("");
const nativeFullscreen = ref(false);
const pseudoFullscreen = ref(false);
let activeController: AbortController | null = null;

const projectContext = computed<TeamProjectContext>(() => ({
  userId: props.user.userId,
  deviceId: props.project.deviceId,
  projectId: props.project.projectId,
}));

const flowId = computed(() => `teamReadonlyCanvas-${props.user.userId}-${props.project.deviceId}-${props.project.projectId}`);
const flow = useVueFlow(flowId.value);

const ownerDisplayName = computed(() => props.user.username || props.user.email || `用户 ${props.user.userId}`);
const isFullscreen = computed(() => nativeFullscreen.value || pseudoFullscreen.value);

const activeCanvas = computed(() => canvases.value.find(item => item.id === selectedCanvasId.value) ?? canvases.value[0] ?? null);

const defaultEdgeOptions: DefaultEdgeOptions = {
  type: "default",
  selectable: false,
  updatable: false,
  deletable: false,
  focusable: false,
  style: {
    stroke: "var(--el-color-primary)",
    strokeWidth: 2,
  },
};

const preparedGraph = computed<{ nodes: Node[]; edges: Edge[]; customTypes: string[] }>(() => {
  const canvas = activeCanvas.value;
  if (!canvas) return { nodes: [], edges: [], customTypes: [] };

  const extraHandlesByNode = new Map<string, Map<string, { id: string; type: "source" | "target" }>>();
  const recordExtraHandle = (nodeId: string, handleId: string | null | undefined, type: "source" | "target") => {
    if (!handleId) return;
    let map = extraHandlesByNode.get(nodeId);
    if (!map) {
      map = new Map();
      extraHandlesByNode.set(nodeId, map);
    }
    map.set(`${type}:${handleId}`, { id: handleId, type });
  };

  const edges: Edge[] = canvas.data.edges.map(edge => {
    recordExtraHandle(edge.source, edge.sourceHandle, "source");
    recordExtraHandle(edge.target, edge.targetHandle, "target");
    return {
      ...edge,
      selectable: false,
      updatable: false,
      deletable: false,
      focusable: false,
    };
  });

  const customTypeSet = new Set<string>(["default"]);
  const nodes: Node[] = canvas.data.nodes.map(node => {
    const normalizedType = node.type && node.type.trim() ? node.type : "default";
    if (normalizedType !== "canvasGroup") {
      customTypeSet.add(normalizedType);
    }
    const extraHandles = [...(extraHandlesByNode.get(node.id)?.values() ?? [])];
    const baseData = node.data && typeof node.data === "object" ? node.data as Record<string, unknown> : {};
    return {
      ...node,
      type: normalizedType,
      draggable: false,
      selectable: normalizedType !== "canvasGroup",
      connectable: false,
      deletable: false,
      focusable: false,
      data: extraHandles.length > 0 ? { ...baseData, extraHandles } : baseData,
    };
  });

  return { nodes, edges, customTypes: [...customTypeSet] };
});

const flowNodes = computed(() => preparedGraph.value.nodes);
const flowEdges = computed(() => preparedGraph.value.edges);
const customNodeTypes = computed(() => preparedGraph.value.customTypes);

const zoomPercent = computed(() => Math.round((flow.viewport.value.zoom || 1) * 100));

function fitCanvasView() {
  if (!activeCanvas.value) return;
  if (flowNodes.value.length === 0) {
    void flow.setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 180 });
    return;
  }
  void flow.fitView({ padding: 0.16, maxZoom: 1.2, duration: 220 });
}

async function loadCanvases() {
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;
  loading.value = true;
  errorMessage.value = "";
  try {
    const list = await scanTeamProjectCanvases(projectContext.value, controller.signal);
    if (controller.signal.aborted) return;
    canvases.value = list;
    if (!list.some(item => item.id === selectedCanvasId.value)) {
      selectedCanvasId.value = list[0]?.id ?? "";
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    canvases.value = [];
    selectedCanvasId.value = "";
    errorMessage.value = error instanceof Error ? error.message : "加载成员项目画布失败";
  } finally {
    if (activeController === controller) {
      loading.value = false;
    }
  }
}

watch(
  [() => props.user.userId, () => props.project.deviceId, () => props.project.projectId],
  () => {
    selectedCanvasId.value = "";
    void loadCanvases();
  },
  { immediate: true },
);

watch(
  () => activeCanvas.value?.id,
  async id => {
    if (!id) return;
    await nextTick();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => fitCanvasView());
    });
  },
);

function syncNativeFullscreen() {
  nativeFullscreen.value = document.fullscreenElement === viewerRoot.value;
}

async function toggleFullscreen() {
  if (nativeFullscreen.value) {
    await document.exitFullscreen().catch(() => {});
    return;
  }
  if (pseudoFullscreen.value) {
    pseudoFullscreen.value = false;
    return;
  }
  const el = viewerRoot.value;
  if (el && typeof el.requestFullscreen === "function") {
    try {
      await el.requestFullscreen();
      return;
    } catch {
      // 某些桌面 WebView 禁止原生全屏时回退为固定定位全屏
    }
  }
  pseudoFullscreen.value = true;
}

onMounted(() => {
  document.addEventListener("fullscreenchange", syncNativeFullscreen);
});

onBeforeUnmount(() => {
  activeController?.abort();
  document.removeEventListener("fullscreenchange", syncNativeFullscreen);
  if (document.fullscreenElement === viewerRoot.value) {
    void document.exitFullscreen().catch(() => {});
  }
});
</script>

<style lang="scss" scoped>
.teamCanvasViewer {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--el-bg-color-page);

  &.pseudoFullscreen {
    position: fixed;
    inset: 0;
    z-index: 2000;
  }

  .viewerHeader {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-shrink: 0;
    min-height: 52px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--el-border-color-lighter);
    background: var(--el-bg-color);

    .headerLeft {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;

      .backButton {
        padding-inline: 8px;
      }

      .headerDivider {
        width: 1px;
        height: 16px;
        background: var(--el-border-color);
        flex-shrink: 0;
      }

      .breadcrumb {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        font-size: 14px;

        .ownerName {
          color: var(--el-text-color-secondary);
          max-width: 160px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .separator {
          color: var(--el-text-color-placeholder);
        }

        .projectTitle {
          font-weight: 600;
          color: var(--el-text-color-primary);
          max-width: 240px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }

      .readonlyTag {
        flex-shrink: 0;

        :deep(.el-tag__content) {
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
      }
    }

    .headerRight {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;

      .canvasSelect {
        width: 160px;
      }

      .singleCanvasName {
        max-width: 160px;
        padding: 4px 10px;
        border-radius: var(--ui-radius);
        background: var(--el-fill-color-light);
        font-size: 12px;
        color: var(--el-text-color-regular);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .zoomBadge {
        min-width: 44px;
        text-align: center;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        color: var(--el-text-color-secondary);
      }
    }

    .buttonText {
      margin-left: 4px;
    }
  }

  .viewerBody {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;

    .viewerState {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      height: 100%;
      padding: 24px;
      color: var(--el-text-color-secondary);
      text-align: center;

      .stateTitle {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
        color: var(--el-text-color-primary);
      }

      .stateDesc {
        margin: 0;
        max-width: 420px;
        font-size: 13px;
        line-height: 1.6;
      }

      .stateActions {
        display: flex;
        gap: 8px;
        margin-top: 6px;
      }

      &.errorState .stateTitle {
        color: var(--el-color-danger);
      }
    }

    .readonlyFlow {
      width: 100%;
      height: 100%;

      :deep(.vue-flow__pane) {
        cursor: grab;

        &.dragging {
          cursor: grabbing;
        }
      }

      :deep(.vue-flow__node:not(.vue-flow__node-canvasGroup)) {
        pointer-events: all !important;
        cursor: default;
      }
    }
  }
}
</style>
