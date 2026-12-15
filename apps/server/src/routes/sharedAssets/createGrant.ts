import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  granteeType: z.enum(["user", "team"]).optional(),
  teamId: z.number().int().positive().optional(),
  targetEmail: z.email().optional(),
  targetUserId: z.number().int().positive().optional(),
  role: z.enum(["viewer", "editor"]).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const granteeType = req.body.granteeType ?? (req.body.teamId ? "team" : "user");
  if (granteeType === "user" && !req.body.targetEmail && !req.body.targetUserId) {
    throw Object.assign(new Error("请填写授权对象的邮箱或用户 ID"), { status: 400 });
  }
  const grant = await u.sharedAssets.createLibraryGrant({
    libraryId: req.body.libraryId,
    granteeType,
    teamId: req.body.teamId,
    targetEmail: req.body.targetEmail,
    targetUserId: req.body.targetUserId,
    role: req.body.role,
  });
  res.set("Cache-Control", "no-store").json(success(grant));
});
