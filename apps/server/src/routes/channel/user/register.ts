import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  email: z.email(),
  password: z.string().min(6).max(256),
  verifyCode: z.string().max(64).optional(),
  promoCode: z.string().max(128).optional(),
  invitationCode: z.string().max(128).optional(),
  affCode: z.string().max(128).optional(),
  turnstileToken: z.string().max(4096).optional(),
  tencentCaptchaTicket: z.string().max(4096).optional(),
  tencentCaptchaRandstr: z.string().max(256).optional(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) => channel.registerByEmail({
  email: req.body.email,
  password: req.body.password,
  verifyCode: req.body.verifyCode,
  promoCode: req.body.promoCode,
  invitationCode: req.body.invitationCode,
  affCode: req.body.affCode,
  turnstileToken: req.body.turnstileToken,
  tencentCaptchaTicket: req.body.tencentCaptchaTicket,
  tencentCaptchaRandstr: req.body.tencentCaptchaRandstr,
}, res, { signal }), false));
