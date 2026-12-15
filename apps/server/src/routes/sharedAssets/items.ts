import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  query: z.string().max(256).optional(),
}, "query"), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const libraryId = String(req.query.libraryId);
  const query = typeof req.query.query === "string" ? req.query.query : undefined;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const items = await u.sharedAssets.listLibraryItems(libraryId, query, controller.signal);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success({ libraryId, items, list: items }));
  } finally {
    res.off("close", abort);
  }
});
