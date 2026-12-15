import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.get("/", validateFields({
  userId: z.coerce.number().int().positive(),
  deviceId: z.string().min(1).max(128),
  projectId: z.string().regex(/^[a-f0-9]{16,64}$/),
  path: z.string().max(4096).optional(),
}, "query"), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  req.once("aborted", cancel);
  res.once("close", cancel);
  try {
    const entries = await u.teamProjects.listMemberProjectFiles({
      targetUserId: Number(req.query.userId),
      deviceId: String(req.query.deviceId).trim(),
      projectId: String(req.query.projectId).trim().toLowerCase(),
      relPath: typeof req.query.path === "string" ? req.query.path : "",
    }, controller.signal);
    res.set("Cache-Control", "no-store").json(success({ entries }));
  } finally {
    req.off("aborted", cancel);
    res.off("close", cancel);
  }
});
