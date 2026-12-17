import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdir, readdir, readFile, stat, writeAtomic } from "@wauleflow/file";
import { z } from "zod";
import { validateSourcePolicy } from "./sourcePolicy";

export type KilnRenderResult = { glb: Buffer; tris: number; meta: Record<string, unknown>; warnings: string[]; artifactGlbSha256: string; buildCache?: { key: string; hit: boolean }; [key: string]: unknown };
type KilnControls = { deadlineMs?: number; maxGlbBytes?: number; maxResponseBytes?: number; signal?: AbortSignal };
type KilnContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type KilnHost = {
  defs: { name: string; description: string; inputSchema: unknown }[];
  callTool(name: string, args: Record<string, unknown>, request: { signal: AbortSignal }): Promise<{ content: KilnContent[]; isError?: boolean }>;
};
export type KilnRuntime = {
  mcp: { createKilnToolHost(context: Record<string, unknown>): KilnHost };
  cache: { createCachedEvaluatorPort(evaluator: { render: typeof evaluateKiln }, options: { cache: { get(key: string): Promise<KilnRenderResult | undefined>; put(key: string, result: KilnRenderResult): Promise<void> }; identity(): string }): { render: typeof evaluateKiln } };
  views: { MemoryCaptureCache: new (maxBytes: number) => unknown };
  evaluator: {
    sanitizedEvaluatorEnv(): NodeJS.ProcessEnv;
    decodeEvaluatorResultV2(json: string, maxBytes: number, requestId: string): { ok: true; render: KilnRenderResult } | { ok: false; error: { message: string } };
  };
  helperNames: ReadonlySet<string>;
  nodePath: string;
  nodeVersion: string;
  toJsonSchema(schema: unknown): Record<string, unknown>;
};

type ParsedNodeVersion = { raw: string; major: number; minor: number; patch: number };
type NodeCandidateResult = { path: string; version: string };
type OldNodeRecord = { path: string; version: ParsedNodeVersion };

const minNodeMajor = 22;
const minNodeMinor = 2;
const nodeBinaryName = process.platform === "win32" ? "node.exe" : "node";
const nodeProbeScript = "process.stdout.write(JSON.stringify({v:process.version,p:process.execPath}))";
const toolDirectory = dirname(fileURLToPath(import.meta.url));
const resourceDirectory = join(toolDirectory, "pluginResources", "wauleDirector");
const bridgePath = join(resourceDirectory, "evaluatorBridge.mjs");
export const kilnVersion = "1.10.1";
const runtimePackage = { private: true, type: "module", dependencies: { "@instruktlabs/kiln": kilnVersion } };
const bridgeSource = `import {createInterface} from "node:readline";
import {renderGLBViaSubprocess,encodeRenderResultV2} from "@instruktlabs/kiln/evaluator";
const controller = new AbortController();
const lines = createInterface({input:process.stdin,crlfDelay:Infinity});
let started = false;
let inputBytes = 0;
lines.on("line", line => {
  inputBytes += Buffer.byteLength(line);
  if(inputBytes > 1024*1024){controller.abort();process.exitCode=1;lines.close();process.stdin.destroy();return;}
  let input;
  try {input=JSON.parse(line);} catch {controller.abort();process.exitCode=1;lines.close();process.stdin.destroy();return;}
  if(input.cancel===true){controller.abort();return;}
  if(started){controller.abort();return;}
  started=true;
  void (async()=>{
    try {
      const result=await renderGLBViaSubprocess(input.code,input.options,{...input.controls,signal:controller.signal,maxHeapMb:512});
      if(result.tris>50000) throw new Error("模型超过 50000 个三角形，请降低几何细分或拆分资产");
      process.stdout.write(JSON.stringify(encodeRenderResultV2("wauleflowKiln",result)));
    } catch(error) {
      process.exitCode=1;
      process.stderr.write(error instanceof Error?error.message:"Kiln 编译失败");
    } finally {lines.close();process.stdin.destroy();}
  })();
});
lines.on("close",()=>{if(!started)process.exitCode=1;});
process.once("SIGTERM",()=>controller.abort());
`;

let runtime: Promise<KilnRuntime> | undefined;
let preparation: Promise<KilnRuntime> | undefined;
let compileTail: Promise<void> = Promise.resolve();

function parseNodeVersion(text: string): ParsedNodeVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text.trim());
  if (!match) return undefined;
  return { raw: text.trim().startsWith("v") ? text.trim() : `v${text.trim()}`, major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function meetsMinNodeVersion(version: ParsedNodeVersion) {
  return version.major > minNodeMajor || (version.major === minNodeMajor && version.minor >= minNodeMinor);
}

function compareVersionsDesc(left: ParsedNodeVersion, right: ParsedNodeVersion) {
  return right.major - left.major || right.minor - left.minor || right.patch - left.patch;
}

function compareDirectoryVersionDesc(left: string, right: string) {
  const leftVersion = parseNodeVersion(left);
  const rightVersion = parseNodeVersion(right);
  if (leftVersion && rightVersion) return compareVersionsDesc(leftVersion, rightVersion);
  if (leftVersion) return -1;
  if (rightVersion) return 1;
  return right.localeCompare(left);
}

function pathList(value: string | undefined) {
  return (value ?? "").split(delimiter).map(item => item.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

function currentEnvPath() {
  if (process.platform === "win32") {
    const values = [process.env.PATH, process.env.Path].filter((value): value is string => Boolean(value));
    return [...new Set(values.flatMap(pathList))];
  }
  return [...new Set(pathList(process.env.PATH))];
}

async function isRegularFile(path: string) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function scanVersionedDirectories(baseDirectory: string, relativeSuffix: readonly string[]) {
  let entries: string[];
  try {
    entries = await readdir(baseDirectory);
  } catch {
    return [];
  }
  return entries
    .sort(compareDirectoryVersionDesc)
    .map(entry => join(baseDirectory, entry, ...relativeSuffix, nodeBinaryName));
}

async function collectCommonNodeCandidates() {
  const home = homedir();
  const candidates: string[] = [];
  const addFile = (path: string | undefined) => {
    if (path?.trim()) candidates.push(path.trim());
  };
  const addDir = (directory: string | undefined) => {
    if (directory?.trim()) candidates.push(join(directory.trim(), nodeBinaryName));
  };

  // Layer 0: 显式指定优先。
  addFile(process.env.WAULEFLOW_NODE_PATH);
  addFile(process.env.KILN_NODE_PATH);

  // Layer 1: 当前 PATH 全部目录（不只取首个，避免旧版 Node 挡住新版）。
  for (const directory of currentEnvPath()) addDir(directory);

  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
    const appData = process.env.APPDATA || join(home, "AppData", "Roaming");
    const programData = process.env.ProgramData || "C:\\ProgramData";
    const nvmHome = process.env.NVM_HOME || join(appData, "nvm");
    const voltaHome = process.env.VOLTA_HOME || join(home, ".volta");
    const fnmDir = process.env.FNM_DIR || join(appData, "fnm");
    const miseData = process.env.MISE_DATA_DIR || join(localAppData, "mise");

    addDir(process.env.NVM_SYMLINK);
    addDir(process.env.FNM_MULTISHELL_PATH);
    addDir(join(programFiles, "nodejs"));
    addDir(join(programFilesX86, "nodejs"));
    addDir(join(localAppData, "Programs", "nodejs"));
    addDir(join(voltaHome, "bin"));
    addDir(join(home, "scoop", "shims"));
    addDir(join(home, "scoop", "apps", "nodejs", "current"));
    addDir(join(home, "scoop", "apps", "nodejs-lts", "current"));
    addDir(join(programData, "chocolatey", "bin"));
    addDir(join(miseData, "shims"));
    addDir(join(home, ".local", "bin"));

    const versioned = await Promise.all([
      scanVersionedDirectories(nvmHome, []),
      scanVersionedDirectories(join(fnmDir, "node-versions"), ["installation"]),
      scanVersionedDirectories(join(home, ".fnm", "node-versions"), ["installation"]),
      scanVersionedDirectories(join(localAppData, "fnm_multishells"), []),
      scanVersionedDirectories(join(localAppData, "Volta", "tools", "image", "node"), []),
      scanVersionedDirectories(join(miseData, "installs", "node"), []),
    ]);
    for (const group of versioned) candidates.push(...group);
  } else {
    const nvmDir = process.env.NVM_DIR || join(home, ".nvm");
    const voltaHome = process.env.VOLTA_HOME || join(home, ".volta");
    const fnmDir = process.env.FNM_DIR;
    const asdfData = process.env.ASDF_DATA_DIR || join(home, ".asdf");
    const miseData = process.env.MISE_DATA_DIR || join(home, ".local", "share", "mise");
    const nodenvRoot = process.env.NODENV_ROOT || join(home, ".nodenv");
    const protoHome = process.env.PROTO_HOME || join(home, ".proto");
    const nPrefix = process.env.N_PREFIX || "/usr/local";

    addDir(process.env.NVM_BIN);
    addDir(process.env.FNM_MULTISHELL_PATH);
    addDir(process.env.HOMEBREW_PREFIX ? join(process.env.HOMEBREW_PREFIX, "bin") : undefined);
    addDir(join(home, ".local", "bin"));
    addDir("/opt/homebrew/bin");
    addDir("/usr/local/bin");
    addDir("/opt/homebrew/opt/node/bin");
    addDir("/opt/homebrew/opt/node@24/bin");
    addDir("/opt/homebrew/opt/node@22/bin");
    addDir("/usr/local/opt/node/bin");
    addDir("/usr/local/opt/node@24/bin");
    addDir("/usr/local/opt/node@22/bin");
    addDir("/opt/local/bin");
    addDir("/usr/bin");
    addDir("/snap/bin");
    addDir(join(voltaHome, "bin"));
    addDir(join(asdfData, "shims"));
    addDir(join(miseData, "shims"));
    addDir(join(nodenvRoot, "shims"));
    addDir(join(protoHome, "shims"));
    addDir(join(home, ".npm-global", "bin"));
    addDir(join(nPrefix, "bin"));

    const versioned = await Promise.all([
      scanVersionedDirectories(join(nvmDir, "versions", "node"), ["bin"]),
      ...(fnmDir ? [scanVersionedDirectories(join(fnmDir, "node-versions"), ["installation", "bin"])] : []),
      scanVersionedDirectories(join(home, ".fnm", "node-versions"), ["installation", "bin"]),
      scanVersionedDirectories(join(home, "Library", "Application Support", "fnm", "node-versions"), ["installation", "bin"]),
      scanVersionedDirectories(join(home, ".local", "share", "fnm", "node-versions"), ["installation", "bin"]),
      scanVersionedDirectories(join(asdfData, "installs", "nodejs"), ["bin"]),
      scanVersionedDirectories(join(miseData, "installs", "node"), ["bin"]),
      scanVersionedDirectories(join(nodenvRoot, "versions"), ["bin"]),
      scanVersionedDirectories(join(voltaHome, "tools", "image", "node"), ["bin"]),
      scanVersionedDirectories(join(protoHome, "tools", "node"), ["bin"]),
      scanVersionedDirectories(join(nPrefix, "n", "versions", "node"), ["bin"]),
    ]);
    for (const group of versioned) candidates.push(...group);
  }

  return [...new Set(candidates)];
}

async function runTextCommand(command: string[], env: Record<string, string | undefined>, timeoutMs: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", env, windowsHide: true });
  let timedOut = false;
  const kill = () => { try { child.kill(); } catch { /* 进程可能已退出。 */ } };
  const onAbort = () => kill();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
  try {
    const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    signal?.throwIfAborted();
    if (timedOut || exitCode !== 0) return undefined;
    return stdout;
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function probeShellPath(shell: string, interactive: boolean, signal?: AbortSignal) {
  if (!isAbsolute(shell) || !await isRegularFile(shell)) return [];
  const marker = `__WF_NODE_PATH_${randomUUID().replaceAll("-", "")}__`;
  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: process.env.HOME || homedir(),
    TERM: "dumb",
    ZSH_DISABLE_COMPFIX: "true",
  };
  const flag = interactive ? "-ilc" : "-lc";
  const output = await runTextCommand([shell, flag, `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`], env, 2500, signal);
  if (!output) return [];
  const start = output.indexOf(marker);
  if (start === -1) return [];
  const end = output.indexOf(marker, start + marker.length);
  if (end === -1) return [];
  return pathList(output.slice(start + marker.length, end));
}

async function probeNodeCandidate(
  candidate: string,
  extraPathDirs: readonly string[],
  signal?: AbortSignal,
): Promise<{ ok: true; node: NodeCandidateResult } | { ok: false; tooOld?: OldNodeRecord }> {
  signal?.throwIfAborted();
  if (!await isRegularFile(candidate)) return { ok: false };
  const mergedPath = [...new Set([dirname(candidate), ...extraPathDirs, ...currentEnvPath()])].join(delimiter);
  const probeEnv: Record<string, string | undefined> = {
    ...process.env,
    HOME: process.env.HOME || homedir(),
    PATH: mergedPath,
    ...(process.platform === "win32" ? { Path: mergedPath } : {}),
  };
  const output = await runTextCommand([candidate, "-e", nodeProbeScript], probeEnv, 5000, signal);
  if (!output) return { ok: false };
  let parsed: { v?: unknown; p?: unknown };
  try {
    parsed = JSON.parse(output);
  } catch {
    return { ok: false };
  }
  if (typeof parsed.v !== "string") return { ok: false };
  const version = parseNodeVersion(parsed.v);
  if (!version) return { ok: false };
  if (!meetsMinNodeVersion(version)) return { ok: false, tooOld: { path: candidate, version } };
  // 穿透 volta/asdf/mise/nodenv 等 shim，拿到真实原生 Node 二进制路径，确保 sanitizedEvaluatorEnv 下稳定启动。
  const resolved = typeof parsed.p === "string" && parsed.p.trim() && await isRegularFile(parsed.p.trim())
    ? parsed.p.trim()
    : candidate;
  return { ok: true, node: { path: resolved, version: version.raw } };
}

export async function resolveNodeExecutable(signal?: AbortSignal): Promise<NodeCandidateResult> {
  signal?.throwIfAborted();
  const seen = new Set<string>();
  let highestTooOld: OldNodeRecord | undefined;
  const recordTooOld = (record: OldNodeRecord | undefined) => {
    if (!record) return;
    if (!highestTooOld || compareVersionsDesc(record.version, highestTooOld.version) < 0) highestTooOld = record;
  };
  const tryCandidates = async (candidates: readonly string[], extraPathDirs: readonly string[], phase: "static" | "shell") => {
    for (const candidate of candidates) {
      const normalized = process.platform === "win32" ? candidate.toLowerCase() : candidate;
      const key = `${phase}:${normalized}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const probed = await probeNodeCandidate(candidate, extraPathDirs, signal);
      if (probed.ok) return probed.node;
      recordTooOld(probed.tooOld);
    }
    return undefined;
  };

  const commonCandidates = await collectCommonNodeCandidates();
  const foundCommon = await tryCandidates(commonCandidates, [], "static");
  if (foundCommon) return foundCommon;

  // macOS/Linux GUI 启动时 PATH 极短；静态目录未命中时探测用户登录 shell PATH（覆盖自定义目录和 ~/.zshrc）。
  if (process.platform !== "win32") {
    const shells = [...new Set([process.env.SHELL, "/bin/zsh", "/bin/bash"].filter((item): item is string => Boolean(item && isAbsolute(item))))];
    for (const interactive of [false, true]) {
      for (const shell of shells) {
        const dirs = await probeShellPath(shell, interactive, signal);
        if (!dirs.length) continue;
        const foundShell = await tryCandidates(dirs.map(directory => join(directory, nodeBinaryName)), dirs, "shell");
        if (foundShell) return foundShell;
      }
    }
  }

  if (highestTooOld) {
    throw new Error(`检测到 Node.js ${highestTooOld.version.raw}（${highestTooOld.path}），但 Kiln 需要 Node.js 22.2 或更新版本，请升级后重试`);
  }
  throw new Error("未找到 Node.js，Kiln 需要 Node.js 22.2 或更新版本，请安装后重试");
}

async function loadRuntime(signal?: AbortSignal, resolvedNode?: NodeCandidateResult): Promise<KilnRuntime> {
  signal?.throwIfAborted();
  const manifest = JSON.parse(await readFile(join(resourceDirectory, "node_modules", "@instruktlabs", "kiln", "package.json"), "utf8"));
  if (manifest.version !== kilnVersion) throw new Error("Kiln 运行版本不一致，请调用 kilnPrepare 准备固定版本");
  const currentBridge = await readFile(bridgePath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (currentBridge !== bridgeSource) {
    await mkdir(resourceDirectory, { recursive: true });
    await writeAtomic(bridgePath, bridgeSource);
  }
  const node = resolvedNode ?? await resolveNodeExecutable(signal);
  signal?.throwIfAborted();
  const load = (specifier: string) => import(pathToFileURL(Bun.resolveSync(specifier, resourceDirectory)).href);
  const [mcp, evaluator, primitives, cache, views, kilnZod] = await Promise.all([
    load("@instruktlabs/kiln/mcp"),
    load("@instruktlabs/kiln/evaluator"),
    load("@instruktlabs/kiln/primitives"),
    load("@instruktlabs/kiln/cache"),
    load("@instruktlabs/kiln/views"),
    load("zod").catch(() => undefined),
  ]);
  const globals = primitives.buildSandboxGlobals() as Record<string, unknown>;
  const helperNames = new Set(Object.keys(globals).filter(name => typeof globals[name] === "function" && name !== "console"));
  const schemaOptions = { io: "input", target: "draft-07" } as const;
  const toJsonSchema = (schema: unknown): Record<string, unknown> => {
    if (typeof kilnZod?.z?.toJSONSchema === "function") {
      try { return kilnZod.z.toJSONSchema(schema, schemaOptions) as Record<string, unknown>; }
      catch { /* 兜底宿主 Zod 转换。 */ }
    }
    return z.toJSONSchema(schema as z.ZodType, schemaOptions) as Record<string, unknown>;
  };
  return { mcp, evaluator, cache, views, helperNames, nodePath: node.path, nodeVersion: node.version, toJsonSchema };
}

export async function getKilnRuntime(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (preparation) return preparation;
  runtime ??= loadRuntime(signal).catch(error => {
    runtime = undefined;
    throw new Error(`Kiln 尚未就绪，请先调用 kilnPrepare。${error instanceof Error ? error.message : ""}`);
  });
  return runtime;
}

export async function prepareKiln(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (preparation) return preparation;
  if (runtime) {
    try { const loaded = await runtime; signal?.throwIfAborted(); return loaded; }
    catch { runtime = undefined; signal?.throwIfAborted(); }
  }
  const pending = (async () => {
    const node = await resolveNodeExecutable(signal);
    signal?.throwIfAborted();
    const directory = join(resourceDirectory, "node_modules", "@instruktlabs", "kiln");
    const installed = await readFile(join(directory, "package.json"), "utf8").then(content => JSON.parse(content).version === kilnVersion).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
      throw error;
    });
    await mkdir(resourceDirectory, { recursive: true });
    await writeAtomic(join(resourceDirectory, "package.json"), JSON.stringify(runtimePackage, null, 2));
    await writeAtomic(bridgePath, bridgeSource);
    let prepared: KilnRuntime | undefined;
    if (installed) {
      try { prepared = await loadRuntime(signal, node); }
      catch { /* 中断安装可能留下 manifest；只有完整运行时可加载才算准备完成。 */ }
    }
    if (!prepared) {
      const controller = new AbortController();
      const prepareSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const child = Bun.spawn([process.execPath, "install", "--production", "--ignore-scripts", "--no-progress"], { cwd: resourceDirectory, stdout: "ignore", stderr: "pipe", windowsHide: true });
      const cancel = () => { try { child.kill(); } catch { /* 进程可能已退出。 */ } };
      prepareSignal.addEventListener("abort", cancel, { once: true });
      if (prepareSignal.aborted) cancel();
      const timer = setTimeout(() => controller.abort(new Error("Kiln 运行准备超过 3 分钟，请检查网络后重试")), 180000);
      try {
        let errors = "";
        for await (const chunk of child.stderr) if (errors.length < 16000) errors += Buffer.from(chunk).toString("utf8").slice(0, 16000 - errors.length);
        const code = await child.exited;
        prepareSignal.throwIfAborted();
        if (code !== 0) throw new Error(`Kiln 依赖准备失败，请检查网络后调用 kilnPrepare 重试。${errors.slice(-1500)}`);
      } finally { clearTimeout(timer); prepareSignal.removeEventListener("abort", cancel); }
    }
    signal?.throwIfAborted();
    const loaded = prepared ?? await loadRuntime(signal, node);
    runtime = Promise.resolve(loaded);
    return loaded;
  })();
  preparation = pending;
  try { return await pending; }
  finally { if (preparation === pending) preparation = undefined; }
}

export async function ensureKilnRuntime(signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (runtime) {
    try { const loaded = await runtime; signal?.throwIfAborted(); return loaded; }
    catch { runtime = undefined; signal?.throwIfAborted(); }
  }
  return prepareKiln(signal);
}

async function withCompileSlot<T>(signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  // ACT: 串行排队控制单编译进程峰值内存，同时避免多会话并发直接报错；等待期间支持立即取消。
  const previous = compileTail;
  let release!: () => void;
  compileTail = new Promise<void>(resolve => { release = resolve; });
  try {
    if (signal) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error("Kiln 编译已取消"));
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        previous.then(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });
    } else {
      await previous;
    }
    signal?.throwIfAborted();
    return await task();
  } finally {
    release();
  }
}

export async function evaluateKiln(code: string, options: Record<string, unknown> = {}, controls: KilnControls = {}): Promise<KilnRenderResult> {
  controls.signal?.throwIfAborted();
  const loaded = await ensureKilnRuntime(controls.signal);
  validateSourcePolicy(code, loaded.helperNames);
  const deadlineMs = Math.min(45000, controls.deadlineMs ?? 45000);
  const maxGlbBytes = Math.min(16 * 1024 * 1024, controls.maxGlbBytes ?? Infinity);
  const maxResponseBytes = Math.min(28 * 1024 * 1024, controls.maxResponseBytes ?? Infinity);
  return withCompileSlot(controls.signal, () => new Promise<KilnRenderResult>((resolve, reject) => {
    const child = spawn(loaded.nodePath, ["--max-old-space-size=512", "--disable-proto=delete", bridgePath], {
      cwd: resourceDirectory,
      env: loaded.evaluator.sanitizedEvaluatorEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stderr = "";
    let failure: Error | undefined;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      controls.signal?.removeEventListener("abort", abort);
    };
    const settleReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const settleResolve = (value: KilnRenderResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const cancel = (reason: Error) => {
      failure ??= reason;
      // ACT: 先经 stdin 取消官方 evaluator 子进程，再限时结束桥；普通进程不是系统沙箱。
      try { child.stdin?.write('{"cancel":true}\n'); } catch { /* 管道可能已关闭。 */ }
      killTimer ??= setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* 进程可能已退出。 */ } }, 2000);
    };
    const abort = () => cancel(controls.signal?.reason instanceof Error ? controls.signal.reason : new Error("Kiln 编译已取消"));
    controls.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => cancel(new Error("Kiln 编译超过 45 秒，请简化模型后重试")), deadlineMs);
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > maxResponseBytes) { cancel(new Error("Kiln 返回内容超过上限")); return; }
      chunks.push(Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => { if (stderr.length < 16000) stderr += chunk.toString("utf8").slice(0, 16000 - stderr.length); });
    child.stdin.on("error", () => {});
    child.on("error", error => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") runtime = undefined;
      settleReject(failure ?? new Error(`无法启动 Node.js（${loaded.nodePath}）：${error.message}`));
    });
    child.on("close", exitCode => {
      if (settled) return;
      if (failure) return settleReject(failure);
      if (exitCode !== 0) return settleReject(new Error(stderr.slice(-2000) || "Kiln 执行进程未正常完成"));
      try {
        const result = loaded.evaluator.decodeEvaluatorResultV2(Buffer.concat(chunks).toString("utf8"), maxGlbBytes, "wauleflowKiln");
        if (!result.ok) throw new Error(result.error.message);
        if (result.render.tris > 50000) throw new Error("模型超过 50000 个三角形，请降低几何细分或拆分资产");
        settleResolve(result.render);
      } catch (error) {
        settleReject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.stdin.write(`${JSON.stringify({ code, options: { ...options, instance: "off", geometryPolicy: "strict" }, controls: { deadlineMs, maxGlbBytes, maxResponseBytes } })}\n`);
    if (controls.signal?.aborted) abort();
  }));
}
