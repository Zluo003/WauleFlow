import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  directory: z.string().min(1).max(4096).optional(),
  path: z.string().min(1).max(2048).optional(),
  assetPath: z.string().min(1).max(2048).optional(),
  textContent: z.string().min(1).max(2 * 1024 * 1024).optional(),
  folder: z.string().max(512).optional(),
  relPath: z.string().max(1024).optional(),
  filename: z.string().max(256).optional(),
  displayName: z.string().max(256).optional(),
  mimeType: z.string().max(128).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    if (typeof req.body.textContent === "string" && req.body.textContent.length > 0) {
      const item = await u.sharedAssets.uploadContentToSharedLibrary({
        libraryId: req.body.libraryId,
        folder: req.body.folder,
        filename: req.body.filename || "文本素材.txt",
        displayName: req.body.displayName,
        mimeType: req.body.mimeType || "text/plain",
        content: Buffer.from(req.body.textContent, "utf8"),
      }, controller.signal);
      if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(item));
      return;
    }

    let filePath = "";
    if (req.body.directory && req.body.path) {
      const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
      filePath = (await u.workspaceFile.resolveWorkspacePath(cwd, req.body.path)).path;
    } else if (req.body.assetPath) {
      const assetsRoot = await u.assets.getAssetsDirectory();
      filePath = (await u.workspaceFile.resolveWorkspacePath(assetsRoot, req.body.assetPath)).path;
    } else {
      throw Object.assign(new Error("请提供待添加的文件路径或文本内容"), { status: 400 });
    }
    const item = await u.sharedAssets.indexLocalFileToSharedLibrary({
      libraryId: req.body.libraryId,
      filePath,
      folder: req.body.folder,
      relPath: req.body.relPath,
      filename: req.body.filename,
      displayName: req.body.displayName,
      mimeType: req.body.mimeType,
    }, controller.signal);
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(item));
  } finally {
    res.off("close", abort);
  }
});
