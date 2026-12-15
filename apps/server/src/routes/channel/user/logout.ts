import { Router } from "express";
import { newYingzoRequest } from "@/lib/channelRequest";

export default Router().post("/", (req, res) =>
  newYingzoRequest(req, res, (channel, signal) => channel.logoutSession(res, { signal }), false),
);
