import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  email: z.email(),
  turnstileToken: z.string().max(4096).optional(),
  tencentCaptchaTicket: z.string().max(4096).optional(),
  tencentCaptchaRandstr: z.string().max(256).optional(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) => channel.forgotPasswordByEmail({
  email: req.body.email,
  turnstileToken: req.body.turnstileToken,
  tencentCaptchaTicket: req.body.tencentCaptchaTicket,
  tencentCaptchaRandstr: req.body.tencentCaptchaRandstr,
}, { signal }), false));
