import { toValue, type MaybeRefOrGetter } from "vue";
import { translate } from "@wauleflow/i18n/vue";
import { nodeTools, z, type NodeMediaValue } from "@wauleflow/nodes-scaffold/runtime";
import type { MediaTool, MediaToolProgrammaticOptions, MediaToolProgrammaticResult } from "./mediaTools";

export interface MediaToolDialogHandle {
  runProgrammatic(tool: MediaTool, options?: MediaToolProgrammaticOptions): Promise<MediaToolProgrammaticResult>;
}

function serializeMediaTool(tool: MediaTool) {
  return {
    id: tool.id,
    label: translate(tool.label),
    group: translate(tool.group),
    ...(tool.actionLabel ? { actionLabel: translate(tool.actionLabel) } : {}),
    ...(tool.accept ? { accept: tool.accept, multiple: !!tool.multiple, attachmentsRequired: tool.attachmentsRequired !== false } : {}),
    ...(tool.attachmentLabel ? { attachmentLabel: translate(tool.attachmentLabel) } : {}),
    ...(tool.extraInput ? {
      extraInput: {
        accept: tool.extraInput.accept,
        multiple: !!tool.extraInput.multiple,
        ...(tool.extraInput.attachmentLabel ? { attachmentLabel: translate(tool.extraInput.attachmentLabel) } : {}),
      },
    } : {}),
    ...(tool.sourceMimeTypes?.length ? { sourceMimeTypes: [...tool.sourceMimeTypes] } : {}),
    fields: (tool.fields ?? []).map(field => ({
      key: field.key,
      label: translate(field.label),
      type: field.type,
      value: field.value,
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.max !== undefined ? { max: field.max } : {}),
      ...(field.step !== undefined ? { step: field.step } : {}),
      ...(field.options?.length ? { options: field.options.map(option => ({ value: option.value, label: translate(option.label) })) } : {}),
    })),
    presets: [...(tool.presets ?? []), ...(tool.menuPresets ?? [])].map(preset => ({
      label: translate(preset.label),
      values: { ...preset.values },
    })),
  };
}

export function registerMediaToolboxNodeTools(options: {
  tools: MaybeRefOrGetter<readonly MediaTool[]>;
  getDialog: () => MediaToolDialogHandle | undefined;
  getSource?: () => NodeMediaValue | undefined;
}) {
  function resolveTools() {
    const sourceMime = options.getSource?.()?.mimeType?.split(";")[0].trim().toLowerCase();
    return [...toValue(options.tools)].filter(tool =>
      !sourceMime || !tool.sourceMimeTypes?.length || tool.sourceMimeTypes.includes(sourceMime));
  }

  nodeTools.register({
    name: "listMediaTools",
    description: "列出当前节点可用的本地媒体处理工具及其参数、预设与附加输入要求，配合 runMediaTool 使用",
    parameters: z.object({
      group: z.string().trim().max(64).optional(),
      keyword: z.string().trim().max(64).optional(),
    }),
    execute({ group, keyword }) {
      const normalizedGroup = group?.toLowerCase();
      const normalizedKeyword = keyword?.toLowerCase();
      const items = resolveTools().map(serializeMediaTool).filter(item => {
        if (normalizedGroup && !item.group.toLowerCase().includes(normalizedGroup)) return false;
        if (normalizedKeyword && !item.id.toLowerCase().includes(normalizedKeyword)
          && !item.label.toLowerCase().includes(normalizedKeyword)
          && !item.group.toLowerCase().includes(normalizedKeyword)) return false;
        return true;
      });
      return { total: items.length, tools: items };
    },
  });

  nodeTools.register({
    name: "runMediaTool",
    description: "在当前节点运行指定 toolId 的本地媒体处理工具并在画布右侧生成结果节点，返回新节点 ID 与输出文件信息；可用工具与参数请先查 listMediaTools",
    parameters: z.object({
      toolId: z.string().trim().min(1).max(64),
      preset: z.string().trim().max(64).optional(),
      values: z.record(z.string().max(64), z.union([z.string().max(4000), z.number().finite()])).optional(),
      attachments: z.array(z.string().trim().max(512)).max(32).optional(),
      extraAttachments: z.array(z.string().trim().max(512)).max(16).optional(),
    }),
    async execute({ toolId, preset, values, attachments, extraAttachments }, { signal }) {
      const available = [...toValue(options.tools)];
      const tool = available.find(item => item.id === toolId);
      if (!tool) {
        const ids = available.slice(0, 20).map(item => item.id).join(", ");
        throw new Error(`未找到媒体工具 ${toolId}，可用 toolId 示例：${ids}`);
      }
      const dialog = options.getDialog();
      if (!dialog) throw new Error("媒体工具面板尚未就绪，请稍后重试");
      const allPresets = [...(tool.presets ?? []), ...(tool.menuPresets ?? [])];
      let presetValues: Record<string, string | number> = {};
      if (preset) {
        const matched = allPresets.find(item => item.label === preset || translate(item.label) === preset);
        if (!matched) {
          throw new Error(`工具 ${toolId} 不存在预设「${preset}」，可用预设：${allPresets.map(item => translate(item.label)).join("、") || "无"}`);
        }
        presetValues = matched.values;
      }
      // 过滤严格模型填入的空字符串占位附件路径（如 [""]），以及为数字/枚举字段填入的空串占位。
      const fieldMap = new Map((tool.fields ?? []).map(field => [field.key, field]));
      const cleanedAttachments = attachments?.filter(item => item.length > 0);
      const cleanedExtraAttachments = extraAttachments?.filter(item => item.length > 0);
      const cleanedValues = values ? Object.fromEntries(Object.entries(values).filter(([key, entry]) => {
        if (entry !== "") return true;
        const field = fieldMap.get(key);
        if (!field) return false;
        if (field.type === "number") return false;
        if (field.type === "select" && !field.options?.some(option => option.value === "")) return false;
        return true;
      })) : undefined;
      const result = await dialog.runProgrammatic(tool, {
        values: { ...presetValues, ...cleanedValues },
        attachments: cleanedAttachments?.length ? cleanedAttachments : undefined,
        extraAttachments: cleanedExtraAttachments?.length ? cleanedExtraAttachments : undefined,
        signal,
      });
      return { toolId: tool.id, label: translate(tool.label), ...result };
    },
  });
}
