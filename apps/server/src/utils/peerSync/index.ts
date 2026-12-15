import { randomUUID } from "node:crypto";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import type { Response } from "express";
import { lstat, mkdir, realpath } from "@wauleflow/file";
import conf from "@/utils/conf";
import { fetchCloudJson, getStoredSession, onAuthSessionChanged } from "@/utils/auth";
import { getNewYingzoChannel } from "@/utils/channel";
import { computeFileHashes, downloadUrlToFileStream, uploadFileToOss } from "@/utils/storage/ossDirect";
import { protectWorkspaceRoot, resolveWorkspacePath } from "@/utils/workspace/files";
import { getAssetsDirectory } from "@/utils/assets";
import {
  configureSharedAssetsTransport,
  copyFileExclusiveNoSymlink,
  getInboxDir,
  getStoredInboxItem,
  getStoredLibrary,
  handleRelayUploadRequest,
  indexLocalFileToSharedLibrary,
  inferMimeFromFilename,
  listStoredInboxItems,
  notifyLocalAssetWritten,
  notifyRelayReady,
  reconcileOwnedLibraryLocalFolder,
  removeStoredLibraryMeta,
  resolveBlobForLanPeer,
  syncLibraryChanges,
  updateInboxItemStatus,
  upsertInboxItem,
  type InboxItemRecord,
} from "@/utils/sharedAssets";
import {
  assertPrivateLanIp,
  getLocalPrivateIpv4Addresses,
  getOrCreateDeviceIdentity,
  isPrivateLanIpv4,
} from "./lanAuth";
import {
  broadcastLanBeaconNow,
  listDiscoveredLanPeers,
  onLanPeersChanged,
  probeLanPeer,
  startLanDiscovery,
  stopLanDiscovery,
} from "./lanDiscovery";
import {
  fetchCloudCollabPresence,
  fetchCloudOnlinePeers,
  isCloudSignalConnected,
  onCloudSignalEvent,
  requestCloudLanTicket,
  startCloudSignal,
  stopCloudSignal,
} from "./cloudSignal";
import {
  configurePeerTransferHandlers,
  disconnectRevokedPeerSockets,
  downloadBlobFromLanPeer,
  getActivePeerServerPort,
  sendFileToLanPeer,
  startPeerTransferServer,
  stopPeerTransferServer,
} from "./transfer";

export type PeerSyncMode = "auto" | "lanOnly" | "wanOnly";
export type PeerReceivePolicy = "ask" | "autoAccept" | "teamOnly";

export type TrustedPeerDevice = {
  deviceId: string;
  deviceName: string;
  addedAt: number;
};

export type PeerSyncConfig = {
  enabled: boolean;
  mode: PeerSyncMode;
  peerPort: number;
  receivePolicy: PeerReceivePolicy;
  trustedDevices: TrustedPeerDevice[];
};

export type MergedPeerInfo = {
  deviceId: string;
  deviceName: string;
  userId?: number;
  email?: string;
  username?: string;
  avatarUrl?: string;
  platform?: string;
  online: boolean;
  channel: "lan" | "wan" | "offline";
  lanIp?: string;
  peerPort?: number;
  rttMs?: number;
  sameUser: boolean;
  sameTeam: boolean;
  trusted: boolean;
};

export type MergedCollabContact = {
  userId: number;
  email: string;
  username: string;
  avatarUrl?: string;
  online: boolean;
  channel: "lan" | "wan" | "offline";
  lanIp?: string;
  rttMs?: number;
  sameUser: boolean;
  sameTeam: boolean;
  primaryDeviceId?: string;
  deviceCount: number;
  lastSeenAt?: number;
};

const defaultPeerConfig: PeerSyncConfig = {
  enabled: true,
  mode: "auto",
  peerPort: 43125,
  receivePolicy: "ask",
  trustedDevices: [],
};

const inboxEventClients = new Set<Response>();
let initialized = false;

export function getPeerSyncConfig(): PeerSyncConfig {
  const saved = conf.get("settings", {}).peerSync as Partial<PeerSyncConfig> | undefined;
  const mode: PeerSyncMode = saved?.mode === "lanOnly" || saved?.mode === "wanOnly" ? saved.mode : "auto";
  const receivePolicy: PeerReceivePolicy = saved?.receivePolicy === "autoAccept" || saved?.receivePolicy === "teamOnly"
    ? saved.receivePolicy
    : "ask";
  const peerPort = typeof saved?.peerPort === "number" && Number.isInteger(saved.peerPort) && saved.peerPort >= 1024 && saved.peerPort <= 65535
    ? saved.peerPort
    : defaultPeerConfig.peerPort;
  const trustedDevices = Array.isArray(saved?.trustedDevices)
    ? saved.trustedDevices.filter((item): item is TrustedPeerDevice =>
      Boolean(item && typeof item.deviceId === "string" && typeof item.deviceName === "string"))
    : [];
  return {
    enabled: saved?.enabled !== false,
    mode,
    peerPort,
    receivePolicy,
    trustedDevices,
  };
}

export async function savePeerSyncConfig(patch: Partial<PeerSyncConfig>): Promise<PeerSyncConfig> {
  const current = getPeerSyncConfig();
  const next: PeerSyncConfig = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
    mode: patch.mode === "auto" || patch.mode === "lanOnly" || patch.mode === "wanOnly" ? patch.mode : current.mode,
    peerPort: typeof patch.peerPort === "number" && Number.isInteger(patch.peerPort) && patch.peerPort >= 1024 && patch.peerPort <= 65535
      ? patch.peerPort
      : current.peerPort,
    receivePolicy: patch.receivePolicy === "ask" || patch.receivePolicy === "autoAccept" || patch.receivePolicy === "teamOnly"
      ? patch.receivePolicy
      : current.receivePolicy,
    trustedDevices: Array.isArray(patch.trustedDevices) ? patch.trustedDevices : current.trustedDevices,
  };
  const settings = conf.get("settings", {});
  conf.set("settings", { ...settings, peerSync: next });
  await applyPeerRuntimeState();
  return next;
}

function broadcastInboxEvent(eventName: string, payload: unknown) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of inboxEventClients) {
    if (!res.destroyed && !res.writableEnded) {
      res.write(frame);
    }
  }
}

export function connectInboxEventStream(res: Response) {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(": connected\n\n");
  inboxEventClients.add(res);
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(": keepalive\n\n");
  }, 20_000);
  const cleanup = () => {
    clearInterval(heartbeat);
    inboxEventClients.delete(res);
  };
  res.once("close", cleanup);
  res.socket?.once("close", cleanup);
}

async function tryFetchBlobViaLan(
  libraryId: string,
  sha256: string,
  targetPath: string,
  signal?: AbortSignal,
) {
  const config = getPeerSyncConfig();
  if (!config.enabled || config.mode === "wanOnly") return null;
  const lanPeers = listDiscoveredLanPeers();
  const session = await getStoredSession();
  const cloudPeers = await fetchCloudOnlinePeers(signal).catch(() => []);
  const authorizedDeviceIds = new Set(cloudPeers.map(peer => peer.deviceId));

  // 汇总同局域网候选设备（仅限云端已授权共享边界内的设备或本人同账号设备，避免向外部无关局域网设备探测）
  const candidates: { deviceId: string; ip: string; peerPort: number }[] = [];
  const seen = new Set<string>();
  for (const peer of lanPeers) {
    const isSelfUser = Boolean(session && peer.userId && peer.userId === session.userId);
    if (!authorizedDeviceIds.has(peer.deviceId) && !isSelfUser) continue;
    const key = `${peer.deviceId}@${peer.ip}:${peer.peerPort}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push({ deviceId: peer.deviceId, ip: peer.ip, peerPort: peer.peerPort });
    }
  }
  for (const peer of cloudPeers) {
    if (!peer.peerPort) continue;
    for (const addr of peer.lanAddrs) {
      if (!isPrivateLanIpv4(addr)) continue;
      const key = `${peer.deviceId}@${addr}:${peer.peerPort}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({ deviceId: peer.deviceId, ip: addr, peerPort: peer.peerPort });
      }
    }
  }

  for (const candidate of candidates) {
    signal?.throwIfAborted();
    const probe = await probeLanPeer(candidate.ip, candidate.peerPort, 150);
    if (!probe.reachable) continue;
    try {
      const numericLibraryId = Number(libraryId);
      const ticket = await requestCloudLanTicket({
        targetDeviceId: candidate.deviceId,
        scope: "blob",
        ...(Number.isSafeInteger(numericLibraryId) && numericLibraryId > 0 ? { libraryId: numericLibraryId } : {}),
        sha256,
      }, signal);
      return await downloadBlobFromLanPeer({
        ip: candidate.ip,
        peerPort: candidate.peerPort,
        ticket,
        sha256,
        targetPath,
        signal,
      });
    } catch {
      // 该源设备无此文件或票据不匹配，继续尝试下一候选设备
    }
  }
  return null;
}

export async function applyPeerRuntimeState(): Promise<void> {
  const config = getPeerSyncConfig();
  const session = await getStoredSession();
  if (!config.enabled || !session) {
    stopLanDiscovery();
    stopCloudSignal();
    await stopPeerTransferServer();
    return;
  }

  let activePort = config.peerPort;
  if (config.mode !== "wanOnly") {
    try {
      activePort = await startPeerTransferServer(config.peerPort);
    } catch (error) {
      console.warn(`协作局域网服务端口 ${config.peerPort} 启动失败：`, error);
    }
    await startLanDiscovery({ peerPort: activePort, userId: session.userId });
  } else {
    stopLanDiscovery();
    await stopPeerTransferServer();
  }

  startCloudSignal(activePort);
}

export async function initializePeerSyncRuntime(): Promise<void> {
  if (initialized) return;
  initialized = true;

  const { peerHandlers: teamProjectHandlers } = await import("@/utils/teamProjects");

  configurePeerTransferHandlers({
    resolveBlob: resolveBlobForLanPeer,
    inboxDirectory: getInboxDir(),
    teamProjects: teamProjectHandlers,
    onInboxReceived: async payload => {
      const id = randomUUID();
      const record: InboxItemRecord = {
        id,
        remoteId: "",
        senderUserId: payload.senderUserId ?? 0,
        senderEmail: "",
        senderDeviceId: payload.senderDeviceId,
        senderDeviceName: payload.senderDeviceName,
        filename: payload.filename,
        mimeType: payload.mimeType,
        sizeBytes: payload.sizeBytes,
        sha256: payload.sha256,
        channel: "lan",
        objectKey: "",
        localPath: payload.localPath,
        status: getPeerSyncConfig().receivePolicy === "autoAccept" ? "accepted" : "pending",
        createdAt: Date.now(),
      };
      await upsertInboxItem(record);
      broadcastInboxEvent("inboxItem", record);
      return { id };
    },
  });

  configureSharedAssetsTransport({
    tryFetchBlobViaLan,
    getSyncMode: () => getPeerSyncConfig().mode,
  });

  onCloudSignalEvent(event => {
    if (event.type === "signal.connected") {
      broadcastLanBeaconNow();
      void syncCloudInbox().then(items => {
        broadcastInboxEvent("inboxSync", { count: items.length });
      }).catch(() => {});
      broadcastInboxEvent("peerPresence", { type: "signal.connected" });
      return;
    }
    if (event.type === "library.access_revoked") {
      const payload = event.payload as { library_id?: string | number; grant_id?: string | number; unshared?: boolean };
      disconnectRevokedPeerSockets({ libraryId: payload.library_id, grantId: payload.grant_id });
      if (payload.library_id !== undefined && payload.library_id !== null) {
        // 仅清理共享索引元数据，绝不删除任何已缓存/已落盘到本地的文件
        void removeStoredLibraryMeta(String(payload.library_id)).catch(() => {});
      }
      broadcastInboxEvent("grantRevoked", payload);
      return;
    }
    if (event.type === "relay.upload_request") {
      const payload = event.payload as { library_id: string | number; item_id: string | number; sha256: string; request_id: string };
      void handleRelayUploadRequest(payload).catch(error => {
        console.warn("源设备响应中转上传失败：", error);
      });
      return;
    }
    if (event.type === "relay.ready") {
      notifyRelayReady(event.payload as { library_id?: string | number; item_id?: string | number; sha256?: string; download_url?: string });
      return;
    }
    if (event.type === "inbox.item") {
      void syncCloudInbox().then(items => {
        broadcastInboxEvent("inboxSync", { count: items.length });
      }).catch(() => {});
      return;
    }
    if (event.type === "team.invitation") {
      getNewYingzoChannel().invalidateSessionCache();
      broadcastInboxEvent("teamInvitation", event.payload);
      return;
    }
    if (event.type === "team.invitation_revoked") {
      getNewYingzoChannel().invalidateSessionCache();
      broadcastInboxEvent("teamInvitationRevoked", event.payload);
      return;
    }
    if (event.type === "team.invitation_rejected") {
      getNewYingzoChannel().invalidateSessionCache();
      broadcastInboxEvent("teamInvitationRejected", event.payload);
      return;
    }
    if (event.type === "team.membership_changed") {
      getNewYingzoChannel().invalidateSessionCache();
      broadcastInboxEvent("teamMembershipChanged", event.payload);
      return;
    }
    if (event.type === "team.quota_changed") {
      getNewYingzoChannel().invalidateSessionCache();
      broadcastInboxEvent("teamQuotaChanged", event.payload);
      return;
    }
    if (event.type === "library.grant_created") {
      broadcastInboxEvent("libraryGrantCreated", event.payload);
      return;
    }
    if (event.type === "library.grant_updated") {
      broadcastInboxEvent("libraryGrantUpdated", event.payload);
      return;
    }
    if (event.type === "library.items_changed") {
      const payload = event.payload as { library_id?: string | number };
      const libId = payload.library_id !== undefined && payload.library_id !== null ? String(payload.library_id) : "";
      if (libId) {
        void getStoredLibrary(libId).then(async lib => {
          if (lib?.kind === "ownedShared" && lib.localFolderPath) {
            await syncLibraryChanges(libId).catch(() => null);
            await reconcileOwnedLibraryLocalFolder(libId).catch(() => null);
          }
          broadcastInboxEvent("libraryItemsChanged", event.payload);
        }).catch(() => {
          broadcastInboxEvent("libraryItemsChanged", event.payload);
        });
      } else {
        broadcastInboxEvent("libraryItemsChanged", event.payload);
      }
      return;
    }
    if (event.type === "peer.online" || event.type === "peer.offline") {
      if (event.type === "peer.online") {
        broadcastLanBeaconNow();
        const followUp = setTimeout(() => {
          broadcastInboxEvent("peerPresence", { type: "peer.lan_recheck" });
        }, 1_500);
        followUp.unref();
      }
      broadcastInboxEvent("peerPresence", { type: event.type, ...(event.payload as Record<string, unknown>) });
    }
  });

  onLanPeersChanged(() => {
    broadcastInboxEvent("peerPresence", { type: "lan.changed" });
  });

  onAuthSessionChanged(() => {
    void applyPeerRuntimeState().catch(error => console.warn("切换协作运行状态失败：", error));
  });

  await applyPeerRuntimeState().catch(error => console.warn("初始化协作运行状态失败：", error));
}

export async function getPeerRuntimeStatus() {
  const identity = await getOrCreateDeviceIdentity();
  const config = getPeerSyncConfig();
  return {
    config,
    deviceId: identity.deviceId,
    deviceName: identity.deviceName,
    lanAddresses: getLocalPrivateIpv4Addresses(),
    listeningPort: getActivePeerServerPort(),
    cloudConnected: isCloudSignalConnected(),
  };
}

export async function listMergedPeers(signal?: AbortSignal): Promise<{
  self: { deviceId: string; deviceName: string; lanAddresses: string[]; listeningPort: number; cloudConnected: boolean };
  contacts: MergedCollabContact[];
  users: MergedCollabContact[];
  lanPeers: MergedPeerInfo[];
  cloudPeers: MergedPeerInfo[];
  all: MergedPeerInfo[];
  peers: MergedPeerInfo[];
  list: MergedPeerInfo[];
}> {
  const identity = await getOrCreateDeviceIdentity();
  const config = getPeerSyncConfig();
  const session = await getStoredSession();
  const trustedSet = new Set(config.trustedDevices.map(item => item.deviceId));
  const lanList = config.mode === "wanOnly" ? [] : listDiscoveredLanPeers();
  const { peers: cloudList, contacts: cloudContacts } = await fetchCloudCollabPresence(signal).catch(() => ({ peers: [], contacts: [] }));

  const mergedMap = new Map<string, MergedPeerInfo>();
  const cloudLanAddrsByDevice = new Map<string, { addrs: string[]; port: number }>();
  for (const peer of cloudList) {
    if (peer.deviceId === identity.deviceId) continue;
    mergedMap.set(peer.deviceId, {
      deviceId: peer.deviceId,
      deviceName: peer.deviceName,
      userId: peer.userId,
      email: peer.email,
      username: peer.username,
      avatarUrl: peer.avatarUrl,
      platform: peer.platform,
      online: peer.online,
      channel: peer.online ? "wan" : "offline",
      peerPort: peer.peerPort,
      sameUser: Boolean(session && peer.userId === session.userId),
      sameTeam: Boolean(peer.sameTeam),
      trusted: trustedSet.has(peer.deviceId),
    });
    if (peer.online && peer.peerPort && peer.lanAddrs.length) {
      cloudLanAddrsByDevice.set(peer.deviceId, { addrs: peer.lanAddrs, port: peer.peerPort });
    }
  }

  // 1. 探测局域网 UDP/mDNS 发现的授权设备
  await Promise.all(lanList.map(async lan => {
    if (lan.deviceId === identity.deviceId) return;
    const existing = mergedMap.get(lan.deviceId);
    // 若物理设备在局域网广播的新 userId 与云端记录的旧账号不一致（如成员已切换为个人账号），立即置旧记录离线并不合并
    if (existing?.userId && lan.userId && lan.userId !== existing.userId) {
      existing.online = false;
      existing.channel = "offline";
      existing.lanIp = undefined;
      return;
    }
    const isSelfUser = Boolean(session && lan.userId && lan.userId === session.userId);
    // 已登录态严格遵守云端共享隔离边界（仅允许云端权威授权的同团队/已共享设备或本人其他设备合并展示为 LAN 直连）
    if (session && !existing && !isSelfUser) return;
    const probe = await probeLanPeer(lan.ip, lan.peerPort, 600);
    const expectedUserId = existing?.userId ?? lan.userId;
    if (probe.reachable && probe.deviceId && probe.deviceId !== lan.deviceId) {
      return;
    }
    if (probe.reachable && probe.userId !== undefined && expectedUserId && probe.userId !== expectedUserId) {
      // 实时探活发现目标设备已切换为其他登录账号（例如个人账号），立即隔离离线状态
      if (existing) {
        existing.online = false;
        existing.channel = "offline";
        existing.lanIp = undefined;
      }
      return;
    }
    const merged: MergedPeerInfo = {
      deviceId: lan.deviceId,
      deviceName: existing?.deviceName || lan.deviceName,
      userId: expectedUserId,
      email: existing?.email,
      username: existing?.username,
      avatarUrl: existing?.avatarUrl,
      platform: existing?.platform,
      online: probe.reachable || Boolean(existing?.online),
      channel: probe.reachable ? "lan" : existing?.online ? "wan" : "offline",
      lanIp: probe.reachable ? lan.ip : undefined,
      peerPort: lan.peerPort,
      rttMs: probe.rttMs,
      sameUser: existing?.sameUser ?? isSelfUser,
      sameTeam: existing?.sameTeam ?? false,
      trusted: trustedSet.has(lan.deviceId),
    };
    mergedMap.set(lan.deviceId, merged);
  }));

  // 2. 主动探测云端在线设备上报的私网地址，避免局域网重连后因广播包尚未到达而滞留为 WAN 在线
  if (config.mode !== "wanOnly") {
    const localIpSet = new Set(getLocalPrivateIpv4Addresses());
    await Promise.all([...mergedMap.values()].map(async peer => {
      if (peer.channel === "lan" || !peer.online) return;
      const hint = cloudLanAddrsByDevice.get(peer.deviceId);
      if (!hint) return;
      for (const addr of hint.addrs) {
        if (!isPrivateLanIpv4(addr) || localIpSet.has(addr)) continue;
        const probe = await probeLanPeer(addr, hint.port, 600);
        if (!probe.reachable) continue;
        if (probe.deviceId && probe.deviceId !== peer.deviceId) continue;
        if (probe.userId !== undefined && peer.userId && probe.userId !== peer.userId) {
          // 目标设备已切换账号，绝不视为原团队成员在线
          peer.online = false;
          peer.channel = "offline";
          peer.lanIp = undefined;
          break;
        }
        peer.channel = "lan";
        peer.lanIp = addr;
        peer.peerPort = hint.port;
        peer.rttMs = probe.rttMs;
        break;
      }
    }));
  }

  const all = [...mergedMap.values()].sort((a, b) => {
    const score = (p: MergedPeerInfo) => (p.channel === "lan" ? 2 : p.channel === "wan" ? 1 : 0);
    return score(b) - score(a);
  });

  // 3. 按「用户」聚合在线/离线协作成员（含头像、昵称、邮箱与最优通道）
  const contactMap = new Map<number, MergedCollabContact>();
  for (const contact of cloudContacts) {
    if (session && contact.userId === session.userId) continue;
    // 若该用户的在线设备全部已被实时局域网探活判定为切换账号离线，同步校准在线状态
    const activeDevices = contact.devices.filter(dev => {
      const merged = mergedMap.get(dev.deviceId);
      return merged ? merged.online : dev.online;
    });
    const effectiveOnline = contact.devices.length > 0 ? activeDevices.length > 0 : contact.online;
    contactMap.set(contact.userId, {
      userId: contact.userId,
      email: contact.email,
      username: (contact.username || "").trim(),
      avatarUrl: contact.avatarUrl,
      online: effectiveOnline,
      channel: effectiveOnline ? "wan" : "offline",
      sameUser: false,
      sameTeam: Boolean(contact.sameTeam),
      deviceCount: activeDevices.length,
      lastSeenAt: contact.lastSeenAt,
    });
  }

  for (const peer of all) {
    if (!peer.userId || peer.sameUser) continue;
    let entry = contactMap.get(peer.userId);
    if (!entry) {
      entry = {
        userId: peer.userId,
        email: peer.email || "",
        username: (peer.username || "").trim(),
        avatarUrl: peer.avatarUrl,
        online: peer.online,
        channel: peer.channel,
        sameUser: false,
        sameTeam: peer.sameTeam,
        deviceCount: 0,
      };
      contactMap.set(peer.userId, entry);
    }
    if (peer.email && !entry.email) entry.email = peer.email;
    if (peer.username && !entry.username) entry.username = peer.username.trim();
    if (peer.avatarUrl && !entry.avatarUrl) entry.avatarUrl = peer.avatarUrl;
    if (peer.sameTeam) entry.sameTeam = true;
    if (peer.online) {
      entry.online = true;
      entry.deviceCount = Math.max(entry.deviceCount, 1);
      if (peer.channel === "lan") {
        const betterRtt = entry.channel !== "lan"
          || (peer.rttMs !== undefined && (entry.rttMs === undefined || peer.rttMs < entry.rttMs));
        if (betterRtt) {
          entry.channel = "lan";
          entry.lanIp = peer.lanIp;
          entry.rttMs = peer.rttMs;
          entry.primaryDeviceId = peer.deviceId;
        }
      } else if (entry.channel === "offline") {
        entry.channel = "wan";
        entry.primaryDeviceId = entry.primaryDeviceId || peer.deviceId;
      }
    }
  }

  const contacts = [...contactMap.values()].sort((a, b) => {
    const score = (c: MergedCollabContact) => (c.channel === "lan" ? 3 : c.channel === "wan" ? 2 : 1);
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (a.username || a.email).localeCompare(b.username || b.email);
  });

  return {
    self: {
      deviceId: identity.deviceId,
      deviceName: identity.deviceName,
      lanAddresses: getLocalPrivateIpv4Addresses(),
      listeningPort: getActivePeerServerPort(),
      cloudConnected: isCloudSignalConnected(),
    },
    contacts,
    users: contacts,
    lanPeers: all.filter(item => item.channel === "lan"),
    cloudPeers: all.filter(item => item.channel !== "lan"),
    all,
    peers: all,
    list: all,
  };
}

// ==================== 收件箱全链路 ====================

export async function syncCloudInbox(signal?: AbortSignal): Promise<InboxItemRecord[]> {
  const session = await getStoredSession();
  if (session) {
    try {
      const raw = await fetchCloudJson<{ items?: Record<string, unknown>[] } | Record<string, unknown>[]>("/api/v1/collab/inbox", {
        method: "GET",
        authenticated: true,
        timeoutMs: 12000,
        signal,
      });
      const list = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : [];
      for (const row of list) {
        const remoteId = String(row.item_id ?? row.id ?? "");
        if (!remoteId) continue;
        const existing = await getStoredInboxItem(remoteId);
        await upsertInboxItem({
          id: existing?.id || `cloud-${remoteId}`,
          remoteId,
          senderUserId: Number(row.sender_user_id ?? row.senderUserId ?? 0),
          senderEmail: String(row.sender_email ?? row.senderEmail ?? ""),
          senderDeviceId: String(row.sender_device_id ?? row.senderDeviceId ?? ""),
          senderDeviceName: String(row.sender_device_name ?? row.senderDeviceName ?? "远端设备"),
          filename: String(row.filename ?? "shared.bin"),
          mimeType: String(row.mime_type ?? row.mimeType ?? inferMimeFromFilename(String(row.filename ?? ""))),
          sizeBytes: Number(row.size_bytes ?? row.sizeBytes ?? 0),
          sha256: String(row.sha256 ?? ""),
          channel: "wan",
          objectKey: String(row.object_key ?? row.objectKey ?? ""),
          localPath: existing?.localPath ?? "",
          status: existing?.status ?? (row.status === "accepted" || row.status === "rejected" ? row.status : "pending"),
          createdAt: typeof row.created_at === "string" ? Date.parse(row.created_at) || Date.now() : Date.now(),
        });
      }
    } catch {
      // 离线直接回退返回本地 SQLite 收件箱
    }
  }
  return listStoredInboxItems();
}

export async function sendFileToPeer(params: {
  sourcePath: string;
  targetDeviceId?: string;
  targetUserId?: number;
  targetEmail?: string;
  filename?: string;
  mimeType?: string;
  note?: string;
  signal?: AbortSignal;
}): Promise<{ channel: "lan" | "wan"; deliveryId: string }> {
  const config = getPeerSyncConfig();
  const realFile = await realpath(params.sourcePath);
  const info = await lstat(realFile);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw Object.assign(new Error("只能投送普通本地文件"), { status: 400 });
  }
  const filename = params.filename?.trim() || basename(realFile);
  const mimeType = params.mimeType?.trim() || inferMimeFromFilename(filename);
  const hashes = await computeFileHashes(realFile, params.signal);

  // 1. 局域网优先直投（auto / lanOnly）：支持按设备或按用户自动查找局域网可达设备
  if (config.mode !== "wanOnly" && (params.targetDeviceId || params.targetUserId)) {
    const discovered = listDiscoveredLanPeers();
    const candidates: { deviceId: string; userId?: number; ip: string; peerPort: number }[] = [];
    const seenCandidate = new Set<string>();
    for (const item of discovered) {
      const matchDevice = params.targetDeviceId ? item.deviceId === params.targetDeviceId : false;
      const matchUser = !params.targetDeviceId && params.targetUserId ? item.userId === params.targetUserId : false;
      if (!matchDevice && !matchUser) continue;
      const key = `${item.deviceId}@${item.ip}:${item.peerPort}`;
      if (!seenCandidate.has(key)) {
        seenCandidate.add(key);
        candidates.push({ deviceId: item.deviceId, userId: item.userId, ip: item.ip, peerPort: item.peerPort });
      }
    }
    if (!candidates.length) {
      const cloudPeers = await fetchCloudOnlinePeers(params.signal).catch(() => []);
      for (const peer of cloudPeers) {
        if (!peer.online || !peer.peerPort) continue;
        const matchDevice = params.targetDeviceId ? peer.deviceId === params.targetDeviceId : false;
        const matchUser = !params.targetDeviceId && params.targetUserId ? peer.userId === params.targetUserId : false;
        if (!matchDevice && !matchUser) continue;
        for (const addr of peer.lanAddrs) {
          if (!isPrivateLanIpv4(addr)) continue;
          const key = `${peer.deviceId}@${addr}:${peer.peerPort}`;
          if (!seenCandidate.has(key)) {
            seenCandidate.add(key);
            candidates.push({ deviceId: peer.deviceId, userId: peer.userId, ip: addr, peerPort: peer.peerPort });
          }
        }
      }
    }
    for (const candidate of candidates) {
      const safeIp = assertPrivateLanIp(candidate.ip);
      const probe = await probeLanPeer(safeIp, candidate.peerPort, 150);
      if (!probe.reachable) continue;
      let resolvedTargetUserId = params.targetUserId ?? candidate.userId;
      if (!resolvedTargetUserId || resolvedTargetUserId <= 0) {
        const cloudPeer = (await fetchCloudOnlinePeers(params.signal).catch(() => []))
          .find(item => item.deviceId === candidate.deviceId);
        if (cloudPeer?.userId && cloudPeer.userId > 0) {
          resolvedTargetUserId = cloudPeer.userId;
        }
      }
      if (!resolvedTargetUserId || resolvedTargetUserId <= 0) continue;
      try {
        const ticket = await requestCloudLanTicket({
          targetDeviceId: candidate.deviceId,
          targetUserId: resolvedTargetUserId,
          scope: "inbox",
          sha256: hashes.sha256,
        }, params.signal);
        const sent = await sendFileToLanPeer({
          ip: safeIp,
          peerPort: candidate.peerPort,
          ticket,
          filePath: realFile,
          filename,
          mimeType,
          sha256: hashes.sha256,
          sizeBytes: hashes.sizeBytes,
          signal: params.signal,
        });
        return { channel: "lan", deliveryId: sent.id };
      } catch (error) {
        const status = typeof error === "object" && error !== null && "status" in error
          ? Number((error as { status?: unknown }).status)
          : 0;
        if (config.mode === "lanOnly" || status === 403) throw error;
        // auto 模式 LAN 失败平滑降级 WAN OSS 中转
      }
    }
    if (config.mode === "lanOnly") {
      throw Object.assign(new Error("当前设置为「仅局域网直传」，目标用户不在同局域网或当前离线；如需向离线用户发送请切换为「自动」或「仅跨网」"), { status: 503, code: "LAN_UNREACHABLE" });
    }
  } else if (config.mode === "lanOnly") {
    throw Object.assign(new Error("当前设置为「仅局域网直传」，请选择局域网在线用户"), { status: 400 });
  }

  // 2. WAN 模式：100% 本地流式直传 OSS transit/relay/，再调纯 JSON /api/v1/collab/push
  const uploaded = await uploadFileToOss({
    filePath: realFile,
    purpose: "relay",
    filename,
    mimeType,
    signal: params.signal,
  });
  const identity = await getOrCreateDeviceIdentity();
  const pushed = await fetchCloudJson<{ id?: string | number; item_id?: string | number }>("/api/v1/collab/push", {
    method: "POST",
    authenticated: true,
    body: {
      sender_device_id: identity.deviceId,
      sender_device_name: identity.deviceName,
      ...(params.targetDeviceId ? { target_device_id: params.targetDeviceId } : {}),
      ...(params.targetUserId ? { target_user_id: params.targetUserId } : {}),
      ...(params.targetEmail ? { target_email: params.targetEmail.trim() } : {}),
      object_key: uploaded.objectKey,
      filename,
      mime_type: mimeType,
      size_bytes: uploaded.sizeBytes,
      sha256: uploaded.sha256,
      ...(params.note ? { note: params.note.trim() } : {}),
    },
    signal: params.signal,
  });
  return { channel: "wan", deliveryId: String(pushed.item_id ?? pushed.id ?? randomUUID()) };
}

export async function ensureInboxItemDownloaded(id: string, signal?: AbortSignal): Promise<{ item: InboxItemRecord; filePath: string }> {
  const item = await getStoredInboxItem(id);
  if (!item) throw Object.assign(new Error("收件箱条目不存在"), { status: 404 });
  if (item.localPath) {
    const info = await lstat(item.localPath).catch(() => null);
    if (info?.isFile() && !info.isSymbolicLink()) {
      return { item, filePath: item.localPath };
    }
  }
  if (!item.remoteId) {
    throw Object.assign(new Error("该局域网投送文件已不在本机"), { status: 404 });
  }
  const urlRes = await fetchCloudJson<{ download_url?: string; url?: string }>(
    `/api/v1/collab/inbox/${encodeURIComponent(item.remoteId)}/download-url`,
    { method: "GET", authenticated: true, signal },
  );
  const downloadUrl = urlRes.download_url || urlRes.url;
  if (!downloadUrl) throw Object.assign(new Error("云端未返回投送文件下载地址"), { status: 502 });
  await mkdir(getInboxDir(), { recursive: true, mode: 0o700 });
  const safeName = basename(item.filename).replace(/[\\/\u0000-\u001f]/g, "_") || "received.bin";
  const destPath = join(getInboxDir(), `${item.id}-${safeName}`);
  await downloadUrlToFileStream({
    url: downloadUrl,
    targetPath: destPath,
    expectedSha256: item.sha256 || undefined,
    signal,
  });
  await updateInboxItemStatus(item.id, item.status, destPath);
  return { item: { ...item, localPath: destPath }, filePath: destPath };
}

export async function ackInboxItem(id: string, action: "accept" | "reject", signal?: AbortSignal): Promise<InboxItemRecord> {
  const item = await getStoredInboxItem(id);
  if (!item) throw Object.assign(new Error("收件箱条目不存在"), { status: 404 });
  const nextStatus = action === "accept" ? "accepted" : "rejected";
  if (item.remoteId) {
    await fetchCloudJson(`/api/v1/collab/inbox/${encodeURIComponent(item.remoteId)}/ack`, {
      method: "POST",
      authenticated: true,
      body: { action },
      signal,
    }).catch(() => {});
  }
  await updateInboxItemStatus(item.id, nextStatus);
  const updated = { ...item, status: nextStatus } as InboxItemRecord;
  broadcastInboxEvent("inboxUpdated", updated);
  return updated;
}

export async function materializeInboxItemToWorkspace(params: {
  id: string;
  cwd: string;
  targetDirectory?: string;
  signal?: AbortSignal;
}) {
  const { item, filePath } = await ensureInboxItemDownloaded(params.id, params.signal);
  const rootDir = await realpath(params.cwd);
  const subDir = params.targetDirectory?.trim() || "assets/inbox";
  const safeName = basename(item.filename).replace(/[\\/\u0000-\u001f]/g, "_") || "received.bin";
  const ext = extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  const relCandidate = join(subDir, `${stem}-${randomUUID().slice(0, 8)}${ext}`).replace(/\\/g, "/");
  const destination = await resolveWorkspacePath(rootDir, relCandidate, true);
  protectWorkspaceRoot(rootDir, destination.path);
  await mkdir(resolve(rootDir, subDir), { recursive: true });
  const { sizeBytes } = await copyFileExclusiveNoSymlink(filePath, destination.path);
  await ackInboxItem(item.id, "accept", params.signal).catch(() => {});
  const workspacePath = relative(rootDir, destination.path).split(sep).join("/");
  return {
    workspacePath,
    relativePath: workspacePath,
    path: workspacePath,
    filename: item.filename,
    mimeType: item.mimeType,
    sizeBytes,
    sha256: item.sha256,
  };
}

export async function saveInboxItemToLibrary(params: {
  id: string;
  targetFolder?: string;
  sharedLibraryId?: string;
  signal?: AbortSignal;
}) {
  const { item, filePath } = await ensureInboxItemDownloaded(params.id, params.signal);
  const assetsRoot = await getAssetsDirectory();
  const subDir = params.targetFolder?.trim() || "inbox";
  const safeName = basename(item.filename).replace(/[\\/\u0000-\u001f]/g, "_") || "received.bin";
  const ext = extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  const relPath = join(subDir, `${stem}-${randomUUID().slice(0, 8)}${ext}`).replace(/\\/g, "/");
  const destination = await resolveWorkspacePath(assetsRoot, relPath, true);
  protectWorkspaceRoot(assetsRoot, destination.path);
  await mkdir(resolve(assetsRoot, subDir), { recursive: true });
  await copyFileExclusiveNoSymlink(filePath, destination.path);
  if (params.sharedLibraryId) {
    await indexLocalFileToSharedLibrary({
      libraryId: params.sharedLibraryId,
      filePath: destination.path,
      relPath,
      mimeType: item.mimeType,
    }, params.signal);
  } else {
    await notifyLocalAssetWritten(destination.path);
  }
  await ackInboxItem(item.id, "accept", params.signal).catch(() => {});
  return {
    assetPath: relative(assetsRoot, destination.path).split(sep).join("/"),
    filename: item.filename,
    mimeType: item.mimeType,
  };
}
