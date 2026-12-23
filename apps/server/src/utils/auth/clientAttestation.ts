import { createHash, createHmac } from "node:crypto";
import { execFile } from "node:child_process";
import { cpus, hostname, networkInterfaces, platform } from "node:os";
import { promisify } from "node:util";
import { readFileSync } from "@wauleflow/file";

const execFileAsync = promisify(execFile);

const desktopClientId = "wauleflow-desktop";
const defaultClientKeyId = "wf-v1";
const deviceHashSalt = "wauleflow:desktop:device:v1";

let cachedAppVersion = "";
let cachedHardwareDeviceIdPromise: Promise<string> | null = null;

function deriveDefaultAttestationSecret(): string {
  const parts = [
    "wf",
    "7c9e2a4b",
    "desk",
    "f18d63e0",
    "attest",
    "94b5a7c2",
    "v1",
  ];
  return createHash("sha256").update(parts.join(":")).digest("hex");
}

function hashHardwareSeed(seed: string): string {
  return createHash("sha256").update(`${deviceHashSalt}:${seed}`).digest("hex");
}

async function execCommandStdout(file: string, args: string[], timeoutMs = 4000): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, {
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
    return typeof stdout === "string" ? stdout : String(stdout ?? "");
  } catch {
    return "";
  }
}

async function readMacHardwareId(): Promise<string> {
  const output = await execCommandStdout("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]);
  const match = output.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
  return match?.[1]?.trim() || "";
}

async function readWindowsHardwareId(): Promise<string> {
  const parts: string[] = [];
  const regOutput = await execCommandStdout("reg.exe", [
    "query",
    "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
    "/v",
    "MachineGuid",
  ]);
  const regMatch = regOutput.match(/MachineGuid\s+REG_\w+\s+([^\r\n]+)/i);
  if (regMatch?.[1]?.trim()) {
    parts.push(`guid:${regMatch[1].trim()}`);
  }
  const boardOutput = await execCommandStdout("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    "(Get-CimInstance -ClassName Win32_ComputerSystemProduct).UUID",
  ], 5000);
  const boardUuid = boardOutput.trim().split(/\r?\n/)[0]?.trim() || "";
  if (boardUuid && !/^0+$/.test(boardUuid.replace(/-/g, "")) && !/^f+$/i.test(boardUuid.replace(/-/g, ""))) {
    parts.push(`board:${boardUuid}`);
  }
  return parts.join("|");
}

function readLinuxHardwareId(): string {
  for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    try {
      const value = readFileSync(candidate, "utf8").trim();
      if (value) return value;
    } catch {
      // 尝试下一个系统机器码路径
    }
  }
  return "";
}

function readFallbackHardwareSeed(): string {
  const macs: string[] = [];
  const interfaces = networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const item of entries ?? []) {
      if (!item.internal && item.mac && item.mac !== "00:00:00:00:00:00") {
        macs.push(item.mac.toLowerCase());
      }
    }
  }
  macs.sort();
  const cpuModel = cpus()[0]?.model?.trim() || "";
  return `fallback:${platform()}:${hostname()}:${cpuModel}:${macs.slice(0, 4).join(",")}`;
}

async function resolveHardwareDeviceId(): Promise<string> {
  const currentPlatform = platform();
  let raw = "";
  if (currentPlatform === "darwin") {
    raw = await readMacHardwareId();
  } else if (currentPlatform === "win32") {
    raw = await readWindowsHardwareId();
  } else {
    raw = readLinuxHardwareId();
  }
  if (!raw) {
    raw = readFallbackHardwareSeed();
  }
  return hashHardwareSeed(`${currentPlatform}:${raw.toLowerCase()}`);
}

export function setClientAppVersion(version: string) {
  const normalized = version.trim();
  if (normalized) {
    cachedAppVersion = normalized;
  }
}

export function getClientAppVersion(): string {
  if (cachedAppVersion) return cachedAppVersion;
  const fromEnv = (process.env.WAULEFLOW_APP_VERSION || process.env.npm_package_version || "").trim();
  return fromEnv || "0.1.18";
}

export function getHardwareDeviceId(): Promise<string> {
  if (!cachedHardwareDeviceIdPromise) {
    cachedHardwareDeviceIdPromise = resolveHardwareDeviceId().catch((error) => {
      cachedHardwareDeviceIdPromise = null;
      throw error;
    });
  }
  return cachedHardwareDeviceIdPromise;
}

async function fetchClientChallenge(
  baseUrl: string,
  deviceId: string,
  clientVersion: string,
  signal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(15000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await fetch(`${baseUrl}/api/v1/auth/client-challenge`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: desktopClientId,
      client_version: clientVersion,
      device_id: deviceId,
    }),
    signal: combinedSignal,
    redirect: "error",
  });
  const text = await response.text();
  let parsed: Record<string, unknown> | null = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }
  const data = (parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed) as Record<string, unknown> | null;
  const message = typeof parsed?.message === "string" && parsed.message
    ? parsed.message
    : `客户端安全校验初始化失败（HTTP ${response.status}）`;
  if (!response.ok || (typeof parsed?.code === "number" && parsed.code !== 0 && parsed.code !== 200)) {
    throw Object.assign(new Error(message), {
      status: response.status >= 400 ? response.status : 403,
      code: typeof parsed?.reason === "string" ? parsed.reason : undefined,
    });
  }
  const nonce = typeof data?.nonce === "string" ? data.nonce.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(nonce)) {
    throw Object.assign(new Error("云端未返回有效的客户端挑战凭证"), { status: 502 });
  }
  return nonce;
}

export async function createClientAuthHeaders(
  baseUrl: string,
  method: string,
  path: string,
  rawBody: string | Uint8Array,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const deviceId = await getHardwareDeviceId();
  const clientVersion = getClientAppVersion();
  const nonce = await fetchClientChallenge(baseUrl, deviceId, clientVersion, signal);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const bodySha256 = createHash("sha256").update(rawBody).digest("hex");
  const canonical = [
    method.trim().toUpperCase(),
    path.trim(),
    timestamp,
    nonce,
    deviceId,
    clientVersion,
    bodySha256,
  ].join("\n");
  const signature = createHmac("sha256", deriveDefaultAttestationSecret())
    .update(canonical)
    .digest("hex");

  return {
    "X-WauleFlow-Client": desktopClientId,
    "X-WauleFlow-Version": clientVersion,
    "X-WauleFlow-Key-Id": defaultClientKeyId,
    "X-WauleFlow-Device": deviceId,
    "X-WauleFlow-Ts": timestamp,
    "X-WauleFlow-Nonce": nonce,
    "X-WauleFlow-Sig": signature,
  };
}
