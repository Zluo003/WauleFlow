import { z } from "zod";
import { t } from "@/lib/i18n";

export const providerDebugSchema = {
  source: z.string().min(1).max(2 * 1024 * 1024),
  config: z.record(z.string(), z.json()).default({}),
};

export async function inspectProviderSource(_source: string): Promise<never> {
  throw Object.assign(new Error(t`当前版本已禁用第三方供应商脚本调试`), { status: 403 });
}

export async function runProviderSource(
  _source: string,
  _config: Record<string, unknown>,
  _request: Record<string, unknown>,
  _signal: AbortSignal,
  send: (event: Record<string, unknown>) => void,
) {
  send({ type: "error", message: t`当前版本已禁用第三方供应商脚本调试`, duration: 0 });
}
