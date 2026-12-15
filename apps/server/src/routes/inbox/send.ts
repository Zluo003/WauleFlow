import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Router } from "express";
import { z } from "zod";
import { mkdir, unlink, writeAtomic } from "@wauleflow/file";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  directory: z.string().min(1).max(4096).optional(),
  path: z.string().min(1).max(2048).optional(),
  assetPath: z.string().min(1).max(2048).optional(),
  textContent: z.string().min(1).max(2 * 1024 * 1024).optional(),
  targetDeviceId: z.string().min(1).max(128).optional(),
  targetUserId: z.number().int().positive().optional(),
  targetEmail: z.email().optional(),
  filename: z.string().max(256).optional(),
  mimeType: z.string().max(128).optional(),
  note: z.string().max(500).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  if (!req.body.targetDeviceId && !req.body.targetUserId && !req.body.targetEmail) {
    throw Object.assign(new Error("请选择接收用户"), { status: 400 });
  }
  let sourcePath = "";
  let tempTextPath = "";
  if (req.body.directory && req.body.path) {
    const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
    sourcePath = (await u.workspaceFile.resolveWorkspacePath(cwd, req.body.path)).path;
  } else if (req.body.assetPath) {
    const assetsRoot = await u.assets.getAssetsDirectory();
    sourcePath = (await u.workspaceFile.resolveWorkspacePath(assetsRoot, req.body.assetPath)).path;
  } else if (typeof req.body.textContent === "string" && req.body.textContent.length > 0) {
    const inboxDir = u.sharedAssets.getInboxDir();
    await mkdir(inboxDir, { recursive: true, mode: 0o700 });
    tempTextPath = join(inboxDir, `.outgoing-${randomUUID()}.txt`);
    await writeAtomic(tempTextPath, Buffer.from(req.body.textContent, "utf8"), { mode: 0o600 });
    sourcePath = tempTextPath;
  } else {
    throw Object.assign(new Error("请提供工作区文件路径、全局素材路径或文本内容"), { status: 400 });
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const result = await u.peerSync.sendFileToPeer({
      sourcePath,
      targetDeviceId: req.body.targetDeviceId,
      targetUserId: req.body.targetUserId,
      targetEmail: req.body.targetEmail,
      filename: req.body.filename || (tempTextPath ? "文本内容.txt" : undefined),
      mimeType: req.body.mimeType || (tempTextPath ? "text/plain" : undefined),
      note: req.body.note,
      signal: controller.signal,
    });
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(result));
  } finally {
    res.off("close", abort);
    if (tempTextPath) await unlink(tempTextPath).catch(() => {});
  }
});
