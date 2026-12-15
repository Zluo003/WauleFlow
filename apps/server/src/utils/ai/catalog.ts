import type { MediaModel } from "@wauleflow/tools-scaffold/runtime";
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

function parseMediaModel(raw: unknown, type: "image" | "video" | "audio"): CloudMediaModel | null {
  const item = asRecord(raw);
  const id = asString(item.id ?? item.model_id ?? item.modelId).trim();
  if (!id) return null;
  const label = asString(item.label ?? item.display_name ?? item.name, id).trim() || id;
  const capabilities = asRecord(item.capabilities ?? item.model_info ?? item.modelInfo);
  const imageSizes = asStringArray(item.image_sizes ?? item.imageSizes ?? capabilities.image_sizes ?? capabilities.imageSizes);
  const imageRatios = asStringArray(item.image_ratios ?? item.imageRatios ?? capabilities.image_ratios ?? capabilities.imageRatios);
  const durationResolutionMap = normalizeDurationResolutionMap(
    item.duration_resolution_map ?? item.durationResolutionMap ?? capabilities.duration_resolution_map ?? capabilities.durationResolutionMap,
  );
  const mode = (item.mode ?? capabilities.mode) as MediaModel["mode"];
  const audio = (item.audio ?? capabilities.audio) as MediaModel["audio"];
  const voices = (item.voices ?? capabilities.voices) as MediaModel["voices"];
  const rawRules = Array.isArray(item.rules) ? item.rules : Array.isArray(capabilities.rules) ? capabilities.rules : undefined;
  const rules = rawRules?.length ? rawRules as MediaModel["rules"] : undefined;
  const supportsReferenceOrder = Boolean(
    item.supports_reference_order ?? item.supportsReferenceOrder
    ?? capabilities.supports_reference_order ?? capabilities.supportsReferenceOrder,
  );
  const supportsRetake = Boolean(
    item.supports_retake ?? item.supportsRetake
    ?? capabilities.supports_retake ?? capabilities.supportsRetake,
  );
  const pricingSummary = asString(item.pricing_summary ?? item.pricingSummary).trim();
  return {
    providerId: cloudProviderId,
    providerLabel: cloudProviderLabel,
    modelId: id,
    label,
    type,
    supportsPrice: item.supports_price !== false && item.supportsPrice !== false,
    ...(rules ? { rules } : {}),
    ...(mode ? { mode } : {}),
    ...(durationResolutionMap ? { durationResolutionMap } : {}),
    ...(audio !== undefined ? { audio } : {}),
    ...(type === "image" ? { ...(imageSizes ? { imageSizes } : {}), ...(imageRatios ? { imageRatios } : {}) } : {}),
    ...(type === "audio" && voices ? { voices } : {}),
    supportsReferenceOrder,
    supportsRetake,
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
