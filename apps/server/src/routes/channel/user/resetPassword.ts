import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  email: z.email(),
  newPassword: z.string().min(6).max(256),
  verifyCode: z.string().max(64).optional(),
  token: z.string().max(4096).optional(),
}), (req, res) => {
  if (!req.body.verifyCode?.trim() && !req.body.token?.trim()) {
    throw Object.assign(new Error("请提供邮箱验证码或重置令牌"), { status: 400 });
  }
  return newYingzoRequest(req, res, (channel, signal) => channel.resetPasswordByEmail({
    email: req.body.email,
    newPassword: req.body.newPassword,
    verifyCode: req.body.verifyCode,
    token: req.body.token,
  }, { signal }), false);
});
