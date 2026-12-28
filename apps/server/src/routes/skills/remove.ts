import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { error, success } from "@/lib/responseFormat";

export default Router().delete("/", validateFields({ name: z.string().trim().min(1).max(128) }), async (req, res) => {
  if (!u.workspace.isLocalWorkspaceRequest(req)) return res.status(403).json(error("请在桌面端或服务器本机管理技能", null, 403));
  const { name } = req.body as { name: string };
  const release = u.workspaceFile.lockWorkspaceFiles([u.skillFile.directory()]);
  try {
    await u.skillFile.uninstall(name);
    u.mcpRuntime.notifyMcpResourcesChanged();
    res.json(success({ name }, "技能已删除"));
  } finally { release(); }
});
