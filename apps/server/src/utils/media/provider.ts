import type { Provider, ProviderTaskData, ProviderTools } from "@wauleflow/providers";
import { z } from "zod";
import type { ProviderSources } from "@/utils/channel/types";
import type { accountProviderSchema, providerSchema } from "@/utils/ai/provider";

const providerIdSchema = z.string().max(96).regex(/^[a-z][a-zA-Z0-9]*$/)
  .refine(value => !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value), "供应商 ID 不能是系统保留文件名");
export const mediaProviderFileSchema = z.string().refine(value => value.endsWith(".ts") && providerIdSchema.safeParse(value.slice(0, -3)).success, "供应商文件名无效");
const providerRulesSchema = z.array(z.record(z.string(), z.json()));

export const mediaModelsSchema = z.array(z.object({
  id: z.string().min(1).max(200).refine(value => !!value.trim()),
  label: z.string().min(1).max(200).refine(value => !!value.trim()),
  type: z.enum(["text", "image", "video", "audio"]),
  rules: providerRulesSchema.optional(),
  imageSizes: z.array(z.string()).optional(),
  imageRatios: z.array(z.string()).optional(),
  durationResolutionMap: z.array(z.object({
    duration: z.array(z.number()),
    resolution: z.array(z.string()),
    ratio: z.array(z.string()).optional(),
  }).catchall(z.json())).optional(),
  voices: z.array(z.object({
    title: z.string(),
    voice: z.string(),
  }).catchall(z.json())).optional(),
}).catchall(z.json())).max(2000).refine(models => new Set(models.map(model => model.id)).size === models.length, "模型 ID 不能重复");

export type MediaProviderMetadata = {
  fileName: string;
  id: string;
  label: string;
  icon?: string;
  version?: string;
  readme?: string;
  modelsUrl?: string;
  rules: z.infer<typeof providerRulesSchema>;
  models: z.infer<typeof mediaModelsSchema>;
  supportsPrice: boolean;
  supportsBalance: boolean;
  terminal: boolean;
  revision: string;
  loadError: string;
};

export type RuntimeMediaProvider = Provider & {
  queryFetch: typeof fetch;
  sourceRevision: string;
  config: Record<string, unknown>;
  signal?: AbortSignal;
  saveTaskData?: (data: ProviderTaskData) => Promise<void>;
  tool: ProviderTools;
};

function disabled(): never {
  throw Object.assign(new Error("第三方自定义供应商与动态脚本已禁用，请使用云端平台模型"), { status: 403 });
}

export function validateMediaProviderSource(_source: string): MediaProviderMetadata {
  disabled();
}

export function validateTextProviderSource(_source: string): {
  id: string;
  label: string;
  icon?: string;
  version?: string;
  readme?: string;
  rules: z.infer<typeof providerRulesSchema>;
  models: z.infer<typeof mediaModelsSchema>;
  configuration: z.infer<typeof providerSchema>;
} {
  disabled();
}

export function replaceMediaProviderModels(_source: string, _models: z.infer<typeof mediaModelsSchema>): string {
  disabled();
}

export async function getMediaProvider(_id: string): Promise<MediaProviderMetadata & { source: string }> {
  disabled();
}

export async function getMediaProviderSource(_fileName: string): Promise<{ fileName: string; id: string; source: string; revision: string }> {
  disabled();
}

export async function listMediaProviders(): Promise<MediaProviderMetadata[]> {
  // ACT: 禁用从本地 data/providers/*.ts 扫描第三方供应商脚本；云端模型目录在 Wave 2 接入 NewYingzoApi。
  return [];
}

export async function addMediaProvider(_source: string, _signal?: AbortSignal, _allowTerminal = false): Promise<MediaProviderMetadata> {
  disabled();
}

export function parseAccountProviderSources(_sources: ProviderSources): {
  language: z.infer<typeof accountProviderSchema>;
  mediaSource: string;
  mediaModels: z.infer<typeof mediaModelsSchema>;
  mediaToken?: string;
} {
  disabled();
}

export async function installAccountProvider(_sources: ProviderSources, _token: string, _signal?: AbortSignal): Promise<{ provider: z.infer<typeof accountProviderSchema> }> {
  disabled();
}

export async function saveMediaProvider(
  _fileName: string,
  _content: string | z.infer<typeof mediaModelsSchema>,
  _revision: string,
  _expectedApiKey?: string,
  _allowTerminal = false,
): Promise<MediaProviderMetadata> {
  disabled();
}

export async function refreshMediaProviderModels(_fileName: string, _revision: string): Promise<MediaProviderMetadata> {
  disabled();
}

export async function deleteMediaProvider(_fileName: string, _revision: string): Promise<void> {
  disabled();
}

export async function loadMediaProviderSource(
  _source: string,
  _config: Record<string, unknown> = {},
  _signal?: AbortSignal,
  _fetchRequest = fetch,
  _cwd?: string,
  _saveTaskData?: (data: ProviderTaskData) => Promise<void>,
  _platformAccount = false,
): Promise<RuntimeMediaProvider> {
  disabled();
}
