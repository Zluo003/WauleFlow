import { t } from "@/lib/i18n";
import { existsSync, lstat, mkdir, mkdtemp, readdir, readFile, readFileSync, realpath, rename, rm, stat, writeFile } from "@wauleflow/file";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadSkills, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { SkillContext, SkillInstallRequest, SkillInstallResult, SkillLocation, SkillPatchEdit, SkillPatchResult, SkillScope } from "@wauleflow/tools-scaffold/runtime";
import conf from "@/utils/conf";
import { notifyMcpResourcesChanged } from "@/utils/mcp/runtime";
import { decodeText, downloadSkillSource, recordInstalledAt, skillArchive, skillPath, skillZip } from "@/utils/plugins/install";
import { directory, isBuiltin, isEnabled, isSafeSegment, maxBytes } from "@/utils/skills/files";
import { isWithin, lockWorkspaceFiles, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";

const reservedSlashCommands = new Set(["plan", "goal", "compact", "automations", "timer"]);

function readSkillDisplayName(filePath: string, fallback: string) {
  try {
    const { frontmatter } = parseFrontmatter(readFileSync(filePath, "utf8"));
    const metadata = frontmatter.metadata && typeof frontmatter.metadata === "object" && !Array.isArray(frontmatter.metadata)
      ? frontmatter.metadata as Record<string, unknown> : {};
    return typeof metadata.displayName === "string" && metadata.displayName.trim() ? metadata.displayName.trim() : fallback;
  } catch {
    return fallback;
  }
}

export function loadAgentSkills(cwd: string, scope?: SkillScope) {
  if (scope !== undefined && scope !== "workspace" && scope !== "global") throw new Error("技能范围无效");
  const result = loadSkills({
    cwd,
    agentDir: join(cwd, ".agent"),
    includeDefaults: false,
    // 同名技能由工作区优先，列表与运行时共用 SDK 的扫描规则。
    skillPaths: [
      ...(scope !== "global" ? [join(cwd, "skill")] : []),
      ...(scope !== "workspace" ? [join(dirname(conf.path), "skills")] : []),
    ].filter(existsSync),
  });
  result.skills = result.skills.filter(skill => !isWithin(directory(), skill.filePath) || isEnabled(skill.name));
  return result;
}

export function resolveSlashSkillPrompt(cwd: string, prompt: string) {
  const match = /^([^\S\r\n]*)[/／、](?:skill:)?([^\s/／、]+)(?=\s|$)([\s\S]*)$/u.exec(prompt);
  if (!match) return { matched: false as const, prompt };
  const token = match[2]!.trim();
  const rest = match[3] ?? "";
  if (!token || reservedSlashCommands.has(token.toLowerCase())) return { matched: false as const, prompt };
  const { skills } = loadAgentSkills(cwd);
  let target = skills.find(skill => skill.name === token);
  if (!target) {
    target = skills.find(skill => readSkillDisplayName(skill.filePath, skill.name) === token);
  }
  if (!target) {
    const lower = token.toLowerCase();
    target = skills.find(skill => skill.name.toLowerCase() === lower);
  }
  if (!target) return { matched: false as const, prompt };
  return {
    matched: true as const,
    skillName: target.name,
    prompt: `/skill:${target.name}${rest ? ` ${rest.trimStart()}` : ""}`,
  };
}

const wrapperDocPattern = /^(?:readme|license|changelog|install|contributing|notice|说明|安装.*|使用说明)(?:\.[a-z0-9_-]+)?\.md$/i;
const installMainFullLimit = 16000;
const installMainPreviewLimit = 12000;

function normalizeSkillName(raw: string) {
  const trimmed = raw.trim().replace(/\.(?:tar\.gz|tgz|tar|zip|md)$/i, "");
  if (!trimmed) return "";
  if (trimmed.length <= 64 && /^[a-z][a-zA-Z0-9]*$/.test(trimmed)) return trimmed;
  const segments = trimmed.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (!segments.length) return "";
  let camel = segments.map((segment, index) => {
    const clean = segment.replace(/[^a-zA-Z0-9]/g, "");
    if (!clean) return "";
    return index === 0
      ? clean[0]!.toLowerCase() + clean.slice(1)
      : clean[0]!.toUpperCase() + clean.slice(1);
  }).join("");
  if (/^\d/.test(camel)) camel = `skill${camel}`;
  camel = camel.slice(0, 64);
  return /^[a-z][a-zA-Z0-9]*$/.test(camel) ? camel : "";
}

function normalizeSkillMarkdownInput(rawContent: string) {
  const normalized = rawContent.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^[ \t]*---[ \t]*\n([\s\S]*?)\n[ \t]*---[ \t]*(?=\n|$)/.exec(normalized);
  if (!match) return normalized;
  const yamlLines = match[1]!.split("\n");
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of yamlLines) {
    if (!line.trim()) continue;
    const indent = /^([ \t]*)/.exec(line)?.[1]?.length ?? 0;
    if (indent < minIndent) minIndent = indent;
  }
  const dedented = Number.isFinite(minIndent) && minIndent > 0
    ? yamlLines.map(line => line.trim() ? line.slice(minIndent) : "").join("\n")
    : match[1]!;
  return `---\n${dedented}\n---${normalized.slice(match[0].length)}`;
}

function extractFallbackDescription(body: string, displayName: string) {
  for (const line of body.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#") || clean.startsWith("```") || clean.startsWith("---")) continue;
    if (/^[a-zA-Z_][a-zA-Z0-9_-]*\s*:/.test(clean)) continue;
    return clean.slice(0, 240);
  }
  return `${displayName} 技能`;
}

function extractHeadingTitle(body: string) {
  const match = /^#\s+(.+)$/m.exec(body);
  return match?.[1]?.trim() ?? "";
}

function extractMarkdownHeadings(content: string) {
  const headings: { line: number; text: string }[] = [];
  const lines = content.split("\n");
  let inFence = false;
  let inFrontmatter = lines[0]?.trim() === "---";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (inFrontmatter) {
      if (index > 0 && line.trim() === "---") inFrontmatter = false;
      continue;
    }
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^#{1,4}\s+\S/.test(line)) {
      headings.push({ line: index + 1, text: line.trim() });
      if (headings.length >= 80) break;
    }
  }
  return headings;
}

function truncateByLines(content: string, maxChars: number) {
  const lines = content.split("\n");
  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const next = used ? used + 1 + line.length : line.length;
    if (kept.length > 0 && next > maxChars) break;
    kept.push(line);
    used = next;
  }
  return kept.join("\n");
}

function buildNormalizedSkillMarkdown(
  rawContent: string,
  options: { name: string; displayName?: string },
) {
  const { frontmatter, body } = parseFrontmatter(normalizeSkillMarkdownInput(rawContent));
  const existingMeta = frontmatter.metadata && typeof frontmatter.metadata === "object" && !Array.isArray(frontmatter.metadata)
    ? { ...(frontmatter.metadata as Record<string, unknown>) }
    : {};
  const displayName = options.displayName?.trim()
    || (typeof existingMeta.displayName === "string" && existingMeta.displayName.trim())
    || extractHeadingTitle(body)
    || (typeof frontmatter.name === "string" && frontmatter.name.trim())
    || options.name;
  const rawDescription = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
  const description = (rawDescription || extractFallbackDescription(body, displayName)).slice(0, 1024);
  const version = typeof existingMeta.version === "string" && existingMeta.version.trim() ? existingMeta.version.trim() : "1.0.0";
  existingMeta.displayName = displayName;
  existingMeta.version = version;
  delete existingMeta.hidden;

  const lines = [
    "---",
    `name: ${options.name}`,
    `description: ${JSON.stringify(description)}`,
  ];
  if (frontmatter.disableModelInvocation === true || frontmatter["disable-model-invocation"] === true) {
    lines.push("disable-model-invocation: true");
  }
  lines.push("metadata:");
  for (const [key, value] of Object.entries(existingMeta)) {
    if (!/^[a-zA-Z0-9_-]+$/.test(key)) continue;
    if (typeof value === "string") lines.push(`  ${key}: ${JSON.stringify(value)}`);
    else if (typeof value === "number" || typeof value === "boolean") lines.push(`  ${key}: ${String(value)}`);
  }
  lines.push("---", "", body.replace(/^\s+/, ""));
  return { content: lines.join("\n"), displayName };
}

async function collectWorkspaceSkillDirectory(rootDir: string, signal?: AbortSignal) {
  const actualRoot = await realpath(rootDir);
  const files = new Map<string, Uint8Array>();
  let totalBytes = 0;

  async function walk(current: string, prefix: string) {
    signal?.throwIfAborted();
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name === ".DS_Store" || entry.name === "__MACOSX") continue;
      if (files.size >= 2000) throw new Error("技能目录文件过多（最多 2000 个）");
      const entryPath = join(current, entry.name);
      const relPath = skillPath(prefix ? `${prefix}/${entry.name}` : entry.name, entry.isDirectory());
      const resolved = await realpath(entryPath);
      if (!isWithin(actualRoot, resolved)) continue;
      if (entry.isDirectory()) {
        await walk(entryPath, relPath);
      } else if (entry.isFile()) {
        const info = await stat(entryPath);
        totalBytes += info.size;
        if (totalBytes > maxBytes) throw new Error("技能总大小不能超过 20 MB");
        files.set(relPath, new Uint8Array(await readFile(entryPath, { signal })));
      }
    }
  }

  await walk(rootDir, "");
  return files;
}

async function loadInstallSourceFiles(cwd: string, source: string, signal?: AbortSignal) {
  const trimmed = source.trim();
  if (!trimmed) throw new Error("请提供技能来源路径或链接 source");
  if (/^https?:\/\//i.test(trimmed)) {
    const { bytes, fileName } = await downloadSkillSource(trimmed, signal);
    if (/\.zip$/i.test(fileName)) return { files: skillZip(bytes), sourceHint: fileName };
    if (/\.(?:tar|tar\.gz|tgz)$/i.test(fileName)) return { files: await skillArchive(bytes), sourceHint: fileName };
    decodeText(bytes);
    return { files: new Map<string, Uint8Array>([["SKILL.md", bytes]]), sourceHint: fileName };
  }
  const workspaceRoot = await realpath(cwd);
  let relativeSource = trimmed;
  if (isAbsolute(trimmed)) {
    const resolved = resolve(trimmed);
    const rawRoot = resolve(cwd);
    if (isWithin(workspaceRoot, resolved)) relativeSource = relative(workspaceRoot, resolved);
    else if (isWithin(rawRoot, resolved)) relativeSource = relative(rawRoot, resolved);
  }
  const { path: targetPath } = await resolveWorkspacePath(workspaceRoot, relativeSource);
  const info = await lstat(targetPath);
  if (info.isSymbolicLink()) throw new Error("不支持符号链接路径");
  if (info.isDirectory()) {
    return { files: await collectWorkspaceSkillDirectory(targetPath, signal), sourceHint: basename(targetPath) };
  }
  if (!info.isFile()) throw new Error("技能来源必须是工作区内的文件或目录");
  if (info.size <= 0) throw new Error("技能文件不能为空");
  if (info.size > maxBytes) throw new Error("技能文件不能超过 20 MB");
  const bytes = new Uint8Array(await readFile(targetPath, { signal }));
  const fileName = basename(targetPath);
  if (/\.zip$/i.test(fileName)) return { files: skillZip(bytes), sourceHint: fileName };
  if (/\.(?:tar|tar\.gz|tgz)$/i.test(fileName)) return { files: await skillArchive(bytes), sourceHint: fileName };
  decodeText(bytes);
  return { files: new Map<string, Uint8Array>([["SKILL.md", bytes]]), sourceHint: fileName };
}

function enableSkill(name: string) {
  const disabled = conf.get("disabledSkills", []);
  if (disabled.includes(name)) conf.set("disabledSkills", disabled.filter(item => item !== name));
}

export function createSkillContext(cwd: string): SkillContext {
  const skillScope = (filePath: string): SkillScope => isWithin(join(cwd, "skill"), filePath) ? "workspace" : "global";

  async function locate(request: SkillLocation, create = false) {
    const scope = create ? request.scope ?? "global" : request.scope;
    const skill = loadAgentSkills(cwd, scope).skills.find(skill => skill.name === request.name);
    if (!skill && !create) throw new Error(t`技能不存在：${request.name}`);
    if (!skill && (request.name.length > 64 || !/^[a-z][a-zA-Z0-9]*$/.test(request.name))) throw new Error("新技能名称必须为不超过 64 字符的小驼峰");
    const targetScope = scope ?? skillScope(skill!.filePath);
    if (create && !skill && targetScope === "global" && isBuiltin(request.name)) {
      throw new Error("不能使用与内置技能相同的名称，请更换技能名称");
    }
    const rootCandidate = targetScope === "workspace" ? cwd : dirname(conf.path);
    if (create && targetScope === "global") await mkdir(rootCandidate, { recursive: true });
    const root = await realpath(rootCandidate);
    const { path: scopeDirectory } = await resolveWorkspacePath(root, targetScope === "workspace" ? "skill" : "skills", true);
    const baseDirectory = skill?.baseDir ?? join(scopeDirectory, request.name);
    if (!isWithin(scopeDirectory, baseDirectory)) throw new Error("技能目录超出指定范围");
    const { path: skillDirectory } = await resolveWorkspacePath(scopeDirectory, relative(scopeDirectory, baseDirectory), true);
    const path = request.path ?? (skill ? basename(skill.filePath) : "SKILL.md");
    const { path: target } = await resolveWorkspacePath(skillDirectory, path, true);
    const filePath = relative(skillDirectory, target).split(sep).join("/");
    if (!skill && filePath !== "SKILL.md") throw new Error("请先创建技能的 SKILL.md，再添加参考资料");
    return { name: request.name, scope: targetScope, path: filePath, target, manifest: basename(target).toLowerCase() === "skill.md" || target === skill?.filePath };
  }

  async function write(request: SkillLocation & { content: string }, create: boolean, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { target, manifest, ...document } = await locate(request, create);
    const contentToWrite = manifest ? normalizeSkillMarkdownInput(request.content) : request.content;
    if (manifest) {
      const { frontmatter } = parseFrontmatter(contentToWrite);
      if (frontmatter.name !== request.name || typeof frontmatter.description !== "string" || !frontmatter.description.trim()) {
        throw new Error("SKILL.md 必须包含匹配的 name 和非空 description");
      }
    }
    const release = lockWorkspaceFiles([target]);
    try {
      if (!create && !(await stat(target)).isFile()) throw new Error("只能修改已有的普通文件");
      signal?.throwIfAborted();
      if (create) await mkdir(dirname(target), { recursive: true });
      signal?.throwIfAborted();
      await writeWorkspaceFile(target, contentToWrite, create);
      if (create && manifest && document.scope === "global") {
        recordInstalledAt("skill", request.name);
        enableSkill(request.name);
      }
      if (document.scope === "global") notifyMcpResourcesChanged();
      return document;
    } finally { release(); }
  }

  async function patch(request: Omit<SkillLocation, "offset" | "limit"> & { edits: SkillPatchEdit[] }, signal?: AbortSignal): Promise<SkillPatchResult> {
    signal?.throwIfAborted();
    if (!request.edits.length) throw new Error("请提供至少一处局部替换 edits");
    const { target, manifest, ...document } = await locate(request, false);
    const release = lockWorkspaceFiles([target]);
    try {
      if (!(await stat(target)).isFile()) throw new Error("只能修改已有的普通文件");
      signal?.throwIfAborted();
      let current = (await readFile(target, { encoding: "utf8", signal })).replace(/\r\n?/g, "\n");
      for (const [index, edit] of request.edits.entries()) {
        const oldText = edit.oldText.replace(/\r\n?/g, "\n");
        const newText = edit.newText.replace(/\r\n?/g, "\n");
        let count = 0;
        let searchFrom = 0;
        while (true) {
          const found = current.indexOf(oldText, searchFrom);
          if (found < 0) break;
          count++;
          searchFrom = found + oldText.length;
        }
        if (count === 0) {
          throw new Error(`第 ${index + 1} 处修改未匹配到原文，请先用 read 确认精确片段`);
        }
        if (count > 1 && !edit.replaceAll) {
          throw new Error(`第 ${index + 1} 处 oldText 在文件中匹配到 ${count} 处，请补充上下文使其唯一或设置 replaceAll=true`);
        }
        if (edit.replaceAll) {
          current = current.split(oldText).join(newText);
        } else {
          const pos = current.indexOf(oldText);
          current = `${current.slice(0, pos)}${newText}${current.slice(pos + oldText.length)}`;
        }
      }
      if (manifest) {
        current = normalizeSkillMarkdownInput(current);
        const { frontmatter } = parseFrontmatter(current);
        if (frontmatter.name !== request.name || typeof frontmatter.description !== "string" || !frontmatter.description.trim()) {
          throw new Error("SKILL.md 必须包含匹配的 name 和非空 description");
        }
      }
      signal?.throwIfAborted();
      await writeWorkspaceFile(target, current, false);
      if (document.scope === "global") notifyMcpResourcesChanged();
      return { ...document, appliedEdits: request.edits.length, totalLines: current.split("\n").length };
    } finally { release(); }
  }

  async function install(request: SkillInstallRequest, signal?: AbortSignal): Promise<SkillInstallResult> {
    signal?.throwIfAborted();
    const { files, sourceHint } = await loadInstallSourceFiles(cwd, request.source, signal);
    if (!files.size) throw new Error("技能来源中不包含有效文件");

    const manifests = [...files.keys()].filter(path => path.toLowerCase() === "skill.md" || path.toLowerCase().endsWith("/skill.md"));
    let manifestPath: string;
    if (manifests.length === 1) {
      manifestPath = manifests[0]!;
    } else if (manifests.length === 0) {
      const markdownFiles = [...files.keys()].filter(path => /\.md$/i.test(path));
      if (markdownFiles.length === 1) {
        manifestPath = markdownFiles[0]!;
      } else {
        const candidates = markdownFiles.filter(path => !wrapperDocPattern.test(basename(path)));
        if (candidates.length !== 1) throw new Error("技能包必须包含且仅包含一个 SKILL.md");
        manifestPath = candidates[0]!;
      }
    } else {
      throw new Error("技能包中包含多个 SKILL.md，请确认只安装单个技能");
    }

    const lastSlash = manifestPath.lastIndexOf("/");
    const prefix = lastSlash >= 0 ? manifestPath.slice(0, lastSlash + 1) : "";
    const rawMain = normalizeSkillMarkdownInput(decodeText(files.get(manifestPath)!));
    const { frontmatter } = parseFrontmatter(rawMain);
    const dirHint = prefix ? prefix.slice(0, -1).split("/").at(-1) ?? "" : "";
    const rawRequestedName = request.name?.trim() ?? "";
    const fallbackDisplayName = rawRequestedName && !/^[a-zA-Z0-9_-]+$/.test(rawRequestedName) ? rawRequestedName : undefined;
    const targetName = [
      rawRequestedName,
      typeof frontmatter.name === "string" ? frontmatter.name : "",
      dirHint,
      sourceHint,
    ].map(item => item ? normalizeSkillName(item) : "").find(Boolean) ?? "";
    if (!targetName || !isSafeSegment(targetName)) {
      throw new Error("无法自动推导出合法的英文技能名称，请通过 name 参数指定不超过 64 字符的小驼峰名称");
    }
    if (isBuiltin(targetName)) {
      throw new Error("不能覆盖内置技能，请通过 name 参数指定新的自定义技能名称");
    }

    const normalized = buildNormalizedSkillMarkdown(rawMain, {
      name: targetName,
      displayName: request.displayName?.trim() || fallbackDisplayName,
    });
    const stagedFiles = new Map<string, Uint8Array>();
    const ignoredFiles: string[] = [];
    for (const [path, bytes] of files) {
      if (!path.startsWith(prefix)) {
        ignoredFiles.push(path);
        continue;
      }
      const rel = path === manifestPath ? "SKILL.md" : path.slice(prefix.length);
      if (!rel) continue;
      skillPath(rel);
      stagedFiles.set(rel, rel === "SKILL.md" ? Buffer.from(normalized.content, "utf8") : bytes);
    }

    const root = dirname(conf.path);
    const skillsDir = join(root, "skills");
    await mkdir(skillsDir, { recursive: true });
    if ((await lstat(skillsDir)).isSymbolicLink()) throw new Error("技能目录不能是符号链接");
    const targetDir = join(skillsDir, targetName);
    const release = lockWorkspaceFiles([skillsDir]);
    let temporary: string | undefined;
    let preserveBackup = false;
    try {
      const existing = (await readdir(skillsDir)).find(item => item.toLowerCase() === targetName.toLowerCase());
      if (existing && existing !== targetName) throw new Error(t`技能目录“${existing}”与“${targetName}”大小写冲突，请更换技能名称`);
      if (existing && !request.overwrite) {
        throw new Error(t`全局技能“${targetName}”已存在；如需覆盖更新请传入 overwrite=true，或指定新的 name`);
      }
      if (existing) {
        if (!(await lstat(targetDir)).isDirectory()) throw new Error("现有技能必须是独立的普通目录");
        const entries = await readdir(targetDir, { recursive: true, withFileTypes: true });
        if (entries.some(entry => entry.name.toLowerCase() === "skill.md" && join(entry.parentPath, entry.name) !== join(targetDir, "SKILL.md"))) {
          throw new Error("目标目录中包含其他技能，不能整体替换");
        }
      }

      temporary = await mkdtemp(join(root, ".skillInstall"));
      if (!isWithin(root, temporary)) throw new Error("技能暂存目录无效");
      const staged = join(temporary, "new");
      for (const [rel, content] of stagedFiles) {
        signal?.throwIfAborted();
        const destination = resolve(staged, rel);
        if (!isWithin(staged, destination)) throw new Error("技能资源路径无效");
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, content, { flag: "wx", mode: 0o600 });
      }

      const backup = join(temporary, "previous");
      signal?.throwIfAborted();
      if (existing) await rename(targetDir, backup);
      try {
        await rename(staged, targetDir);
      } catch (error) {
        if (existing) {
          try { await rename(backup, targetDir); }
          catch (restoreError) {
            preserveBackup = true;
            throw new AggregateError([error, restoreError], t`技能更新失败，旧版保留在 ${backup}`);
          }
        }
        throw error;
      }

      recordInstalledAt("skill", targetName);
      enableSkill(targetName);
      notifyMcpResourcesChanged();
      const installedFiles = [...stagedFiles.keys()].sort((left, right) => left === "SKILL.md" ? -1 : right === "SKILL.md" ? 1 : left.localeCompare(right));
      const allLines = normalized.content.split("\n");
      const totalLines = allLines.length;
      const truncated = normalized.content.length > installMainFullLimit;
      return {
        name: targetName,
        displayName: normalized.displayName,
        scope: "global",
        files: installedFiles,
        ...(ignoredFiles.length ? { ignoredFiles: ignoredFiles.sort((left, right) => left.localeCompare(right)) } : {}),
        mainContent: truncated ? truncateByLines(normalized.content, installMainPreviewLimit) : normalized.content,
        mainContentTruncated: truncated,
        totalLines,
        ...(truncated ? { headings: extractMarkdownHeadings(normalized.content) } : {}),
      };
    } finally {
      try {
        if (temporary && !preserveBackup && temporary !== root && isWithin(root, temporary)) {
          await rm(temporary, { recursive: true, force: true }).catch(error => console.warn(`技能安装暂存目录清理失败：${temporary}`, error));
        }
      } finally { release(); }
    }
  }

  return {
    list: scope => {
      const skillsDir = directory();
      return loadAgentSkills(cwd, scope).skills.map(({ name, description, filePath, disableModelInvocation }) => {
        const resolvedScope = skillScope(filePath);
        const topDir = resolvedScope === "global" && isWithin(skillsDir, filePath)
          ? relative(skillsDir, filePath).split(sep)[0] ?? ""
          : "";
        return {
          name,
          displayName: readSkillDisplayName(filePath, name),
          description,
          filePath,
          disableModelInvocation,
          scope: resolvedScope,
          builtin: resolvedScope === "global" && !!topDir && isBuiltin(topDir),
        };
      });
    },
    async read(request, signal) {
      signal?.throwIfAborted();
      const { target, manifest, ...document } = await locate(request);
      if (!(await stat(target)).isFile()) throw new Error("只能读取普通文件");
      const raw = await readFile(target, { encoding: "utf8", signal });
      const lines = raw.split(/\r?\n/);
      const totalLines = lines.length;
      if ((request.offset !== undefined && request.offset > 0) || (request.limit !== undefined && request.limit > 0)) {
        const startLine = Math.min(Math.max(1, request.offset ?? 1), Math.max(1, totalLines));
        const count = Math.max(1, request.limit ?? 200);
        const endLine = Math.min(totalLines, startLine + count - 1);
        return {
          ...document,
          content: lines.slice(startLine - 1, endLine).join("\n"),
          totalLines,
          startLine,
          endLine,
          truncated: startLine > 1 || endLine < totalLines,
        };
      }
      return { ...document, content: raw, totalLines };
    },
    create: (request, signal) => write(request, true, signal),
    update: (request, signal) => write(request, false, signal),
    patch,
    install,
  };
}
