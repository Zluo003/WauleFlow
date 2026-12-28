import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";
import u from "@/utils";

const router = Router();

export default router.get("/", validateFields({
  slug: z.string().trim().min(1).max(128),
}, "query"), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) {
    return res.status(403).json(error("请在桌面端或服务器本机查看官方技能对比", null, 403));
  }
  const slug = (req.query.slug as string).trim();
  const result = await u.officialSkills.diffOfficialSkill(slug);
  res.set("Cache-Control", "no-store").json(success(result));
});
