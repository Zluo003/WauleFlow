import axios from "axios";
import { actualPlatform } from "./platform";
import { toValue, type MaybeRefOrGetter } from "vue";
import { useWorkspaceStore } from "@/stores/workspace";
import { registerApiLanguage } from "@/lib/i18n";

type WorkspaceEntry = { name: string; path: string; type: "file" | "directory" };
export type TextSnapshot = { text: string; revision: string; encoding: "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" };
const client = axios.create({ baseURL: "/api/workspaces/files", headers: { "x-wauleflow-workspace": "1" } });
registerApiLanguage(client);
const busyRetryDelaysMs = [80, 160, 320, 640];

function parseErrorPayload(raw: unknown): { message?: string; data?: { code?: string } } | undefined {
  if (!raw) return undefined;
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    try {
      const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
    } catch { return undefined; }
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : undefined;
    } catch { return undefined; }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? raw as { message?: string; data?: { code?: string } } : undefined;
}

client.interceptors.response.use(undefined, error => {
  if (axios.isAxiosError(error) && error.response) {
    const payload = parseErrorPayload(error.response.data);
    if (payload) {
      // 将 ArrayBuffer / JSON 字符串响应体还原为对象，同时保留完整 AxiosError 与 code，避免调用方只看到 "Request failed with status code 4xx"。
      if (typeof error.response.data !== "object" || error.response.data instanceof ArrayBuffer || ArrayBuffer.isView(error.response.data)) {
        error.response.data = payload;
      }
      if (typeof payload.message === "string" && payload.message.trim()) {
        error.message = payload.message;
      }
    }
  }
  return Promise.reject(error);
});

function isBusyLockError(error: unknown) {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return false;
  const payload = parseErrorPayload(error.response.data);
  return payload?.data?.code === "EBUSY";
}

function waitRetryDelay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// ACT: 仅针对服务端明确返回 409 EBUSY（并发瞬态文件锁）执行有限退避重试；
// EEXIST（exclusive 同名自动编号）、ESTALE（版本冲突）、ELASTCANVAS 及其他错误一律立即原样抛出。
async function retryOnBusy<T>(action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (!isBusyLockError(error) || attempt >= busyRetryDelaysMs.length) throw error;
      await waitRetryDelay(busyRetryDelaysMs[attempt]!, signal);
    }
  }
}
const fileUrls = new Map<string, { directory: string; path: string; url: Promise<string>; users: number }>();
// ACT: Linux 桌面的 WebKitGTK 按 Range 读取 blob 音视频会错位，并可能导致主进程崩溃，因此改用服务端签名的 HTTP 直连；图片等仍使用 blob。
const linkedMedia = actualPlatform.isLocalDesktop && !actualPlatform.isWindows && !actualPlatform.isMac;

function cachePath(path: string) {
  return path.replaceAll("\\", "/").split("/").filter(part => part && part !== ".").join("/").toLowerCase();
}

function invalidateUrls(directory: string, path: string) {
  // ACT: 仅失效时保守合并路径写法；实际读取仍交服务端校验，区分大小写的文件最多多读一次。
  directory = cachePath(directory);
  path = cachePath(path);
  for (const [key, entry] of fileUrls) {
    const entryPath = cachePath(entry.path);
    if (cachePath(entry.directory) === directory && (entryPath === path || entryPath.startsWith(`${path}/`))) fileUrls.delete(key);
  }
}

export default function useWorkspaceFiles(directory?: MaybeRefOrGetter<string | undefined>) {
  const workspace = directory === undefined ? useWorkspaceStore() : undefined;
  function getDirectory() {
    const path = directory === undefined ? workspace?.project?.directory : toValue(directory);
    if (!path) throw new Error("请先选择工作目录");
    return path;
  }

  async function list(path = "", signal?: AbortSignal) {
    const { data } = await client.get<{ data: { directory: string; empty: boolean; entries: WorkspaceEntry[] } }>("/list", { params: { directory: getDirectory(), path }, signal });
    return data.data;
  }

  async function read(path: string) {
    const { data } = await client.get<ArrayBuffer>("/read", { params: { directory: getDirectory(), path }, responseType: "arraybuffer" });
    return data;
  }

  async function importImage(url: string) {
    const { data } = await client.post<{ data: { path: string; mimeType: string } }>("/importImage", { directory: getDirectory(), url });
    return data.data;
  }

  async function cloneProject(project: { url: string; name: string }, signal?: AbortSignal) {
    const { data } = await client.post<{ data: { directory: string } }>("/clone", { directory: getDirectory(), ...project }, { baseURL: "/api/workspaces", signal });
    return data.data;
  }

  async function exportZip(signal?: AbortSignal) {
    const { data } = await client.get<Blob>("/export", { params: { directory: getDirectory() }, responseType: "blob", signal });
    return data;
  }

  function acquireUrl(path: string, mimeType?: string) {
    const directory = getDirectory();
    const key = JSON.stringify([directory, path, mimeType]);
    let entry = fileUrls.get(key);
    if (!entry) {
      // ACT: 部分 Chromium 环境下 XHR 的 blob 响应在大文件（约 10 MB 起的视频）上会以 net::ERR_FAILED 失败，改读 ArrayBuffer 再自建 Blob；代价是读取时短暂占用双份内存。
      const url = linkedMedia && /^(video|audio)\//.test(mimeType ?? "")
        ? client.post<{ data: { url: string } }>("/link", { directory, path }).then(({ data }) => data.data.url)
        : client.get<ArrayBuffer>("/read", { params: { directory, path }, responseType: "arraybuffer" })
          .then(({ data, headers }) => URL.createObjectURL(new Blob([data], { type: mimeType || String(headers["content-type"] || "") })));
      entry = { directory, path, url, users: 0 };
      fileUrls.set(key, entry);
      const current = entry;
      void url.catch(() => { if (fileUrls.get(key) === current) fileUrls.delete(key); });
    }
    const current = entry;
    current.users++;
    let released = false;
    return {
      url: current.url,
      release() {
        if (released) return;
        released = true;
        if (--current.users) return;
        if (fileUrls.get(key) === current) fileUrls.delete(key);
        // 等待中的读取也要在最后一个使用者离开后释放，不撤销其他节点仍使用的 URL。
        void current.url.then(url => URL.revokeObjectURL(url), () => {});
      },
    };
  }

  async function readText(path: string, maxBytes?: number, signal?: AbortSignal) {
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 1)) throw new Error("读取字节数必须为正整数");
    try {
      const { data } = await client.get<string>("/read", {
        params: { directory: getDirectory(), path }, responseType: "text", transformResponse: [], signal,
        headers: maxBytes === undefined ? undefined : { Range: `bytes=0-${maxBytes - 1}` },
      });
      return data;
    } catch (error) {
      if (maxBytes !== undefined && axios.isAxiosError(error) && error.response?.status === 416 && error.response.headers["content-range"] === "bytes */0") return "";
      throw error;
    }
  }

  async function readJson<T = unknown>(path: string, signal?: AbortSignal): Promise<T> {
    const text = await readText(path, undefined, signal);
    signal?.throwIfAborted();
    return JSON.parse(text);
  }

  async function readTextSnapshot(path: string, options?: { maxBytes?: number; signal?: AbortSignal }): Promise<TextSnapshot> {
    if (options?.maxBytes !== undefined && (!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1)) throw new Error("读取字节数必须为正整数");
    const { data } = await client.get<{ data: TextSnapshot }>("/read", {
      params: { directory: getDirectory(), path, snapshot: true, maxBytes: options?.maxBytes }, signal: options?.signal,
    });
    return data.data;
  }

  async function writeTextSnapshot(path: string, text: string, snapshot: Pick<TextSnapshot, "revision" | "encoding">) {
    const directory = getDirectory();
    const { data } = await retryOnBusy(() => client.put<{ data: { revision: string } }>("/write", text, {
      params: { directory, path, expectedRevision: snapshot.revision, encoding: snapshot.encoding },
      headers: { "Content-Type": "application/octet-stream" },
    }));
    invalidateUrls(directory, path);
    return data.data.revision;
  }

  async function write(path: string, content: string | Blob | ArrayBuffer, exclusive = false, signal?: AbortSignal) {
    const directory = getDirectory();
    await retryOnBusy(() => client.put("/write", content, { params: { directory, path, exclusive }, signal, headers: { "Content-Type": "application/octet-stream" } }), signal);
    invalidateUrls(directory, path);
  }

  function writeJson(path: string, data: unknown, exclusive = false) {
    return write(path, `${JSON.stringify(data, null, 2)}\n`, exclusive);
  }

  async function rename(path: string, target: string) {
    const directory = getDirectory();
    await retryOnBusy(() => client.post("/rename", { directory, path, target }));
    invalidateUrls(directory, path);
    invalidateUrls(directory, target);
  }

  async function copy(path: string, target: string) {
    const directory = getDirectory();
    await retryOnBusy(() => client.post("/copy", { directory, path, target }));
    invalidateUrls(directory, target);
  }

  async function reveal(path: string) {
    if (actualPlatform.isRemoteConnection) throw new Error("远程项目文件无法在本机文件管理器中定位，请下载或导出后查看。");
    if (actualPlatform.isMobile) throw new Error("移动端暂不支持在文件管理器中定位项目文件，请使用下载或导出保存文件。");
    await client.post("/reveal", { directory: getDirectory(), path });
  }

  async function remove(path: string, recursive = false) {
    const directory = getDirectory();
    await retryOnBusy(() => client.delete("/remove", { data: { directory, path, recursive } }));
    invalidateUrls(directory, path);
  }

  async function mkdir(path: string) {
    await retryOnBusy(() => client.post("/mkdir", { directory: getDirectory(), path }));
  }

  // ACT: 当前目录逐次读取；跨 await 或防抖的操作传入目录字符串，固定本次目标。
  return { list, read, importImage, cloneProject, exportZip, acquireUrl, readText, readJson, readTextSnapshot, writeTextSnapshot, write, writeJson, rename, copy, reveal, remove, mkdir };
}
