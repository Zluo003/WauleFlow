import { getLocale, t, validationOptions } from "@/lib/i18n";
import { z } from "zod";
import { toolNameSchema } from "@wauleflow/tools-scaffold/runtime";
import { automationCommandSchema } from "@/agent/runtime/schedule";
import { extNameSchema } from "@/utils/plugins/ext";
import { maxDocumentLength } from "@/utils/personalization";
import { getAppRequestHeaders, getMcpRuntime } from "@/utils/mcp/runtime";

const maxBytes = 20 * 1024 * 1024;
const directory = z.string().min(1).max(4096);
const path = z.string().min(1).max(4096);
const pluginName = z.string().regex(/^[a-z][a-zA-Z0-9]*$/);
const skillName = z.string().min(1).max(1024);
const skillPath = z.string().min(1).max(1024);
const sessionFile = z.string().regex(/^[\w-]+\.jsonl$/);
const base64 = z.string().max(Math.ceil(maxBytes / 3) * 4).base64();
const identifier = z.string().trim().min(1).max(128);

export type AppOperationDefinition = {
  name: string;
  description: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  parameters: z.ZodType;
  directoryMode?: "required" | "optional";
  refresh?: { type: "node" | "tool" | "skill" | "ext"; nameField?: string };
};

export const appOperations: AppOperationDefinition[] = [
  {
    name: "listNodes", description: "列出内置节点的元数据、说明、配置规则和启用状态。", method: "GET", path: "/api/nodes/get", parameters: z.strictObject({}),
  },
  {
    name: "setNodeEnabled", description: "启用或禁用内置节点。", method: "PUT", path: "/api/nodes/setEnabled",
    parameters: z.strictObject({ name: pluginName, enabled: z.boolean() }), refresh: { type: "node", nameField: "name" },
  },
  {
    name: "saveNodeConfig", description: "保存指定节点的配置 config，按该节点声明的 configRules 校验。不要回写脱敏占位符。", method: "PUT", path: "/api/nodes/save",
    parameters: z.strictObject({ name: pluginName, config: z.record(z.string(), z.json()) }), refresh: { type: "node", nameField: "name" },
  },
  {
    name: "listTools", description: "列出内置工具、说明、启用状态和配置。访问凭证由 MCP 输出统一脱敏。", method: "GET", path: "/api/tools/get", parameters: z.strictObject({}),
  },
  {
    name: "setToolEnabled", description: "启用或禁用工具；启用时沿用工具配置校验。", method: "PUT", path: "/api/tools/setEnabled",
    parameters: z.strictObject({ name: toolNameSchema, enabled: z.boolean() }), refresh: { type: "tool", nameField: "name" },
  },
  {
    name: "saveToolConfig", description: "保存指定工具的完整 config，按该工具的配置规则校验。不要回写脱敏占位符。", method: "PUT", path: "/api/tools/save",
    parameters: z.strictObject({ name: toolNameSchema, config: z.record(z.string(), z.json()) }), refresh: { type: "tool", nameField: "name" },
  },
  {
    name: "listExtensions", description: "列出文件扩展插件（如 md/txt/image/media/canvasNode）的元数据、启用状态与配置。", method: "GET", path: "/api/ext/list", parameters: z.strictObject({}),
  },
  {
    name: "setExtensionEnabled", description: "启用或禁用指定文件扩展插件。", method: "PUT", path: "/api/ext/setEnabled",
    parameters: z.strictObject({ name: extNameSchema, enabled: z.boolean() }), refresh: { type: "ext", nameField: "name" },
  },
  {
    name: "saveExtensionConfig", description: "保存指定文件扩展插件的配置 config。", method: "PUT", path: "/api/ext/save",
    parameters: z.strictObject({ name: extNameSchema, config: z.record(z.string(), z.json()) }), refresh: { type: "ext", nameField: "name" },
  },
  {
    name: "listSkills", description: "列出全局内置与自定义技能的元数据；工作区技能复用 skillOperator 工具。", method: "GET", path: "/api/skills/get", parameters: z.strictObject({}),
  },
  {
    name: "listSkillFiles", description: "列出指定全局技能的文件及主文件路径。", method: "GET", path: "/api/skills/list", parameters: z.strictObject({ name: skillName }),
  },
  {
    name: "readSkillFile", description: "读取指定全局技能的 UTF-8 文件；省略 path 时读取主 SKILL.md。", method: "GET", path: "/api/skills/read",
    parameters: z.strictObject({ name: skillName, path: skillPath.optional() }),
  },
  {
    name: "createSkillFile", description: "在已有技能内新建空白文件，不覆盖已有文件。", method: "POST", path: "/api/skills/create",
    parameters: z.strictObject({ name: skillName, path: skillPath }), refresh: { type: "skill", nameField: "name" },
  },
  {
    name: "saveSkillFile", description: "保存已有技能文件；主 SKILL.md 必须保留相同的 frontmatter name 和有效 description。", method: "PUT", path: "/api/skills/save",
    parameters: z.strictObject({ name: skillName, path: skillPath.optional(), content: z.string().max(maxBytes) }), refresh: { type: "skill", nameField: "name" },
  },
  {
    name: "moveSkillFile", description: "在指定技能内移动或重命名文件，不覆盖已有目标。", method: "PUT", path: "/api/skills/move",
    parameters: z.strictObject({ name: skillName, path: skillPath, target: skillPath }), refresh: { type: "skill", nameField: "name" },
  },
  {
    name: "setSkillEnabled", description: "启用或禁用指定全局技能。", method: "PUT", path: "/api/skills/setEnabled",
    parameters: z.strictObject({ name: skillName, enabled: z.boolean() }), refresh: { type: "skill", nameField: "name" },
  },
  {
    name: "removeSkill", description: "删除指定的非内置全局技能。", method: "DELETE", path: "/api/skills/remove",
    parameters: z.strictObject({ name: z.string().trim().min(1).max(128) }), refresh: { type: "skill", nameField: "name" },
  },
  {
    name: "listAssets", description: "列出全局素材库的文件和文件夹树；与工作区 assets 目录不同。", method: "GET", path: "/api/assets/list", parameters: z.strictObject({}),
  },
  {
    name: "createAssetDirectory", description: "在全局素材库创建文件夹，path 为素材库内相对路径。", method: "POST", path: "/api/assets/mkdir", parameters: z.strictObject({ path }),
  },
  {
    name: "renameAsset", description: "在全局素材库移动或重命名文件、文件夹，不覆盖已有目标。", method: "POST", path: "/api/assets/rename", parameters: z.strictObject({ path, target: path }),
  },
  {
    name: "removeAsset", description: "从全局素材库删除文件或文件夹，文件夹连同其中内容递归删除。", method: "DELETE", path: "/api/assets/remove", parameters: z.strictObject({ path }),
  },
  {
    name: "readAsset", description: "读取不超过 20 MB 的全局素材文件，返回 base64 和 MIME 类型。", method: "GET", path: "/api/assets/read", parameters: z.strictObject({ path }),
  },
  {
    name: "saveAsset", description: "以 base64 上传不超过 20 MB 的文件到全局素材库；不覆盖已有文件，父文件夹须存在。", method: "PUT", path: "/api/assets/save", parameters: z.strictObject({ path, base64 }),
  },
  {
    name: "listWorkspaces", description: "列出 WauleFlow 默认 workspaces 根目录（或其子目录 path）下的项目文件夹列表及绝对路径。", method: "GET", path: "/api/workspaces/list",
    parameters: z.strictObject({ path: z.string().max(4096).optional() }),
  },
  {
    name: "getAccountSession", description: "查询当前 WauleFlow 云端账号登录态、用户信息、套餐等级与余额概览（敏感凭证已脱敏）。", method: "GET", path: "/api/channel/account/session",
    parameters: z.strictObject({ fresh: z.boolean().optional() }),
  },
  {
    name: "getPersonalization", description: "读取全局个性化文档：memory（跨项目长期记忆）或 agents（全局 AGENTS.md），返回 content 与 revision。", method: "GET", path: "/api/settings/personalization/get",
    parameters: z.strictObject({ document: z.enum(["memory", "agents"]) }),
  },
  {
    name: "savePersonalization", description: "保存全局个性化文档（memory 或 agents）；revision 必须为最近一次读取返回的 SHA-256 哈希，防止覆盖新修改。", method: "PUT", path: "/api/settings/personalization/save",
    parameters: z.strictObject({ document: z.enum(["memory", "agents"]), content: z.string().max(maxDocumentLength), revision: z.string().regex(/^[a-f0-9]{64}$/) }),
  },
  {
    name: "listAgentSessions", description: "列出目标工作区的内置 Agent 历史对话。directory 由 target.directory 注入。", method: "GET", path: "/api/agent/list",
    parameters: z.strictObject({ directory }), directoryMode: "required",
  },
  {
    name: "createAgentSession", description: "在目标工作区创建新的内置 Agent 对话，不启动生成。directory 由 target.directory 注入。", method: "POST", path: "/api/agent/create",
    parameters: z.strictObject({ directory }), directoryMode: "required",
  },
  {
    name: "getAgentSession", description: "读取内置 Agent 对话历史，sessionFile 来自 listAgentSessions。directory 由 target.directory 注入。", method: "GET", path: "/api/agent/get",
    parameters: z.strictObject({ directory, sessionFile }), directoryMode: "required",
  },
  {
    name: "renameAgentSession", description: "修改内置 Agent 对话名称；directory 由 target.directory 注入。", method: "PATCH", path: "/api/agent/rename",
    parameters: z.strictObject({ directory, sessionFile, name: z.string().trim().min(1).max(80) }), directoryMode: "required",
  },
  {
    name: "listAutomations", description: "列出目标工作区的定时自动化任务及其调度与运行记录。directory 由 target.directory 注入。", method: "GET", path: "/api/agent/automations/list",
    parameters: z.strictObject({ directory }), directoryMode: "required",
  },
  {
    name: "updateAutomation", description: "创建、编辑、立即运行、暂停、恢复、取消或删除工作区自动化任务。directory 由 target.directory 注入。", method: "POST", path: "/api/agent/automations/update",
    parameters: z.strictObject({ directory, command: automationCommandSchema }), directoryMode: "required",
  },
  {
    name: "getLocalModelsStatus", description: "查询本机 AI 媒体模型引擎（超分、抠图、插帧、去字幕、语音分离与本地转写等）的下载状态与就绪情况。", method: "GET", path: "/api/localModels/status",
    parameters: z.strictObject({}),
  },
  {
    name: "downloadLocalModel", description: "下载或准备指定的本机 AI 模型（可先通过 getLocalModelsStatus 查看可用模型 ID 与下载源）。", method: "POST", path: "/api/localModels/download",
    parameters: z.strictObject({ id: z.string().min(1).max(166).optional(), source: z.string().min(1).max(40) }),
  },
  {
    name: "listMcpServers", description: "列出 WauleFlow 客户端已配置的外部 MCP 服务器及其连接状态与工具数量（密钥已脱敏）。", method: "GET", path: "/api/mcp/servers/list",
    parameters: z.strictObject({}),
  },
  {
    name: "listPeers", description: "查询跨设备协作的在线同伴设备列表（自动局域网 LAN 优先，跨网自动回落云端 WAN）。", method: "GET", path: "/api/peers/list",
    parameters: z.strictObject({}),
  },
  {
    name: "listInbox", description: "同步并列出跨设备协作收件箱条目；可选按 status 筛选。", method: "GET", path: "/api/inbox/list",
    parameters: z.strictObject({ status: z.string().max(64).optional() }),
  },
  {
    name: "ackInboxItem", description: "接受（accept）或拒收（reject）指定的收件箱条目。", method: "POST", path: "/api/inbox/ack",
    parameters: z.strictObject({ id: identifier, action: z.enum(["accept", "reject"]) }),
  },
  {
    name: "sendToPeer", description: "将工作区文件（path，目录由 target.directory 注入）、全局素材（assetPath）或文本（textContent）发送给在线同伴（至少指定 targetDeviceId、targetUserId 或 targetEmail 之一）。", method: "POST", path: "/api/inbox/send",
    parameters: z.strictObject({
      directory: directory.optional(),
      path: z.string().min(1).max(2048).optional(),
      assetPath: z.string().min(1).max(2048).optional(),
      textContent: z.string().min(1).max(2 * 1024 * 1024).optional(),
      targetDeviceId: identifier.optional(),
      targetUserId: z.number().int().positive().optional(),
      targetEmail: z.email().optional(),
      filename: z.string().max(256).optional(),
      mimeType: z.string().max(128).optional(),
      note: z.string().max(500).optional(),
    }),
    directoryMode: "optional",
  },
  {
    name: "materializeInboxItem", description: "将收件箱中的文件落地保存到目标工作区（可选 targetDirectory 子目录）。directory 由 target.directory 注入。", method: "POST", path: "/api/inbox/materializeToWorkspace",
    parameters: z.strictObject({ id: identifier, directory, targetDirectory: z.string().max(1024).optional() }),
    directoryMode: "required",
  },
  {
    name: "saveInboxItemToLibrary", description: "将收件箱条目保存到全局素材库（可选 targetFolder）或指定共享素材库（sharedLibraryId）。", method: "POST", path: "/api/inbox/saveToLibrary",
    parameters: z.strictObject({ id: identifier, targetFolder: z.string().max(1024).optional(), sharedLibraryId: z.string().max(128).optional() }),
  },
  {
    name: "listSharedLibraries", description: "列出当前账号可用的全部跨设备共享素材库。", method: "GET", path: "/api/sharedAssets/libraries",
    parameters: z.strictObject({}),
  },
  {
    name: "listSharedLibraryItems", description: "列出或按 query 搜索指定共享素材库中的条目。", method: "GET", path: "/api/sharedAssets/items",
    parameters: z.strictObject({ libraryId: identifier, query: z.string().max(256).optional() }),
  },
  {
    name: "syncSharedLibrary", description: "主动同步指定共享素材库的最新清单与变更。", method: "POST", path: "/api/sharedAssets/syncLibrary",
    parameters: z.strictObject({ libraryId: identifier }),
  },
  {
    name: "createSharedLibrary", description: "新建一个跨设备共享素材库。", method: "POST", path: "/api/sharedAssets/createLibrary",
    parameters: z.strictObject({ name: identifier, localFolderPath: z.string().max(4096).optional(), description: z.string().max(500).optional() }),
  },
  {
    name: "createSharedFolder", description: "在指定共享素材库中创建子文件夹。", method: "POST", path: "/api/sharedAssets/createFolder",
    parameters: z.strictObject({ libraryId: identifier, folderPath: z.string().trim().min(1).max(512) }),
  },
  {
    name: "upsertSharedAsset", description: "将工作区文件（path，目录由 target.directory 注入）、全局素材（assetPath）或文本（textContent）添加/更新到指定共享素材库。", method: "POST", path: "/api/sharedAssets/upsertItem",
    parameters: z.strictObject({
      libraryId: identifier,
      directory: directory.optional(),
      path: z.string().min(1).max(2048).optional(),
      assetPath: z.string().min(1).max(2048).optional(),
      textContent: z.string().min(1).max(2 * 1024 * 1024).optional(),
      folder: z.string().max(512).optional(),
      relPath: z.string().max(1024).optional(),
      filename: z.string().max(256).optional(),
      displayName: z.string().max(256).optional(),
      mimeType: z.string().max(128).optional(),
    }),
    directoryMode: "optional",
  },
  {
    name: "removeSharedAsset", description: "从指定共享素材库移除素材条目。", method: "POST", path: "/api/sharedAssets/removeItem",
    parameters: z.strictObject({ libraryId: identifier, itemId: identifier }),
  },
  {
    name: "materializeSharedAsset", description: "将共享素材库中的条目拉取并落地保存到目标工作区（若源设备离线返回 waitingSourceOnline）。directory 由 target.directory 注入。", method: "POST", path: "/api/sharedAssets/materialize",
    parameters: z.strictObject({ libraryId: identifier, itemId: identifier, directory, targetDirectory: z.string().max(1024).optional() }),
    directoryMode: "required",
  },
  {
    name: "listTeamUsers", description: "列出当前在线的团队协作成员列表。", method: "GET", path: "/api/teamProjects/users",
    parameters: z.strictObject({}),
  },
  {
    name: "listTeamMemberProjects", description: "列出指定在线团队成员（userId）共享可见的项目列表。", method: "GET", path: "/api/teamProjects/projects",
    parameters: z.strictObject({ userId: z.number().int().positive() }),
  },
  {
    name: "listTeamProjectFiles", description: "浏览指定团队成员项目中的文件与目录列表。", method: "GET", path: "/api/teamProjects/files/list",
    parameters: z.strictObject({
      userId: z.number().int().positive(),
      deviceId: identifier,
      projectId: z.string().regex(/^[a-f0-9]{16,64}$/),
      path: z.string().max(4096).optional(),
    }),
  },
];

export async function runAppOperation(name: string, parameters: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const operation = appOperations.find(item => item.name === name);
  if (!operation) throw new Error(t`未知应用操作：${name}`);
  const args = operation.parameters.parse(parameters, validationOptions()) as Record<string, unknown>;
  const origin = getMcpRuntime().appOrigin;
  if (!origin) throw new Error("WauleFlow 服务尚未就绪");
  const url = new URL(operation.path, origin);
  const headers: Record<string, string> = { ...getAppRequestHeaders(), "x-wauleflow-workspace": "1", Origin: origin, Referer: `${origin}/`, "Accept-Language": getLocale() };
  let body: string | ArrayBuffer | undefined;
  if (operation.name === "saveAsset") {
    url.searchParams.set("path", args.path as string);
    body = new Uint8Array(Buffer.from(args.base64 as string, "base64")).buffer;
    if (body.byteLength > maxBytes) throw new Error("素材文件不能超过 20 MB");
    headers["Content-Type"] = "application/octet-stream";
  } else if (operation.method === "GET") {
    for (const [key, value] of Object.entries(args)) if (value !== undefined) url.searchParams.set(key, String(value));
  } else {
    body = JSON.stringify(args, (_key, value) => {
      if (value === "[REDACTED]") throw new Error("不能保存脱敏占位符，请填写实际值");
      return value;
    });
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, { method: operation.method, headers, body, signal, redirect: "error" });
  if (operation.name === "readAsset" && response.ok) {
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await response.body?.cancel();
      throw new Error("素材文件不能超过 20 MB");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new Error("素材文件不能超过 20 MB");
    return { path: args.path, mimeType: response.headers.get("content-type"), base64: bytes.toString("base64") };
  }
  const text = await response.text();
  let result: { code?: number; data?: unknown; message?: string } | null = null;
  if (text) {
    try { result = JSON.parse(text) as { code?: number; data?: unknown; message?: string }; }
    catch { /* 非 JSON 响应按错误处理 */ }
  }
  if (!response.ok || result?.code !== 200) {
    throw new Error(result?.message || t`应用操作失败（${response.status}）`);
  }
  return result.data ?? null;
}
