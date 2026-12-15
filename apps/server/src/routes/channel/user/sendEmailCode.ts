import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  email: z.email(),
  scene: z.enum(["register", "reset_password"]).optional(),
  turnstileToken: z.string().max(4096).optional(),
  tencentCaptchaTicket: z.string().max(4096).optional(),
  tencentCaptchaRandstr: z.string().max(256).optional(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) => channel.sendEmailCode({
  email: req.body.email,
  scene: req.body.scene,
  turnstileToken: req.body.turnstileToken,
  tencentCaptchaTicket: req.body.tencentCaptchaTicket,
  tencentCaptchaRandstr: req.body.tencentCaptchaRandstr,
}, { signal }), false));
