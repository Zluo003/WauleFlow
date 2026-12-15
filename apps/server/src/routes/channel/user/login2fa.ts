import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  tempToken: z.string().min(1).max(4096),
  totpCode: z.string().trim().length(6),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) => channel.login2fa({
  tempToken: req.body.tempToken,
  totpCode: req.body.totpCode,
}, res, { signal }), false));
