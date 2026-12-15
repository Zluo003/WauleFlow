import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  itemId: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(256).optional(),
  targetFolder: z.string().max(512).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  if (req.body.displayName === undefined && req.body.targetFolder === undefined) {
    throw Object.assign(new Error("请提供需要修改的名称或目标子文件夹"), { status: 400 });
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const item = await u.sharedAssets.updateSharedItem({
      libraryId: req.body.libraryId,
      itemId: req.body.itemId,
      displayName: req.body.displayName,
      targetFolder: req.body.targetFolder,
    }, controller.signal);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(item));
  } finally {
    res.off("close", abort);
  }
});
