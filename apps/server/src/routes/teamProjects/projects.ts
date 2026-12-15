import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.get("/", validateFields({
  userId: z.coerce.number().int().positive(),
}, "query"), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const targetUserId = Number(req.query.userId);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  req.once("aborted", cancel);
  res.once("close", cancel);
  try {
    const result = await u.teamProjects.listMemberProjects(targetUserId, controller.signal);
    res.set("Cache-Control", "no-store").json(success(result));
  } finally {
    req.off("aborted", cancel);
    res.off("close", cancel);
  }
});
