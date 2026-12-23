import { z } from "zod";
export type {
  CanvasToolCall,
  CanvasInfo,
  CanvasContext,
  CanvasSnapshot,
  CanvasSnapshotNode,
  CanvasSnapshotEdge,
  CanvasSnapshotPort,
} from "@wauleflow/tools-scaffold/runtime";

const additionalNodeToolNames = z.array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/, "名称需以小写字母开头，只能包含字母和数字，最多 64 个字符")).max(100, "每类最多追加 100 个工具名称").default([]);
export const nodeToolPermissionsSchema = z.strictObject({
  allowImage: z.boolean().default(true),
  allowVideo: z.boolean().default(true),
  allowAudio: z.boolean().default(true),
  imageToolNames: additionalNodeToolNames,
  videoToolNames: additionalNodeToolNames,
  audioToolNames: additionalNodeToolNames,
});
export type NodeToolPermissions = z.output<typeof nodeToolPermissionsSchema>;

const builtinImageNodeTools = new Set([
  "generateImage",
  "configureAndGenerateImage",
  "upscaleMidjourney",
  "generatePanorama",
  "adjustLighting",
  "changeAngle",
  "inpaintImage",
]);
const builtinVideoNodeTools = new Set([
  "generateVideo",
  "configureAndGenerateVideo",
  "upgradeDraftVideo",
]);
const builtinAudioNodeTools = new Set([
  "generateAudio",
  "configureAndGenerateAudio",
]);

export function isNodeToolAllowed(name: string, permissions: NodeToolPermissions) {
  const toolName = name.startsWith("node:") ? name.slice(5) : name;
  return (permissions.allowImage || (!builtinImageNodeTools.has(toolName) && !permissions.imageToolNames.includes(toolName)))
    && (permissions.allowVideo || (!builtinVideoNodeTools.has(toolName) && !permissions.videoToolNames.includes(toolName)))
    && (permissions.allowAudio || (!builtinAudioNodeTools.has(toolName) && !permissions.audioToolNames.includes(toolName)));
}

const nodeId = z.string().min(1).max(256);
const nodeRefId = z.string().min(1).max(256).describe("真实节点 ID，或在 batchCanvas 中引用前置步骤新建节点的 \"$ref:<alias>\"。");
const aliasName = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, "alias 仅支持 1–64 位字母、数字、下划线或连字符");
const position = z.strictObject({ x: z.number().finite(), y: z.number().finite() });
const nodeLabel = z.string().trim().min(1).max(200);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "颜色需使用 #RRGGBB 格式");
const nodeToolName = z.templateLiteral(["node:", z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/)]);
const canvasId = nodeId.optional().describe("目标画布的工作区相对路径，例如画布1.json。指定后操作该画布，不切换界面；省略时使用本轮绑定的画布。");
const cursor = z.string().min(1).max(4096).optional()
  .describe("首次查询请省略 cursor。续页时保持其他参数不变，将上一次返回的 nextCursor 原样传入 cursor。");
const nodeIds = z.array(nodeId).min(1).max(20);
const batchNodeIds = z.array(nodeId).min(1).max(64);
const batchNodeRefIds = z.array(nodeRefId).min(1).max(64);
const arrangeMode = z.enum(["horizontal", "vertical", "grid"]);

export const batchStepSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("addNode"),
    alias: aliasName.optional(),
    type: z.string().min(1),
    position,
    label: nodeLabel.optional(),
  }),
  z.strictObject({
    op: z.literal("connectNodes"),
    connections: z.array(z.strictObject({
      source: nodeRefId,
      sourceHandle: z.string().min(1),
      target: nodeRefId,
      targetHandle: z.string().min(1),
    })).min(1).max(64),
  }),
  z.strictObject({
    op: z.literal("moveNodes"),
    moves: z.array(z.strictObject({ nodeId: nodeRefId, position })).min(1).max(64),
  }),
  z.strictObject({
    op: z.literal("renameNodes"),
    renames: z.array(z.strictObject({ nodeId: nodeRefId, label: nodeLabel })).min(1).max(64),
  }),
  z.strictObject({
    op: z.literal("resizeNodes"),
    resizes: z.array(z.strictObject({
      nodeId: nodeRefId,
      width: z.number().finite().min(120).max(10000),
      height: z.number().finite().min(80).max(10000),
    })).min(1).max(64),
  }),
  z.strictObject({
    op: z.literal("deleteNodes"),
    nodeIds: batchNodeRefIds,
  }),
  z.strictObject({
    op: z.literal("deleteEdges"),
    edgeIds: z.array(z.string().min(1).max(256)).min(1).max(64),
  }),
  z.strictObject({
    op: z.literal("groupNodes"),
    alias: aliasName.optional(),
    nodeIds: batchNodeRefIds,
    label: nodeLabel.optional(),
    color: hexColor.optional(),
    opacity: z.number().int().min(5).max(100).optional(),
  }),
  z.strictObject({
    op: z.literal("ungroupNodes"),
    groupIds: batchNodeRefIds,
  }),
  z.strictObject({
    op: z.literal("arrangeNodes"),
    nodeIds: z.array(nodeRefId).min(2).max(64),
    mode: arrangeMode,
  }),
  z.strictObject({
    op: z.literal("nodeTools"),
    nodeId: nodeRefId,
    name: nodeToolName,
    args: z.record(z.string(), z.json()),
  }),
]);
export type BatchCanvasStep = z.output<typeof batchStepSchema>;

const batchStepAllowedKeys = new Map<string, Set<string>>(
  batchStepSchema.options.map(option => [option.shape.op.value, new Set(Object.keys(option.shape))]),
);

function isBlank(value: unknown) {
  return value === null || (typeof value === "string" && !value.trim());
}

function isEmptyPlaceholder(value: unknown) {
  if (value === undefined || isBlank(value) || value === 0 || value === false) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length === 0;
  return false;
}

function deleteIfBlank(target: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    if (key in target && isBlank(target[key])) delete target[key];
  }
}

function deleteIfZeroOrBlank(target: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    if (key in target && (target[key] === 0 || isBlank(target[key]))) delete target[key];
  }
}

function deleteIfEmptyArrayOrBlank(target: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    if (!(key in target)) continue;
    const value = target[key];
    if (isBlank(value) || (Array.isArray(value) && value.length === 0)) delete target[key];
  }
}

function prepareBatchStep(step: unknown): unknown {
  if (!step || typeof step !== "object" || Array.isArray(step)) return step;
  const record = { ...(step as Record<string, unknown>) };
  const op = typeof record.op === "string" ? record.op : undefined;
  const allowed = op ? batchStepAllowedKeys.get(op) : undefined;
  if (allowed) {
    for (const key of Object.keys(record)) {
      if (!allowed.has(key) && isEmptyPlaceholder(record[key])) delete record[key];
    }
  }
  if (op === "addNode") {
    deleteIfBlank(record, ["alias", "label"]);
  } else if (op === "groupNodes") {
    deleteIfBlank(record, ["alias", "label", "color"]);
    deleteIfZeroOrBlank(record, ["opacity"]);
  } else if (op === "nodeTools") {
    if (record.args === null || record.args === undefined) record.args = {};
  }
  return record;
}

export const canvasSchemas = {
  getCanvas: z.strictObject({
    canvasId,
    include: z.array(z.enum(["canvases", "nodeTypes"])).max(2).optional(),
    cursor,
    limit: z.number().int().min(1).max(100).default(30),
  }),
  findCanvasNodes: z.strictObject({
    canvasId,
    query: z.string().max(200).optional(),
    types: z.array(nodeId).max(20).optional(),
    selectedOnly: z.boolean().optional(),
    cursor,
    limit: z.number().int().min(1).max(100).default(30),
  }),
  getCanvasNodes: z.strictObject({
    canvasId,
    nodeIds: nodeIds.refine(value => new Set(value).size === value.length, "nodeIds 不能重复，请先去重"),
    fields: z.array(z.enum(["label", "type", "position", "ports", "data", "outputs"])).max(6).default(["label", "type", "position"]),
    dataKeys: z.array(nodeId).min(1).max(20).optional(),
    path: z.array(z.string().max(256)).min(1).max(64)
      .refine(value => ["label", "type", "position", "ports", "data", "outputs"].includes(value[0]!), "path 必须从节点投影字段开始")
      .refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 2048, "path 的 JSON UTF-8 长度不能超过 2048 字节").optional(),
    valueOffset: z.number().int().min(0).default(0),
    valueLimit: z.number().int().min(1).max(100).default(30),
    textOffset: z.number().int().min(0).default(0),
    textLimit: z.number().int().min(1).max(4000).default(1000),
    cursor,
  }).refine(value => Boolean(value.path) || (value.textOffset === 0 && value.valueOffset === 0), "textOffset 或 valueOffset 大于 0 时必须提供 path"),
  getCanvasEdges: z.strictObject({
    canvasId,
    nodeIds: nodeIds.optional(),
    direction: z.enum(["incoming", "outgoing", "both"]).default("both"),
    cursor,
    limit: z.number().int().min(1).max(200).default(100),
  }),
  getNodeTools: z.strictObject({
    canvasId,
    nodeIds: nodeIds.refine(value => new Set(value).size === value.length, "nodeIds 不能重复，请先去重"),
    names: z.array(nodeId).min(1).max(20).optional(),
    cursor,
    limit: z.number().int().min(1).max(100).default(50),
  }),
  addCanvas: z.strictObject({ name: z.string().trim().min(1).max(120).optional() }),
  switchCanvas: z.strictObject({ canvasId: z.string().min(1).max(256) }),
  renameCanvas: z.strictObject({ canvasId, name: z.string().trim().min(1).max(120) }),
  addNode: z.strictObject({ canvasId, type: z.string().min(1), position, label: nodeLabel.optional() }),
  deleteNodes: z.strictObject({ canvasId, nodeIds: batchNodeIds }),
  moveNodes: z.strictObject({ canvasId, moves: z.array(z.strictObject({ nodeId, position })).min(1).max(64) }),
  renameNodes: z.strictObject({ canvasId, renames: z.array(z.strictObject({ nodeId, label: nodeLabel })).min(1).max(64) }),
  connectNodes: z.strictObject({
    canvasId,
    connections: z.array(z.strictObject({ source: nodeId, sourceHandle: z.string().min(1), target: nodeId, targetHandle: z.string().min(1) })).min(1).max(64),
  }),
  deleteEdges: z.strictObject({ canvasId, edgeIds: z.array(z.string().min(1).max(256)).min(1).max(64) }),
  selectNodes: z.strictObject({ canvasId, nodeIds: z.array(nodeId) }),
  arrangeCanvas: z.strictObject({ canvasId }),
  fitCanvas: z.strictObject({ canvasId, nodeIds: z.array(nodeId).optional() }),
  nodeTools: z.strictObject({ canvasId, nodeId, name: nodeToolName, args: z.record(z.string(), z.json()) }),
  batchCanvas: z.strictObject({
    canvasId,
    steps: z.array(batchStepSchema).min(1).max(32),
    fitView: z.boolean().optional(),
  }),
  duplicateNodes: z.strictObject({
    canvasId,
    nodeIds: batchNodeIds,
    withEdges: z.boolean().default(true),
    offset: position.optional(),
  }),
  groupNodes: z.strictObject({
    canvasId,
    nodeIds: batchNodeIds,
    label: nodeLabel.optional(),
    color: hexColor.optional(),
    opacity: z.number().int().min(5).max(100).optional(),
  }),
  ungroupNodes: z.strictObject({
    canvasId,
    groupIds: batchNodeIds,
  }),
  mergeGroups: z.strictObject({
    canvasId,
    groupIds: z.array(nodeId).min(2).max(64),
    label: nodeLabel.optional(),
  }),
  setGroupStyle: z.strictObject({
    canvasId,
    groupId: nodeId,
    label: nodeLabel.optional(),
    color: hexColor.optional(),
    opacity: z.number().int().min(5).max(100).optional(),
    width: z.number().finite().min(120).max(20000).optional(),
    height: z.number().finite().min(80).max(20000).optional(),
  }),
  arrangeNodes: z.strictObject({
    canvasId,
    nodeIds: z.array(nodeId).min(2).max(64),
    mode: arrangeMode,
  }),
  resizeNodes: z.strictObject({
    canvasId,
    resizes: z.array(z.strictObject({
      nodeId,
      width: z.number().finite().min(120).max(10000),
      height: z.number().finite().min(80).max(10000),
    })).min(1).max(64),
  }),
  canvasHistory: z.strictObject({
    canvasId,
    action: z.enum(["undo", "redo"]),
  }),
  saveNodesToAssets: z.strictObject({
    canvasId,
    nodeIds: batchNodeIds,
    folder: z.string().trim().min(1).max(512).optional(),
  }),
  importToCanvas: z.strictObject({
    canvasId,
    items: z.array(z.strictObject({
      sourceKind: z.enum(["workspace", "asset"]).default("workspace"),
      path: z.string().min(1).max(4096),
      position: position.optional(),
      label: nodeLabel.optional(),
    })).min(1).max(32),
  }),
};

export type CanvasOperationName = keyof typeof canvasSchemas;
export type CanvasRequest = {
  [Name in CanvasOperationName]: { name: Name; args: z.output<(typeof canvasSchemas)[Name]> };
}[CanvasOperationName];

export function prepareCanvasArguments(name: CanvasOperationName, input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const args = { ...(input as Record<string, unknown>) };
  switch (name) {
    case "getCanvas":
      deleteIfBlank(args, ["canvasId", "cursor"]);
      deleteIfEmptyArrayOrBlank(args, ["include"]);
      deleteIfZeroOrBlank(args, ["limit"]);
      break;
    case "findCanvasNodes":
      deleteIfBlank(args, ["canvasId", "query", "cursor", "selectedOnly"]);
      deleteIfEmptyArrayOrBlank(args, ["types"]);
      deleteIfZeroOrBlank(args, ["limit"]);
      break;
    case "getCanvasNodes":
      deleteIfBlank(args, ["canvasId", "cursor", "valueOffset", "textOffset"]);
      deleteIfEmptyArrayOrBlank(args, ["fields", "dataKeys", "path"]);
      deleteIfZeroOrBlank(args, ["valueLimit", "textLimit"]);
      break;
    case "getCanvasEdges":
      deleteIfBlank(args, ["canvasId", "direction", "cursor"]);
      deleteIfEmptyArrayOrBlank(args, ["nodeIds"]);
      deleteIfZeroOrBlank(args, ["limit"]);
      break;
    case "getNodeTools":
      deleteIfBlank(args, ["canvasId", "cursor"]);
      deleteIfEmptyArrayOrBlank(args, ["names"]);
      deleteIfZeroOrBlank(args, ["limit"]);
      break;
    case "addCanvas":
      deleteIfBlank(args, ["name"]);
      break;
    case "switchCanvas":
      break;
    case "renameCanvas":
    case "deleteNodes":
    case "moveNodes":
    case "renameNodes":
    case "connectNodes":
    case "deleteEdges":
    case "selectNodes":
    case "arrangeCanvas":
    case "ungroupNodes":
    case "arrangeNodes":
    case "resizeNodes":
    case "canvasHistory":
      deleteIfBlank(args, ["canvasId"]);
      break;
    case "addNode":
    case "mergeGroups":
      deleteIfBlank(args, ["canvasId", "label"]);
      break;
    case "fitCanvas":
      deleteIfBlank(args, ["canvasId"]);
      deleteIfEmptyArrayOrBlank(args, ["nodeIds"]);
      break;
    case "nodeTools":
      deleteIfBlank(args, ["canvasId"]);
      if (args.args === null || args.args === undefined) args.args = {};
      break;
    case "batchCanvas":
      deleteIfBlank(args, ["canvasId", "fitView"]);
      if (Array.isArray(args.steps)) args.steps = args.steps.map(prepareBatchStep);
      break;
    case "duplicateNodes":
      deleteIfBlank(args, ["canvasId", "withEdges", "offset"]);
      break;
    case "groupNodes":
      deleteIfBlank(args, ["canvasId", "label", "color"]);
      deleteIfZeroOrBlank(args, ["opacity"]);
      break;
    case "setGroupStyle":
      deleteIfBlank(args, ["canvasId", "label", "color"]);
      deleteIfZeroOrBlank(args, ["opacity", "width", "height"]);
      break;
    case "saveNodesToAssets":
      deleteIfBlank(args, ["canvasId", "folder"]);
      break;
    case "importToCanvas":
      deleteIfBlank(args, ["canvasId"]);
      if (Array.isArray(args.items)) {
        args.items = args.items.map(item => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return item;
          const record = { ...(item as Record<string, unknown>) };
          deleteIfBlank(record, ["sourceKind", "label", "position"]);
          return record;
        });
      }
      break;
  }
  return args;
}

export const canvasOperations = [
  { name: "getCanvas", label: "画布概览", description: "读取目标画布的 ID、节点数、连线数、选中数量和视口，不返回全部节点、连线或函数。include 按需选择 canvases（画布列表）或 nodeTypes（availableNodeTypes），二者共用 cursor/limit 分页。若本轮初始快照已包含所需信息则无需调用。所有读取工具每次最多 64 KiB，返回 hasMore/nextCursor；继续分页须保留原参数，仅替换 cursor。canvasId 可选，指定后读取该画布而不切换界面；省略时使用本轮绑定的画布。不要直接修改画布 JSON。", parameters: canvasSchemas.getCanvas },
  { name: "findCanvasNodes", label: "查找画布节点", description: "按 query（节点 ID 或完整名称）、types 和 selectedOnly 筛选节点，省略筛选时分页列举；返回 nodes 简要信息，其中名称预览最多 512 字符，不返回正文和函数定义。若初始快照已含目标节点则无需重复查找。limit 默认 30、最多 100，每次最多扫描 2000 个节点。totalNodes 是画布节点总数而非命中数；hasMore 为 true 仍须使用 nextCursor 继续扫描。", parameters: canvasSchemas.findCanvasNodes },
  { name: "getCanvasNodes", label: "读取节点详情", description: "按已知且不重复的 nodeIds 读取最多 20 个节点，fields 默认 label/type/position；按需指定 ports、data、outputs。dataKeys 仅选择 data 的自身属性。path 可读取投影字段下的嵌套值，如 ['data','promptModel']，ports 对应 data.handles。数组/对象按 valueOffset/valueLimit 分页（默认 30、最多 100），字符串按 textOffset/textLimit 分段（默认 1000、最多 4000 字符）。textOffset 或 valueOffset 大于 0 时必须提供 path。响应受 64 KiB 限制，hasMore 时保留参数用 nextCursor 继续。", parameters: canvasSchemas.getCanvasNodes },
  { name: "getCanvasEdges", label: "读取画布连线", description: "分页读取 nodeIds 相关的局部连线；direction 为 incoming/outgoing/both，默认 both。省略 nodeIds 时分页遍历全图连线，limit 默认 100、最多 200，每次最多扫描 2000 条边。totalEdges 是画布连线总数而非命中数。若初始快照未截断且已含所需连线则无需调用。", parameters: canvasSchemas.getCanvasEdges },
  { name: "getNodeTools", label: "查询节点函数", description: "按最多 20 个不重复的 nodeIds 查询实际注册的函数；names 可筛选完整 node:函数名，limit 默认 50、最多 100。返回 nodeTools，每项含 nodeId/name/description/parameters。若本轮预载工具清单已含该节点所需函数则无需重复查询；否则根据查询到的 schema 构造参数再调用 nodeTools。", parameters: canvasSchemas.getNodeTools },
  { name: "addCanvas", label: "新增画布", description: "在当前工作区创建空白画布 JSON 并切换到新画布。name 可选且不含 .json 扩展名；省略时自动使用未占用的画布N，同名文件不会被覆盖。返回新画布状态，本轮后续调用可继续新增节点。", parameters: canvasSchemas.addCanvas },
  { name: "switchCanvas", label: "切换画布", description: "先从 getCanvas({include:['canvases']}) 分页获取 canvasId，再切换激活画布。等待当前修改保存，返回新画布概览，本轮后续操作继续作用于新画布。", parameters: canvasSchemas.switchCanvas },
  { name: "renameCanvas", label: "重命名画布", description: "重命名当前工作区画布，同时修改对应 JSON 文件名。省略 canvasId 时重命名本轮绑定的画布；指定后重命名目标画布而不切换显示。name 不含 .json 扩展名，不会覆盖已有文件，返回重命名后的画布概览。", parameters: canvasSchemas.renameCanvas },
  { name: "addNode", label: "新增节点", description: "在目标画布的画布坐标 position 新增节点，type 必须来自初始快照或 getCanvas({include:['nodeTypes']}) 的 availableNodeTypes。多步搭建请优先使用 batchCanvas。返回新增节点信息。", parameters: canvasSchemas.addNode },
  { name: "deleteNodes", label: "删除节点", description: "从目标画布批量删除指定 nodeIds 的节点及其连接边；同一批次内的父子节点可以一起删除，任一节点校验失败则整体不执行。返回 removedEdgeCount、最多 100 项 removedEdgeIds 及 truncated。", parameters: canvasSchemas.deleteNodes },
  { name: "moveNodes", label: "移动节点", description: "将目标画布指定节点批量移动到各自的画布坐标 position，一次可传入多个节点，任一项校验失败则整体不执行。", parameters: canvasSchemas.moveNodes },
  { name: "renameNodes", label: "重命名节点", description: "批量修改目标画布指定节点的显示名称，一次可传入多个节点，任一项校验失败则整体不执行。", parameters: canvasSchemas.renameNodes },
  { name: "connectNodes", label: "连接节点", description: "批量连接目标画布的输出端口 sourceHandle 和输入端口 targetHandle，一次可传入多组连接。端口可从初始快照或 getCanvasNodes 的 ports 字段确认；沿用画布和节点的连接校验，任一项校验失败则整体不执行。", parameters: canvasSchemas.connectNodes },
  { name: "deleteEdges", label: "删除连线", description: "从目标画布批量删除指定 edgeIds 的连线，任一项校验失败则整体不执行。", parameters: canvasSchemas.deleteEdges },
  { name: "selectNodes", label: "选择节点", description: "选择目标画布中指定 nodeIds 的节点；传空数组取消节点选择。", parameters: canvasSchemas.selectNodes },
  { name: "arrangeCanvas", label: "整理画布", description: "根据节点实际尺寸和连线，将目标画布的全部顶层节点从左到右自动排列，并适应视图。子节点保持相对位置，不修改内容、连线或选择，不触发生成。仅在需要整理整幅画布时调用；局部排列请使用 arrangeNodes。", parameters: canvasSchemas.arrangeCanvas },
  { name: "fitCanvas", label: "适应画布", description: "调整目标画布视口以展示 nodeIds 指定的节点；省略 nodeIds 则展示全部节点。返回 fitted、viewport、nodeCount 及可选 nodeIds。", parameters: canvasSchemas.fitCanvas },
  { name: "nodeTools", label: "调用节点函数", description: "调用目标画布节点注册的 node:functionName。若本轮预载清单已含该函数 schema 可直接按 schema 构造 args 调用；否则先通过 getNodeTools 查询。单节点生成优先调用 node:configureAndGenerate*。返回值由具体业务函数决定，不受 64 KiB 读取限制。", parameters: canvasSchemas.nodeTools },
  { name: "batchCanvas", label: "批量编排画布", description: "按顺序在单次调用内执行 1–32 个画布步骤（addNode/connectNodes/moveNodes/renameNodes/resizeNodes/deleteNodes/deleteEdges/groupNodes/ungroupNodes/arrangeNodes/nodeTools），并可设置 fitView 自动适配视口。addNode/groupNodes 可声明 alias，后续步骤的 nodeId/source/target/nodeIds/groupIds 可用 \"$ref:<alias>\" 引用该新建节点，彻底省去多轮往返。", parameters: canvasSchemas.batchCanvas },
  { name: "duplicateNodes", label: "复制节点", description: "批量复制 1–64 个节点及其素材副本，默认同时复制节点间的内部连线（withEdges 默认 true），可选指定整体偏移 offset（默认自动错开排版），返回新旧节点 ID 映射与新建节点摘要。", parameters: canvasSchemas.duplicateNodes },
  { name: "groupNodes", label: "节点打组", description: "将 1–64 个顶层节点打包进一个新建分组节点，可选设置分组标题 label、主题色 color（#RRGGBB）和背景不透明度 opacity（5–100）。返回新建分组信息及成员列表。", parameters: canvasSchemas.groupNodes },
  { name: "ungroupNodes", label: "解散分组", description: "批量解散 1–64 个分组节点，保留所有子节点在原绝对坐标位置，仅移除分组外壳。", parameters: canvasSchemas.ungroupNodes },
  { name: "mergeGroups", label: "合并分组", description: "将 2–64 个已有分组的成员合并为一个分组，可选指定合并后的新名称 label，自动重算包裹边界并移除多余旧分组。", parameters: canvasSchemas.mergeGroups },
  { name: "setGroupStyle", label: "设置分组样式", description: "修改单个分组节点的标题 label、主题色 color（#RRGGBB）、背景不透明度 opacity（5–100）及宽高尺寸 width（120–20000）/height（80–20000）。", parameters: canvasSchemas.setGroupStyle },
  { name: "arrangeNodes", label: "局部排列节点", description: "仅对指定的 2–64 个节点执行局部排列，不扰动画布其他节点。mode 支持 horizontal（水平排成一行）、vertical（垂直排成一列）、grid（整齐网格）。", parameters: canvasSchemas.arrangeNodes },
  { name: "resizeNodes", label: "调整节点尺寸", description: "批量调整 1–64 个节点的宽高尺寸（width: 120–10000, height: 80–10000），适用于文本卡片、预览节点或分组尺寸精调。", parameters: canvasSchemas.resizeNodes },
  { name: "canvasHistory", label: "画布撤销重做", description: "对目标画布执行一次撤销（action: 'undo'）或重做（action: 'redo'），返回操作是否生效及最新历史栈状态。", parameters: canvasSchemas.canvasHistory },
  { name: "saveNodesToAssets", label: "归档节点到素材库", description: "静默将 1–64 个节点的当前输出媒体（图片/视频/音频/文本）归档保存到全局素材库，可选指定目标子文件夹 folder，不弹出阻塞确认框。", parameters: canvasSchemas.saveNodesToAssets },
  { name: "importToCanvas", label: "导入素材到画布", description: "批量将 1–32 个工作区文件（sourceKind: 'workspace'）或全局素材库文件（sourceKind: 'asset'）按媒体类型自动实例化为画布节点（图片/视频/音频/文本节点），可选指定坐标 position 与名称 label。", parameters: canvasSchemas.importToCanvas },
] as const;
