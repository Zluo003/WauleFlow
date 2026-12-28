import { resolveRequestLocale, runWithLocale, t, translateError } from "@/lib/i18n";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { mkdir, readdir, readFile, realpath, stat } from "@wauleflow/file";
import { z } from "zod";
import { parseFrontmatter, type ExtensionContext, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { CanvasContext } from "@wauleflow/tools-scaffold/runtime";
import { canvasOperations } from "@wauleflow/tool-canvas/runtime";
import type { McpTool, McpToolContext } from "@wauleflow/mcp";
import { createAgentToolContext, sanitizeToolArguments, unwrapToolArgumentsEnvelope, wrapToolArguments } from "@/agent/tools";
import { createSkillContext } from "@/agent/skills";
import { run as runAgent } from "@/agent";
import conf from "@/utils/conf";
import { browserRuntime } from "@/utils/browser";
import { sharedMediaToolSpecs } from "@/utils/media/agentTools";
import { callControl, getConnection, listConnections } from "@/utils/mcp/control";
import { appOperations, runAppOperation } from "@/utils/mcp/operations";
import { listEnabledGlobalSkills } from "@/utils/mcp/resources";
import * as skillFile from "@/utils/skills/files";
import { listNodeServerTools, loadNodeServerTool } from "@/utils/plugins/nodes";
import { listTools, loadTool, validateToolConfig } from "@/utils/plugins/tools";
import { isWithin, lockWorkspaceFiles, mkdirWorkspaceDirectory, protectWorkspaceRoot, removeWorkspaceFile, renameWorkspaceFile, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { getRuntimePlatform } from "@/lib/platform";
import { thinkingLevels } from "@/lib/modelReasoning";

const jsonSchemaOptions = { io: "input", target: "draft-07" } as const;
const targetSchema = z.strictObject({ connectionId: z.uuid().optional(), directory: z.string().min(1).max(4096).optional(), canvasId: z.string().min(1).max(256).optional() });
const targetJsonSchema = z.toJSONSchema(targetSchema, jsonSchemaOptions);
const requestSchema = z.strictObject({ target: targetSchema.optional(), args: z.record(z.string(), z.unknown()) });
const placeholderTextPattern = /^(?:\/+|-+|none|null|nil|undefined|n\/a|na|empty|无|空|\(none\)|<none>)$/i;
const zeroUuid = "00000000-0000-0000-0000-000000000000";

function formatMcpZodError(toolName: string, error: z.ZodError): string {
  const issues = error.issues.slice(0, 6).map(issue => {
    const path = issue.path.length ? issue.path.join(".") : "参数";
    switch (issue.code) {
      case "custom": return `${path}：${issue.message}`;
      case "unrecognized_keys": return `${path} 包含不支持的字段：${issue.keys.join("、")}`;
      case "invalid_type": return `${path} 类型无效（应为 ${issue.expected}）`;
      case "invalid_value": return `${path} 只能取 ${issue.values.map(value => JSON.stringify(value)).join(" / ")}`;
      case "too_small": return issue.origin === "string" ? `${path} 不能为空` : `${path} 不能小于 ${issue.minimum}`;
      case "too_big": return issue.origin === "string" ? `${path} 长度不能超过 ${issue.maximum}` : `${path} 不能超过 ${issue.maximum}`;
      default: return `${path}：${issue.message}`;
    }
  });
  return `${toolName} 参数不符合要求：${issues.join("；")}${error.issues.length > 6 ? " 等" : ""}`;
}

function parseMcpInput<Schema extends z.ZodType>(toolName: string, schema: Schema, input: unknown): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(formatMcpZodError(toolName, parsed.error));
}

function parseJsonObjectIfNeeded(value: unknown): Record<string, unknown> | undefined {
  if (isPlainObject(value)) return value;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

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
  const parsed = parseJsonObjectIfNeeded(value);
  if (!parsed) return value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(parsed)) {
    if (item === null || item === undefined) continue;
    if ((key === "connectionId" || key === "directory" || key === "canvasId") && typeof item === "string") {
      const trimmed = item.trim();
      if (!trimmed || placeholderTextPattern.test(trimmed)) continue;
      if (key === "connectionId" && trimmed.toLowerCase() === zeroUuid) continue;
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
    inputSchema: { type: "object", properties: { target: targetJsonSchema, args: argsSchema }, required: ["args"], additionalProperties: false },
    prepareArguments(input) {
      if (input === null || input === undefined || (typeof input === "string" && !input.trim())) {
        return { args: {} };
      }
      const parsedInput = parseJsonObjectIfNeeded(input);
      if (!parsedInput) return input;
      const next: Record<string, unknown> = { ...parsedInput };
      if ("target" in next) {
        const cleanedTarget = sanitizeTarget(next.target);
        if (cleanedTarget === undefined) delete next.target;
        else next.target = cleanedTarget;
      }
      // ACT: 部分 MCP 客户端/大模型省略外层 args 信封而直接扁平传参；自动将除 target 外的顶层键归入 args，避免撞 additionalProperties 拒单。
      let rawArgs: unknown;
      if ("args" in next) {
        rawArgs = next.args === null || next.args === undefined || (typeof next.args === "string" && !next.args.trim()) ? {} : next.args;
      } else {
        const flatArgs: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(next)) {
          if (key === "target") continue;
          flatArgs[key] = item;
          delete next[key];
        }
        rawArgs = flatArgs;
      }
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
      const { args, target = {} } = parseMcpInput(name, requestSchema, input);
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

async function loadPluginToolForExecution(
  owner: { kind: "node" | "tool"; name: string },
  toolName: string,
  directory: string,
  canvas?: CanvasContext,
): Promise<ToolDefinition | undefined> {
  if (owner.kind === "node") {
    const activeNodes = await listNodeServerTools();
    if (!activeNodes.some(item => item.name === owner.name)) return undefined;
    const { plugin, metadata, config } = await loadNodeServerTool(owner.name);
    const context = createAgentToolContext(directory, config, canvas);
    const definitions = (await plugin.createTools(context)).map(tool =>
      wrapToolArguments({ ...tool, promptGuidelines: [...(metadata.prompt ? [metadata.prompt] : []), ...(tool.promptGuidelines ?? [])] }),
    );
    return definitions.find(tool => tool.name === toolName);
  }
  const entry = (await listTools()).find(item => item.name === owner.name);
  if (!entry?.enabled || entry.loadError) return undefined;
  const { plugin, metadata } = await loadTool(owner.name);
  const config = validateToolConfig(plugin, entry.config);
  const context = createAgentToolContext(directory, config, canvas);
  const definitions = (await plugin.createTools(context)).map(tool =>
    wrapToolArguments({ ...tool, promptGuidelines: [...(metadata.prompt ? [metadata.prompt] : []), ...(tool.promptGuidelines ?? [])] }),
  );
  return definitions.find(tool => tool.name === toolName);
}

const getAppStateInputSchema = { type: "object", properties: {}, additionalProperties: false };
const readSkillMaxInlineBytes = 200 * 1024;
const readSkillSchema = z.strictObject({
  name: z.string().trim().min(1).max(1024),
  path: z.string().trim().min(1).max(1024).optional(),
  offset: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(2000).optional(),
});
const readSkillJsonSchema = z.toJSONSchema(readSkillSchema, jsonSchemaOptions) as Record<string, unknown>;

function prepareGetAppStateArgs(input: unknown): Record<string, unknown> {
  if (input === null || input === undefined || (typeof input === "string" && !input.trim())) return {};
  const unwrapped = unwrapToolArgumentsEnvelope(input, "getAppState", getAppStateInputSchema);
  if (isPlainObject(unwrapped)) {
    const keys = Object.keys(unwrapped);
    // 兼容外部 MCP 客户端按通用契约给 getAppState 包裹 { args: {} } 或 { target, args: {} }。
    if (keys.every(key => key === "args" || key === "target") && (unwrapped.args === undefined || unwrapped.args === null || (isPlainObject(unwrapped.args) && Object.keys(unwrapped.args).length === 0))) {
      return {};
    }
  }
  return sanitizeToolArguments(unwrapped, getAppStateInputSchema) as Record<string, unknown>;
}

function prepareReadSkillArgs(input: unknown): unknown {
  if (input === null || input === undefined || (typeof input === "string" && !input.trim())) return {};
  let candidate: unknown = parseJsonObjectIfNeeded(input) ?? input;
  if (isPlainObject(candidate) && !("name" in candidate) && "args" in candidate) {
    const inner = parseJsonObjectIfNeeded(candidate.args) ?? candidate.args;
    if (isPlainObject(inner)) candidate = inner;
  }
  const unwrapped = unwrapToolArgumentsEnvelope(candidate, "readSkill", readSkillJsonSchema);
  const sanitized = sanitizeToolArguments(unwrapped, readSkillJsonSchema);
  if (!isPlainObject(sanitized)) return sanitized;
  const cleaned: Record<string, unknown> = { ...sanitized };
  if (typeof cleaned.path === "string") {
    const trimmed = cleaned.path.trim();
    if (!trimmed || placeholderTextPattern.test(trimmed)) delete cleaned.path;
    else cleaned.path = trimmed;
  }
  if (typeof cleaned.offset === "number" && cleaned.offset <= 0) delete cleaned.offset;
  if (typeof cleaned.limit === "number" && cleaned.limit <= 0) delete cleaned.limit;
  return cleaned;
}

function sliceLinesWithinBytes(lines: string[], startIndex: number, endIndexExclusive: number, maxBytes: number) {
  const kept: string[] = [];
  let usedBytes = 0;
  for (let index = startIndex; index < endIndexExclusive; index++) {
    const line = lines[index]!;
    const lineBytes = Buffer.byteLength(line, "utf8");
    const extra = kept.length > 0 ? 1 + lineBytes : lineBytes;
    if (kept.length > 0 && usedBytes + extra > maxBytes) {
      return { content: kept.join("\n"), endLine: startIndex + kept.length, truncatedByBytes: true };
    }
    if (kept.length === 0 && lineBytes > maxBytes) {
      const sliced = Buffer.from(line, "utf8").subarray(0, maxBytes).toString("utf8");
      return { content: sliced, endLine: startIndex + 1, truncatedByBytes: true };
    }
    kept.push(line);
    usedBytes += extra;
  }
  return { content: kept.join("\n"), endLine: startIndex + kept.length, truncatedByBytes: false };
}

export async function getMcpTools(): Promise<McpTool[]> {
  const authorizationSignal = authorizationController.signal;
  const pluginErrors: string[] = [];
  const tools: McpTool[] = [{
    name: "getAppState",
    description: t`列出连接的 WauleFlow 页面及其 connectionId、工作目录、当前画布、已加载画布 canvasIds、项目列表、节点能力以及当前已启用的全局技能列表 enabledSkills（含 name、description、uri、source、version）。控制多个页面时用 target.connectionId 明确操作对象；画布工具通过 canvasId 指定目标，可并行操作不同画布且不切换界面。服务端工作区工具可显式指定 target.directory。`,
    inputSchema: getAppStateInputSchema,
    prepareArguments: prepareGetAppStateArgs,
    async execute(_input, signal) {
      const workspaceRoot = resolve(dirname(conf.path), "workspaces");
      await mkdir(workspaceRoot, { recursive: true });
      const enabledSkills = await listEnabledGlobalSkills(signal).catch(() => []);
      const pluginError = pluginErrors.length ? pluginErrors.join("；") : undefined;
      return { connections: listConnections(), workspaceRoot, enabledSkills, ...(pluginError ? { pluginError } : {}) };
    },
  }, {
    name: "readSkill",
    description: "按名称只读获取已启用全局技能的 SKILL.md 或指定附属资料文本，无需工作目录（target.directory）。支持 offset/limit 按行分段读取；未传分页参数且单文件超过 200KB 时自动返回前 200KB 并给出分段提示。",
    inputSchema: readSkillJsonSchema,
    prepareArguments: prepareReadSkillArgs,
    async execute(input, signal) {
      const args = parseMcpInput("readSkill", readSkillSchema, input);
      if (!skillFile.isEnabled(args.name)) {
        throw new Error(t`技能“${args.name}”已禁用，请在 WauleFlow 设置中启用`);
      }
      const { mainPath, files } = await skillFile.list(args.name);
      const { target: mainTarget } = await skillFile.locate(args.name);
      const skillsDir = skillFile.directory();
      const topDir = relative(skillsDir, mainTarget).split(sep)[0] ?? "";
      const builtin = skillFile.isBuiltin(topDir) || skillFile.isBuiltin(args.name);
      let metadata: Record<string, unknown> = {};
      try {
        const mainText = await readFile(mainTarget, { encoding: "utf8", signal });
        const { frontmatter } = parseFrontmatter(mainText);
        if (frontmatter.metadata && typeof frontmatter.metadata === "object" && !Array.isArray(frontmatter.metadata)) {
          metadata = frontmatter.metadata as Record<string, unknown>;
        }
      } catch (error) {
        if (signal.aborted) throw error;
      }
      if (skillFile.isHiddenBuiltin(args.name, metadata, builtin)) {
        throw new Error(t`技能“${args.name}”不存在`);
      }

      const requestedPath = args.path ?? mainPath;
      const isMain = requestedPath === mainPath || requestedPath === "SKILL.md" && mainPath === "SKILL.md";
      if (!isMain && !files.includes(requestedPath)) {
        throw new Error(`技能“${args.name}”中不存在文件“${requestedPath}”，可用文件：${files.join("、")}`);
      }
      const { target } = await skillFile.locate(args.name, isMain ? undefined : requestedPath);
      const bytes = await readFile(target, { signal });
      if (bytes.byteLength > skillFile.maxBytes) throw new Error("技能文件不能超过 20 MB");
      if (bytes.includes(0)) throw new Error("该附属资料为二进制文件，请使用 resources/read 按 URI 读取");
      let rawText: string;
      try {
        rawText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new Error("该附属资料不是有效的 UTF-8 文本，请使用 resources/read 按 URI 读取");
      }

      const normalized = rawText.replace(/\r\n?/g, "\n");
      const lines = normalized.split("\n");
      const totalLines = lines.length;
      const hasRange = args.offset !== undefined || args.limit !== undefined;
      if (hasRange) {
        const startLine = Math.min(Math.max(1, args.offset ?? 1), Math.max(1, totalLines));
        const requestedEnd = Math.min(totalLines, startLine + (args.limit ?? 200) - 1);
        const sliced = sliceLinesWithinBytes(lines, startLine - 1, requestedEnd, readSkillMaxInlineBytes);
        const truncated = startLine > 1 || sliced.endLine < totalLines || sliced.truncatedByBytes;
        return {
          name: args.name,
          path: isMain ? mainPath : requestedPath,
          content: sliced.content,
          totalLines,
          startLine,
          endLine: sliced.endLine,
          truncated,
          ...(isMain ? { files } : {}),
          ...(sliced.truncatedByBytes ? { hint: "单段内容超过 200KB，已截断；请调小 limit 或继续传入更大 offset 分段读取，亦可使用 skillOperator 分段读取" } : {}),
        };
      }

      if (Buffer.byteLength(normalized, "utf8") <= readSkillMaxInlineBytes) {
        return {
          name: args.name,
          path: isMain ? mainPath : requestedPath,
          content: normalized,
          totalLines,
          truncated: false,
          ...(isMain ? { files } : {}),
        };
      }

      const preview = sliceLinesWithinBytes(lines, 0, totalLines, readSkillMaxInlineBytes);
      return {
        name: args.name,
        path: isMain ? mainPath : requestedPath,
        content: preview.content,
        totalLines,
        startLine: 1,
        endLine: preview.endLine,
        truncated: true,
        ...(isMain ? { files } : {}),
        hint: "技能内容超过 200KB，已返回前段内容；请传入 offset/limit 继续分段读取，或使用 skillOperator 分段读取",
      };
    },
  }];

  for (const [name, schema] of Object.entries(uiSchemas)) {
    tools.push(wrapTool(name, uiDescriptions[name as keyof typeof uiSchemas], z.toJSONSchema(schema, jsonSchemaOptions), async (input, target, signal) => {
      const args = parseMcpInput(name, schema, input);
      const { connection, directory } = await resolveTarget(target, !["openProject", "getSettings", "updateSettings"].includes(name));
      if (!connection) throw new Error("请先打开 WauleFlow 桌面或网页");
      if (name === "openProject") await resolveDirectory((args as { directory: string }).directory);
      const result = await callControl(connection.id, name, args, signal, directory);
      return name === "getSettings" || name === "updateSettings" ? redactSecrets(result) : result;
    }));
  }

  // ACT: 逐插件 try/catch 隔离加载节点服务与工具插件，单插件损坏或重名仅记录 pluginErrors，绝不连坐清空其余正常 MCP 工具。
  const canvasStub: CanvasContext = { id: "mcp", tools: [], async call() { throw new Error("尚未绑定画布"); } };
  const baseContext = createAgentToolContext(dirname(conf.path), {}, canvasStub);
  const definitions: ToolDefinition[] = [];
  const definitionOwners = new Map<string, { kind: "node" | "tool"; name: string; stateful: boolean }>();
  const seenToolNames = new Map<string, string>();
  const appendPluginDefinitions = (
    owner: { kind: "node" | "tool"; name: string; stateful: boolean },
    label: string,
    prompt: string,
    loadedDefs: ToolDefinition[],
  ) => {
    for (const def of loadedDefs) {
      if (!def.name || typeof def.execute !== "function") {
        pluginErrors.push(t`${label} 返回了无效的工具`);
        continue;
      }
      const existingOwner = seenToolNames.get(def.name);
      if (existingOwner) {
        pluginErrors.push(t`工具名称重复：${`${def.name} ("${existingOwner}", "${label}")`}`);
        continue;
      }
      seenToolNames.set(def.name, label);
      definitionOwners.set(def.name, owner);
      definitions.push(wrapToolArguments({
        ...def,
        promptGuidelines: [...(prompt ? [prompt] : []), ...(def.promptGuidelines ?? [])],
      }));
    }
  };

  const nodeServices = await listNodeServerTools().catch(error => {
    pluginErrors.push(translateError(error));
    return [];
  });
  for (const service of nodeServices) {
    try {
      const { plugin, metadata, config } = await loadNodeServerTool(service.name);
      const loadedDefs = await plugin.createTools({ ...baseContext, config });
      appendPluginDefinitions({ kind: "node", name: service.name, stateful: true }, service.displayName, metadata.prompt ?? "", loadedDefs);
    } catch (error) {
      pluginErrors.push(`${service.displayName}：${translateError(error)}`);
    }
  }
  const installedTools = await listTools().catch(error => {
    pluginErrors.push(translateError(error));
    return [];
  });
  for (const item of installedTools) {
    if (nodeServices.some(node => node.name === item.name)) continue;
    if (!item.enabled) continue;
    if (item.loadError) {
      pluginErrors.push(`${item.displayName}：${item.loadError}`);
      continue;
    }
    try {
      const { plugin, metadata } = await loadTool(item.name);
      const config = validateToolConfig(plugin, item.config);
      const loadedDefs = await plugin.createTools({ ...baseContext, config });
      appendPluginDefinitions({ kind: "tool", name: item.name, stateful: statefulToolPlugins.has(item.name) }, item.displayName, metadata.prompt ?? "", loadedDefs);
    } catch (error) {
      pluginErrors.push(`${item.displayName}：${translateError(error)}`);
    }
  }

  for (const definition of definitions) {
    if (definition.name === "developPlugin") continue;
    if (tools.some(tool => tool.name === definition.name)) {
      pluginErrors.push(t`MCP 工具名称重复：${definition.name}`);
      continue;
    }
    const owner = definitionOwners.get(definition.name)!;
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
        if (owner.stateful) {
          const { directory } = await resolveTarget(target, true);
          const current = await resolveStatefulPluginTool(owner, definition.name, directory!, sessionState);
          if (!current) throw new Error("工具或节点已禁用，请重新读取工具列表");
          const prepared = current.prepareArguments ? current.prepareArguments(args) : args;
          return current.execute(randomUUID(), prepared, signal, undefined, buildExtensionContext(directory, signal, browserOwnerId));
        }

        // 3. 画布与其余工作区工具：按所属插件定向加载，不受其他插件异常影响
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
        const current = await loadPluginToolForExecution(owner, definition.name, directory!, canvas);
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
  const fileJsonSchema = z.toJSONSchema(fileSchema, jsonSchemaOptions) as { properties?: { base64?: Record<string, unknown> } };
  if (fileJsonSchema.properties?.base64) {
    delete fileJsonSchema.properties.base64.format;
    fileJsonSchema.properties.base64.contentEncoding = "base64";
  }
  tools.push(wrapTool(
    "workspaceFiles",
    "列出、创建目录（支持 recursive）、重命名或删除工作区文件；readBinary/writeBinary 通过 base64 传输不超过 20MB 的媒体，writeBinary 自动创建缺失父目录且默认不覆盖。文本读写复用已启用的文件工具；打开中的画布或文档必须通过专门工具修改。",
    fileJsonSchema,
    async (input, target, signal) => {
      const args = parseMcpInput("workspaceFiles", fileSchema, input);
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

  for (const spec of sharedMediaToolSpecs) {
    const description = spec.name === "processLocalMedia"
      ? `${spec.description}可先用 appOperation(getLocalModelsStatus) 检查模型就绪状态。`
      : spec.description;
    tools.push(wrapTool(
      spec.name,
      description,
      z.toJSONSchema(spec.mcpSchema ?? spec.schema, jsonSchemaOptions),
      (input, target, signal) => spec.execute(input, {
        resolveDirectory: async required => (await resolveTarget(target, required)).directory,
        signal,
      }),
      spec.prepareArguments,
    ));
  }

  tools.push(wrapTool(
    "listAppOperations",
    "按需查询应用管理与协作操作及其参数（覆盖节点/工具/扩展/全局技能/全局素材库/工作区目录/云端账号/全局记忆与 AGENTS.md/Agent 会话与定时自动化/本地 AI 模型/外部 MCP 列表/跨设备同伴与收件箱/共享素材库/团队项目）。支持按 name 精确查询或 query 关键词筛选；先查 schema 再调 appOperation。",
    z.toJSONSchema(z.strictObject({ name: z.string().optional(), query: z.string().optional() }), jsonSchemaOptions),
    async args => {
      const name = typeof args.name === "string" ? args.name.trim() : "";
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
      return appOperations
        .filter(item => (!name || item.name === name) && (!query || item.name.toLowerCase().includes(query) || item.description.toLowerCase().includes(query)))
        .map(({ name: opName, description, parameters, directoryMode }) => {
          const schema = z.toJSONSchema(parameters, jsonSchemaOptions) as { properties?: Record<string, unknown>; required?: string[] };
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
    z.toJSONSchema(z.strictObject({ name: z.string(), parameters: z.record(z.string(), z.json()).default({}) }), jsonSchemaOptions),
    async (args, target, signal) => {
      const operation = appOperations.find(item => item.name === args.name);
      if (!operation) throw new Error("应用操作不存在，请查询 listAppOperations");
      const rawParameters = isPlainObject(args.parameters) ? { ...args.parameters } : {};
      const parameters = sanitizeToolArguments(rawParameters, z.toJSONSchema(operation.parameters, jsonSchemaOptions)) as Record<string, unknown>;
      if (operation.directoryMode === "required") {
        parameters.directory = (await resolveTarget(target, true)).directory;
      } else if (operation.directoryMode === "optional" && typeof parameters.path === "string" && parameters.path.trim() && !placeholderTextPattern.test(parameters.path.trim())) {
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
    z.toJSONSchema(runAgentSchema, jsonSchemaOptions),
    async (input, target, signal) => {
      const args = parseMcpInput("runAgent", runAgentSchema, input);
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
