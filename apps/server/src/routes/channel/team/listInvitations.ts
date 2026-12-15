import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().get("/", validateFields({
  status: z.string().max(32).optional(),
  page: z.string().regex(/^\d+$/).optional(),
  limit: z.string().regex(/^\d+$/).optional(),
}, "query"), (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  const page = Math.max(1, Number(req.query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20)));
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.listTeamInvitations({ status, page, limit }, { signal }), true);
});
