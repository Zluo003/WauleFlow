import { computed, ref, watch } from "vue";
import { ElNotification } from "element-plus";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { accountSession, isLoggedIn, pendingInvitationsCount, refreshAccountSession } from "@/stores/accountSession";

export type PeerTransportMode = "auto" | "lanOnly" | "wanOnly";
export type PeerReceivePolicy = "ask" | "autoAccept" | "teamOnly";

export interface TrustedPeerDevice {
  deviceId: string;
  deviceName: string;
  addedAt: number;
}

export interface PeerDevice {
  deviceId: string;
  deviceName: string;
  userId?: number;
  email?: string;
  username?: string;
  avatarUrl?: string;
  relation: "self" | "team" | "shared" | "lan";
  channel: "lan" | "wan" | "offline";
  lanReachable: boolean;
  online: boolean;
  trusted?: boolean;
  ipAddress?: string;
  latencyMs?: number;
  lastSeenAt?: number;
}

export interface CollabContact {
  userId: number;
  email: string;
  username: string;
  avatarUrl?: string;
  online: boolean;
  channel: "lan" | "wan" | "offline";
  lanIp?: string;
  rttMs?: number;
  sameUser?: boolean;
  sameTeam: boolean;
  primaryDeviceId?: string;
  deviceCount: number;
  lastSeenAt?: number;
}

export interface PeerCollabConfig {
  enabled: boolean;
  mode: PeerTransportMode;
  peerPort: number;
  receivePolicy: PeerReceivePolicy;
  trustedDevices: TrustedPeerDevice[];
}

export interface CollabInboxItem {
  id: string;
  itemId: string;
  fromUserId?: number;
  fromEmail?: string;
  fromName?: string;
  fromDeviceId?: string;
  fromDeviceName?: string;
  title?: string;
  filename: string;
  mimeType: string;
  assetKind: "image" | "video" | "audio" | "text" | "file";
  sizeBytes: number;
  sha256?: string;
  note?: string;
  channel: "lan" | "wan";
  status: "unread" | "read" | "imported" | "saved";
  createdAt: number;
  localReady?: boolean;
}

export interface SharedAssetLibrary {
  id: string;
  libraryId: string;
  name: string;
  scope: "owned" | "sharedWithMe";
  ownerUserId?: number;
  ownerEmail?: string;
  ownerName?: string;
  permission: "owner" | "read" | "write";
  folders: string[];
  localAssetFolder?: string;
  itemCount: number;
  syncMode: "lazy" | "autoSync";
  pinned?: boolean;
  grantId?: string;
  channel?: "lan" | "wan" | "offline";
  onlineSources?: number;
  grantVersion?: number;
  currentRevision?: number;
  localRevision?: number;
  updatedAt?: number;
}

export interface SharedLibraryGrant {
  grantId: string;
  libraryId: string;
  libraryName: string;
  direction: "incoming" | "outgoing";
  targetType: "user" | "team" | "device";
  targetId?: string | number;
  targetEmail?: string;
  targetName?: string;
  ownerEmail?: string;
  ownerName?: string;
  permission: "read" | "write";
  status: "pending" | "active" | "rejected" | "revoked";
  itemCount?: number;
  totalBytes?: number;
  createdAt: number;
}

export interface SharedAssetItem {
  itemId: string;
  libraryId: string;
  relPath: string;
  folderPath: string;
  name: string;
  displayName: string;
  createdByUserId?: number;
  assetKind: "image" | "video" | "audio" | "text" | "file";
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  cachedLocally: boolean;
  fetchState?: "ready" | "relaying" | "waitingSourceOnline" | "idle";
  channel?: "lan" | "wan" | "offline";
  updatedAt?: number;
}

export interface SharedCacheStats {
  cacheDirectory?: string;
  usedBytes: number;
  maxBytes: number;
  blobCount: number;
  pinnedBytes: number;
  evictableBytes: number;
}

function inferAssetKind(mimeType = "", filename = ""): "image" | "video" | "audio" | "text" | "file" {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif|bmp|svg)$/i.test(filename)) return "image";
  if (mime.startsWith("video/") || /\.(mp4|webm|mov|mkv|avi)$/i.test(filename)) return "video";
  if (mime.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(filename)) return "audio";
  if (mime.startsWith("text/") || /\.(txt|md|json|csv)$/i.test(filename)) return "text";
  return "file";
}

function normalizePeer(raw: Record<string, unknown>): PeerDevice {
  const channel = raw.channel === "lan" || raw.channel === "wan" ? raw.channel : "offline";
  return {
    deviceId: String(raw.deviceId ?? ""),
    deviceName: String(raw.deviceName ?? raw.deviceId ?? "设备"),
    userId: typeof raw.userId === "number" ? raw.userId : undefined,
    email: typeof raw.email === "string" ? raw.email : undefined,
    username: typeof raw.username === "string" ? raw.username : undefined,
    avatarUrl: typeof raw.avatarUrl === "string" ? raw.avatarUrl : undefined,
    relation: raw.sameUser ? "self" : raw.sameTeam ? "team" : channel === "lan" ? "lan" : "shared",
    channel,
    lanReachable: channel === "lan" || Boolean(raw.lanReachable || raw.lanIp),
    online: raw.online !== false && channel !== "offline",
    trusted: Boolean(raw.trusted),
    ipAddress: typeof raw.lanIp === "string" ? raw.lanIp : typeof raw.ipAddress === "string" ? raw.ipAddress : undefined,
    latencyMs: typeof raw.rttMs === "number" ? raw.rttMs : typeof raw.latencyMs === "number" ? raw.latencyMs : undefined,
    lastSeenAt: typeof raw.lastSeenAt === "number" ? raw.lastSeenAt : undefined,
  };
}

function normalizeContact(raw: Record<string, unknown>): CollabContact | null {
  const userId = typeof raw.userId === "number" ? raw.userId : Number(raw.user_id ?? 0);
  if (!Number.isSafeInteger(userId) || userId <= 0) return null;
  const channel = raw.channel === "lan" || raw.channel === "wan" ? raw.channel : "offline";
  const online = raw.online === true || channel !== "offline";
  return {
    userId,
    email: typeof raw.email === "string" ? raw.email : "",
    username: typeof raw.username === "string" ? raw.username.trim() : "",
    avatarUrl: typeof raw.avatarUrl === "string"
      ? raw.avatarUrl
      : typeof raw.avatar_url === "string"
        ? raw.avatar_url
        : undefined,
    online,
    channel: online ? (channel === "offline" ? "wan" : channel) : "offline",
    lanIp: typeof raw.lanIp === "string" ? raw.lanIp : undefined,
    rttMs: typeof raw.rttMs === "number" ? raw.rttMs : undefined,
    sameUser: Boolean(raw.sameUser),
    sameTeam: Boolean(raw.sameTeam ?? raw.same_team),
    primaryDeviceId: typeof raw.primaryDeviceId === "string" ? raw.primaryDeviceId : undefined,
    deviceCount: typeof raw.deviceCount === "number" ? raw.deviceCount : 0,
    lastSeenAt: typeof raw.lastSeenAt === "number" ? raw.lastSeenAt : undefined,
  };
}

function aggregateFallbackContacts(peerList: PeerDevice[]): CollabContact[] {
  const map = new Map<number, CollabContact>();
  for (const peer of peerList) {
    if (!peer.userId || peer.relation === "self") continue;
    const existing = map.get(peer.userId);
    if (!existing) {
      map.set(peer.userId, {
        userId: peer.userId,
        email: peer.email ?? "",
        username: peer.username?.trim() ?? "",
        avatarUrl: peer.avatarUrl,
        online: peer.online,
        channel: peer.channel,
        lanIp: peer.ipAddress,
        rttMs: peer.latencyMs,
        sameUser: false,
        sameTeam: peer.relation === "team",
        primaryDeviceId: peer.deviceId,
        deviceCount: peer.online ? 1 : 0,
        lastSeenAt: peer.lastSeenAt,
      });
      continue;
    }
    if (peer.online) {
      existing.online = true;
      existing.deviceCount += 1;
      if (peer.channel === "lan" && (existing.channel !== "lan" || (peer.latencyMs ?? Infinity) < (existing.rttMs ?? Infinity))) {
        existing.channel = "lan";
        existing.lanIp = peer.ipAddress;
        existing.rttMs = peer.latencyMs;
        existing.primaryDeviceId = peer.deviceId;
      } else if (existing.channel === "offline") {
        existing.channel = "wan";
        existing.primaryDeviceId = peer.deviceId;
      }
    }
  }
  return [...map.values()];
}

function normalizeInboxItem(raw: Record<string, unknown>): CollabInboxItem {
  const id = String(raw.id ?? raw.itemId ?? "");
  const filename = String(raw.filename ?? "未命名文件");
  const mimeType = String(raw.mimeType ?? "application/octet-stream");
  const rawStatus = String(raw.status ?? "pending");
  const status: CollabInboxItem["status"] = rawStatus === "pending" || rawStatus === "unread"
    ? "unread"
    : rawStatus === "imported"
      ? "imported"
      : rawStatus === "saved"
        ? "saved"
        : "read";
  return {
    id,
    itemId: id,
    fromUserId: typeof raw.senderUserId === "number" ? raw.senderUserId : typeof raw.fromUserId === "number" ? raw.fromUserId : undefined,
    fromEmail: typeof raw.senderEmail === "string" ? raw.senderEmail : typeof raw.fromEmail === "string" ? raw.fromEmail : undefined,
    fromName: typeof raw.fromName === "string" ? raw.fromName : undefined,
    fromDeviceId: typeof raw.senderDeviceId === "string" ? raw.senderDeviceId : typeof raw.fromDeviceId === "string" ? raw.fromDeviceId : undefined,
    fromDeviceName: typeof raw.senderDeviceName === "string" ? raw.senderDeviceName : typeof raw.fromDeviceName === "string" ? raw.fromDeviceName : undefined,
    title: typeof raw.title === "string" ? raw.title : undefined,
    filename,
    mimeType,
    assetKind: inferAssetKind(mimeType, filename),
    sizeBytes: typeof raw.sizeBytes === "number" ? raw.sizeBytes : 0,
    sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
    note: typeof raw.note === "string" ? raw.note : undefined,
    channel: raw.channel === "lan" ? "lan" : "wan",
    status,
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : Date.now(),
    localReady: Boolean(raw.localPath || raw.localReady),
  };
}

function normalizeLibrary(raw: Record<string, unknown>): SharedAssetLibrary | null {
  const kind = String(raw.kind ?? raw.scope ?? "");
  if (kind === "private") return null;
  const scope: "owned" | "sharedWithMe" = kind === "ownedShared" || kind === "owned" ? "owned" : "sharedWithMe";
  const id = String(raw.id ?? raw.libraryId ?? "");
  if (!id) return null;
  const pinned = Boolean(raw.pinned);
  const rawFolders = Array.isArray(raw.folders)
    ? raw.folders.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  return {
    id,
    libraryId: id,
    name: String(raw.name ?? "共享素材库"),
    scope,
    ownerUserId: typeof raw.ownerUserId === "number" ? raw.ownerUserId : undefined,
    ownerEmail: typeof raw.ownerEmail === "string" ? raw.ownerEmail : undefined,
    ownerName: typeof raw.ownerName === "string" ? raw.ownerName : undefined,
    permission: scope === "owned" ? "owner" : raw.permission === "write" || raw.role === "editor" ? "write" : "read",
    folders: rawFolders,
    localAssetFolder: typeof raw.localAssetFolder === "string" && raw.localAssetFolder.trim()
      ? raw.localAssetFolder.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
      : undefined,
    itemCount: typeof raw.itemCount === "number" ? raw.itemCount : 0,
    syncMode: pinned || raw.syncMode === "autoSync" ? "autoSync" : "lazy",
    pinned,
    grantId: typeof raw.grantId === "string" ? raw.grantId : undefined,
    channel: raw.channel === "lan" || raw.channel === "wan" ? raw.channel : (scope === "owned" ? "lan" : "wan"),
    grantVersion: typeof raw.grantVersion === "number" ? raw.grantVersion : undefined,
    currentRevision: typeof raw.lastRevision === "number" ? raw.lastRevision : typeof raw.currentRevision === "number" ? raw.currentRevision : undefined,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : undefined,
  };
}

export function normalizeSharedItem(raw: Record<string, unknown>): SharedAssetItem {
  const filename = String(raw.filename ?? raw.name ?? "未命名素材");
  const relPath = String(raw.relPath ?? raw.rel_path ?? filename).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const slashIndex = relPath.lastIndexOf("/");
  const folderPath = slashIndex > 0 ? relPath.slice(0, slashIndex) : "";
  const explicitDisplayName = typeof raw.displayName === "string"
    ? raw.displayName.trim()
    : typeof raw.display_name === "string"
      ? raw.display_name.trim()
      : "";
  const mimeType = String(raw.mimeType ?? "application/octet-stream");
  const sourceState = String(raw.sourceState ?? "");
  const cachedLocally = sourceState === "local" || sourceState === "cached" || Boolean(raw.cachedLocally);
  const fetchState: SharedAssetItem["fetchState"] = sourceState === "waitingSourceOnline"
    ? "waitingSourceOnline"
    : sourceState === "relaying"
      ? "relaying"
      : cachedLocally
        ? "ready"
        : "idle";
  const createdBy = typeof raw.createdByUserId === "number"
    ? raw.createdByUserId
    : typeof raw.created_by_user_id === "number"
      ? raw.created_by_user_id
      : undefined;
  return {
    itemId: String(raw.id ?? raw.itemId ?? ""),
    libraryId: String(raw.libraryId ?? ""),
    relPath,
    folderPath,
    name: filename,
    displayName: explicitDisplayName || filename,
    createdByUserId: createdBy && createdBy > 0 ? createdBy : undefined,
    assetKind: inferAssetKind(mimeType, filename),
    sha256: String(raw.sha256 ?? ""),
    sizeBytes: typeof raw.sizeBytes === "number" ? raw.sizeBytes : 0,
    mimeType,
    cachedLocally,
    fetchState,
    channel: sourceState === "local" ? "lan" : raw.channel === "lan" || raw.channel === "wan" ? raw.channel : "wan",
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : undefined,
  };
}

function parseTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric > 1e12 ? numeric : numeric * 1000;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function normalizeGrant(raw: Record<string, unknown>): SharedLibraryGrant {
  const rawStatus = String(raw.status ?? "pending").toLowerCase();
  const status: SharedLibraryGrant["status"] = rawStatus === "active" || rawStatus === "accepted"
    ? "active"
    : rawStatus === "rejected"
      ? "rejected"
      : rawStatus === "revoked"
        ? "revoked"
        : "pending";
  const rawTargetType = String(raw.targetType ?? raw.granteeType ?? raw.grantee_type ?? "user").toLowerCase();
  const targetType: SharedLibraryGrant["targetType"] = rawTargetType === "team"
    ? "team"
    : rawTargetType === "device"
      ? "device"
      : "user";
  const targetId = (raw.targetId ?? raw.target_id ?? raw.granteeId ?? raw.grantee_id) as string | number | undefined;
  const targetEmail = typeof raw.targetEmail === "string"
    ? raw.targetEmail
    : typeof raw.target_email === "string"
      ? raw.target_email
      : typeof raw.granteeEmail === "string"
        ? raw.granteeEmail
        : typeof raw.grantee_email === "string"
          ? raw.grantee_email
          : undefined;
  const rawTargetName = typeof raw.targetName === "string"
    ? raw.targetName
    : typeof raw.target_name === "string"
      ? raw.target_name
      : undefined;
  const activeTeam = accountSession.value.team;
  const targetName = rawTargetName
    || (targetType === "team" && activeTeam && targetId !== undefined && Number(targetId) === activeTeam.teamId
      ? activeTeam.teamName
      : undefined);
  return {
    grantId: String(raw.grantId ?? raw.id ?? ""),
    libraryId: String(raw.libraryId ?? raw.library_id ?? ""),
    libraryName: String(raw.libraryName ?? raw.library_name ?? "共享素材库"),
    direction: raw.direction === "outgoing" ? "outgoing" : "incoming",
    targetType,
    targetId,
    targetEmail,
    targetName,
    ownerEmail: typeof raw.ownerEmail === "string" ? raw.ownerEmail : typeof raw.owner_email === "string" ? raw.owner_email : undefined,
    ownerName: typeof raw.ownerName === "string" ? raw.ownerName : typeof raw.owner_name === "string" ? raw.owner_name : undefined,
    permission: raw.role === "editor" || raw.permission === "write" ? "write" : "read",
    status,
    itemCount: typeof raw.itemCount === "number" ? raw.itemCount : undefined,
    createdAt: parseTimestamp(raw.createdAt ?? raw.created_at),
  };
}

export const collabConfig = ref<PeerCollabConfig>({
  enabled: true,
  mode: "auto",
  peerPort: 43125,
  receivePolicy: "teamOnly",
  trustedDevices: [],
});

export const peers = ref<PeerDevice[]>([]);
export const collabContacts = ref<CollabContact[]>([]);
export const inboxItems = ref<CollabInboxItem[]>([]);
export const sharedLibraries = ref<SharedAssetLibrary[]>([]);
export const sharedGrants = ref<SharedLibraryGrant[]>([]);

export const onlinePeerCount = computed(() => peers.value.filter(peer => peer.online).length);
export const onlineUserCount = computed(() => collabContacts.value.filter(user => user.online).length);
export const unreadInboxCount = computed(() => inboxItems.value.filter(item => item.status === "unread").length);
export const pendingGrantCount = computed(() => sharedGrants.value.filter(item => item.direction === "incoming" && item.status === "pending").length);
export const ownedSharedByFolder = computed(() => {
  const map = new Map<string, SharedAssetLibrary>();
  for (const lib of sharedLibraries.value) {
    if (lib.scope === "owned" && lib.localAssetFolder) {
      map.set(lib.localAssetFolder, lib);
    }
  }
  return map;
});

export async function refreshCollabConfig(signal?: AbortSignal) {
  try {
    const result = await http<{ config?: Partial<PeerCollabConfig> } & Partial<PeerCollabConfig>>({
      method: "GET",
      url: "/api/peers/config",
      signal,
    });
    const nextConfig = result?.config ?? result;
    if (nextConfig && typeof nextConfig === "object") {
      collabConfig.value = {
        ...collabConfig.value,
        ...(typeof nextConfig.enabled === "boolean" ? { enabled: nextConfig.enabled } : {}),
        ...(nextConfig.mode ? { mode: nextConfig.mode } : {}),
        ...(typeof nextConfig.peerPort === "number" ? { peerPort: nextConfig.peerPort } : {}),
        ...(nextConfig.receivePolicy ? { receivePolicy: nextConfig.receivePolicy } : {}),
        ...(Array.isArray(nextConfig.trustedDevices) ? { trustedDevices: nextConfig.trustedDevices } : {}),
      };
    }
  } catch {
    // 静默容错
  }
}

export async function saveCollabConfig(patch: Partial<PeerCollabConfig>) {
  const payload: PeerCollabConfig = { ...collabConfig.value, ...patch };
  const result = await http<{ config?: Partial<PeerCollabConfig> } & Partial<PeerCollabConfig>>({
    method: "PUT",
    url: "/api/peers/saveConfig",
    data: {
      enabled: payload.enabled,
      mode: payload.mode,
      peerPort: payload.peerPort,
      receivePolicy: payload.receivePolicy,
      trustedDevices: payload.trustedDevices,
    },
  });
  const saved = result?.config ?? result;
  collabConfig.value = { ...payload, ...(saved ?? {}) };
  return collabConfig.value;
}

export async function refreshPeers(signal?: AbortSignal) {
  try {
    const result = await http<Record<string, unknown>[] | {
      list?: Record<string, unknown>[];
      peers?: Record<string, unknown>[];
      contacts?: Record<string, unknown>[];
      users?: Record<string, unknown>[];
    }>({
      method: "GET",
      url: "/api/peers/list",
      signal,
    });
    const list = Array.isArray(result) ? result : (result?.list ?? result?.peers ?? []);
    const normalizedPeers = list.map(normalizePeer);
    peers.value = normalizedPeers;
    const rawContacts = !Array.isArray(result) ? (result?.contacts ?? result?.users) : undefined;
    if (Array.isArray(rawContacts)) {
      collabContacts.value = rawContacts
        .map(normalizeContact)
        .filter((item): item is CollabContact => item !== null);
    } else {
      collabContacts.value = aggregateFallbackContacts(normalizedPeers);
    }
  } catch {
    // 静默容错
  }
}

export async function refreshInbox(signal?: AbortSignal) {
  if (!isLoggedIn.value) {
    inboxItems.value = [];
    return;
  }
  try {
    const result = await http<Record<string, unknown>[] | { list?: Record<string, unknown>[]; items?: Record<string, unknown>[] }>({
      method: "GET",
      url: "/api/inbox/list",
      signal,
    });
    const list = Array.isArray(result) ? result : (result?.list ?? result?.items ?? []);
    inboxItems.value = list.map(normalizeInboxItem);
  } catch {
    // 静默容错
  }
}

export async function refreshSharedLibraries(signal?: AbortSignal) {
  if (!isLoggedIn.value) {
    sharedLibraries.value = [];
    return;
  }
  try {
    const result = await http<Record<string, unknown>[] | { list?: Record<string, unknown>[]; libraries?: Record<string, unknown>[] }>({
      method: "GET",
      url: "/api/sharedAssets/libraries",
      signal,
    });
    const list = Array.isArray(result) ? result : (result?.list ?? result?.libraries ?? []);
    sharedLibraries.value = list.map(normalizeLibrary).filter((item): item is SharedAssetLibrary => item !== null);
  } catch {
    // 静默容错
  }
}

export async function refreshSharedGrants(signal?: AbortSignal) {
  if (!isLoggedIn.value) {
    sharedGrants.value = [];
    return;
  }
  try {
    const result = await http<Record<string, unknown>[] | { list?: Record<string, unknown>[]; grants?: Record<string, unknown>[] }>({
      method: "GET",
      url: "/api/sharedAssets/grants",
      signal,
    });
    const list = Array.isArray(result) ? result : (result?.list ?? result?.grants ?? []);
    sharedGrants.value = list.map(normalizeGrant);
  } catch {
    // 静默容错
  }
}

export async function refreshCollabSummary(signal?: AbortSignal) {
  await Promise.all([
    refreshCollabConfig(signal),
    refreshPeers(signal),
    refreshInbox(signal),
    refreshSharedGrants(signal),
  ]);
}

function openAccountSettingsPanel() {
  window.dispatchEvent(new CustomEvent("wauleflow:open-settings", { detail: { panel: "account" } }));
}

function parseEventData(event: MessageEvent): Record<string, unknown> {
  if (typeof event.data !== "string" || !event.data.trim()) return {};
  try {
    const parsed = JSON.parse(event.data);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function registerCollabRealtimeListeners() {
  let eventSource: EventSource | null = null;
  let peerRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let remindedPendingForUserId: number | undefined;

  const closeStream = () => {
    if (peerRefreshTimer) {
      clearTimeout(peerRefreshTimer);
      peerRefreshTimer = undefined;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  };

  const schedulePeerRefresh = () => {
    if (peerRefreshTimer) clearTimeout(peerRefreshTimer);
    peerRefreshTimer = setTimeout(() => {
      peerRefreshTimer = undefined;
      if (isLoggedIn.value) void refreshPeers();
    }, 400);
  };

  const notifyTeamUpdated = () => {
    window.dispatchEvent(new Event("wauleflow:team-updated"));
  };

  const openStream = () => {
    if (eventSource || typeof EventSource === "undefined") return;
    const source = new EventSource("/api/inbox/stream");
    eventSource = source;

    source.addEventListener("teamInvitation", event => {
      const data = parseEventData(event as MessageEvent);
      const teamName = String(data.team_name ?? data.teamName ?? "").trim() || translate("团队");
      const initialQuota = Number(data.initial_quota ?? data.initialQuota ?? 0);
      const quotaTip = Number.isFinite(initialQuota) && initialQuota > 0
        ? t`，初始额度 ¥${initialQuota}`
        : "";
      void refreshAccountSession().then(notifyTeamUpdated);
      const handle = ElNotification({
        title: translate("收到团队邀请"),
        message: t`「${teamName}」邀请您加入团队${quotaTip}，点击前往「设置 → 账号与余额」审批。`,
        type: "info",
        duration: 12000,
        onClick: () => {
          handle.close();
          openAccountSettingsPanel();
        },
      });
    });

    source.addEventListener("teamInvitationRevoked", () => {
      void refreshAccountSession().then(notifyTeamUpdated);
    });

    source.addEventListener("teamInvitationRejected", event => {
      const data = parseEventData(event as MessageEvent);
      const email = String(data.invitee_email ?? data.inviteeEmail ?? "").trim();
      void refreshAccountSession().then(notifyTeamUpdated);
      ElNotification({
        title: translate("团队邀请已拒绝"),
        message: email ? t`${email} 拒绝了您的团队邀请。` : translate("对方已拒绝您的团队邀请。"),
        type: "warning",
        duration: 6000,
      });
    });

    source.addEventListener("teamMembershipChanged", event => {
      const data = parseEventData(event as MessageEvent);
      const action = String(data.action ?? "");
      const teamName = String(data.team_name ?? data.teamName ?? "").trim();
      const memberUserId = Number(data.member_user_id ?? data.memberUserId ?? 0);
      const isSelfMember = memberUserId > 0 && memberUserId === accountSession.value.userId;
      void refreshAccountSession().then(() => {
        notifyTeamUpdated();
        void Promise.all([refreshPeers(), refreshSharedLibraries(), refreshSharedGrants()]);
      });
      if (action === "accepted" && !isSelfMember) {
        const email = String(data.invitee_email ?? data.inviteeEmail ?? "").trim();
        ElNotification({
          title: translate("新成员加入团队"),
          message: email ? t`${email} 已接受邀请加入团队。` : translate("有新成员已接受邀请加入团队。"),
          type: "success",
          duration: 6000,
        });
      } else if (action === "removed" && isSelfMember) {
        ElNotification({
          title: translate("已移出团队"),
          message: teamName ? t`您已被移出团队「${teamName}」，账号已恢复为个人账户。` : translate("您已被移出团队，账号已恢复为个人账户。"),
          type: "warning",
          duration: 8000,
        });
      }
    });

    source.addEventListener("teamQuotaChanged", () => {
      void refreshAccountSession().then(notifyTeamUpdated);
    });

    source.addEventListener("libraryGrantCreated", event => {
      const data = parseEventData(event as MessageEvent);
      const libraryName = String(data.library_name ?? data.libraryName ?? "").trim() || translate("共享素材库");
      const status = String(data.status ?? "pending");
      void Promise.all([refreshSharedGrants(), refreshSharedLibraries(), refreshPeers()]);
      ElNotification({
        title: status === "accepted" ? translate("收到团队共享素材库") : translate("收到共享素材库邀请"),
        message: status === "accepted"
          ? t`团队成员共享了「${libraryName}」，已自动挂载到共享库。`
          : t`收到「${libraryName}」的共享邀请，可在「共享给我 → 授权管理」中审批。`,
        type: "info",
        duration: 8000,
      });
    });

    source.addEventListener("libraryGrantUpdated", () => {
      void Promise.all([refreshSharedGrants(), refreshSharedLibraries(), refreshPeers()]).then(() => {
        window.dispatchEvent(new CustomEvent("wauleflow:shared-libraries-changed"));
      });
    });

    source.addEventListener("grantRevoked", event => {
      const data = parseEventData(event as MessageEvent);
      void Promise.all([refreshSharedGrants(), refreshSharedLibraries(), refreshPeers()]).then(() => {
        window.dispatchEvent(new CustomEvent("wauleflow:shared-libraries-changed", { detail: data }));
      });
    });

    source.addEventListener("libraryItemsChanged", event => {
      const data = parseEventData(event as MessageEvent);
      void refreshSharedLibraries().then(() => {
        window.dispatchEvent(new CustomEvent("wauleflow:shared-libraries-changed", { detail: data }));
      });
    });

    source.addEventListener("inboxItem", () => {
      const prevUnread = unreadInboxCount.value;
      void refreshInbox().then(() => {
        if (unreadInboxCount.value > prevUnread) {
          ElNotification({
            title: translate("收到协作素材"),
            message: translate("有新素材已送达协作收件箱，可前往左上角收件箱查看或插入画布。"),
            type: "info",
            duration: 6000,
          });
        }
      });
    });

    source.addEventListener("inboxSync", () => {
      const prevUnread = unreadInboxCount.value;
      void refreshInbox().then(() => {
        if (unreadInboxCount.value > prevUnread) {
          ElNotification({
            title: translate("收到离线发送的素材"),
            message: t`已自动接收 ${unreadInboxCount.value - prevUnread} 条新素材，可在左上角协作收件箱查看。`,
            type: "info",
            duration: 7000,
          });
        }
      });
    });

    source.addEventListener("inboxUpdated", () => {
      void refreshInbox();
    });

    source.addEventListener("peerPresence", schedulePeerRefresh);
  };

  const stopLoggedInWatch = watch(isLoggedIn, loggedIn => {
    if (loggedIn) {
      openStream();
    } else {
      remindedPendingForUserId = undefined;
      peers.value = [];
      collabContacts.value = [];
      closeStream();
    }
  }, { immediate: true });

  const stopPendingWatch = watch([isLoggedIn, pendingInvitationsCount], ([loggedIn, count]) => {
    const uid = accountSession.value.userId;
    if (!loggedIn || !uid || count <= 0 || remindedPendingForUserId === uid) return;
    remindedPendingForUserId = uid;
    const handle = ElNotification({
      title: translate("待处理的团队邀请"),
      message: t`您有 ${count} 条待处理的团队邀请，点击前往「设置 → 账号与余额」审批。`,
      type: "info",
      duration: 10000,
      onClick: () => {
        handle.close();
        openAccountSettingsPanel();
      },
    });
  }, { immediate: true });

  return () => {
    stopLoggedInWatch();
    stopPendingWatch();
    closeStream();
  };
}
