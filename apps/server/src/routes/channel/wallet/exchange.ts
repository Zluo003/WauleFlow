import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  code: z.string().trim().min(1).max(200),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) =>
  channel.redeemCode(req.body.code, { signal }), true));
