#!/usr/bin/env node
import { readFile, stat } from "@wauleflow/file";
import { parseArgs } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { detectLocale, msg, translate } from "@wauleflow/i18n";

const locale = detectLocale([Intl.DateTimeFormat().resolvedOptions().locale]);
function t(strings: TemplateStringsArray, ...values: unknown[]) { return translate(msg(strings, ...values), undefined, locale); }

async function main() {
  const { values } = parseArgs({ options: {
    url: { type: "string" },
    "token-env": { type: "string", default: "WAULEFLOW_MCP_TOKEN" },
    runtime: { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    process.stderr.write(t`wauleflow-mcp --url <MCP URL> --token-env <环境变量名>\nwauleflow-mcp --runtime <运行信息文件>\n`);
    return;
  }
  if (Boolean(values.url) === Boolean(values.runtime)) throw new Error("请指定 --url 或 --runtime，二者只能选择一个");
  let endpoint = values.url;
  let token = process.env[values["token-env"]] ?? (values["token-env"] === "WAULEFLOW_MCP_TOKEN" ? process.env.WAULEFLOW_MCP_TOKEN : undefined);
  if (values.runtime) {
    const info = await stat(values.runtime);
    if (process.platform !== "win32" && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())) {
      throw new Error("运行信息文件必须属于当前用户，且仅允许当前用户访问（chmod 600）");
    }
    const runtime = z.object({ pid: z.number().int().positive(), url: z.url(), token: z.string().min(1) }).parse(JSON.parse(await readFile(values.runtime, "utf8")));
    try {
      process.kill(runtime.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        throw new Error("目标 WauleFlow 进程未运行，请先启动 WauleFlow 或重新从设置复制 stdio 配置");
      }
      throw error;
    }
    endpoint = runtime.url;
    token = runtime.token;
  }
  if (!token) throw new Error(t`未找到 MCP 访问凭证，请设置 ${values["token-env"]}`);
  const url = new URL(endpoint!);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!(["http:", "https:"].includes(url.protocol)) || (url.protocol === "http:" && !local)) {
    throw new Error("远程 MCP 必须使用 HTTPS；本机连接允许 HTTP");
  }
  if (values.runtime && !local) throw new Error("运行信息文件只允许指向本机 WauleFlow");
  if (url.username || url.password) throw new Error("MCP URL 不允许包含账号或密码");
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}`, "Accept-Language": locale } },
  });
  const client = new Client({ name: "wauleflow-stdio", version: "0.0.0" });
  await client.connect(transport);
  if (!client.getServerCapabilities()?.tools) {
    await client.close();
    throw new Error("目标服务未提供 MCP 工具");
  }
  let activeServer: McpServer | undefined;
  const bridge = serveStdio(() => {
    const resources = client.getServerCapabilities()?.resources;
    const server = new McpServer({ name: "wauleflow", version: "0.0.0" }, {
      capabilities: { tools: { listChanged: false }, ...(resources ? { resources: { subscribe: false, listChanged: true } } : {}) },
      instructions: client.getInstructions(),
    });
    activeServer = server;
    server.server.setRequestHandler("tools/list", (request, context) => client.listTools(request.params, { signal: context.mcpReq.signal, cacheMode: "refresh" }));
    server.server.setRequestHandler("tools/call", (request, context) => client.callTool(request.params, { signal: context.mcpReq.signal, timeout: 30 * 60_000 }));
    if (resources) {
      server.server.setRequestHandler("resources/list", (request, context) => client.listResources(request.params, { signal: context.mcpReq.signal, cacheMode: "refresh" }));
      server.server.setRequestHandler("resources/read", (request, context) => client.readResource(request.params, { signal: context.mcpReq.signal, cacheMode: "refresh" }));
      server.server.setRequestHandler("resources/templates/list", (request, context) => client.listResourceTemplates(request.params, { signal: context.mcpReq.signal, cacheMode: "refresh" }));
    }
    return server;
  }, { onerror: error => console.error(error.message) });
  client.setNotificationHandler("notifications/resources/list_changed", async () => {
    if (!activeServer) return;
    try { await activeServer.server.sendResourceListChanged(); }
    catch { /* stdio 客户端已断开时忽略转发异常。 */ }
  });
  const close = async () => {
    await bridge.close();
    await transport.terminateSession().catch(error => console.error(error instanceof Error ? error.message : String(error)));
    await client.close();
  };
  process.stdin.once("end", () => void close());
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
}

main().catch(error => {
  console.error(translate(error instanceof Error ? error.message : String(error), undefined, locale));
  process.exitCode = 1;
});
