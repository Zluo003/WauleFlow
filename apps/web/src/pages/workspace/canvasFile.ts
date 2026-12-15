import axios from "axios";
import type useWorkspaceFiles from "@/lib/workspaceFiles";

type CanvasAssetNode = { id: string; data?: unknown };

export function getCanvasAssetDirectories(nodes: CanvasAssetNode[], retainedNodes: CanvasAssetNode[]) {
  const retained = new Set(retainedNodes.map(node => node.id.toLowerCase()));
  const pending = retainedNodes.map(node => node.data);
  const visited = new WeakSet<object>();
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string") {
      const parts = value.replaceAll("\\", "/").split("/").filter(part => part && part !== ".");
      if (parts[0]?.toLowerCase() === "assets" && parts[1] && !parts.includes("..")) retained.add(parts[1].toLowerCase());
    } else if (value && typeof value === "object" && !visited.has(value)) {
      visited.add(value);
      for (const item of Object.values(value)) pending.push(item);
    }
  }
  // ACT: 仅清理节点所属目录，不把引用路径当作目录归属，避免误删 assets/generated 等共享目录。
  return [...new Set(nodes.map(node => node.id))]
    .filter(id => id && !/[<>:"/\\|?*\x00-\x1f]/.test(id) && !/[. ]$/.test(id)
      && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id) && !retained.has(id.toLowerCase()))
    .map(id => `assets/${id}`);
}

export function migrateLegacyCanvasNodes(nodes: { type?: string; data?: Record<string, unknown> }[]) {
  for (const node of nodes) {
    if (node?.type !== "remote-yingMap" && node?.type !== "remote-trumanMap") continue;
    node.type = "remote-wauleDirector";
    if (node.data && ["白模预演YingMap", "yingMap", "白模预演TrumanMap", "trumanMap"].includes(String(node.data.label ?? ""))) {
      node.data.label = "白模预演WauleDirector";
    }
  }
}

export function hasCanvasMarker<T>(value: T): value is NonNullable<T> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  // ACT: 兼容读取更名前遗留的旧画布标记，新保存统一写入 wauleflowCanvas。
  return record.wauleflowCanvas === true || record.yingflowCanvas === true || record.toonflowCanvas === true;
}

export function hasCanvasHeader(text: string): boolean {
  return /^\s*\{\s*"(?:wauleflow|yingflow|toonflow)Canvas"\s*:\s*true\s*[,}]/.test(text);
}

export async function isCanvasFile(files: Pick<ReturnType<typeof useWorkspaceFiles>, "readText">, path: string, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted();
    const headerBytes = 4096;
    const header = await files.readText(path, headerBytes, signal);
    signal?.throwIfAborted();
    if (!/^\s*\{/.test(header)) return false;
    // ACT: 自有保存格式将标记置于根对象首字段；其他顺序完整解析，避免嵌套标记误判。
    if (hasCanvasHeader(header)) return true;
    try {
      return hasCanvasMarker(JSON.parse(header.trimStart()));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (new TextEncoder().encode(header).byteLength < headerBytes) return false;
    }
    const content = await files.readText(path, undefined, signal);
    signal?.throwIfAborted();
    return hasCanvasMarker(JSON.parse(content.trimStart()));
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SyntaxError) return false;
    // ACT: 扫描期间已消失或不可作为文件读取的条目跳过，权限及其他 IO 错误继续抛出。
    if (axios.isAxiosError(error) && [400, 404].includes(error.response?.status ?? 0)) return;
    throw error;
  }
}
