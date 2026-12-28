import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";
import u from "@/utils";
import type { OfficialSkillInstallMode } from "@/utils/skills/official";

const router = Router();

export default router.post("/", validateFields({
  slug: z.string().trim().min(1).max(128),
  mode: z.enum(["install", "update", "overwrite", "copy"]).optional(),
}), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) {
    return res.status(403).json(error("请在桌面端或服务器本机管理官方技能", null, 403));
  }
  const { slug, mode } = req.body as { slug: string; mode?: OfficialSkillInstallMode };
  const result = await u.officialSkills.installOfficialSkill(slug.trim(), mode ?? "install");
  res.json(success(result));
});
