import { t } from "@/lib/i18n";
import { createHash, randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { mkdir, readFile, realpath, stat, unlink } from "@wauleflow/file";
import type { ProviderPrice, ProviderTaskData } from "@wauleflow/providers";
import type { GeneratedMedia, MediaGenerationRequest, MediaModel, MediaReference } from "@wauleflow/tools-scaffold/runtime";
import { fetchCloudJson } from "@/utils/auth";
import { getAppCatalog } from "@/utils/ai/catalog";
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
};

type CloudMediaImageItem = {
  url?: string;
  download_url?: string;
  mime_type?: string;
  object_key?: string;
  sha256?: string;
};

type CloudMediaTaskResponse = {
  id?: string;
  task_id?: string;
  object?: string;
  client_task_id?: string;
  task_type?: string;
  status: string;
  progress?: number;
  video_url?: string;
  outputs?: CloudMediaTaskOutput[];
  images?: CloudMediaImageItem[];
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

function buildInputMeta(request: MediaGenerationRequest, videoDurations?: number[]) {
  const durations = videoDurations?.filter(item => Number.isFinite(item) && item > 0);
  return {
    image_count: request.images?.length ?? 0,
    video_count: request.videos?.length ?? 0,
    audio_count: request.audios?.length ?? 0,
    has_first_frame: Boolean(request.firstFrame),
    has_last_frame: Boolean(request.lastFrame),
    ...(durations?.length ? { video_durations: durations } : {}),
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

function buildParamsPayload(mediaType: "image" | "video" | "audio", request: MediaGenerationRequest) {
  const other = getOtherRecord(request) ? { ...getOtherRecord(request)! } : {};
  delete other.maskPath;
  delete other.mask;
  delete other.negativePrompt;
  if (mediaType === "image") {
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
    const taskType = resolveVideoTaskType(other);
    delete other.task_type;
    delete other.taskType;
    const generateAudio = request.generateAudio !== undefined
      ? request.generateAudio
      : typeof other.generate_audio === "boolean"
        ? other.generate_audio
        : typeof other.generateAudio === "boolean"
          ? other.generateAudio
          : undefined;
    delete other.generate_audio;
    delete other.generateAudio;
    return {
      ...other,
      ...(taskType ? { task_type: taskType } : {}),
      ...(request.ratio ? { ratio: request.ratio } : {}),
      ...(request.resolution ? { resolution: request.resolution } : {}),
      ...(request.duration !== undefined ? { duration: request.duration } : {}),
      ...(generateAudio !== undefined ? { generate_audio: generateAudio } : {}),
      ...(request.mode !== undefined ? { mode: request.mode } : {}),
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
  const taskType = mediaType === "video" ? resolveVideoTaskType(getOtherRecord(request)) : undefined;
  const resolvedVideoDurations = mediaType === "video"
    ? (videoDurations?.length ? videoDurations : await probeVideoDurations(directory, request.videos, signal))
    : undefined;
  try {
    const raw = await fetchCloudJson<CloudQuoteResponse>("/v1/media/quote", {
      method: "POST",
      authenticated: true,
      body: {
        modality: mediaType,
        model: request.modelId,
        ...(taskType ? { task_type: taskType } : {}),
        params: buildParamsPayload(mediaType, request),
        input_meta: buildInputMeta(request, resolvedVideoDurations),
      },
      timeoutMs: 10000,
      signal,
    });
    if (typeof raw.estimated_cost !== "number" || !Number.isFinite(raw.estimated_cost)) return null;
    const rounded = Math.round(raw.estimated_cost * 10000) / 10000;
    const fixed2 = rounded.toFixed(2);
    const formattedPrice = Math.abs(rounded - Number(fixed2)) < 1e-6
      ? `¥${fixed2}`
      : `¥${rounded.toFixed(4).replace(/0+$/, "")}`;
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

function extractCloudTaskError(task: CloudMediaTaskResponse): string {
  if (typeof task.error === "string" && task.error.trim()) return task.error.trim();
  if (task.error && typeof task.error === "object" && typeof task.error.message === "string" && task.error.message.trim()) {
    return task.error.message.trim();
  }
  return "云端媒体生成任务执行失败";
}

function normalizeCloudOutputs(
  task: Pick<CloudMediaTaskResponse, "outputs" | "video_url" | "images" | "data" | "urls">,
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
  if (mediaType === "video" && typeof task.video_url === "string" && /^https?:\/\//i.test(task.video_url)) {
    return [{
      type: "url" as const,
      mediaType: "video",
      url: task.video_url,
      mimeType: "video/mp4",
    }];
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
      timeoutMs: 15000,
      signal,
    },
  );
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : Array.isArray(raw.data) ? raw.data : [];
  return list.find(item => item.client_task_id === clientTaskId) ?? list[0] ?? null;
}

async function pollCloudTaskUntilDone(
  remoteTaskId: string,
  mediaType: "image" | "video" | "audio",
  signal?: AbortSignal,
): Promise<NonNullable<MediaGenerationCheckpoint["assets"]>> {
  let delayMs = 1500;
  let invalidStatusCount = 0;
  while (true) {
    signal?.throwIfAborted();
    const detail = await queryCloudTaskById(remoteTaskId, signal);
    const status = detail && typeof detail === "object" && !Array.isArray(detail) && typeof detail.status === "string"
      ? detail.status.trim().toLowerCase()
      : "";
    if (!status) {
      invalidStatusCount += 1;
      if (invalidStatusCount >= 3) {
        throw Object.assign(new Error("云端任务状态响应格式无效"), { status: 502, code: "MEDIA_TASK_FAILED" });
      }
      await sleepWithAbort(delayMs, signal);
      delayMs = Math.min(5000, Math.round(delayMs * 1.35));
      continue;
    }
    invalidStatusCount = 0;
    if (status === "succeeded" || status === "completed") {
      getNewYingzoChannel().invalidateSessionCache();
      return normalizeCloudOutputs(detail, mediaType);
    }
    if (status === "failed" || status === "error") {
      getNewYingzoChannel().invalidateSessionCache();
      throw Object.assign(new Error(extractCloudTaskError(detail)), { status: 502, code: "MEDIA_TASK_FAILED" });
    }
    if (status === "cancelled" || status === "canceled") {
      getNewYingzoChannel().invalidateSessionCache();
      throw Object.assign(new Error("媒体生成任务已取消"), { status: 499, code: "MEDIA_TASK_CANCELLED" });
    }
    await sleepWithAbort(delayMs, signal);
    delayMs = Math.min(5000, Math.round(delayMs * 1.35));
  }
}

function resolveFileMimeAndExt(
  mediaType: "image" | "video" | "audio",
  declaredMime?: string,
  responseMime?: string,
): { mimeType: string; ext: string } {
  const candidates = [responseMime, declaredMime, defaultMimeByType[mediaType]];
  for (const raw of candidates) {
    const clean = (raw ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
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
): Promise<GeneratedMedia[]> {
  const checkpoint = task?.checkpoint;
  let submitted = task?.resume === true || !!checkpoint?.providerData || checkpoint?.assetCount !== undefined || !!checkpoint?.files?.length;
  try {
    return await executeMedia(cwd, mediaType, request, signal, task, () => { submitted = true; });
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
): Promise<GeneratedMedia[]> {
  signal?.throwIfAborted();
  const allowEmptyPrompt = mediaType === "image" && getOtherRecord(request)?.layer === true;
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
        await task.save({ providerData: { remoteTaskId, clientTaskId } });
      }
      assets = await pollCloudTaskUntilDone(remoteTaskId, mediaType, signal);
    } else {
      // 校验视频引用顺序（完全不依赖第三方供应商白名单，直接透传）
      const referenceOrder = mediaType === "video" ? request.referenceOrder : undefined;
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
      const videoDurations = mediaType === "video" && request.videos?.length
        ? await probeVideoDurations(directory, request.videos, signal)
        : undefined;

      // 100% 本地流式直传 OSS transit/inputs/，零媒体流过网关
      const inputObjectKeys = await uploadReferences(directory, request.images, signal);
      const videosKeys = await uploadReferences(directory, request.videos, signal);
      const audiosKeys = await uploadReferences(directory, request.audios, signal);
      const firstFrameKey = request.firstFrame
        ? await uploadWorkspaceMediaReference(directory, request.firstFrame, signal)
        : undefined;
      const lastFrameKey = request.lastFrame
        ? await uploadWorkspaceMediaReference(directory, request.lastFrame, signal)
        : undefined;
      const rawOther = getOtherRecord(request);
      const maskPath = typeof rawOther?.maskPath === "string" ? rawOther.maskPath : undefined;
      const maskKey = maskPath
        ? await uploadWorkspaceMediaReference(directory, { path: maskPath, mimeType: "image/png" }, signal)
        : undefined;
      const negativePrompt = typeof rawOther?.negativePrompt === "string" ? rawOther.negativePrompt : undefined;
      const action = rawOther?.retake === true ? "retake" : "generate";
      const taskType = mediaType === "video" ? resolveVideoTaskType(rawOther) : undefined;

      signal?.throwIfAborted();
      markSubmitted();
      const submittedTask = await fetchCloudJson<CloudMediaTaskResponse>("/v1/media/tasks", {
        method: "POST",
        authenticated: true,
        headers: { "Idempotency-Key": clientTaskId },
        body: {
          client_task_id: clientTaskId,
          modality: mediaType,
          action,
          ...(taskType ? { task_type: taskType } : {}),
          model: request.modelId,
          input: {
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
          params: buildParamsPayload(mediaType, request),
        },
        timeoutMs: 30000,
        signal,
      });

      remoteTaskId = resolveRemoteTaskId(submittedTask);
      if (!remoteTaskId) {
        invalid("云端未返回有效的任务 ID", 502);
      }
      // 异步任务已创建并完成预扣费，立即失效本地余额缓存以便前端拉取最新可用余额与在途冻结额
      getNewYingzoChannel().invalidateSessionCache();
      await task?.save({ providerData: { remoteTaskId, clientTaskId } });
      const initialStatus = (submittedTask.status || "").toLowerCase();
      if (initialStatus === "succeeded" || initialStatus === "completed") {
        assets = normalizeCloudOutputs(submittedTask, mediaType);
      } else {
        assets = await pollCloudTaskUntilDone(remoteTaskId, mediaType, signal);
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
