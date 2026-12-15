import { Router } from "express";
import u from "@/utils";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  req.once("aborted", cancel);
  res.once("close", cancel);
  try {
    const users = await u.teamProjects.listOnlineTeamUsers({
      forceRefresh: true,
      signal: controller.signal,
    });
    res.set("Cache-Control", "no-store").json(success({ users }));
  } finally {
    req.off("aborted", cancel);
    res.off("close", cancel);
  }
});
