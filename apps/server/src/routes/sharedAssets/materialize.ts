import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  libraryId: z.string().trim().min(1).max(128),
  itemId: z.string().trim().min(1).max(128),
  directory: z.string().min(1).max(4096),
  targetDirectory: z.string().max(1024).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  try {
    const result = await u.sharedAssets.materializeSharedItemToWorkspace({
      cwd,
      libraryId: req.body.libraryId,
      itemId: req.body.itemId,
      targetDirectory: req.body.targetDirectory,
      signal: controller.signal,
    });
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(result));
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";
    if (code === "WAITING_SOURCE_ONLINE" && !res.destroyed) {
      res.set("Cache-Control", "no-store").json(success({ state: "waitingSourceOnline" }));
      return;
    }
    throw error;
  } finally {
    res.off("close", abort);
  }
});
