<template>
  <el-dropdown ref="dropdown" trigger="click" virtualTriggering :virtualRef="trigger" :disabled="disabled || busy || !src" @command="selectAction">
    <template #dropdown>
      <el-dropdown-menu>
        <el-dropdown-item command="generateSphere">生成720°全景图</el-dropdown-item>
        <el-dropdown-item command="generateCylinder">生成360°环绕图</el-dropdown-item>
        <el-dropdown-item command="previewSphere" divided>预览720°全景图</el-dropdown-item>
        <el-dropdown-item command="previewCylinder">预览360°环绕图</el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
  <el-dialog
    v-model="visible"
    class="panoramaDialog"
    :title="`预览${mode === 'sphere' ? '720°全景图' : '360°环绕图'}`"
    width="80%"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="false"
    :closeOnPressEscape="!busy"
    :showClose="!busy"
    :beforeClose="close"
    :style="{ maxWidth: 'calc(100vw - 32px)' }">
    <template #header>
      <div class="panoramaHeader">
        <icon-panorama-horizontal :size="20" />
        <strong>{{ mode === 'sphere' ? '720°全景图' : '360°环绕图' }}</strong>
        <span>预览与校正</span>
      </div>
    </template>
    <div class="panoramaPanel nodrag nopan nowheel" @pointerdown.stop @mousedown.stop @dblclick.stop @wheel.stop @keydown.stop>
      <imagePanoramaPreview v-if="visible" ref="previewStage" :src="src" :mode="mode" :disabled="disabled || saving" @capture="saveCapture" />
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { ElDialog, ElDropdown, ElDropdownItem, ElDropdownMenu } from "element-plus";
import { IconPanoramaHorizontal } from "@tabler/icons-vue";
import { useNode, useVueFlow } from "@vue-flow/core";
import { findNodeModel, getNodeModelKey, useNodeAi, useNodeToolsContext, type NodeMediaValue } from "@wauleflow/nodes-scaffold/runtime";
import { showNodeError } from "@wauleflow/node-shared/showNodeError";
import { buildPanoramaPrompt, type PanoramaMode } from "../imagePanorama";
import { usePanoramaCapture } from "../usePanoramaCapture";
import { useImageVariationNode } from "../useImageVariationNode";
import imagePanoramaPreview from "./imagePanoramaPreview.vue";

const props = defineProps<{ src: string; source?: NodeMediaValue; disabled?: boolean }>();
const emit = defineEmits<{ open: [] }>();
const { id, node } = useNode();
const { findNode, getEdges } = useVueFlow();
const ai = useNodeAi();
const getNodeTools = useNodeToolsContext();
const dropdown = ref<InstanceType<typeof ElDropdown>>();
const trigger = ref<HTMLElement>();
const visible = ref(false);
const mode = ref<PanoramaMode>("sphere");
const creating = ref(false);
const createVariation = useImageVariationNode();
const previewStage = ref<InstanceType<typeof imagePanoramaPreview>>();
const { saving, saveCapture } = usePanoramaCapture(() => props.src);
const busy = computed(() => creating.value || saving.value || !!previewStage.value?.capturing);

defineExpose({ open, busy, visible, generateProgrammatic });

watch(() => props.src, () => { visible.value = false; }, { flush: "sync" });

async function open(event: MouseEvent) {
  if (props.disabled || busy.value || !props.src) return;
  trigger.value = event.currentTarget as HTMLElement;
  await nextTick();
  dropdown.value?.handleOpen();
}

async function generateProgrammatic(options?: {
  mode?: PanoramaMode;
  providerId?: string;
  modelId?: string;
  size?: string;
  autoGenerate?: boolean;
  signal?: AbortSignal;
}) {
  options?.signal?.throwIfAborted();
  if (props.disabled) throw new Error("当前节点不可用");
  if (busy.value) throw new Error("全景图操作进行中，请稍后重试");
  if (!props.source) throw new Error("当前节点没有可用的原图");
  const nextMode: PanoramaMode = options?.mode === "cylinder" ? "cylinder" : "sphere";
  mode.value = nextMode;
  creating.value = true;
  try {
    let modelKey = typeof node.data.model === "string" ? node.data.model : "";
    let size = options?.size ?? (typeof node.data.size === "string" ? node.data.size : "");
    const ratio = nextMode === "sphere" ? "2:1" : "4:1";
    const imageModels = (await ai.getMediaModels(options?.signal)).filter(item => item.type === "image");
    options?.signal?.throwIfAborted();
    const chosen = options?.modelId
      ? findNodeModel(imageModels, { providerId: options.providerId ?? "", modelId: options.modelId })
      : (findNodeModel(imageModels, modelKey) ?? imageModels[0]);
    if (options?.modelId && !chosen) throw new Error("指定的图片模型不可用");
    if (chosen) {
      modelKey = getNodeModelKey(chosen);
      const sizes = chosen.imageSizes?.length ? chosen.imageSizes : (chosen.supportsGridUpscale ? ["1K"] : ["2K"]);
      if (!size || !sizes.includes(size)) size = sizes[0]!;
    }
    const { nodeId, edgeId } = await createVariation({
      label: nextMode === "sphere" ? "720°全景图" : "360°环绕图",
      prompt: buildPanoramaPrompt(nextMode),
      model: modelKey,
      size,
      ratio,
    }, options?.signal);
    const shouldGenerate = options?.autoGenerate !== false;
    if (shouldGenerate) {
      const createdNode = findNode(nodeId);
      const waitTool = async (toolName: string) => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          for (const _entry of getNodeTools().list([nodeId], [toolName])) return;
          options?.signal?.throwIfAborted();
          await new Promise<void>(resolve => setTimeout(resolve, 40));
        }
      };
      await waitTool("node:getConfig");
      await getNodeTools().call({ nodeId, name: "node:getConfig", args: {} }, options?.signal);
      if (!createdNode || findNode(nodeId) !== createdNode || !getEdges.value.some(edge => edge.id === edgeId && edge.source === id && edge.sourceHandle === "image" && edge.target === nodeId && edge.targetHandle === "in")) {
        throw new Error("新节点或原图连接已变化，请在新节点中检查后生成");
      }
      await waitTool("node:generateImage");
      await getNodeTools().call({ nodeId, name: "node:generateImage", args: {} }, options?.signal);
    }
    return { nodeId, edgeId, mode: nextMode, ratio, status: shouldGenerate ? "generating" : "created" };
  } finally {
    creating.value = false;
  }
}

async function selectAction(command: string) {
  if (props.disabled || busy.value || !props.src) return;
  emit("open");
  mode.value = command.endsWith("Sphere") ? "sphere" : "cylinder";
  if (command.startsWith("preview")) {
    visible.value = true;
    return;
  }
  if (!props.source) return;
  creating.value = true;
  try {
    await createVariation({
      label: mode.value === "sphere" ? "720°全景图" : "360°环绕图",
      prompt: buildPanoramaPrompt(mode.value),
      model: typeof node.data.model === "string" ? node.data.model : "",
      size: typeof node.data.size === "string" ? node.data.size : "",
      ratio: mode.value === "sphere" ? "2:1" : "4:1",
    });
  } catch (error) {
    showNodeError(error, "全景节点创建失败");
  } finally {
    creating.value = false;
  }
}

function close(done: () => void) {
  if (!busy.value) done();
}
</script>

<style scoped lang="scss">
:global(.panoramaDialog .el-dialog__header) { padding-bottom: 16px; }
.panoramaHeader {
  display: flex; align-items: center; gap: 8px; min-height: 24px; padding-right: 24px; color: var(--el-text-color-primary);
  strong { font-size: 15px; font-weight: 600; }
  span { margin-left: 4px; color: var(--el-text-color-secondary); font-size: 12px; }
}
.panoramaPanel { height: min(70vh, 760px); min-height: 0; }
</style>
