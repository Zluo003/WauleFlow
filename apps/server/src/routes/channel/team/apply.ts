import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  teamName: z.string().trim().min(1).max(128),
  reason: z.string().max(1000).optional(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) =>
  channel.applyTeam({ teamName: req.body.teamName, reason: req.body.reason }, { signal }), true));
