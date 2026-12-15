import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const result = await u.sharedAssets.clearUnpinnedCasCache();
  res.set("Cache-Control", "no-store").json(success(result));
});
