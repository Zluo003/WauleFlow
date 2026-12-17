import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

type JsonSchema = {
  type?: string | string[];
  $ref?: string;
  $defs?: Record<string, unknown>;
  definitions?: Record<string, unknown>;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema | JsonSchema[];
  prefixItems?: JsonSchema[];
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  pattern?: string;
  format?: string;
  minItems?: number;
  minimum?: number;
  exclusiveMinimum?: number | boolean;
  minProperties?: number;
  nullable?: boolean;
};

type JsonValueType = "string" | "number" | "array" | "object" | "boolean" | "null";
type PlaceholderKind = "string" | "array" | "number" | "object";
type PlaceholderDecision = "accept" | "drop" | "mismatch";

type ObjectRule = {
  properties: Map<string, JsonSchema[]>;
  required: Set<string>;
  additionalProperties: (boolean | JsonSchema)[];
};

type ResolvedSchema =
  | { status: "ok"; schema: JsonSchema; visited: Set<string> }
  | { status: "cycle" }
  | { status: "unresolved" };

const maxDepth = 64;
const maxEnvelopeUnwrapDepth = 3;
const envelopeNameKeys = ["name", "tool", "toolName", "tool_name"] as const;
const envelopePayloadKeys = ["parameters", "arguments", "args", "input", "params"] as const;
const envelopeTypeValues = new Set(["function", "tool", "tool_call", "toolCall"]);
const wrappedPrepareArguments = new WeakSet<NonNullable<ToolDefinition["prepareArguments"]>>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSchemaObject(value: unknown): value is JsonSchema {
  return isPlainObject(value);
}

function getJsonValueType(value: unknown): JsonValueType | undefined {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "object") return "object";
  return undefined;
}

function normalizeSchemaType(type: string): JsonValueType | undefined {
  if (type === "integer" || type === "number") return "number";
  if (type === "string" || type === "array" || type === "object" || type === "boolean" || type === "null") return type;
  return undefined;
}

function resolvePointer(root: JsonSchema, pointer: string): JsonSchema | undefined {
  if (pointer === "#") return root;
  if (!pointer.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const segment of pointer.slice(2).split("/")) {
    if (!isPlainObject(current)) return undefined;
    const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!(key in current)) return undefined;
    current = current[key];
  }
  return isSchemaObject(current) ? current : undefined;
}

function mergeResolvedSchema(target: JsonSchema, overlay: JsonSchema): JsonSchema {
  const { $ref: _ignoredRef, ...rest } = overlay;
  if (Object.keys(rest).length === 0) return target;
  const merged: JsonSchema = { ...target, ...rest };
  if (target.required && rest.required) merged.required = [...new Set([...target.required, ...rest.required])];
  if (target.properties && rest.properties) merged.properties = { ...target.properties, ...rest.properties };
  if (target.allOf && rest.allOf) merged.allOf = [...target.allOf, ...rest.allOf];
  return merged;
}

function resolveSchema(schema: unknown, root: JsonSchema, visited: Set<string>): ResolvedSchema {
  if (!isSchemaObject(schema)) return { status: "unresolved" };
  if (typeof schema.$ref !== "string") return { status: "ok", schema, visited };
  if (visited.has(schema.$ref)) return { status: "cycle" };
  const target = resolvePointer(root, schema.$ref);
  if (!target) return { status: "unresolved" };
  const nextVisited = new Set(visited);
  nextVisited.add(schema.$ref);
  const resolved = resolveSchema(target, root, nextVisited);
  if (resolved.status !== "ok") return resolved;
  return { status: "ok", schema: mergeResolvedSchema(resolved.schema, schema), visited: resolved.visited };
}

function getLocalAllowedTypes(schema: JsonSchema): Set<JsonValueType> | undefined {
  const types = new Set<JsonValueType>();
  if (typeof schema.type === "string") {
    const normalized = normalizeSchemaType(schema.type);
    if (normalized) types.add(normalized);
  } else if (Array.isArray(schema.type)) {
    for (const entry of schema.type) {
      if (typeof entry !== "string") continue;
      const normalized = normalizeSchemaType(entry);
      if (normalized) types.add(normalized);
    }
  } else if ("const" in schema) {
    const valueType = getJsonValueType(schema.const);
    if (valueType) types.add(valueType);
  } else if (Array.isArray(schema.enum)) {
    for (const entry of schema.enum) {
      const valueType = getJsonValueType(entry);
      if (valueType) types.add(valueType);
    }
  } else {
    if (
      schema.properties !== undefined || schema.required !== undefined
      || schema.minProperties !== undefined || schema.additionalProperties !== undefined
    ) types.add("object");
    if (schema.items !== undefined || schema.prefixItems !== undefined || schema.minItems !== undefined) types.add("array");
    if (schema.minLength !== undefined || schema.pattern !== undefined || schema.format !== undefined) types.add("string");
    if (schema.minimum !== undefined || schema.exclusiveMinimum !== undefined) types.add("number");
  }
  if (types.size === 0) return undefined;
  if (schema.nullable === true) types.add("null");
  return types;
}

function hasLocalConstraints(schema: JsonSchema): boolean {
  return (
    schema.type !== undefined
    || schema.nullable === true
    || "const" in schema
    || Array.isArray(schema.enum)
    || schema.minLength !== undefined
    || schema.pattern !== undefined
    || schema.format !== undefined
    || schema.minItems !== undefined
    || schema.minimum !== undefined
    || schema.exclusiveMinimum !== undefined
    || schema.properties !== undefined
    || schema.required !== undefined
    || schema.minProperties !== undefined
    || schema.additionalProperties !== undefined
    || schema.items !== undefined
    || schema.prefixItems !== undefined
  );
}

function matchesPattern(pattern: string, value: string): boolean | undefined {
  try {
    return new RegExp(pattern).test(value);
  } catch {
    return undefined;
  }
}

function allowsType(type: JsonValueType, schema: JsonSchema, root: JsonSchema, visited: Set<string>): boolean {
  const resolved = resolveSchema(schema, root, visited);
  if (resolved.status === "cycle") return false;
  if (resolved.status === "unresolved") return true;
  const current = resolved.schema;
  const nextVisited = resolved.visited;
  if (type === "null" && current.nullable === true) return true;

  const checks: boolean[] = [];
  if (Array.isArray(current.anyOf) && current.anyOf.length > 0) {
    checks.push(current.anyOf.some(branch => allowsType(type, branch, root, nextVisited)));
  }
  if (Array.isArray(current.oneOf) && current.oneOf.length > 0) {
    checks.push(current.oneOf.some(branch => allowsType(type, branch, root, nextVisited)));
  }
  if (Array.isArray(current.allOf) && current.allOf.length > 0) {
    checks.push(current.allOf.every(branch => allowsType(type, branch, root, nextVisited)));
  }

  if (hasLocalConstraints(current) || checks.length === 0) {
    if ("const" in current) checks.push(getJsonValueType(current.const) === type);
    else if (Array.isArray(current.enum)) checks.push(current.enum.some(entry => getJsonValueType(entry) === type));
    else {
      const allowedTypes = getLocalAllowedTypes(current);
      checks.push(allowedTypes === undefined || allowedTypes.has(type));
    }
  }
  return checks.every(Boolean);
}

function allowsNull(schema: JsonSchema, root: JsonSchema, visited: Set<string>): boolean {
  return allowsType("null", schema, root, visited);
}

function classifyLocalPlaceholder(value: unknown, kind: PlaceholderKind, schema: JsonSchema): PlaceholderDecision {
  const allowedTypes = getLocalAllowedTypes(schema);
  if (allowedTypes !== undefined && !allowedTypes.has(kind)) return "mismatch";

  if (kind === "string" && typeof value === "string") {
    if ("const" in schema) return schema.const === value ? "accept" : "drop";
    if (Array.isArray(schema.enum)) return schema.enum.includes(value) ? "accept" : "drop";
    if (typeof schema.minLength === "number" && schema.minLength >= 1 && value.length < schema.minLength) return "drop";
    if (typeof schema.pattern === "string") {
      const matched = matchesPattern(schema.pattern, value);
      if (matched === false) return "drop";
    }
    if (typeof schema.format === "string" && schema.format.length > 0) return "drop";
    return "accept";
  }

  if (kind === "array") {
    if (typeof schema.minItems === "number" && schema.minItems >= 1) return "drop";
    return "accept";
  }

  if (kind === "number") {
    if ("const" in schema) return schema.const === 0 ? "accept" : "drop";
    if (Array.isArray(schema.enum)) return schema.enum.includes(0) ? "accept" : "drop";
    if (typeof schema.minimum === "number" && schema.minimum > 0) return "drop";
    if (typeof schema.exclusiveMinimum === "number" && schema.exclusiveMinimum >= 0) return "drop";
    if (schema.exclusiveMinimum === true && typeof schema.minimum === "number" && schema.minimum >= 0) return "drop";
    return "accept";
  }

  if (kind === "object") {
    if (Array.isArray(schema.required) && schema.required.length > 0) return "drop";
    if (typeof schema.minProperties === "number" && schema.minProperties >= 1) return "drop";
    return "accept";
  }

  return "accept";
}

function combineUnionDecisions(decisions: PlaceholderDecision[]): PlaceholderDecision {
  if (decisions.includes("accept")) return "accept";
  if (decisions.includes("drop")) return "drop";
  return "mismatch";
}

function combineIntersectionDecisions(decisions: PlaceholderDecision[]): PlaceholderDecision {
  if (decisions.includes("mismatch")) return "mismatch";
  if (decisions.includes("drop")) return "drop";
  return "accept";
}

function classifyPlaceholder(value: unknown, kind: PlaceholderKind, schema: JsonSchema, root: JsonSchema, visited: Set<string>): PlaceholderDecision {
  const resolved = resolveSchema(schema, root, visited);
  if (resolved.status === "cycle") return "mismatch";
  if (resolved.status === "unresolved") return "accept";
  const current = resolved.schema;
  const nextVisited = resolved.visited;

  const decisions: PlaceholderDecision[] = [];
  if (Array.isArray(current.anyOf) && current.anyOf.length > 0) {
    decisions.push(combineUnionDecisions(current.anyOf.map(branch => classifyPlaceholder(value, kind, branch, root, nextVisited))));
  }
  if (Array.isArray(current.oneOf) && current.oneOf.length > 0) {
    decisions.push(combineUnionDecisions(current.oneOf.map(branch => classifyPlaceholder(value, kind, branch, root, nextVisited))));
  }
  if (Array.isArray(current.allOf) && current.allOf.length > 0) {
    decisions.push(combineIntersectionDecisions(current.allOf.map(branch => classifyPlaceholder(value, kind, branch, root, nextVisited))));
  }
  if (hasLocalConstraints(current) || decisions.length === 0) {
    decisions.push(classifyLocalPlaceholder(value, kind, current));
  }
  return combineIntersectionDecisions(decisions);
}

function getPlaceholderKind(value: unknown): PlaceholderKind | undefined {
  if (typeof value === "string" && value.trim() === "") return "string";
  if (Array.isArray(value) && value.length === 0) return "array";
  if (value === 0) return "number";
  if (isPlainObject(value) && Object.keys(value).length === 0) return "object";
  return undefined;
}

function combineSchemas(schemas: JsonSchema[]): JsonSchema {
  return schemas.length === 1 ? schemas[0]! : { allOf: schemas };
}

function mergeObjectRules(rules: ObjectRule[]): ObjectRule {
  const properties = new Map<string, JsonSchema[]>();
  const required = new Set<string>();
  const additionalProperties: (boolean | JsonSchema)[] = [];
  for (const rule of rules) {
    for (const key of rule.required) required.add(key);
    for (const [key, list] of rule.properties) {
      const existing = properties.get(key);
      if (existing) existing.push(...list);
      else properties.set(key, [...list]);
    }
    additionalProperties.push(...rule.additionalProperties);
  }
  return { properties, required, additionalProperties };
}

function buildLocalObjectRule(schema: JsonSchema): ObjectRule | undefined {
  const allowedTypes = getLocalAllowedTypes(schema);
  if (allowedTypes !== undefined && !allowedTypes.has("object")) return undefined;
  const properties = new Map<string, JsonSchema[]>();
  if (isPlainObject(schema.properties)) {
    for (const [key, propertySchema] of Object.entries(schema.properties)) {
      if (isSchemaObject(propertySchema)) properties.set(key, [propertySchema]);
    }
  }
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === "string") : []);
  const additionalProperties: (boolean | JsonSchema)[] = schema.additionalProperties !== undefined ? [schema.additionalProperties] : [];
  return { properties, required, additionalProperties };
}

function collectObjectRules(schema: JsonSchema, root: JsonSchema, visited: Set<string>): ObjectRule[] {
  const resolved = resolveSchema(schema, root, visited);
  if (resolved.status !== "ok") return [];
  const current = resolved.schema;
  const nextVisited = resolved.visited;

  const localRule = buildLocalObjectRule(current);
  if (hasLocalConstraints(current) && !localRule) return [];

  let candidates: ObjectRule[] = localRule ? [localRule] : [{ properties: new Map(), required: new Set(), additionalProperties: [] }];

  const intersectWith = (branchSets: ObjectRule[]) => {
    if (branchSets.length === 0) {
      candidates = [];
      return;
    }
    const next: ObjectRule[] = [];
    for (const base of candidates) {
      for (const branch of branchSets) next.push(mergeObjectRules([base, branch]));
    }
    candidates = next;
  };

  if (Array.isArray(current.allOf) && current.allOf.length > 0) {
    for (const branch of current.allOf) intersectWith(collectObjectRules(branch, root, nextVisited));
  }
  if (Array.isArray(current.anyOf) && current.anyOf.length > 0) {
    intersectWith(current.anyOf.flatMap(branch => collectObjectRules(branch, root, nextVisited)));
  }
  if (Array.isArray(current.oneOf) && current.oneOf.length > 0) {
    intersectWith(current.oneOf.flatMap(branch => collectObjectRules(branch, root, nextVisited)));
  }
  return candidates;
}

function matchesLiteralConstraints(value: unknown, schemas: JsonSchema[], root: JsonSchema): "match" | "conflict" | "none" {
  let matched = false;
  for (const raw of schemas) {
    const resolved = resolveSchema(raw, root, new Set());
    if (resolved.status !== "ok") continue;
    const current = resolved.schema;
    if ("const" in current) {
      if (value !== current.const) return "conflict";
      matched = true;
    } else if (Array.isArray(current.enum)) {
      if (!current.enum.includes(value)) return "conflict";
      matched = true;
    }
  }
  return matched ? "match" : "none";
}

function selectObjectRules(value: Record<string, unknown>, rules: ObjectRule[], root: JsonSchema): ObjectRule[] {
  if (rules.length <= 1) return rules;

  const scored = rules.map(rule => {
    let literalMatches = 0;
    let literalConflict = false;
    for (const [key, propertySchemas] of rule.properties) {
      if (!(key in value)) continue;
      const propertyValue = value[key];
      const status = matchesLiteralConstraints(propertyValue, propertySchemas, root);
      if (status === "match") {
        literalMatches++;
        continue;
      }
      if (status === "conflict") {
        const isOptionalEmpty = !rule.required.has(key) && (propertyValue === null || getPlaceholderKind(propertyValue) !== undefined);
        if (!isOptionalEmpty) {
          literalConflict = true;
          break;
        }
      }
    }
    const allRequiredPresent = [...rule.required].every(key => key in value);
    const hasExtraKeyConflict = rule.additionalProperties.includes(false) && Object.keys(value).some(key => !rule.properties.has(key));
    return { rule, literalConflict, literalMatches, allRequiredPresent, hasExtraKeyConflict };
  });

  const nonConflicting = scored.filter(item => !item.literalConflict);
  if (nonConflicting.length === 0) return [];
  if (nonConflicting.length === 1) return [nonConflicting[0]!.rule];

  const maxLiteralMatches = Math.max(...nonConflicting.map(item => item.literalMatches));
  const bestLiteral = maxLiteralMatches > 0 ? nonConflicting.filter(item => item.literalMatches === maxLiteralMatches) : nonConflicting;
  if (bestLiteral.length === 1) return [bestLiteral[0]!.rule];

  const exactRequired = bestLiteral.filter(item => item.allRequiredPresent && !item.hasExtraKeyConflict);
  if (exactRequired.length === 1) return [exactRequired[0]!.rule];

  const requiredMatched = bestLiteral.filter(item => item.allRequiredPresent);
  if (requiredMatched.length === 1) return [requiredMatched[0]!.rule];

  return bestLiteral.map(item => item.rule);
}

function collectArraySchemas(schema: JsonSchema, root: JsonSchema, visited: Set<string>): JsonSchema[] {
  const resolved = resolveSchema(schema, root, visited);
  if (resolved.status !== "ok") return [];
  const current = resolved.schema;
  const nextVisited = resolved.visited;

  const allowedTypes = getLocalAllowedTypes(current);
  if (allowedTypes !== undefined && !allowedTypes.has("array")) return [];

  if (Array.isArray(current.anyOf) && current.anyOf.length > 0) {
    return current.anyOf.flatMap(branch => collectArraySchemas(branch, root, nextVisited));
  }
  if (Array.isArray(current.oneOf) && current.oneOf.length > 0) {
    return current.oneOf.flatMap(branch => collectArraySchemas(branch, root, nextVisited));
  }
  if (Array.isArray(current.allOf) && current.allOf.length > 0) {
    const nested = current.allOf.flatMap(branch => collectArraySchemas(branch, root, nextVisited));
    if (current.items !== undefined || current.prefixItems !== undefined) nested.push(current);
    return nested;
  }
  return current.items !== undefined || current.prefixItems !== undefined ? [current] : [];
}

function getArrayItemSchema(arraySchema: JsonSchema, index: number): JsonSchema | undefined {
  if (Array.isArray(arraySchema.prefixItems)) {
    if (index < arraySchema.prefixItems.length) return arraySchema.prefixItems[index];
    if (isSchemaObject(arraySchema.items)) return arraySchema.items;
    return undefined;
  }
  if (Array.isArray(arraySchema.items)) return arraySchema.items[index];
  if (isSchemaObject(arraySchema.items)) return arraySchema.items;
  return undefined;
}

function isCompanionPlaceholder(value: unknown, schema: JsonSchema, root: JsonSchema, depth: number): boolean {
  if (depth > maxDepth) return false;
  if (shouldDropOptionalValue(value, schema, root, depth)) return true;
  if (value === null) return true;
  if (typeof value === "string" && value.trim() === "") return allowsType("string", schema, root, new Set());
  if (value === 0) return allowsType("number", schema, root, new Set());
  if (value === false) return allowsType("boolean", schema, root, new Set());
  if (Array.isArray(value)) {
    if (!allowsType("array", schema, root, new Set())) return false;
    if (value.length === 0) return true;
    const arraySchemas = collectArraySchemas(schema, root, new Set());
    if (arraySchemas.length === 0) return false;
    return arraySchemas.every(arraySchema => value.every((item, index) => {
      const itemSchema = getArrayItemSchema(arraySchema, index);
      return !!itemSchema && isCompanionPlaceholder(item, itemSchema, root, depth + 1);
    }));
  }
  if (isPlainObject(value)) {
    if (!allowsType("object", schema, root, new Set())) return false;
    const entries = Object.entries(value);
    if (entries.length === 0) return true;
    const rules = selectObjectRules(value, collectObjectRules(schema, root, new Set()), root);
    if (rules.length === 0) return false;
    return rules.every(rule => entries.every(([key, propertyValue]) => {
      const propertySchemas = rule.properties.get(key);
      if (!propertySchemas || propertySchemas.length === 0) return false;
      return isCompanionPlaceholder(propertyValue, combineSchemas(propertySchemas), root, depth + 1);
    }));
  }
  return false;
}

function classifyNonEmptyArrayPlaceholder(value: unknown[], schema: JsonSchema, root: JsonSchema, visited: Set<string>, depth: number): PlaceholderDecision {
  if (depth > maxDepth) return "accept";
  const resolved = resolveSchema(schema, root, visited);
  if (resolved.status === "cycle") return "mismatch";
  if (resolved.status === "unresolved") return "accept";
  const current = resolved.schema;
  const nextVisited = resolved.visited;

  const decisions: PlaceholderDecision[] = [];
  if (Array.isArray(current.anyOf) && current.anyOf.length > 0) {
    decisions.push(combineUnionDecisions(current.anyOf.map(branch => classifyNonEmptyArrayPlaceholder(value, branch, root, nextVisited, depth))));
  }
  if (Array.isArray(current.oneOf) && current.oneOf.length > 0) {
    decisions.push(combineUnionDecisions(current.oneOf.map(branch => classifyNonEmptyArrayPlaceholder(value, branch, root, nextVisited, depth))));
  }
  if (Array.isArray(current.allOf) && current.allOf.length > 0) {
    decisions.push(combineIntersectionDecisions(current.allOf.map(branch => classifyNonEmptyArrayPlaceholder(value, branch, root, nextVisited, depth))));
  }
  if (hasLocalConstraints(current) || decisions.length === 0) {
    const allowedTypes = getLocalAllowedTypes(current);
    if (allowedTypes !== undefined && !allowedTypes.has("array")) {
      decisions.push("mismatch");
    } else if (current.items === undefined && current.prefixItems === undefined) {
      decisions.push("accept");
    } else {
      const allInvalidPlaceholders = value.every((item, index) => {
        const itemSchema = getArrayItemSchema(current, index);
        return !!itemSchema && shouldDropOptionalValue(item, itemSchema, root, depth + 1);
      });
      decisions.push(allInvalidPlaceholders ? "drop" : "accept");
    }
  }
  return combineIntersectionDecisions(decisions);
}

function classifyObjectRulePlaceholder(value: Record<string, unknown>, rule: ObjectRule, root: JsonSchema, depth: number): "accept" | "drop" {
  const entries = Object.entries(value);
  if (entries.length === 0 || rule.properties.size === 0) return "accept";
  let hasInvalidRequired = false;
  for (const [key, propertyValue] of entries) {
    const propertySchemas = rule.properties.get(key);
    if (!propertySchemas || propertySchemas.length === 0) return "accept";
    const propertySchema = combineSchemas(propertySchemas);
    if (shouldDropOptionalValue(propertyValue, propertySchema, root, depth + 1)) {
      if (rule.required.has(key)) hasInvalidRequired = true;
      continue;
    }
    if (!isCompanionPlaceholder(propertyValue, propertySchema, root, depth + 1)) return "accept";
  }
  return hasInvalidRequired ? "drop" : "accept";
}

function classifyNonEmptyObjectPlaceholder(value: Record<string, unknown>, schema: JsonSchema, root: JsonSchema, depth: number): PlaceholderDecision {
  if (depth > maxDepth) return "accept";
  const allRules = collectObjectRules(schema, root, new Set());
  if (allRules.length === 0) return "mismatch";
  const rules = selectObjectRules(value, allRules, root);
  if (rules.length === 0) return "accept";
  return combineUnionDecisions(rules.map(rule => classifyObjectRulePlaceholder(value, rule, root, depth)));
}

function shouldDropOptionalValue(value: unknown, schema: JsonSchema, root: JsonSchema, depth = 0): boolean {
  if (depth > maxDepth) return false;
  if (value === null) return !allowsNull(schema, root, new Set());
  const kind = getPlaceholderKind(value);
  if (kind) return classifyPlaceholder(value, kind, schema, root, new Set()) === "drop";
  if (Array.isArray(value) && value.length > 0) {
    return classifyNonEmptyArrayPlaceholder(value, schema, root, new Set(), depth) === "drop";
  }
  if (isPlainObject(value) && Object.keys(value).length > 0) {
    return classifyNonEmptyObjectPlaceholder(value, schema, root, depth) === "drop";
  }
  return false;
}

function becameEmptyKnownObject(rawValue: unknown, sanitizedValue: unknown, schema: JsonSchema, root: JsonSchema): boolean {
  if (!isPlainObject(rawValue) || !isPlainObject(sanitizedValue)) return false;
  const rawKeys = Object.keys(rawValue);
  if (rawKeys.length === 0 || Object.keys(sanitizedValue).length !== 0) return false;
  const rules = selectObjectRules(rawValue, collectObjectRules(schema, root, new Set()), root);
  if (rules.length === 0) return false;
  return rules.every(rule => rawKeys.every(key => rule.properties.has(key)));
}

function sanitizeArray(value: unknown[], schema: JsonSchema, root: JsonSchema, depth: number): unknown[] {
  const arraySchemas = collectArraySchemas(schema, root, new Set());
  if (arraySchemas.length !== 1) return value;
  const targetSchema = arraySchemas[0]!;
  let changed = false;
  const next = value.map((item, index) => {
    const itemSchema = getArrayItemSchema(targetSchema, index);
    if (!itemSchema) return item;
    const sanitized = sanitizeValue(item, itemSchema, root, depth + 1);
    if (sanitized !== item) changed = true;
    return sanitized;
  });
  return changed ? next : value;
}

function sanitizeObjectWithRule(value: Record<string, unknown>, rule: ObjectRule, root: JsonSchema, depth: number): Record<string, unknown> {
  const additionalSchemas = rule.additionalProperties.filter(isSchemaObject);
  const additionalSchema = additionalSchemas.length > 0 ? combineSchemas(additionalSchemas) : undefined;
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    const propertySchemas = rule.properties.get(key);
    if (propertySchemas && propertySchemas.length > 0) {
      const propertySchema = combineSchemas(propertySchemas);
      const sanitizedValue = sanitizeValue(rawValue, propertySchema, root, depth + 1);
      if (
        !rule.required.has(key)
        && (
          shouldDropOptionalValue(sanitizedValue, propertySchema, root, depth + 1)
          || becameEmptyKnownObject(rawValue, sanitizedValue, propertySchema, root)
        )
      ) {
        changed = true;
        continue;
      }
      if (sanitizedValue !== rawValue) changed = true;
      next[key] = sanitizedValue;
      continue;
    }
    if (additionalSchema) {
      const sanitizedValue = sanitizeValue(rawValue, additionalSchema, root, depth + 1);
      if (sanitizedValue !== rawValue) changed = true;
      next[key] = sanitizedValue;
      continue;
    }
    next[key] = rawValue;
  }
  return changed ? next : value;
}

function sanitizeObjectWithMultipleRules(value: Record<string, unknown>, rules: ObjectRule[], root: JsonSchema, depth: number): Record<string, unknown> {
  let changed = false;
  const next: Record<string, unknown> = {};
  for (const [key, rawValue] of Object.entries(value)) {
    const canDropInAllRules = rules.every(rule => {
      if (rule.required.has(key)) return false;
      const propertySchemas = rule.properties.get(key);
      if (!propertySchemas || propertySchemas.length === 0) return false;
      const propertySchema = combineSchemas(propertySchemas);
      const sanitizedValue = sanitizeValue(rawValue, propertySchema, root, depth + 1);
      return (
        shouldDropOptionalValue(sanitizedValue, propertySchema, root, depth + 1)
        || becameEmptyKnownObject(rawValue, sanitizedValue, propertySchema, root)
      );
    });
    if (canDropInAllRules) {
      changed = true;
      continue;
    }
    next[key] = rawValue;
  }
  return changed ? next : value;
}

function sanitizeObject(value: Record<string, unknown>, schema: JsonSchema, root: JsonSchema, depth: number): Record<string, unknown> {
  const rules = selectObjectRules(value, collectObjectRules(schema, root, new Set()), root);
  if (rules.length === 0) return value;
  if (rules.length === 1) return sanitizeObjectWithRule(value, rules[0]!, root, depth);
  return sanitizeObjectWithMultipleRules(value, rules, root, depth);
}

function sanitizeValue(value: unknown, schema: JsonSchema, root: JsonSchema, depth: number): unknown {
  if (depth > maxDepth) return value;
  if (Array.isArray(value)) return sanitizeArray(value, schema, root, depth);
  if (isPlainObject(value)) return sanitizeObject(value, schema, root, depth);
  return value;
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

function parseEnvelopePayload(value: unknown, rules: ObjectRule[]): Record<string, unknown> | undefined {
  const object = parseJsonObject(value);
  if (object) return object;
  if ((value === null || value === undefined || (typeof value === "string" && value.trim() === ""))
    && rules.length > 0 && rules.some(rule => rule.required.size === 0)) {
    return {};
  }
  return undefined;
}

function isFreeObjectRule(rule: ObjectRule): boolean {
  return rule.properties.size === 0 && !rule.additionalProperties.includes(false);
}

function isExplicitlyAllowedByRules(value: Record<string, unknown>, rules: ObjectRule[], root: JsonSchema): boolean {
  return rules.some(rule => {
    if (isFreeObjectRule(rule)) return true;
    for (const requiredKey of rule.required) {
      if (!(requiredKey in value)) return false;
    }
    for (const [key, item] of Object.entries(value)) {
      const propertySchemas = rule.properties.get(key);
      if (!propertySchemas || propertySchemas.length === 0) return false;
      if (matchesLiteralConstraints(item, propertySchemas, root) === "conflict") return false;
    }
    return true;
  });
}

function extractNamedEnvelopePayload(value: Record<string, unknown>, toolName: string, rules: ObjectRule[]): Record<string, unknown> | undefined {
  let matchedNameKey: string | undefined;
  let matchedPayloadKey: string | undefined;
  for (const [key, item] of Object.entries(value)) {
    if ((envelopeNameKeys as readonly string[]).includes(key)) {
      if (matchedNameKey || typeof item !== "string" || item.trim() !== toolName) return undefined;
      matchedNameKey = key;
      continue;
    }
    if ((envelopePayloadKeys as readonly string[]).includes(key)) {
      if (matchedPayloadKey) return undefined;
      matchedPayloadKey = key;
      continue;
    }
    if (key === "type" && typeof item === "string" && envelopeTypeValues.has(item)) continue;
    return undefined;
  }
  if (!matchedNameKey || !matchedPayloadKey) return undefined;
  return parseEnvelopePayload(value[matchedPayloadKey], rules);
}

function unwrapSingleEnvelopeStep(
  value: Record<string, unknown>,
  toolName: string | undefined,
  schema: JsonSchema | undefined,
  rules: ObjectRule[],
): Record<string, unknown> | undefined {
  if (schema && rules.length > 0 && isExplicitlyAllowedByRules(value, rules, schema)) return undefined;
  const trimmedToolName = typeof toolName === "string" ? toolName.trim() : "";
  if (trimmedToolName) {
    const keys = Object.keys(value);
    const hasOnlyFunctionEnvelopeKeys = keys.includes("function")
      && keys.every(key => key === "function" || (key === "type" && typeof value.type === "string" && envelopeTypeValues.has(value.type)));
    if (hasOnlyFunctionEnvelopeKeys) {
      const fn = parseJsonObject(value.function);
      const unwrapped = fn ? extractNamedEnvelopePayload(fn, trimmedToolName, rules) : undefined;
      if (unwrapped) return unwrapped;
    }
    const namedPayload = extractNamedEnvelopePayload(value, trimmedToolName, rules);
    if (namedPayload) return namedPayload;
  }
  if (schema && rules.length > 0) {
    const keys = Object.keys(value);
    if (keys.length === 1) {
      const onlyKey = keys[0]!;
      if ((envelopePayloadKeys as readonly string[]).includes(onlyKey) && rules.every(rule => !rule.properties.has(onlyKey))) {
        const candidate = parseEnvelopePayload(value[onlyKey], rules);
        if (candidate && (
          rules.some(rule => rule.additionalProperties.includes(false))
          || Object.keys(candidate).some(key => rules.some(rule => rule.properties.has(key)))
        )) {
          return candidate;
        }
      }
    }
  }
  return undefined;
}

export function unwrapToolArgumentsEnvelope(args: unknown, toolName?: string, schema?: unknown): unknown {
  const schemaObject = isSchemaObject(schema) ? schema : undefined;
  let initial: unknown = args;
  if (typeof initial === "string" && (!schemaObject || allowsType("object", schemaObject, schemaObject, new Set()))) {
    const parsed = parseJsonObject(initial);
    if (parsed) initial = parsed;
  }
  if (!isPlainObject(initial)) return initial;
  let current: Record<string, unknown> = initial;
  const rules = schemaObject ? collectObjectRules(schemaObject, schemaObject, new Set()) : [];
  for (let depth = 0; depth < maxEnvelopeUnwrapDepth; depth++) {
    const next = unwrapSingleEnvelopeStep(current, toolName, schemaObject, rules);
    if (!next) break;
    current = next;
  }
  return current;
}

export function sanitizeToolArguments(args: unknown, schema: unknown): unknown {
  if (!isSchemaObject(schema) || (!isPlainObject(args) && !Array.isArray(args))) return args;
  return sanitizeValue(args, schema, schema, 0);
}

export function wrapToolArguments<T extends ToolDefinition>(tool: T): T {
  const originalPrepare = tool.prepareArguments;
  if (originalPrepare && wrappedPrepareArguments.has(originalPrepare)) return tool;
  const prepareArguments: NonNullable<ToolDefinition["prepareArguments"]> = rawArgs => {
    const unwrapped = unwrapToolArgumentsEnvelope(rawArgs, tool.name, tool.parameters);
    const prepared = originalPrepare ? originalPrepare(unwrapped) : unwrapped;
    return sanitizeToolArguments(prepared, tool.parameters);
  };
  wrappedPrepareArguments.add(prepareArguments);
  return { ...tool, prepareArguments };
}
