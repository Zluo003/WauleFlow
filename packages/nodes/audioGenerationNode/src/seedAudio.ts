import type { AudioScenario, AudioScenarioLimit, MediaModelVoice, NodeInputValue, NodeMediaModel } from "@wauleflow/nodes-scaffold/runtime";

export type SeedAudioMode = "omni-dubbing" | "voice-design" | "text-reading";

export interface VoiceDesignConfig {
  gender: string;
  age: string;
  accent: string;
  emotion: string;
  traits: string[];
  description: string;
}

export interface NormalizedAudioVoice {
  title: string;
  voice: string;
  gender: string;
  age: string;
  language: string;
  style: string;
  category: string;
  duplicate: boolean;
  disambiguator: string;
  displayLabel: string;
  searchText: string;
}

export interface AudioVoiceFilter {
  query?: string;
  category?: string;
  gender?: string;
  age?: string;
  language?: string;
}

export interface VoiceCategoryGroup {
  category: string;
  items: NormalizedAudioVoice[];
}

export interface VoiceCategoryTab {
  category: string;
  count: number;
}

export interface AudioReferenceSummary {
  imageCount: number;
  videoCount: number;
  audioCount: number;
  textCount: number;
  mediaCount: number;
  hasEmpty: boolean;
}

export interface SeedAudioValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
  promptLength: number;
  maxPromptLength: number;
}

export interface VoiceDesignPreset {
  id: string;
  label: string;
  config: VoiceDesignConfig;
}

export const otherVoiceCategory = "其他经典";
export const voiceStyleOrder = ["多情感", "情景演绎", "适合旁白", "广告口播", "知名 IP", otherVoiceCategory] as const;
export const voiceGenderOptions = ["男", "女"] as const;
export const voiceAgeOptions = ["幼儿", "少年", "青年", "中年", "老年"] as const;
export const voiceLanguageOptions = ["普通话", "中文方言"] as const;

export const seedAudioModeOptions: { value: SeedAudioMode; label: string; shortLabel: string; scenario: AudioScenario; summary: string }[] = [
  {
    value: "omni-dubbing",
    label: "多模态配音",
    shortLabel: "多模态配音",
    scenario: "omni-dubbing",
    summary: "支持参考视频、参考音频或参考图片，结合指令生成配音与环境音效",
  },
  {
    value: "voice-design",
    label: "音色设计",
    shortLabel: "音色设计",
    scenario: "omni-dubbing",
    summary: "按声线特征定制专属声音，可叠加最多 6 条参考音频塑造声线",
  },
  {
    value: "text-reading",
    label: "文本朗读",
    shortLabel: "文本朗读",
    scenario: "text-reading",
    summary: "选择官方音色直接朗读纯文本，上限 300 字",
  },
];

export const defaultSeedAudioLimits: Record<AudioScenario, Required<AudioScenarioLimit>> = {
  "text-reading": {
    maxPromptLength: 300,
    voiceRequired: true,
    maxImages: 0,
    maxAudios: 0,
    maxVideos: 0,
    imageExclusiveWithAudioVideo: false,
  },
  "omni-dubbing": {
    maxPromptLength: 10000,
    voiceRequired: false,
    maxImages: 1,
    maxAudios: 6,
    maxVideos: 1,
    imageExclusiveWithAudioVideo: true,
  },
};

export const voiceDesignGenders = ["男声", "女声", "中性"] as const;
export const voiceDesignAges = ["儿童", "少年", "青年", "中年", "老年"] as const;
export const voiceDesignAccents = ["标准普通话", "台湾腔", "粤语口音", "四川口音", "东北口音", "英文口音"] as const;
export const voiceDesignEmotions = ["温暖治愈", "沉稳磁性", "活泼元气", "悬疑紧张", "慷慨激昂", "温柔耳语", "幽默诙谐", "冷峻克制"] as const;
export const voiceDesignTraits = ["低沉沙哑", "清亮通透", "播音质感", "电影旁白", "自然口语", "节奏明快", "慢速抒情", "气声细腻"] as const;

export const voiceDesignPresets: VoiceDesignPreset[] = [
  {
    id: "suspenseNarrator",
    label: "电影悬疑旁白",
    config: {
      gender: "男声",
      age: "中年",
      accent: "标准普通话",
      emotion: "悬疑紧张",
      traits: ["低沉沙哑", "电影旁白", "慢速抒情"],
      description: "咬字克制有压迫感，停顿处留白带呼吸感",
    },
  },
  {
    id: "warmRadio",
    label: "温柔治愈女声",
    config: {
      gender: "女声",
      age: "青年",
      accent: "标准普通话",
      emotion: "温暖治愈",
      traits: ["清亮通透", "自然口语", "气声细腻"],
      description: "像深夜电台陪伴聊天，语调柔和微笑感强",
    },
  },
  {
    id: "energeticAd",
    label: "活力广告口播",
    config: {
      gender: "女声",
      age: "青年",
      accent: "标准普通话",
      emotion: "活泼元气",
      traits: ["清亮通透", "播音质感", "节奏明快"],
      description: "重音清晰有感染力，开场抓耳、收尾利落",
    },
  },
  {
    id: "epicCharacter",
    label: "霸气古风角色",
    config: {
      gender: "男声",
      age: "中年",
      accent: "标准普通话",
      emotion: "冷峻克制",
      traits: ["低沉沙哑", "电影旁白"],
      description: "胸腔共鸣厚重，气场威严，收音干脆不拖沓",
    },
  },
];

export function createEmptyVoiceDesign(): VoiceDesignConfig {
  return {
    gender: "",
    age: "",
    accent: "",
    emotion: "",
    traits: [],
    description: "",
  };
}

export function normalizeVoiceDesign(raw: unknown): VoiceDesignConfig {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const readText = (key: string) => typeof source[key] === "string" ? source[key].trim() : "";
  const traits = Array.isArray(source.traits)
    ? [...new Set(source.traits.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map(item => item.trim()))]
    : [];
  return {
    gender: readText("gender"),
    age: readText("age"),
    accent: readText("accent"),
    emotion: readText("emotion"),
    traits,
    description: readText("description"),
  };
}

export function isSeedAudioMode(value: unknown): value is SeedAudioMode {
  return value === "omni-dubbing" || value === "voice-design" || value === "text-reading";
}

export function isSeedAudioModel(model: Pick<NodeMediaModel, "modelId" | "scenarios"> | undefined): boolean {
  if (!model) return false;
  if (Array.isArray(model.scenarios) && (model.scenarios.includes("omni-dubbing") || model.scenarios.includes("text-reading"))) {
    return true;
  }
  return model.modelId.trim().toLowerCase() === "seed-audio-1.5";
}

export function getScenarioForMode(mode: SeedAudioMode): AudioScenario {
  return mode === "text-reading" ? "text-reading" : "omni-dubbing";
}

export function getScenarioLimit(model: Pick<NodeMediaModel, "scenarioLimits"> | undefined, scenario: AudioScenario): Required<AudioScenarioLimit> {
  const defaults = defaultSeedAudioLimits[scenario];
  const override = model?.scenarioLimits?.[scenario];
  return {
    maxPromptLength: typeof override?.maxPromptLength === "number" && override.maxPromptLength > 0 ? override.maxPromptLength : defaults.maxPromptLength,
    voiceRequired: override?.voiceRequired ?? defaults.voiceRequired,
    maxImages: override?.maxImages ?? defaults.maxImages,
    maxAudios: override?.maxAudios ?? defaults.maxAudios,
    maxVideos: override?.maxVideos ?? defaults.maxVideos,
    imageExclusiveWithAudioVideo: override?.imageExclusiveWithAudioVideo ?? defaults.imageExclusiveWithAudioVideo,
  };
}

function cleanVoiceMeta(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed === "—" || trimmed === "-" || trimmed === "--") return "";
  return trimmed;
}

export function normalizeAudioVoices(voices: readonly MediaModelVoice[] | undefined): NormalizedAudioVoice[] {
  if (!Array.isArray(voices) || !voices.length) return [];
  const rawList = voices
    .filter(item => item && typeof item.voice === "string" && item.voice.trim())
    .map(item => {
      const title = cleanVoiceMeta(item.title) || item.voice.trim();
      const voice = item.voice.trim();
      const gender = cleanVoiceMeta(item.gender);
      const age = cleanVoiceMeta(item.age);
      const language = cleanVoiceMeta(item.language);
      const style = cleanVoiceMeta(item.style);
      const category = style || otherVoiceCategory;
      return { title, voice, gender, age, language, style, category };
    });

  const titleCounts = new Map<string, number>();
  for (const item of rawList) {
    titleCounts.set(item.title, (titleCounts.get(item.title) ?? 0) + 1);
  }

  const primaryDisambiguator = (item: (typeof rawList)[number]) => item.style || "经典版";
  const disambiguatorCounts = new Map<string, number>();
  for (const item of rawList) {
    if ((titleCounts.get(item.title) ?? 0) <= 1) continue;
    const key = `${item.title}::${primaryDisambiguator(item)}`;
    disambiguatorCounts.set(key, (disambiguatorCounts.get(key) ?? 0) + 1);
  }

  const secondaryDisambiguator = (item: (typeof rawList)[number]) => {
    const base = primaryDisambiguator(item);
    const key = `${item.title}::${base}`;
    if ((disambiguatorCounts.get(key) ?? 0) <= 1) return base;
    const extra = [item.age, item.gender, item.language].filter(Boolean).join("·");
    return extra ? `${base}·${extra}` : `${base}#${item.voice.slice(-4)}`;
  };

  const finalCounts = new Map<string, number>();
  for (const item of rawList) {
    if ((titleCounts.get(item.title) ?? 0) <= 1) continue;
    const key = `${item.title}::${secondaryDisambiguator(item)}`;
    finalCounts.set(key, (finalCounts.get(key) ?? 0) + 1);
  }

  return rawList.map(item => {
    const duplicate = (titleCounts.get(item.title) ?? 0) > 1;
    let disambiguator = "";
    if (duplicate) {
      const candidate = secondaryDisambiguator(item);
      const key = `${item.title}::${candidate}`;
      disambiguator = (finalCounts.get(key) ?? 0) > 1 ? `${candidate}#${item.voice.slice(-4)}` : candidate;
    }
    const displayLabel = duplicate ? `${item.title} · ${disambiguator}` : item.title;
    const searchText = [item.title, item.voice, item.category, item.style, item.gender, item.age, item.language, disambiguator]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return {
      ...item,
      duplicate,
      disambiguator,
      displayLabel,
      searchText,
    };
  });
}

function getOrderedCategories(voices: readonly NormalizedAudioVoice[]): string[] {
  const existing = new Set(voices.map(item => item.category));
  const ordered: string[] = [];
  for (const style of voiceStyleOrder) {
    if (style !== otherVoiceCategory && existing.has(style)) ordered.push(style);
  }
  for (const category of existing) {
    if (category !== otherVoiceCategory && !ordered.includes(category)) ordered.push(category);
  }
  if (existing.has(otherVoiceCategory)) ordered.push(otherVoiceCategory);
  return ordered;
}

export function filterAudioVoices(voices: readonly NormalizedAudioVoice[], filter: AudioVoiceFilter): NormalizedAudioVoice[] {
  const tokens = (filter.query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const category = filter.category && filter.category !== "全部" ? filter.category : "";
  const gender = filter.gender && filter.gender !== "全部" ? filter.gender : "";
  const age = filter.age && filter.age !== "全部" ? filter.age : "";
  const language = filter.language && filter.language !== "全部" ? filter.language : "";

  return voices.filter(item => {
    if (category && item.category !== category) return false;
    if (gender && item.gender !== gender) return false;
    if (age && item.age !== age) return false;
    if (language && item.language !== language) return false;
    if (tokens.length && !tokens.every(token => item.searchText.includes(token))) return false;
    return true;
  });
}

export function groupVoicesByCategory(voices: readonly NormalizedAudioVoice[]): VoiceCategoryGroup[] {
  const groups = new Map<string, NormalizedAudioVoice[]>();
  for (const item of voices) {
    const list = groups.get(item.category);
    if (list) list.push(item);
    else groups.set(item.category, [item]);
  }
  return getOrderedCategories(voices).map(category => ({
    category,
    items: groups.get(category) ?? [],
  }));
}

export function getVoiceCategoryTabs(allVoices: readonly NormalizedAudioVoice[], filterWithoutCategory: Omit<AudioVoiceFilter, "category">): VoiceCategoryTab[] {
  const matched = filterAudioVoices(allVoices, filterWithoutCategory);
  const counts = new Map<string, number>();
  for (const item of matched) {
    counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  }
  const categories = getOrderedCategories(allVoices);
  return [
    { category: "全部", count: matched.length },
    ...categories.map(category => ({ category, count: counts.get(category) ?? 0 })),
  ];
}

export function resolveDefaultVoiceId(voices: readonly NormalizedAudioVoice[]): string {
  if (!voices.length) return "";
  const preferredTitles = ["精品有声书", "沉稳解说Pro", "灵动女声", "生动解说"];
  for (const title of preferredTitles) {
    const found = voices.find(item => item.title === title);
    if (found) return found.voice;
  }
  return voices[0]!.voice;
}

export function resolveVoiceSelection(voices: readonly NormalizedAudioVoice[], rawVoice: string): { voice: string; matched?: NormalizedAudioVoice } {
  const value = rawVoice.trim();
  if (!value || ["auto", "none", "自动", "自动音色"].includes(value.toLowerCase())) {
    return { voice: "" };
  }
  if (!voices.length) {
    return { voice: value };
  }
  const byId = voices.find(item => item.voice === value);
  if (byId) return { voice: byId.voice, matched: byId };
  const byDisplay = voices.find(item => item.displayLabel === value);
  if (byDisplay) return { voice: byDisplay.voice, matched: byDisplay };
  const byTitle = voices.filter(item => item.title === value);
  if (byTitle.length === 1) return { voice: byTitle[0]!.voice, matched: byTitle[0] };
  if (byTitle.length > 1) {
    const candidates = byTitle.map(item => `${item.displayLabel}（${item.voice}）`).join("、");
    throw new Error(`音色名称「${value}」存在多个同名版本，请改用 voice_id 精确指定：${candidates}`);
  }
  throw new Error(`当前模型不支持音色「${value}」，请先通过 getConfig 查询可用 voices 列表`);
}

export function hasVoiceDesignContent(design: VoiceDesignConfig): boolean {
  return Boolean(
    design.gender.trim()
    || design.age.trim()
    || design.accent.trim()
    || design.emotion.trim()
    || design.traits.length > 0
    || design.description.trim(),
  );
}

export function buildVoiceDesignSummary(design: VoiceDesignConfig): string {
  const parts = [design.gender, design.age, design.accent, design.emotion, ...design.traits].map(item => item.trim()).filter(Boolean);
  if (design.description.trim()) {
    const snippet = design.description.trim();
    parts.push(snippet.length > 18 ? `${snippet.slice(0, 18)}…` : snippet);
  }
  return parts.join(" · ");
}

export function buildVoiceDesignDirectives(design: VoiceDesignConfig): string {
  const specs: string[] = [];
  if (design.gender.trim()) specs.push(`性别：${design.gender.trim()}`);
  if (design.age.trim()) specs.push(`年龄段：${design.age.trim()}`);
  if (design.accent.trim()) specs.push(`语种与口音：${design.accent.trim()}`);
  if (design.emotion.trim()) specs.push(`情感风格：${design.emotion.trim()}`);
  if (design.traits.length) specs.push(`音色质感与表现力：${design.traits.join("、")}`);
  const lines: string[] = [];
  if (specs.length) lines.push(`${specs.join("；")}。`);
  if (design.description.trim()) lines.push(`补充声线特征：${design.description.trim()}`);
  return lines.join("\n");
}

export function buildVoiceDesignPayload(design: VoiceDesignConfig): Record<string, unknown> | undefined {
  if (!hasVoiceDesignContent(design)) return undefined;
  return {
    ...(design.gender.trim() ? { gender: design.gender.trim() } : {}),
    ...(design.age.trim() ? { age: design.age.trim() } : {}),
    ...(design.accent.trim() ? { accent: design.accent.trim() } : {}),
    ...(design.emotion.trim() ? { emotion: design.emotion.trim() } : {}),
    ...(design.traits.length ? { traits: [...design.traits] } : {}),
    ...(design.description.trim() ? { description: design.description.trim() } : {}),
  };
}

export function countPromptChars(text: string): number {
  return [...text.trim()].length;
}

export function composeBasePrompt(userPrompt: string, references: readonly Pick<NodeInputValue, "dataType" | "value">[]): string {
  return [
    userPrompt.trim(),
    ...references.flatMap((item, index) => (
      item.dataType === "STRING" && typeof item.value === "string" && item.value.trim()
        ? [`参考 ${index + 1}：\n${item.value.trim()}`]
        : []
    )),
  ].filter(Boolean).join("\n\n");
}

export function composeSeedAudioPrompt(
  mode: SeedAudioMode,
  userPrompt: string,
  references: readonly Pick<NodeInputValue, "dataType" | "value">[],
  voiceDesign: VoiceDesignConfig,
): string {
  const basePrompt = composeBasePrompt(userPrompt, references);
  if (mode !== "voice-design" || !hasVoiceDesignContent(voiceDesign)) return basePrompt;
  if (!basePrompt) return "";
  const directives = buildVoiceDesignDirectives(voiceDesign);
  return `【音色设计】\n${directives}\n\n【朗读台词与表演指令】\n${basePrompt}`;
}

export function summarizeAudioReferences(values: readonly Pick<NodeInputValue, "dataType" | "value">[]): AudioReferenceSummary {
  let imageCount = 0;
  let videoCount = 0;
  let audioCount = 0;
  let textCount = 0;
  let hasEmpty = false;
  for (const item of values) {
    if (item.value === undefined) hasEmpty = true;
    if (item.dataType === "IMAGE") imageCount++;
    else if (item.dataType === "VIDEO") videoCount++;
    else if (item.dataType === "AUDIO") audioCount++;
    else if (item.dataType === "STRING") textCount++;
  }
  return {
    imageCount,
    videoCount,
    audioCount,
    textCount,
    mediaCount: imageCount + videoCount + audioCount,
    hasEmpty,
  };
}

export function canConnectAudioReferences(
  model: Pick<NodeMediaModel, "modelId" | "scenarios" | "scenarioLimits"> | undefined,
  mode: SeedAudioMode,
  values: readonly Pick<NodeInputValue, "dataType">[],
): boolean {
  const summary = summarizeAudioReferences(values.map(item => ({ dataType: item.dataType, value: "" as never })));
  if (!isSeedAudioModel(model)) {
    return summary.videoCount === 0 && summary.imageCount + summary.audioCount <= 1;
  }
  const scenario = getScenarioForMode(mode);
  const limit = getScenarioLimit(model, scenario);
  if (scenario === "text-reading") {
    return summary.mediaCount === 0;
  }
  if (summary.imageCount > limit.maxImages) return false;
  if (summary.videoCount > limit.maxVideos) return false;
  if (summary.audioCount > limit.maxAudios) return false;
  if (limit.imageExclusiveWithAudioVideo && summary.imageCount > 0 && (summary.videoCount > 0 || summary.audioCount > 0)) {
    return false;
  }
  return true;
}

export interface VoiceDesignPatch {
  gender?: string;
  age?: string;
  accent?: string;
  emotion?: string;
  traits?: string[];
  description?: string;
  reset?: boolean;
}

export interface SeedAudioConfigPatch {
  mode?: SeedAudioMode;
  scenario?: AudioScenario;
  voice?: string;
  voiceDesign?: VoiceDesignPatch;
  other?: Record<string, unknown>;
}

export interface SeedAudioConfigState {
  audioMode: SeedAudioMode;
  voice: string;
  voiceDesign: VoiceDesignConfig;
}

export interface ResolvedSeedAudioPatch {
  audioMode: SeedAudioMode;
  voice: string;
  voiceDesign: VoiceDesignConfig;
  remainingOther?: Record<string, unknown>;
}

function cleanOptionalText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function cleanOptionalTraits(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = [...new Set(value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map(item => item.trim()))];
  return cleaned.length ? cleaned : undefined;
}

export function sanitizeVoiceDesignPatch(raw: unknown): VoiceDesignPatch | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const source = raw as Record<string, unknown>;
  const gender = cleanOptionalText(source.gender);
  const age = cleanOptionalText(source.age);
  const accent = cleanOptionalText(source.accent);
  const emotion = cleanOptionalText(source.emotion);
  const traits = cleanOptionalTraits(source.traits);
  const description = cleanOptionalText(source.description);
  const reset = source.reset === true;
  if (!gender && !age && !accent && !emotion && !traits && !description && !reset) return undefined;
  return {
    ...(gender ? { gender } : {}),
    ...(age ? { age } : {}),
    ...(accent ? { accent } : {}),
    ...(emotion ? { emotion } : {}),
    ...(traits ? { traits } : {}),
    ...(description ? { description } : {}),
    ...(reset ? { reset: true } : {}),
  };
}

export function resolveSeedAudioConfigPatch(
  model: Pick<NodeMediaModel, "modelId" | "scenarios" | "scenarioLimits" | "voices">,
  current: SeedAudioConfigState,
  patch: SeedAudioConfigPatch,
  sameModel: boolean,
): ResolvedSeedAudioPatch {
  const remainingOther: Record<string, unknown> = {};
  let otherScenario: AudioScenario | undefined;
  let otherVoiceDesign: VoiceDesignPatch | undefined;

  if (patch.other) {
    for (const [key, value] of Object.entries(patch.other)) {
      if (key === "scenario") {
        if (value === "text-reading" || value === "omni-dubbing") {
          otherScenario = value;
        } else if (value !== undefined && value !== null && value !== "") {
          throw new Error("scenario 仅支持 text-reading 或 omni-dubbing");
        }
        continue;
      }
      if (key === "voiceDesign") {
        otherVoiceDesign = sanitizeVoiceDesignPatch(value);
        continue;
      }
      remainingOther[key] = value;
    }
  }

  const effectiveScenario = patch.scenario ?? otherScenario;
  if (patch.scenario && otherScenario && patch.scenario !== otherScenario) {
    throw new Error("scenario 与 other.scenario 冲突，请保持一致");
  }

  const mergedDesignPatch = sanitizeVoiceDesignPatch({
    ...otherVoiceDesign,
    ...patch.voiceDesign,
    ...(patch.voiceDesign?.traits ? { traits: patch.voiceDesign.traits } : otherVoiceDesign?.traits ? { traits: otherVoiceDesign.traits } : {}),
    ...(patch.voiceDesign?.reset || otherVoiceDesign?.reset ? { reset: true } : {}),
  });

  const hasDesignContentPatch = Boolean(
    mergedDesignPatch && (
      mergedDesignPatch.gender
      || mergedDesignPatch.age
      || mergedDesignPatch.accent
      || mergedDesignPatch.emotion
      || mergedDesignPatch.traits?.length
      || mergedDesignPatch.description
    ),
  );

  if (patch.mode && effectiveScenario && getScenarioForMode(patch.mode) !== effectiveScenario) {
    throw new Error(`模式 ${patch.mode} 与场景 ${effectiveScenario} 不一致，文本朗读仅对应 text-reading，多模态配音与音色设计对应 omni-dubbing`);
  }
  if (effectiveScenario === "text-reading" && hasDesignContentPatch) {
    throw new Error("文本朗读模式不支持音色设计，请使用 voice-design 或 omni-dubbing");
  }

  let nextMode: SeedAudioMode = sameModel ? current.audioMode : "omni-dubbing";
  if (patch.mode) {
    nextMode = patch.mode;
  } else if (effectiveScenario) {
    nextMode = effectiveScenario === "text-reading"
      ? "text-reading"
      : (hasDesignContentPatch || (sameModel && current.audioMode === "voice-design" && !mergedDesignPatch?.reset))
        ? "voice-design"
        : "omni-dubbing";
  } else if (hasDesignContentPatch) {
    nextMode = "voice-design";
  }

  let nextDesign: VoiceDesignConfig = sameModel ? normalizeVoiceDesign(current.voiceDesign) : createEmptyVoiceDesign();
  if (mergedDesignPatch?.reset) {
    nextDesign = createEmptyVoiceDesign();
  }
  if (mergedDesignPatch) {
    nextDesign = {
      gender: mergedDesignPatch.gender ?? nextDesign.gender,
      age: mergedDesignPatch.age ?? nextDesign.age,
      accent: mergedDesignPatch.accent ?? nextDesign.accent,
      emotion: mergedDesignPatch.emotion ?? nextDesign.emotion,
      traits: mergedDesignPatch.traits ? [...mergedDesignPatch.traits] : nextDesign.traits,
      description: mergedDesignPatch.description ?? nextDesign.description,
    };
  }

  const normalizedVoices = normalizeAudioVoices(model.voices);
  let nextVoice = sameModel ? current.voice : "";
  if (nextVoice && normalizedVoices.length && !normalizedVoices.some(item => item.voice === nextVoice)) {
    nextVoice = "";
  }

  let explicitlyClearedVoice = false;
  if (patch.voice !== undefined) {
    const resolved = resolveVoiceSelection(normalizedVoices, patch.voice);
    nextVoice = resolved.voice;
    explicitlyClearedVoice = resolved.voice === "";
  }

  const targetScenario = getScenarioForMode(nextMode);
  const limit = getScenarioLimit(model, targetScenario);
  if (targetScenario === "text-reading" && limit.voiceRequired && !nextVoice) {
    if (explicitlyClearedVoice) {
      throw new Error("文本朗读模式必须指定一个官方音色，不能设为自动音色");
    }
    nextVoice = resolveDefaultVoiceId(normalizedVoices);
  }

  return {
    audioMode: nextMode,
    voice: nextVoice,
    voiceDesign: nextDesign,
    ...(Object.keys(remainingOther).length ? { remainingOther } : {}),
  };
}

export function validateSeedAudioGeneration(params: {
  model: Pick<NodeMediaModel, "modelId" | "scenarios" | "scenarioLimits" | "voices">;
  mode: SeedAudioMode;
  userPrompt: string;
  voice: string;
  voiceDesign: VoiceDesignConfig;
  references: readonly Pick<NodeInputValue, "dataType" | "value">[];
}): SeedAudioValidation {
  const scenario = getScenarioForMode(params.mode);
  const limit = getScenarioLimit(params.model, scenario);
  const summary = summarizeAudioReferences(params.references);
  const basePrompt = composeBasePrompt(params.userPrompt, params.references);
  const composedPrompt = composeSeedAudioPrompt(params.mode, params.userPrompt, params.references, params.voiceDesign);
  const promptLength = countPromptChars(composedPrompt);
  const errors: string[] = [];
  const warnings: string[] = [];

  const hasRelevantEmpty = scenario === "text-reading"
    ? params.references.some(item => item.dataType === "STRING" && item.value === undefined)
    : summary.hasEmpty;
  if (hasRelevantEmpty) {
    errors.push("引用节点暂无内容，请先补充引用内容");
  }

  if (scenario === "text-reading") {
    if (limit.voiceRequired && !params.voice.trim()) {
      errors.push("文本朗读模式必须选择一个官方音色");
    }
    if (summary.mediaCount > 0) {
      warnings.push("文本朗读不支持参考素材，本次生成不会发送已连入的参考图片/视频/音频，可切换至多模态配音");
    }
  } else {
    if (limit.imageExclusiveWithAudioVideo && summary.imageCount > 0 && (summary.videoCount > 0 || summary.audioCount > 0)) {
      errors.push("参考图片与参考视频、参考音频互斥，请移除参考图片或音视频后再生成");
    }
    if (summary.imageCount > limit.maxImages) {
      errors.push(`参考图片最多支持 ${limit.maxImages} 张，当前已连接 ${summary.imageCount} 张`);
    }
    if (summary.videoCount > limit.maxVideos) {
      errors.push(`参考视频最多支持 ${limit.maxVideos} 条，当前已连接 ${summary.videoCount} 条`);
    }
    if (summary.audioCount > limit.maxAudios) {
      errors.push(`参考音频最多支持 ${limit.maxAudios} 条，当前已连接 ${summary.audioCount} 条`);
    }
  }

  if (params.voice.trim() && Array.isArray(params.model.voices) && params.model.voices.length > 0) {
    if (!params.model.voices.some(item => item.voice === params.voice.trim())) {
      errors.push("当前所选音色不在该模型的可用音色列表中，请重新选择");
    }
  }

  if (!basePrompt) {
    errors.push(params.mode === "voice-design" && hasVoiceDesignContent(params.voiceDesign)
      ? "请输入需要该音色朗读的台词或表演指令"
      : params.mode === "text-reading"
        ? "请输入待朗读文本"
        : "请输入配音指令或待朗读文本");
  } else if (promptLength > limit.maxPromptLength) {
    errors.push(scenario === "text-reading"
      ? `当前朗读文本共 ${promptLength} 字，超过文本朗读 ${limit.maxPromptLength} 字上限，请精简文本或切换至多模态配音`
      : `当前提示词共 ${promptLength} 字，超过多模态配音 ${limit.maxPromptLength} 字上限，请精简内容`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    promptLength,
    maxPromptLength: limit.maxPromptLength,
  };
}
