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
    const { filePath, item } = await u.sharedAssets.ensureSharedItemLocalFile(libraryId, itemId, controller.signal);
    const info = await stat(filePath);
    const total = info.size;
    res.set("Accept-Ranges", "bytes");
    res.set("Content-Type", item.mimeType || "application/octet-stream");
    res.set("Cache-Control", "private, max-age=300");
    const range = req.get("range");
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
      if (!match) return void res.status(416).end();
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
      if (start < 0 || start > end || start >= total) {
        return void res.status(416).set("Content-Range", `bytes */${total}`).end();
      }
      res.status(206);
      res.set("Content-Range", `bytes ${start}-${end}/${total}`);
      res.set("Content-Length", String(end - start + 1));
      createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.status(200);
      res.set("Content-Length", String(total));
      createReadStream(filePath).pipe(res);
    }
  } finally {
    res.off("close", abort);
  }
});
