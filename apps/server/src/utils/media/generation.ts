import { t } from "@/lib/i18n";
import { createHash, randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { mkdir, readFile, realpath, stat, unlink } from "@wauleflow/file";
import type { ProviderPrice, ProviderTaskData } from "@wauleflow/providers";
import type { AudioScenario, GeneratedMedia, MediaGenerationRequest, MediaModel, MediaReference } from "@wauleflow/tools-scaffold/runtime";
import { fetchCloudJson } from "@/utils/auth";
import { getAppCatalog, isMuseVideo20Model, isSunoMusicModel, shouldOmitRatioInFrameMode } from "@/utils/ai/catalog";
import { getNewYingzoChannel } from "@/utils/channel";
import { downloadUrlToFileStream, uploadFileToOss } from "@/utils/storage/ossDirect";
import { detectMimeType, readPriceReference } from "@/utils/media/priceReference";
import { lockWorkspaceFiles, resolveWorkspacePath } from "@/utils/workspace/files";

export type MediaGenerationCheckpoint = {
  providerData?: ProviderTaskData;
  assets?: {
    type: "url";
    mediaType: "image" | "video" | "audio";
    url: string;
    mimeType?: string;
    name?: string;
    objectKey?: string;
    sha256?: string;
  }[];
  assetCount?: number;
  files?: (GeneratedMedia & { index: number; hash: string })[];
};

type MediaGenerationTask = {
  taskId: string;
  resume: boolean;
  checkpoint: MediaGenerationCheckpoint;
  save: (patch: Partial<MediaGenerationCheckpoint>) => Promise<void>;
  onProgress?: (progress: number) => void;
};

const notSubmittedFailures = new WeakSet<object>();

export function isMediaNotSubmitted(cause: unknown) {
  return !!cause && typeof cause === "object" && notSubmittedFailures.has(cause);
}

const mediaExtensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
  "image/avif": "avif", "image/bmp": "bmp", "image/tiff": "tiff",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/ogg": "ogv",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm",
  "audio/flac": "flac", "audio/aac": "aac", "audio/mp4": "m4a", "audio/opus": "opus", "audio/pcm": "pcm",
};

const mediaMimeAliases: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-mpeg": "audio/mpeg",
  "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-flac": "audio/flac",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
};

const defaultMimeByType: Record<"image" | "video" | "audio", string> = {
  image: "image/png",
  video: "video/mp4",
  audio: "audio/mpeg",
};

function invalid(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export async function listMediaModels(options: { fresh?: boolean } = {}): Promise<MediaModel[]> {
  const catalog = await getAppCatalog({ fresh: options.fresh });
  return [...catalog.imageModels, ...catalog.videoModels, ...catalog.audioModels];
}

// 供文本多模态模型参考图读取使用（保持既有导出签名兼容）
export async function readReference(
  cwd: string,
  reference: MediaReference,
  mediaType: string,
  signal?: AbortSignal,
): Promise<{ type: "base64"; data: string; mimeType: string; name: string }> {
  signal?.throwIfAborted();
  const { path } = await resolveWorkspacePath(cwd, reference.path);
  const info = await stat(path);
  if (!info.isFile() || info.size <= 0) invalid("参考媒体须为非空文件");
  const bytes = await readFile(path, { signal });
  if (!bytes.length) invalid("参考媒体不能为空");
  const mimeType = detectMimeType(bytes, reference.mimeType);
  if (!mimeType.startsWith(`${mediaType}/`)) invalid(t`参考媒体类型须为 ${mediaType}`);
  return { type: "base64", data: bytes.toString("base64"), mimeType, name: reference.path };
}

type CloudQuoteResponse = {
  currency?: string;
  billing_mode?: string;
  estimated_cost?: number;
  hold_amount?: number;
  pricing_rule?: string;
};

type CloudMediaTaskOutput = {
  index?: number;
  object_key?: string;
  download_url?: string;
  url?: string;
  mime_type?: string;
  size_bytes?: number;
  sha256?: string;
  width?: number;
  height?: number;
  duration_ms?: number;
  title?: string;
  tags?: string;
  lyrics?: string;
};

type CloudMediaImageItem = {
  url?: string;
  download_url?: string;
  mime_type?: string;
  object_key?: string;
  sha256?: string;
};

type CloudMediaAudioItem = {
  url?: string;
  download_url?: string;
  mime_type?: string;
  object_key?: string;
  sha256?: string;
  duration?: number;
};

type CloudMediaDraftMeta = {
  is_draft?: boolean;
  can_upgrade?: boolean;
  upgrade_resolution?: string;
  upgrade_expires_at?: string;
  duration_seconds?: number;
  ratio?: string;
  upgraded_task_id?: string;
  source_draft_task_id?: string;
};

type CloudMediaMidjourneyMeta = {
  stage?: string;
  can_upscale?: boolean;
  grid_count?: number;
  upscaled_indices?: number[];
  expires_at?: string;
  source_task_id?: string;
  upscale_index?: number;
};

type CloudMediaMusicTrackMeta = {
  index?: number;
  title?: string;
  tags?: string;
  lyrics?: string;
  duration_ms?: number;
};

type CloudMediaMusicMeta = {
  tracks?: CloudMediaMusicTrackMeta[];
};

type CloudMediaTaskResponse = {
  id?: string;
  task_id?: string;
  object?: string;
  client_task_id?: string;
  task_type?: string;
  status: string;
  progress?: number;
  url?: string;
  video_url?: string;
  last_frame_url?: string;
  audio_url?: string;
  draft?: CloudMediaDraftMeta | boolean;
  midjourney?: CloudMediaMidjourneyMeta;
  music?: CloudMediaMusicMeta;
  outputs?: CloudMediaTaskOutput[];
  images?: CloudMediaImageItem[];
  audios?: CloudMediaAudioItem[];
  result?: { audios?: CloudMediaAudioItem[] };
  data?: CloudMediaImageItem[];
  urls?: string[];
  usage?: Record<string, unknown>;
  actual_cost?: number;
  error?: string | { message?: string; code?: string };
};

function resolveRemoteTaskId(task: CloudMediaTaskResponse | null | undefined): string {
  const id = task?.task_id || task?.id || "";
  return typeof id === "string" ? id.trim() : "";
}

function getOtherRecord(request: MediaGenerationRequest): Record<string, unknown> | undefined {
  return request.other && typeof request.other === "object" && !Array.isArray(request.other)
    ? request.other as Record<string, unknown>
    : undefined;
}

function resolveVideoTaskType(rawOther: Record<string, unknown> | undefined): string | undefined {
  const raw = rawOther?.task_type ?? rawOther?.taskType;
  if (typeof raw === "string" && raw.trim()) return raw.trim().toLowerCase();
  if (rawOther?.retake === true) return "edit";
  return undefined;
}

const seedAudioModelId = "seed-audio-1.5";
const kling45ModelId = "kling-4.5-preview";
const kling45Aliases = new Set([
  kling45ModelId,
  "kling-4.5",
  "kling-4-5-preview",
  "kling_4_5_preview",
  "kling4.5",
  "kling4.5-preview",
]);
const kling45EcoModelId = "kling-4.5-preview-eco";
const kling45EcoAliases = new Set([
  kling45EcoModelId,
  "kling-4.5-eco",
  "kling-4.5-preview-lite",
  "kling-4-5-preview-eco",
  "kling_4_5_preview_eco",
  "kling4.5-eco",
]);
const kling45Ratios = new Set(["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"]);
const museVideo20Ratios = new Set(["16:9", "9:16", "1:1", "4:3", "3:4", "adaptive"]);
const videoDisallowedParamKeys = new Set(["seed", "generate_audio", "generateaudio", "audio", "sound"]);

function isSeedAudioModel(modelId: string): boolean {
  return modelId.trim().toLowerCase() === seedAudioModelId;
}

function isKling45Model(modelId: string): boolean {
  return kling45Aliases.has(modelId.trim().toLowerCase());
}

function isKling45EcoModel(modelId: string): boolean {
  return kling45EcoAliases.has(modelId.trim().toLowerCase());
}

function resolveDraftTaskId(rawOther: Record<string, unknown> | undefined): string {
  const raw = rawOther?.draft_task_id ?? rawOther?.draftTaskId;
  return typeof raw === "string" ? raw.trim() : "";
}

function isImageUpscaleRequest(mediaType: "image" | "video" | "audio", rawOther: Record<string, unknown> | undefined): boolean {
  return mediaType === "image" && typeof rawOther?.action === "string" && rawOther.action.trim().toLowerCase() === "upscale";
}

function resolveMidjourneyUpscaleParams(rawOther: Record<string, unknown> | undefined): { sourceTaskId: string; upscaleIndex: number } {
  const rawTaskId = rawOther?.source_task_id ?? rawOther?.sourceTaskId;
  const sourceTaskId = typeof rawTaskId === "string" ? rawTaskId.trim() : "";
  const rawIndex = rawOther?.upscale_index ?? rawOther?.upscaleIndex;
  const upscaleIndex = typeof rawIndex === "number" ? rawIndex : Number.NaN;
  return { sourceTaskId, upscaleIndex };
}

function validateImageUpscaleRequest(request: MediaGenerationRequest): void {
  const rawOther = getOtherRecord(request);
  if (!isImageUpscaleRequest("image", rawOther)) return;
  const { sourceTaskId, upscaleIndex } = resolveMidjourneyUpscaleParams(rawOther);
  if (!sourceTaskId) {
    invalid("选图放大缺少源任务 ID（source_task_id）");
  }
  if (!Number.isInteger(upscaleIndex) || upscaleIndex < 1 || upscaleIndex > 4) {
    invalid("选图放大索引（upscale_index）必须为 1 至 4 的整数");
  }
}

function normalizeMidjourneyMetaForProviderData(raw: CloudMediaTaskResponse["midjourney"]): ProviderTaskData | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: ProviderTaskData = {};
  if (typeof raw.stage === "string" && raw.stage.trim()) out.stage = raw.stage.trim();
  if (typeof raw.can_upscale === "boolean") out.can_upscale = raw.can_upscale;
  if (typeof raw.grid_count === "number" && Number.isInteger(raw.grid_count) && raw.grid_count > 0) out.grid_count = raw.grid_count;
  if (Array.isArray(raw.upscaled_indices)) {
    const indices = [...new Set(raw.upscaled_indices.filter(item => typeof item === "number" && Number.isInteger(item) && item >= 1 && item <= 4))]
      .sort((left, right) => left - right);
    out.upscaled_indices = indices;
  }
  if (typeof raw.expires_at === "string" && raw.expires_at.trim()) out.expires_at = raw.expires_at.trim();
  if (typeof raw.source_task_id === "string" && raw.source_task_id.trim()) out.source_task_id = raw.source_task_id.trim();
  if (typeof raw.upscale_index === "number" && Number.isInteger(raw.upscale_index) && raw.upscale_index >= 1 && raw.upscale_index <= 4) {
    out.upscale_index = raw.upscale_index;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeMusicTrackEntry(
  raw: CloudMediaMusicTrackMeta | CloudMediaTaskOutput,
  fallbackIndex: number,
): ProviderTaskData | null {
  const index = typeof raw.index === "number" && Number.isInteger(raw.index) && raw.index >= 0 ? raw.index : fallbackIndex;
  const title = typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : undefined;
  const tags = typeof raw.tags === "string" && raw.tags.trim() ? raw.tags.trim() : undefined;
  const lyrics = typeof raw.lyrics === "string" && raw.lyrics.trim() ? raw.lyrics.trim() : undefined;
  const durationMs = typeof raw.duration_ms === "number" && Number.isFinite(raw.duration_ms) && raw.duration_ms > 0
    ? Math.round(raw.duration_ms)
    : undefined;
  if (!title && !tags && !lyrics && durationMs === undefined) return null;
  return {
    index,
    ...(title ? { title } : {}),
    ...(tags ? { tags } : {}),
    ...(lyrics ? { lyrics } : {}),
    ...(durationMs !== undefined ? { duration_ms: durationMs } : {}),
  };
}

function normalizeMusicMetaForProviderData(task: Pick<CloudMediaTaskResponse, "music" | "outputs">): ProviderTaskData | undefined {
  const rawTracks = Array.isArray(task.music?.tracks) && task.music.tracks.length
    ? task.music.tracks
    : Array.isArray(task.outputs) ? task.outputs : [];
  if (!rawTracks.length) return undefined;
  const tracks = rawTracks
    .map((item, idx) => (item && typeof item === "object" && !Array.isArray(item) ? normalizeMusicTrackEntry(item, idx) : null))
    .filter((item): item is ProviderTaskData => item !== null)
    .sort((left, right) => Number(left.index ?? 0) - Number(right.index ?? 0));
  return tracks.length ? { tracks } : undefined;
}

function normalizeDraftMetaForProviderData(raw: CloudMediaTaskResponse["draft"]): ProviderTaskData | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: ProviderTaskData = {};
  if (typeof raw.is_draft === "boolean") out.is_draft = raw.is_draft;
  if (typeof raw.can_upgrade === "boolean") out.can_upgrade = raw.can_upgrade;
  if (typeof raw.upgrade_resolution === "string" && raw.upgrade_resolution.trim()) out.upgrade_resolution = raw.upgrade_resolution.trim();
  if (typeof raw.upgrade_expires_at === "string" && raw.upgrade_expires_at.trim()) out.upgrade_expires_at = raw.upgrade_expires_at.trim();
  if (typeof raw.duration_seconds === "number" && Number.isFinite(raw.duration_seconds) && raw.duration_seconds > 0) out.duration_seconds = raw.duration_seconds;
  if (typeof raw.ratio === "string" && raw.ratio.trim()) out.ratio = raw.ratio.trim();
  if (typeof raw.upgraded_task_id === "string" && raw.upgraded_task_id.trim()) out.upgraded_task_id = raw.upgraded_task_id.trim();
  if (typeof raw.source_draft_task_id === "string" && raw.source_draft_task_id.trim()) out.source_draft_task_id = raw.source_draft_task_id.trim();
  return Object.keys(out).length ? out : undefined;
}

function validateKling45VideoRequest(request: MediaGenerationRequest): void {
  const rawOther = getOtherRecord(request);
  const draftTaskId = resolveDraftTaskId(rawOther);
  const isDraft = rawOther?.draft === true;

  if (draftTaskId) {
    if (isDraft) {
      invalid("样片转正请求不能同时开启样片模式（draft）");
    }
    if (request.firstFrame || request.lastFrame || request.images?.length || request.videos?.length || request.audios?.length) {
      invalid("Kling 4.5 Preview 样片转正沿用源样片素材，不能传入首尾帧或参考图片/视频/音频");
    }
    const res = (request.resolution ?? "").trim().toLowerCase();
    if (res && res !== "1080p") {
      invalid("Kling 4.5 Preview 样片转正仅支持 1080p 分辨率");
    }
    return;
  }

  const imageCount = request.images?.length ?? 0;
  const hasFrameInput = Boolean(request.firstFrame || request.lastFrame);

  if (request.videos?.length || request.audios?.length) {
    invalid("Kling 4.5 Preview 支持首尾帧与最多 9 张参考图片，不支持参考视频或参考音频");
  }
  if (imageCount > 9) {
    invalid("Kling 4.5 Preview 最多支持 9 张参考图片");
  }
  if (imageCount > 0 && hasFrameInput) {
    invalid("Kling 4.5 Preview 多图参考与首尾帧互斥，不能同时传入");
  }
  if (request.lastFrame && !request.firstFrame) {
    invalid("使用尾帧时必须同时提供首帧图片");
  }
  if (countPromptChars(request.prompt) > 22000) {
    invalid("Kling 4.5 Preview 提示词最长支持 22,000 个字符");
  }
  const res = (request.resolution ?? "").trim().toLowerCase();
  if (isDraft) {
    if (res && res !== "480p") {
      invalid("Kling 4.5 Preview 样片模式仅支持 480p 分辨率");
    }
  } else if (res && res !== "1080p") {
    invalid("Kling 4.5 Preview 正片模式仅支持 1080p 分辨率，如需 480p 预演请开启样片模式");
  }
  const ratio = (request.ratio ?? "").trim().toLowerCase();
  if (ratio && !kling45Ratios.has(ratio)) {
    invalid(`Kling 4.5 Preview 不支持画幅比例 ${request.ratio}，请从 16:9 / 4:3 / 1:1 / 3:4 / 9:16 / 21:9 中选择`);
  }
  if (request.duration !== undefined && (!Number.isInteger(request.duration) || request.duration < 4 || request.duration > 45)) {
    invalid("Kling 4.5 Preview 视频时长须为 4 至 45 秒的整数");
  }
}

function validateKling45EcoVideoRequest(request: MediaGenerationRequest): void {
  const rawOther = getOtherRecord(request);
  if (resolveDraftTaskId(rawOther) || rawOther?.draft === true) {
    invalid("Kling 4.5 Preview 特价不支持样片模式或样片转正");
  }
  if (request.images?.length || request.videos?.length || request.audios?.length) {
    invalid("Kling 4.5 Preview 特价仅支持文生视频与首帧/首尾帧图片，不支持多图、参考视频或参考音频");
  }
  if (request.lastFrame && !request.firstFrame) {
    invalid("使用尾帧时必须同时提供首帧图片");
  }
  const res = (request.resolution ?? "").trim().toLowerCase();
  if (res && res !== "480p" && res !== "1080p") {
    invalid("Kling 4.5 Preview 特价仅支持 480p 或 1080p 分辨率");
  }
  const ratio = (request.ratio ?? "").trim().toLowerCase();
  if (ratio && !kling45Ratios.has(ratio)) {
    invalid(`Kling 4.5 Preview 特价不支持画幅比例 ${request.ratio}，请从 16:9 / 4:3 / 1:1 / 3:4 / 9:16 / 21:9 中选择`);
  }
  if (request.duration !== undefined && (!Number.isInteger(request.duration) || request.duration < 4 || request.duration > 45)) {
    invalid("Kling 4.5 Preview 特价视频时长须为 4 至 45 秒的整数");
  }
}

function validateMuseVideo20Request(request: MediaGenerationRequest): void {
  const rawOther = getOtherRecord(request);
  if (resolveDraftTaskId(rawOther) || rawOther?.draft === true) {
    invalid("Muse Video 2.0 不支持样片模式或样片转正");
  }
  const res = (request.resolution ?? "").trim().toLowerCase();
  if (res && res !== "720p") {
    invalid("Muse Video 2.0 仅支持 720p 分辨率");
  }
  if (request.duration !== undefined && (!Number.isInteger(request.duration) || request.duration < 4 || request.duration > 30)) {
    invalid("Muse Video 2.0 视频时长须为 4 至 30 秒的整数");
  }
  const hasFirstFrame = Boolean(request.firstFrame);
  const hasLastFrame = Boolean(request.lastFrame);
  const hasFrameInput = hasFirstFrame || hasLastFrame;
  const imageCount = request.images?.length ?? 0;
  const videoCount = request.videos?.length ?? 0;
  const audioCount = request.audios?.length ?? 0;
  const totalRefCount = imageCount + videoCount + audioCount;

  if (hasLastFrame && !hasFirstFrame) {
    invalid("使用尾帧时必须同时提供首帧图片");
  }
  if (hasFrameInput && totalRefCount > 0) {
    invalid("Muse Video 2.0 首尾帧与参考图片、参考视频、参考音频互斥，不能同时传入");
  }
  if (imageCount > 20) {
    invalid("Muse Video 2.0 最多支持 20 张参考图片");
  }
  if (videoCount > 5) {
    invalid("Muse Video 2.0 最多支持 5 段参考视频");
  }
  if (audioCount > 5) {
    invalid("Muse Video 2.0 最多支持 5 段参考音频");
  }
  if (totalRefCount > 30) {
    invalid("Muse Video 2.0 参考素材总数不能超过 30 个");
  }
  if (!hasFrameInput) {
    const ratio = (request.ratio ?? "").trim().toLowerCase();
    if (ratio && !museVideo20Ratios.has(ratio)) {
      invalid(`Muse Video 2.0 不支持画幅比例 ${request.ratio}，请从 16:9 / 9:16 / 1:1 / 4:3 / 3:4 / adaptive 中选择`);
    }
  }
}

function countPromptChars(prompt: string | undefined): number {
  return [...(prompt ?? "").trim()].length;
}

function resolveAudioVoice(request: MediaGenerationRequest, rawOther?: Record<string, unknown>): string | undefined {
  for (const candidate of [request.voice, rawOther?.voice_id, rawOther?.voiceId, rawOther?.voice]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

function resolveSeedAudioScenario(
  request: MediaGenerationRequest,
  rawOther: Record<string, unknown> | undefined,
  strict: boolean,
): AudioScenario {
  const raw = rawOther?.scenario;
  if (raw !== undefined && raw !== null && raw !== "") {
    if (typeof raw === "string") {
      const normalized = raw.trim();
      if (normalized === "text-reading" || normalized === "omni-dubbing") return normalized;
    }
    if (strict) {
      invalid("Seed Audio 1.5 的场景参数 scenario 仅支持 text-reading（文本朗读）或 omni-dubbing（多模态配音）");
    }
  }
  const hasReferences = Boolean(request.images?.length || request.audios?.length || request.videos?.length);
  const hasVoiceDesign = Boolean(rawOther?.voiceDesign ?? rawOther?.voice_design);
  const voiceId = resolveAudioVoice(request, rawOther);
  const promptChars = countPromptChars(request.prompt);
  if (hasReferences || hasVoiceDesign || !voiceId || promptChars > 300) {
    return "omni-dubbing";
  }
  return "text-reading";
}

function validateSeedAudioRequest(request: MediaGenerationRequest): void {
  const rawOther = getOtherRecord(request);
  const scenario = resolveSeedAudioScenario(request, rawOther, true);
  const promptChars = countPromptChars(request.prompt);
  const voiceId = resolveAudioVoice(request, rawOther);
  const imageCount = request.images?.length ?? 0;
  const audioCount = request.audios?.length ?? 0;
  const videoCount = request.videos?.length ?? 0;

  if (scenario === "text-reading") {
    if (!voiceId) {
      invalid("文本朗读（text-reading）场景必须选择音色（voice）");
    }
    if (promptChars > 300) {
      invalid(`文本朗读（text-reading）提示词不能超过 300 字（当前 ${promptChars} 字），如需长文本请切换为多模态配音（omni-dubbing）`);
    }
    if (imageCount > 0 || audioCount > 0 || videoCount > 0) {
      invalid("文本朗读（text-reading）场景不支持参考图片、音频或视频，请移除参考素材或切换为多模态配音（omni-dubbing）");
    }
    return;
  }

  if (promptChars > 10000) {
    invalid(`多模态配音（omni-dubbing）提示词不能超过 10,000 字（当前 ${promptChars} 字）`);
  }
  if (imageCount > 1) {
    invalid("多模态配音（omni-dubbing）最多支持 1 张参考图片");
  }
  if (audioCount > 6) {
    invalid("多模态配音（omni-dubbing）最多支持 6 条参考音频");
  }
  if (videoCount > 1) {
    invalid("多模态配音（omni-dubbing）最多支持 1 条参考视频");
  }
  if (imageCount > 0 && (audioCount > 0 || videoCount > 0)) {
    invalid("多模态配音（omni-dubbing）中参考图片与参考音频、参考视频互斥，不能同时传入");
  }
}

const sunoDisallowedParamKeys = new Set([
  "max_mode",
  "maxmode",
  "custom_model_id",
  "custommodelid",
  "persona_id",
  "personaid",
  "auto_lyrics",
  "autolyrics",
]);

function normalizeSunoVocalGender(raw: unknown, strict: boolean): "Male" | "Female" | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw === "string") {
    const token = raw.trim().toLowerCase();
    if (!token || token === "auto" || token === "default") return undefined;
    if (token === "male" || token === "m") return "Male";
    if (token === "female" || token === "f") return "Female";
  }
  if (strict) {
    invalid("Suno 音乐生成的人声性别（vocal_gender）仅支持 Male 或 Female");
  }
  return undefined;
}

function resolveSunoMusicParams(
  rawOther: Record<string, unknown> | undefined,
  strict: boolean,
): {
  custom: boolean;
  instrumental: boolean;
  style?: string;
  title?: string;
  negativeTags?: string;
  vocalGender?: "Male" | "Female";
  duration?: number;
} {
  if (strict && rawOther) {
    for (const [key, value] of Object.entries(rawOther)) {
      if (!sunoDisallowedParamKeys.has(key.trim().toLowerCase())) continue;
      if (value !== undefined && value !== null && value !== "" && value !== false) {
        invalid(`Suno V6 / V6.1 暂不支持参数 ${key}`);
      }
    }
  }
  const custom = rawOther?.custom === true;
  const instrumental = rawOther?.instrumental === true;
  const rawStyle = rawOther?.style ?? rawOther?.tags;
  const style = typeof rawStyle === "string" && rawStyle.trim() ? rawStyle.trim() : undefined;
  const rawTitle = rawOther?.title;
  const title = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : undefined;
  const rawNegativeTags = rawOther?.negative_tags ?? rawOther?.negativeTags;
  const negativeTags = typeof rawNegativeTags === "string" && rawNegativeTags.trim() ? rawNegativeTags.trim() : undefined;
  const vocalGender = normalizeSunoVocalGender(rawOther?.vocal_gender ?? rawOther?.vocalGender, strict);
  const rawDuration = rawOther?.duration;
  let duration: number | undefined;
  if (rawDuration !== undefined && rawDuration !== null && rawDuration !== "") {
    const parsed = typeof rawDuration === "number" ? rawDuration : Number(rawDuration);
    if (!Number.isInteger(parsed) || parsed < 10 || parsed > 360) {
      if (strict) invalid("Suno 音乐生成的目标时长（duration）须为 10 至 360 秒的整数");
    } else {
      duration = parsed;
    }
  }
  return { custom, instrumental, style, title, negativeTags, vocalGender, duration };
}

function validateSunoMusicRequest(request: MediaGenerationRequest): void {
  if (request.images?.length || request.videos?.length || request.audios?.length) {
    invalid("Suno 音乐生成不支持参考图片、参考视频或参考音频，请移除非文本参考素材");
  }
  const rawOther = getOtherRecord(request);
  const params = resolveSunoMusicParams(rawOther, true);
  const promptChars = countPromptChars(request.prompt);

  if (!params.custom) {
    if (promptChars <= 0) {
      invalid("灵感模式请输入音乐灵感描述");
    }
    if (promptChars > 3000) {
      invalid(`灵感描述不能超过 3,000 字（当前 ${promptChars} 字）`);
    }
    return;
  }

  const styleChars = countPromptChars(params.style);
  if (styleChars <= 0) {
    invalid("自定义模式请输入风格词（style）");
  }
  if (styleChars > 1000) {
    invalid(`风格词（style）不能超过 1,000 字（当前 ${styleChars} 字）`);
  }
  if (!params.instrumental) {
    if (promptChars <= 0) {
      invalid("自定义歌曲模式请输入歌词（prompt），或开启纯音乐开关");
    }
    if (promptChars > 5000) {
      invalid(`歌词（prompt）不能超过 5,000 字（当前 ${promptChars} 字）`);
    }
  } else if (promptChars > 5000) {
    invalid(`结构指令（prompt）不能超过 5,000 字（当前 ${promptChars} 字）`);
  }
  const titleChars = countPromptChars(params.title);
  if (titleChars > 80) {
    invalid(`歌曲标题（title）不能超过 80 字（当前 ${titleChars} 字）`);
  }
  const negativeChars = countPromptChars(params.negativeTags);
  if (negativeChars > 1000) {
    invalid(`排除风格（negative_tags）不能超过 1,000 字（当前 ${negativeChars} 字）`);
  }
}

export function validateMediaGenerationRequest(
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
): void {
  if (mediaType === "image") {
    validateImageUpscaleRequest(request);
  }
  if (mediaType === "audio" && isSeedAudioModel(request.modelId)) {
    validateSeedAudioRequest(request);
  }
  if (mediaType === "audio" && isSunoMusicModel(request.modelId)) {
    validateSunoMusicRequest(request);
  }
  if (mediaType === "video" && isKling45Model(request.modelId)) {
    validateKling45VideoRequest(request);
  }
  if (mediaType === "video" && isKling45EcoModel(request.modelId)) {
    validateKling45EcoVideoRequest(request);
  }
  if (mediaType === "video" && isMuseVideo20Model(request.modelId)) {
    validateMuseVideo20Request(request);
  }
}

function buildInputMeta(request: MediaGenerationRequest, videoDurations?: number[]) {
  const durations = videoDurations?.filter(item => Number.isFinite(item) && item > 0);
  const promptLength = countPromptChars(request.prompt);
  const rawOther = getOtherRecord(request);
  const draftDuration = typeof rawOther?.draft_duration === "number" && Number.isFinite(rawOther.draft_duration) && rawOther.draft_duration > 0
    ? Math.round(rawOther.draft_duration)
    : undefined;
  return {
    image_count: request.images?.length ?? 0,
    video_count: request.videos?.length ?? 0,
    audio_count: request.audios?.length ?? 0,
    has_first_frame: Boolean(request.firstFrame),
    has_last_frame: Boolean(request.lastFrame),
    ...(promptLength > 0 ? { prompt_length: promptLength } : {}),
    ...(durations?.length ? { video_durations: durations } : {}),
    ...(draftDuration ? { draft_duration: draftDuration } : {}),
  };
}

async function probeVideoDurations(
  directory: string | undefined,
  videos: MediaReference[] | undefined,
  signal?: AbortSignal,
): Promise<number[]> {
  if (!directory || !videos?.length) return [];
  const results = await Promise.all(
    videos.map(video =>
      readPriceReference(directory, video, "video", signal)
        .then(meta => (typeof meta.duration === "number" && Number.isFinite(meta.duration) && meta.duration > 0 ? meta.duration : undefined))
        .catch(() => undefined),
    ),
  );
  signal?.throwIfAborted();
  return results.filter((item): item is number => item !== undefined);
}

export async function cancelRemoteMediaTask(remoteTaskId: string, signal?: AbortSignal): Promise<void> {
  if (!remoteTaskId.trim()) return;
  try {
    await fetchCloudJson(`/v1/media/tasks/${encodeURIComponent(remoteTaskId.trim())}/cancel`, {
      method: "POST",
      authenticated: true,
      timeoutMs: 10000,
      signal,
    });
  } finally {
    getNewYingzoChannel().invalidateSessionCache();
  }
}

function buildParamsPayload(
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  options?: { frameModeOmitsRatio?: boolean },
) {
  const other = getOtherRecord(request) ? { ...getOtherRecord(request)! } : {};
  delete other.maskPath;
  delete other.mask;
  delete other.negativePrompt;
  if (mediaType === "image") {
    if (isImageUpscaleRequest(mediaType, other)) {
      const { sourceTaskId, upscaleIndex } = resolveMidjourneyUpscaleParams(other);
      return {
        ...(sourceTaskId ? { source_task_id: sourceTaskId } : {}),
        ...(Number.isInteger(upscaleIndex) ? { upscale_index: upscaleIndex } : {}),
      };
    }
    if (other.layer !== true) {
      delete other.layer_max_count;
    }
    return {
      ...other,
      ...(request.ratio ? { ratio: request.ratio } : {}),
      ...(request.size ? { size: request.size } : {}),
    };
  }
  if (mediaType === "video") {
    const draftTaskId = resolveDraftTaskId(other);
    delete other.draft_task_id;
    delete other.draftTaskId;
    delete other.draft_duration;
    if (draftTaskId) {
      // 样片转正仅传 draft_task_id、resolution 及允许的可选开关，绝不混传 duration/ratio/generate_audio/draft
      return {
        draft_task_id: draftTaskId,
        resolution: request.resolution || "1080p",
        ...(typeof other.return_last_frame === "boolean" ? { return_last_frame: other.return_last_frame } : {}),
        ...(typeof other.watermark === "boolean" ? { watermark: other.watermark } : {}),
      };
    }
    const taskType = resolveVideoTaskType(other);
    delete other.task_type;
    delete other.taskType;
    // 所有视频模型默认不传随机种子与是否生成音频的参数，完全交由上游模型按默认值处理。
    for (const key of Object.keys(other)) {
      if (videoDisallowedParamKeys.has(key.trim().toLowerCase())) {
        delete other[key];
      }
    }
    if (isKling45EcoModel(request.modelId)) {
      delete other.draft;
      delete other.watermark;
    }
    const omitRatio = Boolean(
      (options?.frameModeOmitsRatio || isMuseVideo20Model(request.modelId))
      && (request.firstFrame || request.lastFrame),
    );
    if (omitRatio) {
      delete other.ratio;
    }
    return {
      ...other,
      ...(taskType ? { task_type: taskType } : {}),
      ...(!omitRatio && request.ratio ? { ratio: request.ratio } : {}),
      ...(request.resolution ? { resolution: request.resolution } : {}),
      ...(request.duration !== undefined ? { duration: request.duration } : {}),
      ...(request.mode !== undefined ? { mode: request.mode } : {}),
    };
  }
  if (isSeedAudioModel(request.modelId)) {
    const scenario = resolveSeedAudioScenario(request, other, false);
    const voiceId = resolveAudioVoice(request, other);
    delete other.scenario;
    delete other.voice;
    delete other.voice_id;
    delete other.voiceId;
    delete other.voiceDesign;
    delete other.voice_design;
    delete other.audioMode;
    delete other.audio_mode;
    return {
      ...other,
      scenario,
      ...(voiceId ? { voice: voiceId, voice_id: voiceId } : {}),
    };
  }
  if (isSunoMusicModel(request.modelId)) {
    const params = resolveSunoMusicParams(other, false);
    return {
      custom: params.custom,
      instrumental: params.instrumental,
      ...(params.custom && params.style ? { style: params.style } : {}),
      ...(params.custom && params.title ? { title: params.title } : {}),
      ...(params.custom && params.negativeTags ? { negative_tags: params.negativeTags } : {}),
      ...(!params.instrumental && params.vocalGender ? { vocal_gender: params.vocalGender } : {}),
      ...(params.custom && params.duration !== undefined ? { duration: params.duration } : {}),
    };
  }
  return {
    ...other,
    ...(request.voice ? { voice: request.voice } : {}),
    ...(request.speed !== undefined ? { speed: request.speed } : {}),
    ...(request.volume !== undefined ? { volume: request.volume } : {}),
    ...(request.pitch !== undefined ? { pitch: request.pitch } : {}),
    ...(request.language ? { language: request.language } : {}),
    ...(request.format ? { format: request.format } : {}),
    ...(request.sampleRate !== undefined ? { sample_rate: request.sampleRate } : {}),
  };
}

export async function getMediaPrice(
  directory: string | undefined,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  signal?: AbortSignal,
  _fresh = false,
  videoDurations?: number[],
): Promise<ProviderPrice | null> {
  signal?.throwIfAborted();
  const rawOther = getOtherRecord(request);
  const isImageUpscale = isImageUpscaleRequest(mediaType, rawOther);
  const taskType = mediaType === "video" ? resolveVideoTaskType(rawOther) : undefined;
  const resolvedVideoDurations = (mediaType === "video" || mediaType === "audio") && request.videos?.length
    ? (videoDurations?.length ? videoDurations : await probeVideoDurations(directory, request.videos, signal))
    : undefined;
  const frameModeOmitsRatio = mediaType === "video" && Boolean(request.firstFrame || request.lastFrame)
    ? await shouldOmitRatioInFrameMode(request.modelId, signal)
    : false;
  try {
    const raw = await fetchCloudJson<CloudQuoteResponse>("/v1/media/quote", {
      method: "POST",
      authenticated: true,
      body: {
        modality: mediaType,
        model: request.modelId,
        ...(isImageUpscale ? { action: "upscale" } : {}),
        ...(taskType ? { task_type: taskType } : {}),
        params: buildParamsPayload(mediaType, request, { frameModeOmitsRatio }),
        input_meta: buildInputMeta(request, resolvedVideoDurations),
      },
      timeoutMs: 10000,
      signal,
    });
    if (typeof raw.estimated_cost !== "number" || !Number.isFinite(raw.estimated_cost)) return null;
    const rounded = Math.round(raw.estimated_cost * 10000) / 10000;
    const fixed2 = rounded.toFixed(2);
    const basePrice = Math.abs(rounded - Number(fixed2)) < 1e-6
      ? `¥${fixed2}`
      : `¥${rounded.toFixed(4).replace(/0+$/, "")}`;
    const isVideoPerRequest = mediaType === "video" && (
      raw.billing_mode === "per_request"
      || (!raw.billing_mode && typeof raw.pricing_rule === "string" && raw.pricing_rule.includes("按次计费"))
    );
    const formattedPrice = isVideoPerRequest ? `${basePrice}/次` : basePrice;
    return {
      price: formattedPrice,
      tips: raw.pricing_rule || "预估费用，以任务实际结算为准",
      totalAmount: raw.estimated_cost,
    };
  } catch (error) {
    if ((error as { status?: number })?.status === 404 || (error as { status?: number })?.status === 501) {
      return null;
    }
    throw error;
  }
}

async function uploadWorkspaceMediaReference(
  directory: string,
  reference: MediaReference,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const { path } = await resolveWorkspacePath(directory, reference.path);
  const info = await stat(path);
  if (!info.isFile() || info.size <= 0) {
    invalid("参考媒体须为非空文件");
  }
  const uploaded = await uploadFileToOss({
    filePath: path,
    purpose: "input",
    mimeType: reference.mimeType,
    signal,
  });
  return uploaded.objectKey;
}

async function uploadReferences(
  directory: string,
  items: MediaReference[] | undefined,
  signal?: AbortSignal,
): Promise<string[] | undefined> {
  if (!items?.length) return undefined;
  const keys: string[] = [];
  for (const item of items) {
    keys.push(await uploadWorkspaceMediaReference(directory, item, signal));
  }
  return keys;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise(resolve => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

const pollNormalMaxDelayMs = 5000;
const pollRetryBackoffMs = [2000, 5000, 10000, 15000] as const;
const pollTransientFailureWindowMs = 10 * 60 * 1000;
const submitRecoverRetryDelaysMs = [2000, 4000] as const;

function isTransientCloudError(cause: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return false;
  const code = typeof (cause as { code?: unknown } | null)?.code === "string"
    ? (cause as { code: string }).code
    : "";
  if (code === "MEDIA_TASK_FAILED" || code === "MEDIA_TASK_CANCELLED" || code === "MEDIA_TASK_EXPIRED") {
    return false;
  }
  const status = typeof (cause as { status?: unknown } | null)?.status === "number"
    ? (cause as { status: number }).status
    : undefined;
  if (status !== undefined) {
    return status === 408 || status === 429 || status >= 500;
  }
  if (cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")) {
    return true;
  }
  return true;
}

function extractCloudTaskError(task: CloudMediaTaskResponse, fallback = "云端媒体生成任务执行失败"): string {
  if (typeof task.error === "string" && task.error.trim()) return task.error.trim();
  if (task.error && typeof task.error === "object" && typeof task.error.message === "string" && task.error.message.trim()) {
    return task.error.message.trim();
  }
  return fallback;
}

function normalizeCloudOutputs(
  task: Pick<CloudMediaTaskResponse, "outputs" | "url" | "video_url" | "audio_url" | "images" | "audios" | "result" | "data" | "urls">,
  mediaType: "image" | "video" | "audio",
): NonNullable<MediaGenerationCheckpoint["assets"]> {
  const outputs = Array.isArray(task.outputs) ? task.outputs : [];
  if (outputs.length) {
    return [...outputs]
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map(item => {
        const url = item.download_url || item.url;
        if (!url || !/^https?:\/\//i.test(url)) {
          invalid("云端返回的成片下载地址无效", 502);
        }
        return {
          type: "url" as const,
          mediaType,
          url,
          ...(item.mime_type ? { mimeType: item.mime_type } : {}),
          ...(item.object_key ? { objectKey: item.object_key } : {}),
          ...(item.sha256 ? { sha256: item.sha256 } : {}),
        };
      });
  }
  if (mediaType === "image") {
    const fallbackItems = Array.isArray(task.images) && task.images.length
      ? task.images
      : Array.isArray(task.data) && task.data.length
        ? task.data
        : [];
    if (fallbackItems.length) {
      return fallbackItems.map(item => {
        const url = item.download_url || item.url;
        if (!url || !/^https?:\/\//i.test(url)) {
          invalid("云端返回的图片下载地址无效", 502);
        }
        return {
          type: "url" as const,
          mediaType: "image",
          url,
          ...(item.mime_type ? { mimeType: item.mime_type } : {}),
          ...(item.object_key ? { objectKey: item.object_key } : {}),
          ...(item.sha256 ? { sha256: item.sha256 } : {}),
        };
      });
    }
    const fallbackUrls = Array.isArray(task.urls) ? task.urls.filter((item): item is string => typeof item === "string" && /^https?:\/\//i.test(item)) : [];
    if (fallbackUrls.length) {
      return fallbackUrls.map(url => ({
        type: "url" as const,
        mediaType: "image",
        url,
      }));
    }
  }
  const videoUrl = typeof task.video_url === "string" && /^https?:\/\//i.test(task.video_url)
    ? task.video_url
    : typeof task.url === "string" && /^https?:\/\//i.test(task.url)
      ? task.url
      : "";
  if (mediaType === "video" && videoUrl) {
    return [{
      type: "url" as const,
      mediaType: "video",
      url: videoUrl,
      mimeType: "video/mp4",
    }];
  }
  if (mediaType === "audio") {
    const audioItems = Array.isArray(task.audios) && task.audios.length
      ? task.audios
      : Array.isArray(task.result?.audios) && task.result.audios.length
        ? task.result.audios
        : [];
    if (audioItems.length) {
      return audioItems.map(item => {
        const url = item.download_url || item.url;
        if (!url || !/^https?:\/\//i.test(url)) {
          invalid("云端返回的音频下载地址无效", 502);
        }
        return {
          type: "url" as const,
          mediaType: "audio",
          url,
          mimeType: item.mime_type || "audio/mpeg",
          ...(item.object_key ? { objectKey: item.object_key } : {}),
          ...(item.sha256 ? { sha256: item.sha256 } : {}),
        };
      });
    }
    if (typeof task.audio_url === "string" && /^https?:\/\//i.test(task.audio_url)) {
      return [{
        type: "url" as const,
        mediaType: "audio",
        url: task.audio_url,
        mimeType: "audio/mpeg",
      }];
    }
  }
  invalid("云端任务完成但未返回任何生成结果", 502);
}

async function queryCloudTaskById(remoteTaskId: string, signal?: AbortSignal): Promise<CloudMediaTaskResponse> {
  return fetchCloudJson<CloudMediaTaskResponse>(`/v1/media/tasks/${encodeURIComponent(remoteTaskId)}`, {
    method: "GET",
    authenticated: true,
    timeoutMs: 20000,
    signal,
  });
}

async function findCloudTaskByClientTaskId(clientTaskId: string, signal?: AbortSignal): Promise<CloudMediaTaskResponse | null> {
  const raw = await fetchCloudJson<{ items?: CloudMediaTaskResponse[]; data?: CloudMediaTaskResponse[] } | CloudMediaTaskResponse[]>(
    "/v1/media/tasks",
    {
      method: "GET",
      authenticated: true,
      query: { client_task_id: clientTaskId, page: 1, page_size: 5 },
      timeoutMs: 20000,
      signal,
    },
  );
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : Array.isArray(raw.data) ? raw.data : [];
  return list.find(item => item.client_task_id === clientTaskId) ?? list[0] ?? null;
}

async function recoverSubmittedCloudTask(clientTaskId: string, signal?: AbortSignal): Promise<CloudMediaTaskResponse | null> {
  for (let attempt = 0; attempt <= submitRecoverRetryDelaysMs.length; attempt++) {
    signal?.throwIfAborted();
    try {
      const recovered = await findCloudTaskByClientTaskId(clientTaskId, signal);
      if (resolveRemoteTaskId(recovered)) {
        return recovered;
      }
    } catch (cause) {
      if (signal?.aborted) throw signal.reason ?? cause;
      if (!isTransientCloudError(cause, signal)) return null;
    }
    const waitMs = submitRecoverRetryDelaysMs[attempt];
    if (waitMs !== undefined) {
      await sleepWithAbort(waitMs, signal);
    }
  }
  return null;
}

async function pollCloudTaskUntilDone(
  remoteTaskId: string,
  mediaType: "image" | "video" | "audio",
  signal?: AbortSignal,
  onProgress?: (progress: number) => void,
): Promise<{ assets: NonNullable<MediaGenerationCheckpoint["assets"]>; draft?: ProviderTaskData; midjourney?: ProviderTaskData; music?: ProviderTaskData }> {
  let delayMs = 1500;
  let invalidStatusCount = 0;
  let transientFailureStartedAt: number | undefined;
  let transientFailureCount = 0;
  while (true) {
    signal?.throwIfAborted();
    let detail: CloudMediaTaskResponse;
    try {
      detail = await queryCloudTaskById(remoteTaskId, signal);
    } catch (cause) {
      if (signal?.aborted) throw signal.reason ?? cause;
      if (!isTransientCloudError(cause, signal)) throw cause;
      const now = Date.now();
      transientFailureStartedAt ??= now;
      transientFailureCount += 1;
      if (now - transientFailureStartedAt >= pollTransientFailureWindowMs) {
        const reason = cause instanceof Error && cause.message.trim() ? cause.message.trim() : "网络连接异常";
        throw Object.assign(
          new Error(`连续 10 分钟无法查询云端任务状态（${reason}），请检查网络后复查任务`),
          { status: 504, code: "MEDIA_TASK_POLL_TIMEOUT" },
        );
      }
      const backoffMs = pollRetryBackoffMs[Math.min(transientFailureCount - 1, pollRetryBackoffMs.length - 1)]!;
      await sleepWithAbort(backoffMs, signal);
      continue;
    }
    if (transientFailureStartedAt !== undefined) {
      transientFailureStartedAt = undefined;
      transientFailureCount = 0;
      delayMs = 2000;
    }
    const status = detail && typeof detail === "object" && !Array.isArray(detail) && typeof detail.status === "string"
      ? detail.status.trim().toLowerCase()
      : "";
    if (!status) {
      invalidStatusCount += 1;
      if (invalidStatusCount >= 3) {
        throw Object.assign(new Error("云端任务状态响应格式无效"), { status: 502, code: "MEDIA_TASK_FAILED" });
      }
      await sleepWithAbort(delayMs, signal);
      delayMs = Math.min(pollNormalMaxDelayMs, Math.round(delayMs * 1.35));
      continue;
    }
    invalidStatusCount = 0;
    if (typeof detail.progress === "number" && Number.isFinite(detail.progress)) {
      onProgress?.(Math.max(0, Math.min(100, Math.round(detail.progress))));
    }
    if (status === "succeeded" || status === "completed") {
      onProgress?.(100);
      getNewYingzoChannel().invalidateSessionCache();
      return {
        assets: normalizeCloudOutputs(detail, mediaType),
        draft: normalizeDraftMetaForProviderData(detail.draft),
        midjourney: normalizeMidjourneyMetaForProviderData(detail.midjourney),
        music: mediaType === "audio" ? normalizeMusicMetaForProviderData(detail) : undefined,
      };
    }
    if (status === "failed" || status === "error") {
      getNewYingzoChannel().invalidateSessionCache();
      throw Object.assign(new Error(extractCloudTaskError(detail)), { status: 502, code: "MEDIA_TASK_FAILED" });
    }
    if (status === "expired" || status === "timeout" || status === "timed_out") {
      getNewYingzoChannel().invalidateSessionCache();
      throw Object.assign(
        new Error(extractCloudTaskError(detail, "媒体生成任务已超时，预扣费用已自动退还")),
        { status: 504, code: "MEDIA_TASK_EXPIRED" },
      );
    }
    if (status === "cancelled" || status === "canceled") {
      getNewYingzoChannel().invalidateSessionCache();
      throw Object.assign(new Error("媒体生成任务已取消"), { status: 499, code: "MEDIA_TASK_CANCELLED" });
    }
    await sleepWithAbort(delayMs, signal);
    delayMs = Math.min(pollNormalMaxDelayMs, Math.round(delayMs * 1.35));
  }
}

function resolveFileMimeAndExt(
  mediaType: "image" | "video" | "audio",
  declaredMime?: string,
  responseMime?: string,
): { mimeType: string; ext: string } {
  const candidates = [responseMime, declaredMime, defaultMimeByType[mediaType]];
  for (const raw of candidates) {
    const base = (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const clean = mediaMimeAliases[base] ?? base;
    if (clean.startsWith(`${mediaType}/`) && mediaExtensions[clean]) {
      return { mimeType: clean, ext: mediaExtensions[clean]! };
    }
  }
  const fallback = defaultMimeByType[mediaType];
  return { mimeType: fallback, ext: mediaExtensions[fallback]! };
}

export async function generateMedia(
  cwd: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  signal?: AbortSignal,
  task?: MediaGenerationTask,
  onProviderData?: (providerData: ProviderTaskData) => void,
): Promise<GeneratedMedia[]> {
  const checkpoint = task?.checkpoint;
  let submitted = task?.resume === true || !!checkpoint?.providerData || checkpoint?.assetCount !== undefined || !!checkpoint?.files?.length;
  try {
    return await executeMedia(cwd, mediaType, request, signal, task, () => { submitted = true; }, onProviderData);
  } catch (cause) {
    if (!task || submitted) throw cause;
    const failure = cause instanceof Error ? cause : new Error(String(cause));
    notSubmittedFailures.add(failure);
    throw failure;
  }
}

async function executeMedia(
  cwd: string,
  mediaType: "image" | "video" | "audio",
  request: MediaGenerationRequest,
  signal: AbortSignal | undefined,
  task: MediaGenerationTask | undefined,
  markSubmitted: () => void,
  onProviderData?: (providerData: ProviderTaskData) => void,
): Promise<GeneratedMedia[]> {
  async function emitProviderData(providerData: ProviderTaskData) {
    onProviderData?.(providerData);
    await task?.save({ providerData });
  }
  signal?.throwIfAborted();
  const rawOtherForPrompt = getOtherRecord(request);
  const isDraftUpgrade = mediaType === "video" && Boolean(resolveDraftTaskId(rawOtherForPrompt));
  const isImageUpscale = isImageUpscaleRequest(mediaType, rawOtherForPrompt);
  const isSunoCustomInstrumental = mediaType === "audio"
    && isSunoMusicModel(request.modelId)
    && rawOtherForPrompt?.custom === true
    && rawOtherForPrompt?.instrumental === true;
  const skipMediaUpload = isDraftUpgrade || isImageUpscale;
  const allowEmptyPrompt = (mediaType === "image" && rawOtherForPrompt?.layer === true) || isDraftUpgrade || isImageUpscale || isSunoCustomInstrumental;
  if (!allowEmptyPrompt && !request.prompt.trim()) invalid("请输入生成提示词");
  const directory = await realpath(cwd);
  const outputDirectory = request.outputDirectory ?? "assets/generated";
  await resolveWorkspacePath(directory, outputDirectory, true);

  const checkpoint = task?.checkpoint;
  const saved = new Map<number, GeneratedMedia>();
  for (const file of checkpoint?.files ?? []) {
    const expectedExt = mediaExtensions[file.mimeType] ?? mediaExtensions[defaultMimeByType[mediaType]]!;
    const expected = join(outputDirectory, `${mediaType}${task!.taskId.replaceAll("-", "")}${file.index}.${expectedExt}`).replace(/\\/g, "/");
    if (file.path !== expected || file.mediaType !== mediaType) invalid("任务结果文件记录与原生成请求不匹配");
    const { path } = await resolveWorkspacePath(directory, file.path);
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size <= 0) invalid("任务结果文件已被修改，不能覆盖");
      saved.set(file.index, { path: file.path, mimeType: file.mimeType, mediaType });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (
    checkpoint?.assetCount
    && saved.size === checkpoint.assetCount
    && [...saved.keys()].every(index => index >= 0 && index < checkpoint.assetCount!)
  ) {
    return Array.from({ length: checkpoint.assetCount }, (_, index) => saved.get(index)!);
  }

  let remoteTaskId = typeof checkpoint?.providerData?.remoteTaskId === "string"
    ? checkpoint.providerData.remoteTaskId
    : "";
  const clientTaskId = typeof checkpoint?.providerData?.clientTaskId === "string"
    ? checkpoint.providerData.clientTaskId
    : task?.taskId ?? randomUUID();

  let assets = checkpoint?.assets;
  if (!assets?.length) {
    if (task?.resume) {
      if (!remoteTaskId) {
        // 崩溃发生在提交响应返回之前：先按 client_task_id 找回云端任务，防止重复提交扣费
        const recovered = await findCloudTaskByClientTaskId(clientTaskId, signal);
        const recoveredId = resolveRemoteTaskId(recovered);
        if (!recoveredId) {
          invalid("上次任务未在云端查到可恢复记录，请重新发起生成", 409);
        }
        remoteTaskId = recoveredId;
        await emitProviderData({ remoteTaskId, clientTaskId });
      }
      const polled = await pollCloudTaskUntilDone(remoteTaskId, mediaType, signal, task.onProgress);
      assets = polled.assets;
      if (polled.draft || polled.midjourney || polled.music) {
        await emitProviderData({
          remoteTaskId,
          clientTaskId,
          ...(polled.draft ? { draft: polled.draft } : {}),
          ...(polled.midjourney ? { midjourney: polled.midjourney } : {}),
          ...(polled.music ? { music: polled.music } : {}),
        });
      }
    } else {
      validateMediaGenerationRequest(mediaType, request);
      // 校验视频引用顺序（完全不依赖第三方供应商白名单，直接透传）
      const referenceOrder = mediaType === "video" && !skipMediaUpload ? request.referenceOrder : undefined;
      if (referenceOrder) {
        const media = { image: request.images, video: request.videos, audio: request.audios };
        for (const [index, reference] of referenceOrder.entries()) {
          const available = reference.type === "text" || ("index" in reference
            ? Number.isSafeInteger(reference.index) && reference.index >= 0 && !!media[reference.type]?.[reference.index]
            : !!request[reference.type]);
          if (!available) invalid(`参考 ${index + 1} 指向的素材不存在，请重新选择引用`);
        }
        for (const match of request.prompt.matchAll(/\{\{ref (\d+)\}\}/g)) {
          if (!referenceOrder[Number(match[1]) - 1]) invalid(`引用标记 ${match[0]} 没有对应素材，请重新选择引用`);
        }
      }

      // 轻量探测参考视频时长（与 /v1/media/quote 保持一致，异常或无 ffprobe 时优雅跳过不阻断）
      const videoDurations = !skipMediaUpload && (mediaType === "video" || mediaType === "audio") && request.videos?.length
        ? await probeVideoDurations(directory, request.videos, signal)
        : undefined;

      // 100% 本地流式直传 OSS transit/inputs/，零媒体流过网关
      const inputObjectKeys = skipMediaUpload ? undefined : await uploadReferences(directory, request.images, signal);
      const videosKeys = skipMediaUpload ? undefined : await uploadReferences(directory, request.videos, signal);
      const audiosKeys = skipMediaUpload ? undefined : await uploadReferences(directory, request.audios, signal);
      const firstFrameKey = !skipMediaUpload && request.firstFrame
        ? await uploadWorkspaceMediaReference(directory, request.firstFrame, signal)
        : undefined;
      const lastFrameKey = !skipMediaUpload && request.lastFrame
        ? await uploadWorkspaceMediaReference(directory, request.lastFrame, signal)
        : undefined;
      const rawOther = getOtherRecord(request);
      const maskPath = !skipMediaUpload && typeof rawOther?.maskPath === "string" ? rawOther.maskPath : undefined;
      const maskKey = maskPath
        ? await uploadWorkspaceMediaReference(directory, { path: maskPath, mimeType: "image/png" }, signal)
        : undefined;
      const negativePrompt = !skipMediaUpload && typeof rawOther?.negativePrompt === "string" ? rawOther.negativePrompt : undefined;
      const action = isImageUpscale ? "upscale" : rawOther?.retake === true ? "retake" : "generate";
      const taskType = mediaType === "video" && !skipMediaUpload ? resolveVideoTaskType(rawOther) : undefined;
      const frameModeOmitsRatio = mediaType === "video" && !skipMediaUpload && Boolean(request.firstFrame || request.lastFrame)
        ? await shouldOmitRatioInFrameMode(request.modelId, signal)
        : false;

      signal?.throwIfAborted();
      markSubmitted();
      let submittedTask: CloudMediaTaskResponse;
      try {
        submittedTask = await fetchCloudJson<CloudMediaTaskResponse>("/v1/media/tasks", {
          method: "POST",
          authenticated: true,
          headers: { "Idempotency-Key": clientTaskId },
          body: {
            client_task_id: clientTaskId,
            modality: mediaType,
            action,
            ...(taskType ? { task_type: taskType } : {}),
            model: request.modelId,
            input: isImageUpscale
              ? {}
              : isDraftUpgrade
                ? { prompt: "" }
                : isSunoCustomInstrumental && !request.prompt.trim()
                  ? {}
                  : {
                      prompt: request.prompt,
                      ...(negativePrompt ? { negative_prompt: negativePrompt } : {}),
                      ...(inputObjectKeys?.length ? { input_object_keys: inputObjectKeys } : {}),
                      ...(firstFrameKey ? { first_frame_key: firstFrameKey } : {}),
                      ...(lastFrameKey ? { last_frame_key: lastFrameKey } : {}),
                      ...(maskKey ? { mask_key: maskKey } : {}),
                      ...(videosKeys?.length ? { videos_keys: videosKeys } : {}),
                      ...(audiosKeys?.length ? { audios_keys: audiosKeys } : {}),
                      ...(referenceOrder?.length ? { reference_order: referenceOrder } : {}),
                    },
            input_meta: buildInputMeta(request, videoDurations),
            params: buildParamsPayload(mediaType, request, { frameModeOmitsRatio }),
          },
          timeoutMs: 60000,
          signal,
        });
      } catch (submitCause) {
        if (signal?.aborted || !isTransientCloudError(submitCause, signal)) {
          throw submitCause;
        }
        // 提交阶段发生超时或瞬时网络错误时，网关可能已按 Idempotency-Key 建单，先按 clientTaskId 找回并无缝衔接轮询
        const recovered = await recoverSubmittedCloudTask(clientTaskId, signal);
        if (!recovered) {
          throw submitCause;
        }
        submittedTask = recovered;
      }

      remoteTaskId = resolveRemoteTaskId(submittedTask);
      if (!remoteTaskId) {
        invalid("云端未返回有效的任务 ID", 502);
      }
      // 异步任务已创建并完成预扣费，立即失效本地余额缓存以便前端拉取最新可用余额与在途冻结额
      getNewYingzoChannel().invalidateSessionCache();
      await emitProviderData({ remoteTaskId, clientTaskId });
      const initialStatus = (submittedTask.status || "").trim().toLowerCase();
      if (initialStatus === "succeeded" || initialStatus === "completed") {
        task?.onProgress?.(100);
        assets = normalizeCloudOutputs(submittedTask, mediaType);
        const submittedDraft = normalizeDraftMetaForProviderData(submittedTask.draft);
        const submittedMidjourney = normalizeMidjourneyMetaForProviderData(submittedTask.midjourney);
        const submittedMusic = mediaType === "audio" ? normalizeMusicMetaForProviderData(submittedTask) : undefined;
        if (submittedDraft || submittedMidjourney || submittedMusic) {
          await emitProviderData({
            remoteTaskId,
            clientTaskId,
            ...(submittedDraft ? { draft: submittedDraft } : {}),
            ...(submittedMidjourney ? { midjourney: submittedMidjourney } : {}),
            ...(submittedMusic ? { music: submittedMusic } : {}),
          });
        }
      } else if (initialStatus === "failed" || initialStatus === "error") {
        throw Object.assign(new Error(extractCloudTaskError(submittedTask)), { status: 502, code: "MEDIA_TASK_FAILED" });
      } else if (initialStatus === "expired" || initialStatus === "timeout" || initialStatus === "timed_out") {
        throw Object.assign(
          new Error(extractCloudTaskError(submittedTask, "媒体生成任务已超时，预扣费用已自动退还")),
          { status: 504, code: "MEDIA_TASK_EXPIRED" },
        );
      } else if (initialStatus === "cancelled" || initialStatus === "canceled") {
        throw Object.assign(new Error("媒体生成任务已取消"), { status: 499, code: "MEDIA_TASK_CANCELLED" });
      } else {
        if (typeof submittedTask.progress === "number" && Number.isFinite(submittedTask.progress)) {
          task?.onProgress?.(Math.max(0, Math.min(100, Math.round(submittedTask.progress))));
        }
        const polled = await pollCloudTaskUntilDone(remoteTaskId, mediaType, signal, task?.onProgress);
        assets = polled.assets;
        if (polled.draft || polled.midjourney || polled.music) {
          await emitProviderData({
            remoteTaskId,
            clientTaskId,
            ...(polled.draft ? { draft: polled.draft } : {}),
            ...(polled.midjourney ? { midjourney: polled.midjourney } : {}),
            ...(polled.music ? { music: polled.music } : {}),
          });
        }
      }
    }

    if (!assets?.length) invalid("云端未返回生成结果", 502);
    if (checkpoint?.assetCount !== undefined && checkpoint.assetCount !== assets.length) {
      invalid("恢复任务的结果数量发生变化", 409);
    }
    await task?.save({ assetCount: assets.length, assets });
  }

  const written: string[] = [];
  const result: GeneratedMedia[] = [];
  let refreshed = false;

  try {
    for (let index = 0; index < assets.length; index++) {
      signal?.throwIfAborted();
      const existing = saved.get(index);
      if (existing) {
        result.push(existing);
        continue;
      }
      const asset = assets[index]!;
      const initialMeta = resolveFileMimeAndExt(mediaType, asset.mimeType);
      const output = await resolveWorkspacePath(directory, outputDirectory, true);
      const fileRel = join(
        outputDirectory,
        `${mediaType}${task ? `${task.taskId.replaceAll("-", "")}${index}` : createHash("sha256").update(randomUUID()).digest("hex").slice(0, 16)}.${initialMeta.ext}`,
      ).replace(/\\/g, "/");
      const { path: targetPath } = await resolveWorkspacePath(directory, fileRel, true);
      const release = lockWorkspaceFiles([targetPath]);
      try {
        await mkdir(output.path, { recursive: true });
        let downloaded: Awaited<ReturnType<typeof downloadUrlToFileStream>>;
        try {
          downloaded = await downloadUrlToFileStream({
            url: asset.url,
            targetPath,
            expectedSha256: asset.sha256,
            exclusive: true,
            signal,
          });
        } catch (cause) {
          if (refreshed || !remoteTaskId || (cause as { code?: string })?.code !== "MEDIA_ASSET_URL_EXPIRED") {
            throw cause;
          }
          // PresignGet 过期时重新查询一次云端任务刷新下载地址，不重提生成
          const detail = await queryCloudTaskById(remoteTaskId, signal);
          assets = normalizeCloudOutputs(detail, mediaType);
          refreshed = true;
          await task?.save({ assets });
          const nextAsset = assets[index];
          if (!nextAsset) invalid("恢复任务结果索引缺失", 409);
          downloaded = await downloadUrlToFileStream({
            url: nextAsset.url,
            targetPath,
            expectedSha256: nextAsset.sha256,
            exclusive: true,
            signal,
          });
        }

        const finalMeta = resolveFileMimeAndExt(mediaType, asset.mimeType, downloaded.contentType);
        const outputFile: GeneratedMedia = {
          path: relative(directory, targetPath).replace(/\\/g, "/"),
          mimeType: finalMeta.mimeType,
          mediaType,
        };
        if (task) {
          const fileRecord = { ...outputFile, index, hash: downloaded.sha256 };
          await task.save({ files: [...(checkpoint?.files ?? []).filter(item => item.index !== index), fileRecord] });
        }
        written.push(targetPath);
        result.push(outputFile);
      } finally {
        release();
      }
    }
    signal?.throwIfAborted();
    return result;
  } catch (err) {
    if (!task) {
      await Promise.all(written.map(filePath => unlink(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      })));
    }
    throw err;
  }
}
