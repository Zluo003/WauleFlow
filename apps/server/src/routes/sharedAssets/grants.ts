import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const libraryId = typeof req.query.libraryId === "string" ? req.query.libraryId.trim() : undefined;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const grants = await u.sharedAssets.listLibraryGrants(libraryId || undefined, controller.signal);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(grants));
  } finally {
    res.off("close", abort);
  }
});
