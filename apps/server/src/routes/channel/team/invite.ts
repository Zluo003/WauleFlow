import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  email: z.email(),
  initialQuota: z.number().finite().min(0).max(1_000_000).default(0),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) =>
  channel.inviteTeamMember({
    email: req.body.email,
    initialQuota: typeof req.body.initialQuota === "number" ? req.body.initialQuota : 0,
  }, { signal }), true));
