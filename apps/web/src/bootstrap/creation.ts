import { createApp, type App } from "vue";
import { createPinia } from "pinia";
import { createPersistedState } from "pinia-plugin-persistedstate";
import { actualPlatform } from "@/lib/platform";
import { pluginServerKey } from "@wauleflow/plugin-server/vue";
import { createPluginServerHost } from "@/lib/pluginServer";

export async function createCreationApp(): Promise<App<Element>> {
  const [
    { default: appRoot }, { default: router }, { loadSettings, settingsStorage }, { loadAccountSession, registerAccountSessionListeners },
    { registerCollabRealtimeListeners }, { registerLanguage }, { registerDownloads }, { registerDesktopProtocol }, { registerDesktopAutoUpdate },
  ] = await Promise.all([
    import("@/App.vue"), import("@/router"), import("@/stores/settings"), import("@/stores/accountSession"),
    import("@/stores/collaboration"), import("@/lib/i18n"), import("@/lib/saveFile"), import("@/lib/desktopProtocol"), import("@/stores/desktopUpdate"),
  ]);
  await Promise.all([loadSettings(), loadAccountSession()]);
  const app = createApp(appRoot);
  const pluginServer = createPluginServerHost();
  app.provide(pluginServerKey, pluginServer.createServer);
  app.onUnmount(pluginServer.dispose);
  app.onUnmount(registerLanguage());
  app.onUnmount(registerAccountSessionListeners());
  app.onUnmount(registerCollabRealtimeListeners());
  app.use(createPinia().use(createPersistedState({ storage: settingsStorage })));
  app.use(router);
  await router.isReady();
  app.onUnmount(registerDownloads());
  if (actualPlatform.isLocalDesktop) {
    app.onUnmount(registerDesktopProtocol());
    app.onUnmount(registerDesktopAutoUpdate());
  }
  return app;
}
