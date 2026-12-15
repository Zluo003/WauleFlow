import { randomUUID } from "node:crypto";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { lstat, mkdir, opendir, realpath, rename, unlink, writeAtomic } from "@wauleflow/file";
import { fetchCloudJson, getStoredSession } from "@/utils/auth";
import { getNewYingzoChannel } from "@/utils/channel";
import conf from "@/utils/conf";
import { getOrCreateDeviceIdentity } from "@/utils/peerSync/lanAuth";
import {
  computeFileHashes,
  downloadUrlToFileStream,
  maxOssFileBytes,
  uploadBufferToOss,
  uploadFileToOss,
} from "@/utils/storage/ossDirect";
import { isWithin, resolveWorkspacePath, protectWorkspaceRoot, writeWorkspaceFileStream } from "@/utils/workspace/files";
import {
  clearItemLocalOriginPath,
  copyFileExclusiveNoSymlink,
  findLocalOriginBySha256,
  findStoredItemByRelPath,
  getCasBlobPath,
  getInboxDir,
  getLibraryItemSyncSummary,
  getStoredItem,
  getStoredLibrary,
  listDeletedItemsWithLocalOrigin,
  listStoredItems,
  listStoredItemsUnderPrefix,
  listStoredLibraries,
  markItemDeleted,
  markItemSourceState,
  registerCasBlob,
  removeStoredLibraryMeta,
  setLibraryPinned,
  setLibraryRevision,
  storeLocalFileInCas,
  touchCasBlob,
  updateItemLocalOriginPath,
  updateLibraryLocalFolderPath,
  updateLibraryRevision,
  updateStoredLibraryFolders,
  upsertItem,
  upsertLibrary,
  type SharedAssetItemRecord,
  type SharedLibraryKind,
  type SharedLibraryRecord,
  type SharedLibraryRole,
} from "./casStore";
import { generateAssetThumbnail, getLocalThumbPath } from "./thumbnail";

const extMimeMap: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".flac": "audio/flac", ".m4a": "audio/mp4",
  ".json": "application/json", ".txt": "text/plain", ".md": "text/markdown", ".pdf": "application/pdf",
};

export function inferMimeFromFilename(filename: string): string {
  return extMimeMap[extname(filename).toLowerCase()] || "application/octet-stream";
}

type LanBlobFetchCallback = (
  libraryId: string,
  sha256: string,
  targetPath: string,
  signal?: AbortSignal,
) => Promise<{ sizeBytes: number; sha256: string; contentType: string } | null>;

type RelayWaiter = {
  resolve: (downloadUrl: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

let lanBlobFetcher: LanBlobFetchCallback | null = null;
let currentSyncModeGetter: () => "auto" | "lanOnly" | "wanOnly" = () => "auto";
const relayWaiters = new Map<string, RelayWaiter[]>();

export function configureSharedAssetsTransport(options: {
  tryFetchBlobViaLan: LanBlobFetchCallback;
  getSyncMode: () => "auto" | "lanOnly" | "wanOnly";
}) {
  lanBlobFetcher = options.tryFetchBlobViaLan;
  currentSyncModeGetter = options.getSyncMode;
}

export function notifyRelayReady(payload: { library_id?: string | number; item_id?: string | number; sha256?: string; download_url?: string }) {
  const downloadUrl = typeof payload.download_url === "string" ? payload.download_url : "";
  if (!downloadUrl) return;
  const keys = [
    payload.sha256 ? `sha:${payload.sha256.toLowerCase()}` : "",
    payload.item_id !== undefined ? `item:${payload.item_id}` : "",
  ].filter(Boolean);
  for (const key of keys) {
    const waiting = relayWaiters.get(key);
    if (!waiting?.length) continue;
    relayWaiters.delete(key);
    for (const waiter of waiting) {
      clearTimeout(waiter.timer);
      waiter.resolve(downloadUrl);
    }
  }
}

function waitForRelayReady(itemId: string, sha256: string, timeoutMs = 45_000, signal?: AbortSignal): Promise<string> {
  const key = `sha:${sha256.toLowerCase()}`;
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("中转拉取已取消"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      const list = relayWaiters.get(key);
      if (list) {
        const next = list.filter(item => item !== entry);
        if (next.length) relayWaiters.set(key, next);
        else relayWaiters.delete(key);
      }
      reject(Object.assign(new Error("等待源设备中转上传超时，请稍后重试"), { status: 504, code: "RELAY_TIMEOUT" }));
    }, timeoutMs);
    const entry: RelayWaiter = {
      resolve: url => {
        signal?.removeEventListener("abort", onAbort);
        resolve(url);
      },
      reject: error => {
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      },
      timer,
    };
    if (signal) {
      if (signal.aborted) { clearTimeout(timer); return reject(signal.reason); }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const existing = relayWaiters.get(key) ?? [];
    existing.push(entry);
    relayWaiters.set(key, existing);
    void itemId;
  });
}

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RawRecord : {};
}

export type SharedLibraryGrantInfo = {
  id: string;
  grantId: string;
  libraryId: string;
  libraryName: string;
  direction: "incoming" | "outgoing";
  targetType: "user" | "team";
  targetId?: string | number;
  targetEmail: string;
  ownerEmail: string;
  role: "viewer" | "editor";
  status: string;
  createdAt: number;
};

function requirePositiveInt(value: string | number | undefined, fieldName: string): number {
  const num = Number(value);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw Object.assign(new Error(`参数 ${fieldName} 必须为正整数`), { status: 400 });
  }
  return num;
}

function toTimestampMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function normalizeGrantRow(raw: unknown, fallbackLibraryId?: string, currentUserId?: number): SharedLibraryGrantInfo | null {
  const row = asRecord(raw);
  const id = String(row.id ?? row.grant_id ?? row.grantId ?? "");
  if (!id) return null;
  const libraryId = String(row.library_id ?? row.libraryId ?? fallbackLibraryId ?? "");
  const rawType = String(row.grantee_type ?? row.target_type ?? row.targetType ?? "user").toLowerCase();
  const targetType: "user" | "team" = rawType === "team" ? "team" : "user";
  const ownerUserId = Number(row.owner_user_id ?? row.ownerUserId ?? row.granted_by_user_id ?? 0);
  const direction: "incoming" | "outgoing" = row.direction === "outgoing" || row.direction === "incoming"
    ? row.direction
    : (currentUserId && ownerUserId === currentUserId ? "outgoing" : "incoming");
  const targetId = (row.grantee_id ?? row.target_id ?? row.targetId ?? row.grantee_user_id ?? row.grantee_team_id) as string | number | undefined;
  return {
    id,
    grantId: id,
    libraryId,
    libraryName: String(row.library_name ?? row.libraryName ?? "共享素材库"),
    direction,
    targetType,
    ...(targetId !== undefined && targetId !== null ? { targetId } : {}),
    targetEmail: String(row.grantee_email ?? row.target_email ?? row.targetEmail ?? ""),
    ownerEmail: String(row.owner_email ?? row.ownerEmail ?? ""),
    role: row.role === "editor" ? "editor" : "viewer",
    status: String(row.status ?? "pending"),
    createdAt: toTimestampMs(row.created_at ?? row.createdAt),
  };
}

const eagerRelayMaxBytes = 100 * 1024 * 1024;
const reconcilingLibraries = new Set<string>();

async function resolveLocalAssetsRoot(): Promise<string> {
  const dir = join(dirname(conf.path), "assets");
  try {
    return await realpath(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(dir, { recursive: true });
    return realpath(dir);
  }
}

async function computeLocalAssetFolder(localFolderPath: string): Promise<string | undefined> {
  if (!localFolderPath) return undefined;
  try {
    const assetsRoot = await resolveLocalAssetsRoot();
    const resolvedFolder = await realpath(localFolderPath).catch(() => resolve(localFolderPath));
    if (resolvedFolder === assetsRoot) return ".";
    if (isWithin(assetsRoot, resolvedFolder)) {
      return relative(assetsRoot, resolvedFolder).split(sep).join("/");
    }
  } catch {
    // 忽略目录计算异常
  }
  return undefined;
}

async function allocateLocalFolderForOwnedLibrary(name: string): Promise<string> {
  const assetsRoot = await resolveLocalAssetsRoot();
  const safeBase = name.trim().replace(/[\\/\u0000-\u001f]/g, "_") || "共享素材库";
  let candidate = join(assetsRoot, safeBase);
  for (let i = 2; i < 100; i++) {
    const exists = await lstat(candidate).catch(() => null);
    if (!exists) break;
    candidate = join(assetsRoot, `${safeBase} (${i})`);
  }
  await mkdir(candidate, { recursive: true });
  return realpath(candidate);
}

function stripKnownExtensionForDisplay(filename: string): string {
  const ext = extname(filename);
  if (!ext || ext.length > 10) return filename;
  const stem = filename.slice(0, -ext.length);
  return stem || filename;
}

function normalizeFolderPath(raw?: string): string {
  const cleaned = String(raw ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!cleaned || cleaned === ".") return "";
  const parts = cleaned.split("/").map(seg => seg.trim()).filter(Boolean);
  for (const seg of parts) {
    if (seg === "." || seg === ".." || /[\u0000-\u001f]/.test(seg)) {
      throw Object.assign(new Error("子文件夹路径不合法"), { status: 400 });
    }
  }
  return parts.join("/");
}

function expandFoldersWithAncestors(folders: string[]): string[] {
  const set = new Set<string>();
  for (const folder of folders) {
    const clean = normalizeFolderPath(folder);
    if (!clean) continue;
    const parts = clean.split("/");
    for (let i = 0; i < parts.length; i++) {
      set.add(parts.slice(0, i + 1).join("/"));
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
}

function composeFilenameWithExtension(displayName: string, fallbackExt: string): string {
  const cleanName = displayName.trim().replace(/[\\/\u0000-\u001f]/g, "_");
  if (!cleanName) return `素材${fallbackExt || ""}`;
  const ext = fallbackExt.startsWith(".") ? fallbackExt : (fallbackExt ? `.${fallbackExt}` : "");
  if (!ext) return cleanName;
  if (cleanName.toLowerCase().endsWith(ext.toLowerCase())) return cleanName;
  return `${cleanName}${ext}`;
}

function extractDisplayNameFromMetadata(metadata: unknown, fallbackFilename: string): string {
  const rec = asRecord(metadata);
  const explicit = typeof rec.display_name === "string"
    ? rec.display_name.trim()
    : typeof rec.displayName === "string"
      ? rec.displayName.trim()
      : "";
  return explicit || fallbackFilename;
}

function extractStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/**
 * 拉取云端「我共享的库」与「共享给我的库」，与本机 SQLite 合并后返回三类库列表。
 */
export async function listAllLibraries(signal?: AbortSignal): Promise<{
  private: SharedLibraryRecord[];
  ownedShared: SharedLibraryRecord[];
  mountedShared: SharedLibraryRecord[];
  all: SharedLibraryRecord[];
  libraries: SharedLibraryRecord[];
  list: SharedLibraryRecord[];
}> {
  const session = await getStoredSession();
  let cloudLibraryIds: Set<string> | null = null;
  const librariesNeedingSync: string[] = [];
  if (session) {
    try {
      const raw = await fetchCloudJson<RawRecord | RawRecord[]>("/api/v1/shared-libraries", {
        method: "GET",
        authenticated: true,
        timeoutMs: 12000,
        signal,
      });
      const list = Array.isArray(raw)
        ? raw
        : [
          ...(Array.isArray(raw.owned) ? raw.owned : []),
          ...(Array.isArray(raw.mounted) ? raw.mounted : []),
          ...(Array.isArray(raw.items) ? raw.items : []),
        ];
      cloudLibraryIds = new Set<string>();
      for (const entry of list) {
        const row = asRecord(entry);
        const id = String(row.id ?? row.library_id ?? "");
        if (!id) continue;
        cloudLibraryIds.add(id);
        const ownerUserId = Number(row.owner_user_id ?? row.ownerUserId ?? 0);
        const existing = await getStoredLibrary(id);
        const kind: SharedLibraryKind = ownerUserId === session.userId ? "ownedShared" : "mountedShared";
        const rawRole = String(row.role ?? "");
        const role: SharedLibraryRole = kind === "ownedShared" || rawRole === "owner"
          ? "owner"
          : rawRole === "editor"
            ? "editor"
            : "viewer";
        const cloudFolders = expandFoldersWithAncestors(extractStringArray(row.folders));
        const remoteRevision = Number(row.latest_revision ?? row.revision ?? 0);
        const localSyncedRevision = existing?.lastRevision ?? 0;
        // 严禁把云端 latest_revision 直接写成已同步水位 lastRevision，否则 syncLibraryChanges 会误以为已同步跳过历史素材
        await upsertLibrary({
          id,
          kind,
          name: String(row.name ?? existing?.name ?? "共享素材库"),
          ownerUserId,
          ownerEmail: String(row.owner_email ?? row.ownerEmail ?? existing?.ownerEmail ?? ""),
          role,
          folders: cloudFolders.length ? cloudFolders : (existing?.folders ?? []),
          localFolderPath: existing?.localFolderPath ?? "",
          grantId: String(row.grant_id ?? row.grantId ?? existing?.grantId ?? ""),
          grantVersion: Number(row.grant_version ?? row.grantVersion ?? existing?.grantVersion ?? 0),
          pinned: existing?.pinned ?? false,
          lastRevision: localSyncedRevision,
          updatedAt: Date.now(),
        });
        if (remoteRevision > localSyncedRevision) {
          librariesNeedingSync.push(id);
        } else if (remoteRevision > 0) {
          const summary = await getLibraryItemSyncSummary(id);
          if (summary.count === 0) librariesNeedingSync.push(id);
        }
      }
      if (librariesNeedingSync.length) {
        await Promise.all(librariesNeedingSync.map(id => syncLibraryChanges(id, signal).catch(() => null)));
      }
    } catch {
      // 离线时直接回退返回本机 SQLite 缓存的库列表（Local-First）
    }
  }
  const storedAll = await listStoredLibraries();
  const filtered = cloudLibraryIds
    ? storedAll.filter(lib => lib.kind === "private" || cloudLibraryIds.has(lib.id))
    : storedAll;
  const all = await Promise.all(filtered.map(async lib => {
    let localFolderPath = lib.localFolderPath;
    if (lib.kind === "ownedShared" && !localFolderPath) {
      localFolderPath = await allocateLocalFolderForOwnedLibrary(lib.name).catch(() => "");
      if (localFolderPath) {
        await updateLibraryLocalFolderPath(lib.id, localFolderPath);
        void reconcileOwnedLibraryLocalFolder(lib.id, signal).catch(() => {});
      }
    }
    const items = await listStoredItems(lib.id);
    const derivedFolders: string[] = [...(lib.folders ?? [])];
    for (const item of items) {
      const dir = dirname(item.relPath.replace(/\\/g, "/"));
      if (dir && dir !== "." && dir !== "/") derivedFolders.push(dir);
    }
    const localAssetFolder = localFolderPath ? await computeLocalAssetFolder(localFolderPath) : undefined;
    return {
      ...lib,
      localFolderPath,
      ...(localAssetFolder ? { localAssetFolder } : {}),
      folders: expandFoldersWithAncestors(derivedFolders),
    };
  }));
  return {
    private: all.filter(lib => lib.kind === "private"),
    ownedShared: all.filter(lib => lib.kind === "ownedShared"),
    mountedShared: all.filter(lib => lib.kind === "mountedShared"),
    all,
    libraries: all,
    list: all,
  };
}

export async function createSharedLibrary(params: { name: string; localFolderPath?: string; description?: string }, signal?: AbortSignal): Promise<SharedLibraryRecord> {
  const session = await getStoredSession();
  if (!session) throw Object.assign(new Error("请先登录账号"), { status: 401 });
  const boundLocalFolder = params.localFolderPath?.trim()
    ? await realpath(params.localFolderPath.trim())
    : await allocateLocalFolderForOwnedLibrary(params.name.trim());
  const raw = await fetchCloudJson<RawRecord>("/api/v1/shared-libraries", {
    method: "POST",
    authenticated: true,
    body: {
      name: params.name.trim(),
      ...(params.description ? { description: params.description.trim() } : {}),
    },
    signal,
  });
  const id = String(raw.id ?? raw.library_id ?? randomUUID());
  const localAssetFolder = await computeLocalAssetFolder(boundLocalFolder);
  const record: SharedLibraryRecord = {
    id,
    kind: "ownedShared",
    name: String(raw.name ?? params.name.trim()),
    ownerUserId: session.userId,
    ownerEmail: session.email,
    role: "owner",
    folders: [],
    localFolderPath: boundLocalFolder,
    ...(localAssetFolder ? { localAssetFolder } : {}),
    grantId: "",
    grantVersion: Number(raw.grant_version ?? 1),
    pinned: true,
    lastRevision: Number(raw.revision ?? 0),
    updatedAt: Date.now(),
  };
  await upsertLibrary(record);
  return record;
}

async function collectEntriesRecursively(
  rootDir: string,
  currentDir: string,
  maxFiles = 500,
  depth = 0,
): Promise<{ files: string[]; folders: string[] }> {
  if (depth > 16) return { files: [], folders: [] };
  const files: string[] = [];
  const folders: string[] = [];
  const dir = await opendir(currentDir);
  for await (const entry of dir) {
    if (entry.name.startsWith(".")) continue;
    const full = join(currentDir, entry.name);
    if (entry.isSymbolicLink()) continue; // 严禁索引符号链接
    if (entry.isDirectory()) {
      const relFolder = relative(rootDir, full).split(sep).join("/");
      if (relFolder && relFolder !== ".") folders.push(relFolder);
      if (files.length < maxFiles) {
        const sub = await collectEntriesRecursively(rootDir, full, maxFiles - files.length, depth + 1);
        files.push(...sub.files);
        folders.push(...sub.folders);
      }
    } else if (entry.isFile() && files.length < maxFiles) {
      files.push(full);
    }
  }
  return { files, folders };
}

export async function shareLocalFolder(
  params: { folderPath: string; name?: string; libraryId?: string },
  signal?: AbortSignal,
): Promise<{ library: SharedLibraryRecord; indexedCount: number; skippedCount: number }> {
  const folder = await realpath(params.folderPath);
  const info = await lstat(folder);
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw Object.assign(new Error("共享路径必须是普通本地文件夹"), { status: 400 });
  }
  let library = params.libraryId ? await getStoredLibrary(params.libraryId) : null;
  if (!library) {
    library = await createSharedLibrary({ name: params.name?.trim() || basename(folder), localFolderPath: folder }, signal);
  } else {
    library = { ...library, localFolderPath: folder, updatedAt: Date.now() };
    await upsertLibrary(library);
  }

  const { files, folders } = await collectEntriesRecursively(folder, folder, 500);
  const cleanFolders = expandFoldersWithAncestors(folders);
  if (cleanFolders.length) {
    await fetchCloudJson(`/api/v1/shared-libraries/${encodeURIComponent(library.id)}/folders`, {
      method: "PUT",
      authenticated: true,
      body: { folders: cleanFolders },
      signal,
    }).catch(() => null);
    await updateStoredLibraryFolders(library.id, cleanFolders);
    library = { ...library, folders: cleanFolders };
  }

  let indexedCount = 0;
  let skippedCount = 0;
  for (const filePath of files) {
    signal?.throwIfAborted();
    try {
      const relPath = relative(folder, filePath).split(sep).join("/");
      await indexLocalFileToSharedLibrary({ libraryId: library.id, filePath, relPath }, signal);
      indexedCount++;
    } catch (error) {
      console.warn("索引共享素材失败：", filePath, error);
      skippedCount++;
    }
  }
  return { library, indexedCount, skippedCount };
}

export async function indexLocalFileToSharedLibrary(
  params: {
    libraryId: string;
    filePath: string;
    relPath?: string;
    folder?: string;
    filename?: string;
    displayName?: string;
    mimeType?: string;
    persistToCas?: boolean;
  },
  signal?: AbortSignal,
): Promise<SharedAssetItemRecord> {
  const realPath = await realpath(params.filePath);
  const fileInfo = await lstat(realPath);
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.size <= 0 || fileInfo.size > maxOssFileBytes) {
    throw Object.assign(new Error("文件无效或超过 1 GB 上限"), { status: 400 });
  }
  const session = await getStoredSession();
  const identity = await getOrCreateDeviceIdentity();
  const lib = await getStoredLibrary(params.libraryId);

  const sourceExt = extname(params.filename || realPath);
  const rawDisplayName = params.displayName?.trim() || "";
  const filename = params.filename?.trim()
    ? composeFilenameWithExtension(params.filename.trim(), sourceExt)
    : rawDisplayName
      ? composeFilenameWithExtension(rawDisplayName, sourceExt)
      : basename(realPath);
  const cleanFolder = params.folder !== undefined ? normalizeFolderPath(params.folder) : "";
  const relPath = params.relPath?.trim()
    ? params.relPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    : (cleanFolder ? `${cleanFolder}/${filename}` : filename);
  const mimeType = params.mimeType || inferMimeFromFilename(filename);
  const hashes = await computeFileHashes(realPath, signal);

  // 非本机绑定源目录或协同上传时，保留副本到本机 CAS 以便后续本机秒读与 LAN/WAN 分享（绝不删除源文件）
  const shouldStoreCas = Boolean(params.persistToCas) || !lib?.localFolderPath || lib.kind !== "ownedShared";
  let effectiveOriginPath = realPath;
  if (shouldStoreCas) {
    await storeLocalFileInCas(realPath, hashes.sha256, hashes.sizeBytes, Boolean(lib?.pinned));
    if (params.persistToCas) effectiveOriginPath = "";
  }

  // 生成 <= 320px WebP 缩略图并直传 OSS meta/thumbs/
  let thumbLocalPath = "";
  let thumbKey = "";
  const thumb = await generateAssetThumbnail({ filePath: realPath, sha256: hashes.sha256, mimeType, signal });
  if (thumb) {
    thumbLocalPath = thumb.thumbPath;
    try {
      const uploadedThumb = await uploadBufferToOss({
        buffer: thumb.buffer,
        purpose: "thumb",
        filename: `${hashes.sha256}.webp`,
        mimeType: "image/webp",
        signal,
      });
      thumbKey = uploadedThumb.objectKey;
    } catch {
      // 缩略图上传失败不阻断元数据同步
    }
  }

  const displayName = rawDisplayName || filename;
  // 仅向云端上报轻量元数据 + sha256 + head_tail_hash + thumb_object_key
  const raw = await fetchCloudJson<RawRecord>(`/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/items`, {
    method: "POST",
    authenticated: true,
    body: {
      rel_path: relPath,
      filename,
      display_name: displayName,
      mime_type: mimeType,
      size_bytes: hashes.sizeBytes,
      sha256: hashes.sha256,
      head_tail_hash: hashes.headTailHash,
      source_device_id: identity.deviceId,
      metadata: { display_name: displayName },
      ...(thumbKey ? { thumb_object_key: thumbKey } : {}),
    },
    signal,
  });

  const itemId = String(raw.id ?? raw.item_id ?? randomUUID());
  const revision = Number(raw.revision ?? 0);
  const createdByUserId = Number(raw.created_by_user_id ?? raw.createdByUserId ?? session?.userId ?? 0);
  const record: SharedAssetItemRecord = {
    id: itemId,
    libraryId: params.libraryId,
    relPath: String(raw.rel_path ?? relPath),
    filename: String(raw.filename ?? filename),
    displayName: extractDisplayNameFromMetadata(raw.metadata, displayName),
    mimeType,
    sizeBytes: hashes.sizeBytes,
    sha256: hashes.sha256,
    headTailHash: hashes.headTailHash,
    thumbKey,
    thumbLocalPath,
    localOriginPath: effectiveOriginPath,
    sourceDeviceId: identity.deviceId,
    createdByUserId,
    sourceState: effectiveOriginPath ? "local" : "cached",
    deleted: false,
    revision,
    updatedAt: Date.now(),
  };
  await upsertItem(record);
  if (revision > 0) await updateLibraryRevision(params.libraryId, revision);

  // 协同成员（非库主）添加素材时，对 <=100MB 常用素材预传一份到 OSS 中转池，确保添加者离线后共享者及其他成员仍可立即获取
  if (lib?.kind === "mountedShared" && hashes.sizeBytes <= eagerRelayMaxBytes) {
    const relaySource = effectiveOriginPath || getCasBlobPath(hashes.sha256);
    void uploadFileToOss({
      filePath: relaySource,
      purpose: "relay",
      filename: record.filename,
      mimeType: record.mimeType,
    }).then(uploaded => fetchCloudJson(`/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/relay-complete`, {
      method: "POST",
      authenticated: true,
      body: {
        request_id: `pre_${randomUUID().replace(/-/g, "")}`,
        item_id: requirePositiveInt(itemId, "item_id"),
        sha256: uploaded.sha256,
        object_key: uploaded.objectKey,
        size_bytes: uploaded.sizeBytes,
      },
    })).catch(() => {});
  }

  return record;
}

export async function uploadContentToSharedLibrary(
  params: {
    libraryId: string;
    folder?: string;
    filename: string;
    displayName?: string;
    mimeType?: string;
    content: Buffer | AsyncIterable<Uint8Array>;
  },
  signal?: AbortSignal,
): Promise<SharedAssetItemRecord> {
  const inboxDir = getInboxDir();
  await mkdir(inboxDir, { recursive: true, mode: 0o700 });
  const safeExt = extname(params.filename) || "";
  const tempPath = join(inboxDir, `.shared-upload-${randomUUID()}${safeExt}`);
  try {
    if (Buffer.isBuffer(params.content)) {
      await writeAtomic(tempPath, params.content, { mode: 0o600 });
    } else {
      await writeWorkspaceFileStream(tempPath, params.content, false);
    }
    return await indexLocalFileToSharedLibrary({
      libraryId: params.libraryId,
      filePath: tempPath,
      folder: params.folder,
      filename: params.filename,
      displayName: params.displayName,
      mimeType: params.mimeType,
      persistToCas: true,
    }, signal);
  } finally {
    await unlink(tempPath).catch(() => {});
  }
}

export async function updateSharedItem(
  params: {
    libraryId: string;
    itemId: string;
    displayName?: string;
    targetFolder?: string;
  },
  signal?: AbortSignal,
): Promise<SharedAssetItemRecord> {
  let existing = await getStoredItem(params.itemId);
  if (!existing || existing.libraryId !== params.libraryId) {
    await syncLibraryChanges(params.libraryId, signal).catch(() => null);
    existing = await getStoredItem(params.itemId);
  }
  if (!existing || existing.libraryId !== params.libraryId || existing.deleted) {
    throw Object.assign(new Error("共享素材不存在或已移除"), { status: 404 });
  }

  const originalExt = extname(existing.filename);
  const nextDisplayName = params.displayName?.trim()
    ? params.displayName.trim()
    : (existing.displayName || existing.filename);
  const nextFilename = params.displayName?.trim()
    ? composeFilenameWithExtension(params.displayName.trim(), originalExt)
    : existing.filename;
  const oldDir = dirname(existing.relPath.replace(/\\/g, "/"));
  const currentFolder = oldDir === "." || oldDir === "/" ? "" : oldDir;
  const nextFolder = params.targetFolder !== undefined
    ? normalizeFolderPath(params.targetFolder)
    : currentFolder;
  const nextRelPath = nextFolder ? `${nextFolder}/${nextFilename}` : nextFilename;

  const raw = await fetchCloudJson<RawRecord>(
    `/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/items/${encodeURIComponent(params.itemId)}`,
    {
      method: "PATCH",
      authenticated: true,
      body: {
        rel_path: nextRelPath,
        filename: nextFilename,
        display_name: nextDisplayName,
        metadata: { display_name: nextDisplayName },
      },
      signal,
    },
  );

  const revision = Number(raw.revision ?? existing.revision + 1);
  const updated: SharedAssetItemRecord = {
    ...existing,
    relPath: String(raw.rel_path ?? nextRelPath),
    filename: String(raw.filename ?? nextFilename),
    displayName: extractDisplayNameFromMetadata(raw.metadata, nextDisplayName),
    revision,
    updatedAt: Date.now(),
  };
  await upsertItem(updated);
  if (revision > 0) await updateLibraryRevision(params.libraryId, revision);
  return updated;
}

export async function createSharedFolder(
  params: { libraryId: string; folderPath: string },
  signal?: AbortSignal,
): Promise<{ libraryId: string; folders: string[] }> {
  const cleanFolder = normalizeFolderPath(params.folderPath);
  if (!cleanFolder) {
    throw Object.assign(new Error("子文件夹名称不能为空"), { status: 400 });
  }
  const raw = await fetchCloudJson<{ folders?: unknown }>(
    `/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/folders`,
    {
      method: "POST",
      authenticated: true,
      body: { path: cleanFolder },
      signal,
    },
  );
  const folders = expandFoldersWithAncestors(extractStringArray(raw?.folders));
  await updateStoredLibraryFolders(params.libraryId, folders);

  // 若是库主且绑定了本地源文件夹，同步在本地目录创建该子文件夹
  const lib = await getStoredLibrary(params.libraryId);
  if (lib?.kind === "ownedShared" && lib.localFolderPath) {
    const resolved = await resolveWorkspacePath(lib.localFolderPath, cleanFolder, true).catch(() => null);
    if (resolved) {
      await mkdir(resolved.path, { recursive: true }).catch(() => {});
    }
  }
  return { libraryId: params.libraryId, folders };
}

export async function removeSharedItem(libraryId: string, itemId: string, signal?: AbortSignal): Promise<void> {
  await fetchCloudJson(`/api/v1/shared-libraries/${encodeURIComponent(libraryId)}/items/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
    authenticated: true,
    signal,
  }).catch(error => {
    if ((error as { status?: number })?.status !== 404) throw error;
  });
  // 仅从共享元数据移除，严禁删除用户本机磁盘源文件！
  await markItemDeleted(itemId);
}

export async function listLibraryGrants(libraryId?: string, signal?: AbortSignal): Promise<SharedLibraryGrantInfo[]> {
  const session = await getStoredSession();
  const endpoint = libraryId
    ? `/api/v1/shared-libraries/${encodeURIComponent(libraryId)}/grants`
    : "/api/v1/shared-libraries/grants";
  const raw = await fetchCloudJson<RawRecord | RawRecord[]>(endpoint, {
    method: "GET",
    authenticated: true,
    signal,
  });
  const rows = Array.isArray(raw)
    ? raw
    : Array.isArray(raw.items)
      ? raw.items
      : Array.isArray(raw.grants)
        ? raw.grants
        : [
          ...(Array.isArray(raw.incoming) ? raw.incoming.map(item => ({ ...asRecord(item), direction: "incoming" })) : []),
          ...(Array.isArray(raw.outgoing) ? raw.outgoing.map(item => ({ ...asRecord(item), direction: "outgoing" })) : []),
        ];
  return rows
    .map(item => normalizeGrantRow(item, libraryId, session?.userId))
    .filter((item): item is SharedLibraryGrantInfo => item !== null);
}

export async function createLibraryGrant(
  params: {
    libraryId: string;
    granteeType?: "user" | "team";
    teamId?: number;
    targetEmail?: string;
    targetUserId?: number;
    role?: "viewer" | "editor";
  },
  signal?: AbortSignal,
) {
  const granteeType = params.granteeType ?? (params.teamId ? "team" : "user");
  if (granteeType === "team") {
    let teamId = params.teamId;
    if (!teamId || teamId <= 0) {
      const profile = await getNewYingzoChannel().getAccountSession(undefined, { signal }, false).catch(() => null);
      teamId = profile?.team?.teamId;
    }
    if (!teamId || teamId <= 0) {
      throw Object.assign(new Error("当前账号未归属活跃团队，无法共享给整个团队"), { status: 400 });
    }
    return fetchCloudJson<unknown>(`/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/grants`, {
      method: "POST",
      authenticated: true,
      body: {
        grantee_type: "team",
        team_id: teamId,
        role: params.role ?? "viewer",
      },
      signal,
    });
  }
  if (!params.targetEmail && !params.targetUserId) {
    throw Object.assign(new Error("请填写授权对象的邮箱或用户 ID"), { status: 400 });
  }
  return fetchCloudJson<unknown>(`/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/grants`, {
    method: "POST",
    authenticated: true,
    body: {
      grantee_type: "user",
      ...(params.targetEmail ? { email: params.targetEmail.trim() } : {}),
      ...(params.targetUserId ? { user_id: params.targetUserId } : {}),
      role: params.role ?? "viewer",
    },
    signal,
  });
}

export async function respondLibraryGrant(
  params: { libraryId: string; grantId: string; action: "accept" | "reject" | "pin" | "unpin" },
  signal?: AbortSignal,
) {
  if (params.action === "pin" || params.action === "unpin") {
    const pinned = params.action === "pin";
    await setLibraryPinned(params.libraryId, pinned);
    if (pinned) {
      // Pin 整库后在后台自动增量同步并预拉缓存
      void syncLibraryChanges(params.libraryId).catch(() => {});
    }
    return { libraryId: params.libraryId, pinned };
  }
  const endpoint = `/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/grants/${encodeURIComponent(params.grantId)}/${params.action}`;
  const res = await fetchCloudJson<unknown>(endpoint, { method: "POST", authenticated: true, signal });
  if (params.action === "accept") {
    await listAllLibraries(signal);
    await syncLibraryChanges(params.libraryId, signal).catch(() => {});
  }
  return res;
}

export async function revokeLibraryGrant(params: { libraryId: string; grantId: string }, signal?: AbortSignal) {
  return fetchCloudJson<unknown>(
    `/api/v1/shared-libraries/${encodeURIComponent(params.libraryId)}/grants/${encodeURIComponent(params.grantId)}`,
    { method: "DELETE", authenticated: true, signal },
  );
}

/**
 * 取消整个共享素材库的共享：仅取消云端共享状态并清理共享索引元数据，绝不删除本机源文件或已缓存到本地的文件。
 */
export async function unshareLibrary(libraryId: string, signal?: AbortSignal): Promise<{ libraryId: string; status: string }> {
  await fetchCloudJson<unknown>(
    `/api/v1/shared-libraries/${encodeURIComponent(libraryId)}`,
    { method: "DELETE", authenticated: true, signal },
  );
  await removeStoredLibraryMeta(libraryId);
  return { libraryId, status: "archived" };
}

export async function syncLibraryChanges(libraryId: string, signal?: AbortSignal): Promise<{ syncedCount: number; lastRevision: number }> {
  const lib = await getStoredLibrary(libraryId);
  let cursor = lib?.lastRevision ?? 0;
  let repairedCursor = false;
  if (cursor > 0) {
    // 自愈旧版污染的同步水位线：若本地 items 表为空或尚未拉过任何版本，重置游标全量补齐
    const summary = await getLibraryItemSyncSummary(libraryId);
    if (summary.count === 0 || summary.maxRevision === 0) {
      cursor = 0;
      repairedCursor = true;
    }
  }
  let syncedCount = 0;

  while (true) {
    signal?.throwIfAborted();
    const raw = await fetchCloudJson<RawRecord>(`/api/v1/shared-libraries/${encodeURIComponent(libraryId)}/changes`, {
      method: "GET",
      authenticated: true,
      query: { since_revision: cursor, limit: 200 },
      signal,
    });
    const changes = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.changes) ? raw.changes : [];
    for (const entry of changes) {
      const row = asRecord(entry);
      const id = String(row.id ?? row.item_id ?? "");
      const sha256 = String(row.sha256 ?? "").toLowerCase();
      if (!id || !sha256) continue;
      const revision = Number(row.revision ?? 0);
      const existing = await getStoredItem(id);
      const casHit = await touchCasBlob(sha256);
      const deleted = Boolean(row.deleted);
      const thumbUrl = typeof row.thumb_url === "string" ? row.thumb_url : "";
      let thumbLocalPath = existing?.thumbLocalPath ?? "";
      if (!deleted && thumbUrl && !thumbLocalPath) {
        const dest = getLocalThumbPath(sha256);
        const downloaded = await downloadUrlToFileStream({
          url: thumbUrl,
          targetPath: dest,
          maxBytes: 2 * 1024 * 1024,
          signal,
        }).catch(() => null);
        if (downloaded) thumbLocalPath = dest;
      }
      const syncedFilename = String(row.filename ?? basename(String(row.rel_path ?? id)));
      await upsertItem({
        id,
        libraryId,
        relPath: String(row.rel_path ?? row.relPath ?? row.filename ?? id),
        filename: syncedFilename,
        displayName: extractDisplayNameFromMetadata(row.metadata, syncedFilename),
        mimeType: String(row.mime_type ?? row.mimeType ?? inferMimeFromFilename(syncedFilename)),
        sizeBytes: Number(row.size_bytes ?? row.sizeBytes ?? 0),
        sha256,
        headTailHash: String(row.head_tail_hash ?? row.headTailHash ?? ""),
        thumbKey: String(row.thumb_object_key ?? row.thumbKey ?? existing?.thumbKey ?? ""),
        thumbLocalPath,
        localOriginPath: existing?.localOriginPath ?? "",
        sourceDeviceId: String(row.source_device_id ?? row.sourceDeviceId ?? existing?.sourceDeviceId ?? ""),
        createdByUserId: Number(row.created_by_user_id ?? row.createdByUserId ?? existing?.createdByUserId ?? 0),
        sourceState: existing?.localOriginPath ? "local" : casHit ? "cached" : "remoteOnly",
        deleted,
        revision,
        updatedAt: Date.now(),
      });
      if (revision > cursor) cursor = revision;
      syncedCount++;
    }
    const nextCursor = Number(raw.next_revision ?? raw.last_revision ?? cursor);
    if (nextCursor > cursor) cursor = nextCursor;
    if (!raw.has_more || changes.length < 200) break;
  }

  if (repairedCursor) await setLibraryRevision(libraryId, cursor);
  else await updateLibraryRevision(libraryId, cursor);

  if (lib?.kind === "ownedShared" && lib.localFolderPath) {
    await reconcileOwnedLibraryLocalFolder(libraryId, signal).catch(() => null);
  }
  return { syncedCount, lastRevision: cursor };
}

/**
 * 将「我共享的库」的云端协同变更（其他成员添加、改名、移动或删除自己添加的素材）自动双向落盘回本机绑定的本地文件夹。
 * 不调用 u.assets 写入口，避免触发反向通知造成死循环。
 */
export async function reconcileOwnedLibraryLocalFolder(
  libraryId: string,
  signal?: AbortSignal,
): Promise<{ changed: boolean }> {
  if (reconcilingLibraries.has(libraryId)) return { changed: false };
  reconcilingLibraries.add(libraryId);
  let changed = false;
  try {
    const lib = await getStoredLibrary(libraryId);
    if (!lib || lib.kind !== "ownedShared" || !lib.localFolderPath) return { changed: false };
    const rootInfo = await lstat(lib.localFolderPath).catch(() => null);
    if (!rootInfo?.isDirectory() || rootInfo.isSymbolicLink()) return { changed: false };
    const rootDir = await realpath(lib.localFolderPath);
    const session = await getStoredSession();

    // 1. 同步显式子文件夹到本地目录
    for (const folder of lib.folders ?? []) {
      const clean = normalizeFolderPath(folder);
      if (!clean) continue;
      const resolved = await resolveWorkspacePath(rootDir, clean, true).catch(() => null);
      if (resolved && isWithin(rootDir, resolved.path)) {
        const exists = await lstat(resolved.path).catch(() => null);
        if (!exists) {
          await mkdir(resolved.path, { recursive: true }).catch(() => {});
          changed = true;
        }
      }
    }

    // 2. 同步活跃条目（新增 / 改名 / 移动到子文件夹）到本地目录
    const activeItems = await listStoredItems(libraryId);
    for (const item of activeItems) {
      signal?.throwIfAborted();
      const targetResolved = await resolveWorkspacePath(rootDir, item.relPath, true).catch(() => null);
      if (!targetResolved || !isWithin(rootDir, targetResolved.path)) continue;
      const expectedPath = targetResolved.path;
      const expectedInfo = await lstat(expectedPath).catch(() => null);

      if (item.localOriginPath && item.localOriginPath !== expectedPath) {
        const oldResolved = resolve(item.localOriginPath);
        const oldInfo = await lstat(oldResolved).catch(() => null);
        if (oldInfo?.isFile() && !oldInfo.isSymbolicLink() && isWithin(rootDir, oldResolved) && !expectedInfo) {
          await mkdir(dirname(expectedPath), { recursive: true });
          await rename(oldResolved, expectedPath).catch(() => {});
          const movedInfo = await lstat(expectedPath).catch(() => null);
          if (movedInfo?.isFile()) {
            await updateItemLocalOriginPath(item.id, expectedPath);
            changed = true;
            continue;
          }
        }
      }

      if (expectedInfo?.isFile() && !expectedInfo.isSymbolicLink()) {
        if (item.localOriginPath !== expectedPath) {
          await updateItemLocalOriginPath(item.id, expectedPath);
        }
        continue;
      }

      if (!expectedInfo) {
        try {
          const fetched = await ensureSharedItemLocalFile(libraryId, item.id, signal);
          await mkdir(dirname(expectedPath), { recursive: true });
          await copyFileExclusiveNoSymlink(fetched.filePath, expectedPath);
          await updateItemLocalOriginPath(item.id, expectedPath);
          changed = true;
        } catch {
          // 源设备离线或尚未上传完成时静默等待下次同步，不阻塞其余条目
        }
      }
    }

    // 3. 若协作成员删除了自己添加的素材，且该素材此前已同步落盘到本地共享目录，则同步移除该副本（不触碰库主自身原件）
    const deletedWithOrigin = await listDeletedItemsWithLocalOrigin(libraryId);
    for (const item of deletedWithOrigin) {
      const originPath = resolve(item.localOriginPath);
      if (
        session?.userId
        && item.createdByUserId > 0
        && item.createdByUserId !== session.userId
        && isWithin(rootDir, originPath)
      ) {
        const info = await lstat(originPath).catch(() => null);
        if (info?.isFile() && !info.isSymbolicLink()) {
          await unlink(originPath).catch(() => {});
          changed = true;
        }
      }
      await clearItemLocalOriginPath(item.id);
    }

    return { changed };
  } finally {
    reconcilingLibraries.delete(libraryId);
  }
}

async function syncOwnedLibraryFoldersFromDisk(lib: SharedLibraryRecord, signal?: AbortSignal): Promise<void> {
  if (!lib.localFolderPath) return;
  const info = await lstat(lib.localFolderPath).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) return;
  const { folders } = await collectEntriesRecursively(lib.localFolderPath, lib.localFolderPath, 0);
  const cleanFolders = expandFoldersWithAncestors(folders);
  await fetchCloudJson(`/api/v1/shared-libraries/${encodeURIComponent(lib.id)}/folders`, {
    method: "PUT",
    authenticated: true,
    body: { folders: cleanFolders },
    signal,
  }).catch(() => null);
  await updateStoredLibraryFolders(lib.id, cleanFolders);
}

async function findOwnedLibrariesContaining(absPath: string): Promise<{ lib: SharedLibraryRecord; relPath: string }[]> {
  const session = await getStoredSession();
  if (!session) return [];
  const owned = await listStoredLibraries("ownedShared");
  const normalizedTarget = resolve(absPath);
  const matched: { lib: SharedLibraryRecord; relPath: string }[] = [];
  for (const lib of owned) {
    if (!lib.localFolderPath) continue;
    const libRoot = resolve(lib.localFolderPath);
    if (normalizedTarget !== libRoot && isWithin(libRoot, normalizedTarget)) {
      const rel = relative(libRoot, normalizedTarget).split(sep).join("/");
      if (rel && rel !== ".") matched.push({ lib, relPath: rel });
    }
  }
  return matched;
}

/**
 * 本地素材库写入文件后自动同步至对应的「我共享的库」（离线或网络失败静默降级，绝不阻断本地保存）。
 */
export async function notifyLocalAssetWritten(absFilePath: string): Promise<void> {
  try {
    const matches = await findOwnedLibrariesContaining(absFilePath);
    for (const { lib, relPath } of matches) {
      const fileName = basename(absFilePath);
      await indexLocalFileToSharedLibrary({
        libraryId: lib.id,
        filePath: absFilePath,
        relPath,
        filename: fileName,
        displayName: stripKnownExtensionForDisplay(fileName),
      });
    }
  } catch (error) {
    console.warn("本地素材写入同步至共享库失败：", error);
  }
}

/**
 * 本地素材库新建子文件夹后自动同步至对应的「我共享的库」。
 */
export async function notifyLocalDirectoryCreated(absDirPath: string): Promise<void> {
  try {
    const matches = await findOwnedLibrariesContaining(absDirPath);
    for (const { lib, relPath } of matches) {
      await createSharedFolder({ libraryId: lib.id, folderPath: relPath });
    }
  } catch (error) {
    console.warn("本地子文件夹创建同步至共享库失败：", error);
  }
}

/**
 * 本地素材库移动/重命名文件或文件夹后自动同步至对应的「我共享的库」。
 */
export async function notifyLocalAssetMoved(oldAbsPath: string, newAbsPath: string, isDir: boolean): Promise<void> {
  try {
    const session = await getStoredSession();
    if (!session) return;
    const owned = await listStoredLibraries("ownedShared");
    const oldNorm = resolve(oldAbsPath);
    const newNorm = resolve(newAbsPath);

    for (const lib of owned) {
      if (!lib.localFolderPath) continue;
      const libRoot = resolve(lib.localFolderPath);

      // 情况 1：共享根目录自身被改名或移动 -> 更新绑定路径，保持同一份库不脱节
      if (isDir && oldNorm === libRoot) {
        await updateLibraryLocalFolderPath(lib.id, newNorm);
        continue;
      }

      const wasInside = oldNorm !== libRoot && isWithin(libRoot, oldNorm);
      const isNowInside = newNorm !== libRoot && isWithin(libRoot, newNorm);

      if (wasInside && isNowInside) {
        const oldRel = relative(libRoot, oldNorm).split(sep).join("/");
        const newRel = relative(libRoot, newNorm).split(sep).join("/");
        if (isDir) {
          const items = await listStoredItemsUnderPrefix(lib.id, oldRel);
          for (const item of items) {
            const suffix = item.relPath.slice(oldRel.length);
            const nextRel = `${newRel}${suffix}`;
            const nextDir = dirname(nextRel);
            const nextFolder = nextDir === "." || nextDir === "/" ? "" : nextDir;
            await updateSharedItem({ libraryId: lib.id, itemId: item.id, targetFolder: nextFolder }).catch(() => null);
            await updateItemLocalOriginPath(item.id, join(libRoot, nextRel));
          }
          await syncOwnedLibraryFoldersFromDisk(lib);
        } else {
          const existing = await findStoredItemByRelPath(lib.id, oldRel);
          const nextName = basename(newNorm);
          const nextDir = dirname(newRel);
          const nextFolder = nextDir === "." || nextDir === "/" ? "" : nextDir;
          if (existing) {
            await updateSharedItem({
              libraryId: lib.id,
              itemId: existing.id,
              displayName: stripKnownExtensionForDisplay(nextName),
              targetFolder: nextFolder,
            });
            await updateItemLocalOriginPath(existing.id, newNorm);
          } else {
            await indexLocalFileToSharedLibrary({
              libraryId: lib.id,
              filePath: newNorm,
              relPath: newRel,
              filename: nextName,
              displayName: stripKnownExtensionForDisplay(nextName),
            });
          }
        }
      } else if (!wasInside && isNowInside) {
        const newRel = relative(libRoot, newNorm).split(sep).join("/");
        if (isDir) {
          await syncOwnedLibraryFoldersFromDisk(lib);
          const { files } = await collectEntriesRecursively(newNorm, newNorm, 500);
          for (const filePath of files) {
            const relPath = relative(libRoot, filePath).split(sep).join("/");
            const fileName = basename(filePath);
            await indexLocalFileToSharedLibrary({
              libraryId: lib.id,
              filePath,
              relPath,
              filename: fileName,
              displayName: stripKnownExtensionForDisplay(fileName),
            }).catch(() => {});
          }
        } else {
          const fileName = basename(newNorm);
          await indexLocalFileToSharedLibrary({
            libraryId: lib.id,
            filePath: newNorm,
            relPath: newRel,
            filename: fileName,
            displayName: stripKnownExtensionForDisplay(fileName),
          });
        }
      } else if (wasInside && !isNowInside) {
        const oldRel = relative(libRoot, oldNorm).split(sep).join("/");
        const items = isDir
          ? await listStoredItemsUnderPrefix(lib.id, oldRel)
          : ((await findStoredItemByRelPath(lib.id, oldRel)) ? [await findStoredItemByRelPath(lib.id, oldRel) as SharedAssetItemRecord] : []);
        for (const item of items) {
          await removeSharedItem(lib.id, item.id).catch(() => {});
        }
        if (isDir) await syncOwnedLibraryFoldersFromDisk(lib);
      }
    }
  } catch (error) {
    console.warn("本地素材移动/重命名同步至共享库失败：", error);
  }
}

/**
 * 本地素材库删除文件或子文件夹后自动将对应条目从「我共享的库」软移除（不删 OSS，不物理删表）。
 */
export async function notifyLocalAssetRemoved(absPath: string, isDir: boolean): Promise<void> {
  try {
    const matches = await findOwnedLibrariesContaining(absPath);
    for (const { lib, relPath } of matches) {
      const items = isDir
        ? await listStoredItemsUnderPrefix(lib.id, relPath)
        : ((await findStoredItemByRelPath(lib.id, relPath)) ? [await findStoredItemByRelPath(lib.id, relPath) as SharedAssetItemRecord] : []);
      for (const item of items) {
        await removeSharedItem(lib.id, item.id).catch(() => {});
      }
      if (isDir) await syncOwnedLibraryFoldersFromDisk(lib);
    }
  } catch (error) {
    console.warn("本地素材删除同步至共享库失败：", error);
  }
}

export async function listLibraryItems(
  libraryId: string,
  query?: string,
  signal?: AbortSignal,
): Promise<SharedAssetItemRecord[]> {
  const session = await getStoredSession();
  if (session) {
    await syncLibraryChanges(libraryId, signal).catch(() => null);
  }
  return listStoredItems(libraryId, query);
}

/**
 * 源设备响应云端 WS relay.upload_request：将本机原件经 ossDirect 直传至 transit/relay/ 后上报 relay-complete。
 */
export async function handleRelayUploadRequest(payload: {
  library_id: string | number;
  item_id: string | number;
  sha256: string;
  request_id: string;
}): Promise<void> {
  const libraryId = String(payload.library_id);
  const sha256 = String(payload.sha256 || "").toLowerCase();
  const origin = await findLocalOriginBySha256(sha256, libraryId) ?? await findLocalOriginBySha256(sha256);
  let filePath = origin?.localOriginPath || "";
  if (!filePath) {
    const casPath = await touchCasBlob(sha256);
    if (casPath) filePath = casPath;
  }
  if (!filePath) return;

  const info = await lstat(filePath).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) return;

  const uploaded = await uploadFileToOss({
    filePath,
    purpose: "relay",
    filename: origin?.filename || `${sha256}.bin`,
    mimeType: origin?.mimeType || "application/octet-stream",
  });
  await fetchCloudJson(`/api/v1/shared-libraries/${encodeURIComponent(libraryId)}/relay-complete`, {
    method: "POST",
    authenticated: true,
    body: {
      request_id: payload.request_id,
      item_id: requirePositiveInt(payload.item_id, "item_id"),
      sha256: uploaded.sha256,
      object_key: uploaded.objectKey,
      size_bytes: uploaded.sizeBytes,
    },
  });
}

/**
 * 透明获取共享素材可用本机文件路径：本机原件 → CAS → LAN 直传 → WAN OSS 中转。
 */
export async function ensureSharedItemLocalFile(
  libraryId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<{ filePath: string; item: SharedAssetItemRecord; via: "local" | "cas" | "lan" | "wan" }> {
  const item = await getStoredItem(itemId);
  if (!item || item.libraryId !== libraryId || item.deleted) {
    throw Object.assign(new Error("共享素材不存在或已移除"), { status: 404 });
  }

  // 1. 优先读取本机原件
  if (item.localOriginPath) {
    const info = await lstat(item.localOriginPath).catch(() => null);
    if (info?.isFile() && !info.isSymbolicLink()) {
      return { filePath: item.localOriginPath, item, via: "local" };
    }
  }

  // 2. 其次读取本地 CAS 缓存
  const casHit = await touchCasBlob(item.sha256);
  if (casHit) {
    if (item.sourceState !== "cached") await markItemSourceState(item.id, "cached");
    return { filePath: casHit, item: { ...item, sourceState: "cached" }, via: "cas" };
  }

  const lib = await getStoredLibrary(libraryId);
  const pinned = Boolean(lib?.pinned);
  const mode = currentSyncModeGetter();
  const targetCasPath = getCasBlobPath(item.sha256);

  // 3. LAN 优先直传（0 OSS 流量）
  if (mode !== "wanOnly" && lanBlobFetcher) {
    const viaLan = await lanBlobFetcher(libraryId, item.sha256, targetCasPath, signal).catch(() => null);
    if (viaLan) {
      await registerCasBlob(item.sha256, viaLan.sizeBytes, pinned);
      await markItemSourceState(item.id, "cached");
      return { filePath: targetCasPath, item: { ...item, sourceState: "cached" }, via: "lan" };
    }
    if (mode === "lanOnly") {
      throw Object.assign(new Error("当前设置为「仅局域网直传」，源设备不在同局域网或不可达"), { status: 503, code: "LAN_UNREACHABLE" });
    }
  }

  // 4. 自动切 WAN：向云端申请 fetch-origin，命中临时池直连 OSS，否则等待源设备中转
  const fetchRes = await fetchCloudJson<{
    state?: string;
    download_url?: string;
    request_id?: string;
  }>(`/api/v1/shared-libraries/${encodeURIComponent(libraryId)}/fetch-origin`, {
    method: "POST",
    authenticated: true,
    body: { item_id: requirePositiveInt(item.id, "item_id"), sha256: item.sha256 },
    signal,
  });

  let downloadUrl = fetchRes.download_url || "";
  if (fetchRes.state === "waiting_source_online") {
    await markItemSourceState(item.id, "waitingSourceOnline");
    throw Object.assign(new Error("源设备当前离线，已登记同步请求，待源设备上线后自动同步"), {
      status: 202,
      code: "WAITING_SOURCE_ONLINE",
    });
  }
  if (!downloadUrl && fetchRes.state === "relaying") {
    await markItemSourceState(item.id, "relaying");
    downloadUrl = await waitForRelayReady(item.id, item.sha256, 45_000, signal);
  }
  if (!downloadUrl) {
    throw Object.assign(new Error("云端未返回共享素材下载地址"), { status: 502 });
  }

  const downloaded = await downloadUrlToFileStream({
    url: downloadUrl,
    targetPath: targetCasPath,
    expectedSha256: item.sha256,
    signal,
  });
  await registerCasBlob(item.sha256, downloaded.sizeBytes, pinned);
  await markItemSourceState(item.id, "cached");
  return { filePath: targetCasPath, item: { ...item, sourceState: "cached" }, via: "wan" };
}

/**
 * 实体拷贝（COPYFILE_EXCL）共享素材至工作区目录，严禁符号链接。
 */
export async function materializeSharedItemToWorkspace(params: {
  cwd: string;
  libraryId: string;
  itemId: string;
  targetDirectory?: string;
  signal?: AbortSignal;
}): Promise<{
  workspacePath: string;
  relativePath: string;
  path: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  via: string;
}> {
  const { filePath, item, via } = await ensureSharedItemLocalFile(params.libraryId, params.itemId, params.signal);
  const rootDir = await realpath(params.cwd);
  const subDir = params.targetDirectory?.trim() || "assets/shared";
  const safeName = basename(item.filename).replace(/[\\/\u0000-\u001f]/g, "_") || "asset.bin";
  const ext = extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  const relCandidate = join(subDir, `${stem}-${randomUUID().slice(0, 8)}${ext}`).replace(/\\/g, "/");
  const destination = await resolveWorkspacePath(rootDir, relCandidate, true);
  protectWorkspaceRoot(rootDir, destination.path);
  await mkdir(resolve(rootDir, subDir), { recursive: true });
  const { sizeBytes } = await copyFileExclusiveNoSymlink(filePath, destination.path);
  const workspacePath = relative(rootDir, destination.path).split(sep).join("/");
  return {
    workspacePath,
    relativePath: workspacePath,
    path: workspacePath,
    filename: item.filename,
    mimeType: item.mimeType,
    sizeBytes,
    sha256: item.sha256,
    via,
  };
}

export async function getSharedItemThumbnailPath(libraryId: string, itemId: string, signal?: AbortSignal): Promise<string | null> {
  const item = await getStoredItem(itemId);
  if (!item || item.libraryId !== libraryId || item.deleted) return null;
  if (item.thumbLocalPath) {
    const info = await lstat(item.thumbLocalPath).catch(() => null);
    if (info?.isFile() && info.size > 0) return item.thumbLocalPath;
  }
  const bySha = getLocalThumbPath(item.sha256);
  const info = await lstat(bySha).catch(() => null);
  if (info?.isFile() && info.size > 0) return bySha;
  const sourceFile = item.localOriginPath || (await touchCasBlob(item.sha256)) || "";
  if (sourceFile) {
    const generated = await generateAssetThumbnail({
      filePath: sourceFile,
      sha256: item.sha256,
      mimeType: item.mimeType,
      signal,
    });
    if (generated) return generated.thumbPath;
  }
  return null;
}

export async function resolveBlobForLanPeer(sha256: string, libraryId?: string | number): Promise<{ filePath: string; mimeType: string } | null> {
  const clean = sha256.trim().toLowerCase();
  const origin = await findLocalOriginBySha256(clean, libraryId !== undefined ? String(libraryId) : undefined)
    ?? await findLocalOriginBySha256(clean);
  if (origin?.localOriginPath) {
    const info = await lstat(origin.localOriginPath).catch(() => null);
    if (info?.isFile() && !info.isSymbolicLink()) {
      return { filePath: origin.localOriginPath, mimeType: origin.mimeType };
    }
  }
  const casPath = await touchCasBlob(clean);
  if (casPath) {
    return { filePath: casPath, mimeType: origin?.mimeType || "application/octet-stream" };
  }
  return null;
}

export { listStoredItems };
