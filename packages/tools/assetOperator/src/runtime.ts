import { z } from "zod";

const assetActions = ["list", "read", "create", "update", "mkdir", "move", "delete", "import"] as const;
type AssetAction = (typeof assetActions)[number];

const requestSchema = z.object({
  action: z.enum(assetActions),
  path: z.string().max(4096).optional().describe("全局素材库内的相对路径。list 可省略或为空以查询根目录；其他操作必填"),
  query: z.string().max(500).optional().describe("list 可选：在 path 下递归按名称或路径筛选文件；省略时只列出当前目录"),
  cursor: z.string().max(1024).optional().describe("list 可选：使用上次返回的 nextCursor 继续读取，不自行构造"),
  offset: z.number().int().min(1).optional().describe("read 可选：文本起始行号，从 1 开始"),
  limit: z.number().int().min(1).max(2000).optional().describe("list 每页最多 50 项；read 每次最多 2000 行"),
  content: z.string().max(200000).optional().describe("create/update 的完整文本内容，与 sourcePath 二选一；不能用于写入伪造的 Base64 媒体"),
  sourcePath: z.string().min(1).max(4096).optional().describe("create/update 的来源文件，必须是当前工作区内真实存在的相对路径，与 content 二选一"),
  revision: z.string().regex(/^[a-fA-F\d]{64}$/).optional().describe("update 必填：最近一次 read 返回的 SHA-256 revision，防止覆盖已变化的素材"),
  target: z.string().min(1).max(4096).optional().describe("move 必填：全局素材库内的目标相对路径；import 可选：当前工作区内的目标相对路径，省略时生成唯一新文件"),
}).strict();

const actionFields: Record<AssetAction, readonly string[]> = {
  list: ["path", "query", "cursor", "limit"],
  read: ["path", "offset", "limit"],
  create: ["path", "content", "sourcePath"],
  update: ["path", "content", "sourcePath", "revision"],
  mkdir: ["path"],
  move: ["path", "target"],
  delete: ["path"],
  import: ["path", "target"],
};

const knownFields = new Set(Object.keys(requestSchema.shape));

function isAssetAction(value: unknown): value is AssetAction {
  return typeof value === "string" && (assetActions as readonly string[]).includes(value);
}

function isEmptyPlaceholder(value: unknown): boolean {
  if (value === undefined || value === null || value === 0 || value === false) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

function isPositiveIntegerString(value: string): boolean {
  return /^[1-9]\d*$/.test(value);
}

// ACT: 严格 JSON Schema 模型会对未使用的可选字段补全 null / "" / 0 / [] / {} 占位值；
// 在进 Pi SDK TypeBox 校验与 Zod superRefine 前按当前 action 清洗空占位，同时保留全部非空非法值以准确报错。
export function prepareAssetRequest(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  const rawAction = typeof record.action === "string" ? record.action.trim() : record.action;
  if (!isAssetAction(rawAction)) {
    const fallback: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
      if (value !== undefined) fallback[key] = key === "action" ? rawAction : value;
    }
    return fallback;
  }

  const allowed = actionFields[rawAction];
  const hasSourcePath = typeof record.sourcePath === "string" && record.sourcePath.trim().length > 0;
  const result: Record<string, unknown> = { action: rawAction };

  for (const [key, value] of Object.entries(record)) {
    if (key === "action" || value === undefined) continue;

    if (!knownFields.has(key) || !allowed.includes(key)) {
      if (!isEmptyPlaceholder(value)) result[key] = value;
      continue;
    }

    if (key === "path") {
      if (value === null) continue;
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed) continue;
        if (rawAction === "list" && (trimmed === "/" || trimmed === "." || trimmed === "./")) continue;
        result.path = trimmed;
      } else if (!isEmptyPlaceholder(value)) {
        result.path = value;
      }
      continue;
    }

    if (key === "query" || key === "cursor" || key === "sourcePath" || key === "target" || key === "revision") {
      if (value === null) continue;
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed) continue;
        result[key] = key === "revision" ? trimmed.toLowerCase() : trimmed;
      } else if (!isEmptyPlaceholder(value)) {
        result[key] = value;
      }
      continue;
    }

    if (key === "offset" || key === "limit") {
      if (value === null || value === 0) continue;
      if (typeof value === "string") {
        const trimmed = value.trim();
        if (!trimmed || trimmed === "0") continue;
        if (isPositiveIntegerString(trimmed)) {
          const parsed = Number(trimmed);
          result[key] = Number.isSafeInteger(parsed) ? parsed : value;
        } else {
          result[key] = value;
        }
      } else if (typeof value === "number") {
        result[key] = value;
      } else if (!isEmptyPlaceholder(value)) {
        result[key] = value;
      }
      continue;
    }

    if (key === "content") {
      if (value === null) continue;
      if (typeof value === "string") {
        // 仅当同时提供了有效 sourcePath 时，把 content: "" 当作严格 schema 空占位剔除；
        // 未提供 sourcePath 时保留 content: ""，以支持创建或清空空文本文件。
        if (value === "" && hasSourcePath) continue;
        result.content = value;
      } else if (!(hasSourcePath && isEmptyPlaceholder(value))) {
        result.content = value;
      }
    }
  }

  return result;
}

const validatedAssetRequestSchema = requestSchema.superRefine((request, context) => {
  for (const [field, value] of Object.entries(request)) {
    if (field !== "action" && value !== undefined && !actionFields[request.action].includes(field)) {
      context.addIssue({ code: "custom", path: [field], message: `${request.action} 不接受 ${field}` });
    }
  }
  if (request.action !== "list" && !request.path?.trim()) {
    context.addIssue({ code: "custom", path: ["path"], message: `${request.action} 必须提供素材路径 path` });
  }
  if (request.action === "list" && request.limit !== undefined && request.limit > 50) {
    context.addIssue({ code: "custom", path: ["limit"], message: "list 每页最多 50 项" });
  }
  if ((request.action === "create" || request.action === "update") && (request.content !== undefined) === (request.sourcePath !== undefined)) {
    context.addIssue({ code: "custom", path: ["content"], message: "content 和 sourcePath 必须且只能提供一个" });
  }
  if (request.action === "update" && !request.revision) {
    context.addIssue({ code: "custom", path: ["revision"], message: "修改前必须先 read，并提供返回的 revision" });
  }
  if (request.action === "move" && !request.target?.trim()) {
    context.addIssue({ code: "custom", path: ["target"], message: "move 必须提供目标路径 target" });
  }
});

export const assetRequestSchema = z.preprocess(prepareAssetRequest, validatedAssetRequestSchema);

export type AssetRequest = z.infer<typeof validatedAssetRequestSchema>;

export function describeAssetRequestError(error: z.ZodError): string {
  const issues = error.issues.slice(0, 6).map(issue => {
    const path = issue.path.length ? issue.path.join(".") : "参数";
    if (issue.code === "custom") return issue.message;
    if (issue.code === "unrecognized_keys") return `${path} 包含不支持的字段：${issue.keys.join("、")}`;
    if (issue.code === "invalid_type") return `${path} 类型无效（应为 ${issue.expected}）`;
    if (issue.code === "invalid_value") return `${path} 只能取 ${issue.values.map(value => JSON.stringify(value)).join(" / ")}`;
    if (issue.code === "too_small") return issue.origin === "string" ? `${path} 不能为空` : `${path} 不能小于 ${issue.minimum}`;
    if (issue.code === "too_big") return issue.origin === "string" ? `${path} 长度不能超过 ${issue.maximum}` : `${path} 不能超过 ${issue.maximum}`;
    if (issue.code === "invalid_format" && path === "revision") return "revision 必须是 64 位 SHA-256 十六进制字符串";
    return `${path}：${issue.message}`;
  });
  return `assetOperator 参数不符合要求：${issues.join("；")}${error.issues.length > 6 ? "等" : ""}`;
}

export function parseAssetRequest(raw: unknown): AssetRequest {
  const parsed = assetRequestSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw Object.assign(new Error(describeAssetRequestError(parsed.error)), { status: 400 });
}
