import { Router } from "express";
import { z } from "zod";
import { newYingzoRequest } from "@/lib/channelRequest";
import { validateFields } from "@/lib/middleware";

const fields = {
  amount: z.number().finite().min(100, "支付宝提现最低金额为 100 元").max(1_000_000_000)
    .refine(value => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6, "提现金额最多保留两位小数"),
  alipayAccount: z.string().trim().min(3, "支付宝账号至少 3 个字符").max(128, "支付宝账号最多 128 个字符"),
  alipayRealName: z.string().trim().min(2, "支付宝实名姓名至少 2 个字符").max(64, "支付宝实名姓名最多 64 个字符"),
};
const schema = z.strictObject(fields);

export default Router().post("/", validateFields(fields), (req, res) => {
  const { amount, alipayAccount, alipayRealName } = schema.parse(req.body);
  return newYingzoRequest(req, res, (channel, signal) =>
    channel.createAffiliateWithdrawRequest({ amount, alipayAccount, alipayRealName }, { signal }), true);
});
