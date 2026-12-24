import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { newYingzoRequest } from "@/lib/channelRequest";

const fields = {
  platform: z.enum(["openai", "gemini", "claude"]),
};
const schema = z.strictObject(fields);

export default Router().post("/", validateFields(fields), (req, res) => {
  const { platform } = schema.parse(req.body);
  return newYingzoRequest(req, res, (channel, signal) => channel.resetClientApiKey(platform, { signal }), true);
});
