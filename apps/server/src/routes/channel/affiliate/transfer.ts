import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

const amountSchema = z.number().finite().positive().max(1_000_000_000)
  .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, "转入金额最多保留两位小数");

const fields = {
  amount: amountSchema.optional(),
};
const schema = z.strictObject(fields);

export default Router().post("/", validateFields(fields), (req, res) => {
  const { amount } = schema.parse(req.body ?? {});
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.transferAffiliateQuota({ amount }, { signal }), true);
});
