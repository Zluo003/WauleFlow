import u from "@/utils";
import { Router } from "express";
import { z } from "zod";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";
import { maxSystemPromptLength } from "@/agent/runtime/prompt";
import { t } from "@/lib/i18n";
import { nodeToolPermissionsSchema } from "@wauleflow/tool-canvas/runtime";

const router = Router();
let saveQueue = Promise.resolve();
const forbiddenSettingFields = [
  "customProviders",
  "toonflowProvider",
  "mediaProviderConfigs",
  "multiTenantEnabled",
  "desktopUpdateCustomUrl",
] as const;

export default router.put("/", validateFields({ expectedRevision: z.number().int().min(0).max(2147483646).optional(), settings: z.record(z.string(), z.json()).and(z.object({
  agentSystemPrompt: z.string().max(maxSystemPromptLength, { error: () => t`系统提示词不能超过 ${maxSystemPromptLength} 个字符` }).optional(),
  agentNodeTools: nodeToolPermissionsSchema.optional(),
  desktopAutoUpdate: z.boolean().optional(),
  desktopUpdateSource: z.enum(["official", "github"]).optional(),
  mcp: z.object({ enabled: z.boolean().optional(), token: z.string().optional(), port: z.number().int().min(1).max(65535).optional() }).optional(),
})) }), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const { settings } = req.body;
  // ACT: 串行保存完整快照，彻底剥离第三方供应商配置、旧多租户开关及自定义更新源字段，但保留磁盘已有非冲突项由前端读取忽略。
  const saving = saveQueue.then(async () => {
    const sanitized: Record<string, unknown> = { ...settings };
    for (const field of forbiddenSettingFields) delete sanitized[field];
    u.removeLegacySettings(sanitized);
    u.cleanNodeMenuSettings(sanitized);
    u.peerSync.normalizePeerSyncSettings(sanitized);
    u.conf.set("settings", sanitized);
    await u.mcpRuntime.reloadMcpRuntime();
    return {
      aiModels: await u.ai.listAiModels().catch(() => []),
      nodeMenu: u.conf.get("settings.general.nodeMenu") ?? null,
    };
  });
  saveQueue = saving.then(() => {}, () => {});
  res.json(success(await saving, "设置已保存"));
});
