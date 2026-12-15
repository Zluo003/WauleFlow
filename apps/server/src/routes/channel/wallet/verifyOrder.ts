import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  outTradeNo: z.string().trim().min(1).max(128),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) =>
  channel.verifyWalletOrder(req.body.outTradeNo, { signal }), true));
