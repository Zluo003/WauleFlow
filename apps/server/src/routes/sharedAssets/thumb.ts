import { Router } from "express";
import { z } from "zod";
import { createReadStream, stat } from "@wauleflow/file";
import { validateFields } from "@/lib/middleware";
import u from "@/utils";

export default Router().get("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  itemId: z.string().trim().min(1).max(128),
}, "query"), async (req, res) => {
  const libraryId = String(req.query.libraryId);
  const itemId = String(req.query.itemId);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const thumbPath = await u.sharedAssets.getSharedItemThumbnailPath(libraryId, itemId, controller.signal);
    if (!thumbPath) {
      return void res.status(404).end();
    }
    const info = await stat(thumbPath);
    res.set("Content-Type", "image/webp");
    res.set("Content-Length", String(info.size));
    res.set("Cache-Control", "private, max-age=3600");
    createReadStream(thumbPath).pipe(res);
  } finally {
    res.off("close", abort);
  }
});
