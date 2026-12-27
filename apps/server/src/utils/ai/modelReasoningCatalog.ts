import type {
  AnthropicMessagesCompat,
  KnownApi,
  Model,
  OpenAICompletionsCompat,
  OpenAIResponsesCompat,
} from "@earendil-works/pi-ai";
import type { ReasoningEfforts } from "@/lib/modelReasoning";

export type ModelProtocol = "openai-completions" | "openai-responses" | "anthropic-messages";
export type ModelCompat = OpenAICompletionsCompat | OpenAIResponsesCompat | AnthropicMessagesCompat;

export type ResolvedModelReasoning = {
  efforts: ReasoningEfforts;
  compat?: ModelCompat;
};

const officialProviders = new Set([
  "openai",
  "anthropic",
  "google",
  "zai",
  "deepseek",
  "moonshot",
  "alibaba",
  "xai",
  "mistral",
]);

const regionPrefixPattern = /^(?:us|eu|apac|jp|au|us-gov|global)\./;
const vendorDotPrefixPattern = /^(?:anthropic|openai|google)\./;
const nonTierSuffixPattern = /-(?:latest|free|nitro|online|preview|exp|experimental|beta|ga|openai-compact)$/;
const dateSuffixPattern = /-(?:20\d{2}-\d{2}-\d{2}|20\d{6}|2[5-9]\d{4})$/;
const lockedTierSuffixPattern = /-(?:none|off|non-thinking|no-thinking|disabled|minimal|low|medium|high|xhigh|max|tiered)$/;
const explicitNoThinkingSuffixPattern = /-(?:non-thinking|no-thinking)$/;
const thinkingSuffixPattern = /-(?:thinking|reasoning)$/;

const fiveTierEfforts: ReasoningEfforts = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

const fiveTierWithNoneEfforts: ReasoningEfforts = {
  off: "none",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

const openaiResponsesCompat: OpenAIResponsesCompat = {
  supportsStrictMode: true,
};

const claudeAdaptiveCompat: AnthropicMessagesCompat = {
  forceAdaptiveThinking: true,
  supportsMidConvoEffort: false,
  supportsTemperature: false,
  supportsStrictTools: true,
};

const anthropicAdaptiveOnlyCompat: AnthropicMessagesCompat = {
  forceAdaptiveThinking: true,
  supportsMidConvoEffort: false,
};

const zaiCompletionsCompat: OpenAICompletionsCompat = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  maxTokensField: "max_tokens",
  thinkingFormat: "zai",
};

const deepseekCompletionsCompat: OpenAICompletionsCompat = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  maxTokensField: "max_tokens",
  requiresReasoningContentOnAssistantMessages: true,
  thinkingFormat: "deepseek",
};

export function stripProviderPrefix(modelId: string): string {
  let id = modelId.normalize("NFKC").trim().toLowerCase();
  const colonIndex = id.indexOf(":");
  if (colonIndex >= 0) id = id.slice(0, colonIndex).trim();
  const slashIndex = id.lastIndexOf("/");
  if (slashIndex >= 0) id = id.slice(slashIndex + 1).trim();
  while (regionPrefixPattern.test(id)) id = id.replace(regionPrefixPattern, "");
  id = id.replace(vendorDotPrefixPattern, "");
  return id;
}

function stripNonTierAndDateSuffixes(value: string): string {
  let current = value;
  while (true) {
    const next = current
      .replace(dateSuffixPattern, "")
      .replace(nonTierSuffixPattern, "");
    if (next === current) return current;
    current = next;
  }
}

function normalizeFamilyAlias(value: string): string {
  let current = stripNonTierAndDateSuffixes(value);
  while (thinkingSuffixPattern.test(current)) {
    current = stripNonTierAndDateSuffixes(current.replace(thinkingSuffixPattern, ""));
  }
  return current
    .replace(/^gpt-(astra|sol|terra|luna)-(\d+(?:[.-]\d+)?)(?=-|$)/, "gpt-$2-$1")
    .replace(/^claude-(\d+(?:[.-]\d+)?)-(opus|sonnet|haiku|fable|mythos)(?=-|$)/, "claude-$2-$1");
}

function parseNormalizedModel(modelId: string) {
  const base = stripProviderPrefix(modelId)
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const cleaned = stripNonTierAndDateSuffixes(base);
  const lockedTier = lockedTierSuffixPattern.test(cleaned);
  const explicitNoThinking = explicitNoThinkingSuffixPattern.test(cleaned);
  const withoutTier = lockedTier ? cleaned.replace(lockedTierSuffixPattern, "") : cleaned;
  return {
    normalized: normalizeFamilyAlias(withoutTier),
    lockedTier,
    explicitNoThinking,
  };
}

function resolveGpt6Plus(normalized: string, protocol: string): ResolvedModelReasoning | undefined {
  const match = normalized.match(/^gpt-(\d+)(?:[.-](\d+))?(?:-(.+))?$/);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = match[2] ? Number(match[2]) : 0;
  const rest = match[3] ?? "";
  if (major < 6) return undefined;
  if (/(?:^|-)(?:image|audio|tts|transcribe|realtime|embedding)(?:-|$)/.test(rest)) {
    return { efforts: false };
  }
  const supportsOff = (major === 6 && minor === 0 && /^(?:sol|luna)(?:-|$)/.test(rest))
    || (major === 6 && minor === 1 && /^terra(?:-|$)/.test(rest))
    || /(?:^|-)(?:luna|terra|mini|nano)(?:-|$)/.test(rest);
  return {
    efforts: supportsOff ? fiveTierWithNoneEfforts : fiveTierEfforts,
    ...(protocol === "openai-responses" ? { compat: openaiResponsesCompat } : {}),
  };
}

function resolveClaude5Plus(normalized: string, protocol: string): ResolvedModelReasoning | undefined {
  const match = normalized.match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:[.-](\d+))?(?:-(.+))?$/);
  if (!match) return undefined;
  const tier = match[1]!;
  const major = Number(match[2]);
  const minor = match[3] ? Number(match[3]) : 0;
  if (major < 5) return undefined;
  const supportsOff = tier === "haiku" || (tier === "sonnet" && major === 5 && minor === 0);
  const efforts: ReasoningEfforts = supportsOff
    ? {
      off: protocol === "anthropic-messages" ? null : "none",
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    }
    : fiveTierEfforts;
  return {
    efforts,
    ...(protocol === "anthropic-messages" ? { compat: claudeAdaptiveCompat } : {}),
  };
}

function resolveGemini4Plus(normalized: string): ResolvedModelReasoning | undefined {
  const match = normalized.match(/^gemini-(\d+)(?:[.-](\d+))?(?:-(.+))?$/);
  if (!match) return undefined;
  const major = Number(match[1]);
  const rest = match[3] ?? "";
  if (major < 4) return undefined;
  if (/(?:^|-)(?:image|tts|embedding|live|audio)(?:-|$)/.test(rest)) {
    return { efforts: false };
  }
  if (/(?:^|-)flash(?:-|$)/.test(rest)) {
    return { efforts: { minimal: "minimal", low: "low", medium: "medium", high: "high" } };
  }
  if (/(?:^|-)(?:hydrogen|neon|ultra)(?:-|$)/.test(rest)) {
    return { efforts: { low: "low", medium: "medium", high: "high", xhigh: "xhigh" } };
  }
  return { efforts: { low: "low", medium: "medium", high: "high" } };
}

function resolveGlm52Plus(normalized: string, protocol: string): ResolvedModelReasoning | undefined {
  const match = normalized.match(/^glm-(\d+)(?:[.-](\d+))?(?:-(.+))?$/);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = match[2] ? Number(match[2]) : 0;
  const rest = match[3] ?? "";
  if (major < 5 || (major === 5 && minor < 2)) return undefined;
  if (/(?:^|-)(?:image|cogview|tts|asr|audio|embedding)(?:-|$)/.test(rest)) {
    return { efforts: false };
  }
  const compat: ModelCompat | undefined = protocol === "openai-completions"
    ? zaiCompletionsCompat
    : protocol === "anthropic-messages" ? anthropicAdaptiveOnlyCompat : undefined;
  if (major === 5 && minor === 2) {
    return { efforts: { off: "none", high: "high", max: "max" }, compat };
  }
  return { efforts: { low: "low", high: "high", max: "max" }, compat };
}

function resolveDeepSeek4Plus(normalized: string, protocol: string): ResolvedModelReasoning | undefined {
  const isFlashAlias = /^deepseek-flash(?:-|$)/.test(normalized);
  let rest = "";
  if (!isFlashAlias) {
    const match = normalized.match(/^deepseek-v(\d+)(?:[.-](\d+))?(?:-(.+))?$/);
    if (!match) return undefined;
    const major = Number(match[1]);
    if (major < 4) return undefined;
    rest = match[3] ?? "";
  }
  const offWire = protocol === "openai-completions" || protocol === "anthropic-messages" ? null : "none";
  const isPro = /(?:^|-)pro(?:-|$)/.test(rest);
  const efforts: ReasoningEfforts = isPro
    ? { off: offWire, high: "high", max: "max" }
    : { off: offWire, low: "low", high: "high", max: "max" };
  const compat: ModelCompat | undefined = protocol === "openai-completions"
    ? deepseekCompletionsCompat
    : protocol === "anthropic-messages" ? anthropicAdaptiveOnlyCompat : undefined;
  return { efforts, compat };
}

// ACT: 五大最新模型系列与同代版本前向规则；未命中时返回 undefined 交给内置模型表兜底。
export function resolveLatestModelReasoning(modelId: string, protocol: string): ResolvedModelReasoning | undefined {
  const { normalized, lockedTier, explicitNoThinking } = parseNormalizedModel(modelId);
  const resolved = resolveGpt6Plus(normalized, protocol)
    ?? resolveClaude5Plus(normalized, protocol)
    ?? resolveGemini4Plus(normalized)
    ?? resolveGlm52Plus(normalized, protocol)
    ?? resolveDeepSeek4Plus(normalized, protocol);
  if (resolved) {
    return lockedTier ? { ...resolved, efforts: false } : resolved;
  }
  if (explicitNoThinking) {
    return { efforts: false };
  }
  return undefined;
}

export function sanitizeBuiltinCompat(item: Model<KnownApi>, protocol: string): ModelCompat | undefined {
  if (item.api !== protocol || !item.compat) return undefined;
  if (protocol === "anthropic-messages") {
    const {
      allowedFallbackModels: _allowedFallbackModels,
      sendSessionAffinityHeaders: _sendSessionAffinityHeaders,
      ...rest
    } = item.compat as AnthropicMessagesCompat;
    return { ...rest, supportsMidConvoEffort: false };
  }
  if (protocol === "openai-completions") {
    const {
      openRouterRouting: _openRouterRouting,
      vercelGatewayRouting: _vercelGatewayRouting,
      ...rest
    } = item.compat as OpenAICompletionsCompat;
    return rest;
  }
  return { ...(item.compat as OpenAIResponsesCompat) };
}

export function selectBuiltinReasoningModels(
  builtinModels: readonly Model<KnownApi>[],
  modelId: string,
  providerId: string,
  protocol: string,
) {
  let matches = builtinModels.filter(item => item.id === modelId);
  if (!matches.length) {
    const stripped = stripProviderPrefix(modelId);
    if (stripped && stripped !== modelId) {
      matches = builtinModels.filter(item => item.id.toLowerCase() === stripped);
    }
  }
  if (!matches.length) {
    return { candidates: [] as Model<KnownApi>[], compat: undefined as ModelCompat | undefined };
  }
  const exact = matches.find(item => item.provider.toLowerCase() === providerId.toLowerCase() && item.api === protocol);
  if (exact) {
    return { candidates: [exact], compat: sanitizeBuiltinCompat(exact, protocol) };
  }
  const officialSameApi = matches.filter(item => officialProviders.has(item.provider.toLowerCase()) && item.api === protocol);
  if (officialSameApi.length) {
    return {
      candidates: officialSameApi,
      compat: officialSameApi.length === 1 ? sanitizeBuiltinCompat(officialSameApi[0]!, protocol) : undefined,
    };
  }
  const officialAnyApi = matches.filter(item => officialProviders.has(item.provider.toLowerCase()));
  if (officialAnyApi.length) {
    const compatMatch = officialAnyApi.find(item => item.api === protocol);
    return {
      candidates: officialAnyApi,
      compat: compatMatch ? sanitizeBuiltinCompat(compatMatch, protocol) : undefined,
    };
  }
  const sameApi = matches.find(item => item.api === protocol);
  return {
    candidates: matches,
    compat: sameApi ? sanitizeBuiltinCompat(sameApi, protocol) : undefined,
  };
}
