import { Router } from "express";
import { createReadStream, stat } from "@wauleflow/file";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  // 同源流接口：带 id 参数时流式预览收件箱文件（支持 HTTP Range），否则建立 SSE 实时推送流
  const id = typeof req.query.id === "string" ? req.query.id.trim() : "";
  if (!id) {
    u.peerSync.connectInboxEventStream(res);
    return;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const { item, filePath } = await u.peerSync.ensureInboxItemDownloaded(id, controller.signal);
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
