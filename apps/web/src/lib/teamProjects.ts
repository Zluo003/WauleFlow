import type { Edge, Node, ViewportTransform } from "@vue-flow/core";
import axios from "axios";
import saveFile from "@/lib/saveFile";
import { hasCanvasHeader, hasCanvasMarker, migrateLegacyCanvasNodes } from "@/pages/workspace/canvasFile";

export type TeamOnlineDevice = {
  deviceId: string;
  deviceName: string;
  lanIp: string;
  peerPort: number;
  rttMs?: number;
};

export type TeamOnlineUser = {
  userId: number;
  email: string;
  username: string;
  avatarUrl?: string;
  rttMs?: number;
  deviceCount: number;
  devices: TeamOnlineDevice[];
};

export type TeamRemoteProject = {
  projectId: string;
  name: string;
  lastOpenedAt: number;
  coverPath?: string;
  canvasCount: number;
  deviceId: string;
  deviceName: string;
};

export type TeamRemoteFileEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  mtimeMs?: number;
};

export type TeamProjectContext = {
  userId: number;
  deviceId: string;
  projectId: string;
};

export type TeamCanvasDocument = {
  id: string;
  name: string;
  data: {
    wauleflowCanvas?: true;
    yingflowCanvas?: true;
    toonflowCanvas?: true;
    nodes: Node[];
    edges: Edge[];
    viewport: ViewportTransform;
  };
};

type ApiEnvelope<T> = {
  code: number;
  data?: T;
  message?: string;
};

const appHeaders = { "x-wauleflow-workspace": "1" };
const streamLinkCache = new Map<string, Promise<string>>();

function getErrorMessage(error: unknown, fallback: string): string {
  if (axios.isAxiosError<{ message?: string }>(error)) {
    const serverMessage = error.response?.data?.message;
    if (typeof serverMessage === "string" && serverMessage.trim()) return serverMessage.trim();
  }
  return error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
}

function unwrap<T>(payload: ApiEnvelope<T>, fallback: string): T {
  if (payload.code !== 200 || payload.data === undefined) {
    throw new Error(payload.message || fallback);
  }
  return payload.data;
}

export function clearTeamStreamLinkCache() {
  streamLinkCache.clear();
}

export async function fetchOnlineTeamUsers(signal?: AbortSignal): Promise<TeamOnlineUser[]> {
  try {
    const { data } = await axios.get<ApiEnvelope<{ users: TeamOnlineUser[] }>>("/api/teamProjects/users", {
      headers: appHeaders,
      signal,
    });
    return unwrap(data, "获取局域网在线团队成员失败").users ?? [];
  } catch (error) {
    if (axios.isCancel(error) || signal?.aborted) throw error;
    throw new Error(getErrorMessage(error, "获取局域网在线团队成员失败"));
  }
}

export async function fetchTeamUserProjects(
  userId: number,
  signal?: AbortSignal,
): Promise<{ user: TeamOnlineUser; projects: TeamRemoteProject[] }> {
  try {
    const { data } = await axios.get<ApiEnvelope<{ user: TeamOnlineUser; projects: TeamRemoteProject[] }>>("/api/teamProjects/projects", {
      params: { userId },
      headers: appHeaders,
      signal,
    });
    return unwrap(data, "获取团队成员项目列表失败");
  } catch (error) {
    if (axios.isCancel(error) || signal?.aborted) throw error;
    throw new Error(getErrorMessage(error, "获取团队成员项目列表失败"));
  }
}

export async function listTeamProjectFiles(
  context: TeamProjectContext,
  path = "",
  signal?: AbortSignal,
): Promise<TeamRemoteFileEntry[]> {
  try {
    const { data } = await axios.get<ApiEnvelope<{ entries: TeamRemoteFileEntry[] }>>("/api/teamProjects/files/list", {
      params: { ...context, ...(path ? { path } : {}) },
      headers: appHeaders,
      signal,
    });
    return unwrap(data, "读取远程项目目录失败").entries ?? [];
  } catch (error) {
    if (axios.isCancel(error) || signal?.aborted) throw error;
    throw new Error(getErrorMessage(error, "读取远程项目目录失败"));
  }
}

export async function readTeamProjectText(
  context: TeamProjectContext,
  path: string,
  maxBytes?: number,
  signal?: AbortSignal,
): Promise<string> {
  const headers: Record<string, string> = { ...appHeaders };
  if (maxBytes && Number.isInteger(maxBytes) && maxBytes > 0) {
    headers.Range = `bytes=0-${maxBytes - 1}`;
  }
  const { data } = await axios.get<ArrayBuffer>("/api/teamProjects/files/read", {
    params: { ...context, path },
    headers,
    responseType: "arraybuffer",
    signal,
  });
  return new TextDecoder("utf-8").decode(data);
}

export async function readTeamProjectJson<T = unknown>(
  context: TeamProjectContext,
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const text = await readTeamProjectText(context, path, undefined, signal);
  return JSON.parse(text.trimStart()) as T;
}

export function acquireTeamProjectStreamUrl(
  context: TeamProjectContext,
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const cleanPath = path.replaceAll("\\", "/").replace(/^\.?\//, "").trim();
  const key = `${context.userId}:${context.deviceId}:${context.projectId}:${cleanPath}`;
  const cached = streamLinkCache.get(key);
  if (cached) return cached;
  const request = axios.post<ApiEnvelope<{ url: string }>>("/api/teamProjects/files/link", {
    ...context,
    path: cleanPath,
  }, {
    headers: appHeaders,
    signal,
  }).then(({ data }) => unwrap(data, "生成媒体流地址失败").url).catch(error => {
    streamLinkCache.delete(key);
    throw error;
  });
  streamLinkCache.set(key, request);
  return request;
}

export async function fetchTeamProjectBlobUrl(
  context: TeamProjectContext,
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const cleanPath = path.replaceAll("\\", "/").replace(/^\.?\//, "").trim();
  const { data } = await axios.get<Blob>("/api/teamProjects/files/read", {
    params: { ...context, path: cleanPath },
    headers: appHeaders,
    responseType: "blob",
    signal,
  });
  return URL.createObjectURL(data);
}

export async function downloadTeamProjectMedia(
  context: TeamProjectContext,
  path: string,
  preferredName?: string,
): Promise<boolean> {
  const cleanPath = path.replaceAll("\\", "/").replace(/^\.?\//, "").trim();
  const fallbackName = cleanPath.split("/").filter(Boolean).at(-1) || "media.bin";
  const fileName = preferredName?.trim() || fallbackName;
  return saveFile(async () => {
    const { data } = await axios.get<Blob>("/api/teamProjects/files/read", {
      params: { ...context, path: cleanPath, download: "true" },
      headers: appHeaders,
      responseType: "blob",
    });
    return data;
  }, fileName);
}

async function isRemoteCanvasFile(context: TeamProjectContext, path: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const headerBytes = 4096;
    const header = await readTeamProjectText(context, path, headerBytes, signal);
    signal?.throwIfAborted();
    if (!/^\s*\{/.test(header)) return false;
    if (hasCanvasHeader(header)) return true;
    try {
      return hasCanvasMarker(JSON.parse(header.trimStart()));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      if (new TextEncoder().encode(header).byteLength < headerBytes) return false;
    }
    const full = await readTeamProjectText(context, path, undefined, signal);
    signal?.throwIfAborted();
    return hasCanvasMarker(JSON.parse(full.trimStart()));
  } catch (error) {
    if (axios.isCancel(error) || signal?.aborted) throw error;
    if (error instanceof SyntaxError) return false;
    if (axios.isAxiosError(error) && [400, 404, 416].includes(error.response?.status ?? 0)) return false;
    throw error;
  }
}

export async function scanTeamProjectCanvases(
  context: TeamProjectContext,
  signal?: AbortSignal,
): Promise<TeamCanvasDocument[]> {
  const queue = [""];
  const canvases: TeamCanvasDocument[] = [];
  let visitedDirs = 0;

  while (queue.length > 0 && visitedDirs < 30) {
    signal?.throwIfAborted();
    const dir = queue.shift()!;
    visitedDirs += 1;
    const entries = await listTeamProjectFiles(context, dir, signal);
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.type === "directory") {
        if (["assets", ".agent", ".git", "node_modules"].includes(entry.name.toLowerCase())) continue;
        queue.push(entry.path);
        continue;
      }
      if (!/\.json$/i.test(entry.name)) continue;
      if (!(await isRemoteCanvasFile(context, entry.path, signal))) continue;
      try {
        const data = await readTeamProjectJson<TeamCanvasDocument["data"]>(context, entry.path, signal);
        if (!hasCanvasMarker(data) || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) continue;
        const viewport: ViewportTransform = data.viewport
          && [data.viewport.x, data.viewport.y, data.viewport.zoom].every(Number.isFinite)
          && data.viewport.zoom > 0
          ? data.viewport
          : { x: 0, y: 0, zoom: 1 };
        migrateLegacyCanvasNodes(data.nodes);
        const ids = new Set(data.nodes.map(node => node.id));
        const validEdges = data.edges.filter(edge => edge && ids.has(edge.source) && ids.has(edge.target));
        const displayName = entry.path.replace(/\.json$/i, "");
        canvases.push({
          id: entry.path,
          name: displayName,
          data: {
            ...data,
            viewport,
            nodes: data.nodes,
            edges: validEdges,
          },
        });
      } catch (error) {
        if (axios.isCancel(error) || signal?.aborted) throw error;
      }
    }
  }

  return canvases.sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
}
