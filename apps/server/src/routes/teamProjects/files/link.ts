import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.post("/", validateFields({
  userId: z.coerce.number().int().positive(),
  deviceId: z.string().min(1).max(128),
  projectId: z.string().regex(/^[a-f0-9]{16,64}$/),
  path: z.string().min(1).max(4096),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { viewerUserId } = await u.teamProjects.assertTeamOwnerSession();
  const userId = Number(req.body.userId);
  const deviceId = String(req.body.deviceId).trim();
  const projectId = String(req.body.projectId).trim().toLowerCase();
  const path = String(req.body.path).trim();
  const token = u.teamProjects.signTeamStreamToken({
    viewerUserId,
    userId,
    deviceId,
    projectId,
    path,
  });
  const query = new URLSearchParams({
    userId: String(userId),
    deviceId,
    projectId,
    path,
    token,
  });
  res.json(success({ url: `/api/teamProjects/files/stream?${query}` }));
});
