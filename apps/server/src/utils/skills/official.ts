import { createHash } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "@wauleflow/file";
import { z } from "zod";
import conf from "@/utils/conf";
import { getCloudApiBaseUrl } from "@/utils/auth";
import { decodeText, recordInstalledAt, skillPath, skillZip } from "@/utils/plugins/install";
import * as skillFile from "@/utils/skills/files";
import { isWithin, lockWorkspaceFiles } from "@/utils/workspace/files";
import { notifyMcpResourcesChanged } from "@/utils/mcp/runtime";

export type OfficialSkillRecord = {
  slug: string;
  displayName: string;
  category: string;
  installedVersion: string;
  baseHash: string;
  installedAt: number;
  updatedAt: number;
  skippedVersion?: string;
};

export type OfficialSkillUpdateStatus =
  | "not_installed"
  | "up_to_date"
  | "update_available"
  | "modified_up_to_date"
  | "modified_update_available";

export type OfficialSkillLocalStatus = Exclude<OfficialSkillUpdateStatus, "not_installed">;

export type OfficialSkillListItem = {
  id: number;
  slug: string;
  displayName: string;
  description: string;
  category: string;
  version: string;
  changelog: string;
  recommended: boolean;
  sortOrder: number;
  packageSize: number;
  contentSha256: string;
  fileCount: number;
  updatedAt: string;
  installed: boolean;
  enabled: boolean;
  installedVersion?: string;
  locallyModified: boolean;
  hasUpdate: boolean;
  updateStatus: OfficialSkillUpdateStatus;
};

export type LocalSkillOfficialInfo = {
  slug: string;
  installedVersion: string;
  remoteVersion?: string;
  changelog?: string;
  locallyModified: boolean;
  hasUpdate: boolean;
  updateStatus: OfficialSkillLocalStatus;
};

export type OfficialSkillInstallMode = "install" | "update" | "overwrite" | "copy";

export type OfficialSkillFileChange = {
  path: string;
  status: "added" | "removed" | "modified" | "unchanged";
};

export type OfficialSkillDiffResult = {
  slug: string;
  localVersion: string;
  remoteVersion: string;
  changelog: string;
  localSkillMd: string;
  remoteSkillMd: string;
  fileChanges: OfficialSkillFileChange[];
};

const remoteOfficialSkillSchema = z.object({
  id: z.coerce.number().int().nonnegative(),
  slug: z.string().trim().min(1).max(128),
  display_name: z.string().default(""),
  description: z.string().default(""),
  category: z.string().default(""),
  version: z.string().default("1.0.0"),
  changelog: z.string().default(""),
  recommended: z.boolean().default(false),
  sort_order: z.coerce.number().int().default(0),
  package_size: z.coerce.number().int().nonnegative().default(0),
  content_sha256: z.string().trim().regex(/^[a-fA-F0-9]{64}$/),
  file_count: z.coerce.number().int().nonnegative().default(1),
  updated_at: z.string().default(""),
});

type RemoteOfficialSkill = z.infer<typeof remoteOfficialSkillSchema>;

type LocalSkillEntry = {
  name: string;
  filePath: string;
  baseDir: string;
  isDirectorySkill: boolean;
  builtin: boolean;
  hash: string;
};

const listTimeoutMs = 15_000;
const downloadTimeoutMs = 30_000;
const remoteCacheTtlMs = 5 * 60 * 1000;
const startupDelayMs = 5_000;
const autoUpdateIntervalMs = 30 * 60 * 1000;
const maxSkillFiles = 2000;
const slugPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

let cachedRemoteSkills: RemoteOfficialSkill[] | null = null;
let lastCheckedAt = 0;
let activeCheckPromise: Promise<{ items: OfficialSkillListItem[]; autoUpdated: string[]; checkedAt: number; remoteError?: string }> | null = null;
let autoUpdaterStarted = false;

function httpError(message: string, status: number, code?: string): Error {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

function normalizeRelPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
}

export function isExcludedSkillHashPath(rawPath: string): boolean {
  const relPath = normalizeRelPath(rawPath);
  if (!relPath) return true;
  const segments = relPath.split("/");
  return segments.some(segment => !segment || segment === "__MACOSX" || segment === ".DS_Store" || segment.startsWith(".wauleflow"));
}

function compareUtf8Path(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

/**
 * 与网关 Go 端 100% 字节级一致的确定性内容指纹：
 * - 排除 __MACOSX/、.DS_Store 与所有 .wauleflow* 隐藏元文件
 * - 按相对路径 UTF-8 字节字典序升序排序
 * - 依次写入 relPath + \0 + byteLength + \0 + fileBytes + \0
 */
export function computeSkillFilesHash(files: ReadonlyMap<string, Uint8Array>): string {
  const hash = createHash("sha256");
  const zero = Buffer.from([0]);
  const entries = [...files.entries()]
    .map(([path, bytes]) => [normalizeRelPath(path), bytes] as const)
    .filter(([path]) => !isExcludedSkillHashPath(path))
    .sort(([left], [right]) => compareUtf8Path(left, right));
  for (const [relPath, bytes] of entries) {
    hash.update(Buffer.from(relPath, "utf8"));
    hash.update(zero);
    hash.update(Buffer.from(String(bytes.byteLength), "utf8"));
    hash.update(zero);
    hash.update(bytes);
    hash.update(zero);
  }
  return hash.digest("hex");
}

async function readSkillDirectoryFiles(skillDir: string, signal?: AbortSignal): Promise<Map<string, Uint8Array>> {
  const rootInfo = await lstat(skillDir);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw httpError("技能目录必须是非符号链接的普通目录", 403);
  }
  const actualRoot = await realpath(skillDir);
  const files = new Map<string, Uint8Array>();
  let totalBytes = 0;

  async function walk(currentDir: string, prefix: string) {
    signal?.throwIfAborted();
    for (const entry of await readdir(currentDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (isExcludedSkillHashPath(relPath)) continue;
      const entryPath = resolve(currentDir, entry.name);
      const actualPath = await realpath(entryPath);
      if (!isWithin(actualRoot, actualPath)) continue;
      if (entry.isDirectory()) {
        await walk(actualPath, relPath);
      } else if (entry.isFile()) {
        if (files.size >= maxSkillFiles) throw httpError("技能文件数量超过上限", 413);
        const info = await lstat(actualPath);
        if (info.isSymbolicLink() || !info.isFile()) continue;
        totalBytes += info.size;
        if (totalBytes > skillFile.maxBytes) throw httpError("技能总大小不能超过 20 MB", 413);
        files.set(relPath, new Uint8Array(await readFile(actualPath, { signal })));
      }
    }
  }

  await walk(actualRoot, "");
  return files;
}

export async function computeSkillContentHash(skillDir: string, signal?: AbortSignal): Promise<string> {
  return computeSkillFilesHash(await readSkillDirectoryFiles(skillDir, signal));
}

export function unpackOfficialSkillZip(zipBytes: Uint8Array): { hash: string; files: Map<string, Uint8Array>; skillMd: string } {
  const rawFiles = skillZip(zipBytes);
  const filteredEntries = [...rawFiles.entries()]
    .map(([path, bytes]) => [normalizeRelPath(path), bytes] as const)
    .filter(([path]) => !isExcludedSkillHashPath(path));
  const manifests = filteredEntries.filter(([path]) => path.toLowerCase() === "skill.md" || path.toLowerCase().endsWith("/skill.md"));
  if (manifests.length !== 1) throw httpError("官方技能包必须包含且仅包含一个 SKILL.md", 502);
  const manifestPath = manifests[0]![0];
  const lastSlash = manifestPath.lastIndexOf("/");
  const prefix = lastSlash >= 0 ? manifestPath.slice(0, lastSlash + 1) : "";
  const files = new Map<string, Uint8Array>();
  for (const [path, bytes] of filteredEntries) {
    if (!path.startsWith(prefix)) throw httpError("官方技能包包含位于主目录之外的非法文件", 502);
    const rel = path === manifestPath ? "SKILL.md" : path.slice(prefix.length);
    if (!rel || isExcludedSkillHashPath(rel)) continue;
    skillPath(rel);
    files.set(rel, bytes);
  }
  const skillMdBytes = files.get("SKILL.md");
  if (!skillMdBytes) throw httpError("官方技能包缺少 SKILL.md", 502);
  const skillMd = decodeText(skillMdBytes);
  const hash = computeSkillFilesHash(files);
  return { hash, files, skillMd };
}

export function computeZipSkillContentHash(zipBytes: Uint8Array): string {
  return unpackOfficialSkillZip(zipBytes).hash;
}

function getOfficialSkillRecords(): Record<string, OfficialSkillRecord> {
  return { ...conf.get("officialSkills", {}) };
}

function saveOfficialSkillRecord(slug: string, record: OfficialSkillRecord) {
  const records = getOfficialSkillRecords();
  records[slug] = record;
  conf.set("officialSkills", records);
}

async function readBoundedBytes(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw httpError("官方技能包超过 20 MB 大小上限", 413);
      chunks.push(value);
    }
    return new Uint8Array(Buffer.concat(chunks, size));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function fetchRemoteOfficialSkills(signal?: AbortSignal): Promise<RemoteOfficialSkill[]> {
  const timeout = AbortSignal.timeout(listTimeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const endpoint = `${getCloudApiBaseUrl()}/api/v1/official-skills`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: requestSignal,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw httpError("连接官方技能库超时，请检查网络后重试", 504);
    throw httpError("暂时无法连接官方技能库，请检查网络后重试", 502);
  }
  if (!response.ok) {
    throw httpError(`官方技能库服务暂时不可用（HTTP ${response.status}）`, 502);
  }
  const payload = await response.json().catch(() => null) as { code?: unknown; message?: unknown; data?: { items?: unknown }; items?: unknown } | null;
  if (!payload || typeof payload !== "object") {
    throw httpError("官方技能库返回了无效的数据格式", 502);
  }
  if (typeof payload.code === "number" && payload.code !== 0 && payload.code !== 200) {
    throw httpError(typeof payload.message === "string" && payload.message.trim() ? payload.message.trim() : "官方技能库返回异常", 502);
  }
  const rawItems = Array.isArray(payload.data?.items) ? payload.data.items : Array.isArray(payload.items) ? payload.items : null;
  if (!rawItems) throw httpError("官方技能库列表数据缺失", 502);
  const items: RemoteOfficialSkill[] = [];
  for (const raw of rawItems) {
    const parsed = remoteOfficialSkillSchema.safeParse(raw);
    if (!parsed.success) continue;
    if (!slugPattern.test(parsed.data.slug) || !skillFile.isSafeSegment(parsed.data.slug)) continue;
    items.push({ ...parsed.data, content_sha256: parsed.data.content_sha256.toLowerCase() });
  }
  cachedRemoteSkills = items;
  lastCheckedAt = Date.now();
  return items;
}

type DownloadedOfficialSkill = {
  bytes: Uint8Array;
  headerSha256?: string;
  headerVersion?: string;
};

async function downloadRemoteOfficialSkillZip(slug: string, signal?: AbortSignal): Promise<DownloadedOfficialSkill> {
  if (!slugPattern.test(slug) || !skillFile.isSafeSegment(slug)) throw httpError("技能标识无效", 400);
  const timeout = AbortSignal.timeout(downloadTimeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const endpoint = `${getCloudApiBaseUrl()}/api/v1/official-skills/${encodeURIComponent(slug)}/download`;
  let response: Response;
  try {
    response = await fetch(endpoint, { method: "GET", signal: requestSignal });
  } catch (error) {
    signal?.throwIfAborted();
    if (timeout.aborted) throw httpError("下载官方技能包超时，请稍后重试", 504);
    throw httpError("无法下载官方技能包，请检查网络后重试", 502);
  }
  if (response.status === 404) throw httpError("官方技能不存在或已下线", 404);
  if (!response.ok || !response.body) throw httpError(`下载官方技能包失败（HTTP ${response.status}）`, 502);
  const bytes = await readBoundedBytes(response.body, skillFile.maxBytes);
  if (!bytes.byteLength) throw httpError("下载的官方技能包为空", 502);
  const rawHeaderSha = response.headers.get("x-official-skill-sha256")?.trim().toLowerCase() ?? "";
  const headerVersion = response.headers.get("x-official-skill-version")?.trim() || undefined;
  return {
    bytes,
    ...(rawHeaderSha ? { headerSha256: rawHeaderSha } : {}),
    ...(headerVersion ? { headerVersion } : {}),
  };
}

async function downloadAndVerifyOfficialSkill(initialRemote: RemoteOfficialSkill, signal?: AbortSignal) {
  const downloaded = await downloadRemoteOfficialSkillZip(initialRemote.slug, signal);
  const unpacked = unpackOfficialSkillZip(downloaded.bytes);
  if (downloaded.headerSha256 && unpacked.hash !== downloaded.headerSha256) {
    throw httpError("官方技能包内容指纹与响应头不一致，请稍后重试", 502);
  }
  let remote = initialRemote;
  if (unpacked.hash !== remote.content_sha256) {
    const refreshedList = await fetchRemoteOfficialSkills(signal);
    const refreshed = refreshedList.find(item => item.slug === initialRemote.slug);
    if (!refreshed) throw httpError("官方技能不存在或已下线", 404);
    if (unpacked.hash !== refreshed.content_sha256 || (downloaded.headerSha256 && refreshed.content_sha256 !== downloaded.headerSha256)) {
      throw httpError("官方技能包内容指纹校验失败，请稍后重试", 502);
    }
    remote = refreshed;
  }
  return { remote, unpacked, downloaded };
}

async function scanLocalSkillsMap(signal?: AbortSignal): Promise<Map<string, LocalSkillEntry>> {
  const skillsDir = skillFile.directory();
  const map = new Map<string, LocalSkillEntry>();
  let skills: ReturnType<typeof loadSkillsFromDir>["skills"] = [];
  try {
    skills = loadSkillsFromDir({ dir: skillsDir, source: "user" }).skills;
  } catch {
    return map;
  }
  for (const skill of skills) {
    signal?.throwIfAborted();
    const mainTarget = resolve(skill.filePath);
    if (!isWithin(skillsDir, mainTarget)) continue;
    const baseDir = dirname(mainTarget);
    const isDirectorySkill = basename(mainTarget) === "SKILL.md" && dirname(baseDir) === skillsDir;
    const topDir = relative(skillsDir, mainTarget).split(sep)[0] ?? "";
    const builtin = skillFile.isBuiltin(topDir) || skillFile.isBuiltin(skill.name);
    let hash = "";
    try {
      if (isDirectorySkill) {
        hash = await computeSkillContentHash(baseDir, signal);
      } else {
        const bytes = new Uint8Array(await readFile(mainTarget, { signal }));
        hash = computeSkillFilesHash(new Map([["SKILL.md", bytes]]));
      }
    } catch {
      continue;
    }
    map.set(skill.name, { name: skill.name, filePath: mainTarget, baseDir, isDirectorySkill, builtin, hash });
  }
  return map;
}

function resolveOfficialSkillItem(
  remote: RemoteOfficialSkill,
  localEntry: LocalSkillEntry | undefined,
  record: OfficialSkillRecord | undefined,
): OfficialSkillListItem {
  const isBuiltinCollision = skillFile.isBuiltin(remote.slug) || Boolean(localEntry?.builtin);
  // 无 conf.officialSkills 记录的同名本地自建技能不标记为官方已安装，以便用户在官方库点击安装时正常进入 409 冲突引导流程。
  const installed = Boolean(localEntry && record && !isBuiltinCollision);
  const enabled = installed ? skillFile.isEnabled(remote.slug) : false;
  const localHash = installed ? localEntry!.hash : "";
  const locallyModified = installed && (!record!.baseHash || localHash !== record!.baseHash);
  const hasUpdate = installed
    && remote.content_sha256 !== record!.baseHash
    && remote.content_sha256 !== localHash
    && remote.version !== record!.skippedVersion;

  let updateStatus: OfficialSkillUpdateStatus = "not_installed";
  if (installed) {
    if (locallyModified && hasUpdate) updateStatus = "modified_update_available";
    else if (locallyModified) updateStatus = "modified_up_to_date";
    else if (hasUpdate) updateStatus = "update_available";
    else updateStatus = "up_to_date";
  }

  return {
    id: remote.id,
    slug: remote.slug,
    displayName: remote.display_name || remote.slug,
    description: remote.description,
    category: remote.category,
    version: remote.version,
    changelog: remote.changelog,
    recommended: remote.recommended,
    sortOrder: remote.sort_order,
    packageSize: remote.package_size,
    contentSha256: remote.content_sha256,
    fileCount: remote.file_count,
    updatedAt: remote.updated_at,
    installed,
    enabled,
    ...(installed && record?.installedVersion ? { installedVersion: record.installedVersion } : {}),
    locallyModified,
    hasUpdate,
    updateStatus,
  };
}

export async function getLocalSkillOfficialInfo(
  skillName: string,
  skillFilePath: string,
  builtin: boolean,
): Promise<LocalSkillOfficialInfo | undefined> {
  if (builtin || skillFile.isBuiltin(skillName)) return undefined;
  const record = getOfficialSkillRecords()[skillName];
  if (!record) return undefined;
  const skillsDir = skillFile.directory();
  const mainTarget = resolve(skillFilePath);
  const baseDir = dirname(mainTarget);
  const isDirectorySkill = basename(mainTarget) === "SKILL.md" && dirname(baseDir) === skillsDir;
  let localHash = "";
  try {
    localHash = isDirectorySkill
      ? await computeSkillContentHash(baseDir)
      : computeSkillFilesHash(new Map([["SKILL.md", new Uint8Array(await readFile(mainTarget))]]));
  } catch {
    return undefined;
  }
  const remote = cachedRemoteSkills?.find(item => item.slug === record.slug);
  const locallyModified = !record.baseHash || localHash !== record.baseHash;
  const hasUpdate = Boolean(
    remote
    && remote.content_sha256 !== record.baseHash
    && remote.content_sha256 !== localHash
    && remote.version !== record.skippedVersion,
  );
  const updateStatus: OfficialSkillLocalStatus = locallyModified
    ? (hasUpdate ? "modified_update_available" : "modified_up_to_date")
    : (hasUpdate ? "update_available" : "up_to_date");
  return {
    slug: record.slug,
    installedVersion: record.installedVersion,
    ...(remote ? { remoteVersion: remote.version, changelog: remote.changelog } : {}),
    locallyModified,
    hasUpdate,
    updateStatus,
  };
}

function validateSkillManifest(skillMd: string, expectedName: string) {
  let frontmatter: Record<string, unknown>;
  try {
    ({ frontmatter } = parseFrontmatter(skillMd));
  } catch {
    throw httpError("官方技能包 SKILL.md 前言格式无效", 502);
  }
  if (frontmatter.name !== expectedName) {
    throw httpError(`官方技能包 SKILL.md 名称（${String(frontmatter.name ?? "")}）与 slug（${expectedName}）不一致`, 502);
  }
  if (typeof frontmatter.description !== "string" || !frontmatter.description.trim() || frontmatter.description.length > 1024) {
    throw httpError("官方技能包 SKILL.md 缺少有效的 description", 502);
  }
}

export function rewriteSkillFrontmatterName(markdown: string, newName: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?=\n|$)/.exec(normalized);
  if (match) {
    const frontmatterLines = match[1]!.split("\n");
    let replaced = false;
    const nextLines = frontmatterLines.map(line => {
      if (!replaced && /^name\s*:/.test(line)) {
        replaced = true;
        return `name: ${newName}`;
      }
      return line;
    });
    if (!replaced) nextLines.unshift(`name: ${newName}`);
    const candidate = `---\n${nextLines.join("\n")}\n---${normalized.slice(match[0].length)}`;
    try {
      const { frontmatter } = parseFrontmatter(candidate);
      if (frontmatter.name === newName && typeof frontmatter.description === "string" && frontmatter.description.trim()) {
        return candidate;
      }
    } catch { /* 回退最小重建 */ }
  }
  const { frontmatter, body } = parseFrontmatter(normalized);
  const description = typeof frontmatter.description === "string" && frontmatter.description.trim()
    ? frontmatter.description.trim().slice(0, 1024)
    : `${newName} 技能`;
  return `---\nname: ${newName}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.replace(/^\s+/, "")}`;
}

function generateCopySkillName(slug: string, existingNamesLower: Set<string>): string {
  const baseSafe = slug.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^[._-]+/, "").replace(/[._-]+$/, "") || "skill";
  for (let index = 1; index <= 999; index++) {
    const suffix = index === 1 ? "-official" : `-official-${index}`;
    const prefix = baseSafe.slice(0, Math.max(1, 64 - suffix.length)).replace(/[._-]+$/, "") || "skill";
    const candidate = `${prefix}${suffix}`;
    if (!skillFile.isSafeSegment(candidate)) continue;
    if (skillFile.isBuiltin(candidate)) continue;
    if (!existingNamesLower.has(candidate.toLowerCase())) return candidate;
  }
  throw httpError("无法为官方技能副本生成不冲突的名称", 409);
}

async function writeSkillDirectoryAtomically(
  targetName: string,
  files: ReadonlyMap<string, Uint8Array>,
  options: { overwrite: boolean; enableByDefault: boolean; replacedSingleFilePath?: string; signal?: AbortSignal },
) {
  const root = dirname(conf.path);
  const skillsDir = skillFile.directory();
  await mkdir(skillsDir, { recursive: true });
  if ((await lstat(skillsDir)).isSymbolicLink()) throw httpError("技能目录不能是符号链接", 403);
  const targetDir = join(skillsDir, targetName);
  const existing = (await readdir(skillsDir)).find(item => item.toLowerCase() === targetName.toLowerCase());
  if (existing && existing !== targetName) {
    throw httpError(`技能目录“${existing}”与“${targetName}”大小写冲突，请先统一名称`, 409);
  }
  if (existing && !options.overwrite) {
    throw httpError("目标技能目录已存在", 409);
  }
  if (existing) {
    const existingInfo = await lstat(targetDir);
    if (existingInfo.isSymbolicLink() || !existingInfo.isDirectory()) {
      throw httpError("现有技能必须是独立的普通目录", 403);
    }
    const entries = await readdir(targetDir, { recursive: true, withFileTypes: true });
    if (entries.some(entry => entry.name.toLowerCase() === "skill.md" && join(entry.parentPath, entry.name) !== join(targetDir, "SKILL.md"))) {
      throw httpError("目录中包含其他技能，不能整体替换", 409);
    }
  }

  let singleFileToReplace: string | undefined;
  if (options.overwrite && options.replacedSingleFilePath) {
    const candidate = resolve(options.replacedSingleFilePath);
    if (isWithin(skillsDir, candidate) && candidate !== targetDir && !isWithin(targetDir, candidate)) {
      const candidateInfo = await lstat(candidate).catch(() => null);
      if (candidateInfo && !candidateInfo.isSymbolicLink() && candidateInfo.isFile()) {
        singleFileToReplace = candidate;
      }
    }
  }

  let temporary: string | undefined;
  let preserveBackup = false;
  try {
    temporary = await mkdtemp(join(root, ".officialSkillInstall"));
    if (!isWithin(root, temporary)) throw httpError("技能暂存目录无效", 500);
    const staged = join(temporary, "new");
    await mkdir(staged, { recursive: true });
    for (const [relPath, bytes] of files) {
      options.signal?.throwIfAborted();
      const destination = resolve(staged, relPath);
      if (!isWithin(staged, destination)) throw httpError("技能文件路径越界", 400);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });
    }
    // 若旧目录存在用户自定义附属排序文件，更新时予以保留。
    if (existing) {
      const previousOrder = join(targetDir, ".wauleflowOrder.json");
      const orderBytes = await readFile(previousOrder).catch(() => null);
      if (orderBytes) {
        await writeFile(join(staged, ".wauleflowOrder.json"), orderBytes, { mode: 0o600 }).catch(() => {});
      }
    }
    const backup = join(temporary, "previous");
    const backupFile = join(temporary, "previousFile");
    let movedExistingDir = false;
    let movedSingleFile = false;
    options.signal?.throwIfAborted();
    try {
      if (existing) {
        await rename(targetDir, backup);
        movedExistingDir = true;
      }
      if (singleFileToReplace) {
        await rename(singleFileToReplace, backupFile);
        movedSingleFile = true;
      }
      await rename(staged, targetDir);
    } catch (error) {
      const restoreErrors: unknown[] = [];
      if (movedSingleFile && singleFileToReplace) {
        try { await rename(backupFile, singleFileToReplace); }
        catch (restoreError) {
          preserveBackup = true;
          restoreErrors.push(restoreError);
        }
      }
      if (movedExistingDir) {
        try { await rename(backup, targetDir); }
        catch (restoreError) {
          preserveBackup = true;
          restoreErrors.push(restoreError);
        }
      }
      if (restoreErrors.length) {
        throw new AggregateError([error, ...restoreErrors], `技能更新失败，旧版保留在 ${temporary}`);
      }
      throw error;
    }
    recordInstalledAt("skill", targetName);
    if (options.enableByDefault) {
      const disabled = conf.get("disabledSkills", []);
      if (disabled.includes(targetName)) {
        conf.set("disabledSkills", disabled.filter(item => item !== targetName));
      }
    }
  } finally {
    if (temporary && !preserveBackup && temporary !== root && isWithin(root, temporary)) {
      await rm(temporary, { recursive: true, force: true }).catch(error => console.warn(`官方技能暂存目录清理失败：${temporary}`, error));
    }
  }
}

async function applySilentAutoUpdate(initialRemote: RemoteOfficialSkill, record: OfficialSkillRecord, signal?: AbortSignal): Promise<boolean> {
  const { remote, unpacked } = await downloadAndVerifyOfficialSkill(initialRemote, signal);
  validateSkillManifest(unpacked.skillMd, remote.slug);

  const skillsDir = skillFile.directory();
  const release = lockWorkspaceFiles([skillsDir]);
  try {
    // 持锁后二次校验本地目录哈希与记录，避免下载期间用户刚好编辑造成覆盖竞态。
    const latestRecord = getOfficialSkillRecords()[remote.slug];
    if (!latestRecord || latestRecord.baseHash !== record.baseHash) return false;
    if (remote.version === latestRecord.skippedVersion) return false;
    const targetDir = join(skillsDir, remote.slug);
    const info = await lstat(targetDir).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return false;
    const currentHash = await computeSkillContentHash(targetDir, signal);
    if (currentHash !== latestRecord.baseHash) return false;

    await writeSkillDirectoryAtomically(remote.slug, unpacked.files, {
      overwrite: true,
      enableByDefault: false,
      signal,
    });
    const now = Date.now();
    const { skippedVersion: _ignored, ...rest } = latestRecord;
    saveOfficialSkillRecord(remote.slug, {
      ...rest,
      displayName: remote.display_name || remote.slug,
      category: remote.category,
      installedVersion: remote.version,
      baseHash: unpacked.hash,
      updatedAt: now,
    });
    return true;
  } finally {
    release();
  }
}

export async function checkAndAutoUpdateOfficialSkills(options: { force?: boolean; signal?: AbortSignal } = {}) {
  const run = async (): Promise<{ items: OfficialSkillListItem[]; autoUpdated: string[]; checkedAt: number; remoteError?: string }> => {
    const useCache = !options.force && cachedRemoteSkills !== null && Date.now() - lastCheckedAt < remoteCacheTtlMs;
    let remoteSkills: RemoteOfficialSkill[];
    let remoteError: string | undefined;
    if (useCache) {
      remoteSkills = cachedRemoteSkills!;
    } else {
      try {
        remoteSkills = await fetchRemoteOfficialSkills(options.signal);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        remoteError = error instanceof Error ? error.message : "拉取官方技能库失败";
        remoteSkills = cachedRemoteSkills ?? [];
      }
    }

    const autoUpdated: string[] = [];
    if (!remoteError && remoteSkills.length) {
      const localMap = await scanLocalSkillsMap(options.signal);
      const records = getOfficialSkillRecords();
      for (const remote of remoteSkills) {
        options.signal?.throwIfAborted();
        if (skillFile.isBuiltin(remote.slug)) continue;
        const localEntry = localMap.get(remote.slug);
        const record = records[remote.slug];
        if (!localEntry || localEntry.builtin || !localEntry.isDirectorySkill || !record || !record.baseHash) continue;
        const locallyModified = localEntry.hash !== record.baseHash;
        if (locallyModified) continue;
        if (remote.content_sha256 === record.baseHash || remote.content_sha256 === localEntry.hash) continue;
        if (remote.version === record.skippedVersion) continue;
        try {
          if (await applySilentAutoUpdate(remote, record, options.signal)) {
            autoUpdated.push(remote.slug);
          }
        } catch (error) {
          console.warn(`[officialSkills] 自动热更新 "${remote.slug}" 失败：`, error);
        }
      }
      if (autoUpdated.length > 0) notifyMcpResourcesChanged();
    }

    const finalLocalMap = await scanLocalSkillsMap(options.signal);
    const finalRecords = getOfficialSkillRecords();
    const items = remoteSkills.map(remote => resolveOfficialSkillItem(remote, finalLocalMap.get(remote.slug), finalRecords[remote.slug]));
    return {
      items,
      autoUpdated,
      checkedAt: lastCheckedAt || Date.now(),
      ...(remoteError ? { remoteError } : {}),
    };
  };

  if (activeCheckPromise) {
    if (!options.force) return activeCheckPromise;
    await activeCheckPromise.catch(() => {});
  }
  const pending = run().finally(() => {
    if (activeCheckPromise === pending) activeCheckPromise = null;
  });
  activeCheckPromise = pending;
  return pending;
}

async function resolveRemoteOfficialSkill(slug: string, signal?: AbortSignal): Promise<RemoteOfficialSkill> {
  if (!slugPattern.test(slug) || !skillFile.isSafeSegment(slug)) throw httpError("技能标识无效", 400);
  const cacheFresh = cachedRemoteSkills !== null && Date.now() - lastCheckedAt < remoteCacheTtlMs;
  let remote = cacheFresh ? cachedRemoteSkills!.find(item => item.slug === slug) : undefined;
  if (!remote) {
    const list = await fetchRemoteOfficialSkills(signal);
    remote = list.find(item => item.slug === slug);
  }
  if (!remote) throw httpError("官方技能不存在或已下线", 404);
  return remote;
}

export async function installOfficialSkill(
  slug: string,
  mode: OfficialSkillInstallMode = "install",
  signal?: AbortSignal,
): Promise<{ name: string; version: string; mode: OfficialSkillInstallMode }> {
  const initialRemote = await resolveRemoteOfficialSkill(slug, signal);
  if (mode !== "copy" && skillFile.isBuiltin(initialRemote.slug)) {
    throw httpError("内置技能不能被官方技能库覆盖", 403);
  }
  const { remote, unpacked } = await downloadAndVerifyOfficialSkill(initialRemote, signal);
  validateSkillManifest(unpacked.skillMd, remote.slug);

  const skillsDir = skillFile.directory();
  const release = lockWorkspaceFiles([skillsDir]);
  try {
    const localMap = await scanLocalSkillsMap(signal);
    const records = getOfficialSkillRecords();
    const existingLocal = localMap.get(remote.slug);
    const existingRecord = records[remote.slug];
    const now = Date.now();

    if (mode === "copy") {
      await mkdir(skillsDir, { recursive: true });
      const dirEntries = await readdir(skillsDir).catch(() => [] as string[]);
      const existingLower = new Set<string>([
        ...dirEntries.map(item => item.toLowerCase()),
        ...[...localMap.keys()].map(item => item.toLowerCase()),
      ]);
      const copyName = generateCopySkillName(remote.slug, existingLower);
      const copyFiles = new Map(unpacked.files);
      const rewrittenSkillMd = rewriteSkillFrontmatterName(unpacked.skillMd, copyName);
      copyFiles.set("SKILL.md", Buffer.from(rewrittenSkillMd, "utf8"));
      await writeSkillDirectoryAtomically(copyName, copyFiles, {
        overwrite: false,
        enableByDefault: true,
        signal,
      });
      // 不改动用户原调优版，若原技能存在官方记录则标记跳过当前版本提醒。
      if (existingRecord) {
        saveOfficialSkillRecord(remote.slug, { ...existingRecord, skippedVersion: remote.version });
      }
      notifyMcpResourcesChanged();
      return { name: copyName, version: remote.version, mode };
    }

    const existsLocally = Boolean(existingLocal);
    if (existingLocal?.builtin) throw httpError("内置技能不能被覆盖", 403);
    const locallyModified = existsLocally && (!existingRecord || !existingRecord.baseHash || existingLocal!.hash !== existingRecord.baseHash);
    if ((mode === "install" || mode === "update") && existsLocally && locallyModified) {
      throw httpError("本地技能已被修改，请选择覆盖、另存副本或保留当前版本", 409, "SKILL_LOCALLY_MODIFIED");
    }

    await writeSkillDirectoryAtomically(remote.slug, unpacked.files, {
      overwrite: existsLocally,
      enableByDefault: !existsLocally,
      replacedSingleFilePath: existingLocal && !existingLocal.isDirectorySkill ? existingLocal.filePath : undefined,
      signal,
    });
    saveOfficialSkillRecord(remote.slug, {
      slug: remote.slug,
      displayName: remote.display_name || remote.slug,
      category: remote.category,
      installedVersion: remote.version,
      baseHash: unpacked.hash,
      installedAt: existingRecord?.installedAt ?? now,
      updatedAt: now,
    });
    notifyMcpResourcesChanged();
    return { name: remote.slug, version: remote.version, mode };
  } finally {
    release();
  }
}

export function skipOfficialSkillVersion(slug: string, version: string): { slug: string; skippedVersion: string } {
  if (!slugPattern.test(slug) || !skillFile.isSafeSegment(slug)) throw httpError("技能标识无效", 400);
  const trimmedVersion = version.trim();
  if (!trimmedVersion) throw httpError("版本号不能为空", 400);
  const records = getOfficialSkillRecords();
  const record = records[slug];
  if (!record) throw httpError("未找到该官方技能的安装记录", 404);
  saveOfficialSkillRecord(slug, { ...record, skippedVersion: trimmedVersion });
  return { slug, skippedVersion: trimmedVersion };
}

export async function diffOfficialSkill(slug: string, signal?: AbortSignal): Promise<OfficialSkillDiffResult> {
  const initialRemote = await resolveRemoteOfficialSkill(slug, signal);
  const { remote, unpacked } = await downloadAndVerifyOfficialSkill(initialRemote, signal);
  const localMap = await scanLocalSkillsMap(signal);
  const localEntry = localMap.get(remote.slug);
  const record = getOfficialSkillRecords()[remote.slug];

  let localFiles = new Map<string, Uint8Array>();
  let localSkillMd = "";
  let localVersion = record?.installedVersion ?? "";
  if (localEntry) {
    localFiles = localEntry.isDirectorySkill
      ? await readSkillDirectoryFiles(localEntry.baseDir, signal)
      : new Map([["SKILL.md", new Uint8Array(await readFile(localEntry.filePath, { signal }))]]);
    const localMdBytes = localFiles.get("SKILL.md");
    if (localMdBytes) {
      localSkillMd = new TextDecoder("utf-8", { fatal: false }).decode(localMdBytes);
      if (!localVersion) {
        try {
          const { frontmatter } = parseFrontmatter(localSkillMd);
          const meta = frontmatter.metadata as Record<string, unknown> | undefined;
          if (typeof meta?.version === "string") localVersion = meta.version.trim();
        } catch { /* 忽略本地损坏 frontmatter */ }
      }
    }
  }

  const allPaths = [...new Set([...localFiles.keys(), ...unpacked.files.keys()])].sort(compareUtf8Path);
  const fileChanges: OfficialSkillFileChange[] = allPaths.map(path => {
    const localBytes = localFiles.get(path);
    const remoteBytes = unpacked.files.get(path);
    if (!localBytes && remoteBytes) return { path, status: "added" };
    if (localBytes && !remoteBytes) return { path, status: "removed" };
    if (localBytes && remoteBytes && Buffer.compare(localBytes, remoteBytes) === 0) return { path, status: "unchanged" };
    return { path, status: "modified" };
  });

  return {
    slug: remote.slug,
    localVersion,
    remoteVersion: remote.version,
    changelog: remote.changelog,
    localSkillMd,
    remoteSkillMd: unpacked.skillMd,
    fileChanges,
  };
}

export function startOfficialSkillsAutoUpdater() {
  if (autoUpdaterStarted) return;
  autoUpdaterStarted = true;
  const trigger = () => {
    void checkAndAutoUpdateOfficialSkills({ force: true }).catch(error => {
      console.warn("[officialSkills] 定时检查官方技能更新失败：", error);
    });
  };
  const startupTimer = setTimeout(trigger, startupDelayMs);
  startupTimer.unref?.();
  const intervalTimer = setInterval(trigger, autoUpdateIntervalMs);
  intervalTimer.unref?.();
}
