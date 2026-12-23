import type { AudioMusicLimits, AudioScenario, AudioScenarioLimit, MediaModel, MediaModelVoice } from "@wauleflow/tools-scaffold/runtime";
import { fetchCloudJson, getStoredSession, onAuthSessionChanged } from "@/utils/auth";
import { thinkingLevels, type ReasoningEfforts, type ThinkingLevel } from "@/lib/modelReasoning";
import { reasoningEffortsSchema } from "@/utils/ai/provider";

export const cloudProviderId = "newYingzo";
export const cloudProviderLabel = "WauleFlow";
const catalogTtlMs = 30_000;

export type CloudTextModel = {
  id: string;
  label: string;
  protocol: "openai-completions" | "openai-responses" | "anthropic-messages";
  supportsVision: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoningEfforts?: false | Partial<Record<ThinkingLevel, string | null>>;
  description?: string;
  inputPricePerM?: number;
  outputPricePerM?: number;
  pricingSummary?: string;
};

export type CloudMediaModel = MediaModel & {
  supportsReferenceOrder?: boolean;
  supportsRetake?: boolean;
  supportsDraftMode?: boolean;
  supportsGridUpscale?: boolean;
  frameModeOmitsRatio?: boolean;
  description?: string;
  pricingSummary?: string;
};

export type AppModelCatalog = {
  effectiveTier?: string;
  textModels: CloudTextModel[];
  imageModels: CloudMediaModel[];
  videoModels: CloudMediaModel[];
  audioModels: CloudMediaModel[];
  fetchedAt: number;
};

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RawRecord : {};
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return list.length ? list : undefined;
}

function normalizeProtocol(raw: unknown): CloudTextModel["protocol"] {
  if (raw === "openai-responses" || raw === "anthropic-messages" || raw === "openai-completions") return raw;
  if (raw === "anthropic") return "anthropic-messages";
  if (raw === "responses") return "openai-responses";
  return "openai-completions";
}

function inferSupportsVision(id: string, item?: RawRecord): boolean {
  const capabilities = item ? asRecord(item.capabilities ?? item.model_info ?? item.modelInfo) : {};
  for (const candidate of [
    item?.supports_vision,
    item?.supportsVision,
    item?.vision,
    capabilities.supports_vision,
    capabilities.supportsVision,
    capabilities.vision,
  ]) {
    if (typeof candidate === "boolean") return candidate;
  }
  const modalities = asStringArray(
    item?.input_modalities ?? item?.inputModalities ?? item?.input
    ?? capabilities.input_modalities ?? capabilities.inputModalities ?? capabilities.input,
  );
  if (modalities?.length) {
    return modalities.some(entry => /^(image|vision|multimodal)$/i.test(entry.trim()));
  }
  const normalized = id.toLowerCase();
  if (/(?:^|[-_/.:])(?:vl|vision|omni)(?:$|[-_/.:\d])/.test(normalized)) return true;
  if (/(?:^|[-_/.:])deepseek-(?:chat|reasoner|r1|coder)(?:$|[-_/.:\d])/.test(normalized)) return false;
  if (/-(?:math|coder)(?:$|[-_/.:\d])/.test(normalized)) return false;
  return true;
}

function parseReasoningEfforts(raw: unknown, protocol: CloudTextModel["protocol"]): ReasoningEfforts | undefined {
  if (raw === false) return false;
  if (Array.isArray(raw)) {
    if (!raw.length) return false;
    const mapped: Partial<Record<ThinkingLevel, string | null>> = {};
    for (const entry of raw) {
      if (typeof entry !== "string") continue;
      const token = entry.trim().toLowerCase();
      if (!token) continue;
      if (token === "none" || token === "disabled" || token === "off") {
        mapped.off = protocol === "anthropic-messages" ? null : "none";
        continue;
      }
      if ((thinkingLevels as readonly string[]).includes(token)) {
        mapped[token as ThinkingLevel] = token;
      }
    }
    const parsed = reasoningEffortsSchema.safeParse(mapped);
    return parsed.success ? parsed.data : undefined;
  }
  if (raw && typeof raw === "object") {
    const parsed = reasoningEffortsSchema.safeParse(raw);
    return parsed.success ? parsed.data : undefined;
  }
  return undefined;
}

function parseTextModel(raw: unknown): CloudTextModel | null {
  const item = asRecord(raw);
  const id = asString(item.id ?? item.model_id ?? item.modelId).trim();
  if (!id) return null;
  const label = asString(item.label ?? item.display_name ?? item.name, id).trim() || id;
  const protocol = normalizeProtocol(item.protocol ?? item.api);
  const capabilities = asRecord(item.capabilities ?? item.model_info ?? item.modelInfo);
  const contextWindow = typeof item.context_window === "number"
    ? item.context_window
    : typeof item.contextWindow === "number" ? item.contextWindow : undefined;
  const maxOutputTokens = typeof item.max_output_tokens === "number"
    ? item.max_output_tokens
    : typeof item.maxOutputTokens === "number" ? item.maxOutputTokens : undefined;
  const reasoningEfforts = parseReasoningEfforts(
    item.reasoning_efforts ?? item.reasoningEfforts ?? capabilities.reasoning_efforts ?? capabilities.reasoningEfforts,
    protocol,
  );
  const inputPricePerM = typeof item.input_price_per_m === "number" && Number.isFinite(item.input_price_per_m)
    ? item.input_price_per_m
    : typeof item.inputPricePerM === "number" && Number.isFinite(item.inputPricePerM) ? item.inputPricePerM : undefined;
  const outputPricePerM = typeof item.output_price_per_m === "number" && Number.isFinite(item.output_price_per_m)
    ? item.output_price_per_m
    : typeof item.outputPricePerM === "number" && Number.isFinite(item.outputPricePerM) ? item.outputPricePerM : undefined;
  const pricingSummary = asString(item.pricing_summary ?? item.pricingSummary).trim();
  return {
    id,
    label,
    protocol,
    supportsVision: inferSupportsVision(id, item),
    ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
    ...(maxOutputTokens && maxOutputTokens > 0 ? { maxOutputTokens } : {}),
    ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
    ...(item.description && typeof item.description === "string" ? { description: item.description } : {}),
    ...(inputPricePerM !== undefined ? { inputPricePerM } : {}),
    ...(outputPricePerM !== undefined ? { outputPricePerM } : {}),
    ...(pricingSummary ? { pricingSummary } : {}),
  };
}

function normalizeDurationResolutionMap(raw: unknown): MediaModel["durationResolutionMap"] {
  if (!Array.isArray(raw)) return undefined;
  const rows: NonNullable<MediaModel["durationResolutionMap"]> = [];
  for (const entry of raw) {
    const row = asRecord(entry);
    const duration = Array.isArray(row.duration)
      ? row.duration.map(Number).filter(item => Number.isFinite(item) && item > 0)
      : [];
    const resolution = asStringArray(row.resolution) ?? [];
    if (!duration.length || !resolution.length) continue;
    const ratio = asStringArray(row.ratio);
    rows.push({
      duration,
      resolution,
      ...(ratio ? { ratio } : {}),
    });
  }
  return rows.length ? rows : undefined;
}

const audioScenarioSet = new Set<AudioScenario>(["text-reading", "omni-dubbing"]);
const videoDisallowedRuleFields = new Set(["seed", "generate_audio", "generateaudio", "audio", "sound"]);

function isDisallowedVideoRuleField(field: unknown): boolean {
  return typeof field === "string" && videoDisallowedRuleFields.has(field.trim().toLowerCase());
}

function stripVideoDisallowedRules(rules: unknown): unknown[] | undefined {
  if (!Array.isArray(rules)) return undefined;
  const filtered: unknown[] = [];
  for (const entry of rules) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      filtered.push(entry);
      continue;
    }
    const item = entry as Record<string, unknown>;
    if (isDisallowedVideoRuleField(item.field)) continue;
    let next = item;
    if (Array.isArray(item.children)) {
      const children = stripVideoDisallowedRules(item.children) ?? [];
      if (!children.length && typeof item.field !== "string") continue;
      next = { ...next, children };
    }
    if (Array.isArray(item.control)) {
      const control = item.control.map(branch => {
        if (!branch || typeof branch !== "object" || Array.isArray(branch)) return branch;
        const record = branch as Record<string, unknown>;
        return Array.isArray(record.rule)
          ? { ...record, rule: stripVideoDisallowedRules(record.rule) ?? [] }
          : record;
      });
      next = { ...next, control };
    }
    filtered.push(next);
  }
  return filtered.length ? filtered : undefined;
}

function cleanVoiceMeta(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "—" || trimmed === "-" || trimmed === "--") return undefined;
  return trimmed;
}

function asOptionalNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function normalizeAudioVoices(raw: unknown): MediaModelVoice[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const voices: MediaModelVoice[] = [];
  for (const entry of raw) {
    const row = asRecord(entry);
    const title = asString(row.title ?? row.name).trim();
    const voice = asString(row.voice ?? row.voice_id ?? row.voiceId ?? row.id).trim();
    if (!title || !voice) continue;
    const gender = cleanVoiceMeta(row.gender);
    const age = cleanVoiceMeta(row.age);
    const language = cleanVoiceMeta(row.language);
    const style = cleanVoiceMeta(row.style);
    voices.push({
      title,
      voice,
      ...(gender ? { gender } : {}),
      ...(age ? { age } : {}),
      ...(language ? { language } : {}),
      ...(style ? { style } : {}),
    });
  }
  return voices.length ? voices : undefined;
}

function normalizeAudioScenarios(raw: unknown, fallbackMode?: unknown): AudioScenario[] | undefined {
  const source = Array.isArray(raw) ? raw : Array.isArray(fallbackMode) ? fallbackMode : [];
  const scenarios: AudioScenario[] = [];
  for (const entry of source) {
    if (typeof entry !== "string") continue;
    const normalized = entry.trim() as AudioScenario;
    if (audioScenarioSet.has(normalized) && !scenarios.includes(normalized)) {
      scenarios.push(normalized);
    }
  }
  return scenarios.length ? scenarios : undefined;
}

function normalizeAudioScenarioLimits(raw: unknown): Partial<Record<AudioScenario, AudioScenarioLimit>> | undefined {
  const source = asRecord(raw);
  const limits: Partial<Record<AudioScenario, AudioScenarioLimit>> = {};
  for (const scenario of audioScenarioSet) {
    const entry = asRecord(source[scenario]);
    const maxPromptLength = asOptionalNonNegativeInt(entry.max_prompt_length ?? entry.maxPromptLength);
    if (!maxPromptLength) continue;
    const rawVoiceRequired = entry.voice_required ?? entry.voiceRequired;
    const voiceRequired = typeof rawVoiceRequired === "boolean" ? rawVoiceRequired : undefined;
    const maxImages = asOptionalNonNegativeInt(entry.max_images ?? entry.maxImages);
    const maxAudios = asOptionalNonNegativeInt(entry.max_audios ?? entry.maxAudios);
    const maxVideos = asOptionalNonNegativeInt(entry.max_videos ?? entry.maxVideos);
    const rawExclusive = entry.image_exclusive_with_audio_video ?? entry.imageExclusiveWithAudioVideo;
    const imageExclusiveWithAudioVideo = typeof rawExclusive === "boolean" ? rawExclusive : undefined;
    limits[scenario] = {
      maxPromptLength,
      ...(voiceRequired !== undefined ? { voiceRequired } : {}),
      ...(maxImages !== undefined ? { maxImages } : {}),
      ...(maxAudios !== undefined ? { maxAudios } : {}),
      ...(maxVideos !== undefined ? { maxVideos } : {}),
      ...(imageExclusiveWithAudioVideo !== undefined ? { imageExclusiveWithAudioVideo } : {}),
    };
  }
  return Object.keys(limits).length ? limits : undefined;
}

function normalizeAudioMusicLimits(raw: unknown): AudioMusicLimits | undefined {
  const source = asRecord(raw);
  const promptMaxChars = asOptionalNonNegativeInt(source.prompt_max_chars ?? source.promptMaxChars);
  const lyricsMaxChars = asOptionalNonNegativeInt(source.lyrics_max_chars ?? source.lyricsMaxChars);
  const styleMaxChars = asOptionalNonNegativeInt(source.style_max_chars ?? source.styleMaxChars);
  const titleMaxChars = asOptionalNonNegativeInt(source.title_max_chars ?? source.titleMaxChars);
  const negativeTagsMaxChars = asOptionalNonNegativeInt(source.negative_tags_max_chars ?? source.negativeTagsMaxChars);
  const minDurationSeconds = asOptionalNonNegativeInt(source.min_duration_seconds ?? source.minDurationSeconds);
  const maxDurationSeconds = asOptionalNonNegativeInt(source.max_duration_seconds ?? source.maxDurationSeconds);
  const out: AudioMusicLimits = {
    ...(promptMaxChars ? { promptMaxChars } : {}),
    ...(lyricsMaxChars ? { lyricsMaxChars } : {}),
    ...(styleMaxChars ? { styleMaxChars } : {}),
    ...(titleMaxChars ? { titleMaxChars } : {}),
    ...(negativeTagsMaxChars ? { negativeTagsMaxChars } : {}),
    ...(minDurationSeconds ? { minDurationSeconds } : {}),
    ...(maxDurationSeconds ? { maxDurationSeconds } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

export function isSunoMusicModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return normalized === "suno-v6" || normalized === "suno-v6.1";
}

export function isMuseVideo20Model(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase();
  return normalized === "muse-video-2.0"
    || normalized === "muse-video-2"
    || normalized === "muse-video-2-0"
    || normalized === "muse_video_2_0";
}

function parseMediaModel(raw: unknown, type: "image" | "video" | "audio"): CloudMediaModel | null {
  const item = asRecord(raw);
  const id = asString(item.id ?? item.model_id ?? item.modelId).trim();
  if (!id) return null;
  const label = asString(item.label ?? item.display_name ?? item.name, id).trim() || id;
  const capabilities = asRecord(item.capabilities ?? item.model_info ?? item.modelInfo);
  const imageSizes = asStringArray(item.image_sizes ?? item.imageSizes ?? capabilities.image_sizes ?? capabilities.imageSizes);
  const imageRatios = asStringArray(item.image_ratios ?? item.imageRatios ?? capabilities.image_ratios ?? capabilities.imageRatios);
  const rawDurationResolutionMap = normalizeDurationResolutionMap(
    item.duration_resolution_map ?? item.durationResolutionMap ?? capabilities.duration_resolution_map ?? capabilities.durationResolutionMap,
  );
  const filteredDurationResolutionMap = type === "video" && isMuseVideo20Model(id) && rawDurationResolutionMap
    ? rawDurationResolutionMap.flatMap(row => {
      const filteredDurations = row.duration.filter(item => item >= 4 && item <= 30);
      if (!filteredDurations.length) return [];
      if (!row.ratio?.length) {
        return [{ duration: filteredDurations, resolution: row.resolution }];
      }
      const filteredRatios = row.ratio.filter(entry => entry.trim().toLowerCase() !== "21:9");
      return [{
        duration: filteredDurations,
        resolution: row.resolution,
        ...(filteredRatios.length ? { ratio: filteredRatios } : {}),
      }];
    })
    : rawDurationResolutionMap;
  const durationResolutionMap = filteredDurationResolutionMap?.length ? filteredDurationResolutionMap : undefined;
  const mode = (item.mode ?? capabilities.mode) as MediaModel["mode"];
  // 所有视频模型默认由上游模型决定是否生成音频，不向客户端暴露视频音频开关。
  const audio = type === "video" ? undefined : (item.audio ?? capabilities.audio) as MediaModel["audio"];
  const voices = type === "audio" ? normalizeAudioVoices(item.voices ?? capabilities.voices) : undefined;
  const scenarios = type === "audio" ? normalizeAudioScenarios(item.scenarios ?? capabilities.scenarios, mode) : undefined;
  const scenarioLimits = type === "audio"
    ? normalizeAudioScenarioLimits(item.scenario_limits ?? item.scenarioLimits ?? capabilities.scenario_limits ?? capabilities.scenarioLimits)
    : undefined;
  const rawSupportsVoiceDesign = item.supports_voice_design ?? item.supportsVoiceDesign
    ?? capabilities.supports_voice_design ?? capabilities.supportsVoiceDesign;
  const supportsVoiceDesign = type === "audio" && typeof rawSupportsVoiceDesign === "boolean" ? rawSupportsVoiceDesign : undefined;
  const family = asString(item.family ?? capabilities.family).trim() || undefined;
  const rawSupportsMusicGeneration = item.supports_music_generation ?? item.supportsMusicGeneration
    ?? capabilities.supports_music_generation ?? capabilities.supportsMusicGeneration;
  const supportsMusicGeneration = type === "audio" && (
    typeof rawSupportsMusicGeneration === "boolean"
      ? rawSupportsMusicGeneration
      : isSunoMusicModel(id) || family?.toLowerCase() === "suno"
  );
  const musicLimits = type === "audio"
    ? normalizeAudioMusicLimits(item.music_limits ?? item.musicLimits ?? capabilities.music_limits ?? capabilities.musicLimits)
    : undefined;
  const rawRules = Array.isArray(item.rules) ? item.rules : Array.isArray(capabilities.rules) ? capabilities.rules : undefined;
  const filteredRules = type === "video" ? stripVideoDisallowedRules(rawRules) : rawRules;
  const rules = filteredRules?.length ? filteredRules as MediaModel["rules"] : undefined;
  const supportsReferenceOrder = Boolean(
    item.supports_reference_order ?? item.supportsReferenceOrder
    ?? capabilities.supports_reference_order ?? capabilities.supportsReferenceOrder,
  );
  const supportsRetake = Boolean(
    item.supports_retake ?? item.supportsRetake
    ?? capabilities.supports_retake ?? capabilities.supportsRetake,
  );
  const supportsDraftMode = type === "video" && Boolean(
    item.supports_draft_mode ?? item.supportsDraftMode
    ?? capabilities.supports_draft_mode ?? capabilities.supportsDraftMode,
  );
  const supportsGridUpscale = type === "image" && Boolean(
    item.supports_grid_upscale ?? item.supportsGridUpscale ?? item.grid_upscale ?? item.gridUpscale
    ?? capabilities.supports_grid_upscale ?? capabilities.supportsGridUpscale ?? capabilities.grid_upscale ?? capabilities.gridUpscale,
  );
  const rawFrameModeOmitsRatio = item.frame_mode_omits_ratio ?? item.frameModeOmitsRatio
    ?? capabilities.frame_mode_omits_ratio ?? capabilities.frameModeOmitsRatio;
  const frameModeOmitsRatio = type === "video" && (
    typeof rawFrameModeOmitsRatio === "boolean"
      ? rawFrameModeOmitsRatio
      : isMuseVideo20Model(id)
  );
  const pricingSummary = asString(item.pricing_summary ?? item.pricingSummary).trim();
  return {
    providerId: cloudProviderId,
    providerLabel: cloudProviderLabel,
    modelId: id,
    label,
    ...(family ? { family } : {}),
    type,
    supportsPrice: item.supports_price !== false && item.supportsPrice !== false,
    ...(rules ? { rules } : {}),
    ...(mode ? { mode } : {}),
    ...(durationResolutionMap ? { durationResolutionMap } : {}),
    ...(audio !== undefined ? { audio } : {}),
    ...(type === "image" ? { ...(imageSizes ? { imageSizes } : {}), ...(imageRatios ? { imageRatios } : {}) } : {}),
    ...(type === "audio" ? {
      ...(voices ? { voices } : {}),
      ...(scenarios ? { scenarios } : {}),
      ...(supportsVoiceDesign !== undefined ? { supportsVoiceDesign } : {}),
      ...(scenarioLimits ? { scenarioLimits } : {}),
      ...(supportsMusicGeneration ? { supportsMusicGeneration } : {}),
      ...(musicLimits ? { musicLimits } : {}),
    } : {}),
    supportsReferenceOrder,
    supportsRetake,
    ...(supportsDraftMode ? { supportsDraftMode } : {}),
    ...(supportsGridUpscale ? { supportsGridUpscale } : {}),
    ...(frameModeOmitsRatio ? { frameModeOmitsRatio } : {}),
    ...(typeof item.description === "string" ? { description: item.description } : {}),
    ...(pricingSummary ? { pricingSummary } : {}),
  } as CloudMediaModel;
}

let cachedCatalog: { data: AppModelCatalog; expiresAt: number } | null = null;
let pendingCatalog: Promise<AppModelCatalog> | null = null;

onAuthSessionChanged(() => {
  cachedCatalog = null;
});

export function invalidateAppCatalogCache() {
  cachedCatalog = null;
}

export async function shouldOmitRatioInFrameMode(modelId: string, signal?: AbortSignal): Promise<boolean> {
  if (isMuseVideo20Model(modelId)) return true;
  const normalized = modelId.trim().toLowerCase();
  const cached = cachedCatalog?.data.videoModels.find(item => item.modelId.trim().toLowerCase() === normalized);
  if (cached) return cached.frameModeOmitsRatio === true;
  try {
    const catalog = await getAppCatalog({ signal });
    return catalog.videoModels.some(
      item => item.modelId.trim().toLowerCase() === normalized && item.frameModeOmitsRatio === true,
    );
  } catch {
    return false;
  }
}

function emptyCatalog(): AppModelCatalog {
  return { textModels: [], imageModels: [], videoModels: [], audioModels: [], fetchedAt: Date.now() };
}

export async function getAppCatalog(options: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<AppModelCatalog> {
  const session = await getStoredSession();
  if (!session) {
    cachedCatalog = null;
    return emptyCatalog();
  }
  if (!options.fresh && cachedCatalog && cachedCatalog.expiresAt > Date.now()) {
    return cachedCatalog.data;
  }
  if (!pendingCatalog) {
    pendingCatalog = (async () => {
      try {
        const raw = await fetchCloudJson<RawRecord>("/v1/app/catalog", {
          method: "GET",
          authenticated: true,
          timeoutMs: 15000,
        });
        const textRaw = Array.isArray(raw.text_models) ? raw.text_models : Array.isArray(raw.textModels) ? raw.textModels : [];
        const imageRaw = Array.isArray(raw.image_models) ? raw.image_models : Array.isArray(raw.imageModels) ? raw.imageModels : [];
        const videoRaw = Array.isArray(raw.video_models) ? raw.video_models : Array.isArray(raw.videoModels) ? raw.videoModels : [];
        const audioRaw = Array.isArray(raw.audio_models) ? raw.audio_models : Array.isArray(raw.audioModels) ? raw.audioModels : [];
        const effectiveTier = asString(raw.effective_tier ?? raw.effectiveTier).trim();
        const catalog: AppModelCatalog = {
          ...(effectiveTier ? { effectiveTier } : {}),
          textModels: textRaw.map(parseTextModel).filter((item): item is CloudTextModel => item !== null),
          imageModels: imageRaw.map(item => parseMediaModel(item, "image")).filter((item): item is CloudMediaModel => item !== null),
          videoModels: videoRaw.map(item => parseMediaModel(item, "video")).filter((item): item is CloudMediaModel => item !== null),
          audioModels: audioRaw.map(item => parseMediaModel(item, "audio")).filter((item): item is CloudMediaModel => item !== null),
          fetchedAt: Date.now(),
        };
        cachedCatalog = { data: catalog, expiresAt: Date.now() + catalogTtlMs };
        return catalog;
      } catch (error) {
        if ((error as { status?: number })?.status === 401) {
          cachedCatalog = null;
          return emptyCatalog();
        }
        // 回退尝试 /v1/models 以便在仅配置文本渠道时仍可列出可用 LLM
        try {
          const fallback = await fetchCloudJson<{ id?: string }[] | { data?: { id?: string }[] }>("/v1/models", {
            method: "GET",
            authenticated: true,
            timeoutMs: 10000,
          });
          const list = Array.isArray(fallback) ? fallback : Array.isArray(fallback?.data) ? fallback.data : [];
          const catalog: AppModelCatalog = {
            textModels: list.flatMap((item): CloudTextModel[] => (
              typeof item?.id === "string" && item.id.trim()
                ? [{ id: item.id.trim(), label: item.id.trim(), protocol: "openai-completions", supportsVision: inferSupportsVision(item.id.trim()) }]
                : []
            )),
            imageModels: [],
            videoModels: [],
            audioModels: [],
            fetchedAt: Date.now(),
          };
          cachedCatalog = { data: catalog, expiresAt: Date.now() + catalogTtlMs };
          return catalog;
        } catch {
          throw error;
        }
      }
    })().finally(() => {
      pendingCatalog = null;
    });
  }
  const result = await pendingCatalog;
  options.signal?.throwIfAborted();
  return result;
}
