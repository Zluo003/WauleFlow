import { Router } from "express";
import { newYingzoRequest } from "@/lib/channelRequest";

export default Router().get("/", (req, res) => {
  const includeInactive = req.query.includeInactive === "true" || req.query.includeInactive === "1";
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.listTeamMembers({ includeInactive }, { signal }), true);
});
