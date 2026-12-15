import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  id: z.number().int().positive().optional(),
  invitationId: z.number().int().positive().optional(),
}), (req, res) => {
  const id = req.body.id ?? req.body.invitationId;
  if (typeof id !== "number" || id <= 0) {
    throw Object.assign(new Error("缺少有效的邀请 ID"), { status: 400 });
  }
  return newYingzoRequest(req, res, (channel, signal) => channel.revokeTeamInvitation(id, { signal }), true);
});
