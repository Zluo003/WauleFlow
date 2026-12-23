import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Request as ExpressRequest, Response as ExpressResponse } from "express";
import conf from "@/utils/conf";
import { getLocale } from "@/lib/i18n";
import { loadEncryptedSession, saveEncryptedSession, type StoredAuthSession } from "./sessionCrypto";
import { createClientAuthHeaders } from "./clientAttestation";

export type { StoredAuthSession } from "./sessionCrypto";

export const sessionCookieName = "wauleflowSession";
const refreshLeadMs = 90_000;
const defaultCloudApiBaseUrl = "https://flow.waule.ai";

let memorySession: StoredAuthSession | null | undefined;
let loadPromise: Promise<StoredAuthSession | null> | null = null;
let refreshPromise: Promise<StoredAuthSession> | null = null;
const sessionListeners = new Set<(session: StoredAuthSession | null) => void>();

export function onAuthSessionChanged(listener: (session: StoredAuthSession | null) => void) {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}

function notifySessionChanged(session: StoredAuthSession | null) {
  for (const listener of sessionListeners) {
    try { listener(session); } catch (error) { console.warn("通知会话变更失败：", error); }
  }
}

export function getCloudApiBaseUrl(): string {
  const fromEnv = process.env.WAULEFLOW_API_BASE_URL?.trim() || process.env.YINGFLOW_API_BASE_URL?.trim() || process.env.NEWYINGZO_API_BASE_URL?.trim();
  const fromSettings = conf.get("settings", {}).cloudApiBaseUrl;
  const candidate = fromEnv || (typeof fromSettings === "string" ? fromSettings.trim() : "") || defaultCloudApiBaseUrl;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return defaultCloudApiBaseUrl;
    return parsed.href.replace(/\/+$/, "");
  } catch {
    return defaultCloudApiBaseUrl;
  }
}

export function decodeJwtExpiryMs(token: string, fallbackExpiresInSec?: number): number {
  try {
    const parts = token.split(".");
    if (parts.length === 3 && parts[1]) {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { exp?: unknown };
      if (typeof payload.exp === "number" && Number.isFinite(payload.exp) && payload.exp > 0) {
        return payload.exp * 1000;
      }
    }
  } catch {
    // 忽略 JWT 解析异常，回退 expiresIn。
  }
  const ttlSec = typeof fallbackExpiresInSec === "number" && fallbackExpiresInSec > 0 ? fallbackExpiresInSec : 3600;
  return Date.now() + ttlSec * 1000;
}

export async function getStoredSession(): Promise<StoredAuthSession | null> {
  if (memorySession !== undefined) return memorySession;
  if (!loadPromise) {
    loadPromise = loadEncryptedSession().then(loaded => {
      memorySession = loaded;
      return loaded;
    }).finally(() => {
      loadPromise = null;
    });
  }
  return loadPromise;
}

export function getSyncSessionSnapshot(): StoredAuthSession | null {
  return memorySession ?? null;
}

export function parseCookieValue(req: ExpressRequest, name: string): string {
  const header = req.get("cookie");
  if (!header) return "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    if (key === name) {
      try { return decodeURIComponent(part.slice(index + 1).trim()); }
      catch { return part.slice(index + 1).trim(); }
    }
  }
  return "";
}

function safeTokenEqual(left: string, right: string) {
  if (!left || !right) return false;
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}

export function setSessionCookie(res: ExpressResponse, sessionId: string) {
  res.append("Set-Cookie", `${sessionCookieName}=${encodeURIComponent(sessionId)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
}

export function clearSessionCookie(res: ExpressResponse) {
  res.append("Set-Cookie", `${sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

export async function establishAuthSession(
  input: {
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    userId: number;
    email: string;
    username?: string;
  },
  res?: ExpressResponse,
): Promise<StoredAuthSession> {
  const existing = await getStoredSession();
  const session: StoredAuthSession = {
    sessionId: existing?.sessionId || randomBytes(32).toString("hex"),
    accessToken: input.accessToken.trim(),
    refreshToken: (input.refreshToken ?? "").trim(),
    expiresAt: decodeJwtExpiryMs(input.accessToken, input.expiresIn),
    userId: input.userId,
    email: input.email,
    username: input.username || input.email,
    updatedAt: Date.now(),
  };
  memorySession = session;
  await saveEncryptedSession(session);
  if (res && !res.headersSent) setSessionCookie(res, session.sessionId);
  notifySessionChanged(session);
  return session;
}

export async function clearAuthSession(res?: ExpressResponse): Promise<void> {
  memorySession = null;
  await saveEncryptedSession(null);
  if (res && !res.headersSent) clearSessionCookie(res);
  notifySessionChanged(null);
}

export async function ensureRequestSessionCookie(req: ExpressRequest, res?: ExpressResponse): Promise<StoredAuthSession | null> {
  const session = await getStoredSession();
  if (!session) return null;
  const cookieValue = parseCookieValue(req, sessionCookieName);
  if (cookieValue && !safeTokenEqual(cookieValue, session.sessionId)) {
    // 若客户端重启切换本地随机端口或曾清理会话，当前磁盘存在最新合法加密会话时重新签发同源 HttpOnly Cookie。
    if (res && !res.headersSent) setSessionCookie(res, session.sessionId);
    return session;
  }
  if (!cookieValue && res && !res.headersSent) {
    setSessionCookie(res, session.sessionId);
  }
  return session;
}

export async function assertAuthenticatedRequest(req: ExpressRequest, res?: ExpressResponse): Promise<StoredAuthSession> {
  const session = await ensureRequestSessionCookie(req, res);
  if (!session) {
    throw Object.assign(new Error("未登录或会话已过期，请重新登录"), { status: 401 });
  }
  return session;
}

async function performRefresh(current: StoredAuthSession, signal?: AbortSignal): Promise<StoredAuthSession> {
  if (!current.refreshToken) {
    await clearAuthSession();
    throw Object.assign(new Error("登录状态已过期，请重新登录"), { status: 401 });
  }
  const response = await fetch(`${getCloudApiBaseUrl()}/api/v1/auth/refresh`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Accept-Language": getLocale(),
    },
    body: JSON.stringify({ refresh_token: current.refreshToken }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    redirect: "error",
  });
  const payload = await response.json().catch(() => null) as {
    code?: number;
    message?: string;
    data?: { access_token?: string; refresh_token?: string; expires_in?: number };
  } | null;
  if (!response.ok || !payload?.data?.access_token) {
    if (response.status === 401 || response.status === 403) {
      await clearAuthSession();
    }
    throw Object.assign(new Error(payload?.message || "会话刷新失败，请重新登录"), {
      status: response.status === 401 || response.status === 403 ? 401 : response.status || 502,
    });
  }
  const updated: StoredAuthSession = {
    ...current,
    accessToken: payload.data.access_token.trim(),
    refreshToken: payload.data.refresh_token?.trim() || current.refreshToken,
    expiresAt: decodeJwtExpiryMs(payload.data.access_token, payload.data.expires_in),
    updatedAt: Date.now(),
  };
  memorySession = updated;
  await saveEncryptedSession(updated);
  notifySessionChanged(updated);
  return updated;
}

export async function getValidAccessToken(options: { forceRefresh?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  const session = await getStoredSession();
  if (!session) {
    throw Object.assign(new Error("未登录或会话已过期，请重新登录"), { status: 401 });
  }
  const shouldRefresh = options.forceRefresh || (session.expiresAt - Date.now() < refreshLeadMs);
  if (!shouldRefresh) return session.accessToken;
  if (!session.refreshToken) {
    if (Date.now() >= session.expiresAt) {
      await clearAuthSession();
      throw Object.assign(new Error("登录状态已过期，请重新登录"), { status: 401 });
    }
    return session.accessToken;
  }
  if (!refreshPromise) {
    refreshPromise = performRefresh(session).finally(() => {
      refreshPromise = null;
    });
  }
  const refreshed = await refreshPromise;
  options.signal?.throwIfAborted();
  return refreshed.accessToken;
}

export type CloudRequestOptions = {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  authenticated?: boolean;
  clientSigned?: boolean;
  query?: Record<string, string | number | boolean | undefined | null>;
};

function buildCloudUrl(path: string, query?: CloudRequestOptions["query"]): string {
  const base = path.startsWith("http://") || path.startsWith("https://")
    ? path
    : `${getCloudApiBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
  if (!query) return base;
  const url = new URL(base);
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }
  return url.href;
}

export async function fetchCloudRaw(path: string, options: CloudRequestOptions = {}): Promise<Response> {
  const authenticated = options.authenticated ?? true;
  const method = options.method ?? "GET";
  const url = buildCloudUrl(path, options.query);
  const timeoutMs = options.timeoutMs ?? 30000;

  const sendOnce = async (forceRefresh: boolean) => {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Accept-Language": getLocale(),
      ...options.headers,
    };
    if (authenticated) {
      const token = await getValidAccessToken({ forceRefresh, signal: options.signal });
      headers.Authorization = `Bearer ${token}`;
    }
    let body: RequestInit["body"];
    let signableBody: string | Uint8Array = "";
    if (options.body !== undefined) {
      if (typeof options.body === "string") {
        body = options.body;
        signableBody = options.body;
      } else if (options.body instanceof Uint8Array) {
        body = options.body as RequestInit["body"];
        signableBody = options.body;
      } else if (options.body instanceof ArrayBuffer) {
        body = options.body;
        signableBody = new Uint8Array(options.body);
      } else {
        headers["Content-Type"] = headers["Content-Type"] || "application/json";
        const serialized = JSON.stringify(options.body);
        body = serialized;
        signableBody = serialized;
      }
    }
    if (options.clientSigned) {
      const parsedUrl = new URL(url);
      const clientHeaders = await createClientAuthHeaders(
        getCloudApiBaseUrl(),
        method,
        parsedUrl.pathname,
        signableBody,
        options.signal,
      );
      Object.assign(headers, clientHeaders);
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    return fetch(url, { method, headers, body, signal, redirect: "error" });
  };

  let response = await sendOnce(false);
  if (authenticated && response.status === 401) {
    await response.body?.cancel().catch(() => {});
    const session = await getStoredSession();
    if (session?.refreshToken) {
      try {
        response = await sendOnce(true);
      } catch (error) {
        if ((error as { status?: number })?.status === 401) {
          await clearAuthSession();
        }
        throw error;
      }
    }
    if (response.status === 401) {
      await clearAuthSession();
    }
  }
  return response;
}

export async function fetchCloudJson<T>(path: string, options: CloudRequestOptions = {}): Promise<T> {
  const response = await fetchCloudRaw(path, options);
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try { parsed = JSON.parse(text); } catch { /* 非 JSON 响应按错误处理 */ }
  }
  const envelope = parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as { code?: unknown; message?: string; reason?: string; data?: T; error?: { message?: string; code?: string } }
    : null;
  if (!response.ok) {
    const message = envelope?.message || envelope?.error?.message || text.slice(0, 300) || `云端接口请求失败（HTTP ${response.status}）`;
    throw Object.assign(new Error(message), {
      status: response.status,
      code: envelope?.reason || envelope?.error?.code || undefined,
    });
  }
  if (parsed === null || parsed === undefined) {
    throw Object.assign(new Error("云端接口返回格式无效"), { status: 502 });
  }
  // NewYingzoApi 控制面 response.Success 返回 { code: 0, message: "success", data: ... }；
  // 网关数据面（/v1/*）直接返回裸 JSON（如含 data 数组的 OpenAI 兼容对象），无数字 code 时严禁拆包。
  if (envelope && typeof envelope.code === "number") {
    if (envelope.code !== 0 && envelope.code !== 200) {
      throw Object.assign(new Error(envelope.message || "云端业务请求失败"), {
        status: envelope.code >= 400 && envelope.code < 600 ? envelope.code : 400,
        code: envelope.reason || undefined,
      });
    }
    if (envelope.data !== undefined) {
      return envelope.data as T;
    }
  }
  return parsed as T;
}
