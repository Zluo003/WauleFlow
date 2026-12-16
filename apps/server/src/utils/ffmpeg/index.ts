import { t, translateError, translateMessage } from "@/lib/i18n";
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { access, constants, stat } from "@wauleflow/file";
import { build, createFfmpeg, downloadSources, executeFfmpegInWorker, getToolStatus, installFfmpeg, readVersionInWorker, target } from "@wauleflow/ffmpeg";
import type { BrowserFfmpegRequest, DownloadState, FfmpegMode, FfmpegRemoteEvent, SourceId } from "@wauleflow/ffmpeg";
import conf from "@/utils/conf";
import { getRuntimePlatform } from "@/lib/platform";

const directory = join(dirname(conf.path), "ffmpeg", target);
let cachedLoginShellPath: Promise<string> | undefined;

function readEnvValue(key: string) {
  if (process.platform !== "win32") return process.env[key];
  const upper = key.toUpperCase();
  const entry = Object.entries(process.env).find(([name]) => name.toUpperCase() === upper);
  return entry?.[1];
}

function resolveLoginShellPath() {
  if (process.platform === "win32") return Promise.resolve("");
  // ACT: 桌面 GUI 应用启动时 PATH 通常仅含 /usr/bin:/bin，缓存一次登录 shell PATH 以发现 Homebrew 等用户安装的 FFmpeg。
  cachedLoginShellPath ??= new Promise<string>(resolvePath => {
    const shell = process.env.SHELL?.trim() || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
    execFile(shell, ["-lc", 'printf "%s" "$PATH"'], {
      encoding: "utf8",
      timeout: 2000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    }, (error, stdout) => {
      if (error || !stdout) return resolvePath("");
      const lines = stdout.trim().split(/\r?\n/);
      resolvePath(lines.at(-1)?.trim() ?? "");
    });
  });
  return cachedLoginShellPath;
}

async function findSystemExecutable(name: "ffmpeg" | "ffprobe") {
  const executable = process.platform === "win32" ? `${name}.exe` : name;
  const searchDirs: string[] = [];
  const envPath = readEnvValue("PATH") ?? "";
  if (envPath) searchDirs.push(...envPath.split(delimiter).filter(Boolean));
  if (process.platform === "win32") {
    const localAppData = readEnvValue("LOCALAPPDATA");
    const programData = readEnvValue("ProgramData");
    if (localAppData) searchDirs.push(join(localAppData, "Microsoft", "WinGet", "Links"));
    if (programData) searchDirs.push(join(programData, "chocolatey", "bin"));
    searchDirs.push(join(homedir(), "scoop", "shims"), "C:\\ffmpeg\\bin");
  } else {
    const loginPath = await resolveLoginShellPath();
    if (loginPath) searchDirs.push(...loginPath.split(delimiter).filter(part => part.startsWith("/")));
    searchDirs.push(
      "/opt/homebrew/bin",
      "/usr/local/bin",
      join(homedir(), ".local", "bin"),
      "/opt/local/bin",
      "/usr/bin",
      "/bin",
    );
  }
  const mode = process.platform === "win32" ? constants.F_OK : constants.X_OK;
  for (const dir of new Set(searchDirs)) {
    const candidate = join(dir, executable);
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, mode);
      return candidate;
    } catch {
      // 尝试下一个候选目录。
    }
  }
  return null;
}

async function resolveFallbackSystemTool<T extends { path: string | null; origin: "download" | "system" | null; version: string | null; error: string | null }>(
  name: "ffmpeg" | "ffprobe",
  current: T,
) {
  if (current.path) return current;
  const found = await findSystemExecutable(name);
  if (!found) return current;
  try {
    return { path: found, origin: "system" as const, version: await readVersionInWorker(found, name), error: null };
  } catch (error) {
    return { path: found, origin: "system" as const, version: null, error: translateError(error) };
  }
}
let download: DownloadState = { phase: "idle", received: 0 };
let downloadError: unknown;
// ACT: 沿用 server 单进程模型，每次只下载一套程序；不持久化运行中的任务。
let controller: AbortController | undefined;
const requiredListeners = new Set<() => void>();
const progressListeners = new Set<() => void>();
let lastNotification = 0;

export function onProgress(listener: () => void) {
  progressListeners.add(listener);
  return () => { progressListeners.delete(listener); };
}

function reportDownload(next: DownloadState) {
  const changed = download.phase !== next.phase || download.file !== next.file;
  download = next;
  if (!changed && Date.now() - lastNotification < 500) return;
  lastNotification = Date.now();
  for (const listener of progressListeners) listener();
}

export function onRequired(listener: () => void) {
  requiredListeners.add(listener);
  return () => { requiredListeners.delete(listener); };
}

export async function prepareWorkspaceFfmpeg(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { tools } = await getStatus();
  signal?.throwIfAborted();
  if (!tools.ffmpeg.path || tools.ffmpeg.error || !tools.ffprobe.path || tools.ffprobe.error) {
    for (const listener of requiredListeners) listener();
    throw Object.assign(new Error("当前操作需要 FFmpeg，请在插件市场下载安装或配置可用版本后重试。"), {
      name: "FfmpegRequiredError", code: "FFMPEG_REQUIRED", status: 424,
    });
  }
  return { ffmpeg: tools.ffmpeg.path, ffprobe: tools.ffprobe.path };
}

export async function createWorkspaceFfmpeg(cwd: string, signal?: AbortSignal) {
  const paths = await prepareWorkspaceFfmpeg(signal);
  const ffmpeg = createFfmpeg(cwd);
  ffmpeg.setFfmpegPath(paths.ffmpeg);
  ffmpeg.setFfprobePath(paths.ffprobe);
  return ffmpeg;
}

export async function executeWorkspaceFfmpeg(
  cwd: string,
  request: BrowserFfmpegRequest,
  emit: (event: FfmpegRemoteEvent) => void,
  signal = new AbortController().signal,
  paths?: Awaited<ReturnType<typeof prepareWorkspaceFfmpeg>>,
) {
  const tools = paths ?? await prepareWorkspaceFfmpeg(signal);
  await executeFfmpegInWorker(cwd, tools, request, emit, signal);
}

export function getProgress() {
  return download.error ? { ...download, error: translateError(downloadError ?? download.error) } : download;
}

export async function getStatus() {
  const raw = conf.get("settings", {}).ffmpeg;
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const mode: FfmpegMode = value.mode === "download" || value.mode === "system" ? value.mode : "auto";
  const source = downloadSources.find(item => item.id === value.source)?.id ?? "npmmirror";
  const rawTools = await getToolStatus(directory, mode, translateError);
  const tools = mode === "download"
    ? rawTools
    : {
      ffmpeg: await resolveFallbackSystemTool("ffmpeg", rawTools.ffmpeg),
      ffprobe: await resolveFallbackSystemTool("ffprobe", rawTools.ffprobe),
    };
  return {
    platform: getRuntimePlatform().os,
    arch: process.arch,
    target,
    supported: Boolean(build),
    directory,
    version: build?.version ?? "",
    sources: downloadSources.map(({ id, label, description, available, homepage }) => ({ id, label: translateMessage(label), description: translateMessage(description), available, homepage })),
    config: { mode, source },
    tools: { ffmpeg: { ...tools.ffmpeg, error: tools.ffmpeg.error ? translateMessage(tools.ffmpeg.error) : null },
      ffprobe: { ...tools.ffprobe, error: tools.ffprobe.error ? translateMessage(tools.ffprobe.error) : null } },
    download: getProgress(),
  };
}

export function startDownload(source: SourceId) {
  if (controller) throw Object.assign(new Error("正在下载，请等待完成或取消后再试"), { status: 409 });
  if (!downloadSources.some(item => item.id === source && item.available)) throw Object.assign(new Error("此下载源暂不可用，请选择其他下载源"), { status: 400 });
  if (!build) throw Object.assign(new Error(t`暂不支持自动下载 ${target} 版本`), { status: 400 });
  const active = new AbortController();
  controller = active;
  downloadError = undefined;
  reportDownload({ phase: "downloading", received: 0 });
  void installFfmpeg(directory, source, active.signal, reportDownload).then(() => {
    reportDownload({ phase: "completed", received: 0 });
  }).catch((error: unknown) => {
    downloadError = error;
    reportDownload(active.signal.aborted
      ? { phase: "cancelled", received: 0 }
      : { phase: "error", received: 0, error: error instanceof Error ? error.message : String(error) });
  }).finally(() => { controller = undefined; });
  return getProgress();
}

export function cancelDownload() {
  if (download.phase !== "installing") controller?.abort();
  return getProgress();
}
