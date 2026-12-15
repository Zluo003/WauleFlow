import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  email: z.email(),
  password: z.string().min(1).max(256),
  turnstileToken: z.string().max(4096).optional(),
  tencentCaptchaTicket: z.string().max(4096).optional(),
  tencentCaptchaRandstr: z.string().max(256).optional(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) => channel.loginByEmail({
  email: req.body.email,
  password: req.body.password,
  turnstileToken: req.body.turnstileToken,
  tencentCaptchaTicket: req.body.tencentCaptchaTicket,
  tencentCaptchaRandstr: req.body.tencentCaptchaRandstr,
}, res, { signal }), false));
