import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

const fields = {
  page: z.string().regex(/^\d+$/).optional(),
  limit: z.string().regex(/^\d+$/).optional(),
  status: z.string().max(64).optional(),
};

export default Router().get("/", validateFields(fields, "query"), (req, res) => {
  const page = Math.max(1, Number(req.query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20)));
  const status = typeof req.query.status === "string" ? req.query.status.trim() : undefined;
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.getWalletOrders({ page, limit, status }, { token: "", signal }), true);
});
