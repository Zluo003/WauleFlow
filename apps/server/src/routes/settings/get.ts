import u from "@/utils";
import { Router } from "express";
import { success } from "@/lib/responseFormat";

const router = Router();

export default router.get("/", async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  res.set("Cache-Control", "no-store");
  const settings = u.conf.get("settings", {});
  const removedLegacySettings = u.removeLegacySettings(settings);
  const normalizedPeerSync = u.peerSync.normalizePeerSyncSettings(settings);
  if (u.cleanNodeMenuSettings(settings) || removedLegacySettings || normalizedPeerSync) u.conf.set("settings", settings);
  const {
    customProviders: _customProviders,
    toonflowProvider: _toonflowProvider,
    mediaProviderConfigs: _mediaProviderConfigs,
    multiTenantEnabled: _multiTenantEnabled,
    desktopUpdateCustomUrl: _desktopUpdateCustomUrl,
    ...safeSettings
  } = settings;
  res.json(success(safeSettings));
});
