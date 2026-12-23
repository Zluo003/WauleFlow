import type { Edge, GraphNode } from "@vue-flow/core";
import { isNodeToolAllowed, type CanvasSnapshot, type CanvasSnapshotEdge, type CanvasSnapshotNode, type CanvasSnapshotPort, type NodeToolPermissions } from "@wauleflow/tool-canvas/runtime";
import type { NodeToolInfo, NodeToolsContext } from "@wauleflow/tools-scaffold/runtime";

const maxSnapshotNodes = 50;
const maxSnapshotEdges = 100;
const maxSnapshotNodeTypes = 40;
const maxSnapshotSelected = 100;
const maxSnapshotPorts = 32;
const maxPreloadedNodes = 12;
const maxPreloadedTools = 1000;
const maxSummaryTextLength = 160;

function truncateText(value: string, maxLength = maxSummaryTextLength) {
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return truncateText(value);
  if (depth >= 2 || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    const items = value.slice(0, 12).map(item => sanitizeJsonValue(item, depth + 1)).filter(item => item !== undefined);
    return items;
  }
  const result: Record<string, unknown> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(value)) {
    if (count >= 12) break;
    const sanitized = sanitizeJsonValue(entry, depth + 1);
    if (sanitized !== undefined) {
      result[key] = sanitized;
      count++;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

function extractPorts(data: Record<string, unknown>): CanvasSnapshotPort[] | undefined {
  const handles = data.handles;
  if (!Array.isArray(handles) || !handles.length) return undefined;
  const ports: CanvasSnapshotPort[] = [];
  for (const raw of handles) {
    if (ports.length >= maxSnapshotPorts) break;
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim().slice(0, 128) : "";
    const type = item.type === "source" || item.type === "target" ? item.type : undefined;
    let dataType: string | string[] | undefined;
    if (typeof item.dataType === "string" && item.dataType.trim()) {
      dataType = item.dataType.trim().slice(0, 64);
    } else if (Array.isArray(item.dataType)) {
      const list = item.dataType
        .filter((entry): entry is string => typeof entry === "string" && !!entry.trim())
        .slice(0, 16)
        .map(entry => entry.trim().slice(0, 64));
      if (list.length) dataType = list;
    }
    if (!id || !type || !dataType) continue;
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 200) : undefined;
    ports.push({ id, type, dataType, ...(label ? { label } : {}) });
  }
  return ports.length ? ports : undefined;
}

function extractOutputSummary(data: Record<string, unknown>): Record<string, unknown> | undefined {
  const summary: Record<string, unknown> = {};
  const outputs = data.outputs;
  if (outputs && typeof outputs === "object" && !Array.isArray(outputs)) {
    for (const [key, raw] of Object.entries(outputs as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object") continue;
      const entry = raw as { dataType?: unknown; value?: unknown };
      if (typeof entry.value === "string") {
        if (entry.value.trim()) summary[key] = truncateText(entry.value.trim());
      } else if (entry.value && typeof entry.value === "object") {
        const media = entry.value as { url?: unknown; mimeType?: unknown };
        if (typeof media.url === "string" && media.url) {
          summary[key] = {
            url: truncateText(media.url, 240),
            ...(typeof media.mimeType === "string" && media.mimeType ? { mimeType: media.mimeType.slice(0, 64) } : {}),
          };
        }
      } else if (typeof entry.value === "number" || typeof entry.value === "boolean") {
        summary[key] = entry.value;
      }
    }
  }
  if (!summary.text && typeof data.textSnapshot === "string" && data.textSnapshot.trim()) {
    summary.text = truncateText(data.textSnapshot.trim());
  }
  return Object.keys(summary).length ? summary : undefined;
}

function extractConfigSummary(data: Record<string, unknown>): Record<string, unknown> | undefined {
  const keys = [
    "model", "size", "ratio", "resolution", "duration", "mode", "audio", "voice", "speed", "prompt", "other",
    "sunoMusic", "audioMode", "voiceDesign", "musicTracks",
    "midjourneyGrid", "draftVideo", "retake", "clipStart", "clipLength", "otherClips", "retakeClips",
  ] as const;
  const summary: Record<string, unknown> = {};
  for (const key of keys) {
    if (!Object.hasOwn(data, key)) continue;
    const value = data[key];
    if (value === undefined || value === null || value === "") continue;
    if (typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) continue;
    const sanitized = sanitizeJsonValue(value, 0);
    if (sanitized !== undefined) summary[key] = sanitized;
  }
  return Object.keys(summary).length ? summary : undefined;
}

export function buildCanvasSnapshot(options: {
  nodes: readonly GraphNode[];
  edges: readonly Edge[];
  selectedNodeIds: readonly string[];
  availableNodeTypes: readonly { type: string; label: string }[];
  focusNodeIds?: readonly string[];
}): CanvasSnapshot {
  const priorityIds = new Set<string>([...(options.focusNodeIds ?? []), ...options.selectedNodeIds]);
  const orderedNodes = priorityIds.size
    ? [...options.nodes.filter(node => priorityIds.has(node.id)), ...options.nodes.filter(node => !priorityIds.has(node.id))]
    : [...options.nodes];
  const pickedNodes = orderedNodes.slice(0, maxSnapshotNodes);
  const pickedNodeIds = new Set(pickedNodes.map(node => node.id));

  const nodes: CanvasSnapshotNode[] = pickedNodes.map(node => {
    const data = (node.data && typeof node.data === "object" ? node.data : {}) as Record<string, unknown>;
    const rawLabel = typeof data.label === "string" ? data.label : typeof node.label === "string" ? node.label : node.id;
    const ports = extractPorts(data);
    const outputSummary = extractOutputSummary(data);
    const configSummary = extractConfigSummary(data);
    return {
      id: node.id.slice(0, 256),
      type: (node.type || "unknown").slice(0, 256),
      label: rawLabel.slice(0, 200),
      position: {
        x: Number.isFinite(node.position.x) ? Math.round(node.position.x) : 0,
        y: Number.isFinite(node.position.y) ? Math.round(node.position.y) : 0,
      },
      ...(typeof node.parentNode === "string" && node.parentNode ? { parentNode: node.parentNode.slice(0, 256) } : {}),
      ...(node.selected ? { selected: true } : {}),
      ...(ports ? { ports } : {}),
      ...(outputSummary ? { outputSummary } : {}),
      ...(configSummary ? { configSummary } : {}),
    };
  });

  const orderedEdges = options.edges.length > maxSnapshotEdges
    ? [
      ...options.edges.filter(edge => pickedNodeIds.has(edge.source) && pickedNodeIds.has(edge.target)),
      ...options.edges.filter(edge => !(pickedNodeIds.has(edge.source) && pickedNodeIds.has(edge.target))),
    ]
    : [...options.edges];
  const edges: CanvasSnapshotEdge[] = orderedEdges.slice(0, maxSnapshotEdges).map(edge => ({
    id: edge.id.slice(0, 256),
    source: edge.source.slice(0, 256),
    ...(typeof edge.sourceHandle === "string" && edge.sourceHandle ? { sourceHandle: edge.sourceHandle.slice(0, 128) } : {}),
    target: edge.target.slice(0, 256),
    ...(typeof edge.targetHandle === "string" && edge.targetHandle ? { targetHandle: edge.targetHandle.slice(0, 128) } : {}),
  }));

  return {
    totalNodes: options.nodes.length,
    totalEdges: options.edges.length,
    selectedNodeIds: options.selectedNodeIds.slice(0, maxSnapshotSelected).map(id => id.slice(0, 256)),
    availableNodeTypes: options.availableNodeTypes.slice(0, maxSnapshotNodeTypes).map(item => ({
      type: item.type.slice(0, 256),
      label: item.label.slice(0, 200),
    })),
    nodes,
    edges,
    ...(options.nodes.length > maxSnapshotNodes ? { truncatedNodes: true } : {}),
    ...(options.edges.length > maxSnapshotEdges ? { truncatedEdges: true } : {}),
  };
}

export function collectPreloadedNodeTools(options: {
  nodes: readonly GraphNode[];
  selectedNodeIds: readonly string[];
  focusNodeIds?: readonly string[];
  findNode(id: string): GraphNode | undefined;
  nodeTools: NodeToolsContext;
  permissions: NodeToolPermissions;
}): NodeToolInfo[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || seen.has(id) || candidates.length >= maxPreloadedNodes) return;
    if (!options.findNode(id)) return;
    seen.add(id);
    candidates.push(id);
  };
  for (const id of options.focusNodeIds ?? []) push(id);
  for (const id of options.selectedNodeIds) push(id);
  // ACT: 用户未选中也未 @ 提及节点时，若画布节点较少则顺带预载前 4 个非分组节点工具，确保单步口令零轮次直达。
  if (!candidates.length) {
    for (const node of options.nodes) {
      if (node.type === "canvasGroup") continue;
      push(node.id);
      if (candidates.length >= 4) break;
    }
  }
  if (!candidates.length) return [];
  const result: NodeToolInfo[] = [];
  for (const tool of options.nodeTools.list(candidates)) {
    if (result.length >= maxPreloadedTools) break;
    if (!isNodeToolAllowed(tool.name, options.permissions)) continue;
    result.push({
      nodeId: tool.nodeId.slice(0, 256),
      name: tool.name,
      ...(tool.nodeLabel ? { nodeLabel: tool.nodeLabel.slice(0, 200) } : {}),
      description: tool.description.slice(0, 4000),
      parameters: tool.parameters,
    });
  }
  return result;
}
