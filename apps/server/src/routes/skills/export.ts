import { Router } from "express";
import { zip } from "fflate";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error } from "@/lib/responseFormat";

export default Router().get("/", validateFields({ name: z.string().trim().min(1).max(128) }, "query"), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机导出技能", null, 403));
  const name = String(req.query.name ?? "").trim();
  const release = u.workspaceFile.lockWorkspaceFiles([u.skillFile.directory()]);
  let exported: { fileName: string; files: Record<string, Uint8Array> };
  try {
    exported = await u.skillFile.collectExportFiles(name);
  } finally {
    release();
  }
  if (res.destroyed) return;
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    let cancel: (() => void) | undefined;
    function handleClose() {
      cancel?.();
      reject(new Error("技能导出已取消"));
    }
    res.once("close", handleClose);
    cancel = zip(exported.files, { level: 6 }, (zipError, data) => {
      res.off("close", handleClose);
      if (zipError) reject(zipError);
      else resolve(data);
    });
  });
  if (res.destroyed) return;
  res.set("Cache-Control", "no-store").type("application/zip").attachment(exported.fileName).send(Buffer.from(bytes));
});
