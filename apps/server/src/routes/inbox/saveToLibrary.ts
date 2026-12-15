import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  id: z.string().trim().min(1).max(128),
  targetFolder: z.string().max(1024).optional(),
  sharedLibraryId: z.string().max(128).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const result = await u.peerSync.saveInboxItemToLibrary({
      id: req.body.id,
      targetFolder: req.body.targetFolder,
      sharedLibraryId: req.body.sharedLibraryId,
      signal: controller.signal,
    });
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(result));
  } finally {
    res.off("close", abort);
  }
});
