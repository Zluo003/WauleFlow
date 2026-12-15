import { Router } from "express";
import { success } from "@/lib/responseFormat";
import u from "@/utils";

export default Router().get("/", async (req, res) => {
  const fresh = req.query.fresh === "1" || req.query.fresh === "true";
  res.json(success(await u.mediaGeneration.listMediaModels({ fresh })));
});
