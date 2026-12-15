import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

const fields = {
  orderId: z.string().regex(/^\d+$/).optional(),
  outTradeNo: z.string().trim().min(1).max(128).optional(),
};

export default Router().get("/", validateFields(fields, "query"), (req, res) => {
  const orderId = typeof req.query.orderId === "string" ? Number(req.query.orderId) : undefined;
  const outTradeNo = typeof req.query.outTradeNo === "string" ? req.query.outTradeNo.trim() : undefined;
  if (!orderId && !outTradeNo) {
    throw Object.assign(new Error("请提供 orderId 或 outTradeNo"), { status: 400 });
  }
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.getWalletOrderStatus({ orderId, outTradeNo }, { signal }), true);
});
