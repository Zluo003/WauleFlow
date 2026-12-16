import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().put("/", validateFields({
  enabled: z.boolean().optional(),
  // 兼容历史调用或老配置遗留的传输模式字段，落盘时由 savePeerSyncConfig 静默归一化为 "auto"
  mode: z.string().max(32).nullable().optional(),
  peerPort: z.number().int().min(1024).max(65535).optional(),
  receivePolicy: z.enum(["ask", "autoAccept", "teamOnly"]).optional(),
  trustedDevices: z.array(z.strictObject({
    deviceId: z.string().min(1).max(128),
    deviceName: z.string().min(1).max(128),
    addedAt: z.number().finite().nonnegative(),
  })).max(200).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const saved = await u.peerSync.savePeerSyncConfig(req.body);
  const status = await u.peerSync.getPeerRuntimeStatus();
  res.set("Cache-Control", "no-store").json(success({ ...status, config: saved }));
});
