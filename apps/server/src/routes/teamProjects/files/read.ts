import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const router = Router();

export default router.get("/", validateFields({
  userId: z.coerce.number().int().positive(),
  deviceId: z.string().min(1).max(128),
  projectId: z.string().regex(/^[a-f0-9]{16,64}$/),
  path: z.string().min(1).max(4096),
  download: z.enum(["true", "false"]).optional(),
}, "query"), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { viewerUserId } = await u.teamProjects.assertTeamOwnerSession();
  await u.teamProjects.proxyMemberProjectFile(req, res, {
    viewerUserId,
    targetUserId: Number(req.query.userId),
    deviceId: String(req.query.deviceId).trim(),
    projectId: String(req.query.projectId).trim().toLowerCase(),
    relPath: String(req.query.path).trim(),
    download: req.query.download === "true",
  });
});
