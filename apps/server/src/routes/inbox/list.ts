import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    await u.peerSync.syncCloudInbox(controller.signal);
    const items = await u.sharedAssets.listStoredInboxItems(status);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success({ items }));
  } finally {
    res.off("close", abort);
  }
});
