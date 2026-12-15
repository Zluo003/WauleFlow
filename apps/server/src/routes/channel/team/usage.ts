import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().get("/", validateFields({
  memberUserId: z.string().regex(/^\d+$/).optional(),
  model: z.string().max(128).optional(),
  startDate: z.string().max(32).optional(),
  endDate: z.string().max(32).optional(),
  period: z.enum(["today", "week", "month"]).optional(),
  page: z.string().regex(/^\d+$/).optional(),
  limit: z.string().regex(/^\d+$/).optional(),
}, "query"), (req, res) => {
  const memberUserId = typeof req.query.memberUserId === "string" ? Number(req.query.memberUserId) : undefined;
  const page = Math.max(1, Number(req.query.page ?? 1));
  const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 20)));
  return newYingzoRequest(req, res, (channel, signal) => channel.getTeamUsage({
    memberUserId,
    model: typeof req.query.model === "string" ? req.query.model : undefined,
    startDate: typeof req.query.startDate === "string" ? req.query.startDate : undefined,
    endDate: typeof req.query.endDate === "string" ? req.query.endDate : undefined,
    period: typeof req.query.period === "string" ? req.query.period : undefined,
    page,
    limit,
  }, { signal }), true);
});
