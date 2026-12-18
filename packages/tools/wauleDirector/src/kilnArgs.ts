import type { z } from "zod";
import { kilnSourceGuide } from "./sourcePolicy";

export type JsonSchemaNode = {
  type?: string | string[];
  description?: string;
  maxLength?: number;
  propertyNames?: JsonSchemaNode;
  not?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  items?: JsonSchemaNode | JsonSchemaNode[];
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
  allOf?: JsonSchemaNode[];
  $ref?: string;
  $defs?: Record<string, JsonSchemaNode>;
  definitions?: Record<string, JsonSchemaNode>;
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  minItems?: number;
  minimum?: number;
  exclusiveMinimum?: number;
  pattern?: string;
  format?: string;
  additionalProperties?: boolean | JsonSchemaNode;
};

export const kilnOperationNames = [
  "kiln_discover",
  "kiln_validate",
  "kiln_source",
  "kiln_edit",
  "kiln_render",
  "kiln_inspect",
  "kiln_screenshot_animation",
  "kiln_view_interior",
] as const;

const kilnOperationNameSet = new Set<string>(kilnOperationNames);
const kilnToolTargetNames = new Set<string>(["schemas", ...kilnOperationNames]);
const kilnEnvelopeNameKeys = ["name", "tool", "toolName", "tool_name"] as const;
const kilnEnvelopePayloadKeys = ["parameters", "arguments", "args", "input", "params"] as const;
const kilnArgsAliasKeys = ["parameters", "arguments", "params", "input"] as const;
const kilnNameAliasKeys = ["operation", "tool", "toolName", "tool_name"] as const;
const kilnEnvelopeTypeValues = new Set(["function", "tool", "tool_call", "toolCall"]);
const maxKilnEnvelopeDepth = 3;

const programReferenceOperations = new Set([
  "kiln_validate",
  "kiln_render",
  "kiln_edit",
  "kiln_inspect",
  "kiln_screenshot_animation",
  "kiln_view_interior",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() === "";
}

function resolveRef(schema: JsonSchemaNode, root: JsonSchemaNode, visited = new Set<string>()): JsonSchemaNode {
  if (!schema.$ref || visited.has(schema.$ref)) return schema;
  const ref = schema.$ref;
  visited.add(ref);
  const match = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref);
  if (!match) return schema;
  const key = decodeURIComponent(match[1]!);
  const target = root.$defs?.[key] ?? root.definitions?.[key];
  if (!target) return schema;
  return resolveRef(target, root, visited);
}

function schemaTypes(schema: JsonSchemaNode): string[] {
  if (typeof schema.type === "string") return [schema.type];
  if (Array.isArray(schema.type)) return schema.type;
  return [];
}

function allowsNull(rawSchema: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 8) return false;
  const schema = resolveRef(rawSchema, root);
  if (schema.const === null) return true;
  if (schema.enum?.includes(null)) return true;
  if (schemaTypes(schema).includes("null")) return true;
  const branches = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  if (branches.some(branch => allowsNull(branch, root, depth + 1))) return true;
  if (schema.allOf?.length) return schema.allOf.every(branch => allowsNull(branch, root, depth + 1));
  return false;
}

function nonNullBranches(rawSchema: JsonSchemaNode, root: JsonSchemaNode): JsonSchemaNode[] {
  const schema = resolveRef(rawSchema, root);
  const union = schema.anyOf ?? schema.oneOf;
  if (!union?.length) return [schema];
  const filtered = union.map(branch => resolveRef(branch, root)).filter(branch => {
    const types = schemaTypes(branch);
    return !(types.length === 1 && types[0] === "null") && branch.const !== null;
  });
  return filtered.length ? filtered : [schema];
}

function branchRejectsEmptyString(schema: JsonSchemaNode): boolean {
  if (schema.const !== undefined) return schema.const !== "";
  if (schema.enum) return !schema.enum.includes("");
  const types = schemaTypes(schema);
  if (types.length && !types.includes("string")) return true;
  return (typeof schema.minLength === "number" && schema.minLength >= 1)
    || typeof schema.pattern === "string"
    || typeof schema.format === "string";
}

function branchRejectsEmptyArray(schema: JsonSchemaNode): boolean {
  const types = schemaTypes(schema);
  if (types.length && !types.includes("array")) return true;
  return typeof schema.minItems === "number" && schema.minItems >= 1;
}

function branchRejectsZero(schema: JsonSchemaNode): boolean {
  if (schema.const !== undefined) return schema.const !== 0;
  if (schema.enum) return !schema.enum.includes(0);
  const types = schemaTypes(schema);
  if (types.length && !types.includes("number") && !types.includes("integer")) return true;
  return (typeof schema.minimum === "number" && schema.minimum > 0)
    || (typeof schema.exclusiveMinimum === "number" && schema.exclusiveMinimum >= 0);
}

function branchRequiresTrue(schema: JsonSchemaNode): boolean {
  if (schema.const === true) return true;
  if (schema.enum?.length === 1 && schema.enum[0] === true) return true;
  return false;
}

function branchRejectsEmptyObject(schema: JsonSchemaNode): boolean {
  const types = schemaTypes(schema);
  if (types.length && !types.includes("object")) return true;
  return Array.isArray(schema.required) && schema.required.length > 0;
}

function isOptionalPlaceholder(value: unknown, rawSchema: JsonSchemaNode, root: JsonSchemaNode): boolean {
  if (value === undefined) return true;
  const schema = resolveRef(rawSchema, root);
  if (value === null) return !allowsNull(schema, root);
  const branches = nonNullBranches(schema, root);
  if (isBlankString(value)) return branches.every(branchRejectsEmptyString);
  if (value === false) return branches.every(branchRequiresTrue);
  if (Array.isArray(value) && value.length === 0) return branches.every(branchRejectsEmptyArray);
  if (value === 0) return branches.every(branchRejectsZero);
  if (isPlainObject(value) && Object.keys(value).length === 0) return branches.every(branchRejectsEmptyObject);
  return false;
}

function selectObjectBranch(value: Record<string, unknown>, branches: JsonSchemaNode[], root: JsonSchemaNode): JsonSchemaNode | undefined {
  const objectBranches = branches
    .map(branch => resolveRef(branch, root))
    .filter(branch => branch.properties || schemaTypes(branch).includes("object"));
  if (objectBranches.length === 0) return undefined;
  if (objectBranches.length === 1) return objectBranches[0];
  // 优先按 const / enum 判别字段（如 camera.type、capture.version、capture.preset）精确匹配分支。
  for (const branch of objectBranches) {
    if (!branch.properties) continue;
    for (const [key, prop] of Object.entries(branch.properties)) {
      const resolved = resolveRef(prop, root);
      if (key in value && resolved.const !== undefined && value[key] === resolved.const) return branch;
      if (key in value && Array.isArray(resolved.enum) && resolved.enum.includes(value[key]) && branch.required?.includes(key)) return branch;
    }
  }
  // 其次按非空占位值命中分支独有 enum / 属性的数量评分，避免空占位键喧宾夺主。
  let best: JsonSchemaNode | undefined;
  let bestScore = -1;
  for (const branch of objectBranches) {
    if (!branch.properties) continue;
    let score = 0;
    for (const [key, item] of Object.entries(value)) {
      const prop = branch.properties[key];
      if (!prop || isCrossBranchPlaceholder(item)) continue;
      const resolved = resolveRef(prop, root);
      score += (Array.isArray(resolved.enum) && resolved.enum.includes(item)) ? 2 : 1;
    }
    if (score > bestScore) { bestScore = score; best = branch; }
  }
  return bestScore > 0 ? best : undefined;
}

function isCrossBranchPlaceholder(value: unknown): boolean {
  return value === undefined
    || value === null
    || isBlankString(value)
    || value === 0
    || value === false
    || (Array.isArray(value) && value.length === 0)
    || (isPlainObject(value) && Object.keys(value).length === 0);
}

function cleanBySchema(value: unknown, rawSchema: JsonSchemaNode | undefined, root: JsonSchemaNode, isOptional: boolean): unknown {
  if (!rawSchema) return value;
  const schema = resolveRef(rawSchema, root);
  if (isOptional && isOptionalPlaceholder(value, schema, root)) return undefined;
  if (Array.isArray(value)) {
    const itemSchema = Array.isArray(schema.items) ? undefined : schema.items;
    const itemSchemas = Array.isArray(schema.items) ? schema.items : undefined;
    return value.map((item, index) => cleanBySchema(item, itemSchemas?.[index] ?? itemSchema, root, false));
  }
  if (!isPlainObject(value)) return value;
  const branches = nonNullBranches(schema, root);
  const active = branches.length > 1 ? selectObjectBranch(value, branches, root) ?? schema : branches[0] ?? schema;
  const properties = active.properties;
  if (!properties) return value;
  const required = new Set(active.required ?? []);
  const siblingBranchProperties = branches.length > 1
    ? new Set(branches.flatMap(branch => (branch !== active && branch.properties ? Object.keys(branch.properties) : [])))
    : undefined;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const propSchema = properties[key];
    if (!propSchema) {
      if (siblingBranchProperties?.has(key) && isCrossBranchPlaceholder(item)) continue;
      // 保留未知键，交由严格校验报错，不静默吞掉拼写错误。
      result[key] = item;
      continue;
    }
    const propOptional = !required.has(key);
    const cleaned = cleanBySchema(item, propSchema, root, propOptional);
    if (cleaned === undefined && propOptional) continue;
    result[key] = cleaned;
  }
  if (isOptional && Object.keys(result).length === 0 && isOptionalPlaceholder(result, schema, root)) return undefined;
  return result;
}

function cleanSubjectExtras(subject: Record<string, unknown>) {
  if (isBlankString(subject.path)) delete subject.path;
  if (isBlankString(subject.name)) delete subject.name;
}

function cleanCameraShotExtras(shot: Record<string, unknown>) {
  if (isBlankString(shot.name)) delete shot.name;
  if (Array.isArray(shot.hide) && shot.hide.length === 0) delete shot.hide;
  if (isPlainObject(shot.subject)) {
    cleanSubjectExtras(shot.subject);
    if (Object.keys(shot.subject).length === 0) delete shot.subject;
  }
  if (isPlainObject(shot.camera)) {
    if (isPlainObject(shot.camera.frame) && Object.keys(shot.camera.frame).length === 0) delete shot.camera.frame;
    if (Object.keys(shot.camera).length === 0) delete shot.camera;
  }
}

function cleanCaptureExtras(capture: Record<string, unknown>) {
  if (Array.isArray(capture.cells)) {
    for (const cell of capture.cells) {
      if (!isPlainObject(cell)) continue;
      if (isBlankString(cell.name)) delete cell.name;
      if (cell.zoom === 0 || cell.zoom === null) delete cell.zoom;
    }
    if (capture.cells.length === 0) delete capture.cells;
  }
  if (Array.isArray(capture.shots)) {
    for (const shot of capture.shots) {
      if (isPlainObject(shot)) cleanCameraShotExtras(shot);
    }
  }
}

function normalizeEditEntry(entry: unknown): unknown {
  if (!isPlainObject(entry)) return entry;
  const next: Record<string, unknown> = { ...entry };
  if (next.oldString === undefined) {
    for (const alias of ["old_string", "old", "search"] as const) {
      if (typeof next[alias] === "string") {
        next.oldString = next[alias];
        delete next[alias];
        break;
      }
    }
  }
  if (next.newString === undefined) {
    for (const alias of ["new_string", "new", "replace"] as const) {
      if (typeof next[alias] === "string") {
        next.newString = next[alias];
        delete next[alias];
        break;
      }
    }
  }
  if (next.replaceAll === undefined && "replace_all" in next) {
    next.replaceAll = next.replace_all;
    delete next.replace_all;
  }
  if (next.replaceAll === null) delete next.replaceAll;
  return next;
}

export function configureKilnSchemas(schemas: Map<string, JsonSchemaNode>, referencePattern: RegExp, sourcePattern: RegExp) {
  const render = schemas.get("kiln_render")?.properties;
  const capture = render?.capture;
  if (!render?.params || !capture) throw new Error("Kiln 缺少渲染参数定义，请调用 kilnPrepare 检查安装");
  const branches = capture.anyOf ?? capture.oneOf ?? [];
  const advanced = branches.find(branch => branch.properties?.shots);
  const shot = advanced?.properties?.shots?.items;
  if (!advanced || !shot || Array.isArray(shot)) throw new Error("Kiln 缺少版本化镜头定义");
  // SDK 为缩短工具描述将这些输入声明为 opaque record，实际按对应的严格契约解析。
  render.params = {
    type: "object", additionalProperties: false,
    description: "defineParams 变体仅预览。sweep:true 检查取值范围，不出图，不能与 preset 或 values 同传。",
    properties: {
      preset: { type: "string", maxLength: 40 },
      values: {
        type: "object", propertyNames: { type: "string", maxLength: 40 },
        additionalProperties: { anyOf: [{ type: "number" }, { type: "boolean" }, { type: "string", maxLength: 60 }] },
      },
      sweep: { type: "boolean" },
    },
    not: { required: ["sweep"], properties: { sweep: { const: true } }, anyOf: [{ required: ["preset"] }, { required: ["values"] }] },
  };
  const reference = { type: "string", pattern: referencePattern.source, description: "工作区内完整的 sha256: 源码修订引用。" };
  for (const name of kilnOperationNames) {
    const schema = schemas.get(name);
    const fields = schema?.properties;
    if (!schema || !fields) throw new Error(`Kiln 缺少 ${name} 输入定义`);
    if (fields.code) fields.code.description = kilnSourceGuide;
    if (fields.programRef) fields.programRef = reference;
    if (fields.compare?.properties?.programRef) fields.compare.properties.programRef = reference;
    if (programReferenceOperations.has(name)) {
      fields.file = { type: "string", pattern: sourcePattern.source, description: "仅限工作区内已保存的 Kiln 源码路径。" };
      schema.allOf = [{ oneOf: ["code", "programRef", "file"].map(key => ({ required: [key] })) }];
    }
    if (name === "kiln_edit") fields.capture = capture;
    if (name === "kiln_view_interior") fields.capture = advanced;
    if (name === "kiln_inspect" || name === "kiln_screenshot_animation") fields.shot = shot;
  }
}

export function normalizeKilnOperationArgs(
  operationName: string,
  rawArgs: Record<string, unknown>,
  operationSchema: JsonSchemaNode | undefined,
): Record<string, unknown> {
  const preparedRawArgs = operationName === "kiln_edit" && Array.isArray(rawArgs.edits)
    ? { ...rawArgs, edits: rawArgs.edits.map(normalizeEditEntry) }
    : rawArgs;
  const cleaned = cleanBySchema(preparedRawArgs, operationSchema, operationSchema ?? {}, false);
  const result: Record<string, unknown> = isPlainObject(cleaned) ? { ...cleaned } : { ...preparedRawArgs };

  // 源引用三选一（code / programRef / file）：已给出 programRef 或 file 时，去掉占位空串 code:""。
  if (programReferenceOperations.has(operationName)
    && isBlankString(result.code)
    && ((typeof result.programRef === "string" && result.programRef.trim() !== "")
      || (typeof result.file === "string" && result.file.trim() !== ""))) {
    delete result.code;
  }

  if (isPlainObject(result.capture)) {
    cleanCaptureExtras(result.capture);
    if (Object.keys(result.capture).length === 0) delete result.capture;
  }
  if (isPlainObject(result.shot)) {
    cleanCameraShotExtras(result.shot);
    if (Object.keys(result.shot).length === 0) delete result.shot;
  }

  if (operationName === "kiln_inspect") {
    if (isBlankString(result.part)) delete result.part;
    if (isBlankString(result.view)) delete result.view;
    if (result.zoom === 0) delete result.zoom;
    if (isPlainObject(result.listParts) && isBlankString(result.listParts.query)) delete result.listParts.query;
    if (isPlainObject(result.measure)) {
      for (const endpointKey of ["from", "to"] as const) {
        const endpoint = result.measure[endpointKey];
        if (isPlainObject(endpoint) && isPlainObject(endpoint.subject)) cleanSubjectExtras(endpoint.subject);
      }
    }
    const noLegacyCamera = result.image === false || result.shot !== undefined;
    if (noLegacyCamera && result.azimuthDeg === 0) delete result.azimuthDeg;
    if (noLegacyCamera && result.elevationDeg === 0) delete result.elevationDeg;
    if (result.isolate === false && (result.part === undefined || noLegacyCamera)) {
      delete result.isolate;
    }
  }
  if (operationName === "kiln_screenshot_animation") {
    if (isBlankString(result.camera)) delete result.camera;
    if (Array.isArray(result.measureParts)) {
      for (const item of result.measureParts) {
        if (isPlainObject(item)) cleanSubjectExtras(item);
      }
    }
  }
  if (operationName === "kiln_view_interior" && isBlankString(result.nodeName)) delete result.nodeName;

  return result;
}

function parseJsonObject(value: unknown): Record<string, unknown> | undefined {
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

function parseKilnEnvelopePayload(value: unknown, allowEmptyObject: boolean): Record<string, unknown> | undefined {
  const object = parseJsonObject(value);
  if (object) return object;
  if (allowEmptyObject && (value === null || value === undefined || isBlankString(value))) return {};
  return undefined;
}

function extractKilnNamedEnvelope(value: Record<string, unknown>, toolName: string, allowEmptyObject: boolean): Record<string, unknown> | undefined {
  let matchedNameKey: string | undefined;
  let matchedPayloadKey: string | undefined;
  for (const [key, item] of Object.entries(value)) {
    if ((kilnEnvelopeNameKeys as readonly string[]).includes(key)) {
      if (matchedNameKey || typeof item !== "string" || item.trim() !== toolName) return undefined;
      matchedNameKey = key;
      continue;
    }
    if ((kilnEnvelopePayloadKeys as readonly string[]).includes(key)) {
      if (matchedPayloadKey) return undefined;
      matchedPayloadKey = key;
      continue;
    }
    if (key === "type" && typeof item === "string" && kilnEnvelopeTypeValues.has(item)) continue;
    return undefined;
  }
  if (!matchedNameKey || !matchedPayloadKey) return undefined;
  return parseKilnEnvelopePayload(value[matchedPayloadKey], allowEmptyObject);
}

function unwrapKilnEnvelope(raw: unknown, toolName: "kilnPrepare" | "kilnTool" | "kilnExport"): unknown {
  const allowEmptyObject = toolName === "kilnPrepare";
  const initial = parseJsonObject(raw) ?? raw;
  if (!isPlainObject(initial)) return initial;
  let current: Record<string, unknown> = initial;
  for (let depth = 0; depth < maxKilnEnvelopeDepth; depth++) {
    const keys = Object.keys(current);
    const hasFunctionEnvelope = keys.includes("function")
      && keys.every(key => key === "function" || (key === "type" && typeof current.type === "string" && kilnEnvelopeTypeValues.has(current.type)));
    if (hasFunctionEnvelope) {
      const fn = parseJsonObject(current.function);
      const unwrapped = fn ? extractKilnNamedEnvelope(fn, toolName, allowEmptyObject) : undefined;
      if (unwrapped) {
        current = unwrapped;
        continue;
      }
    }
    const namedPayload = extractKilnNamedEnvelope(current, toolName, allowEmptyObject);
    if (namedPayload) {
      current = namedPayload;
      continue;
    }
    if (keys.length === 1 && (kilnArgsAliasKeys as readonly string[]).includes(keys[0]!)) {
      const candidate = parseKilnEnvelopePayload(current[keys[0]!], allowEmptyObject);
      if (candidate) {
        current = candidate;
        continue;
      }
    }
    break;
  }
  return current;
}

export function prepareKilnPrepareArgs(raw: unknown): Record<string, unknown> {
  if (raw == null || isBlankString(raw)) return {};
  const unwrapped = unwrapKilnEnvelope(raw, "kilnPrepare");
  if (unwrapped == null || isBlankString(unwrapped)) return {};
  return unwrapped as Record<string, unknown>;
}

export function prepareKilnToolArgs(raw: unknown): Record<string, unknown> {
  const unwrapped = unwrapKilnEnvelope(raw, "kilnTool");
  if (!isPlainObject(unwrapped)) return unwrapped as Record<string, unknown>;
  let next: Record<string, unknown> = { ...unwrapped };
  if (next.name === undefined && Object.keys(next).length === 1 && "args" in next) {
    const nested = parseJsonObject(next.args);
    if (nested && typeof nested.name === "string" && kilnToolTargetNames.has(nested.name.trim())) {
      next = { ...nested };
    }
  }
  if (next.name === undefined) {
    for (const aliasKey of kilnNameAliasKeys) {
      const value = next[aliasKey];
      if (typeof value === "string" && kilnToolTargetNames.has(value.trim())) {
        next.name = value.trim();
        delete next[aliasKey];
        break;
      }
    }
  }
  if (typeof next.name === "string" && next.name.trim()) next.name = next.name.trim();
  if (next.args === null || isBlankString(next.args)) delete next.args;
  if (next.args === undefined) {
    const extraKeys = Object.keys(next).filter(key => key !== "name");
    if (extraKeys.length === 1 && (kilnArgsAliasKeys as readonly string[]).includes(extraKeys[0]!)) {
      const aliasKey = extraKeys[0]!;
      next.args = next[aliasKey];
      delete next[aliasKey];
    } else if (extraKeys.length > 0 && typeof next.name === "string" && kilnOperationNameSet.has(next.name)) {
      const flattenedArgs: Record<string, unknown> = {};
      for (const key of extraKeys) {
        flattenedArgs[key] = next[key];
        delete next[key];
      }
      next.args = flattenedArgs;
    }
  }
  if (next.args === null || isBlankString(next.args)) {
    delete next.args;
  } else if (typeof next.args === "string") {
    const parsed = parseJsonObject(next.args);
    if (parsed) next.args = parsed;
  }
  return next;
}

const placeholderProgramIds = new Set(["00000000-0000-0000-0000-000000000000", "null", "undefined", "none"]);

export function prepareKilnExportArgs(raw: unknown): Record<string, unknown> {
  const unwrapped = unwrapKilnEnvelope(raw, "kilnExport");
  if (!isPlainObject(unwrapped)) return unwrapped as Record<string, unknown>;
  const next: Record<string, unknown> = { ...unwrapped };
  if (next.name === null || isBlankString(next.name)) delete next.name;
  if (next.programId === null || isBlankString(next.programId)) {
    delete next.programId;
  } else if (typeof next.programId === "string") {
    const trimmed = next.programId.trim();
    if (placeholderProgramIds.has(trimmed.toLowerCase())) delete next.programId;
    else next.programId = trimmed;
  }
  return next;
}

export function describeKilnArgsError(toolName: string, error: z.ZodError): string {
  const issues = error.issues.slice(0, 6).map(issue => {
    const path = issue.path.length ? issue.path.join(".") : "参数";
    switch (issue.code) {
      case "too_big": return issue.origin === "array" || issue.origin === "set" ? `${path} 最多 ${issue.maximum} 项` : issue.origin === "string" ? `${path} 最多 ${issue.maximum} 个字符` : `${path} 不能超过 ${issue.maximum}`;
      case "too_small": return issue.origin === "array" || issue.origin === "set" ? `${path} 至少 ${issue.minimum} 项` : issue.origin === "string" ? `${path} 不能为空` : `${path} 不能小于 ${issue.minimum}`;
      case "invalid_type": return `${path} 应为 ${issue.expected}`;
      case "unrecognized_keys": return `${path} 包含不支持的字段：${issue.keys.join("、")}`;
      case "invalid_value": return `${path} 只能取 ${issue.values.map(value => JSON.stringify(value)).join(" / ")}`;
      default: return `${path}：${issue.message}`;
    }
  });
  return `${toolName} 参数不符合要求：${issues.join("；")}${error.issues.length > 6 ? " 等" : ""}`;
}
