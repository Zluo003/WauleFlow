import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  folderPath: z.string().trim().min(1).max(512),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const result = await u.sharedAssets.createSharedFolder({
      libraryId: req.body.libraryId,
      folderPath: req.body.folderPath,
    }, controller.signal);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(result));
  } finally {
    res.off("close", abort);
  }
});
