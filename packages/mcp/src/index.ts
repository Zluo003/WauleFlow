import { randomUUID } from "node:crypto";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { fromJsonSchema, isInitializeRequest, McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type { CallToolResult, ReadResourceResult, Resource } from "@modelcontextprotocol/server";
import { Router } from "express";
import type { Request } from "express";
import type { MessageDescriptor } from "@wauleflow/i18n";
import { detectLocale, msg, translate } from "@wauleflow/i18n";

export type { ReadResourceResult, Resource } from "@modelcontextprotocol/server";

export type McpToolContext = {
  sessionId?: string;
  onSessionClose?(cleanup: () => void | Promise<void>): void;
};

export type McpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  prepareArguments?(args: unknown): unknown;
  execute(args: Record<string, unknown>, signal: AbortSignal, context?: McpToolContext): Promise<unknown>;
};

export type McpOptions = {
  getTools(): Promise<McpTool[]>;
  authorize(request: Request): boolean | Promise<boolean>;
  runInRequest?<T>(request: Request, operation: () => T): T;
  onSessionClose?(sessionId: string): void | Promise<void>;
  instructions?: string | (() => string | Promise<string>);
  getInstructions?(): string | Promise<string>;
  translate?(message: string | MessageDescriptor): string;
  translateError?(error: unknown): string;
  resources?: {
    list(signal: AbortSignal): Promise<Resource[]>;
    read(uri: string, signal: AbortSignal): Promise<ReadResourceResult>;
  };
};

const defaultBaseInstructions = "先调用 getAppState 获取连接和工作区；调用 listModels 查询云端文本与媒体模型；从 tools/list 读取当前工具参数。业务工具使用 {target: {connectionId, directory, canvasId}, args: {...}}。画布与节点必须使用实时工具（多步优先 batchCanvas），禁止直接修改画布 JSON。支持直接媒体生成（generateMedia/getMediaPrice/mediaTask/transcribeAudio）、本地 AI 媒体处理（processLocalMedia）、Kiln 3D 建模（kilnPrepare/kilnTool/kilnExport）与按需应用管理/协作操作（listAppOperations/appOperation）。";
const defaultResourcesInstructions = "通过 resources/list 发现使用指南、全局技能及个性化文档，再以返回的 URI 调用 resources/read 读取最新内容。";

function formatIssuePath(path?: readonly (PropertyKey | { readonly key: PropertyKey })[]) {
  if (!path?.length) return "";
  return path.map(segment => String(typeof segment === "object" && segment !== null && "key" in segment ? segment.key : segment)).join(".");
}

function toToolResult(value: unknown): CallToolResult {
  const data = JSON.parse(JSON.stringify(value ?? null));
  if (data && Array.isArray(data.content)) {
    const result = CallToolResultSchema.parse(data);
    return {
      content: result.content,
      structuredContent: result.structuredContent ?? (data.details === undefined ? undefined : { details: data.details }),
      isError: result.isError,
    };
  }
  return {
    content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }],
    structuredContent: data && typeof data === "object" && !Array.isArray(data) ? data : { result: data },
  };
}

export function createMcpRouter(options: McpOptions) {
  const translateMessage = options.translate ?? ((message: string | MessageDescriptor) => translate(message, undefined,
    detectLocale([Intl.DateTimeFormat().resolvedOptions().locale])));
  const translateError = options.translateError ?? ((error: unknown) => translateMessage(error instanceof Error ? error.message : String(error)));
  const resolveInstructions = async () => {
    const fallback = defaultBaseInstructions + (options.resources ? defaultResourcesInstructions : "");
    try {
      if (options.getInstructions) {
        const dynamic = await options.getInstructions();
        if (typeof dynamic === "string" && dynamic.trim()) return dynamic;
      } else if (typeof options.instructions === "function") {
        const dynamic = await options.instructions();
        if (typeof dynamic === "string" && dynamic.trim()) return dynamic;
      } else if (typeof options.instructions === "string" && options.instructions.trim()) {
        return options.instructions;
      }
    } catch (error) {
      console.warn("动态生成 MCP instructions 失败，已回退默认说明：", error);
    }
    return fallback;
  };
  const createServer = async (getSessionId: () => string | undefined, registerCleanup: (cleanup: () => void | Promise<void>) => void) => {
    const resources = options.resources;
    const instructions = await resolveInstructions();
    const server = new McpServer({ name: "wauleflow", version: "0.0.0" }, {
      capabilities: { tools: { listChanged: false }, ...(resources ? { resources: { subscribe: false, listChanged: true } } : {}) },
      instructions,
    });
    if (resources) {
      server.server.setRequestHandler("resources/list", async (_request, context) => ({ resources: await resources.list(context.mcpReq.signal) }));
      server.server.setRequestHandler("resources/read", async (request, context) => {
        try { return await resources.read(request.params.uri, context.mcpReq.signal); }
        catch (error) {
          const failure = error as { status?: number; code?: string } | null;
          const message = translateError(error);
          if (failure?.status === 404 || failure?.code === "ENOENT") throw new ProtocolError(ProtocolErrorCode.ResourceNotFound, message);
          if (failure?.status === 400 || error instanceof URIError) throw new ProtocolError(ProtocolErrorCode.InvalidParams, message);
          throw error;
        }
      });
      server.server.setRequestHandler("resources/templates/list", async () => ({ resourceTemplates: [] }));
    }
    server.server.setRequestHandler("tools/list", async () => ({
      tools: (await options.getTools()).map(tool => ({ name: tool.name, description: tool.description, inputSchema: { ...tool.inputSchema, type: "object" as const } })),
    }));
    server.server.setRequestHandler("tools/call", async (request, context) => {
      const tool = (await options.getTools()).find(item => item.name === request.params.name);
      if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, translateMessage(msg`工具不存在或已停用：${request.params.name}`));
      try {
        const rawArgs = request.params.arguments ?? {};
        const prepared = tool.prepareArguments ? tool.prepareArguments(rawArgs) : rawArgs;
        const parsed = await fromJsonSchema<Record<string, unknown>>(tool.inputSchema)["~standard"].validate(prepared);
        if (parsed.issues) {
          throw new Error(parsed.issues.map(issue => {
            const path = formatIssuePath(issue.path);
            return path ? `${path}: ${issue.message}` : issue.message;
          }).join("；"));
        }
        return toToolResult(await tool.execute(parsed.value, context.mcpReq.signal, {
          sessionId: getSessionId(),
          onSessionClose: registerCleanup,
        }));
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: translateError(error) }] };
      }
    });
    return server;
  };
  // ACT: 使用支持取消通知的 Streamable HTTP 会话；单进程宿主不持久化 MCP 会话。
  const sessions = new Map<string, { server: McpServer; transport: NodeStreamableHTTPServerTransport; cleanup: () => Promise<void> }>();
  const router = Router();
  router.use((request, response) => (options.runInRequest ?? ((_request, operation) => operation()))(request, async () => {
    try {
      if (!await options.authorize(request)) {
        response.setHeader("WWW-Authenticate", 'Bearer realm="WauleFlow"');
        response.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: translateMessage("MCP 未开启或访问凭证无效") } });
        return;
      }
      const sessionId = request.get("mcp-session-id");
      let transport = sessionId ? sessions.get(sessionId)?.transport : undefined;
      if (!sessionId && isInitializeRequest(request.body)) {
        const sessionCleanups = new Set<() => void | Promise<void>>();
        let cleaned = false;
        let initializedId: string | undefined;
        const runCleanup = async () => {
          if (cleaned) return;
          cleaned = true;
          const id = initializedId ?? transport?.sessionId;
          if (id) sessions.delete(id);
          const tasks = [...sessionCleanups].map(fn => Promise.resolve().then(fn));
          sessionCleanups.clear();
          if (id && options.onSessionClose) tasks.push(Promise.resolve().then(() => options.onSessionClose!(id)));
          const results = await Promise.allSettled(tasks);
          for (const item of results) {
            if (item.status === "rejected") console.error("清理 MCP 会话资源失败：", item.reason);
          }
        };
        const server = await createServer(() => initializedId ?? transport?.sessionId, fn => {
          if (cleaned) void Promise.resolve().then(fn).catch(error => console.error("清理 MCP 会话资源失败：", error));
          else sessionCleanups.add(fn);
        });
        transport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          onsessioninitialized: id => {
            initializedId = id;
            sessions.set(id, { server, transport: transport!, cleanup: runCleanup });
          },
        });
        transport.onclose = () => { void runCleanup(); };
        await server.connect(transport);
      }
      if (!transport) {
        response.status(sessionId ? 404 : 400).json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: translateMessage("MCP 会话不存在，请重新连接") } });
        return;
      }
      await transport.handleRequest(request, response, request.body);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      console.error(error);
      response.status(500).json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: translateError(error) } });
    }
  }));
  return Object.assign(router, {
    sendResourceListChanged: async () => {
      await Promise.allSettled([...sessions.values()].map(async ({ server }) => {
        try { await server.server.sendResourceListChanged(); }
        catch { /* 单个会话断开或未建立独立通知流时忽略，避免影响其余会话。 */ }
      }));
    },
    close: async () => {
      await Promise.all([...sessions.values()].map(async ({ transport, cleanup }) => {
        await transport.close();
        await cleanup();
      }));
    },
  });
}
