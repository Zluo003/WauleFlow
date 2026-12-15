import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  folderPath: z.string().min(1).max(4096).optional(),
  assetFolder: z.string().min(1).max(2048).optional(),
  name: z.string().trim().max(128).optional(),
  libraryId: z.string().max(128).optional(),
  granteeType: z.enum(["user", "team"]).optional(),
  teamId: z.number().int().positive().optional(),
  targetEmails: z.array(z.email()).max(50).optional(),
  targetUserIds: z.array(z.number().int().positive()).max(50).optional(),
  role: z.enum(["viewer", "editor"]).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  let folderPath = "";
  if (req.body.folderPath) {
    folderPath = await u.workspace.resolveWorkspace(req, req.body.folderPath);
  } else if (req.body.assetFolder) {
    const assetsRoot = await u.assets.getAssetsDirectory();
    folderPath = (await u.workspaceFile.resolveWorkspacePath(assetsRoot, req.body.assetFolder)).path;
  } else {
    throw Object.assign(new Error("请指定要共享的本地文件夹路径"), { status: 400 });
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const result = await u.sharedAssets.shareLocalFolder({
      folderPath,
      name: req.body.name,
      libraryId: req.body.libraryId,
    }, controller.signal);
    const grants: unknown[] = [];
    if (req.body.granteeType === "team" || (req.body.teamId && !req.body.granteeType)) {
      const teamGrant = await u.sharedAssets.createLibraryGrant({
        libraryId: result.library.id,
        granteeType: "team",
        teamId: req.body.teamId,
        role: req.body.role ?? "viewer",
      }, controller.signal);
      grants.push(teamGrant);
    } else {
      if (Array.isArray(req.body.targetEmails) && req.body.targetEmails.length) {
        for (const email of req.body.targetEmails as string[]) {
          const created = await u.sharedAssets.createLibraryGrant({
            libraryId: result.library.id,
            granteeType: "user",
            targetEmail: email,
            role: req.body.role ?? "viewer",
          }, controller.signal);
          if (created) grants.push(created);
        }
      }
      if (Array.isArray(req.body.targetUserIds) && req.body.targetUserIds.length) {
        for (const userId of req.body.targetUserIds as number[]) {
          const created = await u.sharedAssets.createLibraryGrant({
            libraryId: result.library.id,
            granteeType: "user",
            targetUserId: userId,
            role: req.body.role ?? "viewer",
          }, controller.signal);
          if (created) grants.push(created);
        }
      }
    }
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success({ ...result, grants }));
  } finally {
    res.off("close", abort);
  }
});
