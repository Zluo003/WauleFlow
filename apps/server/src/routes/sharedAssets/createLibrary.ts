import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  name: z.string().trim().min(1).max(128),
  localFolderPath: z.string().max(4096).optional(),
  description: z.string().max(500).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const library = await u.sharedAssets.createSharedLibrary({
    name: req.body.name,
    localFolderPath: req.body.localFolderPath,
    description: req.body.description,
  });
  res.set("Cache-Control", "no-store").json(success(library));
});
