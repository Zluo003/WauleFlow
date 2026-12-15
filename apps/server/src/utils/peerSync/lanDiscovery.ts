import dgram from "node:dgram";
import {
  assertPrivateLanIp,
  getLocalLanBroadcastAddresses,
  getLocalPrivateIpv4Addresses,
  getOrCreateDeviceIdentity,
  isPrivateLanIpv4,
} from "./lanAuth";

export const defaultLanDiscoveryPort = 43126;
const mdnsMulticastAddress = "224.0.0.251";
const mdnsPort = 5353;
const mdnsServiceName = "_wauleflow-peer._tcp.local";
const beaconIntervalMs = 2_500;
const peerExpireMs = 10_000;

export type DiscoveredLanPeer = {
  deviceId: string;
  deviceName: string;
  userId?: number;
  ip: string;
  peerPort: number;
  lastSeenAt: number;
  via: "udp" | "mdns";
};

type BeaconPacket = {
  proto: "wauleflow-peer-v1";
  deviceId: string;
  deviceName: string;
  userId?: number;
  peerPort: number;
  ts: number;
};

let udpSocket: dgram.Socket | null = null;
let mdnsSocket: dgram.Socket | null = null;
let beaconTimer: ReturnType<typeof setInterval> | null = null;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;
let activePeerPort = 43125;
let activeUserId: number | undefined;
const discoveredPeers = new Map<string, DiscoveredLanPeer>();
const changeListeners = new Set<() => void>();

export function onLanPeersChanged(listener: () => void) {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

function notifyLanPeersChanged() {
  for (const listener of changeListeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function broadcastLanBeaconNow() {
  void broadcastBeacon();
}

function encodeDnsName(name: string): Buffer {
  const labels = name.split(".").filter(Boolean).map(label => {
    const bytes = Buffer.from(label, "utf8");
    return Buffer.concat([Buffer.from([bytes.length]), bytes]);
  });
  return Buffer.concat([...labels, Buffer.from([0])]);
}

function buildMdnsAnnouncePacket(payload: BeaconPacket): Buffer {
  // 轻量标准 mDNS TXT 响应报文（服务名 _wauleflow-peer._tcp.local），无任何 Token 或敏感字段
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);      // ID = 0
  header.writeUInt16BE(0x8400, 2); // Response + Authoritative
  header.writeUInt16BE(0, 4);      // QDCOUNT
  header.writeUInt16BE(1, 6);      // ANCOUNT = 1
  const nameBuf = encodeDnsName(mdnsServiceName);
  const txtData = Buffer.from(JSON.stringify(payload), "utf8");
  const txtRecord = Buffer.concat([Buffer.from([Math.min(255, txtData.length)]), txtData.subarray(0, 255)]);
  const meta = Buffer.alloc(10);
  meta.writeUInt16BE(16, 0); // TYPE TXT
  meta.writeUInt16BE(1, 2);  // CLASS IN
  meta.writeUInt32BE(30, 4); // TTL 30s
  meta.writeUInt16BE(txtRecord.length, 8);
  return Buffer.concat([header, nameBuf, meta, txtRecord]);
}

function parseBeaconFromMdns(buffer: Buffer): BeaconPacket | null {
  const text = buffer.toString("utf8");
  const marker = text.indexOf('{"proto":"wauleflow-peer-v1"');
  if (marker < 0) return null;
  const end = text.indexOf("}", marker);
  if (end < 0) return null;
  try {
    return JSON.parse(text.slice(marker, end + 1)) as BeaconPacket;
  } catch {
    return null;
  }
}

function recordBeacon(packet: unknown, remoteAddress: string, selfDeviceId: string, via: "udp" | "mdns") {
  if (!isPrivateLanIpv4(remoteAddress)) return;
  if (!packet || typeof packet !== "object") return;
  const data = packet as Partial<BeaconPacket>;
  if (data.proto !== "wauleflow-peer-v1") return;
  if (typeof data.deviceId !== "string" || !data.deviceId.trim() || data.deviceId === selfDeviceId) return;
  if (typeof data.peerPort !== "number" || !Number.isInteger(data.peerPort) || data.peerPort < 1024 || data.peerPort > 65535) return;
  const nextIp = remoteAddress.replace(/^::ffff:/i, "");
  const previous = discoveredPeers.get(data.deviceId);
  const nextPeer: DiscoveredLanPeer = {
    deviceId: data.deviceId,
    deviceName: typeof data.deviceName === "string" && data.deviceName.trim() ? data.deviceName.trim().slice(0, 128) : data.deviceId,
    userId: typeof data.userId === "number" ? data.userId : undefined,
    ip: nextIp,
    peerPort: data.peerPort,
    lastSeenAt: Date.now(),
    via,
  };
  discoveredPeers.set(data.deviceId, nextPeer);
  if (!previous || previous.ip !== nextPeer.ip || previous.peerPort !== nextPeer.peerPort || previous.userId !== nextPeer.userId) {
    notifyLanPeersChanged();
  }
}

async function broadcastBeacon() {
  if (!udpSocket && !mdnsSocket) return;
  if (!getLocalPrivateIpv4Addresses().length) return;
  const identity = await getOrCreateDeviceIdentity();
  const packet: BeaconPacket = {
    proto: "wauleflow-peer-v1",
    deviceId: identity.deviceId,
    deviceName: identity.deviceName,
    ...(activeUserId ? { userId: activeUserId } : {}),
    peerPort: activePeerPort,
    ts: Date.now(),
  };
  if (udpSocket) {
    const raw = Buffer.from(JSON.stringify(packet), "utf8");
    for (const broadcastAddr of getLocalLanBroadcastAddresses()) {
      try {
        udpSocket.send(raw, defaultLanDiscoveryPort, broadcastAddr);
      } catch {
        // 个别网卡不可发送广播时忽略
      }
    }
  }
  if (mdnsSocket) {
    try {
      const mdnsBuf = buildMdnsAnnouncePacket(packet);
      mdnsSocket.send(mdnsBuf, mdnsPort, mdnsMulticastAddress);
    } catch {
      // mDNS 多播发送失败时自动依赖 UDP 广播
    }
  }
}

export async function startLanDiscovery(options: { peerPort: number; userId?: number }): Promise<void> {
  const userChanged = activeUserId !== options.userId;
  activePeerPort = options.peerPort;
  activeUserId = options.userId;
  const identity = await getOrCreateDeviceIdentity();

  if (!udpSocket) {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    socket.on("message", (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString("utf8"));
        recordBeacon(parsed, rinfo.address, identity.deviceId, "udp");
      } catch {
        // 忽略非本协议 UDP 数据包
      }
    });
    socket.on("error", error => {
      console.warn("LAN UDP 发现监听异常：", error.message);
    });
    await new Promise<void>(resolve => {
      socket.bind(defaultLanDiscoveryPort, () => {
        try { socket.setBroadcast(true); } catch { /* ignore */ }
        resolve();
      });
      socket.once("error", () => resolve());
    });
    udpSocket = socket;
  }

  if (!mdnsSocket) {
    try {
      const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
      socket.on("message", (msg, rinfo) => {
        const parsed = parseBeaconFromMdns(msg);
        if (parsed) recordBeacon(parsed, rinfo.address, identity.deviceId, "mdns");
      });
      socket.on("error", () => { /* mDNS 属于增强能力，失败时静默降级 */ });
      await new Promise<void>(resolve => {
        socket.bind(mdnsPort, () => {
          try {
            socket.addMembership(mdnsMulticastAddress);
            socket.setMulticastTTL(1);
          } catch { /* 某些容器/系统无多播权限 */ }
          resolve();
        });
        socket.once("error", () => resolve());
      });
      mdnsSocket = socket;
    } catch {
      // mDNS 不可用时仅用 UDP 43126 发现
    }
  }

  if (!beaconTimer) {
    void broadcastBeacon();
    const warmup = setTimeout(() => { void broadcastBeacon(); }, 600);
    warmup.unref();
    beaconTimer = setInterval(() => { void broadcastBeacon(); }, beaconIntervalMs);
    beaconTimer.unref();
  } else if (userChanged) {
    // 切换账号后立即向局域网广播最新 userId，消除旧账号局域网缓存窗口
    void broadcastBeacon();
  }
  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [id, peer] of discoveredPeers) {
        if (now - peer.lastSeenAt > peerExpireMs) {
          discoveredPeers.delete(id);
          changed = true;
        }
      }
      if (changed) notifyLanPeersChanged();
    }, 3_000);
    cleanupTimer.unref();
  }
}

export function stopLanDiscovery() {
  if (beaconTimer) { clearInterval(beaconTimer); beaconTimer = null; }
  if (cleanupTimer) { clearInterval(cleanupTimer); cleanupTimer = null; }
  if (udpSocket) { try { udpSocket.close(); } catch { /* ignore */ } udpSocket = null; }
  if (mdnsSocket) { try { mdnsSocket.close(); } catch { /* ignore */ } mdnsSocket = null; }
  discoveredPeers.clear();
}

export function listDiscoveredLanPeers(): DiscoveredLanPeer[] {
  const now = Date.now();
  const list: DiscoveredLanPeer[] = [];
  for (const [id, peer] of discoveredPeers) {
    if (now - peer.lastSeenAt > peerExpireMs) {
      discoveredPeers.delete(id);
      continue;
    }
    list.push(peer);
  }
  return list;
}

export async function probeLanPeer(
  ip: string,
  peerPort: number,
  timeoutMs = 600,
): Promise<{ reachable: boolean; rttMs?: number; deviceId?: string; userId?: number }> {
  const safeIp = assertPrivateLanIp(ip);
  if (!Number.isInteger(peerPort) || peerPort < 1024 || peerPort > 65535) {
    return { reachable: false };
  }
  const startedAt = performance.now();
  try {
    const response = await fetch(`http://${safeIp}:${peerPort}/peer/v1/ping`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    if (!response.ok) return { reachable: false };
    const data = await response.json().catch(() => null) as { ok?: boolean; deviceId?: string; userId?: number } | null;
    if (!data?.ok) return { reachable: false };
    const userId = typeof data.userId === "number" && Number.isSafeInteger(data.userId) && data.userId > 0
      ? data.userId
      : undefined;
    return {
      reachable: true,
      rttMs: Math.max(1, Math.round(performance.now() - startedAt)),
      deviceId: data.deviceId,
      userId,
    };
  } catch {
    return { reachable: false };
  }
}
