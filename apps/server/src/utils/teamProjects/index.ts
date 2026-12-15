import { lstat, open, readdir, realpath, stat } from "@wauleflow/file";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { basename, extname, posix, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { Request, Response } from "express";
import conf from "@/utils/conf";
import { getStoredSession } from "@/utils/auth";
import { getNewYingzoChannel } from "@/utils/channel";
import { hasCanvasHeader, hasCanvasMarker, resolveWorkspacePath } from "@/utils/workspace/files";
import { listMergedPeers } from "@/utils/peerSync";
import { requestCloudLanTicket } from "@/utils/peerSync/cloudSignal";
import { assertPrivateLanIp, createSignedPeerHeaders, sha256Hex, type LanTicketPayload } from "@/utils/peerSync/lanAuth";
import { probeLanPeer } from "@/utils/peerSync/lanDiscovery";
import type { TeamProjectPeerEntry, TeamProjectPeerFileEntry, TeamProjectPeerHandlers } from "@/utils/peerSync/transfer";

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

export type TeamRemoteProject = TeamProjectPeerEntry & {
  deviceId: string;
  deviceName: string;
};

export type TeamRemoteFileEntry = TeamProjectPeerFileEntry;

type StoredProjectRow = {
  directory?: unknown;
  name?: unknown;
  lastOpenedAt?: unknown;
  ownerUserId?: unknown;
  ownerAccountType?: unknown;
  ownerTeamId?: unknown;
};

type ResolvedLocalProject = {
  projectId: string;
  directory: string;
  name: string;
  lastOpenedAt: number;
};

const imageFilePattern = /\.(avif|apng|bmp|gif|ico|jpe?g|png|svg|webp)$/i;
const ignoredProjectScanDirs = new Set(["assets", ".agent", ".git", "node_modules"]);
const ticketCacheTtlMs = 4 * 60 * 1000;
const onlineUsersCacheTtlMs = 5_000;
const lastKnownLanDeviceTtlMs = 15 * 60 * 1000;

// ACT: 单进程内缓存短时局域网票据、5 秒在线设备快照及 15 分钟已知局域网设备地址，避免切回窗口或 Wi-Fi 省电唤醒时因短暂广播间隙误判掉线。
const lanTicketCache = new Map<string, { ticket: string; expiresAt: number }>();
const lastKnownLanDevices = new Map<string, { userId: number; device: TeamOnlineDevice; seenAt: number }>();
let onlineUsersCache: { viewerUserId: number; fetchedAt: number; users: TeamOnlineUser[] } | null = null;
const streamLinkSecret = randomBytes(32);

const mimeByExtension: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
};

function guessMimeType(filename: string): string {
  return mimeByExtension[extname(filename).toLowerCase()] ?? "application/octet-stream";
}

function toPosixRelativePath(root: string, target: string): string {
  const rel = relative(root, target);
  return sep === "/" ? rel : rel.split(sep).join("/");
}

function normalizePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function readStoredProjectRows(): StoredProjectRow[] {
  const settings = conf.get("settings", {}) as Record<string, unknown>;
  const stores = settings.stores && typeof settings.stores === "object" && !Array.isArray(settings.stores)
    ? settings.stores as Record<string, unknown>
    : {};
  const rawStore = stores["wauleflow.projectList"] ?? stores["yingflow.projectList"] ?? stores["toonflow.projectList"];
  if (!rawStore || typeof rawStore !== "object" || Array.isArray(rawStore)) return [];
  const record = rawStore as Record<string, unknown>;
  const rows = Array.isArray(record.projectList)
    ? record.projectList
    : Array.isArray(record.storedProjects)
      ? record.storedProjects
      : [];
  return rows.filter((item): item is StoredProjectRow => Boolean(item && typeof item === "object" && !Array.isArray(item)));
}

/**
 * 被查看端（团队成员设备）实时核验当前登录态与团队身份：
 * 一旦成员退出登录或切换为个人账号，立刻拒绝 403，确保个人账号项目与在线情况绝不开放。
 */
async function assertLocalTeamAccess(ticket: LanTicketPayload): Promise<{ userId: number; teamId: number }> {
  const session = await getStoredSession();
  if (!session || !session.userId) {
    throw Object.assign(new Error("目标设备未登录团队账号"), { status: 403 });
  }
  if (!ticket.target_user_id || session.userId !== ticket.target_user_id) {
    throw Object.assign(new Error("目标设备已切换其他账号，拒绝访问"), { status: 403 });
  }
  const profile = await getNewYingzoChannel().getAccountSession();
  if (!profile.loggedIn || profile.userId !== session.userId) {
    throw Object.assign(new Error("目标设备账号会话已失效"), { status: 403 });
  }
  if (profile.accountType === "personal") {
    throw Object.assign(new Error("个人账号项目不向团队开放"), { status: 403 });
  }
  if (!profile.team || profile.team.status !== "active" || profile.team.teamId <= 0) {
    throw Object.assign(new Error("目标账号不属于活跃团队"), { status: 403 });
  }
  if (!ticket.team_id || profile.team.teamId !== ticket.team_id) {
    throw Object.assign(new Error("团队身份校验不匹配"), { status: 403 });
  }
  return { userId: session.userId, teamId: profile.team.teamId };
}

/**
 * 过滤当前成员设备本机属于该团队账号的项目列表：
 * - 坚决排除任何 ownerAccountType === "personal" 的个人账号项目；
 * - 坚决排除归属于其他 userId 或其他 teamId 的项目；
 * - 仅返回真实存在且可访问的目录，对外使用哈希派生的 projectId，不暴露本机绝对路径。
 */
async function loadLocalTeamProjects(userId: number, teamId: number): Promise<ResolvedLocalProject[]> {
  const rows = readStoredProjectRows();
  const seenDirs = new Set<string>();
  const resolved: ResolvedLocalProject[] = [];

  for (const row of rows) {
    const rawDir = typeof row.directory === "string" ? row.directory.trim() : "";
    if (!rawDir) continue;

    const ownerAccountType = typeof row.ownerAccountType === "string" ? row.ownerAccountType.trim() : undefined;
    const ownerUserId = normalizePositiveInt(row.ownerUserId);
    const ownerTeamId = normalizePositiveInt(row.ownerTeamId);

    // 强隔离：个人账号项目绝不向团队开放
    if (ownerAccountType === "personal") continue;
    if (ownerUserId !== undefined && ownerUserId !== userId) continue;
    if (ownerTeamId !== undefined && ownerTeamId !== teamId) continue;

    const realDir = await realpath(rawDir).catch(() => "");
    if (!realDir) continue;
    const dirKey = process.platform === "win32" ? realDir.toLowerCase() : realDir;
    if (seenDirs.has(dirKey)) continue;
    const info = await stat(realDir).catch(() => null);
    if (!info?.isDirectory()) continue;

    seenDirs.add(dirKey);
    const rawName = typeof row.name === "string" && row.name.trim() ? row.name.trim() : basename(realDir);
    const lastOpenedAt = typeof row.lastOpenedAt === "number" && Number.isFinite(row.lastOpenedAt) ? row.lastOpenedAt : 0;
    const projectId = sha256Hex(`${userId}:${realDir}`).slice(0, 24);
    resolved.push({
      projectId,
      directory: realDir,
      name: rawName,
      lastOpenedAt,
    });
  }

  return resolved.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt);
}

async function isCanvasJsonFile(filePath: string): Promise<boolean> {
  if (!/\.json$/i.test(filePath)) return false;
  const info = await lstat(filePath).catch(() => null);
  if (!info || info.isSymbolicLink() || !info.isFile()) return false;
  const handle = await open(filePath, "r").catch(() => null);
  if (!handle) return false;
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const header = buffer.toString("utf8", 0, bytesRead);
    if (!/^\s*\{/.test(header)) return false;
    if (hasCanvasHeader(header)) return true;
    const fullText = bytesRead < buffer.length ? header : await handle.readFile("utf8");
    return hasCanvasMarker(JSON.parse(fullText.trimStart()));
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

async function inspectProjectSummary(directory: string): Promise<{ coverPath?: string; canvasCount: number }> {
  let canvasCount = 0;
  let coverPath: string | undefined;

  // 1. 统计项目内的工作流画布数量（忽略 assets/.agent，最多扫描 30 个目录避免大仓库阻塞）
  const canvasQueue = [directory];
  let visitedCanvasDirs = 0;
  while (canvasQueue.length > 0 && visitedCanvasDirs < 30) {
    const current = canvasQueue.shift()!;
    visitedCanvasDirs += 1;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (ignoredProjectScanDirs.has(entry.name.toLowerCase())) continue;
        canvasQueue.push(resolve(current, entry.name));
      } else if (entry.isFile() && /\.json$/i.test(entry.name)) {
        if (await isCanvasJsonFile(resolve(current, entry.name))) {
          canvasCount += 1;
        }
      }
    }
  }

  // 2. 与 projectCover.vue 一致：BFS 扫描 assets 目录查找第一张图片作为项目封面
  const assetsRoot = resolve(directory, "assets");
  const assetsStat = await lstat(assetsRoot).catch(() => null);
  if (assetsStat && !assetsStat.isSymbolicLink() && assetsStat.isDirectory()) {
    const coverQueue = [assetsRoot];
    let visitedCoverDirs = 0;
    while (coverQueue.length > 0 && visitedCoverDirs < 40 && !coverPath) {
      const current = coverQueue.shift()!;
      visitedCoverDirs += 1;
      const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = resolve(current, entry.name);
        if (entry.isFile() && imageFilePattern.test(entry.name)) {
          coverPath = toPosixRelativePath(directory, full);
          break;
        }
        if (entry.isDirectory()) {
          coverQueue.push(full);
        }
      }
    }
  }

  return { coverPath, canvasCount };
}

async function findLocalTeamProject(ticket: LanTicketPayload, projectId: string): Promise<ResolvedLocalProject> {
  const { userId, teamId } = await assertLocalTeamAccess(ticket);
  const projects = await loadLocalTeamProjects(userId, teamId);
  const found = projects.find(item => item.projectId === projectId);
  if (!found) {
    throw Object.assign(new Error("项目不存在或未向团队开放"), { status: 404 });
  }
  return found;
}

export const peerHandlers: TeamProjectPeerHandlers = {
  async listProjects(ticket) {
    const { userId, teamId } = await assertLocalTeamAccess(ticket);
    const projects = await loadLocalTeamProjects(userId, teamId);
    const items = await Promise.all(projects.map(async project => {
      const summary = await inspectProjectSummary(project.directory);
      return {
        projectId: project.projectId,
        name: project.name,
        lastOpenedAt: project.lastOpenedAt,
        ...(summary.coverPath ? { coverPath: summary.coverPath } : {}),
        canvasCount: summary.canvasCount,
      };
    }));
    return items;
  },

  async listProjectFiles(ticket, projectId, relPath) {
    const project = await findLocalTeamProject(ticket, projectId);
    const target = relPath.trim()
      ? (await resolveWorkspacePath(project.directory, relPath.trim())).path
      : project.directory;
    const targetInfo = await lstat(target).catch(() => null);
    if (!targetInfo || targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) {
      throw Object.assign(new Error("目标目录不存在"), { status: 404 });
    }
    const entries = await readdir(target, { withFileTypes: true });
    const list: TeamProjectPeerFileEntry[] = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (!entry.isFile() && !entry.isDirectory()) continue;
      const fullPath = resolve(target, entry.name);
      const itemStat = await lstat(fullPath).catch(() => null);
      if (!itemStat || itemStat.isSymbolicLink()) continue;
      list.push({
        name: entry.name,
        path: toPosixRelativePath(project.directory, fullPath),
        type: itemStat.isDirectory() ? "directory" : "file",
        ...(itemStat.isFile() ? { size: itemStat.size } : {}),
        mtimeMs: itemStat.mtimeMs,
      });
    }
    list.sort((left, right) => {
      if (left.type !== right.type) return left.type === "directory" ? -1 : 1;
      return left.name.localeCompare(right.name, "zh-CN");
    });
    return list;
  },

  async resolveProjectFile(ticket, projectId, relPath) {
    const trimmed = relPath.trim();
    if (!trimmed) {
      throw Object.assign(new Error("文件路径不能为空"), { status: 400 });
    }
    const project = await findLocalTeamProject(ticket, projectId);
    const resolved = await resolveWorkspacePath(project.directory, trimmed);
    const info = await lstat(resolved.path).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) {
      throw Object.assign(new Error("目标文件不存在"), { status: 404 });
    }
    const filename = basename(resolved.path);
    return {
      filePath: resolved.path,
      mimeType: guessMimeType(filename),
      filename,
    };
  },
};

// ==================== 团队管理员端（本机服务端代理） ====================

export async function assertTeamOwnerSession(): Promise<{ viewerUserId: number; teamId: number }> {
  const session = await getStoredSession();
  if (!session || !session.userId) {
    throw Object.assign(new Error("请先登录团队管理员账号"), { status: 401 });
  }
  const profile = await getNewYingzoChannel().getAccountSession();
  if (
    !profile.loggedIn
    || profile.userId !== session.userId
    || profile.accountType !== "teamOwner"
    || !profile.team
    || profile.team.role !== "owner"
    || profile.team.status !== "active"
    || profile.team.teamId <= 0
  ) {
    throw Object.assign(new Error("仅团队管理员可访问团队项目"), { status: 403 });
  }
  return { viewerUserId: session.userId, teamId: profile.team.teamId };
}

export async function listOnlineTeamUsers(options?: { forceRefresh?: boolean; signal?: AbortSignal }): Promise<TeamOnlineUser[]> {
  const { viewerUserId } = await assertTeamOwnerSession();
  const now = Date.now();
  if (
    !options?.forceRefresh
    && onlineUsersCache
    && onlineUsersCache.viewerUserId === viewerUserId
    && now - onlineUsersCache.fetchedAt < onlineUsersCacheTtlMs
  ) {
    return onlineUsersCache.users;
  }

  const merged = await listMergedPeers(options?.signal);
  const contactByUserId = new Map(merged.contacts.map(item => [item.userId, item]));
  const userMap = new Map<number, TeamOnlineUser>();

  for (const peer of merged.all) {
    if (!peer.sameTeam || peer.sameUser || !peer.online || peer.channel !== "lan") continue;
    if (!peer.userId || peer.userId <= 0 || !peer.lanIp || !peer.peerPort) continue;

    const contact = contactByUserId.get(peer.userId);
    let user = userMap.get(peer.userId);
    if (!user) {
      user = {
        userId: peer.userId,
        email: peer.email || contact?.email || "",
        username: (peer.username || contact?.username || "").trim(),
        avatarUrl: peer.avatarUrl || contact?.avatarUrl,
        rttMs: peer.rttMs,
        deviceCount: 0,
        devices: [],
      };
      userMap.set(peer.userId, user);
    }
    user.devices.push({
      deviceId: peer.deviceId,
      deviceName: peer.deviceName,
      lanIp: peer.lanIp,
      peerPort: peer.peerPort,
      rttMs: peer.rttMs,
    });
    user.deviceCount = user.devices.length;
    if (peer.rttMs !== undefined && (user.rttMs === undefined || peer.rttMs < user.rttMs)) {
      user.rttMs = peer.rttMs;
    }
  }

  const users = [...userMap.values()].map(user => ({
    ...user,
    devices: [...user.devices].sort((left, right) => (left.rttMs ?? 9999) - (right.rttMs ?? 9999)),
  })).sort((left, right) => {
    const rttDiff = (left.rttMs ?? 9999) - (right.rttMs ?? 9999);
    if (rttDiff !== 0) return rttDiff;
    return (left.username || left.email).localeCompare(right.username || right.email, "zh-CN");
  });

  for (const user of users) {
    for (const device of user.devices) {
      lastKnownLanDevices.set(`${user.userId}:${device.deviceId}`, {
        userId: user.userId,
        device,
        seenAt: now,
      });
    }
  }

  onlineUsersCache = { viewerUserId, fetchedAt: now, users };
  return users;
}

async function acquireTeamProjectTicket(params: {
  viewerUserId: number;
  targetUserId: number;
  targetDeviceId: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<string> {
  const key = `${params.viewerUserId}:${params.targetUserId}:${params.targetDeviceId}`;
  const now = Date.now();
  if (!params.forceRefresh) {
    const cached = lanTicketCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.ticket;
    }
  }
  const ticket = await requestCloudLanTicket({
    scope: "team_project",
    targetUserId: params.targetUserId,
    targetDeviceId: params.targetDeviceId,
  }, params.signal);
  lanTicketCache.set(key, { ticket, expiresAt: now + ticketCacheTtlMs });
  return ticket;
}

function invalidateTeamProjectCaches(viewerUserId: number, targetUserId: number, targetDeviceId: string) {
  lanTicketCache.delete(`${viewerUserId}:${targetUserId}:${targetDeviceId}`);
  onlineUsersCache = null;
}

async function resolveOnlineTeamDevice(params: {
  targetUserId: number;
  deviceId: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<TeamOnlineDevice> {
  const users = await listOnlineTeamUsers({ forceRefresh: params.forceRefresh, signal: params.signal });
  const user = users.find(item => item.userId === params.targetUserId);
  const device = user?.devices.find(item => item.deviceId === params.deviceId);
  if (device) return device;

  // 常规局域网广播间隙或 Wi-Fi 唤醒抖动时，对已知同团队设备发起一次直连探活并核验实时登录 userId，避免正在查看画布时误判掉线
  const cacheKey = `${params.targetUserId}:${params.deviceId}`;
  const known = lastKnownLanDevices.get(cacheKey);
  if (known && Date.now() - known.seenAt < lastKnownLanDeviceTtlMs) {
    const probe = await probeLanPeer(known.device.lanIp, known.device.peerPort, 1000);
    if (
      probe.reachable
      && (!probe.deviceId || probe.deviceId === params.deviceId)
      && (probe.userId === undefined || probe.userId === params.targetUserId)
    ) {
      const recovered: TeamOnlineDevice = {
        ...known.device,
        rttMs: probe.rttMs ?? known.device.rttMs,
      };
      lastKnownLanDevices.set(cacheKey, { userId: params.targetUserId, device: recovered, seenAt: Date.now() });
      return recovered;
    }
    if (probe.reachable && probe.userId !== undefined && probe.userId !== params.targetUserId) {
      lastKnownLanDevices.delete(cacheKey);
    }
  }

  throw Object.assign(new Error("该团队成员设备当前未在局域网在线"), { status: 404 });
}

async function fetchFromTeamPeer(params: {
  viewerUserId: number;
  targetUserId: number;
  device: TeamOnlineDevice;
  requestPath: string;
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<globalThis.Response> {
  const safeIp = assertPrivateLanIp(params.device.lanIp);
  const execute = async (forceRefreshTicket: boolean) => {
    const ticket = await acquireTeamProjectTicket({
      viewerUserId: params.viewerUserId,
      targetUserId: params.targetUserId,
      targetDeviceId: params.device.deviceId,
      forceRefresh: forceRefreshTicket,
      signal: params.signal,
    });
    const signedHeaders = await createSignedPeerHeaders({
      method: "GET",
      path: params.requestPath,
      ticket,
    });
    const signals: AbortSignal[] = [];
    if (params.signal) signals.push(params.signal);
    if (params.timeoutMs) signals.push(AbortSignal.timeout(params.timeoutMs));
    const combinedSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
    return fetch(`http://${safeIp}:${params.device.peerPort}${params.requestPath}`, {
      method: "GET",
      headers: {
        ...signedHeaders,
        ...(params.extraHeaders ?? {}),
      },
      redirect: "error",
      signal: combinedSignal,
    });
  };

  let response = await execute(false);
  if (response.status === 401 || response.status === 403) {
    // 票据临近过期或对端密钥/身份变化时清缓存后重试一次，仍失败则透传最新权威状态（例如成员已切换个人账号）
    invalidateTeamProjectCaches(params.viewerUserId, params.targetUserId, params.device.deviceId);
    response = await execute(true);
  }
  return response;
}

async function parsePeerErrorMessage(response: globalThis.Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => ({})) as { message?: string };
  return Object.assign(new Error(body.message || `${fallback}（HTTP ${response.status}）`), { status: response.status });
}

export async function listMemberProjects(
  targetUserId: number,
  signal?: AbortSignal,
): Promise<{ user: TeamOnlineUser; projects: TeamRemoteProject[] }> {
  const { viewerUserId } = await assertTeamOwnerSession();
  const users = await listOnlineTeamUsers({ forceRefresh: true, signal });
  const user = users.find(item => item.userId === targetUserId);
  if (!user || user.devices.length === 0) {
    throw Object.assign(new Error("该团队成员当前未在局域网在线"), { status: 404 });
  }

  const results = await Promise.allSettled(user.devices.map(async device => {
    const response = await fetchFromTeamPeer({
      viewerUserId,
      targetUserId,
      device,
      requestPath: "/peer/v1/team-projects/list",
      timeoutMs: 10_000,
      signal,
    });
    if (!response.ok) {
      throw await parsePeerErrorMessage(response, "获取成员项目列表失败");
    }
    const payload = await response.json() as { items?: TeamProjectPeerEntry[] };
    const items = Array.isArray(payload.items) ? payload.items : [];
    return items.map<TeamRemoteProject>(item => ({
      ...item,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
    }));
  }));

  const projects: TeamRemoteProject[] = [];
  let firstError: unknown = null;
  let successCount = 0;
  for (const result of results) {
    if (result.status === "fulfilled") {
      successCount += 1;
      projects.push(...result.value);
    } else if (!firstError) {
      firstError = result.reason;
    }
  }
  if (successCount === 0 && firstError) {
    throw firstError;
  }

  projects.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt);
  return { user, projects };
}

export async function listMemberProjectFiles(params: {
  targetUserId: number;
  deviceId: string;
  projectId: string;
  relPath?: string;
}, signal?: AbortSignal): Promise<TeamRemoteFileEntry[]> {
  const { viewerUserId } = await assertTeamOwnerSession();
  const device = await resolveOnlineTeamDevice({
    targetUserId: params.targetUserId,
    deviceId: params.deviceId,
    signal,
  });
  const cleanRelPath = (params.relPath ?? "").trim();
  const query = cleanRelPath ? `?path=${encodeURIComponent(cleanRelPath)}` : "";
  const requestPath = `/peer/v1/team-projects/${encodeURIComponent(params.projectId)}/files/list${query}`;
  const response = await fetchFromTeamPeer({
    viewerUserId,
    targetUserId: params.targetUserId,
    device,
    requestPath,
    timeoutMs: 10_000,
    signal,
  });
  if (!response.ok) {
    throw await parsePeerErrorMessage(response, "读取远程项目目录失败");
  }
  const payload = await response.json() as { entries?: TeamRemoteFileEntry[] };
  return Array.isArray(payload.entries) ? payload.entries : [];
}

function formatContentDisposition(filename: string): string {
  const safeName = posix.basename(filename).replace(/[\r\n"\\]/g, "_") || "download.bin";
  return `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`;
}

export async function proxyMemberProjectFile(
  req: Request,
  res: Response,
  params: {
    viewerUserId: number;
    targetUserId: number;
    deviceId: string;
    projectId: string;
    relPath: string;
    download?: boolean;
  },
): Promise<void> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  req.once("aborted", cancel);
  res.once("close", cancel);

  try {
    let device = await resolveOnlineTeamDevice({
      targetUserId: params.targetUserId,
      deviceId: params.deviceId,
      signal: controller.signal,
    });
    const requestPath = `/peer/v1/team-projects/${encodeURIComponent(params.projectId)}/files/read?path=${encodeURIComponent(params.relPath)}`;
    const rangeHeader = req.get("range");
    const extraHeaders = rangeHeader ? { range: rangeHeader } : undefined;

    let upstream: globalThis.Response;
    try {
      upstream = await fetchFromTeamPeer({
        viewerUserId: params.viewerUserId,
        targetUserId: params.targetUserId,
        device,
        requestPath,
        extraHeaders,
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      // 局域网 IP 可能变化，强刷一次设备快照后再尝试直连
      onlineUsersCache = null;
      device = await resolveOnlineTeamDevice({
        targetUserId: params.targetUserId,
        deviceId: params.deviceId,
        forceRefresh: true,
        signal: controller.signal,
      });
      upstream = await fetchFromTeamPeer({
        viewerUserId: params.viewerUserId,
        targetUserId: params.targetUserId,
        device,
        requestPath,
        extraHeaders,
        signal: controller.signal,
      }).catch(() => { throw error; });
    }

    if (!upstream.ok && upstream.status !== 206) {
      throw await parsePeerErrorMessage(upstream, "读取远程项目文件失败");
    }

    res.status(upstream.status);
    res.set("Cache-Control", "no-store");
    const passthroughHeaders = ["content-type", "content-length", "content-range", "accept-ranges"];
    for (const headerName of passthroughHeaders) {
      const value = upstream.headers.get(headerName);
      if (value) res.set(headerName, value);
    }
    if (params.download) {
      const rawFilename = upstream.headers.get("x-wauleflow-filename");
      const filename = rawFilename ? decodeURIComponent(rawFilename) : posix.basename(params.relPath);
      res.set("Content-Disposition", formatContentDisposition(filename));
    }

    if (!upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as WebReadableStream);
    await new Promise<void>((resolveStream, rejectStream) => {
      nodeStream.once("error", err => {
        if (controller.signal.aborted || res.destroyed) resolveStream();
        else rejectStream(err);
      });
      res.once("finish", () => resolveStream());
      res.once("close", () => resolveStream());
      nodeStream.pipe(res);
    });
  } finally {
    req.off("aborted", cancel);
    res.off("close", cancel);
  }
}

export function signTeamStreamToken(params: {
  viewerUserId: number;
  userId: number;
  deviceId: string;
  projectId: string;
  path: string;
}): string {
  const input = `${params.viewerUserId}\0${params.userId}\0${params.deviceId}\0${params.projectId}\0${params.path}`;
  return createHmac("sha256", streamLinkSecret).update(input).digest("base64url");
}

export function verifyTeamStreamToken(
  token: string,
  params: {
    viewerUserId: number;
    userId: number;
    deviceId: string;
    projectId: string;
    path: string;
  },
): boolean {
  const expected = signTeamStreamToken(params);
  const actualBuf = Buffer.from(token, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
}
