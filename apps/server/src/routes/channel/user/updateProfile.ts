import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";
import { error } from "@/lib/responseFormat";

export default Router().put("/", validateFields({
  username: z.string().max(64).optional(),
  avatarUrl: z.string().max(6 * 1024 * 1024).optional(),
}), (req, res) => {
  const { username, avatarUrl } = req.body as { username?: string; avatarUrl?: string };
  if (username === undefined && avatarUrl === undefined) {
    return res.status(400).json(error("请至少提供昵称或头像", null, 400));
  }
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.updateUserProfile({ username, avatarUrl }, { signal }), true);
});
