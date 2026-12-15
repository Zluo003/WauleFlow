import { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { constants, copyFile, lstat, mkdir, stat, unlink } from "@wauleflow/file";
import conf from "@/utils/conf";

export type SharedLibraryKind = "private" | "ownedShared" | "mountedShared";
export type SharedLibraryRole = "owner" | "editor" | "viewer";
export type SharedItemSourceState = "local" | "cached" | "remoteOnly" | "relaying" | "waitingSourceOnline";

export type SharedLibraryRecord = {
  id: string;
  kind: SharedLibraryKind;
  name: string;
  ownerUserId: number;
  ownerEmail: string;
  role: SharedLibraryRole;
  folders: string[];
  localFolderPath: string;
  localAssetFolder?: string;
  grantId: string;
  grantVersion: number;
  pinned: boolean;
  lastRevision: number;
  itemCount?: number;
  updatedAt: number;
};

export type SharedAssetItemRecord = {
  id: string;
  libraryId: string;
  relPath: string;
  filename: string;
  displayName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  headTailHash: string;
  thumbKey: string;
  thumbLocalPath: string;
  localOriginPath: string;
  sourceDeviceId: string;
  createdByUserId: number;
  sourceState: SharedItemSourceState;
  deleted: boolean;
  revision: number;
  updatedAt: number;
};

export type InboxItemRecord = {
  id: string;
  remoteId: string;
  senderUserId: number;
  senderEmail: string;
  senderDeviceId: string;
  senderDeviceName: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  channel: "lan" | "wan";
  objectKey: string;
  localPath: string;
  status: "pending" | "accepted" | "rejected";
  createdAt: number;
};

export type CacheStats = {
  usedBytes: number;
  maxBytes: number;
  blobCount: number;
  pinnedBytes: number;
  evictableBytes: number;
};

const defaultCacheQuotaBytes = 5 * 1024 * 1024 * 1024; // 5 GB
let db: Database | null = null;
let initializedRoot = "";

export function getSharedAssetsRoot(): string {
  return join(dirname(conf.path), "sharedAssets");
}

export function getCasBlobsDir(): string {
  return join(getSharedAssetsRoot(), "cas", "blobs");
}

export function getThumbsDir(): string {
  return join(getSharedAssetsRoot(), "thumbs");
}

export function getInboxDir(): string {
  return join(getSharedAssetsRoot(), "inbox");
}

export function getCasBlobPath(sha256: string): string {
  const clean = sha256.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(clean)) {
    throw Object.assign(new Error("无效的 CAS SHA-256 哈希"), { status: 400 });
  }
  return join(getCasBlobsDir(), clean.slice(0, 2), clean);
}

export async function getSharedAssetsDb(): Promise<Database> {
  const root = getSharedAssetsRoot();
  if (db && initializedRoot === root) return db;
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(getCasBlobsDir(), { recursive: true, mode: 0o700 });
  await mkdir(getThumbsDir(), { recursive: true, mode: 0o700 });
  await mkdir(getInboxDir(), { recursive: true, mode: 0o700 });

  const instance = new Database(join(root, "index.db"), { create: true });
  instance.exec("PRAGMA journal_mode = WAL;");
  instance.exec("PRAGMA synchronous = NORMAL;");
  instance.exec("PRAGMA foreign_keys = ON;");
  instance.exec(`
    CREATE TABLE IF NOT EXISTS libraries (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      owner_user_id INTEGER NOT NULL DEFAULT 0,
      owner_email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'viewer',
      folders_json TEXT NOT NULL DEFAULT '[]',
      local_folder_path TEXT NOT NULL DEFAULT '',
      grant_id TEXT NOT NULL DEFAULT '',
      grant_version INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0,
      last_revision INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      library_id TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      filename TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL,
      head_tail_hash TEXT NOT NULL DEFAULT '',
      thumb_key TEXT NOT NULL DEFAULT '',
      thumb_local_path TEXT NOT NULL DEFAULT '',
      local_origin_path TEXT NOT NULL DEFAULT '',
      source_device_id TEXT NOT NULL DEFAULT '',
      created_by_user_id INTEGER NOT NULL DEFAULT 0,
      source_state TEXT NOT NULL DEFAULT 'remoteOnly',
      deleted INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_items_library ON items(library_id, deleted);
    CREATE INDEX IF NOT EXISTS idx_items_sha256 ON items(sha256);

    CREATE TABLE IF NOT EXISTS cas_blobs (
      sha256 TEXT PRIMARY KEY,
      size_bytes INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      last_access_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      ref_count INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_cas_lru ON cas_blobs(pinned, last_access_at);

    CREATE TABLE IF NOT EXISTS inbox_items (
      id TEXT PRIMARY KEY,
      remote_id TEXT NOT NULL DEFAULT '',
      sender_user_id INTEGER NOT NULL DEFAULT 0,
      sender_email TEXT NOT NULL DEFAULT '',
      sender_device_id TEXT NOT NULL DEFAULT '',
      sender_device_name TEXT NOT NULL DEFAULT '',
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT 'wan',
      object_key TEXT NOT NULL DEFAULT '',
      local_path TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_created ON inbox_items(created_at DESC);
  `);

  ensureTableColumn(instance, "libraries", "role", "TEXT NOT NULL DEFAULT 'viewer'");
  ensureTableColumn(instance, "libraries", "folders_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureTableColumn(instance, "items", "display_name", "TEXT NOT NULL DEFAULT ''");
  ensureTableColumn(instance, "items", "source_device_id", "TEXT NOT NULL DEFAULT ''");
  ensureTableColumn(instance, "items", "created_by_user_id", "INTEGER NOT NULL DEFAULT 0");

  db = instance;
  initializedRoot = root;
  return instance;
}

function ensureTableColumn(conn: Database, table: string, column: string, definition: string) {
  const cols = conn.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some(c => c.name === column)) {
    conn.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function parseFoldersJson(raw: unknown): string[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

export function getCacheQuotaBytes(): number {
  const configured = conf.get("settings", {}).sharedAssetsCacheMaxBytes;
  if (typeof configured === "number" && Number.isFinite(configured) && configured >= 256 * 1024 * 1024) {
    return Math.floor(configured);
  }
  return defaultCacheQuotaBytes;
}

function rowToLibrary(row: Record<string, unknown>): SharedLibraryRecord {
  const itemCount = row.item_count !== undefined && row.item_count !== null ? Number(row.item_count) : undefined;
  const kind = (row.kind as SharedLibraryKind) || "mountedShared";
  const rawRole = String(row.role ?? "");
  const role: SharedLibraryRole = kind === "ownedShared" || rawRole === "owner"
    ? "owner"
    : rawRole === "editor"
      ? "editor"
      : "viewer";
  return {
    id: String(row.id),
    kind,
    name: String(row.name),
    ownerUserId: Number(row.owner_user_id ?? 0),
    ownerEmail: String(row.owner_email ?? ""),
    role,
    folders: parseFoldersJson(row.folders_json),
    localFolderPath: String(row.local_folder_path ?? ""),
    grantId: String(row.grant_id ?? ""),
    grantVersion: Number(row.grant_version ?? 0),
    pinned: Boolean(row.pinned),
    lastRevision: Number(row.last_revision ?? 0),
    ...(itemCount !== undefined && Number.isFinite(itemCount) ? { itemCount } : {}),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function rowToItem(row: Record<string, unknown>): SharedAssetItemRecord {
  return {
    id: String(row.id),
    libraryId: String(row.library_id),
    relPath: String(row.rel_path),
    filename: String(row.filename),
    displayName: String(row.display_name ?? ""),
    mimeType: String(row.mime_type || "application/octet-stream"),
    sizeBytes: Number(row.size_bytes ?? 0),
    sha256: String(row.sha256),
    headTailHash: String(row.head_tail_hash ?? ""),
    thumbKey: String(row.thumb_key ?? ""),
    thumbLocalPath: String(row.thumb_local_path ?? ""),
    localOriginPath: String(row.local_origin_path ?? ""),
    sourceDeviceId: String(row.source_device_id ?? ""),
    createdByUserId: Number(row.created_by_user_id ?? 0),
    sourceState: (row.source_state as SharedItemSourceState) || "remoteOnly",
    deleted: Boolean(row.deleted),
    revision: Number(row.revision ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function rowToInbox(row: Record<string, unknown>): InboxItemRecord {
  return {
    id: String(row.id),
    remoteId: String(row.remote_id ?? ""),
    senderUserId: Number(row.sender_user_id ?? 0),
    senderEmail: String(row.sender_email ?? ""),
    senderDeviceId: String(row.sender_device_id ?? ""),
    senderDeviceName: String(row.sender_device_name ?? ""),
    filename: String(row.filename),
    mimeType: String(row.mime_type || "application/octet-stream"),
    sizeBytes: Number(row.size_bytes ?? 0),
    sha256: String(row.sha256 ?? ""),
    channel: row.channel === "lan" ? "lan" : "wan",
    objectKey: String(row.object_key ?? ""),
    localPath: String(row.local_path ?? ""),
    status: (row.status as InboxItemRecord["status"]) || "pending",
    createdAt: Number(row.created_at ?? 0),
  };
}

export async function upsertLibrary(library: SharedLibraryRecord): Promise<void> {
  const conn = await getSharedAssetsDb();
  const foldersJson = JSON.stringify(Array.isArray(library.folders) ? library.folders : []);
  conn.query(`
    INSERT INTO libraries (id, kind, name, owner_user_id, owner_email, role, folders_json, local_folder_path, grant_id, grant_version, pinned, last_revision, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      kind = excluded.kind,
      name = excluded.name,
      owner_user_id = excluded.owner_user_id,
      owner_email = excluded.owner_email,
      role = excluded.role,
      folders_json = excluded.folders_json,
      local_folder_path = CASE WHEN excluded.local_folder_path != '' THEN excluded.local_folder_path ELSE libraries.local_folder_path END,
      grant_id = excluded.grant_id,
      grant_version = excluded.grant_version,
      pinned = excluded.pinned,
      last_revision = MAX(libraries.last_revision, excluded.last_revision),
      updated_at = excluded.updated_at
  `).run(
    library.id, library.kind, library.name, library.ownerUserId, library.ownerEmail,
    library.role, foldersJson,
    library.localFolderPath, library.grantId, library.grantVersion, library.pinned ? 1 : 0,
    library.lastRevision, library.updatedAt,
  );
}

export async function updateStoredLibraryFolders(libraryId: string, folders: string[]): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE libraries SET folders_json = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(folders), Date.now(), libraryId);
}

export async function updateLibraryLocalFolderPath(libraryId: string, nextLocalFolderPath: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  const existing = await getStoredLibrary(libraryId);
  const oldRoot = existing?.localFolderPath || "";
  const now = Date.now();
  conn.query("UPDATE libraries SET local_folder_path = ?, updated_at = ? WHERE id = ?")
    .run(nextLocalFolderPath, now, libraryId);
  if (oldRoot && oldRoot !== nextLocalFolderPath) {
    const rows = conn.query("SELECT id, local_origin_path FROM items WHERE library_id = ? AND local_origin_path != ''")
      .all(libraryId) as { id: string; local_origin_path: string }[];
    const oldPrefix = oldRoot.endsWith("/") ? oldRoot : `${oldRoot}/`;
    for (const row of rows) {
      if (row.local_origin_path.startsWith(oldPrefix)) {
        const suffix = row.local_origin_path.slice(oldPrefix.length);
        const updatedOrigin = join(nextLocalFolderPath, suffix);
        conn.query("UPDATE items SET local_origin_path = ?, updated_at = ? WHERE id = ?")
          .run(updatedOrigin, now, row.id);
      }
    }
  }
}

export async function listStoredLibraries(kind?: SharedLibraryKind): Promise<SharedLibraryRecord[]> {
  const conn = await getSharedAssetsDb();
  const baseSelect = `
    SELECT l.*,
      (SELECT COUNT(*) FROM items i WHERE i.library_id = l.id AND i.deleted = 0) AS item_count
    FROM libraries l
  `;
  const rows = kind
    ? conn.query(`${baseSelect} WHERE l.kind = ? ORDER BY l.updated_at DESC`).all(kind) as Record<string, unknown>[]
    : conn.query(`${baseSelect} ORDER BY l.updated_at DESC`).all() as Record<string, unknown>[];
  return rows.map(rowToLibrary);
}

export async function getLibraryItemSyncSummary(libraryId: string): Promise<{ count: number; maxRevision: number }> {
  const conn = await getSharedAssetsDb();
  const row = conn.query(`
    SELECT COUNT(*) AS cnt, COALESCE(MAX(revision), 0) AS max_rev
    FROM items
    WHERE library_id = ?
  `).get(libraryId) as { cnt?: number; max_rev?: number } | null;
  return {
    count: Number(row?.cnt ?? 0),
    maxRevision: Number(row?.max_rev ?? 0),
  };
}

export async function setLibraryRevision(libraryId: string, revision: number): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE libraries SET last_revision = ?, updated_at = ? WHERE id = ?")
    .run(revision, Date.now(), libraryId);
}

/**
 * 仅移除本地共享库的目录与条目索引元数据（不触碰任何 cas_blobs、磁盘缓存文件、本机原件或工作区落盘文件）。
 */
export async function removeStoredLibraryMeta(libraryId: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("DELETE FROM items WHERE library_id = ?").run(libraryId);
  conn.query("DELETE FROM libraries WHERE id = ?").run(libraryId);
}

export async function getStoredLibrary(id: string): Promise<SharedLibraryRecord | null> {
  const conn = await getSharedAssetsDb();
  const row = conn.query("SELECT * FROM libraries WHERE id = ?").get(id) as Record<string, unknown> | null;
  return row ? rowToLibrary(row) : null;
}

export async function setLibraryPinned(id: string, pinned: boolean): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE libraries SET pinned = ?, updated_at = ? WHERE id = ?").run(pinned ? 1 : 0, Date.now(), id);
  // 同步更新该库关联的 CAS blob pin 标记
  const items = conn.query("SELECT DISTINCT sha256 FROM items WHERE library_id = ? AND deleted = 0").all(id) as { sha256: string }[];
  for (const { sha256 } of items) {
    await refreshCasPinState(sha256);
  }
}

export async function upsertItem(item: SharedAssetItemRecord): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query(`
    INSERT INTO items (id, library_id, rel_path, filename, display_name, mime_type, size_bytes, sha256, head_tail_hash, thumb_key, thumb_local_path, local_origin_path, source_device_id, created_by_user_id, source_state, deleted, revision, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      rel_path = excluded.rel_path,
      filename = excluded.filename,
      display_name = excluded.display_name,
      mime_type = excluded.mime_type,
      size_bytes = excluded.size_bytes,
      sha256 = excluded.sha256,
      head_tail_hash = CASE WHEN excluded.head_tail_hash != '' THEN excluded.head_tail_hash ELSE items.head_tail_hash END,
      thumb_key = CASE WHEN excluded.thumb_key != '' THEN excluded.thumb_key ELSE items.thumb_key END,
      thumb_local_path = CASE WHEN excluded.thumb_local_path != '' THEN excluded.thumb_local_path ELSE items.thumb_local_path END,
      local_origin_path = CASE WHEN excluded.local_origin_path != '' THEN excluded.local_origin_path ELSE items.local_origin_path END,
      source_device_id = CASE WHEN excluded.source_device_id != '' THEN excluded.source_device_id ELSE items.source_device_id END,
      created_by_user_id = CASE WHEN excluded.created_by_user_id > 0 THEN excluded.created_by_user_id ELSE items.created_by_user_id END,
      source_state = excluded.source_state,
      deleted = excluded.deleted,
      revision = MAX(items.revision, excluded.revision),
      updated_at = excluded.updated_at
  `).run(
    item.id, item.libraryId, item.relPath, item.filename, item.displayName, item.mimeType, item.sizeBytes,
    item.sha256, item.headTailHash, item.thumbKey, item.thumbLocalPath, item.localOriginPath,
    item.sourceDeviceId, item.createdByUserId,
    item.sourceState, item.deleted ? 1 : 0, item.revision, item.updatedAt,
  );
}

export async function listStoredItems(libraryId: string, query?: string): Promise<SharedAssetItemRecord[]> {
  const conn = await getSharedAssetsDb();
  const q = query?.trim().toLowerCase();
  const rows = q
    ? conn.query("SELECT * FROM items WHERE library_id = ? AND deleted = 0 AND (lower(filename) LIKE ? OR lower(display_name) LIKE ? OR lower(rel_path) LIKE ?) ORDER BY updated_at DESC")
      .all(libraryId, `%${q}%`, `%${q}%`, `%${q}%`) as Record<string, unknown>[]
    : conn.query("SELECT * FROM items WHERE library_id = ? AND deleted = 0 ORDER BY updated_at DESC")
      .all(libraryId) as Record<string, unknown>[];
  return rows.map(rowToItem);
}

export async function getStoredItem(itemId: string): Promise<SharedAssetItemRecord | null> {
  const conn = await getSharedAssetsDb();
  const row = conn.query("SELECT * FROM items WHERE id = ?").get(itemId) as Record<string, unknown> | null;
  return row ? rowToItem(row) : null;
}

export async function findStoredItemByRelPath(libraryId: string, relPath: string): Promise<SharedAssetItemRecord | null> {
  const conn = await getSharedAssetsDb();
  const normalized = relPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const row = conn.query("SELECT * FROM items WHERE library_id = ? AND rel_path = ? AND deleted = 0 ORDER BY revision DESC LIMIT 1")
    .get(libraryId, normalized) as Record<string, unknown> | null;
  return row ? rowToItem(row) : null;
}

export async function listStoredItemsUnderPrefix(libraryId: string, folderPrefix: string): Promise<SharedAssetItemRecord[]> {
  const conn = await getSharedAssetsDb();
  const clean = folderPrefix.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!clean) return listStoredItems(libraryId);
  const rows = conn.query("SELECT * FROM items WHERE library_id = ? AND deleted = 0 AND (rel_path = ? OR rel_path LIKE ?)")
    .all(libraryId, clean, `${clean}/%`) as Record<string, unknown>[];
  return rows.map(rowToItem);
}

export async function listDeletedItemsWithLocalOrigin(libraryId: string): Promise<SharedAssetItemRecord[]> {
  const conn = await getSharedAssetsDb();
  const rows = conn.query("SELECT * FROM items WHERE library_id = ? AND deleted = 1 AND local_origin_path != ''")
    .all(libraryId) as Record<string, unknown>[];
  return rows.map(rowToItem);
}

export async function clearItemLocalOriginPath(itemId: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE items SET local_origin_path = '', updated_at = ? WHERE id = ?").run(Date.now(), itemId);
}

export async function updateItemLocalOriginPath(itemId: string, localOriginPath: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE items SET local_origin_path = ?, source_state = 'local', updated_at = ? WHERE id = ?")
    .run(localOriginPath, Date.now(), itemId);
}

export async function findLocalOriginBySha256(sha256: string, libraryId?: string): Promise<SharedAssetItemRecord | null> {
  const conn = await getSharedAssetsDb();
  const clean = sha256.trim().toLowerCase();
  const row = libraryId
    ? conn.query("SELECT * FROM items WHERE sha256 = ? AND library_id = ? AND deleted = 0 AND local_origin_path != '' LIMIT 1")
      .get(clean, libraryId) as Record<string, unknown> | null
    : conn.query("SELECT * FROM items WHERE sha256 = ? AND deleted = 0 AND local_origin_path != '' LIMIT 1")
      .get(clean) as Record<string, unknown> | null;
  return row ? rowToItem(row) : null;
}

export async function markItemSourceState(itemId: string, sourceState: SharedItemSourceState): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE items SET source_state = ?, updated_at = ? WHERE id = ?").run(sourceState, Date.now(), itemId);
}

export async function markItemDeleted(itemId: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE items SET deleted = 1, updated_at = ? WHERE id = ?").run(Date.now(), itemId);
}

export async function updateLibraryRevision(libraryId: string, revision: number): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE libraries SET last_revision = MAX(last_revision, ?), updated_at = ? WHERE id = ?")
    .run(revision, Date.now(), libraryId);
}

export async function refreshCasPinState(sha256: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  const clean = sha256.trim().toLowerCase();
  const row = conn.query(`
    SELECT COUNT(*) AS cnt
    FROM items i
    JOIN libraries l ON l.id = i.library_id
    WHERE i.sha256 = ? AND i.deleted = 0 AND l.pinned = 1
  `).get(clean) as { cnt: number } | null;
  const pinned = (row?.cnt ?? 0) > 0 ? 1 : 0;
  conn.query("UPDATE cas_blobs SET pinned = ? WHERE sha256 = ?").run(pinned, clean);
}

export async function registerCasBlob(sha256: string, sizeBytes: number, pinned = false): Promise<string> {
  const conn = await getSharedAssetsDb();
  const clean = sha256.trim().toLowerCase();
  const now = Date.now();
  conn.query(`
    INSERT INTO cas_blobs (sha256, size_bytes, pinned, last_access_at, created_at, ref_count)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(sha256) DO UPDATE SET
      size_bytes = excluded.size_bytes,
      pinned = MAX(cas_blobs.pinned, excluded.pinned),
      last_access_at = excluded.last_access_at,
      ref_count = cas_blobs.ref_count + 1
  `).run(clean, sizeBytes, pinned ? 1 : 0, now, now);
  await evictCasCacheToQuota();
  return getCasBlobPath(clean);
}

export async function touchCasBlob(sha256: string): Promise<string | null> {
  const clean = sha256.trim().toLowerCase();
  const blobPath = getCasBlobPath(clean);
  const info = await lstat(blobPath).catch(() => null);
  if (!info?.isFile() || info.isSymbolicLink()) return null;
  const conn = await getSharedAssetsDb();
  conn.query("UPDATE cas_blobs SET last_access_at = ? WHERE sha256 = ?").run(Date.now(), clean);
  return blobPath;
}

export async function getCasCacheStats(): Promise<CacheStats> {
  const conn = await getSharedAssetsDb();
  const row = conn.query(`
    SELECT
      COUNT(*) AS blobCount,
      COALESCE(SUM(size_bytes), 0) AS usedBytes,
      COALESCE(SUM(CASE WHEN pinned = 1 THEN size_bytes ELSE 0 END), 0) AS pinnedBytes,
      COALESCE(SUM(CASE WHEN pinned = 0 THEN size_bytes ELSE 0 END), 0) AS evictableBytes
    FROM cas_blobs
  `).get() as { blobCount: number; usedBytes: number; pinnedBytes: number; evictableBytes: number };
  return {
    usedBytes: Number(row?.usedBytes ?? 0),
    maxBytes: getCacheQuotaBytes(),
    blobCount: Number(row?.blobCount ?? 0),
    pinnedBytes: Number(row?.pinnedBytes ?? 0),
    evictableBytes: Number(row?.evictableBytes ?? 0),
  };
}

/**
 * 仅淘汰 cas_blobs 中未 Pin（pinned = 0）的派生下载缓存，绝不删除任何私有库或工作区原件。
 */
export async function evictCasCacheToQuota(targetBytes = getCacheQuotaBytes()): Promise<{ freedBytes: number; removedCount: number }> {
  const conn = await getSharedAssetsDb();
  const stats = await getCasCacheStats();
  if (stats.usedBytes <= targetBytes) return { freedBytes: 0, removedCount: 0 };

  let current = stats.usedBytes;
  let freedBytes = 0;
  let removedCount = 0;
  const candidates = conn.query("SELECT sha256, size_bytes FROM cas_blobs WHERE pinned = 0 ORDER BY last_access_at ASC")
    .all() as { sha256: string; size_bytes: number }[];

  for (const blob of candidates) {
    if (current <= targetBytes) break;
    const blobPath = getCasBlobPath(blob.sha256);
    await unlink(blobPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") console.warn("清理 CAS 缓存文件失败：", blobPath, error);
    });
    conn.query("DELETE FROM cas_blobs WHERE sha256 = ?").run(blob.sha256);
    conn.query("UPDATE items SET source_state = 'remoteOnly' WHERE sha256 = ? AND local_origin_path = '' AND source_state = 'cached'")
      .run(blob.sha256);
    current -= blob.size_bytes;
    freedBytes += blob.size_bytes;
    removedCount++;
  }
  return { freedBytes, removedCount };
}

export async function clearUnpinnedCasCache(): Promise<{ freedBytes: number; removedCount: number; stats: CacheStats }> {
  const result = await evictCasCacheToQuota(0);
  return { ...result, stats: await getCasCacheStats() };
}

export async function copyFileExclusiveNoSymlink(sourcePath: string, destinationPath: string): Promise<{ sizeBytes: number }> {
  const sourceInfo = await lstat(sourcePath);
  if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink()) {
    throw Object.assign(new Error("只能实体拷贝普通源文件，禁止符号链接"), { status: 400 });
  }
  await mkdir(dirname(destinationPath), { recursive: true });
  // 严格遵守非 symlink 实体拷贝红线（COPYFILE_EXCL 防覆盖）
  await copyFile(sourcePath, destinationPath, constants.COPYFILE_EXCL);
  const destInfo = await stat(destinationPath);
  return { sizeBytes: destInfo.size };
}

/**
 * 将本地源文件副本写入 CAS（已存在则直接复用），用于保存协同上传素材供本机与 LAN/WAN 分享，不改动原文件。
 */
export async function storeLocalFileInCas(sourcePath: string, sha256: string, sizeBytes: number, pinned = false): Promise<string> {
  const existing = await touchCasBlob(sha256);
  if (existing) {
    await registerCasBlob(sha256, sizeBytes, pinned);
    return existing;
  }
  const dest = getCasBlobPath(sha256);
  try {
    await copyFileExclusiveNoSymlink(sourcePath, dest);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
  }
  await registerCasBlob(sha256, sizeBytes, pinned);
  return dest;
}

// ==================== 收件箱持久化 ====================

export async function upsertInboxItem(item: InboxItemRecord): Promise<void> {
  const conn = await getSharedAssetsDb();
  conn.query(`
    INSERT INTO inbox_items (id, remote_id, sender_user_id, sender_email, sender_device_id, sender_device_name, filename, mime_type, size_bytes, sha256, channel, object_key, local_path, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      remote_id = CASE WHEN excluded.remote_id != '' THEN excluded.remote_id ELSE inbox_items.remote_id END,
      local_path = CASE WHEN excluded.local_path != '' THEN excluded.local_path ELSE inbox_items.local_path END,
      status = excluded.status
  `).run(
    item.id, item.remoteId, item.senderUserId, item.senderEmail, item.senderDeviceId,
    item.senderDeviceName, item.filename, item.mimeType, item.sizeBytes, item.sha256,
    item.channel, item.objectKey, item.localPath, item.status, item.createdAt,
  );
}

export async function listStoredInboxItems(status?: string): Promise<InboxItemRecord[]> {
  const conn = await getSharedAssetsDb();
  const rows = status && status !== "all"
    ? conn.query("SELECT * FROM inbox_items WHERE status = ? ORDER BY created_at DESC LIMIT 200").all(status) as Record<string, unknown>[]
    : conn.query("SELECT * FROM inbox_items ORDER BY created_at DESC LIMIT 200").all() as Record<string, unknown>[];
  return rows.map(rowToInbox);
}

export async function getStoredInboxItem(id: string): Promise<InboxItemRecord | null> {
  const conn = await getSharedAssetsDb();
  const row = conn.query("SELECT * FROM inbox_items WHERE id = ? OR remote_id = ? LIMIT 1").get(id, id) as Record<string, unknown> | null;
  return row ? rowToInbox(row) : null;
}

export async function updateInboxItemStatus(id: string, status: InboxItemRecord["status"], localPath?: string): Promise<void> {
  const conn = await getSharedAssetsDb();
  if (localPath !== undefined) {
    conn.query("UPDATE inbox_items SET status = ?, local_path = ? WHERE id = ?").run(status, localPath, id);
  } else {
    conn.query("UPDATE inbox_items SET status = ? WHERE id = ?").run(status, id);
  }
}
