import { createHash, randomUUID } from "node:crypto";
import { createReadStream, lstat, mkdir, opendir, readFile, realpath, rename, rm, unlink } from "@wauleflow/file";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import conf from "@/utils/conf";
import { hashWorkspaceFile, isWithin, lockWorkspaceFiles, mkdirWorkspaceDirectory, protectWorkspaceRoot, renameWorkspaceFile, resolveWorkspacePath, writeWorkspaceFile, writeWorkspaceFileStream } from "@/utils/workspace/files";
import { mentionAssetType, type MentionAsset, type MentionQuery } from "@/agent/mentionSources";
import {
  notifyLocalAssetMoved,
  notifyLocalAssetRemoved,
  notifyLocalAssetWritten,
  notifyLocalDirectoryCreated,
} from "@/utils/sharedAssets/syncEngine";

const maxReadableAssetBytes = 100 * 1024 * 1024;

type AssetSearch = { key: string; directory: string; offset: number; touched: number; busy: boolean; iterator: AsyncGenerator<MentionAsset>;
  timer: ReturnType<typeof setTimeout>; closing?: Promise<void> };
const assetSearches = new Map<string, AssetSearch>();

export function normalizeAssetPath(rawPath: string, allowRoot = false): string {
  const trimmed = rawPath.trim();
  if (allowRoot && (!trimmed || trimmed === "." || trimmed === "./" || trimmed === "/")) return ".";
  if (!trimmed) return "";
  // 保留绝对路径与 Windows 盘符路径原样，交由 resolveWorkspacePath 拒绝越界输入。
  if (isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[a-zA-Z]:/.test(trimmed)) {
    return trimmed;
  }
  let normalized = trimmed.replaceAll("\\", "/").replace(/\/{2,}/g, "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  while (normalized.endsWith("/") && normalized.length > 1) normalized = normalized.slice(0, -1);
  if (!normalized || normalized === ".") return allowRoot ? "." : trimmed;
  return normalized;
}

function wrapAssetFsError(error: unknown, context: {
  notFound?: string;
  exists?: string;
  notDir?: string;
  isDir?: string;
  denied?: string;
  displayPath: string;
}): never {
  const err = error as NodeJS.ErrnoException & { status?: number };
  const code = err?.code;
  if (code === "ENOENT") {
    throw Object.assign(new Error(context.notFound ?? `素材不存在：${context.displayPath}`), { status: 404, code: "ENOENT" });
  }
  if (code === "EEXIST") {
    throw Object.assign(new Error(context.exists ?? `目标路径已存在同名文件或目录：${context.displayPath}`), { status: 409, code: "EEXIST" });
  }
  if (code === "ENOTDIR") {
    throw Object.assign(new Error(context.notDir ?? `路径的父级不是文件夹或目标不是目录：${context.displayPath}`), { status: 400, code: "ENOTDIR" });
  }
  if (code === "EISDIR") {
    throw Object.assign(new Error(context.isDir ?? `目标是文件夹，不是普通文件：${context.displayPath}`), { status: 400, code: "EISDIR" });
  }
  if (code === "EACCES" || code === "EPERM") {
    throw Object.assign(new Error(context.denied ?? `无权限访问路径：${context.displayPath}`), { status: 403, code });
  }
  throw error;
}

export async function getAssetsDirectory() {
  const directory = join(dirname(conf.path), "assets");
  try { return await realpath(directory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(directory, { recursive: true });
    return realpath(directory);
  }
}

async function resolveAssetPath(path: string, allowMissingParents = false) {
  const root = await getAssetsDirectory();
  const normalized = normalizeAssetPath(path);
  const resolved = await resolveWorkspacePath(root, normalized, allowMissingParents);
  protectWorkspaceRoot(resolved.directory, resolved.path);
  return { ...resolved, normalized };
}

async function ensureParentDirectories(root: string, relativePath: string, displayPath: string) {
  const candidate = await resolveWorkspacePath(root, relativePath, true);
  protectWorkspaceRoot(root, candidate.path);
  const parent = dirname(candidate.path);
  if (parent !== root) {
    try {
      await mkdir(parent, { recursive: true });
    } catch (error) {
      wrapAssetFsError(error, {
        exists: `父路径不是文件夹：${displayPath}`,
        notDir: `父路径不是文件夹：${displayPath}`,
        displayPath,
      });
    }
  }
  const verified = await resolveWorkspacePath(root, relativePath, false);
  protectWorkspaceRoot(root, verified.path);
  return verified;
}

async function statAssetFile(path: string, displayPath: string, isDirMessage: string) {
  let info;
  try { info = await lstat(path); }
  catch (error) {
    wrapAssetFsError(error, { notFound: `素材不存在：${displayPath}`, displayPath });
  }
  if (!info.isFile()) {
    throw Object.assign(new Error(isDirMessage), { status: 400, code: info.isDirectory() ? "EISDIR" : undefined });
  }
  return info;
}

export async function readAssetMeta(path: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const normalized = normalizeAssetPath(path);
  let resolved;
  try { resolved = await resolveAssetPath(normalized); }
  catch (error) { wrapAssetFsError(error, { notFound: `素材不存在：${normalized}`, displayPath: normalized }); }
  const info = await statAssetFile(resolved.path, normalized, "只能读取普通素材文件，不能直接读取文件夹（请使用 list 查看目录内容）");
  const revision = await hashWorkspaceFile(resolved.path, signal);
  return {
    path: relative(resolved.directory, resolved.path).split(sep).join("/"),
    size: info.size,
    revision,
  };
}

export async function readAssetFile(path: string, signal?: AbortSignal, maxBytes = maxReadableAssetBytes) {
  signal?.throwIfAborted();
  const normalized = normalizeAssetPath(path);
  let resolved;
  try { resolved = await resolveAssetPath(normalized); }
  catch (error) { wrapAssetFsError(error, { notFound: `素材不存在：${normalized}`, displayPath: normalized }); }
  const info = await statAssetFile(resolved.path, normalized, "只能读取普通素材文件，不能直接读取文件夹（请使用 list 查看目录内容）");
  if (maxBytes !== undefined && info.size > maxBytes) {
    throw Object.assign(new Error(`素材文件超过 ${Math.floor(maxBytes / (1024 * 1024))} MB 读取上限，请先 import 到工作区后按需处理`), { status: 400 });
  }
  const content = await readFile(resolved.path, { signal });
  if (maxBytes !== undefined && content.byteLength > maxBytes) {
    throw Object.assign(new Error(`素材文件超过 ${Math.floor(maxBytes / (1024 * 1024))} MB 读取上限，请先 import 到工作区后按需处理`), { status: 400 });
  }
  return {
    path: relative(resolved.directory, resolved.path).split(sep).join("/"),
    content,
    revision: createHash("sha256").update(content).digest("hex"),
  };
}

export async function writeAssetFile(path: string, content: string | Uint8Array, revision?: string) {
  const normalized = normalizeAssetPath(path);
  const expectedRevision = revision?.trim().toLowerCase();
  let target;
  try { target = await resolveAssetPath(normalized, expectedRevision === undefined); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: expectedRevision !== undefined ? `要更新的素材不存在：${normalized}（如需新建请使用 create）` : `父路径无效：${normalized}`,
      displayPath: normalized,
    });
  }
  const release = lockWorkspaceFiles([target.path]);
  let result: { path: string; revision: string };
  let finalPath = target.path;
  try {
    if (expectedRevision !== undefined) {
      await statAssetFile(target.path, normalized, "只能更新普通素材文件，不能覆盖文件夹");
      const current = await hashWorkspaceFile(target.path);
      if (current !== expectedRevision) {
        throw Object.assign(new Error("素材已被修改，请重新 read 获取最新 revision 后再更新"), { status: 409, code: "ESTALE" });
      }
      await writeWorkspaceFile(target.path, content, false);
    } else {
      const verified = await ensureParentDirectories(target.directory, normalized, normalized);
      finalPath = verified.path;
      try {
        await writeWorkspaceFile(finalPath, content, true);
      } catch (error) {
        wrapAssetFsError(error, {
          exists: `素材已存在，不能覆盖：${normalized}（如需更新请先 read 获取 revision 再调用 update）`,
          isDir: `目标路径是文件夹，无法写入文件：${normalized}`,
          displayPath: normalized,
        });
      }
    }
    result = {
      path: relative(target.directory, finalPath).split(sep).join("/"),
      revision: createHash("sha256").update(content).digest("hex"),
    };
  } finally { release(); }
  await notifyLocalAssetWritten(finalPath);
  return result;
}

export async function writeAssetFileStream(path: string, source: AsyncIterable<Uint8Array>, revision?: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const normalized = normalizeAssetPath(path);
  const expectedRevision = revision?.trim().toLowerCase();
  let target;
  try { target = await resolveAssetPath(normalized, expectedRevision === undefined); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: expectedRevision !== undefined ? `要更新的素材不存在：${normalized}（如需新建请使用 create）` : `父路径无效：${normalized}`,
      displayPath: normalized,
    });
  }
  const release = lockWorkspaceFiles([target.path]);
  let result: { path: string; revision: string };
  let finalPath = target.path;
  try {
    if (expectedRevision !== undefined) {
      await statAssetFile(target.path, normalized, "只能更新普通素材文件，不能覆盖文件夹");
      const current = await hashWorkspaceFile(target.path, signal);
      if (current !== expectedRevision) {
        throw Object.assign(new Error("素材已被修改，请重新 read 获取最新 revision 后再更新"), { status: 409, code: "ESTALE" });
      }
    } else {
      const verified = await ensureParentDirectories(target.directory, normalized, normalized);
      finalPath = verified.path;
    }
    const hash = createHash("sha256");
    try {
      await writeWorkspaceFileStream(finalPath, source, expectedRevision === undefined, chunk => hash.update(chunk));
    } catch (error) {
      wrapAssetFsError(error, {
        exists: `素材已存在，不能覆盖：${normalized}（如需更新请先 read 获取 revision 再调用 update）`,
        isDir: `目标路径是文件夹，无法写入文件：${normalized}`,
        displayPath: normalized,
      });
    }
    result = {
      path: relative(target.directory, finalPath).split(sep).join("/"),
      revision: hash.digest("hex"),
    };
  } finally { release(); }
  await notifyLocalAssetWritten(finalPath);
  return result;
}

export async function createAssetDirectory(path: string, recursive = false) {
  const normalized = normalizeAssetPath(path);
  let target;
  try { target = await resolveAssetPath(normalized, recursive); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: `父目录不存在，无法创建文件夹：${normalized}`,
      displayPath: normalized,
    });
  }
  if (recursive) {
    const existing = await lstat(target.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      if (existing.isDirectory()) {
        return { path: relative(target.directory, target.path).split(sep).join("/"), existed: true };
      }
      throw Object.assign(new Error(`已存在同名文件，无法创建文件夹：${normalized}`), { status: 409, code: "EEXIST" });
    }
  }
  try {
    await mkdirWorkspaceDirectory(target.path, recursive);
  } catch (error) {
    wrapAssetFsError(error, {
      exists: `已存在同名文件或目录：${normalized}`,
      notDir: `父路径不是文件夹，无法创建目录：${normalized}`,
      displayPath: normalized,
    });
  }
  const verified = recursive ? await resolveAssetPath(normalized, false) : target;
  await notifyLocalDirectoryCreated(verified.path);
  return { path: relative(verified.directory, verified.path).split(sep).join("/"), existed: false };
}

async function isSameCaseInsensitiveEntry(sourcePath: string, destinationPath: string, sourceInfo: Awaited<ReturnType<typeof lstat>>) {
  if (sourcePath === destinationPath || sourcePath.toLowerCase() !== destinationPath.toLowerCase()) return false;
  if (process.platform === "win32") return true;
  if (process.platform !== "darwin") return false;
  const destInfo = await lstat(destinationPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return !!destInfo && destInfo.dev === sourceInfo.dev && destInfo.ino === sourceInfo.ino;
}

export async function moveAsset(path: string, target: string, createParents = false) {
  const normalizedSource = normalizeAssetPath(path);
  const normalizedTarget = normalizeAssetPath(target);
  let source;
  try { source = await resolveAssetPath(normalizedSource); }
  catch (error) { wrapAssetFsError(error, { notFound: `要移动的素材不存在：${normalizedSource}`, displayPath: normalizedSource }); }
  let destination;
  try { destination = await resolveAssetPath(normalizedTarget, createParents); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: `目标父目录不存在：${normalizedTarget}`,
      displayPath: normalizedTarget,
    });
  }
  destination.path = resolve(dirname(destination.path), basename(resolve(destination.directory, normalizedTarget)));
  protectWorkspaceRoot(destination.directory, destination.path);

  let sourceInfo;
  try { sourceInfo = await lstat(source.path); }
  catch (error) { wrapAssetFsError(error, { notFound: `要移动的素材不存在：${normalizedSource}`, displayPath: normalizedSource }); }

  const isDir = sourceInfo.isDirectory();
  if (isDir && relative(source.path, destination.path) !== "" && isWithin(source.path, destination.path)) {
    throw Object.assign(new Error("不能把素材文件夹移动到自身的子目录"), { status: 400 });
  }
  if (source.path === destination.path) {
    const rel = relative(source.directory, source.path).split(sep).join("/");
    return { path: rel, target: rel };
  }

  const release = lockWorkspaceFiles([source.path, destination.path]);
  let finalDestinationPath = destination.path;
  try {
    const currentSourceInfo = await lstat(source.path).catch(error => wrapAssetFsError(error, {
      notFound: `要移动的素材不存在：${normalizedSource}`,
      displayPath: normalizedSource,
    }));
    if (createParents) {
      const verified = await ensureParentDirectories(destination.directory, normalizedTarget, normalizedTarget);
      finalDestinationPath = resolve(dirname(verified.path), basename(resolve(destination.directory, normalizedTarget)));
      protectWorkspaceRoot(destination.directory, finalDestinationPath);
    }
    if (currentSourceInfo.isDirectory()) {
      await closeAssetSearches(source.path);
      await closeAssetSearches(finalDestinationPath);
    }
    if (await isSameCaseInsensitiveEntry(source.path, finalDestinationPath, currentSourceInfo)) {
      await rename(source.path, finalDestinationPath);
    } else {
      try {
        await renameWorkspaceFile(source.path, finalDestinationPath);
      } catch (error) {
        wrapAssetFsError(error, {
          exists: `目标路径已存在同名文件或目录，不能覆盖：${normalizedTarget}`,
          notFound: `要移动的素材或目标父目录不存在：${normalizedSource}`,
          isDir: `目标路径已存在同名文件夹，不能覆盖：${normalizedTarget}`,
          displayPath: normalizedTarget,
        });
      }
    }
  } finally { release(); }
  await notifyLocalAssetMoved(source.path, finalDestinationPath, isDir);
  return {
    path: relative(source.directory, source.path).split(sep).join("/"),
    target: relative(destination.directory, finalDestinationPath).split(sep).join("/"),
  };
}

export async function removeAsset(path: string) {
  const normalized = normalizeAssetPath(path);
  let target;
  try { target = await resolveAssetPath(normalized); }
  catch (error) { wrapAssetFsError(error, { notFound: `要删除的素材不存在：${normalized}`, displayPath: normalized }); }
  const release = lockWorkspaceFiles([target.path]);
  let isDir = false;
  try {
    let info;
    try { info = await lstat(target.path); }
    catch (error) { wrapAssetFsError(error, { notFound: `要删除的素材不存在：${normalized}`, displayPath: normalized }); }
    isDir = info.isDirectory();
    if (isDir) {
      await closeAssetSearches(target.path);
      await rm(target.path, { recursive: true });
    } else if (info.isFile()) {
      await unlink(target.path);
    } else {
      throw Object.assign(new Error("只能删除普通素材文件或文件夹"), { status: 400 });
    }
  } finally { release(); }
  await notifyLocalAssetRemoved(target.path, isDir);
  return { path: relative(target.directory, target.path).split(sep).join("/") };
}

export async function importAssetFile(cwd: string, path: string, target?: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const normalizedSource = normalizeAssetPath(path);
  let source;
  try { source = await resolveAssetPath(normalizedSource); }
  catch (error) { wrapAssetFsError(error, { notFound: `素材不存在：${normalizedSource}`, displayPath: normalizedSource }); }
  await statAssetFile(source.path, normalizedSource, "只能导入普通素材文件，不能导入整个文件夹");
  const sourceRel = relative(source.directory, source.path).split(sep).join("/");

  let directory: string;
  try { directory = await realpath(cwd); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: "当前工作目录不存在，无法导入素材",
      notDir: "当前工作目录无效，无法导入素材",
      displayPath: "工作目录",
    });
  }

  const normalizedTarget = target !== undefined ? normalizeAssetPath(target) : undefined;
  const workspacePath = normalizedTarget ?? `assets/imported/${randomUUID()}${extname(sourceRel)}`;
  let destination;
  try { destination = await resolveWorkspacePath(directory, workspacePath, true); }
  catch (error) {
    wrapAssetFsError(error, {
      notDir: `工作区目标父路径不是文件夹：${workspacePath}`,
      displayPath: workspacePath,
    });
  }
  protectWorkspaceRoot(directory, destination.path);
  const release = lockWorkspaceFiles([destination.path]);
  try {
    signal?.throwIfAborted();
    const checked = await ensureParentDirectories(directory, workspacePath, workspacePath);
    signal?.throwIfAborted();
    const hash = createHash("sha256");
    const stream = createReadStream(source.path, { highWaterMark: 1024 * 1024, signal });
    try {
      await writeWorkspaceFileStream(checked.path, stream, true, chunk => hash.update(chunk));
    } catch (error) {
      wrapAssetFsError(error, {
        exists: `工作区目标路径已存在文件或目录，不能覆盖：${workspacePath}`,
        isDir: `工作区目标路径是文件夹，不能覆盖：${workspacePath}`,
        displayPath: workspacePath,
      });
    } finally {
      stream.destroy();
    }
    return {
      path: sourceRel,
      workspacePath: relative(directory, checked.path).split(sep).join("/"),
      revision: hash.digest("hex"),
    };
  } finally { release(); }
}

function closeAssetSearch(id: string, search: AssetSearch) {
  if (assetSearches.get(id) === search) assetSearches.delete(id);
  clearTimeout(search.timer);
  return search.closing ??= search.iterator.return(undefined).then(() => {});
}

async function closeAssetSearches(path: string) {
  await Promise.all([...assetSearches].filter(([, search]) => isWithin(path, search.directory) || isWithin(search.directory, path))
    .map(([id, search]) => closeAssetSearch(id, search)));
}

async function* walkAssets(directory: string, basePath: string, recursive: boolean, depth = 0): AsyncGenerator<MentionAsset> {
  if (depth > 64) return;
  let resolved;
  try {
    resolved = await resolveWorkspacePath(directory, basePath || ".");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (depth > 0 && (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM")) return;
    throw error;
  }
  let entries;
  try {
    entries = await opendir(resolved.path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (depth > 0 && (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM")) return;
    throw error;
  }
  for await (const entry of entries) {
    if (!entry.isFile() && !entry.isDirectory()) continue;
    const relativePath = basePath ? `${basePath}/${entry.name}` : entry.name;
    yield { name: entry.name, path: relativePath, type: entry.isDirectory() ? "directory" : "file",
      ...(entry.isFile() ? { dataType: mentionAssetType(entry.name)?.dataType } : {}) };
    if (recursive && entry.isDirectory()) yield* walkAssets(directory, relativePath, true, depth + 1);
  }
}

export async function queryAssets(options: MentionQuery & { path?: string }) {
  options.signal?.throwIfAborted();
  const directory = await getAssetsDirectory();
  const normalizedPath = normalizeAssetPath(options.path ?? "", true);
  let resolved;
  try { resolved = await resolveWorkspacePath(directory, normalizedPath); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: `素材目录不存在：${normalizedPath}`,
      notDir: `路径的父级不是目录：${normalizedPath}`,
      displayPath: normalizedPath,
    });
  }
  let dirInfo;
  try { dirInfo = await lstat(resolved.path); }
  catch (error) {
    wrapAssetFsError(error, {
      notFound: `素材目录不存在：${normalizedPath}`,
      displayPath: normalizedPath,
    });
  }
  if (!dirInfo.isDirectory()) {
    throw Object.assign(new Error(`路径是文件而非目录，无法列出：${normalizedPath}（请使用 read 读取该文件）`), { status: 400, code: "ENOTDIR" });
  }

  // ACT: 只读分页不再抢占排他写锁，避免并发 list/read 互撞 409；目录移动/删除仍通过 closeAssetSearches 使活跃游标失效。
  const basePath = normalizedPath === "." ? "" : normalizedPath;
  const query = options.query?.trim().toLocaleLowerCase() ?? "";
  const key = JSON.stringify([directory, normalizedPath, query]);
  for (const [id, search] of assetSearches) {
    if (!search.busy && Date.now() - search.touched > 60000) await closeAssetSearch(id, search);
  }
  let id: string;
  if (options.cursor) {
    const cursor = options.cursor.split(":");
    id = cursor[0]!;
    const search = assetSearches.get(id);
    if (!search || search.key !== key || String(search.offset) !== cursor[1]) {
      throw Object.assign(new Error("分页已失效，请省略 cursor 重新从第一页搜索"), { status: 409 });
    }
  } else {
    id = randomUUID();
    const iterator = walkAssets(directory, basePath, !!query);
    const timer = setTimeout(() => {
      const search = assetSearches.get(id);
      if (search && !search.busy) void closeAssetSearch(id, search).catch(error => console.warn("素材分页游标关闭失败", error));
    }, 60000);
    timer.unref();
    assetSearches.set(id, { key, directory: resolved.path, offset: 0, touched: Date.now(), busy: false, iterator, timer });
    while (assetSearches.size > 4) {
      const candidate = [...assetSearches.entries()].find(([entryId, entry]) => entryId !== id && !entry.busy);
      if (!candidate) break;
      await closeAssetSearch(candidate[0], candidate[1]);
    }
  }
  const search = assetSearches.get(id);
  if (!search) throw Object.assign(new Error("分页已失效，请省略 cursor 重新从第一页搜索"), { status: 409 });
  if (search.busy) throw Object.assign(new Error("上一页仍在读取，请稍后重试"), { status: 409 });
  search.busy = true;
  const items: MentionAsset[] = [];
  const limit = Math.max(1, Math.min(50, options.limit ?? 20));
  let done = false;
  try {
    for (let scanned = 0; scanned < 2000 && items.length < limit; scanned++) {
      options.signal?.throwIfAborted();
      const next = await search.iterator.next();
      if (assetSearches.get(id) !== search) throw Object.assign(new Error("分页已失效，请省略 cursor 重新从第一页搜索"), { status: 409 });
      if (next.done) { done = true; break; }
      search.offset++;
      const item = next.value;
      if (!query || (item.type === "file" && `${item.name} ${item.path}`.toLocaleLowerCase().includes(query))) items.push(item);
    }
    search.touched = Date.now();
    search.timer.refresh();
    if (done) await closeAssetSearch(id, search);
    return { items, ...(!done ? { nextCursor: `${id}:${search.offset}` } : {}) };
  } catch (error) {
    try { await closeAssetSearch(id, search); }
    catch (closeError) { throw new AggregateError([error, closeError], "素材查询及游标关闭失败"); }
    throw error;
  } finally { search.busy = false; }
}
