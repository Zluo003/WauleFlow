import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  grantId: z.string().max(128).default(""),
  action: z.enum(["accept", "reject", "pin", "unpin"]),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const result = await u.sharedAssets.respondLibraryGrant({
    libraryId: req.body.libraryId,
    grantId: typeof req.body.grantId === "string" ? req.body.grantId : "",
    action: req.body.action,
  });
  res.set("Cache-Control", "no-store").json(success(result));
});
