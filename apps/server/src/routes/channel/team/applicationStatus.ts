import { Router } from "express";
import { newYingzoRequest } from "@/lib/channelRequest";

export default Router().get("/", (req, res) =>
  newYingzoRequest(req, res, (channel, signal) => channel.getTeamApplicationStatus({ signal }), true),
);
