import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().get("/", validateFields({
  status: z.string().max(32).optional(),
}, "query"), (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : undefined;
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.listReceivedInvitations({ status }, { signal }), true);
});
