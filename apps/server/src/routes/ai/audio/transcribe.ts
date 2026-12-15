import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import u from "@/utils";
import { fetchCloudJson } from "@/utils/auth";
import { uploadFileToOss } from "@/utils/storage/ossDirect";

export default Router().post("/", validateFields({
  directory: z.string().min(1).max(4096),
  path: z.string().min(1).max(2048),
  mimeType: z.string().max(128).optional(),
  model: z.string().trim().min(1).max(256).optional(),
  language: z.string().max(64).optional(),
  prompt: z.string().max(4000).optional(),
  responseFormat: z.enum(["json", "text", "srt", "vtt", "verbose_json"]).optional(),
}), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  await u.auth.assertAuthenticatedRequest(req, res);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  req.once("aborted", abort);
  try {
    const cwd = await u.workspace.resolveWorkspace(req, req.body.directory);
    const resolved = await u.workspaceFile.resolveWorkspacePath(cwd, req.body.path);
    // 100% 本地流式直传 OSS，云端 ASR 接口仅收纯 JSON 的 input_object_key
    const uploaded = await uploadFileToOss({
      filePath: resolved.path,
      purpose: "input",
      mimeType: req.body.mimeType || "audio/mpeg",
      signal: controller.signal,
    });
    const result = await fetchCloudJson<unknown>("/v1/audio/transcriptions", {
      method: "POST",
      authenticated: true,
      body: {
        input_object_key: uploaded.objectKey,
        ...(req.body.model ? { model: req.body.model } : {}),
        ...(req.body.language ? { language: req.body.language } : {}),
        ...(req.body.prompt ? { prompt: req.body.prompt } : {}),
        ...(req.body.responseFormat ? { response_format: req.body.responseFormat } : {}),
      },
      timeoutMs: 120000,
      signal: controller.signal,
    });
    if (!res.destroyed) res.set("Cache-Control", "no-store").json(success(result));
  } finally {
    res.off("close", abort);
    req.off("aborted", abort);
  }
});
