import { t, translateError } from "@/lib/i18n";
import { listMediaModels, generateMedia } from "@/utils/media/generation";
import { createWorkspaceFfmpeg, executeWorkspaceFfmpeg } from "@/utils/ffmpeg";
import { createBrowserContext } from "@/utils/browser";
import { createSandboxContext } from "@wauleflow/tool-sandbox/host";
import { canvasSchemas, isNodeToolAllowed, nodeToolPermissionsSchema } from "@wauleflow/tool-canvas/runtime";
import { getRuntimePlatform } from "@/lib/platform";
import { importImage } from "@/utils/workspace/chatImages";
import { basename, dirname, join, relative, resolve } from "node:path";
import { access, constants, copyFile, createReadStream, readFile, readdir, stat, withFileAccess } from "@wauleflow/file";
import {
  defineTool, createReadToolDefinition, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition,
  detectSupportedImageMimeTypeFromFile, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { CanvasContext, QuestionContext, ToolContext, ToolFiles, MediaGenerationRequest } from "@wauleflow/tools-scaffold/runtime";
import { asrRequestSchema } from "@wauleflow/tools-scaffold/runtime";
import conf from "@/utils/conf";
import { isWithin, resolveWorkspacePath, writeWorkspaceFile, renameWorkspaceFile, removeWorkspaceFile, lockWorkspaceFiles, mkdirWorkspaceDirectory, protectWorkspaceRoot } from "@/utils/workspace/files";
import { listTools, loadTool, validateToolConfig } from "@/utils/plugins/tools";
import { listNodeServerTools, loadNodeServerTool } from "@/utils/plugins/nodes";
import { createPluginModelContext } from "@/utils/plugins/modelContext";
import { createSkillContext } from "@/agent/skills";
import { createAssetContext } from "@/agent/assets";
import { formatZodError, parseToolInput, sanitizeToolArguments, unwrapToolArgumentsEnvelope, wrapToolArguments } from "./sanitizeToolArguments";
import { readDocument } from "@/utils/documents";
import { createMcpAgentTools } from "@/utils/mcp/servers";
import { createBuiltinMediaTools } from "@/utils/media/agentTools";
import { fetchCloudJson } from "@/utils/auth";

export function createAgentToolContext(cwd: string, config: Record<string, unknown> = {}, canvas?: CanvasContext, question?: QuestionContext, workspaceAvailable = true): ToolContext {
  const sourceCanvas = canvas;
  if (sourceCanvas) {
    canvas = {
      get id() { return sourceCanvas.id; },
      get snapshot() { return sourceCanvas.snapshot; },
      get tools() { return sourceCanvas.tools; },
      getNodeLabel: sourceCanvas.getNodeLabel?.bind(sourceCanvas),
      call(request, signal) {
        if (request.name === "nodeTools") {
          const { name } = parseToolInput("nodeTools", canvasSchemas.nodeTools, request.args);
          const permissions = parseToolInput("agentNodeTools", nodeToolPermissionsSchema, conf.get("settings", {}).agentNodeTools ?? {});
          if (!isNodeToolAllowed(name, permissions)) {
            throw new Error(t`Agent 已禁用节点函数 ${name}，请在顶部节点工具控制中开启后再调用`);
          }
        } else if (request.name === "batchCanvas") {
          const { steps } = parseToolInput("batchCanvas", canvasSchemas.batchCanvas, request.args);
          const permissions = parseToolInput("agentNodeTools", nodeToolPermissionsSchema, conf.get("settings", {}).agentNodeTools ?? {});
          for (const step of steps) {
            if (step.op === "nodeTools" && !isNodeToolAllowed(step.name, permissions)) {
              throw new Error(t`Agent 已禁用节点函数 ${step.name}，请在顶部节点工具控制中开启后再调用`);
            }
          }
        }
        return sourceCanvas.call(request, signal);
      },
    };
  }
  const skillsDirectory = join(dirname(conf.path), "skills");
  const requireWorkspace = () => { if (!workspaceAvailable) throw new Error("此对话未提供工作目录，无法使用文件或媒体操作"); };
  async function generate(mediaType: "image" | "video" | "audio", request: MediaGenerationRequest, signal?: AbortSignal) {
    requireWorkspace();
    signal?.throwIfAborted();
    return generateMedia(cwd, mediaType, request, signal);
  }
  const resolvePath = async (path: string, readOnly = false) => {
    requireWorkspace();
    const absolute = resolve(cwd, path);
    const root = readOnly && isWithin(skillsDirectory, absolute) ? skillsDirectory : cwd;
    return (await resolveWorkspacePath(root, relative(root, absolute), true)).path;
  };
  const withWritePaths = async (paths: string[], operation: (targets: string[]) => Promise<void>) => {
    const targets = await Promise.all(paths.map(path => resolvePath(path)));
    const release = lockWorkspaceFiles(targets);
    try { await operation(targets); }
    finally { release(); }
  };
  const files: ToolFiles = {
    importImage: url => { requireWorkspace(); return importImage(cwd, url); },
    readFile: async (path, readOnly = false, options) => {
      options?.signal?.throwIfAborted();
      const target = await resolvePath(path, readOnly);
      if (options?.maxBytes === undefined) return readFile(target, { signal: options?.signal });
      if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 0) throw new Error("文件读取上限无效");
      const chunks: Buffer[] = [];
      let size = 0;
      // ACT: 多读一字节判断超限，避免 stat 后文件增长导致整个大文件进入内存。
      for await (const chunk of createReadStream(target, { end: options.maxBytes, signal: options.signal })) {
        const content = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += content.byteLength;
        if (size > options.maxBytes) throw Object.assign(new Error("文件超过读取大小上限"), { code: "EFBIG" });
        chunks.push(content);
      }
      return Buffer.concat(chunks, size);
    },
    access: async (path, readOnly = false) => access(await resolvePath(path, readOnly)),
    stat: async (path, readOnly = false) => stat(await resolvePath(path, readOnly)),
    readdir: async (path, readOnly = false, signal) => readdir(await resolvePath(path, readOnly), { signal }),
    detectImageMimeType: async (path, readOnly = false) => {
      const target = await resolvePath(path, readOnly);
      return withFileAccess([target], "read", () => detectSupportedImageMimeTypeFromFile(target));
    },
    writeFile: (path, content, exclusive = false) => withWritePaths([path], async ([target]) => {
      await writeWorkspaceFile(target, content, exclusive);
    }),
    mkdir: async (path, recursive = false) => {
      await mkdirWorkspaceDirectory(await resolvePath(path), recursive);
    },
    rename: (path, target) => withWritePaths([path, target], async ([source, destination]) => {
      protectWorkspaceRoot(cwd, source);
      protectWorkspaceRoot(cwd, destination);
      await renameWorkspaceFile(source, resolve(dirname(destination), basename(resolve(cwd, target))));
    }),
    remove: (path, recursive = false) => withWritePaths([path], async ([target]) => {
      protectWorkspaceRoot(cwd, target);
      await removeWorkspaceFile(cwd, target, recursive);
    }),
    copyFile: (path, target, exclusive = false) => withWritePaths([path, target], async ([source, destination]) => {
      await copyFile(source, destination, exclusive ? constants.COPYFILE_EXCL : 0);
    }),
  };
  return {
    cwd, config, files, resolvePath, writeFile: files.writeFile, canvas, question,
    requireDirectModelAccess: () => { throw Object.assign(new Error("当前版本仅支持通过云端统一网关调用模型"), { status: 403 }); },
    model: createPluginModelContext(),
    skills: workspaceAvailable ? createSkillContext(cwd) : undefined, assets: createAssetContext(cwd, workspaceAvailable),
    browser: createBrowserContext(cwd),
    // ACT: OHOS 使用禁用 WASM 的嵌入式 Node，无法启动当前沙盒子进程。
    sandbox: workspaceAvailable && getRuntimePlatform().os !== "ohos" ? createSandboxContext({ files, resolvePath }) : undefined,
    asr: {
      async transcribe(path, options = {}) {
        requireWorkspace();
        options.signal?.throwIfAborted();
        if (!canvas) throw new Error("当前对话未连接画布，无法使用浏览器语音识别");
        const source = await resolvePath(path);
        const args = parseToolInput("transcribeAudio", asrRequestSchema, { path: relative(cwd, source).replaceAll("\\", "/"), lang: options.lang });
        options.signal?.throwIfAborted();
        const result = await canvas.call({ name: "transcribeAudio", args }, options.signal);
        if (typeof result !== "string") throw new Error("语音识别返回了无效的文本");
        return result;
      },
    },
    ffmpeg: signal => { requireWorkspace(); return createWorkspaceFfmpeg(cwd, signal); },
    executeFfmpeg: (request, emit, signal) => { requireWorkspace(); return executeWorkspaceFfmpeg(cwd, request, emit, signal); },
    media: workspaceAvailable ? {
      listModels: listMediaModels,
      generateImage: (request, signal) => generate("image", request, signal),
      generateVideo: (request, signal) => generate("video", request, signal),
      generateAudio: (request, signal) => generate("audio", request, signal),
    } : undefined,
    webSearch: {
      async search(request, signal) {
        signal?.throwIfAborted();
        const maxResults = request.maxResults ?? 8;
        const data = await fetchCloudJson<{
          query?: string;
          provider?: string;
          results?: { url?: string; title?: string; snippet?: string; page_age?: string }[];
        }>("/api/v1/web-search", {
          method: "POST",
          body: { query: request.query, max_results: maxResults },
          signal,
          timeoutMs: request.timeoutMs ?? 30000,
        });
        const rawResults = Array.isArray(data?.results) ? data.results : [];
        const sources = rawResults
          .filter((item): item is { url: string; title?: string; snippet?: string; page_age?: string } => typeof item?.url === "string" && item.url.trim().length > 0)
          .map(item => ({
            url: item.url.trim(),
            ...(item.title ? { title: item.title } : {}),
            ...(item.snippet ? { snippet: item.snippet } : {}),
            ...(item.page_age ? { publishedAt: item.page_age } : {}),
          }));
        return {
          sources: sources.slice(0, maxResults),
          truncated: sources.length > maxResults,
        };
      },
    },
    sdk: {
      defineTool, createWriteToolDefinition, createEditToolDefinition, createLsToolDefinition,
      createReadToolDefinition: (directory, options) => {
        const operations = options?.operations ?? {
          readFile: (path: string) => files.readFile(path, true),
          access: (path: string) => files.access(path, true),
          detectImageMimeType: (path: string) => files.detectImageMimeType(path, true),
        };
        const tool = createReadToolDefinition(directory, { ...options, operations: {
          ...operations,
          readFile: async path => readDocument(path, await operations.readFile(path)),
        } });
        return { ...tool, description: `${tool.description}\nHTML、Markdown、JSON、XML、配置和代码文件读取原文；Office、OpenDocument、RTF、EPUB、CSV、PDF 在本地解析为 Markdown。offset/limit 对应读取后的行。扫描 PDF 需要先做 OCR。` };
      },
      detectSupportedImageMimeTypeFromFile: path => files.detectImageMimeType(path, true),
    },
  };
}

export async function createAgentTools(cwd: string, canvas?: CanvasContext, question?: QuestionContext, includeMcp = true, includeBuiltinMedia = true): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  // 记录工具来源：重名时报出两个插件，例如旧版 word3dMap 节点与内置白模预演都提供 kilnPrepare。
  const names = new Map<string, string>();
  const context = createAgentToolContext(cwd, {}, canvas, question);
  function appendTools(definitions: ToolDefinition[], prompt: string, label: string) {
    const seen = new Set<string>();
    for (const tool of definitions) {
      if (!tool.name || typeof tool.execute !== "function") throw new Error(t`${label} 返回了无效的工具`);
      const owner = names.get(tool.name) ?? (seen.has(tool.name) ? label : undefined);
      const duplicate = `${tool.name} ("${owner}", "${label}")`;
      if (owner) throw new Error(t`工具名称重复：${duplicate}`);
      seen.add(tool.name);
    }
    for (const tool of definitions) {
      names.set(tool.name, label);
      tools.push(wrapToolArguments({ ...tool, promptGuidelines: [...(prompt ? [prompt] : []), ...(tool.promptGuidelines ?? [])] }));
    }
  }
  // 单插件加载隔离：单个插件异常或重名时记录告警并跳过，避免拖垮其余正常工具。
  async function appendPluginTools(label: string, load: () => Promise<{ definitions: ToolDefinition[]; prompt?: string }>) {
    try {
      const result = await load();
      appendTools(result.definitions, result.prompt ?? "", label);
    } catch (error) {
      console.warn(`[agentTools] 跳过加载失败的工具插件 "${label}"：${translateError(error)}`);
    }
  }
  const nodeServices = await listNodeServerTools();
  for (const item of nodeServices) {
    await appendPluginTools(item.displayName, async () => {
      const { plugin, metadata, config } = await loadNodeServerTool(item.name);
      return { definitions: await plugin.createTools({ ...context, config }), prompt: metadata.prompt };
    });
  }
  for (const item of await listTools()) {
    if (nodeServices.some(node => node.name === item.name)) continue;
    if (!item.enabled) continue;
    if (item.loadError) {
      console.warn(`[agentTools] 跳过存在加载错误的工具插件 "${item.displayName}"：${item.loadError}`);
      continue;
    }
    await appendPluginTools(item.displayName, async () => {
      const { plugin, metadata } = await loadTool(item.name);
      const config = validateToolConfig(plugin, item.config);
      return { definitions: await plugin.createTools({ ...context, config }), prompt: metadata.prompt };
    });
  }
  if (includeBuiltinMedia) appendTools(createBuiltinMediaTools(cwd), "", "内置媒体与模型工具");
  if (includeMcp) appendTools(await createMcpAgentTools(), "", "MCP");
  return tools;
}

export { formatZodError, parseToolInput, sanitizeToolArguments, unwrapToolArgumentsEnvelope, wrapToolArguments };
