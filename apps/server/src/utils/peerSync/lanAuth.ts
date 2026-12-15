import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import { hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { isIP } from "node:net";
import { mkdir, readFile, writeAtomic } from "@wauleflow/file";
import conf from "@/utils/conf";
import { fetchCloudJson } from "@/utils/auth";

export type LocalDeviceIdentity = {
  deviceId: string;
  deviceName: string;
  publicKeyPem: string;
  privateKeyPem: string;
};

export type LanTicketPayload = {
  iss?: string;
  sub?: string;
  jti?: string;
  exp: number;
  iat?: number;
  scope: "blob" | "inbox" | "team_project" | string;
  sender_user_id?: number;
  sender_device_id?: string;
  target_user_id?: number;
  target_device_id?: string;
  team_id?: number;
  library_id?: string | number;
  grant_id?: string | number;
  grant_version?: number;
  sha256?: string;
  sender_public_key?: string;
};

const jwksCacheTtlMs = 5 * 60 * 1000;
const nonceWindowMs = 60_000;
const maxClockSkewMs = 60_000;

let cachedIdentity: LocalDeviceIdentity | null = null;
let cachedIdentityPromise: Promise<LocalDeviceIdentity> | null = null;
let cachedJwks: { keys: Map<string, KeyObject>; fetchedAt: number } | null = null;
const seenNonces = new Map<string, number>();
const revokedLibraryMinGrantVersion = new Map<string, number>();
const revokedGrantIds = new Set<string>();

/**
 * 严格校验目标 IP 是否属于 RFC1918 私网 IPv4（10/8、172.16/12、192.168/16）。
 * 严禁 127/8、169.254/16、0/8、组播、IPv6 及公网 IP，防止 LAN 探活/直传被 SSRF 利用。
 */
export function isPrivateLanIpv4(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^::ffff:/i, "");
  if (isIP(ip) !== 4) return false;
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function assertPrivateLanIp(ip: string): string {
  const clean = ip.trim().replace(/^::ffff:/i, "");
  if (!isPrivateLanIpv4(clean)) {
    throw Object.assign(new Error(`拒绝访问非 RFC1918 局域网地址：${ip}`), { status: 403, code: "LAN_SSRF_BLOCKED" });
  }
  return clean;
}

export function getLocalPrivateIpv4Addresses(): string[] {
  const result: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal && isPrivateLanIpv4(entry.address)) {
        result.push(entry.address);
      }
    }
  }
  return [...new Set(result)].sort((left, right) => Number(right.startsWith("192.168.")) - Number(left.startsWith("192.168.")));
}

export function getLocalLanBroadcastAddresses(): string[] {
  const result = new Set<string>(["255.255.255.255"]);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !isPrivateLanIpv4(entry.address) || !entry.netmask) continue;
      const ipParts = entry.address.split(".").map(Number);
      const maskParts = entry.netmask.split(".").map(Number);
      if (ipParts.length === 4 && maskParts.length === 4) {
        const broadcast = ipParts.map((octet, i) => (octet | (~maskParts[i]! & 255)) & 255).join(".");
        result.add(broadcast);
      }
    }
  }
  return [...result];
}

export async function getOrCreateDeviceIdentity(): Promise<LocalDeviceIdentity> {
  if (cachedIdentity) return cachedIdentity;
  if (cachedIdentityPromise) return cachedIdentityPromise;
  cachedIdentityPromise = (async () => {
    const dir = dirname(conf.path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const filePath = join(dir, "peerDeviceIdentity.json");
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8")) as Partial<LocalDeviceIdentity>;
      if (
        typeof parsed.deviceId === "string" && parsed.deviceId.trim()
        && typeof parsed.publicKeyPem === "string" && parsed.publicKeyPem.includes("PUBLIC KEY")
        && typeof parsed.privateKeyPem === "string" && parsed.privateKeyPem.includes("PRIVATE KEY")
      ) {
        cachedIdentity = {
          deviceId: parsed.deviceId.trim(),
          deviceName: typeof parsed.deviceName === "string" && parsed.deviceName.trim()
            ? parsed.deviceName.trim()
            : `WauleFlow ${hostname()}`,
          publicKeyPem: parsed.publicKeyPem,
          privateKeyPem: parsed.privateKeyPem,
        };
        return cachedIdentity;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("读取本地协作设备身份失败，将重新生成：", error);
      }
    }
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const identity: LocalDeviceIdentity = {
      deviceId: randomUUID(),
      deviceName: process.env.WAULEFLOW_MOBILE_DEVICE_NAME?.trim() || `WauleFlow ${hostname()}`,
      publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    };
    await writeAtomic(filePath, JSON.stringify(identity, null, 2), { mode: 0o600 });
    cachedIdentity = identity;
    return identity;
  })();
  try {
    return await cachedIdentityPromise;
  } finally {
    cachedIdentityPromise = null;
  }
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function buildCanonicalPeerSignInput(params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  ticketHash: string;
}): Buffer {
  return Buffer.from([
    params.method.toUpperCase(),
    params.path,
    params.timestamp,
    params.nonce,
    params.ticketHash,
  ].join("\n"), "utf8");
}

export async function createSignedPeerHeaders(params: {
  method: string;
  path: string;
  ticket: string;
}): Promise<Record<string, string>> {
  const identity = await getOrCreateDeviceIdentity();
  const timestamp = String(Date.now());
  const nonce = randomBytes(16).toString("hex");
  const ticketHash = sha256Hex(params.ticket);
  const privateKey = createPrivateKey(identity.privateKeyPem);
  const payload = buildCanonicalPeerSignInput({
    method: params.method,
    path: params.path,
    timestamp,
    nonce,
    ticketHash,
  });
  const signature = cryptoSign(null, payload, privateKey).toString("base64url");
  return {
    "x-wauleflow-lan-ticket": params.ticket,
    "x-wauleflow-peer-device-id": identity.deviceId,
    "x-wauleflow-peer-ts": timestamp,
    "x-wauleflow-peer-nonce": nonce,
    "x-wauleflow-peer-sig": signature,
  };
}

function parseJwkKey(raw: Record<string, unknown>): { kid: string; key: KeyObject } | null {
  try {
    const kid = typeof raw.kid === "string" && raw.kid.trim() ? raw.kid.trim() : "default";
    if (typeof raw.pem === "string" && raw.pem.includes("PUBLIC KEY")) {
      return { kid, key: createPublicKey(raw.pem) };
    }
    if (raw.kty === "OKP" && raw.crv === "Ed25519" && typeof raw.x === "string") {
      return { kid, key: createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.x }, format: "jwk" }) };
    }
  } catch {
    return null;
  }
  return null;
}

export async function refreshCollabJwks(force = false, signal?: AbortSignal): Promise<Map<string, KeyObject>> {
  if (!force && cachedJwks && Date.now() - cachedJwks.fetchedAt < jwksCacheTtlMs && cachedJwks.keys.size > 0) {
    return cachedJwks.keys;
  }
  const raw = await fetchCloudJson<{ keys?: Record<string, unknown>[] } | Record<string, unknown>[]>("/api/v1/collab/jwks", {
    method: "GET",
    authenticated: false,
    timeoutMs: 10000,
    signal,
  });
  const list = Array.isArray(raw) ? raw : Array.isArray(raw.keys) ? raw.keys : [];
  const keys = new Map<string, KeyObject>();
  for (const item of list) {
    const parsed = parseJwkKey(item);
    if (parsed) keys.set(parsed.kid, parsed.key);
  }
  cachedJwks = { keys, fetchedAt: Date.now() };
  return keys;
}

export function recordRevokedGrant(params: { libraryId?: string | number; grantId?: string | number; grantVersion?: number }) {
  if (params.grantId !== undefined && params.grantId !== null) {
    revokedGrantIds.add(String(params.grantId));
  }
  if (params.libraryId !== undefined && typeof params.grantVersion === "number" && Number.isFinite(params.grantVersion)) {
    const key = String(params.libraryId);
    const current = revokedLibraryMinGrantVersion.get(key) ?? 0;
    if (params.grantVersion > current) {
      revokedLibraryMinGrantVersion.set(key, params.grantVersion);
    }
  }
}

function cleanupExpiredNonces(now: number) {
  for (const [key, expiresAt] of seenNonces) {
    if (expiresAt <= now) seenNonces.delete(key);
  }
}

export async function verifyLanTicket(ticket: string, signal?: AbortSignal): Promise<LanTicketPayload> {
  const parts = ticket.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw Object.assign(new Error("无效的局域网通行票据格式"), { status: 401 });
  }
  let header: { alg?: string; kid?: string };
  let payload: LanTicketPayload;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw Object.assign(new Error("无法解析局域网通行票据"), { status: 401 });
  }
  if (header.alg !== "EdDSA") {
    throw Object.assign(new Error("不支持的局域网票据签名算法"), { status: 401 });
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw Object.assign(new Error("局域网通行票据已过期"), { status: 401 });
  }
  if (payload.iat && payload.exp - payload.iat > 600) {
    throw Object.assign(new Error("局域网通行票据有效期超出安全限制"), { status: 401 });
  }

  let keys = await refreshCollabJwks(false, signal);
  const verifyWithKeys = (map: Map<string, KeyObject>) => {
    const candidates: KeyObject[] = [];
    if (header.kid && map.has(header.kid)) candidates.push(map.get(header.kid)!);
    else candidates.push(...map.values());
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "utf8");
    const signature = Buffer.from(parts[2]!, "base64url");
    return candidates.some(key => {
      try { return cryptoVerify(null, signingInput, key, signature); }
      catch { return false; }
    });
  };
  let valid = verifyWithKeys(keys);
  if (!valid) {
    // 尝试强制刷新一次 JWKS 应对密钥轮转
    keys = await refreshCollabJwks(true, signal);
    valid = verifyWithKeys(keys);
  }
  if (!valid) {
    throw Object.assign(new Error("局域网通行票据 Ed25519 验签失败"), { status: 401 });
  }

  if (payload.grant_id !== undefined && revokedGrantIds.has(String(payload.grant_id))) {
    throw Object.assign(new Error("共享授权已撤销"), { status: 403, code: "GRANT_REVOKED" });
  }
  if (payload.library_id !== undefined) {
    const minRevoked = revokedLibraryMinGrantVersion.get(String(payload.library_id));
    if (minRevoked !== undefined && (payload.grant_version ?? 0) < minRevoked) {
      throw Object.assign(new Error("共享授权版本已失效"), { status: 403, code: "GRANT_VERSION_REVOKED" });
    }
  }
  return payload;
}

export async function verifyIncomingPeerRequest(params: {
  method: string;
  path: string;
  ticket?: string;
  deviceId?: string;
  timestamp?: string;
  nonce?: string;
  signature?: string;
  expectedScope?: "blob" | "inbox" | "team_project";
  expectedSha256?: string;
}): Promise<{ ticket: LanTicketPayload; deviceId: string }> {
  if (!params.ticket || !params.deviceId || !params.timestamp || !params.nonce || !params.signature) {
    throw Object.assign(new Error("缺少局域网双向鉴权请求头"), { status: 401 });
  }
  const ts = Number(params.timestamp);
  const now = Date.now();
  if (!Number.isFinite(ts) || Math.abs(now - ts) > maxClockSkewMs) {
    throw Object.assign(new Error("局域网请求时间戳超出允许偏差"), { status: 401 });
  }
  cleanupExpiredNonces(now);
  const nonceKey = `${params.deviceId}:${params.nonce}`;
  if (seenNonces.has(nonceKey)) {
    throw Object.assign(new Error("检测到重放请求（Nonce 重复）"), { status: 403, code: "NONCE_REPLAY" });
  }
  seenNonces.set(nonceKey, now + nonceWindowMs);

  const ticket = await verifyLanTicket(params.ticket);
  const localIdentity = await getOrCreateDeviceIdentity();
  if (ticket.target_device_id && ticket.target_device_id !== localIdentity.deviceId) {
    throw Object.assign(new Error("局域网票据目标设备不匹配"), { status: 403 });
  }
  if (ticket.sender_device_id && ticket.sender_device_id !== params.deviceId) {
    throw Object.assign(new Error("发送设备标识与票据不一致"), { status: 403 });
  }
  if (params.expectedScope && ticket.scope !== params.expectedScope) {
    throw Object.assign(new Error("局域网票据作用域不匹配"), { status: 403 });
  }
  if (params.expectedSha256 && ticket.sha256 && ticket.sha256.toLowerCase() !== params.expectedSha256.toLowerCase()) {
    throw Object.assign(new Error("请求内容摘要与票据不一致"), { status: 403 });
  }
  if (ticket.sender_public_key) {
    const pubKey = createPublicKey(ticket.sender_public_key);
    const signInput = buildCanonicalPeerSignInput({
      method: params.method,
      path: params.path,
      timestamp: params.timestamp,
      nonce: params.nonce,
      ticketHash: sha256Hex(params.ticket),
    });
    const ok = cryptoVerify(null, signInput, pubKey, Buffer.from(params.signature, "base64url"));
    if (!ok) {
      throw Object.assign(new Error("设备私钥签名校验失败"), { status: 401 });
    }
  }
  return { ticket, deviceId: params.deviceId };
}
