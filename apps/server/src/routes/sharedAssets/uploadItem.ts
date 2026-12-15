import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().put("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  filename: z.string().trim().min(1).max(256),
  displayName: z.string().max(256).optional(),
  folder: z.string().max(512).optional(),
  mimeType: z.string().max(128).optional(),
}, "query"), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  if (!req.is("application/octet-stream") || (req.body !== undefined && !Buffer.isBuffer(req.body))) {
    throw Object.assign(new Error("请发送文件原始内容"), { status: 400 });
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const content = Buffer.isBuffer(req.body) ? req.body : (req as AsyncIterable<Uint8Array>);
    const item = await u.sharedAssets.uploadContentToSharedLibrary({
      libraryId: String(req.query.libraryId),
      folder: typeof req.query.folder === "string" ? req.query.folder : undefined,
      filename: String(req.query.filename),
      displayName: typeof req.query.displayName === "string" ? req.query.displayName : undefined,
      mimeType: typeof req.query.mimeType === "string" ? req.query.mimeType : undefined,
      content,
    }, controller.signal);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(item));
  } finally {
    res.off("close", abort);
  }
});
