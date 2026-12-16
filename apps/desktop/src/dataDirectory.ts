import { chmod, constants, copyFile, lstat, mkdir, readdir, realpath, realpathSync, stat } from "@wauleflow/file";
import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, resolve, sep, win32 } from "node:path";

const maxMigrationDepth = 64;

export type DesktopDataDirectoryOptions = {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  homeDirectory?: string;
  resourcesDirectory?: string;
};

export type ResolvedDesktopDataDirectory = {
  dataDirectory: string;
  legacyDataDirectory?: string;
  explicit: boolean;
};

export type LegacyDataMigrationReason =
  | "samePath"
  | "nestedPath"
  | "sourceMissing"
  | "sourceUnreadable"
  | "sourceNotDirectory"
  | "sourceEmpty"
  | "targetAlreadyInitialized"
  | "targetNotDirectory"
  | "targetUnwritable"
  | "copied";

export type LegacyDataMigrationResult = {
  migrated: boolean;
  reason: LegacyDataMigrationReason;
  copiedFiles: number;
  skippedEntries: number;
  failedEntries: number;
};

export function isTransientRuntimeEntry(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === "desktopruntime.json"
    || lower === "app.log"
    || lower === ".ds_store"
    || lower === "thumbs.db"
    || /^mcpruntime.*\.json$/.test(lower)
    || lower.endsWith(".lock")
    || /^\.write-.*\.tmp$/.test(lower);
}

function readConfiguredEnv(env: Record<string, string | undefined>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = env[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

export function resolveDesktopDataDirectory(options: DesktopDataDirectoryOptions = {}): ResolvedDesktopDataDirectory {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDirectory = options.homeDirectory ?? homedir();
  const pathApi = platform === "win32" ? win32 : posix;
  const legacyDataDirectory = options.resourcesDirectory && (platform === "darwin" || platform === "win32")
    ? pathApi.resolve(options.resourcesDirectory, platform === "darwin" ? "../../.." : "../..", "data")
    : undefined;

  const configured = readConfiguredEnv(env, "WAULEFLOW_DATA_DIR", "YINGFLOW_DATA_DIR");
  if (configured) {
    const resolvedConfigured = pathApi.resolve(configured);
    // ACT: 旧版桌面进程会把安装目录旁的 data 写入进程环境变量，热更新重启会被子进程继承；
    // 若该值与旧安装目录的 legacyDataDirectory 相同，视为遗留内部环境变量忽略，继续使用标准用户目录并触发无损迁移。
    if (!legacyDataDirectory || !isInheritedLegacyEnvPath(resolvedConfigured, legacyDataDirectory, platform)) {
      return { dataDirectory: resolvedConfigured, explicit: true };
    }
  }

  if (platform === "darwin") {
    return {
      dataDirectory: pathApi.resolve(homeDirectory, "Library", "Application Support", "WauleFlow"),
      legacyDataDirectory,
      explicit: false,
    };
  }

  if (platform === "win32") {
    // ACT: Electrobun 的 Utils.paths.appData 在 Windows 指向 LOCALAPPDATA；这里按标准用户漫游配置目录解析 %AppData%\WauleFlow。
    const configuredAppData = readConfiguredEnv(env, "APPDATA");
    const appDataRoot = configuredAppData && pathApi.isAbsolute(configuredAppData)
      ? configuredAppData
      : pathApi.join(homeDirectory, "AppData", "Roaming");
    return {
      dataDirectory: pathApi.resolve(appDataRoot, "WauleFlow"),
      legacyDataDirectory,
      explicit: false,
    };
  }

  const configuredXdg = readConfiguredEnv(env, "XDG_DATA_HOME");
  const xdgRoot = configuredXdg && pathApi.isAbsolute(configuredXdg) && pathApi.resolve(configuredXdg) !== "/"
    ? pathApi.resolve(configuredXdg)
    : pathApi.join(homeDirectory, ".local", "share");
  return {
    dataDirectory: pathApi.resolve(xdgRoot, "wauleflow/data"),
    explicit: false,
  };
}

function normalizePathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  const pathApi = platform === "win32" ? win32 : posix;
  const resolved = pathApi.resolve(path);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSamePath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  return normalizePathKey(left, platform) === normalizePathKey(right, platform);
}

function isInheritedLegacyEnvPath(configuredPath: string, legacyDataDirectory: string, platform: NodeJS.Platform): boolean {
  if (isSamePath(configuredPath, legacyDataDirectory, platform)) return true;
  if (platform !== process.platform) return false;
  try {
    return isSamePath(realpathSync(configuredPath), realpathSync(legacyDataDirectory), platform);
  } catch {
    return false;
  }
}

function isNestedPath(parent: string, child: string): boolean {
  const offset = relative(normalizePathKey(parent), normalizePathKey(child));
  return offset !== "" && offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

async function hasRealLegacyData(directory: string, depth = 0): Promise<boolean> {
  if (depth > maxMigrationDepth) return false;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (isTransientRuntimeEntry(entry.name) || entry.isSymbolicLink()) continue;
    if (entry.isFile()) return true;
    if (entry.isDirectory()) {
      // 顶层子目录只要包含非瞬时条目（如用户项目、素材或插件），即视为非空用户目录。
      let children;
      try {
        children = await readdir(join(directory, entry.name), { withFileTypes: true });
      } catch {
        continue;
      }
      if (children.some(child => !isTransientRuntimeEntry(child.name) && !child.isSymbolicLink())) return true;
      if (await hasRealLegacyData(join(directory, entry.name), depth + 1)) return true;
    }
  }
  return false;
}

export async function migrateLegacyDataDirectory(sourceDirectory: string, targetDirectory: string): Promise<LegacyDataMigrationResult> {
  const emptyResult = (reason: LegacyDataMigrationReason): LegacyDataMigrationResult => ({
    migrated: false,
    reason,
    copiedFiles: 0,
    skippedEntries: 0,
    failedEntries: 0,
  });

  const normalizedSource = resolve(sourceDirectory);
  const normalizedTarget = resolve(targetDirectory);
  if (isSamePath(normalizedSource, normalizedTarget)) return emptyResult("samePath");
  if (isNestedPath(normalizedSource, normalizedTarget) || isNestedPath(normalizedTarget, normalizedSource)) {
    return emptyResult("nestedPath");
  }

  let sourceInfo;
  try {
    sourceInfo = await stat(normalizedSource);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return emptyResult("sourceMissing");
    console.warn(`读取旧数据目录失败，跳过自动迁移：${normalizedSource}`, error);
    return emptyResult("sourceUnreadable");
  }
  if (!sourceInfo.isDirectory()) return emptyResult("sourceNotDirectory");

  let sourceReal: string;
  try {
    sourceReal = await realpath(normalizedSource);
  } catch (error) {
    console.warn(`解析旧数据目录真实路径失败，跳过自动迁移：${normalizedSource}`, error);
    return emptyResult("sourceUnreadable");
  }

  let targetExists = true;
  try {
    const targetInfo = await stat(normalizedTarget);
    if (!targetInfo.isDirectory()) return emptyResult("targetNotDirectory");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") targetExists = false;
    else {
      console.warn(`读取新数据目录状态失败，跳过自动迁移：${normalizedTarget}`, error);
      return emptyResult("targetUnwritable");
    }
  }

  if (targetExists) {
    let existingTargetReal: string;
    try {
      existingTargetReal = await realpath(normalizedTarget);
    } catch (error) {
      console.warn(`解析新数据目录真实路径失败，跳过自动迁移：${normalizedTarget}`, error);
      return emptyResult("targetUnwritable");
    }
    if (isSamePath(sourceReal, existingTargetReal)) return emptyResult("samePath");
    if (isNestedPath(sourceReal, existingTargetReal) || isNestedPath(existingTargetReal, sourceReal)) {
      return emptyResult("nestedPath");
    }
    let targetEntries: string[];
    try {
      targetEntries = await readdir(normalizedTarget);
    } catch (error) {
      console.warn(`读取新数据目录内容失败，跳过自动迁移：${normalizedTarget}`, error);
      return emptyResult("targetUnwritable");
    }
    const initialized = targetEntries.some(name => name.toLowerCase() === "settings.json" || !isTransientRuntimeEntry(name));
    if (initialized) return emptyResult("targetAlreadyInitialized");
  }

  try {
    await readdir(normalizedSource);
  } catch (error) {
    console.warn(`旧数据目录不可读，跳过自动迁移：${normalizedSource}`, error);
    return emptyResult("sourceUnreadable");
  }
  if (!await hasRealLegacyData(normalizedSource)) return emptyResult("sourceEmpty");

  let targetReal: string;
  try {
    await mkdir(normalizedTarget, { recursive: true, mode: 0o700 });
    targetReal = await realpath(normalizedTarget);
  } catch (error) {
    console.warn(`创建新数据目录失败，跳过自动迁移：${normalizedTarget}`, error);
    return emptyResult("targetUnwritable");
  }
  if (isSamePath(sourceReal, targetReal)) return emptyResult("samePath");
  if (isNestedPath(sourceReal, targetReal) || isNestedPath(targetReal, sourceReal)) {
    return emptyResult("nestedPath");
  }

  // ACT: 全程只读复制旧目录，严禁删除或移动任何旧文件；单文件失败容错记录日志，绝不阻断启动。
  const visitedDirectories = new Set<string>([normalizePathKey(sourceReal)]);
  let copiedFiles = 0;
  let createdDirectories = 0;
  let skippedEntries = 0;
  let failedEntries = 0;

  async function copyTree(currentSource: string, currentTarget: string, depth: number): Promise<void> {
    if (depth > maxMigrationDepth) {
      skippedEntries++;
      return;
    }
    let entries;
    try {
      entries = await readdir(currentSource, { withFileTypes: true });
    } catch (error) {
      failedEntries++;
      console.warn(`读取旧数据子目录失败，已跳过：${currentSource}`, error);
      return;
    }
    if (depth === 0) {
      entries.sort((left, right) => {
        const leftPriority = left.name.toLowerCase() === "settings.json" ? 0 : 1;
        const rightPriority = right.name.toLowerCase() === "settings.json" ? 0 : 1;
        return leftPriority - rightPriority;
      });
    }
    for (const entry of entries) {
      if (isTransientRuntimeEntry(entry.name)) {
        skippedEntries++;
        continue;
      }
      const sourcePath = join(currentSource, entry.name);
      const targetPath = join(currentTarget, entry.name);
      let entryInfo;
      try {
        entryInfo = await lstat(sourcePath);
      } catch (error) {
        failedEntries++;
        console.warn(`读取旧数据条目状态失败，已跳过：${sourcePath}`, error);
        continue;
      }
      if (entryInfo.isSymbolicLink()) {
        skippedEntries++;
        console.warn(`迁移旧数据目录时跳过符号链接：${sourcePath}`);
        continue;
      }
      if (entryInfo.isDirectory()) {
        let entryReal: string;
        try {
          entryReal = await realpath(sourcePath);
        } catch (error) {
          failedEntries++;
          console.warn(`解析旧数据子目录失败，已跳过：${sourcePath}`, error);
          continue;
        }
        const realKey = normalizePathKey(entryReal);
        if (visitedDirectories.has(realKey) || isSamePath(entryReal, targetReal)) {
          skippedEntries++;
          continue;
        }
        visitedDirectories.add(realKey);
        try {
          await mkdir(targetPath, { recursive: true });
          createdDirectories++;
        } catch (error) {
          failedEntries++;
          console.warn(`创建新数据子目录失败，已跳过：${targetPath}`, error);
          continue;
        }
        await copyTree(sourcePath, targetPath, depth + 1);
        continue;
      }
      if (!entryInfo.isFile()) {
        skippedEntries++;
        continue;
      }
      try {
        await copyFile(sourcePath, targetPath, constants.COPYFILE_EXCL);
        if (depth === 0 && entry.name.toLowerCase() === "settings.json" && process.platform !== "win32") {
          await chmod(targetPath, 0o600).catch(() => {});
        }
        copiedFiles++;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          skippedEntries++;
          continue;
        }
        failedEntries++;
        console.warn(`迁移旧数据文件失败，已跳过：${sourcePath}`, error);
      }
    }
  }

  await copyTree(normalizedSource, normalizedTarget, 0);
  const migrated = copiedFiles > 0 || (createdDirectories > 0 && failedEntries === 0);
  console.info(
    `已完成旧数据目录无损迁移（复制 ${copiedFiles} 个文件，跳过 ${skippedEntries} 项，失败 ${failedEntries} 项，原目录已保留）：${normalizedSource} -> ${normalizedTarget}`,
  );
  return {
    migrated,
    reason: "copied",
    copiedFiles,
    skippedEntries,
    failedEntries,
  };
}
