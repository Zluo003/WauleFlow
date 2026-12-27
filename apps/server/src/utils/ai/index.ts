import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import type { AssistantMessage, Context, Model, OpenAIResponsesCompat, Tool } from "@earendil-works/pi-ai";
import { z } from "zod";
import { readReference } from "@/utils/media/generation";
import { createFileTransport, getUnsupportedFileText, type FileProvider } from "@/utils/ai/files";
import { getRequestFiles } from "@/utils/ai/requestFiles";
import { readFile, stat } from "@wauleflow/file";
import { resolveWorkspacePath } from "@/utils/workspace/files";
import { getReadableFileMimeType } from "@/lib/documentFormats";
import { readDocument } from "@/utils/documents";
import { getModelLimits, getModelReasoning, getProviderBaseUrl, providerSchema } from "@/utils/ai/provider";
import { cloudProviderId, cloudProviderLabel, getAppCatalog } from "@/utils/ai/catalog";
import { getCloudApiBaseUrl, getValidAccessToken } from "@/utils/auth";
import { createBillingUsageTracker } from "@/utils/ai/billingUsage";

export { fetchProviderModels } from "@/utils/ai/models";
export { cloudProviderId, cloudProviderLabel, getAppCatalog, invalidateAppCatalogCache } from "@/utils/ai/catalog";
export { accountProviderSchema, getAccountProvider, getAccountToken, getConfiguredProviders, getModelLimits, getModelReasoning, providerSchema, reasoningEffortsSchema } from "@/utils/ai/provider";

export async function getConfiguredModel(providerId: string, modelId: string) {
  const token = await getValidAccessToken();
  const catalog = await getAppCatalog();
  const model = catalog.textModels.find(item => item.id === modelId);
  if (!model) {
    if (!catalog.textModels.length) {
      throw Object.assign(new Error("云端暂无可用文本模型，请刷新模型目录或检查账号状态"), { status: 400 });
    }
    throw Object.assign(new Error("所选模型不存在或已下线，请重新选择"), { status: 400 });
  }
  const apiUrl = getCloudApiBaseUrl();
  const protocol = model.protocol;
  const provider: z.infer<typeof providerSchema> = {
    apiUrl,
    apiKey: token,
    protocol,
    models: [{
      id: model.id,
      label: model.label,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      reasoningEfforts: model.reasoningEfforts,
    }],
  };
  const baseUrl = getProviderBaseUrl(apiUrl, protocol);
  const limits = getModelLimits(cloudProviderId, provider.models[0]!);
  return {
    provider,
    model: {
      ...provider.models[0]!,
      ...getModelReasoning(cloudProviderId, provider.models[0]!, protocol),
      supportsVision: model.supportsVision,
      contextWindow: limits.contextWindow,
      maxOutputTokens: limits.maxTokens,
    },
    baseUrl,
    publicProviderId: providerId || cloudProviderId,
    publicModelId: model.id,
  };
}

export type ConfiguredModel = Awaited<ReturnType<typeof getConfiguredModel>>;

export async function listAiModels(options: { fresh?: boolean } = {}) {
  const catalog = await getAppCatalog({ fresh: options.fresh });
  return catalog.textModels.map(model => {
    const modelEntry = {
      id: model.id,
      label: model.label,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      reasoningEfforts: model.reasoningEfforts,
    };
    const limits = getModelLimits(cloudProviderId, modelEntry);
    return {
      providerId: cloudProviderId,
      providerLabel: cloudProviderLabel,
      protocol: model.protocol,
      modelId: model.id,
      label: model.label,
      supportsVision: model.supportsVision,
      contextWindow: limits.contextWindow,
      maxOutputTokens: limits.maxTokens,
      reasoningLevels: getModelReasoning(cloudProviderId, modelEntry, model.protocol).reasoningLevels,
      ...(model.description ? { description: model.description } : {}),
      ...(model.inputPricePerM !== undefined ? { inputPricePerM: model.inputPricePerM } : {}),
      ...(model.outputPricePerM !== undefined ? { outputPricePerM: model.outputPricePerM } : {}),
      ...(model.pricingSummary ? { pricingSummary: model.pricingSummary } : {}),
    };
  });
}

export function publicAiMessage(_configured: ConfiguredModel, message: AssistantMessage, _usageKnown = true) {
  return message;
}

const aiApis = {
  "openai-completions": openAICompletionsApi(),
  "openai-responses": openAIResponsesApi(),
  "anthropic-messages": anthropicMessagesApi(),
};

export const aiReferenceSchema = z.discriminatedUnion("dataType", [
  z.object({ dataType: z.literal("STRING"), value: z.string().max(1000000) }),
  z.object({ dataType: z.literal("IMAGE"), value: z.object({ url: z.string().min(1).max(4096), mimeType: z.string().startsWith("image/") }) }),
  z.object({ dataType: z.literal("VIDEO"), value: z.object({ url: z.string().min(1).max(4096), mimeType: z.string().startsWith("video/") }) }),
  z.object({ dataType: z.literal("FILE"), value: z.object({ url: z.string().min(1).max(4096), mimeType: z.string().min(1).max(128) }) }),
]);

export async function readAiReferences(
  directory: string | undefined,
  references: z.infer<typeof aiReferenceSchema>[],
  signal?: AbortSignal,
  provider?: FileProvider,
) {
  return Promise.all(references.map(async (item) => {
    signal?.throwIfAborted();
    if (item.dataType === "STRING") return { dataType: item.dataType, value: item.value };
    if (!directory) throw Object.assign(new Error("文件参考需要工作目录"), { status: 400 });
    if (item.dataType === "FILE") {
      if (!getReadableFileMimeType(item.value.url, item.value.mimeType)) throw Object.assign(new Error("不支持此参考文件格式"), { status: 400 });
      const { path } = await resolveWorkspacePath(directory, item.value.url);
      const info = await stat(path);
      if (!info.isFile() || info.size > 100 * 1024 * 1024) throw Object.assign(new Error("参考文档须为不超过 100 MB 的文件"), { status: 400 });
      const content = await readDocument(item.value.url, await readFile(path, { signal }), item.value.mimeType);
      signal?.throwIfAborted();
      return { dataType: "STRING" as const, value: `参考文档：${item.value.url}\n${content.toString("utf8")}` };
    }
    const unsupported = provider && getUnsupportedFileText(provider, { path: item.value.url, mimeType: item.value.mimeType });
    if (unsupported) return { dataType: "STRING" as const, value: unsupported };
    const media = await readReference(directory, { path: item.value.url, mimeType: item.value.mimeType }, item.dataType.toLowerCase(), signal);
    return { dataType: item.dataType, value: `data:${media.mimeType};base64,${media.data}` };
  }));
}

export function referenceContent(protocol: string, prompt: string, references: Awaited<ReturnType<typeof readAiReferences>>, referenceOffset = 0) {
  const textPart = (text: string) => ({ type: protocol === "openai-responses" ? "input_text" : "text", text });
  const content: object[] = [textPart(prompt)];
  references.forEach((item, index) => {
    content.push(textPart(`{{ref ${referenceOffset + index + 1}}}${item.dataType === "STRING" ? `\n${item.value}` : ""}`));
    if (item.dataType === "STRING") return;
    if (protocol === "openai-completions") {
      content.push(item.dataType === "IMAGE"
        ? { type: "image_url", image_url: { url: item.value } }
        : { type: "video_url", video_url: { url: item.value } });
    } else if (protocol === "openai-responses") {
      const extension = item.value.slice(11, item.value.indexOf(";")).replace("quicktime", "mov");
      content.push(item.dataType === "IMAGE"
        ? { type: "input_image", image_url: item.value, detail: "auto" }
        : { type: "input_file", filename: `reference${referenceOffset + index + 1}.${extension}`, file_data: item.value });
    } else {
      const separator = item.value.indexOf(",");
      content.push({
        type: item.dataType === "IMAGE" ? "image" : "document",
        source: { type: "base64", media_type: item.value.slice(5, item.value.indexOf(";")), data: item.value.slice(separator + 1) },
      });
    }
  });
  return content;
}

const jsonValueSchema = JSON.stringify({ anyOf: [
  { type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" },
  { type: "array", items: {} }, { type: "object", propertyNames: { type: "string" }, additionalProperties: {} },
] });

function stripRefs(value: unknown, refs: Set<unknown>): unknown {
  if (Array.isArray(value)) return value.map(item => stripRefs(item, refs));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (key === "$ref" && refs.has(item)) return [];
    const next = stripRefs(item, refs);
    // draft-07 带说明的引用写成 allOf:[{$ref}]，去掉引用后整项等价于任意值。
    return key === "allOf" && JSON.stringify(next) === "[{}]" ? [] : [[key, next]];
  }));
}

function isStringOnlyPropertyNames(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length === 1 && entries[0]?.[0] === "type" && entries[0]?.[1] === "string";
}

function normalizePortableSchema(value: unknown, isRoot = false): unknown {
  if (Array.isArray(value)) return value.map(item => normalizePortableSchema(item));
  if (typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (isRoot && key === "$schema") continue;
    if (key === "propertyNames" && isStringOnlyPropertyNames(item)) continue;
    if (key === "properties" || key === "$defs" || key === "definitions") {
      if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        result[key] = Object.fromEntries(
          Object.entries(item as Record<string, unknown>).map(([propKey, propVal]) => [propKey, normalizePortableSchema(propVal)]),
        );
      } else {
        result[key] = item;
      }
      continue;
    }
    if (key === "items" || key === "prefixItems" || key === "additionalProperties" || key === "anyOf" || key === "oneOf" || key === "allOf") {
      result[key] = normalizePortableSchema(item);
      continue;
    }
    result[key] = item;
  }
  if (result.type === "object" && result.required === undefined && (isRoot || (typeof result.properties === "object" && result.properties !== null))) {
    result.required = [];
  }
  return result;
}

// ACT: z.json() 生成递归 $ref，部分本地引擎（如 LM Studio 的 llama.cpp）按参数拆分 schema 后无法解析根定义。
// 仅把与 z.json() 输出逐字一致的“任意 JSON 值”定义替换为等价的 {}；其他递归结构保持原样，Zod 输出格式变化时不再匹配并原样发送。
// 同时移除顶层 $schema 与冗余的 propertyNames:{type:"string"}，并为缺少 required 的对象补齐 required:[]，提升跨协议兼容性。
export function portableTools(tools?: Tool[]) {
  return tools?.map(tool => {
    const refs = new Set<string>();
    for (const key of ["$defs", "definitions"]) {
      const definitions = (tool.parameters as Record<string, unknown>)[key];
      if (typeof definitions !== "object" || definitions === null) continue;
      for (const [name, definition] of Object.entries(definitions)) {
        const ref = `#/${key}/${name}`;
        if (JSON.stringify(stripRefs(definition, new Set([ref]))) === jsonValueSchema) refs.add(ref);
      }
    }
    let parameters = tool.parameters as unknown as Record<string, unknown>;
    if (refs.size) {
      const stripped = stripRefs(tool.parameters, refs) as Record<string, Record<string, unknown> | undefined>;
      for (const key of ["$defs", "definitions"]) {
        const definitions = stripped[key];
        if (!definitions) continue;
        for (const name of Object.keys(definitions)) if (refs.has(`#/${key}/${name}`)) delete definitions[name];
        if (!Object.keys(definitions).length) delete stripped[key];
      }
      parameters = stripped;
    }
    return { ...tool, parameters: normalizePortableSchema(parameters, true) as unknown as Tool["parameters"] };
  });
}

export function streamAi(
  configured: ConfiguredModel,
  context: Context,
  signal: AbortSignal,
  references: Awaited<ReturnType<typeof readAiReferences>> = [],
) {
  const { provider, model: configuredModel, baseUrl } = configured;
  const compat = provider.protocol === "openai-responses"
    ? { supportsStrictMode: true, ...(configuredModel.compat as OpenAIResponsesCompat | undefined) }
    : configuredModel.compat;
  const model: Model<typeof provider.protocol> = {
    id: configuredModel.id, name: configuredModel.label, provider: "wauleflow", api: provider.protocol, baseUrl,
    reasoning: false,
    ...(compat ? { compat: compat as Model<typeof provider.protocol>["compat"] } : {}),
    input: configuredModel.supportsVision === false ? ["text"] : ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: configuredModel.contextWindow,
    maxTokens: configuredModel.maxOutputTokens,
  };
  const usageTracker = createBillingUsageTracker(provider.protocol);
  const files = createFileTransport({ ...provider, apiUrl: baseUrl }, { signal });
  const stream = aiApis[provider.protocol].streamSimple(model, { ...context, tools: portableTools(context.tools) }, {
    apiKey: provider.apiKey,
    headers: provider.headers,
    signal,
    // ACT: 统一走云端计费网关，客户端关闭自动重试，避免重复扣费。
    maxRetries: 0,
    fetch: files.fetch,
    onPayload: async (payload) => {
      let body = payload as Record<string, unknown>;
      if (references.length) {
        const field = provider.protocol === "openai-responses" ? "input" : "messages";
        const messages = body[field] as { role: string; content: unknown }[];
        // ACT: 后续 Anthropic 工具结果也使用 user 角色，附件只补充到最初的输入。
        const firstUser = messages.findIndex(message => message.role === "user");
        const attachmentContent = referenceContent(provider.protocol, "", references).slice(1);
        body = { ...body, [field]: messages.map((message, index) => index === firstUser
          ? { ...message, content: [
            ...(Array.isArray(message.content) ? message.content : referenceContent(provider.protocol, String(message.content ?? ""), [])),
            ...attachmentContent,
          ] }
          : message) };
      }
      await files.prepare(body);
      const imageBytes = getRequestFiles(body).filter(file => file.mimeType.toLowerCase().startsWith("image/")).reduce((sum, file) => sum + file.inlineBytes, 0);
      if (imageBytes > (provider.maxRequestImageBytes ?? 20 * 1024 * 1024)
        || Buffer.byteLength(JSON.stringify(body), "utf8") > (provider.maxRequestBytes ?? 32 * 1024 * 1024)) {
        throw new Error("模型请求超过附件或请求体字节预算，请减少附件或上下文后重试");
      }
      return body;
    },
  });
  return Object.assign(stream, {
    billingUsage: usageTracker.usage,
    upstreamSubmitted: usageTracker.submitted,
    upstreamRejected: usageTracker.rejected,
  });
}
