import type { Application, Request } from "express";
import conf from "@/utils/conf";

export type MobileLinkConfig = {
  enabled: boolean;
  port: number;
  publicUrl: string;
  directories: string[];
  devices: { id: string; name: string; tokenHash: string }[];
};

function disabled(): never {
  throw Object.assign(new Error("设备互联共享服务已禁用"), { status: 403 });
}

export function initializeMobileLinkRuntime(_app: Application) {
  // ACT: 禁用 0.0.0.0 设备互联监听，防止未授权跨设备整机代理。
}

export function getMobileLinkConfig(): MobileLinkConfig {
  return conf.get("mobileLink", { enabled: false, port: 43123, publicUrl: "", directories: [], devices: [] });
}

export function isMobileLinkRequest(_req: Request) {
  return false;
}

export function assertMobileLinkControl(_req: Request): never {
  disabled();
}

export function getMobileLinkStatus(app: Application) {
  const config = getMobileLinkConfig();
  return {
    initialized: false,
    enabled: false,
    hubEnabled: false,
    pairingAvailable: false,
    port: config.port,
    addresses: [] as string[],
    publicUrl: "",
    directories: [] as string[],
    appVersion: app.locals.appVersion,
    devices: [] as { id: string; name: string; online: boolean; lastSeen?: number; appVersion?: string }[],
  };
}

export async function startMobileLinkRuntime(_app: Application) {
  // 已禁用 0.0.0.0 共享监听。
}

export function stopMobileLinkRuntime(_app: Application) {
  // 已禁用 0.0.0.0 共享监听。
}

export function suspendMobileLinkRuntime(_app: Application) {
  // 已禁用 0.0.0.0 共享监听。
}

export async function configureMobileLink(_app: Application, _value: Omit<MobileLinkConfig, "devices">): Promise<never> {
  disabled();
}

export function createMobilePairing(_app: Application, _source: string): never {
  disabled();
}

export function pairMobileDevice(_req: Request, _code: string, _name: string): never {
  disabled();
}

export function revokeMobileDevice(_app: Application, _id: string): never {
  disabled();
}
