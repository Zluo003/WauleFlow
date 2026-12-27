import { getCurrentScope, onScopeDispose } from "vue";
import { z } from "zod";
import { useNodeId, useVueFlow } from "@vue-flow/core";
import type { NodeToolInfo, NodeToolsContext } from "@wauleflow/tools-scaffold/runtime";

export { z };
export type { NodeToolCall, NodeToolInfo, NodeToolsContext } from "@wauleflow/tools-scaffold/runtime";

export interface NodeToolDefinition<Schema extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  parameters: Schema;
  execute(args: z.output<Schema>, context: { signal?: AbortSignal }): unknown | Promise<unknown>;
}

type RegisteredNodeTool = NodeToolInfo & Pick<NodeToolDefinition, "execute">;
type NodeToolsIndex = { nodes: Map<string, Map<string, RegisteredNodeTool>>; version: number };
type JsonSchemaNode = Record<string, unknown>;

const numericTextPattern = /^-?\d+(?:\.\d+)?$/;
// ACT: 严格/弱容错模型面对可选字符串/枚举/UUID 字段时，常填 "null"/"none"/"-" 或全零 UUID 表示留空。
const optionalPlaceholderTextPattern = /^(?:\/+|-+|none|null|nil|undefined|n\/a|na|empty|无|空|\(none\)|<none>)$/i;
const zeroUuid = "00000000-0000-0000-0000-000000000000";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function resolveSchemaRef(node: JsonSchemaNode, root: JsonSchemaNode, seen = new Set<string>()): JsonSchemaNode {
  const ref = typeof node.$ref === "string" ? node.$ref : undefined;
  if (!ref || seen.has(ref) || (!ref.startsWith("#/definitions/") && !ref.startsWith("#/$defs/"))) return node;
  seen.add(ref);
  const parts = ref.slice(2).split("/").map(part => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = root;
  for (const part of parts) {
    if (!isPlainObject(current) || !Object.hasOwn(current, part)) return node;
    current = current[part];
  }
  return isPlainObject(current) ? resolveSchemaRef(current, root, seen) : node;
}

function getBranches(node: JsonSchemaNode): JsonSchemaNode[] {
  const list = Array.isArray(node.oneOf) ? node.oneOf : Array.isArray(node.anyOf) ? node.anyOf : undefined;
  return list ? list.filter(isPlainObject) : [];
}

function hasSchemaType(node: JsonSchemaNode, type: string) {
  return node.type === type || (Array.isArray(node.type) && node.type.includes(type));
}

function acceptsSchemaType(rawNode: JsonSchemaNode, type: string, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  if (hasSchemaType(node, type)) return true;
  if (type === "string" && (typeof node.const === "string" || (Array.isArray(node.enum) && node.enum.some(item => typeof item === "string")))) return true;
  if ((type === "number" || type === "integer") && (typeof node.const === "number" || (Array.isArray(node.enum) && node.enum.some(item => typeof item === "number")))) return true;
  if (type === "boolean" && (typeof node.const === "boolean" || (Array.isArray(node.enum) && node.enum.some(item => typeof item === "boolean")))) return true;
  const branches = getBranches(node);
  return branches.some(branch => acceptsSchemaType(branch, type, root, depth + 1));
}

function isUuidSchema(rawNode: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  if (node.format === "uuid") return true;
  return getBranches(node).some(branch => isUuidSchema(branch, root, depth + 1));
}

function hasConstrainedString(rawNode: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  const branches = getBranches(node);
  if (branches.length) return branches.every(branch => hasConstrainedString(branch, root, depth + 1));
  if (!hasSchemaType(node, "string") && node.const === undefined && !Array.isArray(node.enum)) return true;
  return node.const !== undefined
    || Array.isArray(node.enum)
    || (typeof node.minLength === "number" && node.minLength > 0)
    || typeof node.pattern === "string"
    || typeof node.format === "string";
}

function matchesLiteralOrEnum(rawNode: JsonSchemaNode, value: unknown, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  if (node.const !== undefined) return node.const === value;
  if (Array.isArray(node.enum)) return node.enum.includes(value);
  return getBranches(node).some(branch => matchesLiteralOrEnum(branch, value, root, depth + 1));
}

function coerceScalarValue(rawNode: JsonSchemaNode, value: unknown, root: JsonSchemaNode): unknown {
  if (typeof value !== "string" || acceptsSchemaType(rawNode, "string", root)) return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  const acceptsNumber = acceptsSchemaType(rawNode, "number", root);
  const acceptsInteger = acceptsSchemaType(rawNode, "integer", root);
  if ((acceptsNumber || acceptsInteger) && numericTextPattern.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && (acceptsNumber || Number.isInteger(parsed))) return parsed;
  }
  if (acceptsSchemaType(rawNode, "boolean", root)) {
    const lowered = trimmed.toLowerCase();
    if (lowered === "true") return true;
    if (lowered === "false") return false;
  }
  if (trimmed.startsWith("{") && trimmed.endsWith("}") && acceptsSchemaType(rawNode, "object", root)) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainObject(parsed)) return parsed;
    } catch { /* 非法 JSON 原样交由校验报错 */ }
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]") && acceptsSchemaType(rawNode, "array", root)) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch { /* 非法 JSON 原样交由校验报错 */ }
  }
  return value;
}

function allowsNull(rawNode: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  if (hasSchemaType(node, "null") || node.const === null) return true;
  if (Array.isArray(node.enum) && node.enum.includes(null)) return true;
  const branches = getBranches(node);
  return branches.some(branch => allowsNull(branch, root, depth + 1));
}

function acceptsEmptyString(rawNode: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  const branches = getBranches(node);
  if (branches.length) return branches.some(branch => acceptsEmptyString(branch, root, depth + 1));
  if (node.const !== undefined) return node.const === "";
  if (Array.isArray(node.enum)) return node.enum.includes("");
  if (!hasSchemaType(node, "string")) return false;
  if (typeof node.minLength === "number" && node.minLength > 0) return false;
  if (typeof node.pattern === "string" || typeof node.format === "string") return false;
  return true;
}

function acceptsEmptyArray(rawNode: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  const branches = getBranches(node);
  if (branches.length) return branches.some(branch => acceptsEmptyArray(branch, root, depth + 1));
  if (!hasSchemaType(node, "array")) return false;
  if (typeof node.minItems === "number" && node.minItems > 0) return false;
  return true;
}

function acceptsZero(rawNode: JsonSchemaNode, root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 16) return false;
  const node = resolveSchemaRef(rawNode, root);
  const branches = getBranches(node);
  if (branches.length) return branches.some(branch => acceptsZero(branch, root, depth + 1));
  if (node.const !== undefined) return node.const === 0;
  if (Array.isArray(node.enum)) return node.enum.includes(0);
  if (!hasSchemaType(node, "number") && !hasSchemaType(node, "integer")) return false;
  if (typeof node.minimum === "number" && node.minimum > 0) return false;
  if (typeof node.exclusiveMinimum === "number" && node.exclusiveMinimum >= 0) return false;
  return true;
}

function isOptionalPlaceholderValue(node: JsonSchemaNode, value: unknown, root: JsonSchemaNode): boolean {
  if (value === undefined) return true;
  if (value === null) return !allowsNull(node, root);
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return !acceptsEmptyString(node, root);
    if (trimmed.toLowerCase() === zeroUuid && isUuidSchema(node, root)) return true;
    if (optionalPlaceholderTextPattern.test(trimmed) && hasConstrainedString(node, root) && !matchesLiteralOrEnum(node, trimmed, root)) return true;
    return false;
  }
  if (Array.isArray(value) && value.length === 0) return !acceptsEmptyArray(node, root);
  if (typeof value === "number" && value === 0) return !acceptsZero(node, root);
  if (typeof value === "boolean" && value === false) return !acceptsSchemaType(node, "boolean", root);
  if (isPlainObject(value) && Object.keys(value).length === 0) return !acceptsSchemaType(node, "object", root);
  return false;
}

function isGenericPlaceholder(value: unknown): boolean {
  if (value === undefined || value === null || value === 0 || value === false) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  if (Array.isArray(value) && value.length === 0) return true;
  if (isPlainObject(value) && Object.keys(value).length === 0) return true;
  return false;
}

function isPlaceholderObjectBranch(branch: JsonSchemaNode, raw: Record<string, unknown>, cleaned: Record<string, unknown>, root: JsonSchemaNode, depth: number): boolean {
  const node = resolveSchemaRef(branch, root);
  if (!hasSchemaType(node, "object")) return false;
  const props = isPlainObject(node.properties) ? node.properties as Record<string, unknown> : undefined;
  const rawKeys = Object.keys(raw);
  const cleanedKeys = Object.keys(cleaned);
  const requiredList = Array.isArray(node.required) ? node.required.filter((item): item is string => typeof item === "string") : [];
  if (rawKeys.length === 0) {
    return requiredList.length > 0 || (typeof node.minProperties === "number" && node.minProperties > 0);
  }
  if (!props || !rawKeys.every(key => Object.hasOwn(props, key))) return false;
  // 原对象带占位键、递归清洗后已完全为空 {}，视为未提供（显式传入 {} 且无 required 时由 rawKeys.length === 0 保留）。
  if (cleanedKeys.length === 0) return true;
  if (depth > 8) return false;
  let hasEmptyRequired = false;
  for (const key of requiredList) {
    const propSchema = props[key];
    if (!isPlainObject(propSchema)) return false;
    const rawVal = raw[key];
    if (isOptionalPlaceholderValue(propSchema, rawVal, root)
      || (Array.isArray(rawVal) && isPlaceholderArrayOrTuple(propSchema, rawVal, root, depth + 1))) {
      hasEmptyRequired = true;
      continue;
    }
    const resolvedProp = resolveSchemaRef(propSchema, root);
    if (isPlainObject(rawVal) && isPlaceholderObject(propSchema, rawVal, isPlainObject(cleaned[key]) ? cleaned[key] as Record<string, unknown> : {}, root, depth + 1)) {
      hasEmptyRequired = true;
      continue;
    }
    // 类似固定枚举/字面量字段不阻止空壳判定，但仍须存在至少一个空占位必填字段。
    if (resolvedProp.const !== undefined || Array.isArray(resolvedProp.enum)) continue;
    return false;
  }
  if (!hasEmptyRequired) return false;
  const requiredSet = new Set(requiredList);
  for (const key of cleanedKeys) {
    if (requiredSet.has(key)) continue;
    const propSchema = props[key];
    const cleanedVal = cleaned[key];
    if (isPlainObject(propSchema)) {
      const resolvedProp = resolveSchemaRef(propSchema, root);
      if (resolvedProp.default !== undefined && JSON.stringify(cleanedVal) === JSON.stringify(resolvedProp.default)) continue;
    }
    if (!isGenericPlaceholder(cleanedVal)) return false;
  }
  return true;
}

function isPlaceholderObject(rawNode: JsonSchemaNode, raw: Record<string, unknown>, cleaned: Record<string, unknown>, root: JsonSchemaNode, depth = 0): boolean {
  const node = resolveSchemaRef(rawNode, root);
  const branches = getBranches(node);
  if (branches.length) {
    const objectBranches = branches.map(branch => resolveSchemaRef(branch, root)).filter(branch => hasSchemaType(branch, "object"));
    return objectBranches.length > 0 && objectBranches.every(branch => isPlaceholderObjectBranch(branch, raw, cleaned, root, depth));
  }
  return isPlaceholderObjectBranch(node, raw, cleaned, root, depth);
}

function isPlaceholderArrayOrTuple(rawNode: JsonSchemaNode, value: unknown[], root: JsonSchemaNode, depth = 0): boolean {
  if (depth > 8) return false;
  const node = resolveSchemaRef(rawNode, root);
  const branches = getBranches(node);
  if (branches.length) {
    const arrayBranches = branches.map(branch => resolveSchemaRef(branch, root)).filter(branch => hasSchemaType(branch, "array"));
    return arrayBranches.length > 0 && arrayBranches.every(branch => isPlaceholderArrayOrTuple(branch, value, root, depth + 1));
  }
  if (!hasSchemaType(node, "array")) return false;
  if (value.length === 0) return typeof node.minItems === "number" && node.minItems > 0;
  const tupleItems = Array.isArray(node.prefixItems) ? node.prefixItems : Array.isArray(node.items) ? node.items : undefined;
  if (tupleItems) {
    if (!tupleItems.length) return false;
    return value.every((item, index) => {
      const itemSchema = tupleItems[index];
      if (!isPlainObject(itemSchema)) return item === null || item === undefined;
      return isOptionalPlaceholderValue(itemSchema, item, root);
    });
  }
  if (isPlainObject(node.items)) {
    const itemSchema = node.items as JsonSchemaNode;
    return value.every(item => isOptionalPlaceholderValue(itemSchema, item, root));
  }
  return false;
}

function sanitizeSchemaValue(rawNode: JsonSchemaNode, value: unknown, root: JsonSchemaNode, depth = 0): unknown {
  if (depth > 24) return value;
  const node = resolveSchemaRef(rawNode, root);
  value = coerceScalarValue(node, value, root);
  const branches = getBranches(node);
  if (branches.length) {
    if (isPlainObject(value)) {
      const objectBranches = branches.map(branch => resolveSchemaRef(branch, root)).filter(branch => hasSchemaType(branch, "object") && isPlainObject(branch.properties));
      const matched = objectBranches.filter(branch => {
        const props = branch.properties as Record<string, unknown>;
        const discriminators = Object.entries(props).filter(([, prop]) => isPlainObject(prop) && resolveSchemaRef(prop, root).const !== undefined);
        return discriminators.length > 0 && discriminators.every(([key, prop]) => value[key] === resolveSchemaRef(prop as JsonSchemaNode, root).const);
      });
      if (matched.length === 1) {
        const target = matched[0]!;
        const targetProps = target.properties as Record<string, unknown>;
        const siblingKeys = new Set<string>();
        for (const branch of objectBranches) {
          for (const key of Object.keys(branch.properties as Record<string, unknown>)) {
            if (!Object.hasOwn(targetProps, key)) siblingKeys.add(key);
          }
        }
        const filtered: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) {
          if (siblingKeys.has(key) && isGenericPlaceholder(item)) continue;
          filtered[key] = item;
        }
        return sanitizeSchemaValue(target, filtered, root, depth + 1);
      }
      if (objectBranches.length === 1) return sanitizeSchemaValue(objectBranches[0]!, value, root, depth + 1);
    } else if (Array.isArray(value)) {
      const arrayBranches = branches.map(branch => resolveSchemaRef(branch, root)).filter(branch => hasSchemaType(branch, "array"));
      if (arrayBranches.length === 1) return sanitizeSchemaValue(arrayBranches[0]!, value, root, depth + 1);
    }
    return value;
  }

  if (hasSchemaType(node, "object") && isPlainObject(value)) {
    const props = isPlainObject(node.properties) ? node.properties as Record<string, unknown> : undefined;
    const additional = isPlainObject(node.additionalProperties) ? node.additionalProperties as JsonSchemaNode : undefined;
    const requiredSet = new Set(Array.isArray(node.required) ? node.required.filter((item): item is string => typeof item === "string") : []);
    const result: Record<string, unknown> = {};
    for (const [key, rawItem] of Object.entries(value)) {
      if (rawItem === undefined) continue;
      if (props && Object.hasOwn(props, key) && isPlainObject(props[key])) {
        const propSchema = props[key] as JsonSchemaNode;
        const optional = !requiredSet.has(key);
        const coercedItem = coerceScalarValue(propSchema, rawItem, root);
        if (optional && isOptionalPlaceholderValue(propSchema, coercedItem, root)) continue;
        const cleaned = sanitizeSchemaValue(propSchema, coercedItem, root, depth + 1);
        if (optional) {
          if (cleaned === undefined) continue;
          if (Array.isArray(cleaned) && isPlaceholderArrayOrTuple(propSchema, cleaned, root, 0)) continue;
          if (isPlainObject(coercedItem) && isPlainObject(cleaned) && isPlaceholderObject(propSchema, coercedItem, cleaned, root, 0)) continue;
        }
        result[key] = cleaned;
      } else if (additional && (!props || !Object.keys(props).length)) {
        if (rawItem === null && !allowsNull(additional, root)) continue;
        result[key] = sanitizeSchemaValue(additional, rawItem, root, depth + 1);
      } else {
        // 保留未声明字段，让 strictObject 准确报 unrecognized_keys。
        result[key] = rawItem;
      }
    }
    return result;
  }

  if (hasSchemaType(node, "array") && Array.isArray(value)) {
    const tupleItems = Array.isArray(node.prefixItems) ? node.prefixItems : Array.isArray(node.items) ? node.items : undefined;
    if (tupleItems) {
      return value.map((item, index) => isPlainObject(tupleItems[index]) ? sanitizeSchemaValue(tupleItems[index] as JsonSchemaNode, item, root, depth + 1) : item);
    }
    if (isPlainObject(node.items)) {
      const itemSchema = node.items as JsonSchemaNode;
      return value.map(item => sanitizeSchemaValue(itemSchema, item, root, depth + 1));
    }
  }

  return value;
}

// ACT: 严格 JSON Schema 模型会为全部可选字段填入 null/""/[]/0/"null" 等占位值或字符串化标量；按 draft-07 JSON Schema 递归清洗与安全强转，
// 严格保留必填字段、显式 nullable 字段、允许 0/[]/"" 的合法值以及拼错的未知键，同时兼容未重编的旧 UMD 节点。
export function sanitizeNodeToolArgs(schema: Record<string, unknown> | undefined, args: unknown): unknown {
  if (!schema || !isPlainObject(schema)) return args;
  const root = resolveSchemaRef(schema, schema);
  if (args === undefined || args === null || (typeof args === "string" && !args.trim())) {
    return hasSchemaType(root, "object") ? {} : args;
  }
  return sanitizeSchemaValue(schema, args, schema, 0);
}

// 共享 Vue Flow 实例上的注册表供各 UMD 访问，不进入画布 JSON。
const nodeToolsKey = Symbol.for("wauleflow.nodeTools");
const nodeToolsIndexKey = Symbol.for("wauleflow.nodeToolsIndex");

function getRegistry(flow: ReturnType<typeof useVueFlow>) {
  const host = flow as typeof flow & {
    [nodeToolsKey]?: Map<string, RegisteredNodeTool>;
    [nodeToolsIndexKey]?: NodeToolsIndex;
  };
  if (!host[nodeToolsKey]) Object.defineProperty(host, nodeToolsKey, { value: new Map<string, RegisteredNodeTool>() });
  const registry = host[nodeToolsKey]!;
  if (!host[nodeToolsIndexKey]) {
    const index: NodeToolsIndex = { nodes: new Map(), version: 0 };
    const add = (entry: RegisteredNodeTool) => {
      let node = index.nodes.get(entry.nodeId);
      if (!node) index.nodes.set(entry.nodeId, node = new Map());
      node.set(entry.name, entry);
    };
    const remove = (entry: RegisteredNodeTool) => {
      const node = index.nodes.get(entry.nodeId);
      if (node?.get(entry.name) !== entry) return;
      node.delete(entry.name);
      if (!node.size) index.nodes.delete(entry.nodeId);
    };
    for (const entry of registry.values()) add(entry);
    // ACT: 旧 UMD 仍写原 Map；在共享 Map 上同步索引，避免每次读取扫描全部节点函数。
    Object.defineProperties(registry, {
      set: { value(this: Map<string, RegisteredNodeTool>, key: string, entry: RegisteredNodeTool) {
        const previous = this.get(key);
        Map.prototype.set.call(this, key, entry);
        if (this === registry && previous !== entry) {
          if (previous) remove(previous);
          add(entry);
          index.version++;
        }
        return this;
      } },
      delete: { value(this: Map<string, RegisteredNodeTool>, key: string) {
        const entry = this.get(key);
        const deleted = Map.prototype.delete.call(this, key);
        if (this === registry && deleted) {
          remove(entry!);
          index.version++;
        }
        return deleted;
      } },
      clear: { value(this: Map<string, RegisteredNodeTool>) {
        const size = this.size;
        Map.prototype.clear.call(this);
        if (this === registry && size) {
          index.nodes.clear();
          index.version++;
        }
      } },
    });
    Object.defineProperty(host, nodeToolsIndexKey, { value: index });
  }
  return { registry, index: host[nodeToolsIndexKey]! };
}

export const nodeTools = {
  register<Schema extends z.ZodType>(definition: NodeToolDefinition<Schema>) {
    if (!getCurrentScope()) throw new Error("请在节点 setup 中注册 nodeTools");
    const nodeId = useNodeId();
    if (!nodeId) throw new Error("当前组件不属于画布节点");
    if (!/^[a-z][a-zA-Z0-9]{0,63}$/.test(definition.name)) throw new Error("节点函数名必须使用小驼峰，最多 64 个字符");
    const parameters = z.toJSONSchema(definition.parameters, { io: "input", target: "draft-07" });
    if (!definition.description.trim() || parameters.type !== "object" || typeof definition.execute !== "function") {
      throw new Error("节点函数需要描述、Zod 对象参数和 execute 方法");
    }
    const { registry } = getRegistry(useVueFlow());
    const name = `node:${definition.name}` as const;
    const key = `${nodeId}:${name}`;
    const entry: RegisteredNodeTool = {
      nodeId, name, description: definition.description.trim(),
      parameters,
      async execute(args, context) {
        const sanitized = sanitizeNodeToolArgs(parameters as Record<string, unknown>, args);
        const parsed = await definition.parameters.safeParseAsync(sanitized);
        if (!parsed.success) {
          throw new Error(`节点函数 ${name} 参数校验失败，未执行。请按以下 parameters 修正 args；需要其他操作时，用 getNodeTools 查询此节点的函数后分别调用，不要原样重试。${JSON.stringify({
            nodeId, name, description: entry.description, parameters, issues: parsed.error.issues,
          })}`);
        }
        context.signal?.throwIfAborted();
        return definition.execute(parsed.data, context);
      },
    };
    registry.set(key, entry);
    const unregister = () => { if (registry.get(key) === entry) registry.delete(key); };
    onScopeDispose(unregister);
    return unregister;
  },
};

// 在画布 setup 中创建，按需读取当前节点函数，不复制全量注册表；不在画布组件内时传入对应的 Vue Flow 实例。
export function useNodeToolsContext(flow = useVueFlow()) {
  const { registry, index } = getRegistry(flow);
  function* list(nodeIds: string[], names?: string[]): IterableIterator<NodeToolInfo> {
    const nameSet = names ? new Set(names) : undefined;
    for (const nodeId of new Set(nodeIds)) {
      const node = flow.findNode(nodeId);
      if (!node) continue;
      for (const entry of index.nodes.get(nodeId)?.values() ?? []) {
        if (nameSet && !nameSet.has(entry.name)) continue;
        const { execute: _execute, ...info } = entry;
        yield { ...info, nodeLabel: String(node.data.label ?? node.label ?? nodeId) };
      }
    }
  }
  return (): NodeToolsContext => ({
    get tools() { return [...list([...index.nodes.keys()])]; },
    get version() { return index.version; },
    list,
    async call({ nodeId, name, args }, signal) {
      const timeout = AbortSignal.timeout(120000);
      const callSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      callSignal.throwIfAborted();
      const key = `${nodeId}:${name}`;
      const entry = registry.get(key);
      if (!entry) throw new Error(`节点未注册函数 ${name}，请先通过 getNodeTools 查询可用节点函数`);
      if (!flow.findNode(nodeId)) throw new Error("节点函数已卸载或不属于本轮画布");
      let cancel: () => void = () => {};
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => {
            callSignal.throwIfAborted();
            if (registry.get(key) !== entry || !flow.findNode(nodeId)) throw new Error("节点函数已卸载或不属于本轮画布");
            const sanitizedArgs = sanitizeNodeToolArgs(entry.parameters as Record<string, unknown>, args);
            return entry.execute(sanitizedArgs as Record<string, unknown>, { signal: callSignal });
          }),
          new Promise<never>((_resolve, reject) => {
            cancel = () => reject(callSignal.reason);
            callSignal.addEventListener("abort", cancel, { once: true });
          }),
        ]);
        callSignal.throwIfAborted();
        return result ?? null;
      } finally {
        callSignal.removeEventListener("abort", cancel);
      }
    },
  });
}
