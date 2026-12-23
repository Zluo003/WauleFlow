import { z } from "zod";
import { aspectRatioPattern } from "@wauleflow/providers";

const relativePath = z.string().min(1).max(2048).refine(
  path => !/^[\\/]|[:\u0000-\u001f]/.test(path) && path.split(/[\\/]/).every(part => part && part !== "." && part !== ".."),
  "路径必须是工作区内的相对路径，不能包含空路径段或 ..",
);
const imageReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) });
const videoReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/i) });
const audioReference = z.strictObject({ path: relativePath, mimeType: z.string().regex(/^audio\/[a-z0-9.+-]+$/i) });
export const imageRatioSchema = z.string().refine(
  value => value.trim().toLowerCase() === "auto" || aspectRatioPattern.test(value),
  "比例格式须为 宽:高（如 16:9）或 auto",
);
const sharedFields = {
  providerId: z.string().regex(/^[a-z][a-zA-Z0-9]{0,95}$/),
  modelId: z.string().trim().min(1).max(256),
  prompt: z.string().trim().min(1).max(100000),
  other: z.record(z.string(), z.json()).optional(),
  outputDirectory: relativePath.optional(),
  images: z.array(imageReference).max(64).optional(),
};
const referenceMode = z.templateLiteral([z.enum(["image", "video", "audio"]), "Reference:", z.number()])
  .refine(value => /Reference:(?:[1-9]\d?|1\d{2}|2[0-4]\d|25[0-6])$/.test(value), "参考数量必须在 1 到 256 之间");

const imageGenerationBaseSchema = z.strictObject({
  ...sharedFields,
  prompt: z.string().trim().max(100000),
  ratio: imageRatioSchema.optional(),
  size: z.string().trim().min(1).max(64).optional(),
});
export const imagePriceSchema = imageGenerationBaseSchema;
export const imageGenerationSchema = imageGenerationBaseSchema.superRefine((data, context) => {
  const isUpscale = typeof data.other?.action === "string" && data.other.action.trim().toLowerCase() === "upscale";
  if (isUpscale) {
    const rawTaskId = data.other?.source_task_id ?? data.other?.sourceTaskId;
    if (typeof rawTaskId !== "string" || !rawTaskId.trim()) {
      context.addIssue({ code: "custom", path: ["other", "source_task_id"], message: "选图放大缺少源任务 ID" });
    }
    const rawIndex = data.other?.upscale_index ?? data.other?.upscaleIndex;
    if (typeof rawIndex !== "number" || !Number.isInteger(rawIndex) || rawIndex < 1 || rawIndex > 4) {
      context.addIssue({ code: "custom", path: ["other", "upscale_index"], message: "选图放大索引必须为 1 至 4 的整数" });
    }
    return;
  }
  if (data.other?.layer !== true && !data.prompt.length) {
    context.addIssue({ code: "custom", path: ["prompt"], message: "请输入生成提示词" });
  }
});
export const videoGenerationSchema = z.strictObject({
  ...sharedFields,
  ratio: z.string().optional(),
  referenceOrder: z.array(z.union([
    z.strictObject({ type: z.enum(["image", "video", "audio"]), index: z.number().int().min(0).max(63) }),
    z.strictObject({ type: z.enum(["firstFrame", "lastFrame", "text"]) }),
  ])).max(256).optional().describe("提示词引用标记与素材的对应关系，是否支持及具体转换方式由供应商适配器决定。referenceOrder[0] 对应 {{ref 1}}；image/video/audio 的 index:0 指对应媒体数组的第1项；firstFrame/lastFrame 指对应首尾帧；text 指 prompt 中已包含的同号参考 N 文本。"),
  videos: z.array(videoReference).max(64).optional(),
  audios: z.array(audioReference).max(64).optional(),
  firstFrame: imageReference.optional(),
  lastFrame: imageReference.optional(),
  resolution: z.string().trim().min(1).max(64).optional(),
  duration: z.number().finite().positive().max(3600).optional(),
  generateAudio: z.boolean().optional(),
  mode: z.union([
    z.enum(["singleImage", "startEndRequired", "endFrameOptional", "startFrameOptional", "text"]),
    z.array(referenceMode).min(1).max(3),
  ]).optional(),
});
const audioGenerationBaseSchema = z.strictObject({
  providerId: sharedFields.providerId,
  modelId: sharedFields.modelId,
  prompt: z.string().trim().max(100000).default(""),
  other: sharedFields.other,
  outputDirectory: sharedFields.outputDirectory,
  images: sharedFields.images,
  videos: z.array(videoReference).max(64).optional(),
  audios: z.array(audioReference).max(64).optional(),
  voice: z.string().trim().min(1).max(256).optional(),
  speed: z.number().finite().positive().optional(),
  volume: z.number().finite().optional(),
  pitch: z.number().finite().optional(),
  language: z.string().trim().min(1).max(64).optional(),
  format: z.string().trim().min(1).max(64).optional(),
  sampleRate: z.number().int().positive().optional(),
});
export const audioPriceSchema = audioGenerationBaseSchema;
export const audioGenerationSchema = audioGenerationBaseSchema.superRefine((data, context) => {
  const isCustomInstrumental = data.other?.custom === true && data.other?.instrumental === true;
  if (isCustomInstrumental) {
    const rawStyle = data.other?.style ?? data.other?.tags;
    if (typeof rawStyle !== "string" || !rawStyle.trim()) {
      context.addIssue({ code: "custom", path: ["other", "style"], message: "自定义纯音乐模式请输入风格词" });
    }
    return;
  }
  if (!data.prompt.length) {
    context.addIssue({ code: "custom", path: ["prompt"], message: "请输入生成提示词" });
  }
});
