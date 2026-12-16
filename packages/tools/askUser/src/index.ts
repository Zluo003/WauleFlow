import { z } from "zod";
import type { ToolPlugin } from "@wauleflow/tools-scaffold/runtime";

const fieldTypes = ["input", "textarea", "radio", "checkbox", "select", "inputNumber", "switch"] as const;
type FieldType = (typeof fieldTypes)[number];
const choiceFieldTypes = new Set<FieldType>(["radio", "checkbox", "select"]);
const reservedFieldNames = new Set(["constructor", "prototype", "__proto__"]);
const fieldTypeAliases: Record<string, FieldType> = {
  text: "input",
  string: "input",
  multiline: "textarea",
  longtext: "textarea",
  number: "inputNumber",
  integer: "inputNumber",
  int: "inputNumber",
  float: "inputNumber",
  boolean: "switch",
  bool: "switch",
  toggle: "switch",
  single: "radio",
  choice: "radio",
  singleselect: "radio",
  single_select: "radio",
  "single-select": "radio",
  multi: "checkbox",
  multiple: "checkbox",
  multiselect: "checkbox",
  multi_select: "checkbox",
  "multi-select": "checkbox",
  dropdown: "select",
};

const optionsSchema = z.array(z.string().trim().min(1).max(300)).max(20)
  .refine(options => new Set(options).size === options.length, "选项不能重复");

const fieldSchema = z.object({
  field: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/)
    .refine(field => !reservedFieldNames.has(field), "字段名不可用")
    .describe("唯一的小驼峰字段名，例如 duckRef；仅英文字母和数字，不能包含下划线或短横线"),
  title: z.string().trim().min(1).max(200),
  type: z.enum(fieldTypes),
  required: z.boolean().optional(),
  options: optionsSchema.optional().describe("radio、checkbox、select 类型必须提供非空选项"),
  placeholder: z.string().trim().max(300).optional(),
}).refine(field => !["radio", "checkbox", "select"].includes(field.type) || !!field.options?.length,
  "选择类字段必须提供选项");

const questionSchema = z.object({
  title: z.string().trim().min(1).max(100).describe("提问卡片标题，简要概括本次需要确认的内容"),
  question: z.string().trim().min(1).max(4000).describe("必填：问题或整组问题的说明；使用 fields 时也必须提供"),
  options: optionsSchema.optional(),
  fields: z.array(fieldSchema).max(12)
    .refine(fields => new Set(fields.map(field => field.field)).size === fields.length, "字段名不能重复").optional()
    .describe("多个问题，每项一个问题；提供非空 fields 时不要同时提供非空顶层 options"),
}).refine(request => !request.fields?.length || !request.options?.length, "动态表单不能同时提供顶层选项");

function normalizeOptions(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    let text = "";
    if (typeof item === "string") text = item.trim();
    else if (item && typeof item === "object") {
      const record = item as { label?: unknown; value?: unknown };
      if (typeof record.label === "string" && record.label.trim()) text = record.label.trim();
      else if (typeof record.value === "string" && record.value.trim()) text = record.value.trim();
    }
    if (!text) continue;
    const clipped = text.slice(0, 300);
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    result.push(clipped);
    if (result.length >= 20) break;
  }
  return result.length ? result : undefined;
}

function normalizeFieldType(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if ((fieldTypes as readonly string[]).includes(trimmed)) return trimmed;
  return fieldTypeAliases[trimmed.toLowerCase()] ?? trimmed;
}

function normalizeFieldName(raw: unknown, index: number, used: Set<string>): string {
  const source = typeof raw === "string" ? raw.trim() : "";
  let base = /^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(source) && !reservedFieldNames.has(source) ? source : "";
  if (!base && source) {
    const tokens = source.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    const camel = tokens.map((token, idx) => idx === 0 ? token.charAt(0).toLowerCase() + token.slice(1) : token.charAt(0).toUpperCase() + token.slice(1)).join("");
    if (camel) base = /^[a-zA-Z]/.test(camel) ? camel : `field${camel}`;
  }
  if (!base || reservedFieldNames.has(base)) base = `field${index + 1}`;
  base = base.slice(0, 60);
  let candidate = base;
  for (let suffix = 2; used.has(candidate) || reservedFieldNames.has(candidate); suffix++) {
    candidate = `${base.slice(0, Math.max(1, 64 - String(suffix).length))}${suffix}`;
  }
  used.add(candidate);
  return candidate;
}

function normalizeQuestionParams(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const input = raw as Record<string, unknown>;
  const rawTitle = typeof input.title === "string" ? input.title.trim().slice(0, 100) : "";
  const rawQuestion = typeof input.question === "string" ? input.question.trim().slice(0, 4000) : "";
  const title = rawTitle || (rawQuestion ? "请确认" : "");
  const question = rawQuestion || rawTitle;
  const topOptions = normalizeOptions(input.options);
  const usedNames = new Set<string>();
  const normalizedFields = Array.isArray(input.fields)
    ? input.fields.filter(item => item && typeof item === "object" && !Array.isArray(item)).slice(0, 12).map((item, index) => {
      const record = item as Record<string, unknown>;
      const type = normalizeFieldType(record.type);
      const field = normalizeFieldName(record.field, index, usedNames);
      const fieldTitle = typeof record.title === "string" && record.title.trim() ? record.title.trim().slice(0, 200) : field;
      const options = typeof type === "string" && choiceFieldTypes.has(type as FieldType) ? normalizeOptions(record.options) : undefined;
      const placeholder = typeof record.placeholder === "string" && record.placeholder.trim() ? record.placeholder.trim().slice(0, 300) : undefined;
      return {
        field,
        title: fieldTitle,
        type,
        ...(typeof record.required === "boolean" ? { required: record.required } : {}),
        ...(options ? { options } : {}),
        ...(placeholder ? { placeholder } : {}),
      };
    })
    : undefined;

  let fields = normalizedFields?.length ? normalizedFields : undefined;
  let options = topOptions;
  // ACT: 部分模型会按严格 schema 补全空的 options/fields，或同时传顶层方案选项与补充说明字段；自动合并为有效动态表单，避免校验失败导致重试死循环。
  if (fields && options) {
    const hasChoiceField = fields.some(item => typeof item.type === "string" && choiceFieldTypes.has(item.type as FieldType));
    if (!hasChoiceField && fields.length < 12) {
      const choiceField = normalizeFieldName("choice", 0, usedNames);
      fields = [{ field: choiceField, title: title || "请选择", type: "radio", options }, ...fields];
    }
    options = undefined;
  }

  return {
    title,
    question,
    ...(options ? { options } : {}),
    ...(fields ? { fields } : {}),
  };
}

const plugin: ToolPlugin = {
  validateConfig(config) {
    if (Object.keys(config).length) throw new Error("提问器工具没有配置项");
    return {};
  },
  createTools({ question }) {
    if (!question) return [];
    return [{
      name: "askUser",
      label: "提问器",
      description: "需要用户补充信息或作出选择时调用。单个选择题使用 options（界面自带自行填写/补充输入框），多个问题使用 fields。结果包含 answer，多问题还包含 values；用户跳过整组提问时返回 skipped: true。",
      promptSnippet: "一次询问一个或多个问题；用户可以回答或跳过，跳过不代表阶段确认通过。",
      parameters: z.toJSONSchema(questionSchema, { io: "input", target: "draft-07" }),
      prepareArguments: normalizeQuestionParams,
      executionMode: "sequential",
      async execute(id, params, signal) {
        const result = await question.ask(id, questionSchema.parse(normalizeQuestionParams(params)), signal);
        return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
      },
    }];
  },
};

export default plugin;
