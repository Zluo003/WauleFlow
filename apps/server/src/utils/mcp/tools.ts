import { resolveRequestLocale, runWithLocale, t } from "@/lib/i18n";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { mkdir, readdir, readFile, realpath, rmdir, stat } from "@wauleflow/file";
import { z } from "zod";
import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ProviderTaskData } from "@wauleflow/providers";
import type { CanvasContext } from "@wauleflow/tools-scaffold/runtime";
import { canvasOperations } from "@wauleflow/tool-canvas/runtime";
import type { McpTool, McpToolContext } from "@wauleflow/mcp";
import { createAgentToolContext, createAgentTools, sanitizeToolArguments, unwrapToolArgumentsEnvelope, wrapToolArguments } from "@/agent/tools";
import { createSkillContext } from "@/agent/skills";
import { run as runAgent } from "@/agent";
import conf from "@/utils/conf";
import { listAiModels } from "@/utils/ai";
import { fetchCloudJson, getValidAccessToken } from "@/utils/auth";
import { browserRuntime } from "@/utils/browser";
import { processWorkspaceAudio } from "@/utils/localModel/audio/separation";
import { processWorkspaceImage } from "@/utils/localModel/image/upscale";
import { processWorkspaceVideo } from "@/utils/localModel/video/processing";
import { generateMedia, getMediaPrice, listMediaModels } from "@/utils/media/generation";
import { audioGenerationSchema, audioPriceSchema, imageGenerationSchema, imagePriceSchema, videoGenerationSchema } from "@/utils/media/schemas";
import { cancel as cancelMediaTasks, start as startMediaTask, status as getMediaTasksStatus } from "@/utils/media/tasks";
import { callControl, getConnection, listConnections } from "@/utils/mcp/control";
import { appOperations, runAppOperation } from "@/utils/mcp/operations";
import { listNodeServerTools, loadNodeServerTool } from "@/utils/plugins/nodes";
import { listTools, loadTool, validateToolConfig } from "@/utils/plugins/tools";
import { uploadFileToOss } from "@/utils/storage/ossDirect";
import { isWithin, lockWorkspaceFiles, mkdirWorkspaceDirectory, protectWorkspaceRoot, removeWorkspaceFile, renameWorkspaceFile, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { getRuntimePlatform } from "@/lib/platform";
import { thinkingLevels } from "@/lib/modelReasoning";

const targetSchema = z.strictObject({ connectionId: z.uuid().optional(), directory: z.string().min(1).max(4096).optional(), canvasId: z.string().min(1).max(256).optional() });
const requestSchema = z.strictObject({ target: targetSchema.optional(), args: z.record(z.string(), z.unknown()) });

export function runInMcpRequest<T>(request: Request, operation: () => T): T {
  return runWithLocale(resolveRequestLocale(request.get("accept-language")), operation);
}

type CachedPluginTools = { key: string; plugin?: unknown; revision?: string; configKey: string; tools: ToolDefinition[] };
type McpSessionState = {
  statefulTools: Map<string, CachedPluginTools>;
  browserCwds: Set<string>;
  registeredClose: boolean;
};

// ACT: 单进程最多保留 64 个活跃 MCP 会话的有状态工具实例（如 Kiln 审阅缓存）与浏览器归属，超限按 LRU 淘汰最旧会话并释放其浏览器资源。
const maxCachedSessions = 64;
const sessionStates = new Map<string, McpSessionState>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function disposeMcpSession(sessionKey: string) {
  const state = sessionStates.get(sessionKey);
  if (!state) return;
  sessionStates.delete(sessionKey);
  state.statefulTools.clear();
  const browserOwnerId = `mcp:${sessionKey}`;
  const cwds = [...state.browserCwds];
  state.browserCwds.clear();
  await Promise.allSettled(cwds.map(cwd => browserRuntime.closeOwner(cwd, browserOwnerId)));
}

export async function disposeAllMcpSessions() {
  await Promise.allSettled([...sessionStates.keys()].map(disposeMcpSession));
}

function ensureMcpSession(sessionKey: string, onSessionClose?: McpToolContext["onSessionClose"]): McpSessionState {
  let state = sessionStates.get(sessionKey);
  if (state) {
    sessionStates.delete(sessionKey);
    sessionStates.set(sessionKey, state);
  } else {
    state = { statefulTools: new Map(), browserCwds: new Set(), registeredClose: false };
    sessionStates.set(sessionKey, state);
    while (sessionStates.size > maxCachedSessions) {
      const oldestKey = sessionStates.keys().next().value;
      if (!oldestKey || oldestKey === sessionKey) break;
      void disposeMcpSession(oldestKey);
    }
  }
  if (onSessionClose && !state.registeredClose) {
    state.registeredClose = true;
    onSessionClose(() => disposeMcpSession(sessionKey));
  }
  return state;
}

let authorizationController = new AbortController();
for (const key of ["settings.mcp.enabled", "settings.mcp.token"] as const) conf.onDidChange(key, () => {
  authorizationController.abort();
  authorizationController = new AbortController();
  void disposeAllMcpSessions();
});

async function resolveDirectory(directory?: string) {
  if (!directory || !isAbsolute(directory)) throw new Error("请在 target.directory 指定绝对工作目录，或先打开项目");
  const path = await realpath(directory);
  if (!(await stat(path)).isDirectory()) throw new Error("工作目录不是文件夹");
  if (!getRuntimePlatform().local) {
    const root = await realpath(resolve(dirname(conf.path), "workspaces"));
    if (!isWithin(root, path)) throw new Error("服务器部署只能使用 data/workspaces 内的工作区");
  }
  return path;
}

async function resolveTarget(target: z.infer<typeof targetSchema> = {}, requireDirectory = true, allowBackgroundCanvas = false) {
  const requestedDirectory = target.directory ? await resolveDirectory(target.directory) : undefined;
  const connection = getConnection(target.connectionId, requestedDirectory);
  if (target.connectionId && requestedDirectory && connection?.state.directory !== requestedDirectory) throw new Error("目标页面的工作区已切换，请重新获取 getAppState");
  if (!allowBackgroundCanvas && target.canvasId && connection?.state.canvasId !== target.canvasId) throw new Error("目标画布已切换，请重新获取 getAppState");
  const directory = requireDirectory
    ? requestedDirectory ?? await resolveDirectory(connection?.state.directory ?? undefined)
    : requestedDirectory ?? (connection?.state.directory ? await resolveDirectory(connection.state.directory).catch(() => undefined) : undefined);
  return { connection, directory };
}

async function refreshResources(details: Record<string, unknown>, signal: AbortSignal) {
  const refreshErrors: string[] = [];
  for (const connection of listConnections()) {
    try { await callControl(connection.id, "refreshResources", details, signal); }
    catch (error) { refreshErrors.push(error instanceof Error ? error.message : String(error)); }
  }
  return refreshErrors.length ? { refreshErrors } : {};
}

function sanitizeTarget(value: unknown): Record<string, unknown> | undefined {
  if (value === null || value === undefined) return undefined;
  if (!isPlainObject(value)) return value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null || item === undefined) continue;
    if ((key === "connectionId" || key === "directory" || key === "canvasId") && typeof item === "string") {
      const trimmed = item.trim();
      if (!trimmed) continue;
      cleaned[key] = trimmed;
      continue;
    }
    cleaned[key] = item;
  }
  return Object.keys(cleaned).length ? cleaned : undefined;
}

function wrapTool(
  name: string,
  description: string,
  schema: object,
  execute: (args: Record<string, unknown>, target: z.infer<typeof targetSchema>, signal: AbortSignal, context?: McpToolContext) => Promise<unknown>,
  prepareArgs?: (args: unknown) => unknown,
): McpTool {
  // 插件 JSON Schema 的根引用在包裹后仍指向原来的参数对象。
  const argsSchema = JSON.parse(JSON.stringify(schema).replace(/"\$ref":"#(?=\/|")/g, '"$ref":"#/properties/args'));
  return {
    name,
    description,
    inputSchema: { type: "object", properties: { target: z.toJSONSchema(targetSchema), args: argsSchema }, required: ["args"], additionalProperties: false },
    prepareArguments(input) {
      if (!isPlainObject(input)) return input;
      const next: Record<string, unknown> = { ...input };
      if ("target" in next) {
        const cleanedTarget = sanitizeTarget(next.target);
        if (cleanedTarget === undefined) delete next.target;
        else next.target = cleanedTarget;
      }
      const rawArgs = next.args === null || next.args === undefined ? {} : next.args;
      const unwrappedArgs = unwrapToolArgumentsEnvelope(rawArgs, name, schema);
      if (isPlainObject(unwrappedArgs)) {
        const prepared = prepareArgs ? prepareArgs(unwrappedArgs) : unwrappedArgs;
        next.args = sanitizeToolArguments(prepared, schema);
      } else {
        next.args = unwrappedArgs;
      }
      return next;
    },
    async execute(input, signal, context) {
      const { args, target = {} } = requestSchema.parse(input);
      return execute(args, target, signal, context);
    },
  };
}

const uiSchemas = {
  openProject: z.strictObject({ directory: z.string().min(1).max(4096) }),
  switchPanel: z.strictObject({ panel: z.enum(["canvas", "document"]) }),
  getDocument: z.strictObject({}),
  openDocument: z.strictObject({ path: z.string().max(4096).optional(), canvasPath: z.string().max(4096).optional(), nodeId: z.string().max(256).optional(), handleId: z.string().max(256).optional() }),
  writeDocument: z.strictObject({ text: z.string().max(10_000_000), expectedText: z.string().max(10_000_000) }),
  getSettings: z.strictObject({}),
  updateSettings: z.strictObject({ patch: z.record(z.string(), z.json()).refine(patch => !["mcp", "stores"].some(key => Object.hasOwn(patch, key)), "不能通过 MCP 修改连接凭证或项目列表") }),
};
const uiDescriptions: Record<keyof typeof uiSchemas, string> = {
  openProject: "在目标 WauleFlow 页面打开已有工作目录，并等待工作区就绪；操作前获取 getAppState 的 connectionId。",
  switchPanel: "切换工作区的 canvas 画布或 document 文档面板，先保存当前编辑。",
  getDocument: "读取当前文档内容和选择状态。writeDocument 必须携带本次读取的 text 作为 expectedText。",
  openDocument: "打开工作区中的文档文件(path)，或画布中的文本节点(canvasPath、nodeId，可选handleId)。",
  writeDocument: "通过文档编辑器保存当前文档；expectedText 必须匹配当前内容，防止覆盖用户新输入。",
  getSettings: "读取页面当前设置，访问凭证脱敏。",
  updateSettings: "合并保存指定顶层设置项，同时更新页面；不修改 mcp 凭证与 stores 项目列表，嵌套设置应先读取再合并。",
};

const mediaRefImage = z.strictObject({ path: z.string().min(1).max(2048), mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i) });
const mediaRefVideo = z.strictObject({ path: z.string().min(1).max(2048), mimeType: z.string().regex(/^video\/[a-z0-9.+-]+$/i) });
const mediaRefAudio = z.strictObject({ path: z.string().min(1).max(2048), mimeType: z.string().regex(/^audio\/[a-z0-9.+-]+$/i) });
const mediaReferenceOrder = z.array(z.union([
  z.strictObject({ type: z.enum(["image", "video", "audio"]), index: z.number().int().min(0).max(63) }),
  z.strictObject({ type: z.enum(["firstFrame", "lastFrame", "text"]) }),
])).max(256);

const mediaRequestBaseFields = {
  mediaType: z.enum(["image", "video", "audio"]).describe("媒体类型：image、video 或 audio"),
  providerId: z.string().regex(/^[a-z][a-zA-Z0-9]{0,95}$/).describe("模型所属 providerId，来自 listModels"),
  modelId: z.string().trim().min(1).max(256).describe("模型 ID，来自 listModels"),
  prompt: z.string().trim().max(100000).optional().describe("生成提示词（midjourney-v9 首轮 --* 参数自动过滤、二阶段选图 4K 放大允许留空；suno-v6/suno-v6.1 灵感模式为音乐描述≤3000字，自定义歌曲模式为歌词≤5000字，自定义纯音乐 custom=true 且 instrumental=true 时允许留空）"),
  ratio: z.string().optional().describe("画面比例，例如 16:9、9:16、1:1、adaptive（muse-image-2.0 支持 7 种常用比例且不含 21:9；当视频模型 frameModeOmitsRatio 为 true 如 muse-video-2.0 且传入首尾帧时无需传递，发往网关时自动省略）"),
  size: z.string().trim().min(1).max(64).optional().describe("图片尺寸档位（如 1K/2K/4K 或具体宽高，依模型而定；midjourney-v9 首轮为 1K 四宫格，muse-image-2.0 仅支持 2K）"),
  resolution: z.string().trim().min(1).max(64).optional().describe("视频分辨率（如 480p/720p/1080p/4k，具体支持档位以 listModels 返回的 durationResolutionMap 为准）"),
  duration: z.number().finite().positive().max(3600).optional().describe("视频时长（秒），具体支持范围以 listModels 返回的 durationResolutionMap 为准（如 muse-video-2.0 支持 4～30 秒整数）"),
  mode: z.union([z.string(), z.array(z.string()).min(1).max(3)]).optional().describe("视频参考模式"),
  images: z.array(mediaRefImage).max(64).optional().describe("工作区参考图数组（图片生成、视频生成及音频 seed-audio-1.5 多模态配音均支持；muse-video-2.0 最多 20 张且与首尾帧互斥；seed-audio-1.5 最多 1 张且与音视频互斥）"),
  videos: z.array(mediaRefVideo).max(64).optional().describe("工作区参考视频数组（视频生成及音频 seed-audio-1.5 多模态视频配音均支持；muse-video-2.0 最多 5 段且与首尾帧互斥；seed-audio-1.5 最多 1 条且与参考图互斥）"),
  audios: z.array(mediaRefAudio).max(64).optional().describe("工作区参考音频数组（视频生成及音频 seed-audio-1.5 多模态配音/音色设计均支持；muse-video-2.0 最多 5 段且与首尾帧互斥；seed-audio-1.5 最多 6 条且与参考图互斥）"),
  firstFrame: mediaRefImage.optional().describe("视频首帧参考图（muse-video-2.0 传入首尾帧时与参考素材互斥，且自动省略 ratio）"),
  lastFrame: mediaRefImage.optional().describe("视频尾帧参考图（使用尾帧须同时传入首帧；muse-video-2.0 传入首尾帧时与参考素材互斥，且自动省略 ratio）"),
  referenceOrder: mediaReferenceOrder.optional().describe("提示词引用标记与素材的对应顺序"),
  voice: z.string().trim().min(1).max(256).optional().describe("音频音色 ID（可从 listModels(kind='audio') 的 voices[].voice 选取；seed-audio-1.5 的 text-reading 必填，omni-dubbing 可选）"),
  speed: z.number().finite().positive().optional().describe("音频语速"),
  volume: z.number().finite().optional().describe("音频音量"),
  pitch: z.number().finite().optional().describe("音频音调"),
  language: z.string().trim().min(1).max(64).optional().describe("音频语种"),
  format: z.string().trim().min(1).max(64).optional().describe("音频输出格式"),
  sampleRate: z.number().int().positive().optional().describe("音频采样率"),
  other: z.record(z.string(), z.json()).optional().describe("模型扩展参数（midjourney-v9 选图放大：{ action: 'upscale', source_task_id, upscale_index: 1..4 }；seed-audio-1.5：scenario / voiceDesign；suno-v6/suno-v6.1：{ custom?, instrumental?, style?, title?, negative_tags?, vocal_gender?: 'Male'|'Female', duration?: 10..360 }，仅支持 V6/V6.1，不传 max_mode/persona_id/custom_model_id）"),
};

const listModelsSchema = z.strictObject({
  kind: z.enum(["all", "text", "media", "image", "video", "audio"]).default("all").describe("查询的模型类别，默认 all"),
  fresh: z.boolean().default(false).describe("是否强制跳过缓存向云端刷新模型目录"),
});

const mediaPriceSchema = z.strictObject({
  ...mediaRequestBaseFields,
  videoDurations: z.array(z.number().finite().positive().max(3600)).max(64).optional().describe("参考视频时长列表（秒），与 videos 一一对应"),
  fresh: z.boolean().default(false).describe("是否强制刷新云端报价"),
});

const generateMediaSchema = z.strictObject({
  ...mediaRequestBaseFields,
  outputDirectory: z.string().min(1).max(2048).optional().describe("工作区内输出目录相对路径，默认 assets/generated"),
  async: z.boolean().default(false).describe("设为 true 时启动持久化异步任务并立即返回 taskId，随后通过 mediaTask 查询进度或取消"),
  taskId: z.uuid().optional().describe("可选自定义任务 UUID；提供后以异步任务模式启动"),
});

const mediaTaskSchema = z.strictObject({
  action: z.enum(["status", "cancel"]).describe("status 查询/恢复任务状态；cancel 取消任务"),
  taskIds: z.array(z.uuid()).min(1).max(100).describe("要查询或取消的任务 UUID 列表"),
  resume: z.boolean().default(false).describe("仅 status 时有效：是否自动恢复因重启中断的任务"),
});

const transcribeAudioSchema = z.strictObject({
  path: z.string().min(1).max(2048).describe("工作区音频文件相对路径"),
  mimeType: z.string().max(128).optional().describe("音频 MIME 类型，默认 audio/mpeg"),
  model: z.string().trim().min(1).max(256).optional().describe("可选指定转写模型"),
  language: z.string().max(64).optional().describe("可选语言提示（如 zh、en）"),
  prompt: z.string().max(4000).optional().describe("可选词表或上下文提示词"),
  responseFormat: z.enum(["json", "text", "srt", "vtt", "verbose_json"]).optional().describe("输出格式，默认由服务端决定"),
});

const percentAreaFields = {
  x: z.number().min(0).lt(100),
  y: z.number().min(0).lt(100),
  width: z.number().min(0.01).max(100),
  height: z.number().min(0.01).max(100),
};
const localImageOptionsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("upscale"), scale: z.union([z.literal(2), z.literal(3), z.literal(4)]) }),
  z.strictObject({ operation: z.literal("normalMap"), convention: z.enum(["openGl", "directX"]), strength: z.number().min(0.1).max(2) }),
  z.strictObject({ operation: z.literal("lineArt"), ink: z.enum(["black", "white"]) }),
  z.strictObject({ operation: z.literal("animeMask"), part: z.int().min(0).max(6) }),
  z.strictObject({ operation: z.literal("handPose") }),
]);
const localVideoOptionsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("portraitMatting"), outputMode: z.enum(["transparent", "mask"]) }),
  z.strictObject({ operation: z.literal("restoreSubtitles"), ...percentAreaFields }),
  z.strictObject({ operation: z.literal("readSubtitles"), ...percentAreaFields }),
  z.strictObject({ operation: z.literal("trackTarget"), ...percentAreaFields }),
  z.strictObject({ operation: z.literal("repairBadFrame"), time: z.number().min(0).max(86400) }),
  z.strictObject({ operation: z.literal("upscale"), scale: z.union([z.literal(2), z.literal(3), z.literal(4)]) }),
  z.strictObject({ operation: z.literal("interpolate"), factor: z.union([z.literal(2), z.literal(4)]) }),
  z.strictObject({ operation: z.literal("reframe"), aspect: z.enum(["portrait", "square", "fourFive"]), smooth: z.int().min(0).max(100) }),
  z.strictObject({ operation: z.literal("blurBackground"), radius: z.int().min(2).max(48) }),
]);
const localAudioPcmSchema = z.strictObject({
  sampleRate: z.int().min(1).max(384000),
  channels: z.int().min(1).max(32),
  format: z.enum(["u8", "s16le", "s24le", "s32le", "f32le", "s16be", "s24be", "s32be", "f32be"]),
}).optional();
const localAudioOptionsSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("separateVocals"), pcm: localAudioPcmSchema }),
  z.strictObject({ operation: z.literal("denoiseSpeech"), pcm: localAudioPcmSchema }),
  z.strictObject({ operation: z.literal("tightenSpeech"), pauseMs: z.int().min(200).max(2500), pcm: localAudioPcmSchema }),
  z.strictObject({ operation: z.literal("transcribe"), language: z.enum(["auto", "zh", "en", "ja", "ko"]), pcm: localAudioPcmSchema }),
]);
const processLocalMediaSchema = z.discriminatedUnion("mediaType", [
  z.strictObject({ mediaType: z.literal("image"), source: z.string().min(1).max(2048), options: localImageOptionsSchema }),
  z.strictObject({ mediaType: z.literal("video"), source: z.string().min(1).max(2048), options: localVideoOptionsSchema }),
  z.strictObject({ mediaType: z.literal("audio"), source: z.string().min(1).max(2048), options: localAudioOptionsSchema }),
]);

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    // 自定义鉴权头与外部 MCP 环境变量没有固定名称，保留键名并隐藏所有非空值。
    if ((key === "headers" || key === "env") && item && typeof item === "object" && !Array.isArray(item)) {
      return [key, Object.fromEntries(Object.entries(item).map(([name, entry]) => [name, entry ? "[REDACTED]" : entry]))];
    }
    return [key, /(?:api.?key|access.?token|refresh.?token|password|secret|authorization)$|^token$/i.test(key) ? (item ? "[REDACTED]" : "") : redactSecrets(item)];
  }));
}

async function assertFileNotOpen(directory: string, path: string) {
  const target = (await resolveWorkspacePath(directory, relative(directory, resolve(directory, path)), true)).path;
  for (const { state } of listConnections()) {
    if (state.directory !== directory) continue;
    const document = state.document as { selection?: { filePath?: string; canvasPath?: string } } | undefined;
    const openPaths = [state.canvasId, ...(state.canvasIds ?? []), document?.selection?.filePath, document?.selection?.canvasPath];
    for (const file of openPaths) {
      if (!file) continue;
      const opened = (await resolveWorkspacePath(directory, relative(directory, resolve(directory, file)), true)).path;
      if (isWithin(target, opened)) throw new Error("文件正在 WauleFlow 中打开，请使用画布或文档工具修改，关闭后再执行文件操作");
    }
  }
}

const statefulToolPlugins = new Set(["wauleDirector"]);

async function resolveStatefulPluginTool(
  owner: { kind: "node" | "tool"; name: string },
  toolName: string,
  directory: string,
  sessionState: McpSessionState,
): Promise<ToolDefinition | undefined> {
  const cacheKey = `${directory}\0${owner.kind}:${owner.name}`;
  if (owner.kind === "node") {
    const activeNodes = await listNodeServerTools();
    if (!activeNodes.some(item => item.name === owner.name)) {
      sessionState.statefulTools.delete(cacheKey);
      return undefined;
    }
    const { plugin, metadata, module, config } = await loadNodeServerTool(owner.name);
    const configKey = JSON.stringify(config);
    let cached = sessionState.statefulTools.get(cacheKey);
    if (!cached || cached.plugin !== module.default || cached.configKey !== configKey) {
      const context = createAgentToolContext(directory, config);
      const definitions = (await plugin.createTools(context)).map(tool =>
        wrapToolArguments({ ...tool, promptGuidelines: [...(metadata.prompt ? [metadata.prompt] : []), ...(tool.promptGuidelines ?? [])] }),
      );
      cached = { key: cacheKey, plugin: module.default, configKey, tools: definitions };
      sessionState.statefulTools.set(cacheKey, cached);
    }
    return cached.tools.find(tool => tool.name === toolName);
  }
  const entry = (await listTools()).find(item => item.name === owner.name);
  if (!entry?.enabled || entry.loadError) {
    sessionState.statefulTools.delete(cacheKey);
    return undefined;
  }
  const { plugin, metadata, module } = await loadTool(owner.name);
  const config = validateToolConfig(plugin, entry.config);
  const configKey = JSON.stringify(config);
  let cached = sessionState.statefulTools.get(cacheKey);
  if (!cached || cached.plugin !== module.default || cached.revision !== entry.revision || cached.configKey !== configKey) {
    const context = createAgentToolContext(directory, config);
    const definitions = (await plugin.createTools(context)).map(tool =>
      wrapToolArguments({ ...tool, promptGuidelines: [...(metadata.prompt ? [metadata.prompt] : []), ...(tool.promptGuidelines ?? [])] }),
    );
    cached = { key: cacheKey, plugin: module.default, revision: entry.revision, configKey, tools: definitions };
    sessionState.statefulTools.set(cacheKey, cached);
  }
  return cached.tools.find(tool => tool.name === toolName);
}

async function loadStandaloneTool(
  pluginName: string,
  toolName: string,
  directory: string | undefined,
  includeGlobalSkills = false,
): Promise<ToolDefinition | undefined> {
  const entry = (await listTools()).find(item => item.name === pluginName);
  if (!entry?.enabled || entry.loadError) return undefined;
  const { plugin, metadata } = await loadTool(pluginName);
  const config = validateToolConfig(plugin, entry.config);
  const cwd = directory ?? dirname(conf.path);
  const baseContext = createAgentToolContext(cwd, config, undefined, undefined, Boolean(directory));
  const toolContext = includeGlobalSkills && !directory
    ? { ...baseContext, skills: createSkillContext(dirname(conf.path)) }
    : baseContext;
  const definitions = (await plugin.createTools(toolContext)).map(tool =>
    wrapToolArguments({ ...tool, promptGuidelines: [...(metadata.prompt ? [metadata.prompt] : []), ...(tool.promptGuidelines ?? [])] }),
  );
  return definitions.find(tool => tool.name === toolName);
}

function buildExtensionContext(directory: string | undefined, signal: AbortSignal, browserOwnerId: string): ExtensionContext {
  // ACT: 现有插件依赖 createTools 注入的宿主能力；为 browser 提供绑定 MCP 会话的稳定 sessionManager，其余未提供的 Pi 会话能力明确报错。
  return new Proxy({
    cwd: directory,
    mode: "rpc",
    hasUI: false,
    model: undefined,
    signal,
    sessionManager: { getSessionId: () => browserOwnerId },
  }, {
    get(value, key) {
      if (Reflect.has(value, key)) return Reflect.get(value, key);
      throw new Error(t`MCP 不提供内置 Agent 会话能力：${String(key)}`);
    },
  }) as unknown as ExtensionContext;
}

function isEmptyCrossMediaPlaceholder(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === 0) return true;
  if (typeof value === "string") return !value.trim();
  if (Array.isArray(value)) return value.every(isEmptyCrossMediaPlaceholder);
  if (isPlainObject(value)) return Object.values(value).every(isEmptyCrossMediaPlaceholder);
  return false;
}

function prepareMediaRequest(rawRequest: Record<string, unknown>, targetSchema: z.ZodType) {
  const jsonSchema = z.toJSONSchema(targetSchema, { io: "input" }) as { properties?: Record<string, unknown> };
  const allowedKeys = new Set(Object.keys(jsonSchema.properties ?? {}));
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawRequest)) {
    if (!allowedKeys.has(key)) {
      if (isEmptyCrossMediaPlaceholder(value)) continue;
      // 非空实质跨媒体参数必须保留，交由严格 schema 明确拒绝。
      cleaned[key] = value;
      continue;
    }
    if (key !== "prompt") {
      if (value === undefined || value === null) continue;
      if (typeof value === "string" && !value.trim()) continue;
      if (Array.isArray(value) && value.length === 0) continue;
      if (isPlainObject(value) && Object.keys(value).length === 0) continue;
    }
    cleaned[key] = value;
  }
  if (cleaned.prompt === undefined) cleaned.prompt = "";
  return sanitizeToolArguments(cleaned, jsonSchema);
}

export async function getMcpTools(): Promise<McpTool[]> {
  const authorizationSignal = authorizationController.signal;
  let pluginError: string | undefined;
  const tools: McpTool[] = [{
    name: "getAppState",
    description: t`列出连接的 WauleFlow 页面及其 connectionId、工作目录、当前画布、已加载画布 canvasIds、项目列表和节点能力。控制多个页面时用 target.connectionId 明确操作对象；画布工具通过 canvasId 指定目标，可并行操作不同画布且不切换界面。服务端工作区工具可显式指定 target.directory。`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    prepareArguments: input => (input == null ? {} : sanitizeToolArguments(input, { type: "object", properties: {}, additionalProperties: false })),
    async execute() {
      const workspaceRoot = resolve(dirname(conf.path), "workspaces");
      await mkdir(workspaceRoot, { recursive: true });
      return { connections: listConnections(), workspaceRoot, ...(pluginError ? { pluginError } : {}) };
    },
  }];

  for (const [name, schema] of Object.entries(uiSchemas)) {
    tools.push(wrapTool(name, uiDescriptions[name as keyof typeof uiSchemas], z.toJSONSchema(schema), async (input, target, signal) => {
      const args = schema.parse(input);
      const { connection, directory } = await resolveTarget(target, !["openProject", "getSettings", "updateSettings"].includes(name));
      if (!connection) throw new Error("请先打开 WauleFlow 桌面或网页");
      if (name === "openProject") await resolveDirectory((args as { directory: string }).directory);
      const result = await callControl(connection.id, name, args, signal, directory);
      return name === "getSettings" || name === "updateSettings" ? redactSecrets(result) : result;
    }));
  }

  // 识别每个有状态插件工具的来源（节点内嵌服务工具或独立有状态工具插件如 wauleDirector），供按 MCP 会话持久化缓存闭包状态（如 Kiln 已审阅 GLB 缓存）。
  const statefulToolOwner = new Map<string, { kind: "node" | "tool"; name: string }>();
  const nodeServices = await listNodeServerTools().catch(() => []);
  for (const service of nodeServices) {
    try {
      const { plugin, config } = await loadNodeServerTool(service.name);
      const sampleTools = await plugin.createTools(createAgentToolContext(dirname(conf.path), config));
      for (const item of sampleTools) statefulToolOwner.set(item.name, { kind: "node", name: service.name });
    } catch {
      // 由下方 createAgentTools 统一记录 pluginError。
    }
  }
  for (const item of await listTools().catch(() => [])) {
    if (!item.enabled || item.loadError || !statefulToolPlugins.has(item.name) || nodeServices.some(node => node.name === item.name)) continue;
    try {
      const { plugin } = await loadTool(item.name);
      const config = validateToolConfig(plugin, item.config);
      const sampleTools = await plugin.createTools(createAgentToolContext(dirname(conf.path), config));
      for (const def of sampleTools) statefulToolOwner.set(def.name, { kind: "tool", name: item.name });
    } catch {
      // 由下方 createAgentTools 统一记录 pluginError。
    }
  }

  const canvasStub: CanvasContext = { id: "mcp", tools: [], async call() { throw new Error("尚未绑定画布"); } };
  // ACT: 插件损坏时仍保留应用管理工具，允许读取错误并修复插件。
  const definitions = await createAgentTools(dirname(conf.path), canvasStub, undefined, false).catch(error => {
    pluginError = error instanceof Error ? error.message : String(error);
    return [];
  });

  for (const definition of definitions) {
    if (definition.name === "developPlugin") continue;
    if (tools.some(tool => tool.name === definition.name)) throw new Error(t`MCP 工具名称重复：${definition.name}`);
    const owner = statefulToolOwner.get(definition.name);
    tools.push(wrapTool(
      definition.name,
      [definition.description, ...(definition.promptGuidelines ?? [])].join("\n"),
      definition.parameters,
      async (args, target, signal, mcpContext) => {
        const sessionKey = mcpContext?.sessionId ?? "mcp-default";
        const sessionState = ensureMcpSession(sessionKey, mcpContext?.onSessionClose);
        const browserOwnerId = `mcp:${sessionKey}`;

        // 1. 纯全局/云端工具支持无工作区直接调用
        if (definition.name === "web_search" || definition.name === "web_fetch") {
          const { directory } = await resolveTarget(target, false);
          const pluginName = definition.name === "web_search" ? "webSearch" : "webFetch";
          const current = await loadStandaloneTool(pluginName, definition.name, directory);
          if (!current) throw new Error("工具已禁用或加载失败，请重新读取工具列表");
          const prepared = current.prepareArguments ? current.prepareArguments(args) : args;
          return current.execute(randomUUID(), prepared, signal, undefined, buildExtensionContext(directory, signal, browserOwnerId));
        }
        if (definition.name === "assetOperator") {
          const needsWorkspace = args.action === "import" || (typeof args.sourcePath === "string" && args.sourcePath.trim().length > 0);
          const { directory } = await resolveTarget(target, needsWorkspace);
          const current = await loadStandaloneTool("assetOperator", definition.name, directory);
          if (!current) throw new Error("工具已禁用或加载失败，请重新读取工具列表");
          const prepared = current.prepareArguments ? current.prepareArguments(args) : args;
          return current.execute(randomUUID(), prepared, signal, undefined, buildExtensionContext(directory, signal, browserOwnerId));
        }
        if (definition.name === "skillOperator") {
          const scope = typeof args.scope === "string" ? args.scope : undefined;
          const source = typeof args.source === "string" ? args.source.trim() : "";
          const needsWorkspace = scope === "workspace" || (args.action === "install" && source.length > 0 && !/^https?:\/\//i.test(source));
          const { directory } = await resolveTarget(target, needsWorkspace);
          const effectiveArgs = !directory && !scope ? { ...args, scope: "global" } : args;
          const current = await loadStandaloneTool("skillOperator", definition.name, directory, true);
          if (!current) throw new Error("工具已禁用或加载失败，请重新读取工具列表");
          const prepared = current.prepareArguments ? current.prepareArguments(effectiveArgs) : effectiveArgs;
          return current.execute(randomUUID(), prepared, signal, undefined, buildExtensionContext(directory, signal, browserOwnerId));
        }

        // 2. 有状态插件工具（如 wauleDirector 的 kilnPrepare / kilnTool / kilnExport）：按 MCP 会话 + 工作区复用实例
        if (owner) {
          const { directory } = await resolveTarget(target, true);
          const current = await resolveStatefulPluginTool(owner, definition.name, directory!, sessionState);
          if (!current) throw new Error("工具或节点已禁用，请重新读取工具列表");
          const prepared = current.prepareArguments ? current.prepareArguments(args) : args;
          return current.execute(randomUUID(), prepared, signal, undefined, buildExtensionContext(directory, signal, browserOwnerId));
        }

        // 3. 画布与其余工作区工具
        const canvasOperation = canvasOperations.some(operation => operation.name === definition.name);
        const { connection, directory } = await resolveTarget(target, true, canvasOperation);
        if (canvasOperation && definition.name !== "switchCanvas" && target.canvasId && typeof args.canvasId === "string" && target.canvasId !== args.canvasId) {
          throw new Error("target.canvasId 与 args.canvasId 必须指向同一画布");
        }
        if (["write", "edit"].includes(definition.name) && typeof args.path === "string") await assertFileNotOpen(directory!, args.path);
        const canvasId = target.canvasId ?? connection?.state.canvasId ?? undefined;
        const canvas: CanvasContext | undefined = connection ? {
          id: canvasId ?? "mcp",
          tools: connection.state.tools,
          call: (request, callSignal) => callControl(connection.id, request.name, request.args, callSignal ?? signal, directory, canvasId),
        } : undefined;
        const current = (await createAgentTools(directory!, canvas, undefined, false)).find(tool => tool.name === definition.name);
        if (!current) throw new Error("工具已禁用，或所需 WauleFlow 页面未连接，请重新读取工具列表");
        if (definition.name === "browser" && directory) sessionState.browserCwds.add(directory);
        const prepared = current.prepareArguments ? current.prepareArguments(args) : args;
        return current.execute(randomUUID(), prepared, signal, undefined, buildExtensionContext(directory, signal, browserOwnerId));
      },
      definition.prepareArguments,
    ));
  }

  const fileSchema = z.strictObject({
    action: z.enum(["list", "mkdir", "rename", "remove", "readBinary", "writeBinary"]), path: z.string().max(4096).default(""),
    target: z.string().max(4096).optional(), recursive: z.boolean().default(false),
    base64: z.string().max(28_000_000).base64().optional(), exclusive: z.boolean().default(true),
  });
  const fileJsonSchema = z.toJSONSchema(fileSchema, { io: "input" }) as { properties?: { base64?: Record<string, unknown> } };
  if (fileJsonSchema.properties?.base64) {
    delete fileJsonSchema.properties.base64.format;
    fileJsonSchema.properties.base64.contentEncoding = "base64";
  }
  tools.push(wrapTool(
    "workspaceFiles",
    "列出、创建目录（支持 recursive）、重命名或删除工作区文件；readBinary/writeBinary 通过 base64 传输不超过 20MB 的媒体，writeBinary 自动创建缺失父目录且默认不覆盖。文本读写复用已启用的文件工具；打开中的画布或文档必须通过专门工具修改。",
    fileJsonSchema,
    async (input, target, signal) => {
      const args = fileSchema.parse(input);
      const workspaceTool = (await listTools()).find(tool => tool.name === "workspace");
      if (!workspaceTool?.enabled || workspaceTool.loadError) throw new Error("工作区文件工具未启用或加载失败");
      if (!["list", "readBinary"].includes(args.action) && "readOnly" in workspaceTool.config && workspaceTool.config.readOnly === true) {
        throw new Error("当前工作区文件工具为只读模式");
      }
      const { directory } = await resolveTarget(target);
      const allowMissingParents = args.action === "writeBinary" || (args.action === "mkdir" && args.recursive);
      const source = await resolveWorkspacePath(directory!, args.path, allowMissingParents);
      signal.throwIfAborted();
      if (args.action === "list") {
        return (await readdir(source.path, { withFileTypes: true }))
          .filter(item => item.isFile() || item.isDirectory())
          .map(item => ({ name: item.name, type: item.isDirectory() ? "directory" : "file" }));
      }
      if (args.action === "readBinary") {
        const info = await stat(source.path);
        if (!info.isFile() || info.size > 20 * 1024 * 1024) throw new Error("文件必须是不超过20MB的普通文件");
        return { path: args.path, base64: (await readFile(source.path, { signal })).toString("base64") };
      }
      protectWorkspaceRoot(directory!, source.path);
      await assertFileNotOpen(directory!, args.path);
      if (args.action === "mkdir") {
        await mkdirWorkspaceDirectory(source.path, args.recursive);
        return { success: true };
      }
      if (args.action === "writeBinary") {
        if (args.base64 === undefined) throw new Error("写入二进制文件需要 base64");
        const bytes = Buffer.from(args.base64, "base64");
        if (bytes.length > 20 * 1024 * 1024) throw new Error("文件不能超过20MB");
        const parentDir = dirname(source.path);
        if (parentDir !== directory!) await mkdirWorkspaceDirectory(parentDir, true);
        const resolvedTarget = await resolveWorkspacePath(directory!, args.path);
        const release = lockWorkspaceFiles([resolvedTarget.path]);
        try {
          await writeWorkspaceFile(resolvedTarget.path, bytes, args.exclusive);
        } finally { release(); }
        return { success: true };
      }
      const destination = args.action === "rename" && args.target ? await resolveWorkspacePath(directory!, args.target) : undefined;
      if (args.action === "rename" && !destination) throw new Error("重命名需要提供 args.target");
      if (destination) {
        protectWorkspaceRoot(directory!, destination.path);
        destination.path = resolve(dirname(destination.path), basename(resolve(directory!, args.target!)));
      }
      const release = lockWorkspaceFiles([source.path, ...(destination ? [destination.path] : [])]);
      try {
        if (destination) await renameWorkspaceFile(source.path, destination.path);
        else await removeWorkspaceFile(directory!, source.path, args.recursive);
      } finally { release(); }
      return { success: true };
    },
  ));

  tools.push(wrapTool(
    "listModels",
    "查询 WauleFlow 当前登录账号在云端网关下可用的语言/文本模型（供 runAgent）与图片/视频/音频媒体模型（供 generateMedia/getMediaPrice 及画布生成节点），返回 providerId、modelId、支持的比例/分辨率/时长、supportsGridUpscale（如 midjourney-v9）、muse-image-2.0、frameModeOmitsRatio、音频能力（suno-v6/suno-v6.1 的 supportsMusicGeneration/musicLimits；seed-audio-1.5 的 scenarios/supportsVoiceDesign/scenarioLimits/voices）及价格摘要。无需工作区或前端页面。",
    z.toJSONSchema(listModelsSchema, { io: "input" }),
    async input => {
      const { kind, fresh } = listModelsSchema.parse(input);
      const wantText = kind === "all" || kind === "text";
      const wantMedia = kind !== "text";
      const [textModels, allMedia] = await Promise.all([
        wantText ? listAiModels({ fresh }) : Promise.resolve(undefined),
        wantMedia ? listMediaModels({ fresh }) : Promise.resolve(undefined),
      ]);
      const mediaModels = allMedia && (kind === "image" || kind === "video" || kind === "audio")
        ? allMedia.filter(model => model.type === kind)
        : allMedia;
      return {
        ...(textModels !== undefined ? { textModels } : {}),
        ...(mediaModels !== undefined ? { mediaModels } : {}),
      };
    },
  ));

  tools.push(wrapTool(
    "getMediaPrice",
    "按图片、视频或音频模型及参数向云端网关查询预估生成费用（支持 midjourney-v9 首轮四宫格与二阶段 other: { action: 'upscale', source_task_id, upscale_index } 4K 放大询价）。若参数包含工作区参考素材（images/videos/audios/firstFrame/lastFrame），须提供工作区目录或打开项目；纯文本或放大询价无需工作区。",
    z.toJSONSchema(mediaPriceSchema, { io: "input" }),
    async (input, target, signal) => {
      const { mediaType, fresh, videoDurations, ...rawRequest } = mediaPriceSchema.parse(input);
      const schema = mediaType === "image"
        ? imagePriceSchema
        : mediaType === "audio"
          ? audioPriceSchema
          : videoGenerationSchema.extend({ prompt: z.string().trim().max(100000) });
      const parsed = schema.parse(prepareMediaRequest(rawRequest, schema));
      const hasWorkspaceRefs = Boolean(
        ("images" in parsed && parsed.images?.length)
        || ("videos" in parsed && parsed.videos?.length)
        || ("audios" in parsed && parsed.audios?.length)
        || ("firstFrame" in parsed && parsed.firstFrame)
        || ("lastFrame" in parsed && parsed.lastFrame),
      );
      const { directory } = await resolveTarget(target, hasWorkspaceRefs);
      return getMediaPrice(directory, mediaType, parsed, signal, fresh, videoDurations?.length ? videoDurations : undefined);
    },
  ));

  tools.push(wrapTool(
    "generateMedia",
    "直接通过 WauleFlow 云端网关生成图片、视频或音频并保存到工作区（默认 assets/generated），无需打开画布界面。先用 listModels 查询有效 providerId/modelId 与规格：含 midjourney-v9（首轮 1K 四宫格，同步返回 remoteTaskId 与 midjourney；二阶段 4K 放大传 other: { action: 'upscale', source_task_id, upscale_index: 1..4 }）、muse-image-2.0（仅 2K、7 种比例不含 21:9）、muse-video-2.0（仅 720p、4～30s）、seed-audio-1.5（text-reading 必填 voice 且 ≤300 字；omni-dubbing 多模态配音与音色设计 ≤10,000 字），以及 suno-v6/suno-v6.1（音乐与歌曲生成，按次计费，不传参考图/音/视频：灵感模式 custom=false 填 prompt≤3000 字配 instrumental；自定义模式 custom=true 必填 style≤1000 字、可选 title≤80/negative_tags≤1000/duration 10–360，非纯音乐必填歌词 prompt≤5000 字并可选 vocal_gender，自定义纯音乐 instrumental=true 允许空 prompt，单次按实际返回多首曲目并透出脱敏 music.tracks）。支持同步等待或传 async: true / taskId 启动持久化异步任务（由 mediaTask 查询或取消）。",
    z.toJSONSchema(generateMediaSchema, { io: "input" }),
    async (input, target, signal) => {
      const { mediaType, async: isAsync, taskId: providedTaskId, ...rawRequest } = generateMediaSchema.parse(input);
      const schema = mediaType === "image" ? imageGenerationSchema : mediaType === "video" ? videoGenerationSchema : audioGenerationSchema;
      const parsed = schema.parse(prepareMediaRequest(rawRequest, schema));
      const { directory } = await resolveTarget(target, true);
      if (isAsync || providedTaskId) {
        const taskId = providedTaskId ?? randomUUID();
        await startMediaTask(directory!, taskId, mediaType, parsed);
        return { taskId, mediaType, state: "running" };
      }
      let providerData: ProviderTaskData | undefined;
      const files = await generateMedia(directory!, mediaType, parsed, signal, undefined, data => { providerData = data; });
      const remoteTaskId = typeof providerData?.remoteTaskId === "string" ? providerData.remoteTaskId.trim() : "";
      const midjourney = providerData?.midjourney && typeof providerData.midjourney === "object" && !Array.isArray(providerData.midjourney)
        ? providerData.midjourney
        : undefined;
      const music = providerData?.music && typeof providerData.music === "object" && !Array.isArray(providerData.music)
        ? providerData.music
        : undefined;
      return {
        mediaType,
        files,
        ...(remoteTaskId ? { remoteTaskId } : {}),
        ...(midjourney ? { midjourney } : {}),
        ...(music ? { music } : {}),
      };
    },
  ));

  tools.push(wrapTool(
    "mediaTask",
    "查询、恢复或取消目标工作区内的持久化异步媒体生成任务（适用于 generateMedia(async: true) 或画布生成节点启动的任务）；status 返回进度、结果及脱敏 providerData（含 midjourney-v9 的 remoteTaskId/midjourney 及 suno-v6/suno-v6.1 的 music.tracks 元数据）。",
    z.toJSONSchema(mediaTaskSchema, { io: "input" }),
    async (input, target) => {
      const { action, taskIds, resume } = mediaTaskSchema.parse(input);
      const { directory } = await resolveTarget(target, true);
      if (action === "cancel") {
        await cancelMediaTasks(directory!, taskIds);
        return { cancelled: true, taskIds };
      }
      return getMediaTasksStatus(directory!, taskIds, resume);
    },
  ));

  tools.push(wrapTool(
    "transcribeAudio",
    "将工作区内的音频文件通过 WauleFlow 云端语音识别服务转写为文本或字幕（支持 json/text/srt/vtt/verbose_json），无需打开画布界面。若需本地离线转写，可使用 processLocalMedia(mediaType='audio', options={operation:'transcribe'})。",
    z.toJSONSchema(transcribeAudioSchema, { io: "input" }),
    async (input, target, signal) => {
      const args = transcribeAudioSchema.parse(input);
      await getValidAccessToken({ signal });
      const { directory } = await resolveTarget(target, true);
      const resolved = await resolveWorkspacePath(directory!, args.path);
      const uploaded = await uploadFileToOss({
        filePath: resolved.path,
        purpose: "input",
        mimeType: args.mimeType || "audio/mpeg",
        signal,
      });
      return fetchCloudJson<unknown>("/v1/audio/transcriptions", {
        method: "POST",
        authenticated: true,
        body: {
          input_object_key: uploaded.objectKey,
          ...(args.model ? { model: args.model } : {}),
          ...(args.language ? { language: args.language } : {}),
          ...(args.prompt ? { prompt: args.prompt } : {}),
          ...(args.responseFormat ? { response_format: args.responseFormat } : {}),
        },
        timeoutMs: 120000,
        signal,
      });
    },
  ));

  tools.push(wrapTool(
    "processLocalMedia",
    "直接对工作区内的图片、视频或音频运行 WauleFlow 本机 AI 媒体模型工具箱，无需打开画布界面。图片支持 upscale/normalMap/lineArt/animeMask/handPose；视频支持 portraitMatting/restoreSubtitles/readSubtitles/trackTarget/repairBadFrame/upscale/interpolate/reframe/blurBackground；音频支持 separateVocals/denoiseSpeech/tightenSpeech/transcribe。结果自动保存在工作区 assets/<uuid>/ 下并返回相对路径。可先用 appOperation(getLocalModelsStatus) 检查模型就绪状态。",
    z.toJSONSchema(processLocalMediaSchema, { io: "input" }),
    async (input, target, signal) => {
      const args = processLocalMediaSchema.parse(input);
      const { directory } = await resolveTarget(target, true);
      const folderRel = `assets/${randomUUID()}`;
      const folderResolved = await resolveWorkspacePath(directory!, folderRel, true);
      await mkdirWorkspaceDirectory(folderResolved.path, true);
      const noopProgress = () => {};
      try {
        if (args.mediaType === "image") {
          const fileName = args.options.operation === "upscale" ? "realEsrgan.png" : `${args.options.operation}.png`;
          const output = `${folderRel}/${fileName}`;
          await processWorkspaceImage(directory!, args.source, output, args.options, noopProgress, signal);
          return { mediaType: "image", operation: args.options.operation, output };
        }
        if (args.mediaType === "video") {
          const fileName = args.options.operation === "readSubtitles"
            ? "result.vtt"
            : args.options.operation === "portraitMatting" && args.options.outputMode === "transparent"
              ? "result.webm"
              : "result.mp4";
          const output = `${folderRel}/${fileName}`;
          await processWorkspaceVideo(directory!, args.source, output, args.options, noopProgress, signal);
          return { mediaType: "video", operation: args.options.operation, output };
        }
        const audioFileNames = {
          separateVocals: "voice.wav",
          denoiseSpeech: "enhanced.wav",
          tightenSpeech: "dialogue.wav",
          transcribe: "subtitles.srt",
        } as const;
        const output = `${folderRel}/${audioFileNames[args.options.operation]}`;
        await processWorkspaceAudio(directory!, args.source, output, args.options, noopProgress, signal);
        return {
          mediaType: "audio",
          operation: args.options.operation,
          output,
          ...(args.options.operation === "separateVocals" ? { outputs: { voice: output, music: `${folderRel}/music.wav` } } : {}),
        };
      } catch (error) {
        await rmdir(folderResolved.path).catch(() => {});
        throw error;
      }
    },
  ));

  tools.push(wrapTool(
    "listAppOperations",
    "按需查询应用管理与协作操作及其参数（覆盖节点/工具/扩展/全局技能/全局素材库/工作区目录/云端账号/全局记忆与 AGENTS.md/Agent 会话与定时自动化/本地 AI 模型/外部 MCP 列表/跨设备同伴与收件箱/共享素材库/团队项目）。支持按 name 精确查询或 query 关键词筛选；先查 schema 再调 appOperation。",
    z.toJSONSchema(z.strictObject({ name: z.string().optional(), query: z.string().optional() })),
    async args => {
      const name = typeof args.name === "string" ? args.name.trim() : "";
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      return appOperations
        .filter(item => (!name || item.name === name) && (!query || item.name.toLowerCase().includes(query) || item.description.toLowerCase().includes(query)))
        .map(({ name: opName, description, parameters, directoryMode }) => {
          const schema = z.toJSONSchema(parameters) as { properties?: Record<string, unknown>; required?: string[] };
          if (directoryMode) {
            delete schema.properties?.directory;
            schema.required = schema.required?.filter(key => key !== "directory");
          }
          return { name: opName, description, ...(directoryMode ? { directoryMode } : {}), parameters: schema };
        });
    },
  ));

  tools.push(wrapTool(
    "appOperation",
    "执行 listAppOperations 公布的应用管理与协作操作，parameters 必须符合对应 schema（无参数操作可省略或传 {}）。带 directoryMode 的操作由 target.directory 或当前页面工作区自动注入目录。",
    z.toJSONSchema(z.strictObject({ name: z.string(), parameters: z.record(z.string(), z.json()).default({}) }), { io: "input" }),
    async (args, target, signal) => {
      const operation = appOperations.find(item => item.name === args.name);
      if (!operation) throw new Error("应用操作不存在，请查询 listAppOperations");
      const rawParameters = isPlainObject(args.parameters) ? { ...args.parameters } : {};
      const parameters = sanitizeToolArguments(rawParameters, z.toJSONSchema(operation.parameters, { io: "input" })) as Record<string, unknown>;
      if (operation.directoryMode === "required") {
        parameters.directory = (await resolveTarget(target, true)).directory;
      } else if (operation.directoryMode === "optional" && typeof parameters.path === "string" && parameters.path.trim()) {
        parameters.directory = (await resolveTarget(target, true)).directory;
      }
      const result = await runAppOperation(operation.name, parameters, signal);
      let refresh = {};
      if (operation.refresh) {
        const name = operation.refresh.nameField ? parameters[operation.refresh.nameField] : (result as { name?: string } | null)?.name;
        refresh = await refreshResources({ type: operation.refresh.type, name }, signal);
      }
      return { result: redactSecrets(result), ...refresh };
    },
  ));

  const runAgentSchema = z.strictObject({
    prompt: z.string().trim().min(1), providerId: z.string().min(1), modelId: z.string().min(1),
    sessionFile: z.string().regex(/^[\w-]+\.jsonl$/).optional(), thinkingLevel: z.enum(thinkingLevels).optional(),
  });
  tools.push(wrapTool(
    "runAgent",
    "按用户请求调用 WauleFlow 内置 Agent，等待本轮完成并返回对话文件与回复；会使用配置的模型（先通过 listModels(kind='text') 查询可用 providerId 与 modelId）。外部 Agent 可直接操作其他工具，仅需要委托内置 Agent 时调用。支持 MCP 取消，历史保存到工作区。",
    z.toJSONSchema(runAgentSchema),
    async (input, target, signal) => {
      const args = runAgentSchema.parse(input);
      const { directory, connection } = await resolveTarget(target, true, true);
      let canvasId = target.canvasId ?? connection?.state.canvasId ?? undefined;
      const canvas: CanvasContext | undefined = connection ? {
        get id() { return canvasId ?? "mcp"; }, tools: connection.state.tools,
        async call(request, callSignal) {
          const redirectsCanvas = request.name === "addCanvas" || request.name === "switchCanvas"
            || (request.name === "renameCanvas" && (request.args.canvasId === undefined || request.args.canvasId === canvasId));
          const result = await callControl(connection.id, request.name, request.args, callSignal ?? signal, directory, canvasId);
          if (redirectsCanvas && result && typeof result === "object" && "id" in result && typeof result.id === "string") canvasId = result.id;
          return result;
        },
      } : undefined;
      const blocks = new Map<string, string>();
      let sessionFile = args.sessionFile;
      await runAgent({ ...args, cwd: directory!, canvas, signal }, event => {
        if (event.type === "session") sessionFile = event.file;
        if (event.type === "text") blocks.set(event.blockId, event.content ?? (blocks.get(event.blockId) ?? "") + (event.delta ?? ""));
      });
      return { sessionFile, text: [...blocks.values()].join("\n") };
    },
  ));

  return tools.map(tool => ({
    ...tool,
    execute(input, signal, context) {
      const requestSignal = AbortSignal.any([signal, authorizationSignal]);
      requestSignal.throwIfAborted();
      return tool.execute(input, requestSignal, context);
    },
  }));
}
