import { z } from "zod";
import type { ToolPlugin } from "@wauleflow/tools-scaffold/runtime";

const configSchema = z.object({
  allowRead: z.boolean().default(true),
  allowCreate: z.boolean().default(true),
  allowUpdate: z.boolean().default(true),
}).strict();

const patchEditSchema = z.object({
  oldText: z.string().min(1).max(50000).describe("要替换的原文精确片段，建议包含足够上下文以确保唯一匹配"),
  newText: z.string().max(50000).describe("替换后的新文本"),
  replaceAll: z.boolean().optional().describe("是否替换全部匹配项，默认 false（要求唯一匹配）"),
}).strict();

function isBlankString(value: unknown) {
  return typeof value === "string" && !value.trim();
}

function normalizePatchEdits(raw: unknown): unknown {
  let value = raw;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try { value = JSON.parse(trimmed); }
    catch { return raw; }
  }
  if (value && typeof value === "object" && !Array.isArray(value) && ("oldText" in value || "newText" in value)) {
    value = [value];
  }
  if (!Array.isArray(value)) return value;
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const record = { ...(item as Record<string, unknown>) };
    if (record.replaceAll === null || isBlankString(record.replaceAll)) delete record.replaceAll;
    return record;
  });
}

function prepareSkillOperatorArguments(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const args = { ...(input as Record<string, unknown>) };
  const action = typeof args.action === "string" ? args.action : undefined;
  for (const key of ["name", "displayName", "source", "scope", "path"] as const) {
    if (args[key] === null || isBlankString(args[key])) delete args[key];
  }
  for (const key of ["offset", "limit"] as const) {
    if (args[key] === null || isBlankString(args[key]) || args[key] === 0) delete args[key];
  }
  if (args.overwrite === null || isBlankString(args.overwrite) || (action && action !== "install" && args.overwrite === false)) {
    delete args.overwrite;
  }
  if (args.content === null || (action && action !== "create" && action !== "update" && args.content === "")) {
    delete args.content;
  }
  if (args.edits === null || isBlankString(args.edits)) {
    delete args.edits;
  } else if (action && action !== "patch" && Array.isArray(args.edits) && args.edits.length === 0) {
    delete args.edits;
  } else if (action === "patch" && args.edits !== undefined) {
    const normalized = normalizePatchEdits(args.edits);
    if (normalized === undefined) delete args.edits;
    else args.edits = normalized;
  }
  return args;
}

const plugin: ToolPlugin = {
  validateConfig: config => configSchema.parse(config),
  createTools({ config, skills }) {
    if (!skills) return [];
    const { allowRead, allowCreate, allowUpdate } = configSchema.parse(config);
    const actions: ["list", ...("read" | "create" | "update" | "patch" | "install")[]] = ["list"];
    if (allowRead) actions.push("read");
    if (allowCreate) {
      actions.push("create");
      if (skills.install) actions.push("install");
    }
    if (allowUpdate) {
      actions.push("update");
      if (skills.patch) actions.push("patch");
    }
    const requestSchema = z.object({
      action: z.enum(actions),
      name: z.string().max(128).optional().describe("技能名称，read/create/update/patch 必填；install 可选，用于指定或自动规范化为不超过 64 字符的小驼峰名称"),
      displayName: z.string().max(128).optional().describe("install 可选：技能的中文显示名称，用于对话 /显示名 调用与设置页展示"),
      source: z.string().max(4096).optional().describe("install 必填：工作区内技能文件/压缩包（.md/.zip/.tar/.tar.gz/.tgz）或目录的相对路径，或 HTTP/HTTPS 链接（含 GitHub 文件链接）；压缩包带外层包装目录时会自动定位 SKILL.md 所在目录并剥离外围文件，无需先用 sandbox 解压"),
      overwrite: z.boolean().optional().describe("install 可选：目标非内置技能已存在时是否覆盖更新，默认 false"),
      scope: z.enum(["workspace", "global"]).optional().describe("global 为全局技能（跨项目可用并可在设置中管理），workspace 为当前工作区局部技能；新建默认 global，其他操作默认按同名技能优先级选择"),
      path: z.string().max(4096).optional().describe("相对于该技能目录的文件路径，默认 SKILL.md；可指定 references 中的资料文件，不带章节锚点"),
      offset: z.number().int().min(0).max(1000000).optional().describe("read 可选：起始行号（从 1 开始），用于按需分段读取超长技能文件"),
      limit: z.number().int().min(0).max(2000).optional().describe("read 可选：最大读取行数，配合 offset 按章节读取"),
      content: z.string().max(200000).optional().describe("create/update 必填：文件完整内容；SKILL.md 必须包含 name 和 description 的 YAML frontmatter；修改已有长文件优先使用 patch"),
      edits: z.array(patchEditSchema).max(50).optional().describe("patch 必填：按顺序执行的局部精确替换列表；修改已有长技能文件优先使用 patch，避免全量覆写超长截断"),
    }).strict();
    return [{
      name: "skillOperator",
      label: "Skill 操作器",
      description: `统一管理技能。当前允许的操作：${actions.join("、")}。list 返回技能目录（含 displayName、scope、builtin）；read 读取正文或资料（支持 offset/limit 按行分段读取）；create 新建技能或资料（默认全局 global，不覆盖）；patch 对已有技能文件做局部精确替换（修改长文件优先使用，原子校验落盘）；update 用完整内容覆写已有短文件；install 从工作区文件/压缩包/目录或 HTTP/HTTPS 链接直接解包安装到全局技能（自动剥离压缩包外层说明目录），并返回文件列表与主 SKILL.md 正文或章节概览。新建技能先创建 SKILL.md。`,
      promptSnippet: "按需查询技能目录，读取、安装并维护技能及其附带资料。",
      promptGuidelines: allowRead ? [
        "每次接到任务，先用 skillOperator(action=list) 检查技能名称和描述。任务匹配技能时，先用 action=read 读取 SKILL.md 再开始实质工作；disableModelInvocation=true 的技能仅在用户明确指定时读取使用。普通聊天或没有匹配项时不强行套用技能。",
        "用户要求建立自定义技能、安装外部技能包/链接或改造技能适配画布时，优先读取内置技能 createSkill 按其流程执行；安装压缩包直接调用 skillOperator(action=install)，无需使用 sandbox 解压或重新打包。",
        "修改已有长技能文件（如超过 150 行的 SKILL.md）优先使用 skillOperator(action=patch) 局部精确替换，避免用 update 全量覆写导致输出截断；超长技能按需使用 read 的 offset/limit 分段读取。",
        "按当前阶段读取所需 references。相对链接以当前文档目录解析，再换算成相对于该技能根目录的 path，去掉章节锚点。跨技能引用先 list 确认目标名称及 scope，不能假定全局与工作区技能同级。",
        "已在当前上下文完整读取且适用的技能可以复用。简短说明采用的技能，遵循其阶段和用户要求；只有目录或旧对话摘要不算读取正文，文件不可读时说明缺项，不假称已读取。",
      ] : ["Skill 操作器的正文读取权限已关闭；list 仅提供目录，不代表已经读取或采用技能。"],
      parameters: z.toJSONSchema(requestSchema, { io: "input", target: "draft-07" }),
      prepareArguments: prepareSkillOperatorArguments,
      executionMode: "sequential",
      async execute(_id, params, signal) {
        const parsed = requestSchema.parse(prepareSkillOperatorArguments(params));
        const action = parsed.action;
        const name = parsed.name?.trim() || undefined;
        const displayName = parsed.displayName?.trim() || undefined;
        const source = parsed.source?.trim() || undefined;
        const path = parsed.path?.trim() || undefined;
        const offset = parsed.offset && parsed.offset > 0 ? parsed.offset : undefined;
        const limit = parsed.limit && parsed.limit > 0 ? parsed.limit : undefined;
        const { overwrite, scope, content, edits } = parsed;
        signal?.throwIfAborted();
        let result;
        if (action === "list") {
          result = { skills: skills.list(scope) };
        } else if (action === "install") {
          if (!skills.install) throw new Error("当前宿主环境不支持技能包安装");
          if (!source) throw new Error("请提供技能来源路径或链接 source");
          if (overwrite && !allowUpdate) throw new Error("当前未开启修改已有技能权限，无法覆盖同名技能");
          result = await skills.install({ source, name, displayName, overwrite }, signal);
        } else if (action === "patch") {
          if (!skills.patch) throw new Error("当前宿主环境不支持技能局部编辑");
          if (!name) throw new Error("请提供技能名称 name");
          if (!edits?.length) throw new Error("请提供至少一处局部替换 edits");
          result = await skills.patch({ name, scope, path, edits }, signal);
        } else {
          if (!name) throw new Error("请提供技能名称 name");
          const location = { name, scope, path };
          if (action === "read") {
            result = await skills.read({
              ...location,
              ...(offset ? { offset } : {}),
              ...(limit ? { limit } : {}),
            }, signal);
          } else {
            if (content === undefined) throw new Error("请提供文件完整内容 content");
            result = await skills[action]({ ...location, content }, signal);
          }
        }
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
      },
    }];
  },
};

export default plugin;
