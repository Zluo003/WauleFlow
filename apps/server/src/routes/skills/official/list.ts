import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

const router = Router();

export default router.get("/", validateFields({
  refresh: z.enum(["0", "1", "true", "false"]).optional(),
}, "query"), async (req, res) => {
  const rawRefresh = typeof req.query.refresh === "string" ? req.query.refresh : "";
  const force = rawRefresh === "1" || rawRefresh === "true";
  const result = await u.officialSkills.checkAndAutoUpdateOfficialSkills({ force });
  res.set("Cache-Control", "no-store").json(success(result));
});
