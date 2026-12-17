import { z } from "@wauleflow/nodes-scaffold/runtime";

type ZodDef = {
  type?: string;
  innerType?: z.ZodType;
  out?: z.ZodType;
  shape?: Record<string, z.ZodType> | (() => Record<string, z.ZodType>);
  element?: z.ZodType;
  items?: z.ZodType[];
  options?: z.ZodType[];
  discriminator?: string;
  keyType?: z.ZodType;
  valueType?: z.ZodType;
  partial?: boolean;
  values?: unknown[];
  defaultValue?: unknown;
};

type FieldMeta = {
  inner: z.ZodType;
  omittable: boolean;
  nullable: boolean;
  hasDefault: boolean;
  getDefault: () => unknown;
};

const numericTextPattern = /^-?\d+(?:\.\d+)?$/;
// ACT: 严格 JSON Schema 模型（如 gpt-6.3-astra）面对 minLength:1 的可选 ID/游标/枚举字段时，常填 "/"、"-"、"none"、"null" 等占位符表示留空。
const optionalPlaceholderTextPattern = /^(?:\/+|-+|none|null|nil|undefined|n\/a|na|empty|无|空|\(none\)|<none>)$/i;

export function isOptionalIdPlaceholder(value: unknown): boolean {
  return typeof value !== "string" || value.trim() === "" || optionalPlaceholderTextPattern.test(value.trim());
}

function isOptionalIdField(key: string): boolean {
  return key === "id" || key === "cursor" || key.endsWith("Id");
}

function isOptionalIdArrayField(key: string): boolean {
  return key === "ids" || key.endsWith("Ids");
}

function isOptionalFieldPlaceholder(key: string, meta: FieldMeta, value: unknown): boolean {
  if (isOptionalPlaceholderPrimitive(meta, value)) return true;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!optionalPlaceholderTextPattern.test(trimmed)) return false;
    if (isOptionalIdField(key)) return true;
    if (getDef(meta.inner).type === "enum" && !meta.inner.safeParse(value).success) return true;
  }
  if (Array.isArray(value) && value.length > 0 && isOptionalIdArrayField(key)) {
    return value.every(item => typeof item === "string" && isOptionalIdPlaceholder(item));
  }
  return false;
}

function getDef(schema: z.ZodType): ZodDef {
  return ((schema as unknown as { _zod?: { def?: ZodDef } })._zod?.def ?? {}) as ZodDef;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function getObjectShape(schema: z.ZodType): Record<string, z.ZodType> | undefined {
  const shape = getDef(schema).shape;
  if (!shape) return undefined;
  return typeof shape === "function" ? shape() : shape;
}

function isExplicitlyNullable(schema: z.ZodType): boolean {
  let current: z.ZodType | undefined = schema;
  while (current) {
    const def = getDef(current);
    if (def.type === "nullable" || def.type === "null") return true;
    if (def.type === "optional" || def.type === "default") { current = def.innerType; continue; }
    if (def.type === "pipe") { current = def.out; continue; }
    if (def.type === "union") return (def.options ?? []).some(option => isExplicitlyNullable(option));
    return false;
  }
  return false;
}

function unwrapField(schema: z.ZodType): FieldMeta {
  let current = schema;
  let omittable = false;
  let nullable = false;
  let hasDefault = false;
  let defaultOwner: ZodDef | undefined;
  for (let depth = 0; depth < 16; depth++) {
    const def = getDef(current);
    if (def.type === "optional") {
      omittable = true;
      if (!def.innerType) break;
      current = def.innerType;
      continue;
    }
    if (def.type === "default") {
      omittable = true;
      hasDefault = true;
      defaultOwner = def;
      if (!def.innerType) break;
      current = def.innerType;
      continue;
    }
    if (def.type === "nullable") {
      nullable = true;
      if (!def.innerType) break;
      current = def.innerType;
      continue;
    }
    if (def.type === "pipe" && def.out) {
      current = def.out;
      continue;
    }
    break;
  }
  if (!nullable && isExplicitlyNullable(current)) nullable = true;
  return {
    inner: current,
    omittable,
    nullable,
    hasDefault,
    getDefault: () => defaultOwner?.defaultValue,
  };
}

function acceptsKind(schema: z.ZodType, kind: "string" | "number" | "boolean" | "array" | "object"): boolean {
  const { inner } = unwrapField(schema);
  const def = getDef(inner);
  if (def.type === "union") return (def.options ?? []).some(option => acceptsKind(option, kind));
  if (def.type === "literal") return (def.values ?? []).some(value => typeof value === kind);
  if (kind === "string") return def.type === "string" || def.type === "enum";
  if (kind === "number") return def.type === "number";
  if (kind === "boolean") return def.type === "boolean";
  if (kind === "array") return def.type === "array" || def.type === "tuple";
  return def.type === "object" || def.type === "record";
}

function isSameSimpleValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => isSameSimpleValue(item, right[index]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length && leftKeys.every(key => key in right && isSameSimpleValue(left[key], right[key]));
  }
  return false;
}

function coerceScalar(schema: z.ZodType, value: unknown): unknown {
  if (typeof value !== "string" || acceptsKind(schema, "string")) return value;
  const text = value.trim();
  if (!text) return value;
  if (acceptsKind(schema, "number") && numericTextPattern.test(text)) {
    const parsed = Number(text);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (acceptsKind(schema, "boolean")) {
    if (text === "true") return true;
    if (text === "false") return false;
  }
  return value;
}

function isOptionalPlaceholderPrimitive(meta: FieldMeta, value: unknown): boolean {
  if (value === undefined) return true;
  if (value === null) return !meta.nullable;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) {
    return acceptsKind(meta.inner, "array") && !meta.inner.safeParse([]).success;
  }
  if (typeof value === "number" && value === 0) {
    return acceptsKind(meta.inner, "number") && !meta.inner.safeParse(0).success;
  }
  return false;
}

function isRequiredFieldEmptyPlaceholder(schema: z.ZodType, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  const { inner } = unwrapField(schema);
  if (Array.isArray(value) && value.length === 0) return acceptsKind(inner, "array") && !inner.safeParse([]).success;
  if (typeof value === "number" && value === 0) return acceptsKind(inner, "number") && !inner.safeParse(0).success;
  if (isPlainObject(value) && Object.keys(value).length === 0) return acceptsKind(inner, "object") && !inner.safeParse({}).success;
  return false;
}

function isGenericPlaceholderValue(value: unknown): boolean {
  if (value === undefined || value === null || value === 0 || value === false) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) return true;
  if (isPlainObject(value) && Object.keys(value).length === 0) return true;
  return false;
}

function isTuplePlaceholder(schema: z.ZodType, value: unknown): boolean {
  const def = getDef(schema);
  if (def.type !== "tuple" || !Array.isArray(value)) return false;
  const items = def.items ?? [];
  if (value.length === 0) return items.length > 0;
  if (value.every(item => item === null || item === undefined)) return true;
  if (value.length === items.length && value.every((item, index) => item === 0 && acceptsKind(items[index]!, "number") && !items[index]!.safeParse(0).success)) {
    return true;
  }
  return false;
}

function isPlaceholderObject(schema: z.ZodType, raw: Record<string, unknown>, cleaned: Record<string, unknown>): boolean {
  const shape = getObjectShape(schema);
  if (!shape) return false;
  const rawKeys = Object.keys(raw);
  const cleanedKeys = Object.keys(cleaned);
  if (cleanedKeys.length === 0) {
    if (!schema.safeParse({}).success) return true;
    // 可选对象原本带了占位键、清洗后全部被清空（例如 auto:{who:[],script:"",seconds:0}），视为未提供；
    // 若调用方显式传空对象 {} 且 schema 合法（例如 stageShots({auto:{}})），则原样保留。
    return rawKeys.length > 0;
  }
  // 清洗后只剩下空数组键（例如 auto:{who:[]} / coverage:{subjectIds:[]} / bySide:{back:[],...}），且原对象不含有效数据。
  if (rawKeys.every(key => key in shape) && cleanedKeys.every(key => {
    const fieldMeta = unwrapField(shape[key]!);
    return fieldMeta.omittable && Array.isArray(cleaned[key]) && (cleaned[key] as unknown[]).length === 0;
  })) {
    return true;
  }
  if (schema.safeParse(cleaned).success) return false;
  // 含拼错键时绝不吞掉，交给 strictObject 报 unrecognized_keys。
  if (!rawKeys.every(key => key in shape)) return false;

  let emptyRequiredCount = 0;
  let emptyDataCount = 0;
  for (const [key, fieldSchema] of Object.entries(shape)) {
    const fieldMeta = unwrapField(fieldSchema);
    const rawValue = raw[key];
    if (!fieldMeta.omittable) {
      if (isRequiredFieldEmptyPlaceholder(fieldMeta.inner, rawValue)) {
        emptyRequiredCount++;
        continue;
      }
      const innerType = getDef(fieldMeta.inner).type;
      // 类似 cameraTracking.mode="aim" 这种固定枚举，仍要求对象内存在其他数据占位才判空壳。
      if (innerType === "enum" || innerType === "literal") continue;
      return false;
    }
    if (key in raw && isOptionalPlaceholderPrimitive(fieldMeta, rawValue)) emptyDataCount++;
    if (!(key in cleaned)) continue;
    const cleanedValue = cleaned[key];
    if (fieldMeta.hasDefault && isSameSimpleValue(cleanedValue, fieldMeta.getDefault())) continue;
    if (isGenericPlaceholderValue(cleanedValue)) continue;
    return false;
  }
  return emptyRequiredCount > 0 || emptyDataCount > 0;
}

function matchDiscriminatedBranch(schema: z.ZodType, value: Record<string, unknown>): { matched: z.ZodType; siblingKeys: Set<string> } | undefined {
  const def = getDef(schema);
  if (def.type !== "union" || typeof def.discriminator !== "string" || !def.options?.length) return undefined;
  const tag = value[def.discriminator];
  if (tag === undefined) return undefined;
  let matched: z.ZodType | undefined;
  const allKeys = new Set<string>();
  const matchedKeys = new Set<string>();
  for (const option of def.options) {
    const shape = getObjectShape(unwrapField(option).inner);
    if (!shape) continue;
    const tagSchema = shape[def.discriminator];
    const isMatch = !!tagSchema && tagSchema.safeParse(tag).success;
    for (const key of Object.keys(shape)) {
      allKeys.add(key);
      if (isMatch) matchedKeys.add(key);
    }
    if (isMatch) matched = option;
  }
  if (!matched) return undefined;
  const siblingKeys = new Set<string>();
  for (const key of allKeys) if (!matchedKeys.has(key)) siblingKeys.add(key);
  return { matched, siblingKeys };
}

function sanitizeNode(schema: z.ZodType, value: unknown): unknown {
  const meta = unwrapField(schema);
  const inner = meta.inner;
  const def = getDef(inner);
  const coerced = coerceScalar(inner, value);

  if (def.type === "object") {
    if (!isPlainObject(coerced)) return coerced;
    const shape = getObjectShape(inner);
    if (!shape) return coerced;
    const result: Record<string, unknown> = {};
    for (const [key, rawItem] of Object.entries(coerced)) {
      if (rawItem === undefined) continue;
      const fieldSchema = shape[key];
      if (!fieldSchema) {
        // 保留未定义字段，让 strictObject 准确报 unrecognized_keys，looseObject 保留扩展字段。
        result[key] = rawItem;
        continue;
      }
      const fieldMeta = unwrapField(fieldSchema);
      const coercedItem = coerceScalar(fieldMeta.inner, rawItem);
      if (fieldMeta.omittable && isOptionalFieldPlaceholder(key, fieldMeta, coercedItem)) continue;
      const cleaned = sanitizeNode(fieldSchema, coercedItem);
      if (fieldMeta.omittable) {
        if (cleaned === undefined) continue;
        if (isTuplePlaceholder(fieldMeta.inner, cleaned)) continue;
        if (isPlainObject(cleaned)) {
          const innerType = getDef(fieldMeta.inner).type;
          if (innerType === "record") {
            const rawCount = isPlainObject(rawItem) ? Object.keys(rawItem).length : 0;
            if (Object.keys(cleaned).length === 0 && (rawCount > 0 || !fieldMeta.inner.safeParse({}).success)) continue;
          } else if (innerType === "object" && isPlainObject(rawItem) && isPlaceholderObject(fieldMeta.inner, rawItem, cleaned)) {
            continue;
          } else if (innerType === "union" && isPlainObject(rawItem)) {
            const objectOptions = (getDef(fieldMeta.inner).options ?? []).map(option => unwrapField(option).inner).filter(option => getDef(option).type === "object");
            if (objectOptions.length && objectOptions.every(option => isPlaceholderObject(option, rawItem, cleaned))) continue;
          }
        }
      }
      result[key] = cleaned;
    }
    return result;
  }

  if (def.type === "array") {
    if (!Array.isArray(coerced) || !def.element) return coerced;
    return coerced.map(item => sanitizeNode(def.element!, item));
  }

  if (def.type === "tuple") {
    if (!Array.isArray(coerced) || !def.items) return coerced;
    return coerced.map((item, index) => def.items![index] ? sanitizeNode(def.items![index]!, item) : item);
  }

  if (def.type === "record") {
    if (!isPlainObject(coerced) || !def.valueType) return coerced;
    const valueMeta = unwrapField(def.valueType);
    const result: Record<string, unknown> = {};
    for (const [key, rawItem] of Object.entries(coerced)) {
      if (rawItem === undefined) continue;
      const coercedItem = coerceScalar(valueMeta.inner, rawItem);
      // partialRecord（如 skeletalMotion.rotations）常被严格模型为未使用的骨头填 null / [] / ""。
      if (def.partial && (isOptionalPlaceholderPrimitive({ ...valueMeta, omittable: true }, coercedItem) || isTuplePlaceholder(valueMeta.inner, coercedItem))) {
        continue;
      }
      result[key] = sanitizeNode(def.valueType, coercedItem);
    }
    return result;
  }

  if (def.type === "union") {
    if (isPlainObject(coerced)) {
      const discriminated = matchDiscriminatedBranch(inner, coerced);
      if (discriminated) {
        const filtered: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(coerced)) {
          if (discriminated.siblingKeys.has(key) && isGenericPlaceholderValue(item)) continue;
          filtered[key] = item;
        }
        return sanitizeNode(discriminated.matched, filtered);
      }
      const objectOption = (def.options ?? []).find(option => getDef(unwrapField(option).inner).type === "object");
      if (objectOption) return sanitizeNode(objectOption, coerced);
    }
    if (Array.isArray(coerced)) {
      const arrayOption = (def.options ?? []).find(option => {
        const kind = getDef(unwrapField(option).inner).type;
        return kind === "array" || kind === "tuple";
      });
      if (arrayOption) return sanitizeNode(arrayOption, coerced);
    }
    return coerced;
  }

  return coerced;
}

// ACT: 严格 JSON Schema 模型（如 gpt-6.3-astra）调用工具时常为全部可选字段填入 null/""/[]/0 或空壳对象；
// 按 Zod Schema 递归清洗可选占位值，同时严格保留必填字段、显式 nullable 字段（如 updateModelParts.changes、setTime.moonPhase、waterLevels、editorWorld.lighting）与非空非法值。
export function sanitizeToolArgs<Schema extends z.ZodType>(schema: Schema, value: unknown): unknown {
  if (value === undefined || value === null) {
    const { inner } = unwrapField(schema);
    if (getDef(inner).type === "object") return {};
    return value;
  }
  return sanitizeNode(schema, value);
}

/** 为直接交给宿主 nodeTools.register 的 Zod Schema 叠加同款占位参数清洗，不改变导出的 JSON Schema 结构。 */
export function withSanitizedToolSchema<Schema extends z.ZodType>(schema: Schema, preprocess?: (value: unknown) => unknown) {
  return z.preprocess(value => sanitizeToolArgs(schema, preprocess ? preprocess(value) : value), schema);
}

// ACT: 工具参数不合规时给中文说明（字段路径+原因），不把zod的原始JSON抛给模型或显示给用户。
export function describeToolArgsError(name: string, error: z.ZodError) {
  const issues = error.issues.slice(0, 6).map(issue => {
    const path = issue.path.length ? issue.path.join(".") : "参数";
    switch (issue.code) {
      case "too_big": return issue.origin === "array" || issue.origin === "set" ? `${path}最多${issue.maximum}项` : issue.origin === "string" ? `${path}最多${issue.maximum}个字` : `${path}不能超过${issue.maximum}`;
      case "too_small": return issue.origin === "array" || issue.origin === "set" ? `${path}至少${issue.minimum}项` : issue.origin === "string" ? `${path}至少${issue.minimum}个字` : `${path}不能小于${issue.minimum}`;
      case "invalid_type": return `${path}应为${issue.expected}`;
      case "unrecognized_keys": return `${path}有不支持的字段：${issue.keys.join("、")}`;
      case "invalid_value": return `${path}只能取${issue.values.map(value => JSON.stringify(value)).join("/")}`;
      default: return `${path}：${issue.message}`;
    }
  });
  return `${name}参数不符合要求：${issues.join("；")}${error.issues.length > 6 ? "等" : ""}`;
}

export function parseToolArgs<Schema extends z.ZodType>(name: string, schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(sanitizeToolArgs(schema, value));
  if (result.success) return result.data;
  throw new Error(describeToolArgsError(name, result.error));
}
