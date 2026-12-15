import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().post("/", validateFields({
  id: z.string().trim().min(1).max(128),
  action: z.enum(["accept", "reject"]),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const updated = await u.peerSync.ackInboxItem(req.body.id, req.body.action);
  res.set("Cache-Control", "no-store").json(success(updated));
});
