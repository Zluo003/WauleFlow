import { randomUUID } from "node:crypto";
import { rmdir } from "@wauleflow/file";
import { z } from "zod";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ProviderTaskData } from "@wauleflow/providers";
import { nodeToolPermissionsSchema } from "@wauleflow/tool-canvas/runtime";
import { t } from "@/lib/i18n";
import { sanitizeToolArguments } from "@/agent/tools/sanitizeToolArguments";
import conf from "@/utils/conf";
import { listAiModels } from "@/utils/ai";
import { fetchCloudJson, getValidAccessToken } from "@/utils/auth";
import { processWorkspaceAudio } from "@/utils/localModel/audio/separation";
import { processWorkspaceImage } from "@/utils/localModel/image/upscale";
import { processWorkspaceVideo } from "@/utils/localModel/video/processing";
import { generateMedia, getMediaPrice, listMediaModels } from "@/utils/media/generation";
import { audioGenerationSchema, audioPriceSchema, imageGenerationSchema, imagePriceSchema, videoGenerationSchema } from "@/utils/media/schemas";
import { cancel as cancelMediaTasks, start as startMediaTask, status as getMediaTasksStatus } from "@/utils/media/tasks";
import { uploadFileToOss } from "@/utils/storage/ossDirect";
import { mkdirWorkspaceDirectory, resolveWorkspacePath } from "@/utils/workspace/files";

const mediaRefImage = z.strictObject({ path: z.string().min(1).max(2048), mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) });
const mediaRefVideo = z.strictObject({ path: z.string().min(1).max(2048), mimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/i) });
const mediaRefAudio = z.strictObject({ path: z.string().min(1).max(2048), mimeType: z.string().regex(/^audio\/[a-z0-9.+-]+$/i) });
const mediaReferenceOrder = z.array(z.union([
  z.strictObject({ type: z.enum(["image", "video", "audio"]), index: z.number().int().min(0).max(63) }),
  z.strictObject({ type: z.enum(["firstFrame", "lastFrame", "text"]) }),
])).max(256);

const mediaRequestBaseFields = {
  mediaType: z.enum(["image", "video", "audio"]).describe("媒体类型：image、video 或 audio"),
  providerId: z.string().regex(/^[a-z][a-zA-Z0-9]{0,95}$/).describe("模型所属 providerId，来自 listModels"),
  modelId: z.string().trim().min(1).max(256).describe("模型 ID，来自 listModels"),
  prompt: z.string().trim().max(100000).optional().describe("生成提示词（midjourney-v9 首轮 --* 参数自动过滤、二阶段选图 4K 放大允许留空；suno-v6/suno-v6.1 灵感模式为音乐描述≤3000字，自定义歌曲模式为歌词≤5000字，自定义纯音乐 custom=true 且 instrumental=true 时可留空，也支持选填 [Intro]/[Build]/[Climax]/[Outro] 等结构指令≤5000字并原样透传）"),
  ratio: z.string().optional().describe("画面比例，例如 16:9、9:16、1:1、adaptive（muse-image-2.0 支持 7 种常用比例且不含 21:9；当视频模型 frameModeOmitsRatio 为 true 如 muse-video-2.0 且传入首尾帧时无需传递，发往网关时自动省略）"),
  size: z.string().trim().min(1).max(64).optional().describe("图片尺寸档位（如 1K/2K/4K 或具体宽高，依模型而定；midjourney-v9 首轮为 1K 四宫格，muse-image-2.0 仅支持 2K）"),
  resolution: z.string().trim().min(1).max(64).optional().describe("视频分辨率（如 480p/720p/1080p/4k，具体支持档位以 listModels 返回的 durationResolutionMap 为准）"),
  duration: z.number().finite().positive().max(3600).optional().describe("视频时长（秒），具体支持范围以 listModels 返回的 durationResolutionMap 为准（如 muse-video-2.0 支持 4～30 秒整数）"),
  generateAudio: z.boolean().optional().describe("视频生成是否同步生成音频（依模型能力而定）"),
  mode: z.union([z.string(), z.array(z.string()).min(1).max(3)]).optional().describe("视频参考模式"),
  images: z.array(mediaRefImage).max(64).optional().describe("工作区参考图数组（图片生成、视频生成及音频 seed-audio-1.5 多模态配音均支持；muse-video-2.0 最多 20 张且与首尾帧互斥；seed-audio-1.5 最多 1 张且与音视频互斥）"),
  videos: z.array(mediaRefVideo).max(64).optional().describe("工作区参考视频数组（视频生成及音频 seed-audio-1.5 多模态视频配音均支持；muse-video-2.0 最多 5 段且与首尾帧互斥；seed-audio-1.5 最多 1 条且与参考图互斥）"),
  audios: z.array(mediaRefAudio).max(64).optional().describe("工作区参考音频数组（视频生成及音频 seed-audio-1.5 多模态配音/音色设计均支持；muse-video-2.0 最多 5 段且与首尾帧互斥；seed-audio-1.5 最多 6 条且与参考图互斥）"),
  firstFrame: mediaRefImage.optional().describe("视频首帧参考图（muse-video-2.0 传入首尾帧时与参考素材互斥，且自动省略 ratio）"),
  lastFrame: mediaRefImage.optional().describe("视频尾帧参考图（使用尾帧须同时传入首帧；muse-video-2.0 传入首尾帧时与参考素材互斥，且自动省略 ratio）"),
  referenceOrder: mediaReferenceOrder.optional().describe("提示词引用标记与素材的对应顺序"),
  voice: z.string().trim().min(1).max(256).optional().describe("音频音色 ID（可从 listModels(kind='audio') 的 voices[].voice 选取；seed-audio-1.5 的 text-reading 必填，omni-dubbing 可选）"),
  speed: z.number().finite().positive().optional().describe("音频语速"),
  volume: z.number().finite().optional().describe("音频音量"),
  pitch: z.number().finite().optional().describe("音频音调"),
  language: z.string().trim().min(1).max(64).optional().describe("音频语种"),
  format: z.string().trim().min(1).max(64).optional().describe("音频输出格式"),
  sampleRate: z.number().int().positive().optional().describe("音频采样率"),
  other: z.record(z.string(), z.json()).optional().describe("模型扩展参数（midjourney-v9 选图放大：{ action: 'upscale', source_task_id, upscale_index: 1..4 }；seed-audio-1.5：scenario / voiceDesign；suno-v6/suno-v6.1：{ custom?, instrumental?, style?, title?, negative_tags?, vocal_gender?: 'Male'|'Female', duration?: 10..360 }，仅支持 V6/V6.1，不传 max_mode/persona_id/custom_model_id）"),
};

const listModelsSchema = z.strictObject({
  kind: z.enum(["all", "text", "media", "image", "video", "audio"]).default("all").describe("查询的模型类别，默认 all"),
  fresh: z.boolean().default(false).describe("是否强制跳过缓存向云端刷新模型目录"),
});

const mediaPriceSchema = z.strictObject({
  ...mediaRequestBaseFields,
  videoDurations: z.array(z.number().finite().positive().max(3600)).max(64).optional().describe("参考视频时长列表（秒），与 videos 一一对应"),
  fresh: z.boolean().default(false).describe("是否强制刷新云端报价"),
});

const generateMediaSchema = z.strictObject({
  ...mediaRequestBaseFields,
  outputDirectory: z.string().min(1).max(2048).optional().describe("工作区内输出目录相对路径，默认 assets/generated"),
  async: z.boolean().default(false).describe("设为 true 时启动持久化异步任务并立即返回 taskId，随后通过 mediaTask 查询进度或取消"),
  taskId: z.uuid().optional().describe("可选自定义任务 UUID；提供后以异步任务模式启动"),
});

const mediaTaskSchema = z.strictObject({
  action: z.enum(["status", "cancel"]).describe("status 查询/恢复任务状态；cancel 取消任务"),
  taskIds: z.array(z.uuid()).min(1).max(100).describe("要查询或取消的任务 UUID 列表"),
  resume: z.boolean().default(false).describe("仅 status 时有效：是否自动恢复因重启中断的任务"),
});

const transcribeAudioSchema = z.strictObject({
  path: z.string().min(1).max(2048).describe("工作区音频文件相对路径"),
  mimeType: z.string().max(128).optional().describe("音频 MIME 类型，默认 audio/mpeg"),
  model: z.string().trim().min(1).max(256).optional().describe("可选指定转写模型"),
  language: z.string().max(64).optional().describe("可选语言提示（如 zh、en）"),
  prompt: z.string().max(4000).optional().describe("可选词表或上下文提示词"),
  responseFormat: z.enum(["json", "text", "srt", "vtt", "verbose_json"]).optional().describe("输出格式，默认由服务端决定"),
});

const percentAreaFields = {
  x: z.number().min(0).lt(100),
  y: z.number().min(0).lt(100),
  width: z.number().min(0.01).max(100),
  height: z.number().min(0.01).max(100),
};
const localImageOptionsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("upscale"), scale: z.union([z.literal(2), z.literal(3), z.literal(4)]) }),
  z.strictObject({ operation: z.literal("normalMap"), convention: z.enum(["openGl", "directX"]), strength: z.number().min(0.1).max(2) }),
  z.strictObject({ operation: z.literal("lineArt"), ink: z.enum(["black", "white"]) }),
  z.strictObject({ operation: z.literal("animeMask"), part: z.int().min(0).max(6) }),
  z.strictObject({ operation: z.literal("handPose") }),
]);
const localVideoOptionsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("portraitMatting"), outputMode: z.enum(["transparent", "mask"]) }),
  z.strictObject({ operation: z.literal("restoreSubtitles"), ...percentAreaFields }),
  z.strictObject({ operation: z.literal("readSubtitles"), ...percentAreaFields }),
  z.strictObject({ operation: z.literal("trackTarget"), ...percentAreaFields }),
  z.strictObject({ operation: z.literal("repairBadFrame"), time: z.number().min(0).max(86400) }),
  z.strictObject({ operation: z.literal("upscale"), scale: z.union([z.literal(2), z.literal(3), z.literal(4)]) }),
  z.strictObject({ operation: z.literal("interpolate"), factor: z.union([z.literal(2), z.literal(4)]) }),
  z.strictObject({ operation: z.literal("reframe"), aspect: z.enum(["portrait", "square", "fourFive"]), smooth: z.int().min(0).max(100) }),
  z.strictObject({ operation: z.literal("blurBackground"), radius: z.int().min(2).max(48) }),
]);
const localAudioPcmSchema = z.strictObject({
  sampleRate: z.int().min(1).max(384000),
  channels: z.int().min(1).max(32),
  format: z.enum(["u8", "s16le", "s24le", "s32le", "f32le", "s16be", "s24be", "s32be", "f32be"]),
}).optional();
const localAudioOptionsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("separateVocals"), pcm: localAudioPcmSchema }),
  z.strictObject({ operation: z.literal("denoiseSpeech"), pcm: localAudioPcmSchema }),
  z.strictObject({ operation: z.literal("tightenSpeech"), pauseMs: z.int().min(200).max(2500), pcm: localAudioPcmSchema }),
  z.strictObject({ operation: z.literal("transcribe"), language: z.enum(["auto", "zh", "en", "ja", "ko"]), pcm: localAudioPcmSchema }),
]);
// 顶层采用 object schema 以满足各语言模型工具调用协议；运行时仍用 discriminatedUnion 严格匹配 mediaType 与 options。
const processLocalMediaToolSchema = z.strictObject({
  mediaType: z.enum(["image", "video", "audio"]).describe("媒体类型：image、video 或 audio"),
  source: z.string().min(1).max(2048).describe("工作区源媒体文件相对路径"),
  options: z.union([localImageOptionsSchema, localVideoOptionsSchema, localAudioOptionsSchema]).describe("对应媒体类型的本地处理参数"),
});
const processLocalMediaSchema = z.discriminatedUnion("mediaType", [
  z.strictObject({ mediaType: z.literal("image"), source: z.string().min(1).max(2048), options: localImageOptionsSchema }),
  z.strictObject({ mediaType: z.literal("video"), source: z.string().min(1).max(2048), options: localVideoOptionsSchema }),
  z.strictObject({ mediaType: z.literal("audio"), source: z.string().min(1).max(2048), options: localAudioOptionsSchema }),
]);

const placeholderTextPattern = /^(?:\/+|-+|none|null|nil|undefined|n\/a|na|empty|无|空|\(none\)|<none>)$/i;
const zeroUuid = "00000000-0000-0000-0000-000000000000";
const mediaAllowedTargetKeys: Record<"image" | "video" | "audio", Set<string>> = {
  image: new Set(Object.keys((z.toJSONSchema(imageGenerationSchema, { io: "input", target: "draft-07" }) as { properties?: Record<string, unknown> }).properties ?? {})),
  video: new Set(Object.keys((z.toJSONSchema(videoGenerationSchema, { io: "input", target: "draft-07" }) as { properties?: Record<string, unknown> }).properties ?? {})),
  audio: new Set(Object.keys((z.toJSONSchema(audioGenerationSchema, { io: "input", target: "draft-07" }) as { properties?: Record<string, unknown> }).properties ?? {})),
};
const mediaTopWrapperKeys = new Set(["mediaType", "outputDirectory", "async", "taskId", "videoDurations", "fresh"]);
const localOperationAllowedKeys = {
  image: new Map<string, Set<string>>(localImageOptionsSchema.options.map(option => [option.shape.operation.value, new Set(Object.keys(option.shape))])),
  video: new Map<string, Set<string>>(localVideoOptionsSchema.options.map(option => [option.shape.operation.value, new Set(Object.keys(option.shape))])),
  audio: new Map<string, Set<string>>(localAudioOptionsSchema.options.map(option => [option.shape.operation.value, new Set(Object.keys(option.shape))])),
} as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlaceholderString(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return !trimmed || placeholderTextPattern.test(trimmed);
}

function isEmptyCrossMediaPlaceholder(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === 0) return true;
  if (typeof value === "string") return isPlaceholderString(value);
  if (Array.isArray(value)) return value.every(isEmptyCrossMediaPlaceholder);
  if (isPlainObject(value)) return Object.values(value).every(isEmptyCrossMediaPlaceholder);
  return false;
}

function parseJsonValueIfNeeded(value: unknown, kind: "object" | "array"): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if ((kind === "object" && (!trimmed.startsWith("{") || !trimmed.endsWith("}")))
    || (kind === "array" && (!trimmed.startsWith("[") || !trimmed.endsWith("]")))) {
    return value;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (kind === "object" ? isPlainObject(parsed) : Array.isArray(parsed)) return parsed;
  } catch { /* 非法 JSON 原样交给校验报错 */ }
  return value;
}

function cleanMediaRefItem(item: unknown): unknown {
  if (item === undefined || item === null || isPlaceholderString(item)) return undefined;
  if (!isPlainObject(item)) return item;
  if ((item.path === undefined || item.path === null || isPlaceholderString(item.path))
    && (item.mimeType === undefined || item.mimeType === null || isPlaceholderString(item.mimeType))) {
    return undefined;
  }
  return item;
}

function cleanReferenceOrderItem(item: unknown): unknown {
  if (!isPlainObject(item)) return item;
  const type = typeof item.type === "string" ? item.type.trim() : "";
  if (type === "firstFrame" || type === "lastFrame" || type === "text") {
    const next: Record<string, unknown> = { ...item, type };
    if (next.index === 0 || next.index === null || isPlaceholderString(next.index)) delete next.index;
    return next;
  }
  return item;
}

function prepareMediaToolArguments(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const next: Record<string, unknown> = { ...raw };
  const mediaType = next.mediaType === "image" || next.mediaType === "video" || next.mediaType === "audio" ? next.mediaType : undefined;

  if (next.taskId !== undefined) {
    if (next.taskId === null || isPlaceholderString(next.taskId)
      || (typeof next.taskId === "string" && next.taskId.trim().toLowerCase() === zeroUuid)) {
      delete next.taskId;
    }
  }
  for (const key of ["ratio", "size", "resolution", "voice", "language", "format", "outputDirectory"] as const) {
    if (key in next && (next[key] === null || isPlaceholderString(next[key]))) delete next[key];
  }
  if ("other" in next) {
    const parsedOther = parseJsonValueIfNeeded(next.other, "object");
    if (parsedOther === null || isPlaceholderString(parsedOther) || (isPlainObject(parsedOther) && Object.keys(parsedOther).length === 0)) {
      delete next.other;
    } else {
      next.other = parsedOther;
    }
  }
  if ("mode" in next) {
    const parsedMode = parseJsonValueIfNeeded(next.mode, "array");
    if (parsedMode === null || isPlaceholderString(parsedMode)) {
      delete next.mode;
    } else if (Array.isArray(parsedMode)) {
      const cleanedMode = parsedMode
        .map(item => (typeof item === "string" ? item.trim() : item))
        .filter(item => item !== null && item !== undefined && !isPlaceholderString(item));
      if (cleanedMode.length) next.mode = cleanedMode;
      else delete next.mode;
    } else {
      next.mode = parsedMode;
    }
  }
  for (const key of ["firstFrame", "lastFrame"] as const) {
    if (key in next) {
      const parsedFrame = parseJsonValueIfNeeded(next[key], "object");
      const cleanedFrame = cleanMediaRefItem(parsedFrame);
      if (cleanedFrame === undefined || cleanedFrame === null || isPlaceholderString(cleanedFrame)) delete next[key];
      else next[key] = cleanedFrame;
    }
  }
  for (const key of ["images", "videos", "audios"] as const) {
    if (key in next) {
      const parsedList = parseJsonValueIfNeeded(next[key], "array");
      if (parsedList === null || isPlaceholderString(parsedList)) {
        delete next[key];
      } else if (Array.isArray(parsedList)) {
        const cleanedList = parsedList.map(cleanMediaRefItem).filter(item => item !== undefined);
        if (cleanedList.length) next[key] = cleanedList;
        else delete next[key];
      } else {
        next[key] = parsedList;
      }
    }
  }
  if ("referenceOrder" in next) {
    const parsedOrder = parseJsonValueIfNeeded(next.referenceOrder, "array");
    if (parsedOrder === null || isPlaceholderString(parsedOrder)) {
      delete next.referenceOrder;
    } else if (Array.isArray(parsedOrder)) {
      const cleanedOrder = parsedOrder.map(cleanReferenceOrderItem);
      if (cleanedOrder.length) next.referenceOrder = cleanedOrder;
      else delete next.referenceOrder;
    } else {
      next.referenceOrder = parsedOrder;
    }
  }
  if (mediaType) {
    const allowedKeys = mediaAllowedTargetKeys[mediaType];
    for (const [key, value] of Object.entries(next)) {
      if (!allowedKeys.has(key) && !mediaTopWrapperKeys.has(key) && isEmptyCrossMediaPlaceholder(value)) {
        delete next[key];
      }
    }
  }
  return next;
}

function prepareMediaTaskArguments(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const next: Record<string, unknown> = { ...raw };
  if (typeof next.taskIds === "string") {
    const parsed = parseJsonValueIfNeeded(next.taskIds, "array");
    if (Array.isArray(parsed)) next.taskIds = parsed;
    else if (next.taskIds.trim()) next.taskIds = [next.taskIds.trim()];
  }
  return next;
}

function prepareTranscribeAudioArguments(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const next: Record<string, unknown> = { ...raw };
  for (const key of ["mimeType", "model", "language", "prompt", "responseFormat"] as const) {
    if (key in next && (next[key] === null || isPlaceholderString(next[key]))) delete next[key];
  }
  return next;
}

function prepareLocalMediaArguments(raw: unknown): unknown {
  if (!isPlainObject(raw)) return raw;
  const next: Record<string, unknown> = { ...raw };
  const optionsValue = parseJsonValueIfNeeded(next.options, "object");
  if (isPlainObject(optionsValue)) {
    const mediaType = next.mediaType === "image" || next.mediaType === "video" || next.mediaType === "audio" ? next.mediaType : undefined;
    const operation = typeof optionsValue.operation === "string" ? optionsValue.operation.trim() : "";
    const allowedKeys = mediaType ? localOperationAllowedKeys[mediaType].get(operation) : undefined;
    if (allowedKeys) {
      const cleanedOptions: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(optionsValue)) {
        if (key === "operation") {
          cleanedOptions[key] = operation;
          continue;
        }
        if (!allowedKeys.has(key) && isEmptyCrossMediaPlaceholder(value)) continue;
        if (key === "pcm" && isEmptyCrossMediaPlaceholder(value)) continue;
        cleanedOptions[key] = value;
      }
      next.options = cleanedOptions;
    } else {
      next.options = optionsValue;
    }
  }
  return next;
}

function formatMediaZodError(toolName: string, error: z.ZodError): string {
  const issues = error.issues.slice(0, 6).map(issue => {
    const path = issue.path.length ? issue.path.join(".") : "参数";
    switch (issue.code) {
      case "custom": return `${path}：${issue.message}`;
      case "unrecognized_keys": return `${path} 包含不支持的字段：${issue.keys.join("、")}`;
      case "invalid_type": return `${path} 类型无效（应为 ${issue.expected}）`;
      case "invalid_value": return `${path} 只能取 ${issue.values.map(value => JSON.stringify(value)).join(" / ")}`;
      case "too_small": return issue.origin === "string" ? `${path} 不能为空` : issue.origin === "array" ? `${path} 至少 ${issue.minimum} 项` : `${path} 不能小于 ${issue.minimum}`;
      case "too_big": return issue.origin === "string" ? `${path} 长度不能超过 ${issue.maximum}` : issue.origin === "array" ? `${path} 最多 ${issue.maximum} 项` : `${path} 不能超过 ${issue.maximum}`;
      default: return `${path}：${issue.message}`;
    }
  });
  return `${toolName} 参数不符合要求：${issues.join("；")}${error.issues.length > 6 ? " 等" : ""}`;
}

function parseMediaInput<Schema extends z.ZodType>(toolName: string, schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(formatMediaZodError(toolName, parsed.error));
}

function prepareMediaRequest(rawRequest: Record<string, unknown>, targetSchema: z.ZodType) {
  const jsonSchema = z.toJSONSchema(targetSchema, { io: "input", target: "draft-07" }) as { properties?: Record<string, unknown> };
  const allowedKeys = new Set(Object.keys(jsonSchema.properties ?? {}));
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawRequest)) {
    if (!allowedKeys.has(key)) {
      if (isEmptyCrossMediaPlaceholder(value)) continue;
      // 非空实质跨媒体参数必须保留，交由严格 schema 明确拒绝。
      cleaned[key] = value;
      continue;
    }
    if (key !== "prompt") {
      if (value === undefined || value === null) continue;
      if (typeof value === "string" && isPlaceholderString(value)) continue;
      if (Array.isArray(value)) {
        const filtered = key === "mode" ? value.filter(item => !isPlaceholderString(item)) : value;
        if (filtered.length === 0) continue;
        cleaned[key] = filtered;
        continue;
      }
      if (isPlainObject(value) && Object.keys(value).length === 0) continue;
    }
    cleaned[key] = value;
  }
  if (cleaned.prompt === undefined) cleaned.prompt = "";
  return sanitizeToolArguments(cleaned, jsonSchema);
}

export type SharedMediaToolContext = {
  resolveDirectory: (required: boolean) => Promise<string | undefined>;
  signal: AbortSignal;
  checkGenerationPermission?: (mediaType: "image" | "video" | "audio") => void;
};

export type SharedMediaToolSpec = {
  name: string;
  label: string;
  description: string;
  promptSnippet: string;
  promptGuidelines?: string[];
  schema: z.ZodType;
  mcpSchema?: z.ZodType;
  prepareArguments?: (input: unknown) => unknown;
  executionMode: "parallel" | "sequential";
  execute: (input: unknown, context: SharedMediaToolContext) => Promise<unknown>;
};

export const sharedMediaToolSpecs: readonly SharedMediaToolSpec[] = [
  {
    name: "listModels",
    label: "查询可用模型",
    description: "查询 WauleFlow 当前登录账号在云端网关下可用的语言/文本模型（供 runAgent）与图片/视频/音频媒体模型（供 generateMedia/getMediaPrice 及画布生成节点），返回 providerId、modelId、支持的比例/分辨率/时长、supportsGridUpscale（如 midjourney-v9）、muse-image-2.0、frameModeOmitsRatio、音频能力（suno-v6/suno-v6.1 的 supportsMusicGeneration/musicLimits；seed-audio-1.5 的 scenarios/supportsVoiceDesign/scenarioLimits/voices）及价格摘要。无需工作区或前端页面。",
    promptSnippet: "查询当前可用的云端文本、图片、视频与音频模型、规格限制与价格摘要。",
    schema: listModelsSchema,
    executionMode: "parallel",
    async execute(input) {
      const { kind, fresh } = parseMediaInput("listModels", listModelsSchema, input);
      const wantText = kind === "all" || kind === "text";
      const wantMedia = kind !== "text";
      const [textModels, allMedia] = await Promise.all([
        wantText ? listAiModels({ fresh }) : Promise.resolve(undefined),
        wantMedia ? listMediaModels({ fresh }) : Promise.resolve(undefined),
      ]);
      const mediaModels = allMedia && (kind === "image" || kind === "video" || kind === "audio")
        ? allMedia.filter(model => model.type === kind)
        : allMedia;
      return {
        ...(textModels !== undefined ? { textModels } : {}),
        ...(mediaModels !== undefined ? { mediaModels } : {}),
      };
    },
  },
  {
    name: "getMediaPrice",
    label: "查询媒体生成报价",
    description: "按图片、视频或音频模型及参数向云端网关查询预估生成费用（支持 midjourney-v9 首轮四宫格与二阶段 other: { action: 'upscale', source_task_id, upscale_index } 4K 放大询价，以及 suno-v6/suno-v6.1 音乐生成按次询价）。若参数包含工作区参考素材（images/videos/audios/firstFrame/lastFrame），须提供工作区目录或打开项目；纯文本或放大询价无需工作区。",
    promptSnippet: "按图片、视频或音频模型及参数查询云端预估生成费用。",
    schema: mediaPriceSchema,
    prepareArguments: prepareMediaToolArguments,
    executionMode: "parallel",
    async execute(input, { resolveDirectory, signal }) {
      const { mediaType, fresh, videoDurations, ...rawRequest } = parseMediaInput("getMediaPrice", mediaPriceSchema, prepareMediaToolArguments(input));
      const schema = mediaType === "image"
        ? imagePriceSchema
        : mediaType === "audio"
          ? audioPriceSchema
          : videoGenerationSchema.extend({ prompt: z.string().trim().max(100000) });
      const parsed = parseMediaInput("getMediaPrice", schema, prepareMediaRequest(rawRequest, schema));
      const hasWorkspaceRefs = Boolean(
        ("images" in parsed && parsed.images?.length)
        || ("videos" in parsed && parsed.videos?.length)
        || ("audios" in parsed && parsed.audios?.length)
        || ("firstFrame" in parsed && parsed.firstFrame)
        || ("lastFrame" in parsed && parsed.lastFrame),
      );
      const directory = await resolveDirectory(hasWorkspaceRefs);
      return getMediaPrice(directory, mediaType, parsed, signal, fresh, videoDurations?.length ? videoDurations : undefined);
    },
  },
  {
    name: "generateMedia",
    label: "直接生成媒体",
    description: "直接通过 WauleFlow 云端网关生成图片、视频或音频并保存到工作区（默认 assets/generated），无需打开画布界面。先用 listModels 查询有效 providerId/modelId 与规格：含 midjourney-v9（首轮 1K 四宫格，同步返回 remoteTaskId 与 midjourney；二阶段 4K 放大传 other: { action: 'upscale', source_task_id, upscale_index: 1..4 }）、muse-image-2.0（仅 2K、7 种比例不含 21:9）、muse-video-2.0（仅 720p、4～30s）、seedance-2.6-flash（含 480p 档位）、kling-4.5-preview（1080p 正片或 draft=true 480p 样片→1080p 转正、4～45s、支持文生、首/首尾帧与 1–9 张多图参考且与首尾帧互斥，不支持音视频参考，提示词可用 {{ref 1}} 或 @图片1 指代）、kling-4.5-preview-eco（480p/1080p、4～45s、仅文生与首/首尾帧，不支持多图/音视频参考与样片转正）、happywan-eco（HappyWan 特价，480p/720p/1080p、4～45s、能力对齐官方 HappyWan 支持首尾帧与多模态参考）、happywan-prime-eco（HappyWan Prime 特价，480p/720p/1080p、4～45s、能力对齐官方 HappyWan Prime 支持首尾帧与多模态参考）、seedance-2.6-eco（Seedance 2.6 特价，720p/1080p/4K、4～30s、能力对齐官方 Seedance 2.6）、seedance-2.6-flash-eco（Seedance 2.6 Flash 特价，480p/720p/1080p、4～30s、能力对齐官方 Seedance 2.6 Flash）、magi-2.5-eco（Magi-2.5 特价，仅 1080p、4～30s、原声人脸与 50 图/10 视频/10 音频参考）、seed-audio-1.5（text-reading 必填 voice 且 ≤300 字；omni-dubbing 多模态配音与音色设计 ≤10,000 字），以及 suno-v6/suno-v6.1（音乐与歌曲生成，按次计费，不传参考图/音/视频：灵感模式 custom=false 填 prompt≤3000 字配 instrumental；自定义模式 custom=true 必填 style≤1000 字、可选 title≤80/negative_tags≤1000/duration 10–360，非纯音乐必填歌词 prompt≤5000 字并可选 vocal_gender，自定义纯音乐 instrumental=true 允许空 prompt 也支持选填结构指令 prompt≤5000 字并原样透传，单次按实际返回多首曲目并透出脱敏 music.tracks）。支持同步等待或传 async: true / taskId 启动持久化异步任务（由 mediaTask 查询或取消）。",
    promptSnippet: "直接调用云端网关生成图片、视频或音频并保存到工作区（画布制作时仍默认通过画布节点呈现）。",
    promptGuidelines: [
      "选择或核对可用模型及规格/报价时，优先使用 listModels 与 getMediaPrice 获取最新真实数据，不凭记忆硬编码模型能力。",
      "在画布中制作作品时默认通过画布生成节点呈现结果；仅当用户要求直接生成到工作区、当前无画布或批量离线处理时，才直接使用 generateMedia / processLocalMedia / transcribeAudio。",
    ],
    schema: generateMediaSchema,
    prepareArguments: prepareMediaToolArguments,
    executionMode: "parallel",
    async execute(input, { resolveDirectory, signal, checkGenerationPermission }) {
      const { mediaType, async: isAsync, taskId: providedTaskId, ...rawRequest } = parseMediaInput("generateMedia", generateMediaSchema, prepareMediaToolArguments(input));
      checkGenerationPermission?.(mediaType);
      const schema = mediaType === "image" ? imageGenerationSchema : mediaType === "video" ? videoGenerationSchema : audioGenerationSchema;
      const parsed = parseMediaInput("generateMedia", schema, prepareMediaRequest(rawRequest, schema));
      const directory = await resolveDirectory(true);
      if (isAsync || providedTaskId) {
        const taskId = providedTaskId ?? randomUUID();
        await startMediaTask(directory!, taskId, mediaType, parsed);
        return { taskId, mediaType, state: "running" };
      }
      let providerData: ProviderTaskData | undefined;
      const files = await generateMedia(directory!, mediaType, parsed, signal, undefined, data => { providerData = data; });
      const remoteTaskId = typeof providerData?.remoteTaskId === "string" ? providerData.remoteTaskId.trim() : "";
      const midjourney = providerData?.midjourney && typeof providerData.midjourney === "object" && !Array.isArray(providerData.midjourney)
        ? providerData.midjourney
        : undefined;
      const music = providerData?.music && typeof providerData.music === "object" && !Array.isArray(providerData.music)
        ? providerData.music
        : undefined;
      return {
        mediaType,
        files,
        ...(remoteTaskId ? { remoteTaskId } : {}),
        ...(midjourney ? { midjourney } : {}),
        ...(music ? { music } : {}),
      };
    },
  },
  {
    name: "mediaTask",
    label: "查询或取消媒体任务",
    description: "查询、恢复或取消目标工作区内的持久化异步媒体生成任务（适用于 generateMedia(async: true) 或画布生成节点启动的任务）；status 返回进度、结果及脱敏 providerData（含 midjourney-v9 的 remoteTaskId/midjourney 及 suno-v6/suno-v6.1 的 music.tracks 元数据）。",
    promptSnippet: "查询、恢复或取消工作区内的持久化异步媒体生成任务。",
    schema: mediaTaskSchema,
    prepareArguments: prepareMediaTaskArguments,
    executionMode: "parallel",
    async execute(input, { resolveDirectory }) {
      const { action, taskIds, resume } = parseMediaInput("mediaTask", mediaTaskSchema, prepareMediaTaskArguments(input));
      const directory = await resolveDirectory(true);
      if (action === "cancel") {
        await cancelMediaTasks(directory!, taskIds);
        return { cancelled: true, taskIds };
      }
      return getMediaTasksStatus(directory!, taskIds, resume);
    },
  },
  {
    name: "transcribeAudio",
    label: "云端语音转文字",
    description: "将工作区内的音频文件通过 WauleFlow 云端语音识别服务转写为文本或字幕（支持 json/text/srt/vtt/verbose_json），无需打开画布界面。若需本地离线转写，可使用 processLocalMedia(mediaType='audio', options={operation:'transcribe'})。",
    promptSnippet: "调用云端语音识别将工作区音频转写为文本或字幕。",
    schema: transcribeAudioSchema,
    prepareArguments: prepareTranscribeAudioArguments,
    executionMode: "parallel",
    async execute(input, { resolveDirectory, signal }) {
      const args = parseMediaInput("transcribeAudio", transcribeAudioSchema, prepareTranscribeAudioArguments(input));
      await getValidAccessToken({ signal });
      const directory = await resolveDirectory(true);
      const resolved = await resolveWorkspacePath(directory!, args.path);
      const uploaded = await uploadFileToOss({
        filePath: resolved.path,
        purpose: "input",
        mimeType: args.mimeType || "audio/mpeg",
        signal,
      });
      return fetchCloudJson<unknown>("/v1/audio/transcriptions", {
        method: "POST",
        authenticated: true,
        body: {
          input_object_key: uploaded.objectKey,
          ...(args.model ? { model: args.model } : {}),
          ...(args.language ? { language: args.language } : {}),
          ...(args.prompt ? { prompt: args.prompt } : {}),
          ...(args.responseFormat ? { response_format: args.responseFormat } : {}),
        },
        timeoutMs: 120000,
        signal,
      });
    },
  },
  {
    name: "processLocalMedia",
    label: "本机媒体模型工具箱",
    description: "直接对工作区内的图片、视频或音频运行 WauleFlow 本机 AI 媒体模型工具箱，无需打开画布界面。图片支持 upscale/normalMap/lineArt/animeMask/handPose；视频支持 portraitMatting/restoreSubtitles/readSubtitles/trackTarget/repairBadFrame/upscale/interpolate/reframe/blurBackground；音频支持 separateVocals/denoiseSpeech/tightenSpeech/transcribe。结果自动保存在工作区 assets/<uuid>/ 下并返回相对路径。",
    promptSnippet: "对工作区图片、视频或音频运行本机 AI 工具箱（超分、线稿、抠像、去字幕、分离人声、离线转写等）。",
    schema: processLocalMediaToolSchema,
    mcpSchema: processLocalMediaSchema,
    prepareArguments: prepareLocalMediaArguments,
    executionMode: "parallel",
    async execute(input, { resolveDirectory, signal }) {
      const args = parseMediaInput("processLocalMedia", processLocalMediaSchema, prepareLocalMediaArguments(input));
      const directory = await resolveDirectory(true);
      const folderRel = `assets/${randomUUID()}`;
      const folderResolved = await resolveWorkspacePath(directory!, folderRel, true);
      await mkdirWorkspaceDirectory(folderResolved.path, true);
      const noopProgress = () => {};
      try {
        if (args.mediaType === "image") {
          const fileName = args.options.operation === "upscale" ? "realEsrgan.png" : `${args.options.operation}.png`;
          const output = `${folderRel}/${fileName}`;
          await processWorkspaceImage(directory!, args.source, output, args.options, noopProgress, signal);
          return { mediaType: "image", operation: args.options.operation, output };
        }
        if (args.mediaType === "video") {
          const fileName = args.options.operation === "readSubtitles"
            ? "result.vtt"
            : args.options.operation === "portraitMatting" && args.options.outputMode === "transparent"
              ? "result.webm"
              : "result.mp4";
          const output = `${folderRel}/${fileName}`;
          await processWorkspaceVideo(directory!, args.source, output, args.options, noopProgress, signal);
          return { mediaType: "video", operation: args.options.operation, output };
        }
        const audioFileNames = {
          separateVocals: "voice.wav",
          denoiseSpeech: "enhanced.wav",
          tightenSpeech: "dialogue.wav",
          transcribe: "subtitles.srt",
        } as const;
        const output = `${folderRel}/${audioFileNames[args.options.operation]}`;
        await processWorkspaceAudio(directory!, args.source, output, args.options, noopProgress, signal);
        return {
          mediaType: "audio",
          operation: args.options.operation,
          output,
          ...(args.options.operation === "separateVocals" ? { outputs: { voice: output, music: `${folderRel}/music.wav` } } : {}),
        };
      } catch (error) {
        await rmdir(folderResolved.path).catch(() => {});
        throw error;
      }
    },
  },
];

function checkBuiltinGenerationPermission(mediaType: "image" | "video" | "audio") {
  const permissions = nodeToolPermissionsSchema.parse(conf.get("settings", {}).agentNodeTools ?? {});
  const allowed = mediaType === "image"
    ? permissions.allowImage
    : mediaType === "video"
      ? permissions.allowVideo
      : permissions.allowAudio;
  if (!allowed) {
    const label = mediaType === "image" ? "图片" : mediaType === "video" ? "视频" : "音频";
    throw new Error(t`Agent 已禁用${label}生成权限，请在顶部节点工具控制中开启后再调用`);
  }
}

export function createBuiltinMediaTools(cwd: string): ToolDefinition[] {
  const resolveDirectory = async () => cwd;
  return sharedMediaToolSpecs.map(spec => ({
    name: spec.name,
    label: spec.label,
    description: spec.description,
    promptSnippet: spec.promptSnippet,
    ...(spec.promptGuidelines ? { promptGuidelines: spec.promptGuidelines } : {}),
    parameters: z.toJSONSchema(spec.schema, { io: "input", target: "draft-07" }),
    ...(spec.prepareArguments ? { prepareArguments: spec.prepareArguments } : {}),
    executionMode: spec.executionMode,
    async execute(_id, params, signal) {
      signal?.throwIfAborted();
      const details = await spec.execute(params, {
        resolveDirectory,
        signal: signal ?? new AbortController().signal,
        checkGenerationPermission: checkBuiltinGenerationPermission,
      });
      return { content: [{ type: "text", text: JSON.stringify(details ?? null) }], details };
    },
  }));
}
