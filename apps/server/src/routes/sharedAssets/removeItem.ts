import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  itemId: z.string().trim().min(1).max(128),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  await u.sharedAssets.removeSharedItem(req.body.libraryId, req.body.itemId);
  res.set("Cache-Control", "no-store").json(success({ removed: true }));
});
