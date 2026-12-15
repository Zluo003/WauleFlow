import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const status = await u.peerSync.getPeerRuntimeStatus();
  res.set("Cache-Control", "no-store").json(success(status));
});
