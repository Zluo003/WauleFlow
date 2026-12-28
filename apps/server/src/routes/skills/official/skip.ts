import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";
import u from "@/utils";

const router = Router();

export default router.post("/", validateFields({
  slug: z.string().trim().min(1).max(128),
  version: z.string().trim().min(1).max(64),
}), (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) {
    return res.status(403).json(error("请在桌面端或服务器本机管理官方技能", null, 403));
  }
  const { slug, version } = req.body as { slug: string; version: string };
  const result = u.officialSkills.skipOfficialSkillVersion(slug.trim(), version.trim());
  res.json(success(result));
});
