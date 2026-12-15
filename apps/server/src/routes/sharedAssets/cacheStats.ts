import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const stats = await u.sharedAssets.getCasCacheStats();
  res.set("Cache-Control", "no-store").json(success(stats));
});
