import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  amount: z.number().finite().positive().max(1_000_000),
  paymentType: z.string().trim().min(1).max(64),
  returnUrl: z.string().max(2048).optional(),
  isMobile: z.boolean().optional(),
}), (req, res) => newYingzoRequest(req, res, (channel, signal) => channel.createWalletOrder({
  amount: req.body.amount,
  paymentType: req.body.paymentType,
  returnUrl: req.body.returnUrl,
  isMobile: req.body.isMobile,
}, { signal }), true));
