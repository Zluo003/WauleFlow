import { createReadStream, createWriteStream, existsSync, lstatSync, mkdir, mkdtemp, readFileSync, realpath, rename, rm } from "@wauleflow/file";
import type { updateSnapshot } from "@wauleflow/server/desktop";
import { t } from "@wauleflow/server/i18n";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createZstdDecompress } from "node:zlib";
import { openMacInstaller, verifyMacInstaller } from "./macInstaller";
import {
  downloadPackage,
  downloadRawStream,
  matches,
  packageAssetName,
  readArchiveChecksum,
  readInstalledVersion,
  readPackageManifest,
  validAsset,
  type archiveChecksum,
  type packageAsset,
  type versionInfo,
} from "./packageDownload";

const execFileAsync = promisify(execFile);

type pkgTarget = {
  mode: "pkg";
  version: string;
  hash: string;
  pkg: packageAsset;
  path: string;
  baseUrl: string;
};

type archiveTarget = {
  mode: "archive";
  version: string;
  hash: string;
  archiveFile: string;
  checksum: archiveChecksum;
  stagedDir: string;
  stagedAppPath: string;
  baseUrl: string;
};

type macUpdateTarget = pkgTarget | archiveTarget;
type macUpdateLifecycle = { quit(): void };

const archiveFilePattern = (arch: string) => new RegExp(`^stable-macos-${arch}-[a-zA-Z0-9._-]+\\.tar\\.zst$`);

function matchesStagedAppVersion(appPath: string, expectedVersion: string, expectedHash: string): boolean {
  try {
    const stat = lstatSync(appPath, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return false;
    const raw = readFileSync(join(appPath, "Contents/Resources/version.json"), "utf8");
    const info = JSON.parse(raw);
    return info?.identifier === "com.wauleflow.desktop"
      && info.channel === "stable"
      && info.version === expectedVersion
      && info.hash === expectedHash;
  } catch {
    return false;
  }
}

async function hasValidCodeSignature(appPath: string): Promise<boolean> {
  if (!existsSync(join(appPath, "Contents/_CodeSignature"))) return false;
  try {
    await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], {
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
      timeout: 60_000,
      maxBuffer: 64 * 1024,
    });
    return true;
  } catch {
    return false;
  }
}

async function verifyTarEntriesSafe(tarPath: string): Promise<void> {
  const { stdout } = await execFileAsync("/usr/bin/tar", ["-tf", tarPath], {
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const lines = stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error(t`更新归档内容为空`);
  for (const entry of lines) {
    const normalized = entry.replace(/^\.\//, "");
    if (entry.startsWith("/") || normalized.split("/").includes("..") || !normalized.startsWith("WauleFlow.app")) {
      throw new Error(t`更新归档包含非法路径`);
    }
  }
}

async function decompressAndVerifyTar(zstPath: string, tarPath: string, checksum: archiveChecksum): Promise<void> {
  const digest = createHash("sha256");
  let tarSize = 0;
  await pipeline(
    createReadStream(zstPath),
    createZstdDecompress(),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        tarSize += chunk.length;
        if (tarSize > checksum.tarSize) return callback(new Error(t`更新包解压体积与校验清单不一致`));
        digest.update(chunk);
        callback(null, chunk);
      },
    }),
    createWriteStream(tarPath, { flags: "wx", mode: 0o600 }),
  );
  if (tarSize !== checksum.tarSize || digest.digest("hex") !== checksum.tarSha256) {
    throw new Error(t`更新包校验失败`);
  }
}

export default function createMacPkgUpdater(resourcesDirectory: string, lifecycle?: macUpdateLifecycle) {
  const cache = join(homedir(), "Library/Caches/com.wauleflow.desktop.pkgUpdates");
  let local: versionInfo;
  let target: macUpdateTarget | undefined;
  let busy = false;
  let state = { version: "", hash: "", updateAvailable: false, updateReady: false, error: "" };
  let updateProgress: updateSnapshot["updateProgress"];

  async function getLocalInfo() {
    local ??= readInstalledVersion(resourcesDirectory, ["stable", "dev", "canary"]);
    return local;
  }

  function checkRunningVersion() {
    const installed = readInstalledVersion(resourcesDirectory, ["stable"]);
    if (installed.hash === local.hash && installed.version === local.version) return;
    target = undefined;
    state.updateAvailable = false;
    state.updateReady = false;
    throw new Error(t`磁盘上的 WauleFlow 已更新，请退出并重新打开应用。`);
  }

  function hasPrivateCache() {
    const dir = lstatSync(cache, { throwIfNoEntry: false });
    if (!dir) return false;
    if (!dir.isDirectory() || dir.uid !== process.getuid!() || (dir.mode & 0o077)) throw new Error(t`更新缓存目录权限无效`);
    return true;
  }

  async function matchesPkgCache(next: pkgTarget) {
    if (!hasPrivateCache()) return false;
    const stat = lstatSync(next.path, { throwIfNoEntry: false });
    return stat?.isFile() && stat.uid === process.getuid!() && !(stat.mode & 0o077)
      && await matches(next.path, next.pkg.sha256, next.pkg.size);
  }

  function matchesArchiveCache(next: archiveTarget) {
    if (!hasPrivateCache()) return false;
    return matchesStagedAppVersion(next.stagedAppPath, next.version, next.hash);
  }

  async function checkForUpdate() {
    if (busy) throw new Error(t`已有更新任务正在执行`);
    busy = true;
    target = undefined;
    state = { version: "", hash: "", updateAvailable: false, updateReady: false, error: "" };
    try {
      const info = await getLocalInfo();
      if (info.channel !== "stable") return state;
      checkRunningVersion();
      const baseUrl = info.baseUrl;
      const next = await readPackageManifest(info, "macos");
      state.version = next.version;
      state.hash = next.hash;
      // 同版本也可能发布新构建；只有已安装相同构建才跳过更新。
      if (next.hash === info.hash) return state;

      if (next.pkg !== undefined) {
        if (!validAsset(next.pkg, `wauleflow-${next.version}-macos-${process.arch}.pkg`)) {
          throw new Error(t`更新清单不匹配当前应用`);
        }
        const release: pkgTarget = {
          mode: "pkg",
          version: next.version,
          hash: next.hash,
          pkg: next.pkg,
          path: join(cache, `${next.pkg.sha256}.pkg`),
          baseUrl,
        };
        if (await matchesPkgCache(release)) {
          await verifyMacInstaller(release.path, resourcesDirectory, release);
          state.updateReady = true;
        }
        target = release;
        state.updateAvailable = true;
        return state;
      }

      const archiveFile = typeof next.artifact?.file === "string" ? next.artifact.file : "";
      if (!archiveFile || !archiveFilePattern(process.arch).test(archiveFile)) {
        throw new Error(t`请前往 WauleFlow 官方发布页下载适合当前系统的完整安装包，关闭客户端后重新安装。`);
      }
      const checksum = await readArchiveChecksum(info, "macos", next.hash);
      const stagedDir = join(cache, `staged-${next.hash}`);
      const release: archiveTarget = {
        mode: "archive",
        version: next.version,
        hash: next.hash,
        archiveFile,
        checksum,
        stagedDir,
        stagedAppPath: join(stagedDir, "WauleFlow.app"),
        baseUrl,
      };
      if (matchesArchiveCache(release)) {
        state.updateReady = true;
      }
      target = release;
      state.updateAvailable = true;
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
    } finally { busy = false; }
    return state;
  }

  async function downloadUpdate() {
    if (busy) throw new Error(t`已有更新任务正在执行`);
    if (!target || !state.updateAvailable || target.baseUrl !== local.baseUrl) throw new Error(t`暂无可安装的更新`);
    busy = true;
    state.error = "";
    state.updateReady = false;
    let staging: string | undefined;
    try {
      await mkdir(cache, { recursive: true, mode: 0o700 });
      if (target.mode === "pkg") {
        if (await matchesPkgCache(target)) {
          await verifyMacInstaller(target.path, resourcesDirectory, target);
        } else {
          staging = await mkdtemp(join(cache, "download-"));
          const path = join(staging, target.pkg.file);
          const alias = `stable-macos-${process.arch}-${target.hash}.pkg`;
          await downloadPackage(target.baseUrl, target.pkg, packageAssetName(target.baseUrl, alias, target.pkg.file), path, progress => { updateProgress = progress; });
          await verifyMacInstaller(path, resourcesDirectory, target);
          await rename(path, target.path);
        }
        state.updateReady = true;
        return;
      }

      // .app.tar.zst 热升级路径
      if (!matchesArchiveCache(target)) {
        staging = await mkdtemp(join(cache, "download-"));
        const zstPath = join(staging, "bundle.tar.zst");
        const tarPath = join(staging, "bundle.tar");
        const extractDir = join(staging, "extract");
        await mkdir(extractDir, { recursive: true, mode: 0o700 });

        await downloadRawStream(target.baseUrl, target.archiveFile, zstPath, progress => { updateProgress = progress; });
        updateProgress = { phase: "preparing", received: target.checksum.tarSize, total: target.checksum.tarSize };

        await decompressAndVerifyTar(zstPath, tarPath, target.checksum);
        await verifyTarEntriesSafe(tarPath);

        await execFileAsync("/usr/bin/tar", ["-xf", tarPath, "-C", extractDir, "--no-same-owner"], {
          env: { ...process.env, LC_ALL: "C", LANG: "C" },
          timeout: 180_000,
          maxBuffer: 2 * 1024 * 1024,
        });

        const extractedAppPath = join(extractDir, "WauleFlow.app");
        if (!matchesStagedAppVersion(extractedAppPath, target.version, target.hash)) {
          throw new Error(t`更新包版本与清单不一致`);
        }

        await execFileAsync("/usr/bin/xattr", ["-cr", extractedAppPath], { timeout: 30_000 }).catch(() => undefined);

        const currentAppPath = resolve(resourcesDirectory, "../..");
        const shouldVerifySignature = existsSync(join(extractedAppPath, "Contents/_CodeSignature"))
          || await hasValidCodeSignature(currentAppPath);
        if (shouldVerifySignature && !await hasValidCodeSignature(extractedAppPath)) {
          throw new Error(t`更新包代码签名校验失败`);
        }

        await rm(target.stagedDir, { recursive: true, force: true });
        await mkdir(target.stagedDir, { recursive: true, mode: 0o700 });
        await rename(extractedAppPath, target.stagedAppPath);
      }

      state.updateReady = true;
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      busy = false;
      updateProgress = undefined;
      if (staging) await rm(staging, { recursive: true, force: true });
    }
  }

  async function applyUpdate() {
    if (busy) throw new Error(t`已有更新任务正在执行`);
    if (!target || !state.updateReady || target.baseUrl !== local.baseUrl) throw new Error(t`请先下载当前版本的更新包`);
    busy = true;
    state.error = "";
    try {
      checkRunningVersion();
      if (target.mode === "pkg") {
        if (!await matchesPkgCache(target)) {
          state.updateReady = false;
          throw new Error(t`更新包校验失败`);
        }
        await openMacInstaller(target.path, resourcesDirectory, target);
        return;
      }

      if (!matchesArchiveCache(target)) {
        state.updateReady = false;
        throw new Error(t`更新包校验失败`);
      }

      const currentAppPath = await realpath(resolve(resourcesDirectory, "../.."));
      if (!currentAppPath.endsWith(".app") || /[\r\n]/.test(currentAppPath)) {
        throw new Error(t`无法定位当前应用安装目录，请下载完整安装包重新安装`);
      }
      const backupAppPath = join(dirname(currentAppPath), `.WauleFlow.previous-${target.hash}.app`);
      const parentPid = [process.env.ELECTROBUN_LAUNCHER_PID, String(process.pid)]
        .map(Number)
        .find(pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff) ?? process.pid;

      const swapScript = [
        'pid="$1"; staged="$2"; target_app="$3"; backup="$4";',
        'i=0; while kill -0 "$pid" 2>/dev/null; do i=$((i+1)); if [ "$i" -ge 300 ]; then exit 1; fi; sleep 0.2; done;',
        'rm -rf "$backup" 2>/dev/null || true;',
        'if ! mv "$target_app" "$backup"; then exit 1; fi;',
        'if ! mv "$staged" "$target_app" 2>/dev/null; then',
        '  if ! /usr/bin/ditto "$staged" "$target_app"; then',
        '    rm -rf "$target_app" 2>/dev/null || true;',
        '    mv "$backup" "$target_app" 2>/dev/null || true;',
        '    exit 1;',
        '  fi;',
        '  rm -rf "$staged" 2>/dev/null || true;',
        'fi;',
        'rm -rf "$backup" 2>/dev/null || true;',
        '/usr/bin/open -n "$target_app" >/dev/null 2>&1 || true;',
      ].join(" ");

      const child = spawn(
        "/bin/sh",
        ["-c", swapScript, "wauleflow-mac-updater", String(parentPid), target.stagedAppPath, currentAppPath, backupAppPath],
        { detached: true, stdio: "ignore" },
      );
      child.unref();

      setTimeout(() => {
        lifecycle?.quit();
      }, 150);
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error);
      throw error;
    } finally { busy = false; }
  }

  return {
    get usesSystemInstaller() {
      return target?.mode === "pkg";
    },
    getLocalInfo,
    checkForUpdate,
    updateInfo: () => ({ ...state, updateProgress }),
    downloadUpdate,
    applyUpdate,
  };
}
