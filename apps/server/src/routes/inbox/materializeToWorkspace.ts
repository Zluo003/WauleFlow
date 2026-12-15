import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  id: z.string().trim().min(1).max(128),
  directory: z.string().min(1).max(4096),
  targetDirectory: z.string().max(1024).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const result = await u.peerSync.materializeInboxItemToWorkspace({
      id: req.body.id,
      cwd,
      targetDirectory: req.body.targetDirectory,
      signal: controller.signal,
    });
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(result));
  } finally {
    res.off("close", abort);
  }
});
