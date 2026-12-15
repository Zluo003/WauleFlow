import express from "express";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { createReadStream, createWriteStream, mkdir, rename, stat, unlink } from "@wauleflow/file";
import { getStoredSession } from "@/utils/auth";
import { downloadUrlToFileStream } from "@/utils/storage/ossDirect";
import {
  assertPrivateLanIp,
  createSignedPeerHeaders,
  getOrCreateDeviceIdentity,
  verifyIncomingPeerRequest,
  type LanTicketPayload,
} from "./lanAuth";

export type ResolveBlobForPeer = (sha256: string, libraryId?: string | number) => Promise<{ filePath: string; mimeType: string } | null>;
export type IncomingLanInboxPayload = {
  senderDeviceId: string;
  senderDeviceName: string;
  senderUserId?: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  localPath: string;
};
export type OnLanInboxReceived = (item: IncomingLanInboxPayload) => Promise<{ id: string }>;

export type TeamProjectPeerEntry = {
  projectId: string;
  name: string;
  lastOpenedAt: number;
  coverPath?: string;
  canvasCount: number;
};

export type TeamProjectPeerFileEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  mtimeMs?: number;
};

export type TeamProjectPeerHandlers = {
  listProjects: (ticket: LanTicketPayload) => Promise<TeamProjectPeerEntry[]>;
  listProjectFiles: (ticket: LanTicketPayload, projectId: string, relPath: string) => Promise<TeamProjectPeerFileEntry[]>;
  resolveProjectFile: (ticket: LanTicketPayload, projectId: string, relPath: string) => Promise<{
    filePath: string;
    mimeType: string;
    filename: string;
  }>;
};

let peerServer: Server | null = null;
let boundPort = 0;
const activeSockets = new Map<Socket, { deviceId?: string; libraryId?: string; grantId?: string }>();
let blobResolver: ResolveBlobForPeer | null = null;
let inboxReceiver: OnLanInboxReceived | null = null;
let inboxStorageDir = "";
let teamProjectHandlers: TeamProjectPeerHandlers | null = null;

export function configurePeerTransferHandlers(options: {
  resolveBlob: ResolveBlobForPeer;
  onInboxReceived: OnLanInboxReceived;
  inboxDirectory: string;
  teamProjects?: TeamProjectPeerHandlers;
}) {
  blobResolver = options.resolveBlob;
  inboxReceiver = options.onInboxReceived;
  inboxStorageDir = options.inboxDirectory;
  if (options.teamProjects) {
    teamProjectHandlers = options.teamProjects;
  }
}

export function disconnectRevokedPeerSockets(filter: { libraryId?: string | number; grantId?: string | number }) {
  for (const [socket, meta] of activeSockets) {
    const matchLibrary = filter.libraryId !== undefined && meta.libraryId === String(filter.libraryId);
    const matchGrant = filter.grantId !== undefined && meta.grantId === String(filter.grantId);
    if (matchLibrary || matchGrant) {
      socket.destroy();
      activeSockets.delete(socket);
    }
  }
}

export function getActivePeerServerPort(): number {
  return peerServer?.listening ? boundPort : 0;
}

export async function startPeerTransferServer(port: number): Promise<number> {
  if (peerServer?.listening && boundPort === port) return boundPort;
  await stopPeerTransferServer();

  const peerApp = express();
  peerApp.disable("x-powered-by");

  peerApp.get("/peer/v1/ping", async (_req, res) => {
    const [identity, session] = await Promise.all([getOrCreateDeviceIdentity(), getStoredSession()]);
    res.set("Cache-Control", "no-store").json({
      ok: true,
      deviceId: identity.deviceId,
      deviceName: identity.deviceName,
      ...(session?.userId ? { userId: session.userId } : {}),
      version: 1,
    });
  });

  // 局域网 Range 流式直传本机原件或 CAS 文件（0 OSS 流量）
  peerApp.get("/peer/v1/blobs/:sha256", async (req, res) => {
    try {
      const sha256 = (req.params.sha256 || "").trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(sha256)) {
        return void res.status(400).json({ message: "无效的摘要参数" });
      }
      const verified = await verifyIncomingPeerRequest({
        method: "GET",
        path: `/peer/v1/blobs/${sha256}`,
        ticket: req.get("x-wauleflow-lan-ticket"),
        deviceId: req.get("x-wauleflow-peer-device-id"),
        timestamp: req.get("x-wauleflow-peer-ts"),
        nonce: req.get("x-wauleflow-peer-nonce"),
        signature: req.get("x-wauleflow-peer-sig"),
        expectedScope: "blob",
        expectedSha256: sha256,
      });
      const socketMeta = activeSockets.get(req.socket);
      if (socketMeta) {
        socketMeta.deviceId = verified.deviceId;
        if (verified.ticket.library_id !== undefined) socketMeta.libraryId = String(verified.ticket.library_id);
        if (verified.ticket.grant_id !== undefined) socketMeta.grantId = String(verified.ticket.grant_id);
      }
      if (!blobResolver) return void res.status(503).json({ message: "共享存储服务尚未就绪" });
      const found = await blobResolver(sha256, verified.ticket.library_id);
      if (!found) return void res.status(404).json({ message: "本机未找到对应文件" });
      const info = await stat(found.filePath);
      if (!info.isFile()) return void res.status(404).json({ message: "文件不可读" });
      const total = info.size;
      const rangeHeader = req.get("range");
      res.set("Accept-Ranges", "bytes");
      res.set("Content-Type", found.mimeType || "application/octet-stream");
      res.set("Cache-Control", "no-store");

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!match) return void res.status(416).end();
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= total) {
          return void res.status(416).set("Content-Range", `bytes */${total}`).end();
        }
        res.status(206);
        res.set("Content-Range", `bytes ${start}-${end}/${total}`);
        res.set("Content-Length", String(end - start + 1));
        const stream = createReadStream(found.filePath, { start, end, highWaterMark: 512 * 1024 });
        stream.on("error", () => { if (!res.destroyed) res.destroy(); });
        stream.pipe(res);
      } else {
        res.status(200);
        res.set("Content-Length", String(total));
        const stream = createReadStream(found.filePath, { highWaterMark: 512 * 1024 });
        stream.on("error", () => { if (!res.destroyed) res.destroy(); });
        stream.pipe(res);
      }
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
      if (!res.headersSent) res.status(status).json({ message: error instanceof Error ? error.message : "读取共享文件失败" });
    }
  });

  // 局域网直投收件箱（0 OSS 流量）
  peerApp.post("/peer/v1/inbox/receive", async (req, res) => {
    let tempPath = "";
    try {
      const verified = await verifyIncomingPeerRequest({
        method: "POST",
        path: "/peer/v1/inbox/receive",
        ticket: req.get("x-wauleflow-lan-ticket"),
        deviceId: req.get("x-wauleflow-peer-device-id"),
        timestamp: req.get("x-wauleflow-peer-ts"),
        nonce: req.get("x-wauleflow-peer-nonce"),
        signature: req.get("x-wauleflow-peer-sig"),
        expectedScope: "inbox",
      });
      if (!inboxReceiver || !inboxStorageDir) {
        return void res.status(503).json({ message: "收件箱服务尚未就绪" });
      }
      const rawFilename = decodeURIComponent(req.get("x-wauleflow-filename") || "received.bin");
      const filename = basename(rawFilename).replace(/[\\/\u0000-\u001f]/g, "_") || "received.bin";
      const mimeType = (req.get("x-wauleflow-mime-type") || "application/octet-stream").slice(0, 128);
      const senderDeviceName = decodeURIComponent(req.get("x-wauleflow-device-name") || verified.deviceId).slice(0, 128);
      const declaredSha256 = (req.get("x-wauleflow-sha256") || "").trim().toLowerCase();

      await mkdir(inboxStorageDir, { recursive: true, mode: 0o700 });
      const fileId = randomUUID();
      tempPath = join(inboxStorageDir, `.incoming-${fileId}.tmp`);
      const finalPath = join(inboxStorageDir, `${fileId}-${filename}`);
      const writer = createWriteStream(tempPath, { flags: "wx", mode: 0o600 });
      const hash = createHash("sha256");
      let sizeBytes = 0;

      await new Promise<void>((resolve, reject) => {
        req.on("data", (chunk: Buffer) => {
          sizeBytes += chunk.byteLength;
          hash.update(chunk);
          if (!writer.write(chunk)) {
            req.pause();
            writer.once("drain", () => req.resume());
          }
        });
        req.once("end", () => writer.end());
        req.once("error", reject);
        writer.once("error", reject);
        writer.once("finish", () => resolve());
      });

      const sha256 = hash.digest("hex");
      if (declaredSha256 && declaredSha256 !== sha256) {
        throw Object.assign(new Error("局域网投送文件摘要校验失败"), { status: 400 });
      }
      await rename(tempPath, finalPath);
      tempPath = "";
      const saved = await inboxReceiver({
        senderDeviceId: verified.deviceId,
        senderDeviceName,
        senderUserId: verified.ticket.sender_user_id,
        filename,
        mimeType,
        sizeBytes,
        sha256,
        localPath: finalPath,
      });
      res.status(200).json({ ok: true, id: saved.id, sha256, sizeBytes });
    } catch (error) {
      if (tempPath) await unlink(tempPath).catch(() => {});
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
      if (!res.headersSent) res.status(status).json({ message: error instanceof Error ? error.message : "局域网接收文件失败" });
    }
  });

  // 团队项目局域网只读列表（仅接受网关签发的 team_project 作用域票据，且实时核验当前登录账号归属）
  peerApp.get("/peer/v1/team-projects/list", async (req, res) => {
    try {
      const verified = await verifyIncomingPeerRequest({
        method: "GET",
        path: req.originalUrl,
        ticket: req.get("x-wauleflow-lan-ticket"),
        deviceId: req.get("x-wauleflow-peer-device-id"),
        timestamp: req.get("x-wauleflow-peer-ts"),
        nonce: req.get("x-wauleflow-peer-nonce"),
        signature: req.get("x-wauleflow-peer-sig"),
        expectedScope: "team_project",
      });
      if (!teamProjectHandlers) {
        return void res.status(503).json({ message: "团队项目查看服务尚未就绪" });
      }
      const items = await teamProjectHandlers.listProjects(verified.ticket);
      res.set("Cache-Control", "no-store").json({ items });
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
      if (!res.headersSent) res.status(status).json({ message: error instanceof Error ? error.message : "读取团队项目列表失败" });
    }
  });

  // 团队项目局域网只读目录列举
  peerApp.get("/peer/v1/team-projects/:projectId/files/list", async (req, res) => {
    try {
      const projectId = (req.params.projectId || "").trim().toLowerCase();
      if (!/^[a-f0-9]{16,64}$/.test(projectId)) {
        return void res.status(400).json({ message: "无效的项目标识" });
      }
      const verified = await verifyIncomingPeerRequest({
        method: "GET",
        path: req.originalUrl,
        ticket: req.get("x-wauleflow-lan-ticket"),
        deviceId: req.get("x-wauleflow-peer-device-id"),
        timestamp: req.get("x-wauleflow-peer-ts"),
        nonce: req.get("x-wauleflow-peer-nonce"),
        signature: req.get("x-wauleflow-peer-sig"),
        expectedScope: "team_project",
      });
      if (!teamProjectHandlers) {
        return void res.status(503).json({ message: "团队项目查看服务尚未就绪" });
      }
      const relPath = typeof req.query.path === "string" ? req.query.path : "";
      const entries = await teamProjectHandlers.listProjectFiles(verified.ticket, projectId, relPath);
      res.set("Cache-Control", "no-store").json({ entries });
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
      if (!res.headersSent) res.status(status).json({ message: error instanceof Error ? error.message : "读取项目目录失败" });
    }
  });

  // 团队项目局域网只读文件读取（支持 Range 206/200 流式输出，用于画布 JSON 与图片/视频/音频预览下载）
  peerApp.get("/peer/v1/team-projects/:projectId/files/read", async (req, res) => {
    try {
      const projectId = (req.params.projectId || "").trim().toLowerCase();
      if (!/^[a-f0-9]{16,64}$/.test(projectId)) {
        return void res.status(400).json({ message: "无效的项目标识" });
      }
      const verified = await verifyIncomingPeerRequest({
        method: "GET",
        path: req.originalUrl,
        ticket: req.get("x-wauleflow-lan-ticket"),
        deviceId: req.get("x-wauleflow-peer-device-id"),
        timestamp: req.get("x-wauleflow-peer-ts"),
        nonce: req.get("x-wauleflow-peer-nonce"),
        signature: req.get("x-wauleflow-peer-sig"),
        expectedScope: "team_project",
      });
      const socketMeta = activeSockets.get(req.socket);
      if (socketMeta) {
        socketMeta.deviceId = verified.deviceId;
      }
      if (!teamProjectHandlers) {
        return void res.status(503).json({ message: "团队项目查看服务尚未就绪" });
      }
      const relPath = typeof req.query.path === "string" ? req.query.path : "";
      const resolved = await teamProjectHandlers.resolveProjectFile(verified.ticket, projectId, relPath);
      const info = await stat(resolved.filePath);
      if (!info.isFile()) return void res.status(404).json({ message: "目标不是可读取文件" });
      const total = info.size;
      const rangeHeader = req.get("range");
      res.set("Accept-Ranges", "bytes");
      res.set("Content-Type", resolved.mimeType || "application/octet-stream");
      res.set("Cache-Control", "no-store");
      res.set("x-wauleflow-filename", encodeURIComponent(resolved.filename));

      if (rangeHeader && total > 0) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!match) return void res.status(416).end();
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= total) {
          return void res.status(416).set("Content-Range", `bytes */${total}`).end();
        }
        res.status(206);
        res.set("Content-Range", `bytes ${start}-${end}/${total}`);
        res.set("Content-Length", String(end - start + 1));
        const stream = createReadStream(resolved.filePath, { start, end, highWaterMark: 512 * 1024 });
        stream.on("error", () => { if (!res.destroyed) res.destroy(); });
        stream.pipe(res);
      } else {
        res.status(200);
        res.set("Content-Length", String(total));
        if (total === 0) {
          res.end();
          return;
        }
        const stream = createReadStream(resolved.filePath, { highWaterMark: 512 * 1024 });
        stream.on("error", () => { if (!res.destroyed) res.destroy(); });
        stream.pipe(res);
      }
    } catch (error) {
      const status = typeof (error as { status?: number })?.status === "number" ? (error as { status: number }).status : 500;
      if (!res.headersSent) res.status(status).json({ message: error instanceof Error ? error.message : "读取项目文件失败" });
    }
  });

  // 严禁暴露任何其他路径
  peerApp.use((_req, res) => {
    res.status(404).json({ message: "Not Found" });
  });

  const server = createServer(peerApp);
  server.on("connection", socket => {
    activeSockets.set(socket, {});
    socket.once("close", () => activeSockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // ACT: 协作专用端口仅挂载 /peer/v1/* 且强制双向 Ed25519 鉴权，不暴露主应用与工作区接口。
    server.listen(port, "0.0.0.0", () => {
      server.off("error", reject);
      resolve();
    });
  });

  peerServer = server;
  boundPort = port;
  return boundPort;
}

export async function stopPeerTransferServer(): Promise<void> {
  const current = peerServer;
  peerServer = null;
  boundPort = 0;
  if (!current) return;
  for (const socket of activeSockets.keys()) {
    socket.destroy();
  }
  activeSockets.clear();
  await new Promise<void>(resolve => current.close(() => resolve()));
}

export async function downloadBlobFromLanPeer(options: {
  ip: string;
  peerPort: number;
  ticket: string;
  sha256: string;
  targetPath: string;
  signal?: AbortSignal;
}): Promise<{ sizeBytes: number; sha256: string; contentType: string }> {
  const safeIp = assertPrivateLanIp(options.ip);
  const path = `/peer/v1/blobs/${options.sha256.toLowerCase()}`;
  const headers = await createSignedPeerHeaders({ method: "GET", path, ticket: options.ticket });
  await mkdir(dirname(options.targetPath), { recursive: true });
  return downloadUrlToFileStream({
    url: `http://${safeIp}:${options.peerPort}${path}`,
    targetPath: options.targetPath,
    headers,
    expectedSha256: options.sha256,
    signal: options.signal,
  });
}

export async function sendFileToLanPeer(options: {
  ip: string;
  peerPort: number;
  ticket: string;
  filePath: string;
  filename: string;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
  signal?: AbortSignal;
}): Promise<{ id: string }> {
  const safeIp = assertPrivateLanIp(options.ip);
  const identity = await getOrCreateDeviceIdentity();
  const path = "/peer/v1/inbox/receive";
  const signedHeaders = await createSignedPeerHeaders({ method: "POST", path, ticket: options.ticket });
  const nodeStream = createReadStream(options.filePath, { highWaterMark: 512 * 1024, signal: options.signal });
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  const init: RequestInit & { duplex?: "half" } = {
    method: "POST",
    headers: {
      ...signedHeaders,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(options.sizeBytes),
      "x-wauleflow-filename": encodeURIComponent(options.filename),
      "x-wauleflow-mime-type": options.mimeType,
      "x-wauleflow-sha256": options.sha256,
      "x-wauleflow-device-name": encodeURIComponent(identity.deviceName),
    },
    body: webStream as unknown as RequestInit["body"],
    duplex: "half",
    signal: options.signal,
    redirect: "error",
  };
  const response = await fetch(`http://${safeIp}:${options.peerPort}${path}`, init);
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { message?: string };
    throw Object.assign(new Error(body.message || `局域网投送失败（HTTP ${response.status}）`), { status: response.status });
  }
  const result = await response.json() as { id?: string };
  return { id: result.id || randomUUID() };
}
