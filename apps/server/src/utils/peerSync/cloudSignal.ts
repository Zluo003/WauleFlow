import { fetchCloudJson, getCloudApiBaseUrl, getStoredSession, getValidAccessToken, onAuthSessionChanged } from "@/utils/auth";
import { getLocalPrivateIpv4Addresses, getOrCreateDeviceIdentity, recordRevokedGrant } from "./lanAuth";

export type CloudOnlinePeer = {
  deviceId: string;
  deviceName: string;
  userId: number;
  email?: string;
  username?: string;
  avatarUrl?: string;
  platform?: string;
  lanAddrs: string[];
  peerPort?: number;
  online: boolean;
  sameTeam?: boolean;
};

export type CloudCollabContact = {
  userId: number;
  email: string;
  username?: string;
  avatarUrl?: string;
  online: boolean;
  sameTeam?: boolean;
  devices: CloudOnlinePeer[];
  lastSeenAt?: number;
};

export type CloudSignalEvent =
  | { type: "inbox.item"; payload: Record<string, unknown> }
  | { type: "library.access_revoked"; payload: { library_id?: string | number; grant_id?: string | number; grant_version?: number } }
  | { type: "relay.upload_request"; payload: { library_id: string | number; item_id: string | number; sha256: string; request_id: string } }
  | { type: "relay.ready"; payload: { library_id: string | number; item_id: string | number; sha256: string; request_id?: string; download_url: string; expires_at?: string } }
  | { type: "peer.online"; payload: Record<string, unknown> }
  | { type: "peer.offline"; payload: Record<string, unknown> }
  | { type: string; payload: Record<string, unknown> };

type SignalListener = (event: CloudSignalEvent) => void;

const listeners = new Set<SignalListener>();
let ws: WebSocket | null = null;
let connectedUserId: number | null = null;
let running = false;
let currentPeerPort = 43125;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectDelayMs = 2_000;
let wsConnected = false;

export function isCloudSignalConnected(): boolean {
  return wsConnected;
}

export function onCloudSignalEvent(listener: SignalListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function emitEvent(event: CloudSignalEvent) {
  if (event.type === "library.access_revoked") {
    const payload = event.payload as { library_id?: string | number; grant_id?: string | number; grant_version?: number };
    recordRevokedGrant({
      libraryId: payload.library_id,
      grantId: payload.grant_id,
      grantVersion: typeof payload.grant_version === "number" ? payload.grant_version : undefined,
    });
  }
  for (const listener of listeners) {
    try { listener(event); } catch (error) { console.warn("处理协作信令事件失败：", error); }
  }
}

function toWebSocketUrl(baseUrl: string, path: string): string {
  const url = new URL(path, baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

function scheduleReconnect() {
  if (!running || reconnectTimer) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(30_000, Math.round(reconnectDelayMs * 1.8));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectOnce();
  }, delay);
  reconnectTimer.unref();
}

function clearTimers() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

async function connectOnce() {
  if (!running) return;
  const session = await getStoredSession();
  if (!session) {
    wsConnected = false;
    return;
  }
  let token: string;
  try {
    token = await getValidAccessToken();
  } catch {
    wsConnected = false;
    return;
  }
  const identity = await getOrCreateDeviceIdentity();
  const wsUrl = toWebSocketUrl(getCloudApiBaseUrl(), "/api/v1/collab/ws");
  try {
    // 严格遵守契约 2.5：使用 Sec-WebSocket-Protocol 传递 JWT，绝不拼在 URL 查询参数中。
    const socket = new WebSocket(wsUrl, ["yingzo-collab", `jwt.${token}`]);
    ws = socket;
    connectedUserId = session.userId;

    socket.addEventListener("open", () => {
      if (ws !== socket) { socket.close(); return; }
      wsConnected = true;
      reconnectDelayMs = 2_000;
      const registerFrame = {
        type: "device.register",
        payload: {
          device_id: identity.deviceId,
          device_name: identity.deviceName,
          platform: process.platform,
          lan_addrs: getLocalPrivateIpv4Addresses(),
          peer_port: currentPeerPort,
          public_key: identity.publicKeyPem,
        },
      };
      try { socket.send(JSON.stringify(registerFrame)); } catch { /* ignore */ }
      emitEvent({ type: "signal.connected", payload: { device_id: identity.deviceId } });
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        if (ws === socket && socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({
              type: "ping",
              payload: {
                device_id: identity.deviceId,
                lan_addrs: getLocalPrivateIpv4Addresses(),
                peer_port: currentPeerPort,
              },
            }));
          } catch { /* ignore */ }
        }
      }, 25_000);
      heartbeatTimer.unref();
    });

    socket.addEventListener("message", event => {
      try {
        const text = typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("utf8");
        const parsed = JSON.parse(text) as { type?: string; event?: string; payload?: Record<string, unknown>; data?: Record<string, unknown> };
        const type = parsed.type || parsed.event;
        if (!type || type === "pong") return;
        emitEvent({ type, payload: (parsed.payload ?? parsed.data ?? {}) as Record<string, unknown> });
      } catch {
        // 忽略无效信令帧
      }
    });

    socket.addEventListener("close", () => {
      if (ws === socket) {
        ws = null;
        connectedUserId = null;
        wsConnected = false;
        if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
        scheduleReconnect();
      }
    });

    socket.addEventListener("error", () => {
      // 错误后由 close 触发重连
    });
  } catch {
    wsConnected = false;
    scheduleReconnect();
  }
}

export function startCloudSignal(peerPort: number) {
  currentPeerPort = peerPort;
  if (running) return;
  running = true;
  reconnectDelayMs = 2_000;
  void connectOnce();
}

export function stopCloudSignal() {
  running = false;
  wsConnected = false;
  connectedUserId = null;
  clearTimers();
  if (ws) {
    const oldSocket = ws;
    ws = null;
    try { oldSocket.close(); } catch { /* ignore */ }
  }
}

onAuthSessionChanged(session => {
  if (!session) {
    stopCloudSignal();
    return;
  }
  if (!running) return;
  if (ws && connectedUserId !== session.userId) {
    // 切换登录账号时立即断开旧账号信令连接并切到新账号，防止旧团队成员在线态残留
    const oldSocket = ws;
    ws = null;
    connectedUserId = null;
    wsConnected = false;
    clearTimers();
    try { oldSocket.close(); } catch { /* ignore */ }
    reconnectDelayMs = 1_000;
    void connectOnce();
    return;
  }
  if (!ws) {
    reconnectDelayMs = 1_000;
    void connectOnce();
  }
});

function normalizeCloudPeerRow(row: Record<string, unknown>): CloudOnlinePeer {
  return {
    deviceId: String(row.device_id ?? row.deviceId ?? ""),
    deviceName: String(row.device_name ?? row.deviceName ?? "在线设备"),
    userId: Number(row.user_id ?? row.userId ?? 0),
    email: typeof row.email === "string" ? row.email : undefined,
    username: typeof row.username === "string" ? row.username : undefined,
    avatarUrl: typeof row.avatar_url === "string"
      ? row.avatar_url
      : typeof row.avatarUrl === "string"
        ? row.avatarUrl
        : undefined,
    platform: typeof row.platform === "string" ? row.platform : undefined,
    lanAddrs: Array.isArray(row.lan_addrs)
      ? row.lan_addrs.filter((item): item is string => typeof item === "string")
      : Array.isArray(row.lanAddrs)
        ? row.lanAddrs.filter((item): item is string => typeof item === "string")
        : [],
    peerPort: typeof row.peer_port === "number"
      ? row.peer_port
      : typeof row.peerPort === "number" ? row.peerPort : undefined,
    online: row.online !== false,
    sameTeam: Boolean(row.same_team ?? row.sameTeam),
  };
}

function parseOptionalTs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export async function fetchCloudCollabPresence(signal?: AbortSignal): Promise<{
  peers: CloudOnlinePeer[];
  contacts: CloudCollabContact[];
}> {
  const session = await getStoredSession();
  if (!session) return { peers: [], contacts: [] };
  const raw = await fetchCloudJson<{ items?: Record<string, unknown>[]; contacts?: Record<string, unknown>[] } | Record<string, unknown>[]>("/api/v1/collab/peers/online", {
    method: "GET",
    authenticated: true,
    timeoutMs: 10000,
    signal,
  }).catch(() => ({ items: [], contacts: [] }));
  const items = Array.isArray(raw) ? raw : Array.isArray(raw.items) ? raw.items : [];
  const rawContacts = !Array.isArray(raw) && Array.isArray(raw.contacts) ? raw.contacts : [];
  const peers = items.map(normalizeCloudPeerRow).filter(item => item.deviceId);
  const contacts: CloudCollabContact[] = rawContacts.map(row => {
    const rawDevices = Array.isArray(row.devices) ? row.devices as Record<string, unknown>[] : [];
    const devices = rawDevices.map(normalizeCloudPeerRow).filter(item => item.deviceId);
    return {
      userId: Number(row.user_id ?? row.userId ?? 0),
      email: typeof row.email === "string" ? row.email : "",
      username: typeof row.username === "string" ? row.username : undefined,
      avatarUrl: typeof row.avatar_url === "string"
        ? row.avatar_url
        : typeof row.avatarUrl === "string"
          ? row.avatarUrl
          : undefined,
      online: Boolean(row.online) || devices.some(d => d.online),
      sameTeam: Boolean(row.same_team ?? row.sameTeam),
      devices,
      lastSeenAt: parseOptionalTs(row.last_seen_at ?? row.lastSeenAt),
    };
  }).filter(item => item.userId > 0);
  return { peers, contacts };
}

export async function fetchCloudOnlinePeers(signal?: AbortSignal): Promise<CloudOnlinePeer[]> {
  const { peers } = await fetchCloudCollabPresence(signal);
  return peers;
}

function toPositiveInt(value: string | number | undefined): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

export async function requestCloudLanTicket(
  params: {
    targetDeviceId: string;
    targetUserId?: number;
    scope: "blob" | "inbox" | "team_project";
    libraryId?: string | number;
    sha256?: string;
  },
  signal?: AbortSignal,
): Promise<string> {
  const identity = await getOrCreateDeviceIdentity();
  const targetUserId = toPositiveInt(params.targetUserId);
  if ((params.scope === "inbox" || params.scope === "team_project") && !targetUserId) {
    throw Object.assign(new Error("局域网请求缺少目标用户标识（targetUserId）"), { status: 400 });
  }
  if (params.scope === "team_project" && !params.targetDeviceId.trim()) {
    throw Object.assign(new Error("查看团队项目缺少目标设备标识（targetDeviceId）"), { status: 400 });
  }
  const libraryId = toPositiveInt(params.libraryId);
  const raw = await fetchCloudJson<{ ticket?: string; lan_ticket?: string }>("/api/v1/collab/lan-ticket", {
    method: "POST",
    authenticated: true,
    body: {
      sender_device_id: identity.deviceId,
      sender_public_key: identity.publicKeyPem,
      target_device_id: params.targetDeviceId,
      ...(targetUserId ? { target_user_id: targetUserId } : {}),
      scope: params.scope,
      ...(libraryId ? { library_id: libraryId } : {}),
      ...(params.sha256 ? { sha256: params.sha256 } : {}),
    },
    timeoutMs: 10000,
    signal,
  });
  const ticket = raw.lan_ticket || raw.ticket;
  if (!ticket) {
    throw Object.assign(new Error("云端未签发有效的局域网通行票据"), { status: 502 });
  }
  return ticket;
}
