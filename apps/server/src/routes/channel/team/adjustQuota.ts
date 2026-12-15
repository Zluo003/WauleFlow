import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

export default Router().post("/", validateFields({
  memberId: z.number().int().positive(),
  action: z.enum(["allocate", "reclaim"]).optional(),
  amount: z.number().finite().positive().max(1_000_000).optional(),
  delta: z.number().finite().optional(),
  idempotencyKey: z.string().max(128).optional(),
  note: z.string().max(500).optional(),
}), (req, res) => {
  let action: "allocate" | "reclaim" = req.body.action ?? "allocate";
  let amount: number | undefined = req.body.amount;
  if (amount === undefined && typeof req.body.delta === "number" && req.body.delta !== 0) {
    action = req.body.delta < 0 ? "reclaim" : "allocate";
    amount = Math.abs(req.body.delta);
  }
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    throw Object.assign(new Error("调整金额必须大于 0"), { status: 400 });
  }
  return newYingzoRequest(req, res, (channel, signal) => channel.adjustTeamMemberQuota({
    memberId: req.body.memberId,
    action,
    amount,
    idempotencyKey: req.body.idempotencyKey,
    note: req.body.note,
  }, { signal }), true);
});
