import { useNode, useVueFlow } from "@vue-flow/core";
import { findNodeModel, getNodeModelKey, nodeTools, useNodeAi, useNodeToolsContext, z, type NodeMediaValue } from "@wauleflow/nodes-scaffold/runtime";
import { registerMediaToolboxNodeTools, type MediaToolDialogHandle } from "@wauleflow/node-shared/registerMediaToolboxNodeTools";
import { imageTools } from "./imageTools";
import { buildLightingPrompt, lightingPresets, readLightingSettings } from "./imageLighting";
import { buildMultiAnglePrompt, multiAnglePresets, readMultiAngleSettings } from "./imageMultiAngle";
import { useImageVariationNode } from "./useImageVariationNode";
import type { ProgrammaticAnnotationItem, ProgrammaticInpaintRegion } from "./components/imageEditor.vue";
import type { PanoramaMode } from "./imagePanorama";

interface GridSplitHandle {
  splitProgrammatic(options: { rows: number; columns: number; signal?: AbortSignal }): Promise<{
    nodeIds: string[];
    nodes: { nodeId: string; label: string; url: string; mimeType: string; row: number; column: number }[];
  }>;
}

interface PanoramaHandle {
  generateProgrammatic(options?: {
    mode?: PanoramaMode;
    providerId?: string;
    modelId?: string;
    size?: string;
    autoGenerate?: boolean;
    signal?: AbortSignal;
  }): Promise<{ nodeId: string; edgeId: string; mode: PanoramaMode; ratio: string; status: string }>;
}

interface ImageEditorHandle {
  inpaintProgrammatic(options: {
    prompt: string;
    regions: ProgrammaticInpaintRegion[];
    normalized?: boolean;
    providerId?: string;
    modelId?: string;
    size?: string;
    ratio?: string;
    autoGenerate?: boolean;
    signal?: AbortSignal;
  }): Promise<{ nodeId: string; edgeId: string; status: string }>;
  annotateProgrammatic(options: {
    items: ProgrammaticAnnotationItem[];
    normalized?: boolean;
    label?: string;
    signal?: AbortSignal;
  }): Promise<{ nodeId: string; edgeId: string; label: string; url: string; mimeType: string }>;
}

const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });

const inpaintRegionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rect"), x: z.number().finite(), y: z.number().finite(), width: z.number().positive().finite(), height: z.number().positive().finite() }),
  z.object({ type: z.literal("circle"), cx: z.number().finite(), cy: z.number().finite(), radius: z.number().positive().finite() }),
  z.object({ type: z.literal("polygon"), points: z.array(pointSchema).min(3).max(200) }),
  z.object({ type: z.literal("brush"), points: z.array(pointSchema).min(1).max(500), size: z.number().positive().finite().optional() }),
]);

const annotationItemSchema = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("rect"), x: z.number().finite(), y: z.number().finite(), width: z.number().positive().finite(), height: z.number().positive().finite(), color: z.string().max(32).optional(), lineWidth: z.number().positive().finite().optional() }),
  z.object({ tool: z.literal("rectangle"), x: z.number().finite(), y: z.number().finite(), width: z.number().positive().finite(), height: z.number().positive().finite(), color: z.string().max(32).optional(), lineWidth: z.number().positive().finite().optional() }),
  z.object({ tool: z.literal("circle"), cx: z.number().finite(), cy: z.number().finite(), radius: z.number().positive().finite(), color: z.string().max(32).optional(), lineWidth: z.number().positive().finite().optional() }),
  z.object({ tool: z.literal("line"), x1: z.number().finite(), y1: z.number().finite(), x2: z.number().finite(), y2: z.number().finite(), color: z.string().max(32).optional(), lineWidth: z.number().positive().finite().optional() }),
  z.object({ tool: z.literal("arrow"), x1: z.number().finite(), y1: z.number().finite(), x2: z.number().finite(), y2: z.number().finite(), color: z.string().max(32).optional(), lineWidth: z.number().positive().finite().optional() }),
  z.object({ tool: z.literal("brush"), points: z.array(pointSchema).min(1).max(500), color: z.string().max(32).optional(), lineWidth: z.number().positive().finite().optional() }),
  z.object({ tool: z.literal("text"), x: z.number().finite(), y: z.number().finite(), text: z.string().min(1).max(2000), color: z.string().max(32).optional(), fontSize: z.number().positive().finite().optional() }),
]);

export function registerImageNodeTools(options: {
  getSource: () => NodeMediaValue | undefined;
  getAspect: () => number;
  getDisabled: () => boolean;
  getGridSplit: () => GridSplitHandle | undefined;
  getPanorama: () => PanoramaHandle | undefined;
  getEditor: () => ImageEditorHandle | undefined;
  getToolDialog: () => MediaToolDialogHandle | undefined;
}) {
  const { id, node } = useNode();
  const { findNode, getEdges } = useVueFlow();
  const ai = useNodeAi();
  const getNodeTools = useNodeToolsContext();
  const createVariation = useImageVariationNode();

  async function resolveVariationModelConfig(input: { providerId?: string; modelId?: string; size?: string; ratio?: string; savedModel?: string; savedSize?: string; savedRatio?: string }, signal?: AbortSignal) {
    const models = (await ai.getMediaModels(signal)).filter(item => item.type === "image");
    signal?.throwIfAborted();
    const fallbackKey = input.savedModel || (typeof node.data.model === "string" ? node.data.model : "");
    const chosen = input.modelId
      ? findNodeModel(models, { providerId: input.providerId ?? "", modelId: input.modelId })
      : (findNodeModel(models, fallbackKey) ?? models[0]);
    if (input.modelId && !chosen) throw new Error("指定的图片模型不可用");
    if (!chosen) throw new Error("当前没有可用的图片模型，请先登录账号同步云端模型");
    const sizes = chosen.imageSizes?.length ? chosen.imageSizes : (chosen.supportsGridUpscale ? ["1K"] : ["2K"]);
    const ratios = chosen.imageRatios?.length ? chosen.imageRatios : ["16:9"];
    let size = input.size ?? input.savedSize ?? (typeof node.data.size === "string" ? node.data.size : "");
    if (!size || !sizes.includes(size)) size = sizes.toSorted((left, right) => (Number.parseFloat(left) || Infinity) - (Number.parseFloat(right) || Infinity))[0]!;
    let ratio = input.ratio ?? input.savedRatio ?? (typeof node.data.ratio === "string" ? node.data.ratio : "");
    if (!ratio || !ratios.includes(ratio)) {
      const aspect = options.getAspect();
      const numeric = ratios.map(value => ({ value, number: value.split(":").map(Number).reduce((width, height) => width / height) }))
        .filter(item => Number.isFinite(item.number) && item.number > 0);
      ratio = aspect > 0 && numeric.length
        ? numeric.sort((left, right) => Math.abs(Math.log(left.number / aspect)) - Math.abs(Math.log(right.number / aspect)))[0]!.value
        : ratios[0]!;
    }
    return { model: getNodeModelKey(chosen), size, ratio };
  }

  async function waitForValue<T>(read: () => T | undefined, signal: AbortSignal | undefined, timeoutMs = 5000): Promise<T | undefined> {
    const initial = read();
    if (initial !== undefined) return initial;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      await new Promise<void>(resolve => setTimeout(resolve, 40));
      const current = read();
      if (current !== undefined) return current;
    }
    return read();
  }

  async function waitForNodeTool(nodeId: string, toolName: string, signal?: AbortSignal) {
    const hasTool = () => {
      for (const _entry of getNodeTools().list([nodeId], [toolName])) return true;
      return false;
    };
    await waitForValue(() => (hasTool() ? true : undefined), signal, 2000);
  }

  async function triggerChildImageGeneration(nodeId: string, edgeId: string, signal?: AbortSignal) {
    const createdNode = findNode(nodeId);
    await waitForNodeTool(nodeId, "node:getConfig", signal);
    await getNodeTools().call({ nodeId, name: "node:getConfig", args: {} }, signal);
    if (!createdNode || findNode(nodeId) !== createdNode || !getEdges.value.some(edge => edge.id === edgeId && edge.source === id && edge.sourceHandle === "image" && edge.target === nodeId && edge.targetHandle === "in")) {
      throw new Error("新节点或原图连接已变化，请在新节点中检查后生成");
    }
    await waitForNodeTool(nodeId, "node:generateImage", signal);
    await getNodeTools().call({ nodeId, name: "node:generateImage", args: {} }, signal);
  }

  nodeTools.register({
    name: "splitGrid",
    description: "按指定行数与列数将当前图片无损切分为多个独立图片节点（1..10 行/列，总格数大于 1）",
    parameters: z.strictObject({
      rows: z.number().int().min(1).max(10),
      columns: z.number().int().min(1).max(10),
    }).refine(({ rows, columns }) => rows * columns > 1, "切分总格数必须大于 1"),
    async execute({ rows, columns }, { signal }) {
      const gridSplit = options.getGridSplit();
      if (!gridSplit) throw new Error("分格切图组件尚未就绪");
      if (options.getSource()) await waitForValue(() => options.getEditor(), signal);
      return gridSplit.splitProgrammatic({ rows, columns, signal });
    },
  });

  nodeTools.register({
    name: "generatePanorama",
    description: "基于当前图片创建 720° 球面全景图（sphere，2:1）或 360° 环绕图（cylinder，4:1）生成节点，默认自动启动生成",
    parameters: z.strictObject({
      mode: z.enum(["sphere", "cylinder"]).default("sphere"),
      providerId: z.string().min(1).optional(),
      modelId: z.string().min(1).optional(),
      size: z.string().min(1).optional(),
      autoGenerate: z.boolean().default(true),
    }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
    async execute(args, { signal }) {
      const panorama = options.getPanorama();
      if (!panorama) throw new Error("全景图组件尚未就绪");
      return panorama.generateProgrammatic({ ...args, signal });
    },
  });

  nodeTools.register({
    name: "adjustLighting",
    description: "调整当前图片的光照方向、强度、色温、轮廓光或应用光影预设（film/blue/portrait/neon/sunset/noir/golden/steel），在右侧创建打光图片生成节点并默认自动启动生成",
    parameters: z.strictObject({
      preset: z.enum(["film", "blue", "portrait", "neon", "sunset", "noir", "golden", "steel"]).optional(),
      azimuth: z.number().min(-180).max(180).optional(),
      elevation: z.number().min(-90).max(90).optional(),
      brightness: z.number().min(0).max(100).optional(),
      lightColor: z.string().regex(/^#[\da-f]{6}$/i).optional(),
      rimLight: z.boolean().optional(),
      rimAzimuth: z.number().min(-180).max(180).optional(),
      rimElevation: z.number().min(-90).max(90).optional(),
      rimBrightness: z.number().min(0).max(100).optional(),
      rimColor: z.string().regex(/^#[\da-f]{6}$/i).optional(),
      smartMode: z.boolean().optional(),
      smartDesc: z.string().max(1000).optional(),
      providerId: z.string().min(1).optional(),
      modelId: z.string().min(1).optional(),
      size: z.string().min(1).optional(),
      ratio: z.string().min(1).optional(),
      autoGenerate: z.boolean().default(true),
    }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
    async execute(args, { signal }) {
      signal?.throwIfAborted();
      if (options.getDisabled()) throw new Error("当前节点正在处理中，请稍后重试");
      if (!options.getSource()) throw new Error("当前节点没有可调整光线的图片");
      const presetObj = args.preset ? lightingPresets.find(item => item.id === args.preset) : undefined;
      const base = readLightingSettings(node.data.lighting);
      // ACT: 严格模型指定 preset 时常为未修改的数值/布尔字段填 0 / false 占位，避免归零预设角度、亮度或关闭预设轮廓光。
      const ignoreKeyZeroPlaceholder = Boolean(presetObj)
        && args.brightness === 0
        && (args.azimuth === undefined || args.azimuth === 0)
        && (args.elevation === undefined || args.elevation === 0);
      const ignoreRimZeroPlaceholder = Boolean(presetObj?.settings.rimLight)
        && (args.rimLight === false || args.rimLight === undefined)
        && (args.rimAzimuth === undefined || args.rimAzimuth === 0)
        && (args.rimElevation === undefined || args.rimElevation === 0)
        && (args.rimBrightness === undefined || args.rimBrightness === 0)
        && (args.rimAzimuth === 0 || args.rimElevation === 0 || args.rimBrightness === 0 || ignoreKeyZeroPlaceholder);
      const effectiveBrightness = presetObj && args.brightness === 0 ? undefined : args.brightness;
      const effectiveSmartMode = presetObj && args.smartMode === false && !(args.smartDesc?.trim()) ? undefined : args.smartMode;
      const merged = readLightingSettings({
        ...base,
        ...(presetObj ? { ...presetObj.settings, preset: presetObj.id } : {}),
        ...(!ignoreKeyZeroPlaceholder && args.azimuth !== undefined ? { azimuth: args.azimuth } : {}),
        ...(!ignoreKeyZeroPlaceholder && args.elevation !== undefined ? { elevation: args.elevation } : {}),
        ...(effectiveBrightness !== undefined ? { brightness: effectiveBrightness } : {}),
        ...(args.lightColor !== undefined ? { lightColor: args.lightColor } : {}),
        ...(!ignoreRimZeroPlaceholder && args.rimLight !== undefined ? { rimLight: args.rimLight } : {}),
        ...(!ignoreRimZeroPlaceholder && args.rimAzimuth !== undefined ? { rimAzimuth: args.rimAzimuth } : {}),
        ...(!ignoreRimZeroPlaceholder && args.rimElevation !== undefined ? { rimElevation: args.rimElevation } : {}),
        ...(!ignoreRimZeroPlaceholder && args.rimBrightness !== undefined ? { rimBrightness: args.rimBrightness } : {}),
        ...(args.rimColor !== undefined ? { rimColor: args.rimColor } : {}),
        ...(effectiveSmartMode !== undefined ? { smartMode: effectiveSmartMode } : {}),
        ...(args.smartDesc !== undefined && args.smartDesc.trim() ? { smartDesc: args.smartDesc, smartMode: effectiveSmartMode ?? true } : {}),
      });
      const resolved = await resolveVariationModelConfig({
        providerId: args.providerId,
        modelId: args.modelId,
        size: args.size,
        ratio: args.ratio,
        savedModel: merged.model,
        savedSize: merged.size,
        savedRatio: merged.ratio,
      }, signal);
      merged.model = resolved.model;
      merged.size = resolved.size;
      merged.ratio = resolved.ratio;
      node.data.lighting = merged;
      const { nodeId, edgeId } = await createVariation({
        label: "调整光线",
        prompt: buildLightingPrompt(merged),
        model: resolved.model,
        size: resolved.size,
        ratio: resolved.ratio,
      }, signal);
      if (args.autoGenerate) await triggerChildImageGeneration(nodeId, edgeId, signal);
      return { nodeId, edgeId, status: args.autoGenerate ? "generating" : "created", settings: merged };
    },
  });

  nodeTools.register({
    name: "changeAngle",
    description: "基于当前图片调整相机机位与拍摄视角（preset: front/back/leftFront/rightFront/left/right/leftBack/rightBack/high/low 或自定义 azimuth/elevation/distance/lens），创建新视角图片生成节点并默认自动启动生成",
    parameters: z.strictObject({
      preset: z.enum(["front", "back", "leftFront", "rightFront", "left", "right", "leftBack", "rightBack", "high", "low"]).optional(),
      azimuth: z.number().min(-180).max(180).optional(),
      elevation: z.number().min(-80).max(80).optional(),
      distance: z.number().min(2).max(10).optional(),
      lens: z.enum(["standard", "wide"]).optional(),
      viewMode: z.enum(["orbit", "camera"]).optional(),
      providerId: z.string().min(1).optional(),
      modelId: z.string().min(1).optional(),
      size: z.string().min(1).optional(),
      ratio: z.string().min(1).optional(),
      autoGenerate: z.boolean().default(true),
    }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
    async execute(args, { signal }) {
      signal?.throwIfAborted();
      if (options.getDisabled()) throw new Error("当前节点正在处理中，请稍后重试");
      if (!options.getSource()) throw new Error("当前节点没有可更换视角的图片");
      const presetObj = args.preset ? multiAnglePresets.find(item => item.id === args.preset) : undefined;
      const base = readMultiAngleSettings(node.data.multiAngle);
      // ACT: 严格模型选择非正面 preset 时常顺手为可选 azimuth/elevation 填占位 0，避免把预设视角覆盖回正面 (0, 0)。
      const ignorePresetZeroAngle = Boolean(presetObj && presetObj.id !== "front") && args.azimuth === 0 && args.elevation === 0;
      const merged = readMultiAngleSettings({
        ...base,
        ...(presetObj ? presetObj.settings : {}),
        ...(!ignorePresetZeroAngle && args.azimuth !== undefined ? { azimuth: args.azimuth } : {}),
        ...(!ignorePresetZeroAngle && args.elevation !== undefined ? { elevation: args.elevation } : {}),
        ...(args.distance !== undefined ? { distance: args.distance } : {}),
        ...(args.lens !== undefined ? { lens: args.lens } : {}),
        ...(args.viewMode !== undefined ? { viewMode: args.viewMode } : {}),
      });
      const resolved = await resolveVariationModelConfig({
        providerId: args.providerId,
        modelId: args.modelId,
        size: args.size,
        ratio: args.ratio,
        savedModel: merged.model,
        savedSize: merged.size,
        savedRatio: merged.ratio,
      }, signal);
      merged.model = resolved.model;
      merged.size = resolved.size;
      merged.ratio = resolved.ratio;
      node.data.multiAngle = merged;
      const { nodeId, edgeId } = await createVariation({
        label: "更换视角",
        prompt: buildMultiAnglePrompt(merged),
        model: resolved.model,
        size: resolved.size,
        ratio: resolved.ratio,
      }, signal);
      if (args.autoGenerate) await triggerChildImageGeneration(nodeId, edgeId, signal);
      return { nodeId, edgeId, status: args.autoGenerate ? "generating" : "created", settings: merged };
    },
  });

  nodeTools.register({
    name: "inpaintImage",
    description: "通过离屏区域/遮罩（支持 rect/circle/polygon/brush，坐标可用 0..1 归一化比例或像素值）创建局部重绘子节点并默认自动启动重绘生成",
    parameters: z.strictObject({
      prompt: z.string().trim().min(1).max(4000),
      regions: z.array(inpaintRegionSchema).min(1).max(32),
      normalized: z.boolean().optional(),
      providerId: z.string().min(1).optional(),
      modelId: z.string().min(1).optional(),
      size: z.string().min(1).optional(),
      ratio: z.string().min(1).optional(),
      autoGenerate: z.boolean().default(true),
    }).refine(args => args.providerId === undefined || args.modelId !== undefined, "指定 providerId 时必须同时提供 modelId"),
    async execute(args, { signal }) {
      const editor = options.getSource() ? await waitForValue(() => options.getEditor(), signal) : options.getEditor();
      if (!editor) throw new Error("图片尚未加载，请稍后重试");
      return editor.inpaintProgrammatic({ ...args, signal });
    },
  });

  nodeTools.register({
    name: "annotateImage",
    description: "在当前图片上进行离屏标注（矩形/圆形/直线/箭头/画笔/文字，支持 0..1 归一化比例或像素坐标），输出为右侧新图片节点",
    parameters: z.strictObject({
      items: z.array(annotationItemSchema).min(1).max(64),
      normalized: z.boolean().optional(),
      label: z.string().trim().max(80).optional(),
    }),
    async execute(args, { signal }) {
      const editor = options.getSource() ? await waitForValue(() => options.getEditor(), signal) : options.getEditor();
      if (!editor) throw new Error("图片尚未加载，请稍后重试");
      return editor.annotateProgrammatic({ ...args, signal });
    },
  });

  registerMediaToolboxNodeTools({
    tools: imageTools,
    getDialog: options.getToolDialog,
    getSource: options.getSource,
  });
}
