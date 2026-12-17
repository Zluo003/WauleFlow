import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { LocalModelRunRequest, LocalModelRunResult } from "@wauleflow/plugin-server/localModelInference";
import { translateMessage } from "@/lib/i18n";
import { resolveInstalledModel } from "@/utils/localModel";
import { resolveDefaultDevice } from "./devicePolicy";

interface IdleWorker {
  group: string;
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
  onExit: () => void;
}

class WorkerCrashedError extends Error {
  detail: string;
  constructor(detail: string) {
    super("本地模型进程已退出");
    this.detail = detail;
  }
}

let activeRuns = 0;
const idle = new Map<string, IdleWorker>();
const gpuFallbackModels = new Set<string>();
const pairedModels: Record<string, string> = { ppOcrV5Det: "subtitles", ppOcrV5Rec: "subtitles", migan: "subtitles", palmDetection: "hands", handPose: "hands" };

function discardWorker(key: string, entry: IdleWorker) {
  idle.delete(key);
  clearTimeout(entry.timer);
  entry.child.off("exit", entry.onExit);
  entry.child.kill("SIGKILL");
}

function takeWorker(key: string, group: string) {
  const previous = idle.get(key);
  if (previous) {
    clearTimeout(previous.timer);
    previous.child.off("exit", previous.onExit);
    idle.delete(key);
    if (previous.child.connected && !previous.child.killed) return previous.child;
    previous.child.kill("SIGKILL");
  }
  for (const [id, entry] of idle) {
    if (!group || entry.group !== group || idle.size >= 2) discardWorker(id, entry);
  }
  const entry = new URL(import.meta.url.endsWith(".ts") ? "./localModelProcess.ts" : "./localModelProcess.js", import.meta.url);
  return spawn(process.execPath, [fileURLToPath(entry)], {
    windowsHide: true, stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced",
  });
}

function keepWorker(key: string, group: string, child: ChildProcess) {
  // 两阶段模型交替调用，各保留一个会话。其他模型仍只保留最近一次使用的会话。
  for (const [id, entry] of idle) {
    if (group && entry.group === group && id !== key && idle.size < 2) continue;
    discardWorker(id, entry);
  }
  const onExit = () => {
    const current = idle.get(key);
    if (current?.child === child) {
      clearTimeout(current.timer);
      idle.delete(key);
    }
  };
  const timer = setTimeout(() => {
    idle.delete(key);
    child.off("exit", onExit);
    child.kill("SIGKILL");
  }, 20000);
  timer.unref?.();
  child.once("exit", onExit);
  idle.set(key, { group, child, timer, onExit });
}

export async function runOnnxModel(request: LocalModelRunRequest, signal?: AbortSignal): Promise<LocalModelRunResult> {
  signal?.throwIfAborted();
  if (activeRuns >= 2) throw Object.assign(new Error("本地模型正在运行，请稍后再试"), { status: 429 });
  activeRuns++;
  try {
    const model = await resolveInstalledModel(request.id);
    if (!model.fileName.toLowerCase().endsWith(".onnx")) throw Object.assign(new Error("此运行器支持单文件 ONNX 模型"), { status: 400 });
    const runtime = await resolveInstalledModel("onnxRuntime");
    let device = resolveDefaultDevice(model.id, request.device);
    let directMlPath: string | undefined;
    let directMlSha256 = "";
    if (process.platform === "win32" && device !== "cpu") {
      try {
        const directMl = await resolveInstalledModel("directMl");
        directMlPath = directMl.path;
        directMlSha256 = directMl.sha256;
      } catch (cause) {
        if ((cause as { status?: number }).status !== 409) throw cause;
        if (request.device === "gpu") throw Object.assign(new Error("请先在本地模型列表中安装 Windows 显卡加速运行库 DirectML"), { status: 409 });
        device = "cpu";
      }
    }
    const fallbackKey = JSON.stringify([model.id, model.path, model.sha256, runtime.path, runtime.sha256, directMlSha256]);
    if (device === "auto" && gpuFallbackModels.has(fallbackKey)) {
      device = "cpu";
      directMlPath = undefined;
    }
    signal?.throwIfAborted();
    const group = pairedModels[model.id] ?? "";
    const workerKey = (targetDevice: "auto" | "cpu" | "gpu", targetDirectMl?: string) =>
      JSON.stringify([model.id, model.path, model.sha256, runtime.path, runtime.sha256, targetDevice === "cpu" ? "" : (targetDirectMl ?? ""), targetDevice]);

    async function execute(targetDevice: "auto" | "cpu" | "gpu", targetDirectMl?: string): Promise<LocalModelRunResult> {
      const initialKey = workerKey(targetDevice, targetDirectMl);
      const child = takeWorker(initialKey, group);
      let stderr = "";
      const onStderr = (chunk: Buffer | string) => { stderr = (stderr + chunk.toString()).slice(-2048); };
      child.stderr?.on("data", onStderr);
      let reusable = false;
      let cacheKey = initialKey;
      try {
        const reply = await new Promise<{ result: LocalModelRunResult; fallbackToCpu?: boolean; fallbackReason?: "unavailable" | "error" | "nonFinite" }>((resolve, reject) => {
          const fail = (cause: Error) => { cleanup(); reject(cause); };
          const stop = () => fail(signal!.reason);
          const exited = () => fail(new WorkerCrashedError(stderr.trim()));
          const receive = (message: { result?: LocalModelRunResult; fallbackToCpu?: boolean; fallbackReason?: "unavailable" | "error" | "nonFinite"; error?: { message: string; detail?: string } }) => {
            cleanup();
            if (message.result) resolve({ result: message.result, fallbackToCpu: message.fallbackToCpu, fallbackReason: message.fallbackReason });
            else if (message.error) reject(new Error(translateMessage(message.error.message, { 0: message.error.detail })));
            else reject(new WorkerCrashedError(stderr.trim()));
          };
          const timer = setTimeout(() => fail(new Error("本地模型运行超时或超过输出上限")), 5 * 60_000);
          function cleanup() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            child.off("error", fail).off("exit", exited).off("disconnect", exited).off("message", receive);
          }
          child.once("error", fail).once("exit", exited).once("disconnect", exited).once("message", receive);
          signal?.addEventListener("abort", stop, { once: true });
          try {
            child.send({
              request: { ...request, device: targetDevice },
              runtimePath: runtime.path,
              directMlPath: targetDevice === "cpu" ? undefined : targetDirectMl,
              modelPath: model.path,
              sha256: model.sha256,
            }, error => { if (error) fail(error); });
          } catch (error) { cleanup(); reject(error); }
        });
        if (reply.fallbackToCpu && targetDevice !== "cpu") {
          gpuFallbackModels.add(fallbackKey);
          cacheKey = workerKey("cpu");
          const reasonText = reply.fallbackReason === "nonFinite"
            ? "GPU 输出包含无效数值（NaN/Infinity）"
            : reply.fallbackReason === "error"
              ? "GPU 推理异常"
              : "GPU 不可用";
          console.warn(`[localModel] ${model.id} ${reasonText}，已自动回退至 CPU`);
        }
        reusable = true;
        return reply.result;
      } finally {
        child.stderr?.off("data", onStderr);
        if (reusable && child.connected && !signal?.aborted) keepWorker(cacheKey, group, child);
        else if (child.pid && child.exitCode === null && child.signalCode === null) {
          const stopped = new Promise<void>(resolve => child.once("close", () => resolve()));
          child.kill("SIGKILL");
          await stopped;
        }
      }
    }

    try {
      return await execute(device, directMlPath);
    } catch (cause) {
      if (cause instanceof WorkerCrashedError && device !== "cpu" && request.device !== "gpu" && !signal?.aborted) {
        gpuFallbackModels.add(fallbackKey);
        console.warn(`[localModel] ${model.id} GPU 工作进程异常退出，已自动回退至 CPU${cause.detail ? `：${cause.detail}` : ""}`);
        return await execute("cpu");
      }
      throw cause;
    }
  } finally { activeRuns--; }
}
