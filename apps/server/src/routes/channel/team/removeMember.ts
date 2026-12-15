import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  memberId: z.number().int().positive(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) =>
  channel.removeTeamMember(req.body.memberId, { signal }), true));
