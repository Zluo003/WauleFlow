import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import u from "@/utils";

const kindSchema = z.enum(["video", "image", "audio"]);

async function collectRequestBytes(source: AsyncIterable<Buffer | Uint8Array | string>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of source) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
}

export default Router().post("/",
  (req, _res, next) => { u.mcpControl.assertAppRequest(req); next(); },
  validateFields({ kind: kindSchema }, "query"),
  async (req, res) => {
    if (!req.is("application/octet-stream") || (req.body !== undefined && !Buffer.isBuffer(req.body))) {
      throw Object.assign(new Error("预览媒体须为非空二进制文件"), { status: 400 });
    }
    const bytes = Buffer.isBuffer(req.body) ? req.body : await collectRequestBytes(req);
    if (!bytes.length) {
      throw Object.assign(new Error("预览媒体须为非空二进制文件"), { status: 400 });
    }
    const controller = new AbortController();
    const close = () => controller.abort();
    res.once("close", close);
    req.once("aborted", close);
    req.socket.once("close", close);
    try {
      if (req.aborted || res.destroyed) controller.abort();
      const preview = await u.mediaPreview.createPreview(bytes, kindSchema.parse(req.query.kind), controller.signal);
      controller.signal.throwIfAborted();
      res.set({ "Content-Type": preview.mimeType, "Cache-Control": "no-store" }).send(preview.data);
    } finally {
      res.off("close", close);
      req.off("aborted", close);
      req.socket.off("close", close);
    }
  });
