import { NewYingzoChannel } from "./newYingzo";
import { LegacyChannel } from "./legacyChannel";
import type { Channel } from "./types";

const newYingzoChannel = new NewYingzoChannel();
const channels = new Map<string, Channel>([
  ["newYingzo", newYingzoChannel],
  ["wauleflow", newYingzoChannel],
  ["yingflow", newYingzoChannel],
  ["legacy", new LegacyChannel()],
]);

export function getNewYingzoChannel(): NewYingzoChannel {
  return newYingzoChannel;
}

export function getChannel(): Channel {
  const name = process.env.WAULEFLOW_CHANNEL?.trim() || process.env.YINGFLOW_CHANNEL?.trim() || "newYingzo";
  const source = channels.get(name);
  if (!source) throw Object.assign(new Error("渠道未配置，请检查 WAULEFLOW_CHANNEL"), { status: 503 });
  return source;
}
