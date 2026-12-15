import { Router } from "express";
import { newYingzoRequest } from "@/lib/channelRequest";

export default Router().get("/", (req, res) => {
  const force = req.query.fresh === "1" || req.query.fresh === "true";
  return newYingzoRequest(req, res, (channel, signal) => channel.getAccountSession(res, { signal }, force), false);
});
