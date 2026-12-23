import type { AudioMusicLimits, NodeInputValue, NodeMediaModel, NodeMediaResult } from "@wauleflow/nodes-scaffold/runtime";
import { composeBasePrompt, countPromptChars, summarizeAudioReferences } from "./seedAudio";

export type SunoVocalGender = "" | "Male" | "Female";

export interface SunoMusicConfig {
  custom: boolean;
  instrumental: boolean;
  style: string;
  title: string;
  negativeTags: string;
  vocalGender: SunoVocalGender;
  duration?: number;
}

export interface SunoMusicConfigPatch {
  custom?: boolean;
  instrumental?: boolean;
  style?: string;
  tags?: string;
  title?: string;
  negativeTags?: string;
  negative_tags?: string;
  vocalGender?: string;
  vocal_gender?: string;
  duration?: number | null;
  other?: Record<string, unknown>;
}

export interface MusicTrackItem {
  fileUrl: string;
  mimeType: string;
  index: number;
  title?: string;
  tags?: string;
  lyrics?: string;
  durationMs?: number;
}

export type SunoPromptTab = "prompt" | "style" | "negativeTags";

export interface SunoMusicValidation {
  valid: boolean;
  errors: string[];
  invalidTab?: SunoPromptTab;
  promptLength: number;
  maxPromptLength: number;
  styleLength: number;
  maxStyleLength: number;
  negativeTagsLength: number;
  maxNegativeTagsLength: number;
}

export const defaultSunoMusicLimits: Required<AudioMusicLimits> = {
  promptMaxChars: 3000,
  lyricsMaxChars: 5000,
  styleMaxChars: 1000,
  titleMaxChars: 80,
  negativeTagsMaxChars: 1000,
  minDurationSeconds: 10,
  maxDurationSeconds: 360,
};

export const sunoModeOptions = [
  { label: "灵感模式", value: false },
  { label: "自定义", value: true },
] as const;

export const sunoVocalGenderOptions: { label: string; value: SunoVocalGender }[] = [
  { label: "默认", value: "" },
  { label: "男声", value: "Male" },
  { label: "女声", value: "Female" },
];

const disallowedMusicParamKeys = new Set([
  "max_mode",
  "maxmode",
  "custom_model_id",
  "custommodelid",
  "persona_id",
  "personaid",
  "auto_lyrics",
  "autolyrics",
]);

export function createDefaultSunoMusicConfig(): SunoMusicConfig {
  return {
    custom: false,
    instrumental: false,
    style: "",
    title: "",
    negativeTags: "",
    vocalGender: "",
    duration: undefined,
  };
}

export function isSunoMusicModel(model: Pick<NodeMediaModel, "modelId" | "family" | "supportsMusicGeneration"> | undefined): boolean {
  if (!model) return false;
  if (model.supportsMusicGeneration === true) return true;
  if (model.family?.trim().toLowerCase() === "suno") return true;
  const normalized = model.modelId.trim().toLowerCase();
  return normalized === "suno-v6" || normalized === "suno-v6.1";
}

export function getMusicLimits(model: Pick<NodeMediaModel, "musicLimits"> | undefined): Required<AudioMusicLimits> {
  const override = model?.musicLimits;
  const positiveInt = (value: number | undefined, fallback: number) =>
    typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
  return {
    promptMaxChars: positiveInt(override?.promptMaxChars, defaultSunoMusicLimits.promptMaxChars),
    lyricsMaxChars: positiveInt(override?.lyricsMaxChars, defaultSunoMusicLimits.lyricsMaxChars),
    styleMaxChars: positiveInt(override?.styleMaxChars, defaultSunoMusicLimits.styleMaxChars),
    titleMaxChars: positiveInt(override?.titleMaxChars, defaultSunoMusicLimits.titleMaxChars),
    negativeTagsMaxChars: positiveInt(override?.negativeTagsMaxChars, defaultSunoMusicLimits.negativeTagsMaxChars),
    minDurationSeconds: positiveInt(override?.minDurationSeconds, defaultSunoMusicLimits.minDurationSeconds),
    maxDurationSeconds: positiveInt(override?.maxDurationSeconds, defaultSunoMusicLimits.maxDurationSeconds),
  };
}

export function normalizeVocalGender(raw: unknown, strict = false): SunoVocalGender {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw === "string") {
    const token = raw.trim().toLowerCase();
    if (!token || token === "auto" || token === "default" || token === "默认" || token === "自动") return "";
    if (token === "male" || token === "m" || token === "男" || token === "男声") return "Male";
    if (token === "female" || token === "f" || token === "女" || token === "女声") return "Female";
  }
  if (strict) throw new Error("人声性别仅支持 Male（男声）、Female（女声）或默认留空");
  return "";
}

export function normalizeSunoMusicConfig(raw: unknown): SunoMusicConfig {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const duration = typeof source.duration === "number" && Number.isInteger(source.duration) && source.duration > 0
    ? source.duration
    : undefined;
  return {
    custom: source.custom === true,
    instrumental: source.instrumental === true,
    style: typeof source.style === "string" ? source.style : "",
    title: typeof source.title === "string" ? source.title : "",
    negativeTags: typeof source.negativeTags === "string" ? source.negativeTags : "",
    vocalGender: normalizeVocalGender(source.vocalGender, false),
    duration,
  };
}

export function composeSunoStyle(style: string): string {
  return style.trim();
}

export function composeSunoPrompt(
  _config: SunoMusicConfig,
  userPrompt: string,
  references: readonly Pick<NodeInputValue, "dataType" | "value">[],
): string {
  return composeBasePrompt(userPrompt, references);
}

export function buildSunoMusicOtherPayload(
  config: SunoMusicConfig,
  effectiveStyle: string,
): Record<string, unknown> {
  const title = config.title.trim();
  const negativeTags = config.negativeTags.trim();
  const vocalGender = normalizeVocalGender(config.vocalGender, false);
  return {
    custom: config.custom,
    instrumental: config.instrumental,
    ...(config.custom && effectiveStyle ? { style: effectiveStyle } : {}),
    ...(config.custom && title ? { title } : {}),
    ...(config.custom && negativeTags ? { negative_tags: negativeTags } : {}),
    ...(!config.instrumental && vocalGender ? { vocal_gender: vocalGender } : {}),
    ...(config.custom && config.duration !== undefined ? { duration: config.duration } : {}),
  };
}

export function validateSunoMusicGeneration(params: {
  model: Pick<NodeMediaModel, "modelId" | "musicLimits">;
  config: SunoMusicConfig;
  userPrompt: string;
  references: readonly Pick<NodeInputValue, "dataType" | "value">[];
}): SunoMusicValidation {
  const limits = getMusicLimits(params.model);
  const summary = summarizeAudioReferences(params.references);
  const effectivePrompt = composeSunoPrompt(params.config, params.userPrompt, params.references);
  const effectiveStyle = composeSunoStyle(params.config.style);
  const promptLength = countPromptChars(effectivePrompt);
  const styleLength = countPromptChars(effectiveStyle);
  const negativeTagsLength = countPromptChars(params.config.negativeTags);
  const maxPromptLength = params.config.custom ? limits.lyricsMaxChars : limits.promptMaxChars;
  const errors: string[] = [];
  let invalidTab: SunoPromptTab | undefined;

  if (summary.mediaCount > 0) {
    errors.push("Suno 音乐模型不支持参考图片、视频或音频，请移除非文本参考素材");
  }
  if (params.references.some(item => item.dataType === "STRING" && item.value === undefined)) {
    errors.push("引用文本节点暂无内容，请先补充文本内容");
  }

  if (!params.config.custom) {
    if (promptLength <= 0) {
      errors.push("请输入音乐灵感描述");
    } else if (promptLength > limits.promptMaxChars) {
      errors.push(`灵感描述共 ${promptLength} 字，超过 ${limits.promptMaxChars} 字上限`);
    }
  } else {
    if (styleLength <= 0) {
      errors.push("自定义模式请输入风格词");
      invalidTab ??= "style";
    } else if (styleLength > limits.styleMaxChars) {
      errors.push(`风格词共 ${styleLength} 字，超过 ${limits.styleMaxChars} 字上限`);
      invalidTab ??= "style";
    }
    if (!params.config.instrumental) {
      if (promptLength <= 0) {
        errors.push("自定义歌曲模式请输入歌词，或开启纯音乐开关");
        invalidTab ??= "prompt";
      } else if (promptLength > limits.lyricsMaxChars) {
        errors.push(`歌词共 ${promptLength} 字，超过 ${limits.lyricsMaxChars} 字上限`);
        invalidTab ??= "prompt";
      }
    } else if (promptLength > limits.lyricsMaxChars) {
      errors.push(`结构指令共 ${promptLength} 字，超过 ${limits.lyricsMaxChars} 字上限`);
      invalidTab ??= "prompt";
    }
    const titleLength = countPromptChars(params.config.title);
    if (titleLength > limits.titleMaxChars) {
      errors.push(`歌曲标题共 ${titleLength} 字，超过 ${limits.titleMaxChars} 字上限`);
    }
    if (negativeTagsLength > limits.negativeTagsMaxChars) {
      errors.push(`排除风格共 ${negativeTagsLength} 字，超过 ${limits.negativeTagsMaxChars} 字上限`);
      invalidTab ??= "negativeTags";
    }
    if (
      params.config.duration !== undefined
      && (!Number.isInteger(params.config.duration) || params.config.duration < limits.minDurationSeconds || params.config.duration > limits.maxDurationSeconds)
    ) {
      errors.push(`目标时长须为 ${limits.minDurationSeconds} 至 ${limits.maxDurationSeconds} 秒的整数`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    ...(invalidTab ? { invalidTab } : {}),
    promptLength,
    maxPromptLength,
    styleLength,
    maxStyleLength: limits.styleMaxChars,
    negativeTagsLength,
    maxNegativeTagsLength: limits.negativeTagsMaxChars,
  };
}

export function resolveSunoMusicConfigPatch(
  model: Pick<NodeMediaModel, "modelId" | "musicLimits">,
  current: SunoMusicConfig,
  patch: SunoMusicConfigPatch,
  sameModel: boolean,
): SunoMusicConfig {
  const limits = getMusicLimits(model);
  const next: SunoMusicConfig = sameModel ? { ...normalizeSunoMusicConfig(current) } : createDefaultSunoMusicConfig();
  const other = patch.other ?? {};

  for (const [key, value] of Object.entries(other)) {
    if (disallowedMusicParamKeys.has(key.trim().toLowerCase()) && value !== undefined && value !== null && value !== "" && value !== false) {
      throw new Error(`Suno V6 / V6.1 暂不支持参数 ${key}`);
    }
  }

  const readOtherBoolean = (key: string) => (typeof other[key] === "boolean" ? other[key] : undefined);
  const readOtherString = (...keys: string[]) => {
    for (const key of keys) {
      if (typeof other[key] === "string") return other[key];
    }
    return undefined;
  };

  const custom = patch.custom ?? readOtherBoolean("custom");
  if (custom !== undefined) next.custom = custom;

  const instrumental = patch.instrumental ?? readOtherBoolean("instrumental");
  if (instrumental !== undefined) next.instrumental = instrumental;

  if (patch.style !== undefined && patch.tags !== undefined && patch.style.trim() !== patch.tags.trim()) {
    throw new Error("style 与 tags 均为风格词参数，同时传入时值必须一致");
  }
  const style = patch.style ?? patch.tags ?? readOtherString("style", "tags");
  if (style !== undefined) {
    if (countPromptChars(style) > limits.styleMaxChars) {
      throw new Error(`风格词不能超过 ${limits.styleMaxChars} 字`);
    }
    next.style = style;
  }

  const title = patch.title ?? readOtherString("title");
  if (title !== undefined) {
    if (countPromptChars(title) > limits.titleMaxChars) {
      throw new Error(`歌曲标题不能超过 ${limits.titleMaxChars} 字`);
    }
    next.title = title;
  }

  if (patch.negativeTags !== undefined && patch.negative_tags !== undefined && patch.negativeTags.trim() !== patch.negative_tags.trim()) {
    throw new Error("negativeTags 与 negative_tags 均为排除风格参数，同时传入时值必须一致");
  }
  const negativeTags = patch.negativeTags ?? patch.negative_tags ?? readOtherString("negativeTags", "negative_tags");
  if (negativeTags !== undefined) {
    if (countPromptChars(negativeTags) > limits.negativeTagsMaxChars) {
      throw new Error(`排除风格不能超过 ${limits.negativeTagsMaxChars} 字`);
    }
    next.negativeTags = negativeTags;
  }

  if (
    patch.vocalGender !== undefined
    && patch.vocal_gender !== undefined
    && normalizeVocalGender(patch.vocalGender, true) !== normalizeVocalGender(patch.vocal_gender, true)
  ) {
    throw new Error("vocalGender 与 vocal_gender 均为主唱人声性别参数，同时传入时值必须一致");
  }
  const rawVocalGender = patch.vocalGender !== undefined
    ? patch.vocalGender
    : patch.vocal_gender !== undefined
      ? patch.vocal_gender
      : other.vocalGender !== undefined
        ? other.vocalGender
        : other.vocal_gender;
  if (rawVocalGender !== undefined) {
    next.vocalGender = normalizeVocalGender(rawVocalGender, true);
  }

  const rawDuration = patch.duration !== undefined ? patch.duration : other.duration;
  if (rawDuration !== undefined) {
    if (rawDuration === null || rawDuration === "") {
      next.duration = undefined;
    } else {
      const numeric = typeof rawDuration === "number" ? rawDuration : Number(rawDuration);
      if (!Number.isInteger(numeric) || numeric < limits.minDurationSeconds || numeric > limits.maxDurationSeconds) {
        throw new Error(`目标时长须为 ${limits.minDurationSeconds} 至 ${limits.maxDurationSeconds} 秒的整数`);
      }
      next.duration = numeric;
    }
  }

  return next;
}

export function buildMusicTracksFromResults(
  results: readonly NodeMediaResult[],
  providerData?: unknown,
): MusicTrackItem[] {
  const audioResults = results.filter(item => item.mediaType === "audio");
  if (!audioResults.length) return [];
  const rawMusic = providerData && typeof providerData === "object" && !Array.isArray(providerData)
    ? (providerData as { music?: { tracks?: unknown[] } }).music
    : undefined;
  const rawTracks = Array.isArray(rawMusic?.tracks) ? rawMusic.tracks : [];
  const metaByIndex = new Map<number, { title?: string; tags?: string; lyrics?: string; durationMs?: number }>();
  for (let idx = 0; idx < rawTracks.length; idx++) {
    const item = rawTracks[idx];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const trackIndex = typeof record.index === "number" && Number.isInteger(record.index) && record.index >= 0 ? record.index : idx;
    const durationRaw = record.duration_ms ?? record.durationMs;
    const durationMs = typeof durationRaw === "number" && Number.isFinite(durationRaw) && durationRaw > 0 ? Math.round(durationRaw) : undefined;
    metaByIndex.set(trackIndex, {
      ...(typeof record.title === "string" && record.title.trim() ? { title: record.title.trim() } : {}),
      ...(typeof record.tags === "string" && record.tags.trim() ? { tags: record.tags.trim() } : {}),
      ...(typeof record.lyrics === "string" && record.lyrics.trim() ? { lyrics: record.lyrics.trim() } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
  }
  return audioResults.map((item, idx) => {
    const meta = metaByIndex.get(idx);
    return {
      fileUrl: item.path,
      mimeType: item.mimeType,
      index: idx,
      ...(meta ?? {}),
    };
  });
}

export function formatTrackDuration(durationMs?: number): string {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return "";
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
