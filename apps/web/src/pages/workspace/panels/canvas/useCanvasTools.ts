import { nextTick, watch, type Ref } from "vue";
import axios from "axios";
import { getRectOfNodes, useVueFlow, type GraphNode, type Node, type XYPosition } from "@vue-flow/core";
import { getAssetOutputs, sanitizeNodeToolArgs, uploadNodeFile, useNodeEvent, useNodeToolsContext, validateConnection, z, type NodeOutput } from "@wauleflow/nodes-scaffold/runtime";
import { canvasSchemas, formatCanvasZodError, isNodeToolAllowed, prepareCanvasArguments, type BatchCanvasStep, type CanvasContext, type CanvasOperationName, type CanvasToolCall } from "@wauleflow/tool-canvas/runtime";
import { asrRequestSchema } from "@wauleflow/tools-scaffold/runtime";
import { isBrowserAudioAsrSupported, transcribeBrowserAudio } from "@wauleflow/asr";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { useWorkspaceStore } from "@/stores/workspace";
import { agentNodeToolPermissions } from "@/stores/settings";
import { arrangeCanvas } from "./arrangeCanvas";
import { arrangeSelection, type ArrangeSelectionMode } from "./arrangeSelection";
import { getCanvasFileType } from "./canvasDrop";
import { remapNodeReferences } from "./canvasFiles";
import { canvasEdgeSummary, canvasNodeSummary, createCanvasQueries, isCanvasRead } from "./canvasQueries";
import { buildCanvasSnapshot, collectPreloadedNodeTools } from "./canvasSnapshot";
import { getSelectionRoots, getSelectionTree } from "./selectionNodes";

interface AssetEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: AssetEntry[];
}

const canvasJsonSchemaCache = new Map<string, Record<string, unknown>>();

function getCanvasToolJsonSchema(name: string): Record<string, unknown> | undefined {
  if (!Object.hasOwn(canvasSchemas, name)) return undefined;
  let cached = canvasJsonSchemaCache.get(name);
  if (!cached) {
    const schema = canvasSchemas[name as keyof typeof canvasSchemas];
    cached = z.toJSONSchema(schema, { io: "input", target: "draft-07" }) as Record<string, unknown>;
    canvasJsonSchemaCache.set(name, cached);
  }
  return cached;
}

function normalizeCanvasPathId(value: string) {
  return value.trim().replaceAll("\\", "/").replace(/^(?:\.\/)+/, "").replace(/\/+/g, "/");
}

function buildEdgesSignature(edges: readonly { id: string; source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }[]) {
  return edges.map(edge => `${edge.id}\0${edge.source}\0${edge.target}\0${edge.sourceHandle ?? ""}\0${edge.targetHandle ?? ""}`).join("\n");
}

function normalizeCanvasCallArgs(name: string, rawArgs: unknown): Record<string, unknown> {
  const base = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
  const prepared = Object.hasOwn(canvasSchemas, name) ? prepareCanvasArguments(name as CanvasOperationName, base) : base;
  const schema = getCanvasToolJsonSchema(name);
  const sanitized = schema ? sanitizeNodeToolArgs(schema, prepared) : prepared;
  const result = sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
    ? sanitized as Record<string, unknown>
    : {};
  if (name === "nodeTools" && (result.args === null || result.args === undefined)) {
    result.args = {};
  } else if (name === "batchCanvas" && Array.isArray(result.steps)) {
    result.steps = result.steps.map(step => {
      if (step && typeof step === "object" && !Array.isArray(step) && (step as Record<string, unknown>).op === "nodeTools") {
        const record = step as Record<string, unknown>;
        if (record.args === null || record.args === undefined) return { ...record, args: {} };
      }
      return step;
    });
  }
  return result;
}

function readStyleObject(style: unknown): Record<string, string> {
  return style && typeof style === "object" && !Array.isArray(style) ? { ...(style as Record<string, string>) } : {};
}

function extractAxiosErrorMessage(error: unknown): string | undefined {
  if (!axios.isAxiosError(error)) return undefined;
  const raw = error.response?.data;
  if (!raw) return undefined;
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    try {
      const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { message?: unknown };
      if (typeof parsed?.message === "string" && parsed.message.trim()) return parsed.message;
    } catch { /* 非 JSON 二进制错误体 */ }
    return undefined;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as { message?: unknown };
      if (typeof parsed?.message === "string" && parsed.message.trim()) return parsed.message;
    } catch { /* 普通文本响应 */ }
    return raw.trim() || undefined;
  }
  const message = (raw as { message?: unknown }).message;
  return typeof message === "string" && message.trim() ? message : undefined;
}

function formatCanvasError(error: unknown, fallback = "画布操作失败"): string {
  const apiMessage = extractAxiosErrorMessage(error);
  if (apiMessage) return apiMessage;
  if (error instanceof z.ZodError) return formatCanvasZodError(error);
  return error instanceof Error && error.message ? error.message : fallback;
}

function outputExtension(output: NodeOutput) {
  if (typeof output.value === "object") {
    const extension = output.value.url.match(/\.[a-z0-9]{1,10}$/i)?.[0]?.toLowerCase();
    if (extension) return extension;
    const mime = output.value.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    const map: Record<string, string> = {
      "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif",
      "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov",
      "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/ogg": ".ogg", "audio/mp4": ".m4a",
    };
    return map[mime] ?? ".bin";
  }
  return ".txt";
}

function normalizeRelativePath(raw: string, label: string) {
  const normalized = raw.trim().replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized.split("/").some(part => !part || part === "." || part === "..") || /^[a-z][a-z\d+.-]*:/i.test(normalized)) {
    throw new Error(`${label}路径无效：${raw}`);
  }
  return normalized;
}

function findAssetDirectoryEntries(entries: AssetEntry[], directory: string): AssetEntry[] {
  if (!directory || directory === ".") return entries;
  const parts = directory.split("/");
  let current = entries;
  for (const part of parts) {
    const matched = current.find(entry => entry.type === "directory" && entry.name === part);
    if (!matched) return [];
    current = matched.children ?? [];
  }
  return current;
}

function measureNodesBounds(nodes: GraphNode[]) {
  const measured = nodes.every(node => Number.isFinite(node.dimensions.width) && node.dimensions.width > 0 && Number.isFinite(node.dimensions.height) && node.dimensions.height > 0);
  if (measured) return getRectOfNodes(nodes);
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    const x = Number.isFinite(node.computedPosition?.x) ? node.computedPosition.x : node.position.x;
    const y = Number.isFinite(node.computedPosition?.y) ? node.computedPosition.y : node.position.y;
    const width = Number.isFinite(node.dimensions.width) && node.dimensions.width > 0 ? node.dimensions.width : 320;
    const height = Number.isFinite(node.dimensions.height) && node.dimensions.height > 0 ? node.dimensions.height : 240;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return { x: left, y: top, width: Math.max(120, right - left), height: Math.max(80, bottom - top) };
}

export function useCanvasTools(options: {
  availableNodes: Ref<{ type: string; label: string }[]>;
  nodes: Ref<GraphNode[]>;
  findNode(id: string): GraphNode | undefined;
  flushSave(): Promise<void>;
  batchHistory(action: () => Promise<void>): Promise<void>;
  history: {
    canUndo(): boolean;
    canRedo(): boolean;
    undo(): Promise<void>;
    redo(): Promise<void>;
  };
  reloadPlugin(type: "node" | "tool", name: string): Promise<void>;
  menu(): {
    getCanvases(signal?: AbortSignal): Promise<{ id: string; name: string }[]>;
    peekCanvases(): { id: string; name: string }[];
    addCanvas(name?: string, signal?: AbortSignal): Promise<string>;
    switchCanvas(canvasId: string, signal?: AbortSignal): Promise<void>;
    renameCanvas(canvasId: string, name: string, signal?: AbortSignal): Promise<void>;
  };
  getCanvasBinding(): { id: string; signal: AbortSignal };
  resolveCanvasContext?(id: string, signal?: AbortSignal): Promise<CanvasContext | undefined>;
}) {
  const flow = useVueFlow();
  const workspaceStore = useWorkspaceStore();
  const getNodeTools = useNodeToolsContext();
  let nodeRevision = 0;
  let edgeRevision = 0;
  // ACT: 同一实例的所有 Agent/MCP 上下文共用队列；不同画布各自执行，互不等待。
  let callQueue = Promise.resolve();
  // 只跟踪列表结构，不深读节点 data；边仅在拓扑结构变化时递增版本，避免选中/坐标变动使分页游标失效。
  watch(options.nodes, () => nodeRevision++);
  let lastEdgesSignature = buildEdgesSignature(flow.edges.value);
  watch(
    () => buildEdgesSignature(flow.edges.value),
    signature => {
      if (signature !== lastEdgesSignature) {
        lastEdgesSignature = signature;
        edgeRevision++;
      }
    },
  );
  const readCanvas = createCanvasQueries({
    nodes: () => options.nodes.value,
    edges: () => flow.edges.value,
    findNode: options.findNode,
    viewport: () => flow.viewport.value,
    selectedCount: () => flow.getSelectedNodes.value.length,
    nodeRevision: () => nodeRevision,
    edgeRevision: () => edgeRevision,
    canvases: signal => options.menu().getCanvases(signal),
    nodeTypes: () => options.availableNodes.value,
    nodeTools: getNodeTools,
    nodeToolPermissions: () => agentNodeToolPermissions.value,
  });

  function findNode(nodeId: string) {
    const node = options.findNode(nodeId);
    if (!node) throw new Error(`节点不存在：${nodeId}`);
    return node;
  }

  function nodeInfo(nodeId: string) {
    const node = findNode(nodeId);
    return { node: { ...canvasNodeSummary(node), position: { x: node.position.x, y: node.position.y } } };
  }

  function nodePosition(position: XYPosition) {
    if (!flow.snapToGrid.value) return position;
    const [x, y] = flow.snapGrid.value;
    return { x: Math.round(position.x / x) * x, y: Math.round(position.y / y) * y };
  }

  async function waitForNodeToolRegistration(nodeId: string, toolName: string, signal: AbortSignal) {
    const hasTool = () => {
      for (const _entry of getNodeTools().list([nodeId], [toolName])) return true;
      return false;
    };
    if (hasTool()) return;
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      await new Promise<void>(resolve => setTimeout(resolve, 40));
      if (hasTool()) return;
    }
  }

  return { createCanvasContext, getNodeRevision: () => nodeRevision };

  function createCanvasContext(id: string, canvasSignal: AbortSignal, workspaceSignal: AbortSignal, focusNodeIds?: string[]): CanvasContext {
    let redirected: CanvasContext | undefined;
    return {
      get id() { return redirected?.id ?? options.getCanvasBinding().id; },
      get tools() {
        if (redirected) return redirected.tools;
        if (!options.getCanvasBinding().id) return [];
        return collectPreloadedNodeTools({
          nodes: options.nodes.value,
          selectedNodeIds: flow.getSelectedNodes.value.map(node => node.id),
          focusNodeIds,
          findNode: options.findNode,
          nodeTools: getNodeTools(),
          permissions: agentNodeToolPermissions.value,
        });
      },
      get snapshot() {
        if (redirected) return redirected.snapshot;
        if (!options.getCanvasBinding().id) return undefined;
        return buildCanvasSnapshot({
          nodes: options.nodes.value,
          edges: flow.edges.value,
          selectedNodeIds: flow.getSelectedNodes.value.map(node => node.id),
          availableNodeTypes: options.availableNodes.value,
          focusNodeIds,
        });
      },
      getNodeLabel(nodeId) {
        if (redirected) return redirected.getNodeLabel?.(nodeId);
        const node = options.findNode(nodeId);
        const label = node?.data.label ?? node?.label;
        return typeof label === "string" && label.trim() ? label : undefined;
      },
      async call(request, signal) {
        const changesCanvas = request.name === "addCanvas" || request.name === "switchCanvas" || request.name === "renameCanvas";
        let callSignal: AbortSignal | undefined;
        let cancel = () => {};
        try {
          workspaceSignal.throwIfAborted();
          signal?.throwIfAborted();
          const normalizedArgs = normalizeCanvasCallArgs(request.name, request.args);
          let normalizedRequest: CanvasToolCall = { name: request.name, args: normalizedArgs };
          if (normalizedRequest.name !== "switchCanvas" && Object.hasOwn(canvasSchemas, normalizedRequest.name) && normalizedRequest.args.canvasId !== undefined) {
            const { canvasId: targetId, ...args } = normalizedRequest.args;
            if (typeof targetId !== "string" || !targetId || targetId.length > 256) throw new Error("画布 ID 无效");
            const currentId = redirected?.id ?? options.getCanvasBinding().id;
            if (!redirected && currentId && normalizeCanvasPathId(targetId) === normalizeCanvasPathId(currentId)) {
              normalizedRequest = { name: normalizedRequest.name, args };
            } else {
              const targetSignal = AbortSignal.any([workspaceSignal, ...(signal ? [signal] : [])]);
              const target = await options.resolveCanvasContext?.(targetId, targetSignal);
              targetSignal.throwIfAborted();
              if (!target) throw new Error("目标画布不可用");
              return await target.call({ name: normalizedRequest.name, args }, targetSignal);
            }
          }
          if (redirected) return await redirected.call(normalizedRequest, signal);
          canvasSignal.throwIfAborted();
          // ACT: 转写按音频时长运行，复用 ASR 的停滞与收尾超时，不套用画布操作的总时限。
          callSignal = AbortSignal.any([workspaceSignal, ...(changesCanvas ? [] : [canvasSignal]), ...(normalizedRequest.name === "transcribeAudio" ? [] : [AbortSignal.timeout(normalizedRequest.name === "developPlugin" ? 360000 : 120000)]), ...(signal ? [signal] : [])]);
          callSignal.throwIfAborted();
          const executionSignal = callSignal;
          const pending = callQueue.then(async () => {
            executionSignal.throwIfAborted();
            canvasSignal.throwIfAborted();
            id = options.getCanvasBinding().id;
            const result = await execute(normalizedRequest, executionSignal, id);
            executionSignal.throwIfAborted();
            if (!isCanvasRead(normalizedRequest.name) && !["selectNodes", "transcribeAudio", "developPlugin", "saveNodesToAssets"].includes(normalizedRequest.name)) await options.flushSave();
            executionSignal.throwIfAborted();
            return result;
          });
          // 取消可以立即回传，但队列仍等待已开始的操作收尾，避免同画布交叉写入。
          callQueue = pending.then(() => {}, () => {});
          let result = await Promise.race([
            pending,
            new Promise<never>((_resolve, reject) => {
              cancel = () => reject(executionSignal.reason);
              executionSignal.addEventListener("abort", cancel, { once: true });
            }),
          ]);
          callSignal.throwIfAborted();
          if (changesCanvas) {
            // 释放原画布队列后再读取目标，避免切换/重命名时嵌套等待同一队列。
            const nextContext = await options.resolveCanvasContext?.(String(result), callSignal);
            callSignal.throwIfAborted();
            if (nextContext) {
              redirected = nextContext;
              return await nextContext.call({ name: "getCanvas", args: {} }, callSignal);
            }
            const binding = options.getCanvasBinding();
            if (binding.id !== result) throw Object.assign(new Error("画布已再次切换，请重新发送消息"), { code: "CANVAS_UNAVAILABLE" });
            id = binding.id;
            canvasSignal = binding.signal;
            result = await execute({ name: "getCanvas", args: {} }, callSignal, id);
          }
          canvasSignal.throwIfAborted();
          return result;
        } catch (error) {
          if (workspaceSignal.aborted) throw Object.assign(new Error("工作区已关闭或切换，本轮画布操作已停止"), { code: "WORKSPACE_UNAVAILABLE" });
          if (signal?.aborted) throw signal.reason;
          if (canvasSignal.aborted || callSignal?.aborted) {
            throw Object.assign(new Error(formatCanvasError(error, "画布已不可用，请重新发送消息")), {
              code: "CANVAS_UNAVAILABLE",
              ...(canvasSignal.aborted ? { canvasAborted: true } : {}),
            });
          }
          const formatted = formatCanvasError(error);
          if (error instanceof Error && error.message === formatted) throw error;
          throw new Error(formatted, { cause: error });
        } finally {
          callSignal?.removeEventListener("abort", cancel);
        }
      },
    };
  }

  async function addNodeAction(args: { type: string; position: XYPosition; label?: string }, signal: AbortSignal) {
    const available = options.availableNodes.value;
    const type = available.find(node => node.type === args.type)
      ?? (!args.type.startsWith("remote-") ? available.find(node => node.type === `remote-${args.type}`) : undefined);
    if (!type) {
      const supported = available.map(node => node.type).join("、");
      throw new Error(supported
        ? `节点类型 "${args.type}" 未启用或不存在。当前可用节点类型：${supported}`
        : "节点类型未启用或尚未加载，请先查询 getCanvas");
    }
    const id = crypto.randomUUID();
    flow.addNodes({ id, type: type.type, position: nodePosition(args.position), data: { label: args.label ?? type.label } });
    await nextTick();
    signal.throwIfAborted();
    return nodeInfo(id);
  }

  async function deleteNodesAction(nodeIds: string[], signal: AbortSignal) {
    const uniqueNodeIds = [...new Set(nodeIds)];
    const idSet = new Set(uniqueNodeIds);
    const nodes = uniqueNodeIds.map(findNode);
    nodes.forEach(node => {
      if (node.deletable === false) throw new Error(`节点不允许删除：${node.id}`);
      if (flow.getNodes.value.some(item => item.parentNode === node.id && !idSet.has(item.id))) {
        throw new Error(`请先删除此节点的子节点：${node.id}`);
      }
      if (flow.getConnectedEdges(node.id).some(edge => edge.deletable === false)) throw new Error(`节点存在不可删除的连接：${node.id}`);
    });
    for (const node of nodes) {
      await useNodeEvent(node.id, flow).emit("delete");
      signal.throwIfAborted();
      if (flow.findNode(node.id) !== node) throw new Error("节点已被替换，请重新查询画布");
    }
    const edgeIds = flow.getEdges.value.filter(edge => idSet.has(edge.source) || idSet.has(edge.target)).map(edge => edge.id);
    flow.removeNodes(uniqueNodeIds, true);
    await nextTick();
    return { nodeIds: uniqueNodeIds, removedEdgeIds: edgeIds.slice(0, 100), removedEdgeCount: edgeIds.length, truncated: edgeIds.length > 100 };
  }

  async function moveNodesAction(moves: { nodeId: string; position: XYPosition }[]) {
    moves.forEach(move => { if (findNode(move.nodeId).draggable === false) throw new Error(`节点不允许移动：${move.nodeId}`); });
    moves.forEach(move => flow.updateNode(move.nodeId, { position: nodePosition(move.position) }));
    await nextTick();
    return { nodes: moves.map(move => nodeInfo(move.nodeId)) };
  }

  async function renameNodesAction(renames: { nodeId: string; label: string }[]) {
    renames.forEach(rename => findNode(rename.nodeId));
    renames.forEach(rename => flow.updateNodeData(rename.nodeId, { label: rename.label }));
    await nextTick();
    return { nodes: renames.map(rename => nodeInfo(rename.nodeId)) };
  }

  async function resizeNodesAction(resizes: { nodeId: string; width: number; height: number }[]) {
    const targets = resizes.map(item => ({ item, node: findNode(item.nodeId) }));
    for (const { item, node } of targets) {
      const style = readStyleObject(typeof node.style === "function" ? node.style(node) : node.style);
      flow.updateNode(item.nodeId, {
        style: { ...style, width: `${item.width}px`, height: `${item.height}px` },
      });
      node.dimensions = { width: item.width, height: item.height };
    }
    await nextTick();
    flow.updateNodeInternals(resizes.map(item => item.nodeId));
    return { nodes: resizes.map(item => ({ ...nodeInfo(item.nodeId).node, width: item.width, height: item.height })) };
  }

  async function connectNodesAction(connections: { source: string; sourceHandle: string; target: string; targetHandle: string }[]) {
    const edges = [...flow.getEdges.value];
    const entries = connections.map(connection => {
      const sourceNode = findNode(connection.source);
      const targetNode = findNode(connection.target);
      if (!flow.nodesConnectable.value || sourceNode.connectable === false || targetNode.connectable === false) {
        throw new Error(`节点不允许连接：${connection.source} -> ${connection.target}`);
      }
      const existing = edges.find(edge => edge.source === connection.source && edge.target === connection.target
        && edge.sourceHandle === connection.sourceHandle && edge.targetHandle === connection.targetHandle);
      if (existing) return { id: existing.id, connection, isNew: false };
      if (!validateConnection(connection, { sourceNode, targetNode, nodes: flow.getNodes.value, edges })) {
        throw new Error(`连接无效：${connection.source} -> ${connection.target}，请检查端口方向、数据类型以及目标节点的连接规则`);
      }
      const id = crypto.randomUUID();
      // ACT: 候选边只参与本批校验，全部通过后再一次提交画布。
      edges.push({
        ...connection, id, type: "default", selected: false, data: {}, events: {}, sourceNode, targetNode,
        sourceX: sourceNode.computedPosition.x, sourceY: sourceNode.computedPosition.y,
        targetX: targetNode.computedPosition.x, targetY: targetNode.computedPosition.y,
      });
      return { id, connection, isNew: true };
    });
    flow.addEdges(entries.filter(entry => entry.isNew).map(entry => ({ id: entry.id, ...entry.connection })));
    await nextTick();
    return { edges: entries.map(entry => canvasEdgeSummary(flow.findEdge(entry.id)!)) };
  }

  async function deleteEdgesAction(edgeIds: string[]) {
    edgeIds.forEach(edgeId => {
      const edge = flow.findEdge(edgeId);
      if (!edge) throw new Error(`连线不存在：${edgeId}`);
      if (edge.deletable === false) throw new Error(`连线不允许删除：${edgeId}`);
    });
    const nodeIds = [...new Set(edgeIds.flatMap(id => {
      const edge = flow.findEdge(id)!;
      return [edge.source, edge.target];
    }))];
    flow.removeEdges(edgeIds);
    await nextTick();
    return { edgeIds, nodes: nodeIds.map(id => nodeInfo(id)) };
  }

  async function duplicateNodesAction(args: { nodeIds: string[]; withEdges: boolean; offset?: XYPosition }, signal: AbortSignal) {
    const selection = [...new Set(args.nodeIds)].map(findNode);
    const nodes = getSelectionTree(selection, flow.getNodes.value);
    const roots = getSelectionRoots(nodes, flow.getNodes.value);
    const rootIdsSet = new Set(roots.map(node => node.id));
    const bounds = measureNodesBounds(nodes);
    const ids = new Map(nodes.map(node => [node.id, crypto.randomUUID()]));
    const snapshot = flow.toObject();
    const savedNodes = new Map(snapshot.nodes.map(node => [node.id, node]));
    const incomingEdges = args.withEdges ? snapshot.edges.filter(edge => ids.has(edge.target)) : [];
    const offsetX = args.offset ? args.offset.x : bounds.width + 64;
    const offsetY = args.offset ? args.offset.y : 0;
    const copies = await Promise.all(nodes.map(async node => {
      const patch = await useNodeEvent(node.id, flow).emit("copy");
      signal.throwIfAborted();
      const saved = savedNodes.get(node.id)!;
      const copy = JSON.parse(JSON.stringify({ ...saved, data: { ...saved.data, ...patch } })) as Node;
      remapNodeReferences(copy, ids);
      Reflect.deleteProperty(copy, "initialized");
      copy.id = ids.get(node.id)!;
      copy.parentNode = ids.get(saved.parentNode ?? "") ?? saved.parentNode;
      copy.position = rootIdsSet.has(node.id)
        ? nodePosition({ x: saved.position.x + offsetX, y: saved.position.y + offsetY })
        : { x: saved.position.x, y: saved.position.y };
      copy.data = { ...copy.data, label: `${copy.data?.label || "未命名节点"} - 副本` };
      return copy;
    }));
    signal.throwIfAborted();
    if (nodes.some(node => flow.findNode(node.id) !== node)) throw new Error("节点已变化，请重新创建副本");
    const edges = incomingEdges.filter(edge => ids.has(edge.source) || flow.findNode(edge.source)).map(edge => ({
      ...JSON.parse(JSON.stringify(edge)),
      id: crypto.randomUUID(),
      source: ids.get(edge.source) ?? edge.source,
      target: ids.get(edge.target)!,
      selected: false,
    }));
    await options.batchHistory(async () => {
      signal.throwIfAborted();
      flow.addNodes(copies);
      if (edges.length) flow.addEdges(edges);
    });
    await nextTick();
    const createdRootIds = roots.map(node => ids.get(node.id)!);
    return {
      idMap: Object.fromEntries(ids),
      rootIds: createdRootIds,
      nodeIds: [...ids.values()],
      nodes: createdRootIds.map(id => nodeInfo(id).node),
      copiedEdgeCount: edges.length,
    };
  }

  async function groupNodesAction(args: { nodeIds: string[]; label?: string; color?: string; opacity?: number }, signal: AbortSignal) {
    const selection = [...new Set(args.nodeIds)].map(findNode);
    const roots = getSelectionRoots(selection, flow.getNodes.value);
    if (!roots.length) throw new Error("请至少指定一个有效节点进行打组");
    const rootIds = new Set(roots.map(node => node.id));
    const bounds = measureNodesBounds(roots);
    const parentNode = roots.every(node => node.parentNode === roots[0]!.parentNode) ? roots[0]!.parentNode : undefined;
    const parentPosition = flow.findNode(parentNode)?.computedPosition ?? { x: 0, y: 0 };
    const position = { x: bounds.x - 24, y: bounds.y - 40 };
    const id = crypto.randomUUID();
    const style: Record<string, string> = {
      width: `${Math.round(bounds.width + 48)}px`,
      height: `${Math.round(bounds.height + 64)}px`,
    };
    if (args.color) style["--groupColor"] = args.color;
    if (args.opacity !== undefined) style["--groupOpacity"] = `${args.opacity}%`;
    const group: Node = {
      id,
      type: "canvasGroup",
      parentNode,
      position: { x: position.x - parentPosition.x, y: position.y - parentPosition.y },
      style,
      connectable: false,
      expandParent: false,
      data: { label: args.label ?? "分组" },
    };
    await options.batchHistory(async () => {
      signal.throwIfAborted();
      const nodes: Node[] = flow.getNodes.value.map(node => rootIds.has(node.id) ? {
        ...node,
        parentNode: id,
        position: {
          x: (Number.isFinite(node.computedPosition?.x) ? node.computedPosition.x : node.position.x) - position.x,
          y: (Number.isFinite(node.computedPosition?.y) ? node.computedPosition.y : node.position.y) - position.y,
        },
        extent: undefined,
        expandParent: false,
      } : node);
      const firstIndex = nodes.findIndex(node => rootIds.has(node.id));
      nodes.splice(firstIndex < 0 ? nodes.length : firstIndex, 0, group);
      flow.setNodes(nodes);
    });
    await nextTick();
    flow.updateNodeInternals([id, ...rootIds]);
    return { groupId: id, group: nodeInfo(id).node, memberIds: roots.map(node => node.id) };
  }

  async function ungroupNodesAction(groupIds: string[], signal: AbortSignal) {
    const groups = new Map<string, GraphNode>();
    for (const id of new Set(groupIds)) {
      const node = findNode(id);
      if (node.type !== "canvasGroup") throw new Error(`节点 ${id} 不是分组节点`);
      groups.set(id, node);
    }
    const promoted: string[] = [];
    await options.batchHistory(async () => {
      signal.throwIfAborted();
      for (const node of flow.getNodes.value) {
        if (!node.parentNode || !groups.has(node.parentNode) || groups.has(node.id)) continue;
        const visited = new Set<string>();
        let parentNode: string | undefined = node.parentNode;
        while (parentNode && groups.has(parentNode) && !visited.has(parentNode)) {
          visited.add(parentNode);
          parentNode = groups.get(parentNode)!.parentNode;
        }
        if (parentNode && visited.has(parentNode)) parentNode = undefined;
        const parentPosition = flow.findNode(parentNode)?.computedPosition ?? { x: 0, y: 0 };
        flow.updateNode(node.id, {
          parentNode,
          position: { x: node.computedPosition.x - parentPosition.x, y: node.computedPosition.y - parentPosition.y },
          extent: undefined,
          expandParent: false,
        });
        promoted.push(node.id);
      }
      flow.removeNodes([...groups.keys()], true, false);
    });
    await nextTick();
    if (promoted.length) flow.updateNodeInternals(promoted);
    return { removedGroupIds: [...groups.keys()], promotedNodeIds: promoted };
  }

  async function mergeGroupsAction(args: { groupIds: string[]; label?: string }, signal: AbortSignal) {
    const rawGroups = [...new Set(args.groupIds)].map(id => {
      const node = findNode(id);
      if (node.type !== "canvasGroup") throw new Error(`节点 ${id} 不是分组节点`);
      return node;
    });
    const groups = getSelectionRoots(rawGroups, flow.getNodes.value);
    if (groups.length < 2) throw new Error("请至少提供两个顶层分组进行合并");
    const first = groups[0]!;
    const groupIds = new Set(groups.map(node => node.id));
    const bounds = measureNodesBounds(groups);
    const parentNode = groups.every(node => node.parentNode === first.parentNode) ? first.parentNode : undefined;
    const parentPosition = flow.findNode(parentNode)?.computedPosition ?? { x: 0, y: 0 };
    const style = readStyleObject(typeof first.style === "function" ? first.style(first) : first.style);
    const merged: GraphNode = {
      ...first,
      parentNode,
      position: { x: bounds.x - parentPosition.x, y: bounds.y - parentPosition.y },
      dimensions: { width: bounds.width, height: bounds.height },
      style: { ...style, width: `${Math.round(bounds.width)}px`, height: `${Math.round(bounds.height)}px` },
      data: { ...first.data, ...(args.label ? { label: args.label } : {}) },
    };
    await options.batchHistory(async () => {
      signal.throwIfAborted();
      const nodes: Node[] = flow.getNodes.value.flatMap(node => {
        if (groupIds.has(node.id)) return [];
        return node.parentNode && groupIds.has(node.parentNode) ? [{
          ...node,
          parentNode: first.id,
          position: { x: node.computedPosition.x - bounds.x, y: node.computedPosition.y - bounds.y },
          extent: undefined,
          expandParent: false,
        }] : [node];
      });
      const firstChild = nodes.findIndex(node => node.parentNode === first.id);
      nodes.splice(firstChild < 0 ? nodes.length : firstChild, 0, merged);
      flow.setNodes(nodes);
    });
    await nextTick();
    flow.updateNodeInternals([first.id]);
    return {
      groupId: first.id,
      group: nodeInfo(first.id).node,
      removedGroupIds: [...groupIds].filter(id => id !== first.id),
    };
  }

  async function setGroupStyleAction(args: { groupId: string; label?: string; color?: string; opacity?: number; width?: number; height?: number }, signal: AbortSignal) {
    const group = findNode(args.groupId);
    if (group.type !== "canvasGroup") throw new Error(`节点 ${args.groupId} 不是分组节点`);
    const existing = typeof group.style === "function" ? group.style(group) : group.style;
    const nextStyle: Record<string, string> = readStyleObject(existing);
    if (args.color !== undefined) nextStyle["--groupColor"] = args.color;
    if (args.opacity !== undefined) nextStyle["--groupOpacity"] = `${args.opacity}%`;
    if (args.width !== undefined) nextStyle.width = `${args.width}px`;
    if (args.height !== undefined) nextStyle.height = `${args.height}px`;
    await options.batchHistory(async () => {
      signal.throwIfAborted();
      if (args.label !== undefined) flow.updateNodeData(args.groupId, { label: args.label });
      flow.updateNode(args.groupId, { style: nextStyle });
      if (args.width !== undefined || args.height !== undefined) {
        group.dimensions = {
          width: args.width ?? group.dimensions.width,
          height: args.height ?? group.dimensions.height,
        };
      }
    });
    await nextTick();
    flow.updateNodeInternals([args.groupId]);
    return { group: nodeInfo(args.groupId).node, style: nextStyle };
  }

  async function arrangeNodesAction(nodeIds: string[], mode: ArrangeSelectionMode, signal: AbortSignal) {
    const targets = [...new Set(nodeIds)].map(findNode);
    await nextTick();
    signal.throwIfAborted();
    for (const node of targets) {
      if (!Number.isFinite(node.dimensions.width) || node.dimensions.width <= 0 || !Number.isFinite(node.dimensions.height) || node.dimensions.height <= 0) {
        node.dimensions = {
          width: Number.isFinite(node.dimensions.width) && node.dimensions.width > 0 ? node.dimensions.width : 320,
          height: Number.isFinite(node.dimensions.height) && node.dimensions.height > 0 ? node.dimensions.height : 240,
        };
      }
    }
    await options.batchHistory(async () => {
      signal.throwIfAborted();
      arrangeSelection(flow, targets, mode);
    });
    await nextTick();
    return { mode, nodes: targets.map(node => nodeInfo(node.id).node) };
  }

  async function saveNodesToAssetsAction(args: { nodeIds: string[]; folder?: string }, signal: AbortSignal) {
    const directory = workspaceStore.project?.directory;
    if (!directory) throw new Error("请先打开项目工作区");
    const targetNodes = [...new Set(args.nodeIds)].map(findNode);
    const folder = args.folder ? normalizeRelativePath(args.folder, "素材库目标文件夹") : ".";
    if (folder !== ".") {
      const parts = folder.split("/");
      for (let index = 0; index < parts.length; index++) {
        signal.throwIfAborted();
        const prefix = parts.slice(0, index + 1).join("/");
        await axios.post("/api/assets/mkdir", { path: prefix }, { signal }).catch(error => {
          const code = axios.isAxiosError(error) ? (error.response?.data as { data?: { code?: string } } | undefined)?.data?.code : undefined;
          if (code === "EEXIST") return;
          throw error;
        });
      }
    }
    const { data: listResp } = await axios.get<{ data?: { entries?: AssetEntry[] } }>("/api/assets/list", { signal });
    signal.throwIfAborted();
    const existingNames = new Set(findAssetDirectoryEntries(listResp?.data?.entries ?? [], folder).map(entry => entry.name.toLocaleLowerCase()));
    const workspaceFiles = useWorkspaceFiles(directory);
    const saved: { nodeId: string; label: string; assetPath: string; mimeType: string }[] = [];
    const skippedNodeIds: string[] = [];

    for (const node of targetNodes) {
      signal.throwIfAborted();
      const rawLabel = typeof node.data?.label === "string" && node.data.label.trim() ? node.data.label.trim() : node.id;
      const assetOutputs = getAssetOutputs(node.data ?? {});
      const entries: { label: string; output: NodeOutput }[] = assetOutputs.length
        ? assetOutputs.map(item => ({ label: assetOutputs.length > 1 ? `${rawLabel} - ${item.label}` : rawLabel, output: item.output }))
        : typeof node.data?.textSnapshot === "string" && node.data.textSnapshot.trim()
          ? [{ label: rawLabel, output: { dataType: "STRING", value: node.data.textSnapshot } }]
          : [];
      if (!entries.length) {
        skippedNodeIds.push(node.id);
        continue;
      }
      for (const entry of entries) {
        signal.throwIfAborted();
        const base = entry.label.replace(/[\\/]/g, "_").slice(0, 120) || "asset";
        const extension = outputExtension(entry.output);
        let fileName = `${base}${extension}`;
        for (let number = 2; existingNames.has(fileName.toLocaleLowerCase()); number++) {
          fileName = `${base} (${number})${extension}`;
        }
        existingNames.add(fileName.toLocaleLowerCase());
        const assetPath = folder === "." ? fileName : `${folder}/${fileName}`;
        const content = typeof entry.output.value === "object"
          ? await workspaceFiles.read(entry.output.value.url)
          : new Blob([String(entry.output.value)], { type: "text/plain;charset=utf-8" });
        signal.throwIfAborted();
        await axios.put("/api/assets/save", content, {
          params: { path: assetPath },
          headers: { "Content-Type": "application/octet-stream" },
          signal,
        });
        saved.push({
          nodeId: node.id,
          label: entry.label,
          assetPath,
          mimeType: typeof entry.output.value === "object" ? entry.output.value.mimeType : "text/plain",
        });
      }
    }
    return { savedCount: saved.length, skippedNodeIds, saved };
  }

  async function importToCanvasAction(args: { items: { sourceKind: "workspace" | "asset"; path: string; position?: XYPosition; label?: string }[] }, signal: AbortSignal) {
    const directory = workspaceStore.project?.directory;
    if (!directory) throw new Error("请先打开项目工作区");
    const workspaceFiles = useWorkspaceFiles(directory);
    const existing = options.nodes.value;
    const baseX = existing.length ? Math.max(...existing.map(node => (Number.isFinite(node.computedPosition?.x) ? node.computedPosition.x : node.position.x) + (node.dimensions.width || 320))) + 80 : 120;
    const baseY = existing.length ? Math.min(...existing.map(node => (Number.isFinite(node.computedPosition?.y) ? node.computedPosition.y : node.position.y))) : 120;
    const createdNodes: Node[] = [];
    const uploadedNodeIds: string[] = [];
    let committed = false;

    try {
      for (const [index, item] of args.items.entries()) {
        signal.throwIfAborted();
        const normalizedPath = normalizeRelativePath(item.path, item.sourceKind === "asset" ? "素材库文件" : "工作区文件");
        const fileName = normalizedPath.split("/").at(-1)!;
        let buffer: ArrayBuffer;
        let contentType = "";
        if (item.sourceKind === "asset") {
          const response = await axios.get<ArrayBuffer>("/api/assets/read", {
            params: { path: normalizedPath },
            responseType: "arraybuffer",
            signal,
          });
          buffer = response.data;
          contentType = String(response.headers["content-type"] || "");
        } else {
          buffer = await workspaceFiles.read(normalizedPath);
        }
        signal.throwIfAborted();
        const file = new File([buffer], fileName, { type: contentType });
        const { mimeType, kind, type } = getCanvasFileType(file);
        if (!kind || !type) throw new Error(`${fileName}：该文件类型暂不支持导入画布`);
        if (kind !== "text" && !buffer.byteLength) throw new Error(`${fileName}：媒体文件不能为空`);
        if (!options.availableNodes.value.some(node => node.type === type)) throw new Error(`${fileName}：请先启用对应的基础节点 ${type}`);
        const id = crypto.randomUUID();
        const position = nodePosition(item.position ?? { x: baseX + (index % 3) * 380, y: baseY + Math.floor(index / 3) * 320 });
        const label = item.label ?? fileName;
        if (kind === "text") {
          const text = await file.text();
          createdNodes.push({
            id,
            type,
            position,
            data: { label, textSnapshot: text, outputs: { text: { dataType: "STRING", value: text } } },
          });
        } else {
          const copiedPath = await uploadNodeFile(workspaceFiles, id, file);
          uploadedNodeIds.push(id);
          const output: NodeOutput = {
            dataType: kind === "image" ? "IMAGE" : kind === "audio" ? "AUDIO" : "VIDEO",
            value: { url: copiedPath, mimeType },
          };
          createdNodes.push({
            id,
            type,
            position,
            data: { label, outputs: { [kind]: output } },
          });
        }
      }
      await options.batchHistory(async () => {
        signal.throwIfAborted();
        flow.addNodes(createdNodes);
        committed = true;
      });
      await nextTick();
      const createdIds = createdNodes.map(node => node.id);
      return { nodeIds: createdIds, nodes: createdIds.map(id => nodeInfo(id).node) };
    } finally {
      if (!committed && uploadedNodeIds.length) {
        await Promise.allSettled(uploadedNodeIds.map(nodeId => workspaceFiles.remove(`assets/${nodeId}`, true)));
      }
    }
  }

  async function batchCanvasAction(args: { steps: BatchCanvasStep[]; fitView?: boolean }, signal: AbortSignal) {
    const aliases = new Map<string, string>();
    const stepResults: { index: number; op: BatchCanvasStep["op"]; result: unknown }[] = [];

    function resolveRef(value: string) {
      if (!value.startsWith("$ref:")) return value;
      const alias = value.slice(5);
      const resolved = aliases.get(alias);
      if (!resolved) throw new Error(`batchCanvas 步骤引用了未定义的别名：${value}`);
      return resolved;
    }

    for (const [index, step] of args.steps.entries()) {
      signal.throwIfAborted();
      let result: unknown;
      try {
        switch (step.op) {
          case "addNode": {
            const added = await addNodeAction({ type: step.type, position: step.position, label: step.label }, signal);
            if (step.alias) aliases.set(step.alias, added.node.id);
            result = added;
            break;
          }
          case "connectNodes": {
            result = await connectNodesAction(step.connections.map(connection => ({
              ...connection,
              source: resolveRef(connection.source),
              target: resolveRef(connection.target),
            })));
            break;
          }
          case "moveNodes": {
            result = await moveNodesAction(step.moves.map(move => ({ ...move, nodeId: resolveRef(move.nodeId) })));
            break;
          }
          case "renameNodes": {
            result = await renameNodesAction(step.renames.map(rename => ({ ...rename, nodeId: resolveRef(rename.nodeId) })));
            break;
          }
          case "resizeNodes": {
            result = await resizeNodesAction(step.resizes.map(resize => ({ ...resize, nodeId: resolveRef(resize.nodeId) })));
            break;
          }
          case "deleteNodes": {
            result = await deleteNodesAction(step.nodeIds.map(resolveRef), signal);
            break;
          }
          case "deleteEdges": {
            result = await deleteEdgesAction(step.edgeIds);
            break;
          }
          case "groupNodes": {
            const grouped = await groupNodesAction({
              nodeIds: step.nodeIds.map(resolveRef),
              label: step.label,
              color: step.color,
              opacity: step.opacity,
            }, signal);
            if (step.alias) aliases.set(step.alias, grouped.groupId);
            result = grouped;
            break;
          }
          case "ungroupNodes": {
            result = await ungroupNodesAction(step.groupIds.map(resolveRef), signal);
            break;
          }
          case "arrangeNodes": {
            result = await arrangeNodesAction(step.nodeIds.map(resolveRef), step.mode, signal);
            break;
          }
          case "nodeTools": {
            if (!isNodeToolAllowed(step.name, agentNodeToolPermissions.value)) {
              throw new Error(`Agent 已禁止调用节点函数 ${step.name}，请在顶部节点工具控制中调整权限`);
            }
            const targetId = resolveRef(step.nodeId);
            findNode(targetId);
            await nextTick();
            await waitForNodeToolRegistration(targetId, step.name, signal);
            result = await getNodeTools().call({ nodeId: targetId, name: step.name, args: step.args }, signal);
            break;
          }
        }
      } catch (error) {
        if (signal.aborted) throw error;
        const createdSummary = aliases.size ? `（此前已创建节点：${JSON.stringify(Object.fromEntries(aliases))}）` : "";
        throw new Error(`batchCanvas 第 ${index + 1} 步（${step.op}）失败：${formatCanvasError(error)}${createdSummary}`, { cause: error });
      }
      stepResults.push({ index, op: step.op, result });
    }

    let fitted = false;
    if (args.fitView) {
      await nextTick();
      signal.throwIfAborted();
      const targetIds = options.nodes.value.map(node => node.id);
      if (targetIds.length) {
        flow.updateNodeInternals(targetIds);
        fitted = await flow.fitView({ nodes: targetIds, padding: 0.2, duration: 0 });
      }
    }
    return {
      aliases: Object.fromEntries(aliases),
      steps: stepResults,
      ...(args.fitView ? { fitted } : {}),
    };
  }

  async function execute(request: CanvasToolCall, signal: AbortSignal, canvasId: string): Promise<unknown> {
    signal.throwIfAborted();
    if (!canvasId && !["getCanvas", "addCanvas", "switchCanvas", "developPlugin"].includes(request.name)) {
      throw new Error("当前未打开画布。请先调用 getCanvas({ include: [\"canvases\"] }) 获取画布列表并传入 canvasId，或调用 switchCanvas / addCanvas 打开画布");
    }
    if (isCanvasRead(request.name)) {
      await nextTick();
      signal.throwIfAborted();
      return readCanvas(request, canvasId, signal);
    }
    switch (request.name) {
      case "developPlugin": {
        throw new Error("当前版本已禁用插件开发安装与市场上传");
      }
      case "transcribeAudio": {
        const { path, lang } = asrRequestSchema.parse(request.args);
        if (!isBrowserAudioAsrSupported()) throw new Error("当前浏览器或 WebView 不支持音频文件语音识别");
        const directory = workspaceStore.project?.directory;
        if (!directory) throw new Error("请先选择工作目录");
        const content = await useWorkspaceFiles(directory).read(path);
        signal.throwIfAborted();
        if (!content.byteLength) throw new Error("音频不能为空");
        const url = URL.createObjectURL(new Blob([content]));
        try {
          return await transcribeBrowserAudio(url, { lang, signal });
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      case "addCanvas": {
        const { name } = canvasSchemas.addCanvas.parse(request.args);
        return options.menu().addCanvas(name, signal);
      }
      case "switchCanvas": {
        const { canvasId: targetId } = canvasSchemas.switchCanvas.parse(request.args);
        await options.menu().switchCanvas(targetId, signal);
        return targetId;
      }
      case "renameCanvas": {
        const { canvasId: targetId = canvasId, name } = canvasSchemas.renameCanvas.parse(request.args);
        const nextName = name.trim();
        const renamedId = options.menu().peekCanvases().find(canvas => canvas.id === targetId)?.name === nextName
          ? targetId : `${targetId.slice(0, targetId.lastIndexOf("/") + 1)}${nextName}.json`;
        await options.menu().renameCanvas(targetId, nextName, signal);
        return targetId === canvasId ? renamedId : canvasId;
      }
      case "addNode": {
        const args = canvasSchemas.addNode.parse(request.args);
        return addNodeAction(args, signal);
      }
      case "deleteNodes": {
        const { nodeIds } = canvasSchemas.deleteNodes.parse(request.args);
        return deleteNodesAction(nodeIds, signal);
      }
      case "moveNodes": {
        const { moves } = canvasSchemas.moveNodes.parse(request.args);
        return moveNodesAction(moves);
      }
      case "renameNodes": {
        const { renames } = canvasSchemas.renameNodes.parse(request.args);
        return renameNodesAction(renames);
      }
      case "resizeNodes": {
        const { resizes } = canvasSchemas.resizeNodes.parse(request.args);
        return resizeNodesAction(resizes);
      }
      case "connectNodes": {
        const { connections } = canvasSchemas.connectNodes.parse(request.args);
        return connectNodesAction(connections);
      }
      case "deleteEdges": {
        const { edgeIds } = canvasSchemas.deleteEdges.parse(request.args);
        return deleteEdgesAction(edgeIds);
      }
      case "selectNodes": {
        const { nodeIds } = canvasSchemas.selectNodes.parse(request.args);
        const nodes = nodeIds.map(findNode);
        if (nodes.some(node => node.selectable === false)) throw new Error("节点不允许选择");
        flow.removeSelectedElements();
        flow.addSelectedNodes(nodes);
        await nextTick();
        const selected = flow.getSelectedNodes.value;
        return { selectedNodeIds: selected.slice(0, 100).map(node => node.id), selectedCount: selected.length, truncated: selected.length > 100 };
      }
      case "arrangeCanvas": {
        canvasSchemas.arrangeCanvas.parse(request.args);
        const { arrangedNodeIds, viewport } = await arrangeCanvas(flow, signal, () => options.nodes.value);
        return { arrangedNodeIds: arrangedNodeIds.slice(0, 100), arrangedCount: arrangedNodeIds.length, truncated: arrangedNodeIds.length > 100, viewport };
      }
      case "arrangeNodes": {
        const { nodeIds, mode } = canvasSchemas.arrangeNodes.parse(request.args);
        return arrangeNodesAction(nodeIds, mode, signal);
      }
      case "fitCanvas": {
        const { nodeIds } = canvasSchemas.fitCanvas.parse(request.args);
        const explicitNodeIds = nodeIds?.length ? nodeIds : undefined;
        explicitNodeIds?.forEach(findNode);
        await nextTick();
        signal.throwIfAborted();
        const targetIds = explicitNodeIds ?? options.nodes.value.map(node => node.id);
        flow.updateNodeInternals(targetIds);
        const fitted = await flow.fitView({ nodes: targetIds, padding: 0.2, duration: 0 });
        signal.throwIfAborted();
        return { fitted, nodeIds: explicitNodeIds?.slice(0, 100), nodeCount: targetIds.length, truncated: (explicitNodeIds?.length ?? 0) > 100, viewport: { ...flow.viewport.value } };
      }
      case "duplicateNodes": {
        const args = canvasSchemas.duplicateNodes.parse(request.args);
        return duplicateNodesAction(args, signal);
      }
      case "groupNodes": {
        const args = canvasSchemas.groupNodes.parse(request.args);
        return groupNodesAction(args, signal);
      }
      case "ungroupNodes": {
        const { groupIds } = canvasSchemas.ungroupNodes.parse(request.args);
        return ungroupNodesAction(groupIds, signal);
      }
      case "mergeGroups": {
        const args = canvasSchemas.mergeGroups.parse(request.args);
        return mergeGroupsAction(args, signal);
      }
      case "setGroupStyle": {
        const args = canvasSchemas.setGroupStyle.parse(request.args);
        return setGroupStyleAction(args, signal);
      }
      case "canvasHistory": {
        const { action } = canvasSchemas.canvasHistory.parse(request.args);
        const applied = action === "undo" ? options.history.canUndo() : options.history.canRedo();
        if (applied) {
          if (action === "undo") await options.history.undo();
          else await options.history.redo();
        }
        return { action, applied, canUndo: options.history.canUndo(), canRedo: options.history.canRedo() };
      }
      case "saveNodesToAssets": {
        const args = canvasSchemas.saveNodesToAssets.parse(request.args);
        return saveNodesToAssetsAction(args, signal);
      }
      case "importToCanvas": {
        const args = canvasSchemas.importToCanvas.parse(request.args);
        return importToCanvasAction(args, signal);
      }
      case "batchCanvas": {
        const args = canvasSchemas.batchCanvas.parse(request.args);
        return batchCanvasAction(args, signal);
      }
      case "nodeTools": {
        const args = canvasSchemas.nodeTools.parse(request.args);
        if (!isNodeToolAllowed(args.name, agentNodeToolPermissions.value)) throw new Error(`Agent 已禁止调用节点函数 ${args.name}，请在顶部节点工具控制中调整权限`);
        findNode(args.nodeId);
        await nextTick();
        await waitForNodeToolRegistration(args.nodeId, args.name, signal);
        return getNodeTools().call(args, signal);
      }
      default: throw new Error(`未知画布操作：${request.name}`);
    }
  }
}
