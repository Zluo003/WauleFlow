<template>
  <nodeSkeleton
    v-bind="nodeProps"
    :processing="task"
    :bottomVisible="node.selected && !task"
    :topVisible="node.selected && !task"
    topWidth="max-content"
    :downloadUrl="downloadUrl"
    :downloadName="`${nodeProps.label || '文本'}.${extension}`"
    :bottomWidth="660"
    @fullscreen="fullscreen = true; editing = true">
    <div class="textContent" :class="{ empty: !outputs.text.value.trim(), resized }">
      <el-alert v-if="documentState.error" :title="documentState.error" type="error" :closable="false" showIcon>
        <el-button text size="small" :disabled="generating || textReloading" @click="editing = true">查看并复制当前正文</el-button>
        <el-button text size="small" :disabled="generating" :loading="textReloading" @click="reloadText">重新读取磁盘</el-button>
      </el-alert>
      <div v-if="outputs.text.value.trim() && previewReady" class="textPreview nopan nowheel" aria-label="文本内容">
        <pre v-if="extension !== 'md'" class="subtitlePreview">{{ outputs.text.value }}</pre>
        <markdownPreview v-else :modelValue="outputs.text.value" :files="textReady ? textFiles : undefined" :path="textPath" :active="previewReady" />
      </div>
      <el-button class="editButton nodrag nopan" :icon="IconEdit" :disabled="generating || !textReady" text @dblclick.stop @click.stop="editing = true">编辑</el-button>
    </div>
    <template #bottom>
      <el-card class="promptCard" shadow="never" :bodyStyle="{ padding: '14px 16px 12px' }">
        <div class="promptHeader" v-if="refList.length">
          <referenceItem
            v-model="refList"
            @preview="setReferencePreview"
            @remove="removeReference" />
        </div>
        <promptInput v-model="promptModel" v-model:text="prompt" :references="referenceMentions" />
        <div class="promptFooter">
          <modelSelect :modelValue="selectedModel ? model : ''" :empty="!models.length" class="modelSelect" filterable :loading="modelsLoading" :disabled="generating" placeholder="选择模型" aria-label="生成模型" noDataText="暂无可用文本模型，请先登录账号" placement="top-start" @update:modelValue="model = $event" @visibleChange="(visible: boolean) => visible && loadModels(true).catch(showModelError)">
            <template v-if="!selectedModel" #prefix><icon-sparkles :size="17" /></template>
            <template #label="{ label }"><modelLabel :label="label" :providerId="selectedModel?.providerId" :modelId="selectedModel?.modelId" /></template>
            <el-option-group v-for="provider in modelGroups" :key="provider.id" :label="provider.label">
              <el-option v-for="item in provider.models" :key="item.modelId" :label="item.label" :value="getNodeModelKey(item)">
                <modelLabel :label="item.label" :providerId="item.providerId" :modelId="item.modelId" />
              </el-option>
            </el-option-group>
          </modelSelect>
          <div class="promptActions">
            <el-button class="sendButton" :icon="IconArrowUp" :loading="generating" :disabled="!prompt.trim() || !selectedModel || generating || !textReady" title="生成" aria-label="生成" @click="generateText" />
          </div>
        </div>
      </el-card>
    </template>
  </nodeSkeleton>
  <el-dialog v-model="editing" :title="extension === 'md' ? '编辑文本' : '编辑字幕'" width="min(860px, calc(100vw - 32px))" :fullscreen="fullscreen" alignCenter appendToBody @closed="fullscreen = false">
    <div class="textEditor" :class="{ fullscreen }">
      <textarea v-if="extension !== 'md'" v-model="outputs.text.value" class="subtitleEditor" aria-label="编辑字幕原文" :disabled="generating || textReloading" :readonly="!!documentState.error" spellcheck="false" />
      <markdownEditor v-else v-model="outputs.text.value" :files="textReady ? textFiles : undefined" :path="textPath" :active="editing" :disabled="generating || textReloading" :readonly="!!documentState.error" ariaLabel="编辑文本内容" />
    </div>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from "vue";
import { ElAlert, ElButton, ElCard, ElDialog, ElOption, ElOptionGroup, ElMessage, ElMessageBox } from "element-plus";
import { IconEdit, IconFileText, IconSparkles, IconArrowUp } from "@tabler/icons-vue";
import { findNodeModel, getNodeModelIdentity, getNodeModelKey, nodeSkeleton, nodeTools, useNode, useNodeModelSelection, z, type NodeAiModel, type NodeHandle } from "@wauleflow/nodes-scaffold/runtime";
import { groupNodeModels } from "@wauleflow/node-shared/groupNodeModels";
import modelLabel from "@wauleflow/node-shared/modelLabel";
import modelSelect from "@wauleflow/node-shared/modelSelect";
import { useNodeReferences } from "@wauleflow/node-shared/useNodeReferences";
import { useMediaToolResult } from "@wauleflow/node-shared/mediaTools";
import markdownEditor from "./markdownEditor.vue";
import markdownPreview from "./markdownPreview.vue";
import referenceItem from "@wauleflow/node-shared/referenceItem";
import promptInput from "@wauleflow/node-shared/promptInput";
import { useNodeDocumentState, type NodeDocumentContext } from "@wauleflow/nodes-scaffold/nodeDocument";

type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;

defineOptions({
  inheritAttrs: false,
  icon: IconFileText,
  handles: [
    { id: "in", type: "target", dataType: ["VIDEO", "IMAGE", "STRING", "FILE"], label: "视频、图片、文本、文件输入" },
    { id: "text", type: "source", dataType: "STRING", label: "文本输出" },
  ] satisfies NodeHandle[],
});
const { node, nodeProps, outputs, ai, files, nodeEvent, previewReady } = useNode({
  label: "文本",
  onModelsChanged: () => void loadModels().catch(showModelError),
  outputs: { text: { dataType: "STRING", value: "" } },
});
const { refList, referenceMentions, setReferencePreview, removeReference } = useNodeReferences();
const { task } = useMediaToolResult(node.id, "text");
const data = computed(() => node.data as typeof node.data & { prompt?: string; promptModel?: PromptModel; model?: string; textPath?: string; textSnapshot?: string; subtitleFormat?: string });
const extension = computed(() => data.value.subtitleFormat === "srt" || data.value.subtitleFormat === "vtt" ? data.value.subtitleFormat : "md");
const editing = ref(false);
const fullscreen = ref(false);
const downloadUrl = ref("");
const documentContext = inject<NodeDocumentContext | undefined>("nodeDocument", undefined);
const resized = computed(() => !documentContext?.targets.has(node.id) && typeof node.style === "object" && !!node.style.height);
watch([() => outputs.value.text.value, () => node.selected || !!documentContext?.targets.has(node.id)], ([text, visible], _previous, onCleanup) => {
  downloadUrl.value = "";
  if (!visible || !text.trim()) return;
  const url = URL.createObjectURL(new Blob([text], { type: extension.value === "md" ? "text/markdown;charset=utf-8" : `text/${extension.value};charset=utf-8` }));
  downloadUrl.value = url;
  onCleanup(() => URL.revokeObjectURL(url));
}, { immediate: true });
const prompt = computed({ get: () => data.value.prompt ?? "", set: (value: string) => { data.value.prompt = value; } });
const model = computed({ get: () => data.value.model ?? "", set: (value: string) => { data.value.model = value; } });
const models = ref<NodeAiModel[]>([]);
const modelsLoading = ref(false);
const generating = ref(false);
const selectedModel = useNodeModelSelection(models, model);
const modelGroups = computed(() => groupNodeModels(models.value));
const textReady = ref(false);
const textReloading = ref(false);
const textPath = `assets/${node.id}/content.md`;
let textFiles: ReturnType<typeof files.getWorkspaceFiles>;
let textLoading: Promise<void> | undefined;
let textSaving = Promise.resolve();
let textSnapshot: Awaited<ReturnType<typeof textFiles.readTextSnapshot>> | undefined;
let textRevision = 0;
const documentState = useNodeDocumentState();
function saveText(value: string) {
  const revision = ++textRevision;
  documentState.dirty = true;
  textSaving = textSaving.catch(() => {}).then(async () => {
    if (!textSnapshot) throw new Error("文本尚未加载，无法保存");
    textSnapshot.revision = await textFiles.writeTextSnapshot(textPath, value, textSnapshot);
    textSnapshot.text = value;
    if (revision === textRevision && outputs.value.text.value === value) {
      documentState.dirty = false;
      documentState.error = "";
    }
  }).catch(error => {
    const response = (error as { response?: { data?: { message?: string; data?: { code?: string } } } })?.response;
    const message = response?.data?.message || (error instanceof Error ? error.message : "文本保存失败");
    documentState.error = message;
    const code = response?.data?.data?.code ?? (error as { code?: string })?.code;
    throw Object.assign(new Error(message, { cause: error }), code ? { code } : {});
  });
  return textSaving;
}
nodeEvent.on("save", async (reason) => {
  await textLoading;
  if (!textReady.value) throw new Error("文本尚未加载，无法保存");
  if (reason === "reload" && generating.value) throw new Error("文本正在生成，请完成后再刷新节点");
  // 普通编辑已由 watcher 入队；生成中补存当前片段，不因画布保存重复写未改动的文本。
  if (generating.value) saveText(outputs.value.text.value);
  let pending: Promise<void>;
  do {
    pending = textSaving;
    try { await pending; }
    catch (error) {
      if ((error as { code?: string })?.code === "ESTALE") throw error;
      await saveText(outputs.value.text.value);
    }
  } while (pending !== textSaving);
  if (reason === "reload" && generating.value) throw new Error("文本正在生成，请完成后再刷新节点");
});
onMounted(() => { if (!task.value && !textLoading) textLoading = loadText(); });
watch(task, (current, previous) => { if (!current && previous && data.value.textPath) textLoading = loadText(true); });
async function loadText(fromDisk = false) {
  textReloading.value = true;
  textReady.value = false;
  try {
    if (!node.id || /[\\/]/.test(node.id) || node.id === "." || node.id === "..") throw new Error("节点 ID 不能作为文件夹名称");
    if (data.value.textPath !== undefined && data.value.textPath !== textPath) throw new Error("文本文件路径无效");
    textFiles = files.getWorkspaceFiles();
    if (data.value.textPath || fromDisk) textSnapshot = await textFiles.readTextSnapshot(textPath);
    const value = fromDisk ? textSnapshot!.text : data.value.textSnapshot !== undefined ? data.value.textSnapshot : textSnapshot?.text ?? outputs.value.text.value;
    if (typeof value !== "string") throw new Error("文本内容无效");
    if (!data.value.textPath && !fromDisk) {
      for (const directory of ["assets", `assets/${node.id}`]) {
        await textFiles.mkdir(directory).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
          if (error.response?.data?.data?.code !== "EEXIST") throw error;
        });
      }
      await textFiles.write(textPath, value, true).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
        if (error.response?.data?.data?.code !== "EEXIST") throw error;
      });
      textSnapshot = await textFiles.readTextSnapshot(textPath);
      if (textSnapshot.text !== value) throw new Error("文本文件已被其他编辑器修改，请重新加载节点");
    } else if (textSnapshot && textSnapshot.text !== value) {
      textSnapshot.revision = await textFiles.writeTextSnapshot(textPath, value, textSnapshot);
      textSnapshot.text = value;
    }
    outputs.value.text.value = value;
    data.value.textPath = textPath;
    delete data.value.textSnapshot;
    // ACT: 成功落盘后才排除内联正文；迁移失败时画布仍保留原内容。
    if (!Object.hasOwn(outputs.value, "toJSON")) Object.defineProperty(outputs.value, "toJSON", { value: () => ({}) });
    textSaving = Promise.resolve();
    textReady.value = true;
    documentState.dirty = false;
    documentState.error = "";
  } catch (error) {
    documentState.error = (error as { response?: { data?: { message?: string } } })?.response?.data?.message
      || (error instanceof Error ? error.message : "文本加载失败");
    ElMessage.error(documentState.error);
  } finally { textReloading.value = false; }
}

async function reloadText() {
  if (generating.value || textReloading.value) return;
  const confirmed = await ElMessageBox.confirm("重新读取将用磁盘内容替换当前正文。未保存的修改会被放弃，请先复制需要保留的内容。", "重新读取文本", {
    confirmButtonText: "重新读取", cancelButtonText: "取消", type: "warning", closeOnClickModal: false,
  }).then(() => true, () => false);
  if (!confirmed || generating.value || textReloading.value) return;
  const fromDisk = textReady.value || !!textSnapshot || !!data.value.textPath;
  textReloading.value = true;
  textReady.value = false;
  await textSaving.catch(() => {});
  textLoading = loadText(fromDisk);
  await textLoading;
}

watch(() => outputs.value.text.value, async (value) => {
  if (!textReady.value) return;
  documentState.dirty = true;
  if (generating.value) return;
  try { await saveText(value); }
  catch (error) { ElMessage.error(error instanceof Error ? error.message : "文本保存失败"); }
}, { flush: "sync" });
nodeEvent.on("copy", () => {
  if (!textReady.value) throw new Error("文本尚未加载");
  return { textPath: undefined, textSnapshot: outputs.value.text.value };
});

onMounted(() => { if (!task.value) void loadModels().catch(showModelError); });

let modelsRequest: Promise<void> | undefined;

function showModelError(error: unknown) {
  if (error instanceof Error && error.name !== "AbortError") ElMessage.error(error.message);
}

function loadModels(fresh = false) {
  if (modelsRequest) return modelsRequest;
  modelsLoading.value = true;
  modelsRequest = ai.getModels(undefined, fresh).then((items) => {
    models.value = items;
    if (!model.value) {
      const first = modelGroups.value[0]?.models[0];
      model.value = first ? getNodeModelKey(first) : "";
    }
  }).finally(() => {
    modelsLoading.value = false;
    modelsRequest = undefined;
  });
  return modelsRequest;
}

async function ensureTextReady(signal?: AbortSignal) {
  signal?.throwIfAborted();
  // batchCanvas 新建文本节点后紧接 node:setText 时，可能早于 onMounted 触发，主动启动首次加载避免误报未就绪。
  if (!textReady.value && !textLoading && !task.value) textLoading = loadText();
  if (!textReady.value && textLoading) await textLoading;
  signal?.throwIfAborted();
  if (!textReady.value) throw new Error(documentState.error || "文本尚未加载");
}

function getConfig() {
  return {
    config: {
      providerId: selectedModel.value?.providerId ?? "",
      modelId: selectedModel.value?.modelId ?? "",
      prompt: prompt.value,
      format: extension.value,
    },
    models: models.value,
  };
}

async function applyTextModelConfig(
  args: { providerId?: string; modelId?: string },
  signal: AbortSignal | undefined,
  allowFallbackModel: boolean,
) {
  signal?.throwIfAborted();
  if (generating.value) throw new Error("文本正在生成，请稍后修改配置");
  await loadModels();
  signal?.throwIfAborted();
  if (generating.value) throw new Error("文本正在生成，请稍后修改配置");
  const choice = args.modelId === undefined
    ? (selectedModel.value ?? (allowFallbackModel ? (modelGroups.value[0]?.models[0] ?? models.value[0]) : undefined))
    : findNodeModel(models.value, { providerId: args.providerId ?? "", modelId: args.modelId });
  if (!choice) throw new Error(allowFallbackModel ? "暂无可用的文本模型，请先登录账号同步云端模型" : "请选择 getConfig 返回的有效文本模型");
  model.value = getNodeModelKey(choice);
  return getConfig();
}

async function runGenerateText(options?: { signal?: AbortSignal; programmatic?: boolean }) {
  const programmatic = !!options?.programmatic;
  options?.signal?.throwIfAborted();
  await ensureTextReady(options?.signal);
  if (generating.value) throw new Error("文本正在生成，请等待完成");
  const choice = selectedModel.value;
  if (!choice) throw new Error("请先选择文本模型");
  if (!prompt.value.trim()) throw new Error("请输入生成提示词");
  generating.value = true;
  let text = "";
  let generationError: unknown;
  try {
    if (refList.value.some(item => item.value === undefined)) throw new Error("引用节点暂无内容，请先补充引用内容");
    const references = refList.value
      .filter(item => item.value !== undefined && (item.dataType === "STRING" || item.dataType === "IMAGE" || item.dataType === "VIDEO" || item.dataType === "FILE"))
      .map(item => item.dataType === "STRING" ? { dataType: item.dataType, value: item.value } : { dataType: item.dataType, value: { ...item.value } });
    const input = { ...getNodeModelIdentity(choice), prompt: prompt.value.trim(), references };
    const directory = references.some(item => item.dataType !== "STRING") ? (await textFiles.list()).directory : undefined;
    options?.signal?.throwIfAborted();
    const result = await ai.generate({
      ...input,
      directory,
      signal: options?.signal,
      onEvent(event) {
        if (event.type === "text") outputs.value.text.value = text += event.delta;
      },
    });
    outputs.value.text.value = result.text;
    return {
      text: outputs.value.text.value,
      providerId: choice.providerId,
      modelId: choice.modelId,
    };
  } catch (error) {
    generationError = error;
    if (programmatic) throw error;
    if (error instanceof Error && error.name !== "AbortError") ElMessage.error(error.message);
  } finally {
    // 卸载会取消请求并停止 watcher，生成收尾必须自行保存已收到的正文。
    try {
      await saveText(outputs.value.text.value);
    } catch (error) {
      if (!programmatic) ElMessage.error(error instanceof Error ? error.message : "文本保存失败");
      else if (!generationError) throw error;
    } finally {
      generating.value = false;
    }
  }
}

async function generateText() {
  if (!textReady.value || generating.value || !selectedModel.value || !prompt.value.trim()) return;
  await runGenerateText({ programmatic: false });
}
const promptModel = computed({ get: () => data.value.promptModel ?? [], set: (value: PromptModel) => { data.value.promptModel = value; } });

nodeTools.register({
  name: "getText",
  description: "读取此节点的当前文本输出内容与格式信息",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    await ensureTextReady(signal);
    return {
      text: outputs.value.text.value,
      format: extension.value,
      textPath: data.value.textPath,
    };
  },
});

nodeTools.register({
  name: "setText",
  description: "修改此节点的文本输出",
  parameters: z.strictObject({ text: z.string() }),
  async execute({ text }, { signal }) {
    await ensureTextReady(signal);
    if (generating.value) throw new Error("文本生成中，请稍后修改");
    if (outputs.value.text.value === text) await saveText(text);
    else { outputs.value.text.value = text; await textSaving; }
    return { text };
  },
});

nodeTools.register({
  name: "getConfig",
  description: "读取此文本节点的当前模型、提示词、格式与可选文本模型列表，不含密钥",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    signal?.throwIfAborted();
    await loadModels();
    signal?.throwIfAborted();
    return getConfig();
  },
});

nodeTools.register({
  name: "setConfig",
  description: "修改此文本节点的生成模型；先用 getConfig 查询可选模型，providerId 与 modelId 必须同时提供；不修改提示词、不启动生成",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
  }).refine(args => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  execute(args, { signal }) {
    return applyTextModelConfig(args, signal, false);
  },
});

nodeTools.register({
  name: "setPrompt",
  description: "修改此文本节点的 AI 生成提示词，支持 {{ref 1}} 等参考标记；不启动生成",
  parameters: z.strictObject({ prompt: z.string() }),
  execute({ prompt: value }) {
    if (generating.value) throw new Error("文本正在生成，请稍后修改提示词");
    prompt.value = value;
    promptModel.value = value.split("\n").map(text => [{ type: "Write", text }]);
    return { prompt: value };
  },
});

nodeTools.register({
  name: "generateText",
  description: "使用当前模型、提示词与已连接参考素材生成文本并保存到当前节点输出，返回生成后的正文",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    signal?.throwIfAborted();
    if (!selectedModel.value) await loadModels();
    return runGenerateText({ signal, programmatic: true });
  },
});

nodeTools.register({
  name: "configureAndGenerateText",
  description: "一步设置文本生成模型（可选，未传沿用当前选中或首个可用模型）与提示词 prompt（可选）并立即生成文本保存到当前节点输出",
  parameters: z.strictObject({
    providerId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    prompt: z.string().optional(),
  }).refine(args => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  async execute(args, { signal }) {
    signal?.throwIfAborted();
    const configResult = await applyTextModelConfig(args, signal, true);
    if (args.prompt !== undefined && (args.prompt.trim().length > 0 || !prompt.value.trim())) {
      prompt.value = args.prompt;
      promptModel.value = args.prompt.split("\n").map(text => [{ type: "Write", text }]);
    }
    const generated = await runGenerateText({ signal, programmatic: true });
    return {
      ...generated,
      config: { ...configResult.config, prompt: prompt.value },
    };
  },
});
</script>

<style lang="scss" scoped>
.textEditor {
  height: min(560px, calc(100dvh - 144px));
  min-height: 0;
  .subtitleEditor {
    width: 100%; height: 100%; box-sizing: border-box; padding: 12px; resize: none;
    color: var(--el-text-color-primary); background: var(--el-bg-color); border: 1px solid var(--el-border-color);
    font: 14px/1.8 var(--el-font-family); font-variant-numeric: tabular-nums;
  }

  &.fullscreen {
    height: calc(100dvh - 112px);
  }
}

.textContent {
  min-height: 110px;

  &.resized {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;

    .textPreview {
      flex: 1;
      min-height: 0;
      max-height: none;
    }

    .editButton { flex-shrink: 0; }
  }

  &.empty {
    display: flex;
    align-items: center;
    justify-content: center;

    .editButton {
      margin: 0;
    }
  }

  .textPreview {
    min-height: 110px;
    max-height: 240px;
    overflow: auto;
    overflow-wrap: anywhere;
    user-select: none;
    .subtitlePreview { margin: 0; font: inherit; white-space: pre-wrap; font-variant-numeric: tabular-nums; }
  }

  .editButton {
    display: flex;
    margin-left: auto;
  }
}

.promptCard {
  .promptHeader {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }

  .promptFooter {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;

    .modelSelect {
      width: 190px;
      min-width: 0;

      &:deep(.el-select__wrapper) {
        gap: 6px;
        padding: 0;
        box-shadow: none;
        background: transparent;
      }
    }

    .promptActions {
      display: flex;
      align-items: center;
      gap: 12px;

      .toolButton {
        width: 28px;
        height: 28px;
        padding: 0;
      }

      .generationCount {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      .sendButton {
        width: 32px;
        height: 32px;
        margin: 0;
        padding: 0;
        --el-button-bg-color: var(--el-text-color-primary);
        --el-button-border-color: transparent;
        --el-button-text-color: var(--el-bg-color);
        --el-button-hover-bg-color: var(--el-text-color-regular);
        --el-button-hover-border-color: transparent;
        --el-button-hover-text-color: var(--el-bg-color);
      }
    }
  }
}
</style>
