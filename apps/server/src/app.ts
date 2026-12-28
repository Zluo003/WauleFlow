import logger from "morgan";
import express from "express";
import { resolve } from "node:path";
import { readdir } from "@wauleflow/file";
import type { Request, Response, NextFunction } from "express";
import buildRoute from "@/core";
import { localApiGuard } from "@/lib/middleware";
import { errorFromCause } from "@/lib/responseFormat";
import desktopRequest from "@/lib/desktop";
import { getRuntimePlatform } from "@/lib/platform";
import initializePlugins, { removeLegacyBuiltinPlugins } from "@/utils/plugins/initialize";
import { languageRequest, setLocaleFallback, translateError, translateMessage } from "@/lib/i18n";
import { detectLocale, normalizeLocale } from "@wauleflow/i18n";
import type { ResolveModelRunner } from "@/types/localModels";
import { configureModelRunners } from "@/utils/localModel/runners";
import { setClientAppVersion } from "@/utils/auth/clientAttestation";

export async function createApp({
  webRoot,
  appVersion = "",
  dataDirectory,
  toolsRoot,
  nodesRoot,
  extRoot,
  skillsRoot,
  agentsRoot,
  pluginRevision,
  resolveModelRunner,
}: {
  webRoot: string;
  appVersion?: string;
  dataDirectory?: string;
  toolsRoot?: string;
  nodesRoot?: string;
  extRoot?: string;
  skillsRoot?: string;
  agentsRoot?: string;
  pluginRevision?: string;
  resolveModelRunner?: ResolveModelRunner;
}) {
  // conf 由下方的路由动态加载，必须先确定整个进程共用的数据目录。
  if (dataDirectory) process.env.WAULEFLOW_DATA_DIR = resolve(dataDirectory);
  const { default: conf } = await import("@/utils/conf");
  setLocaleFallback(() => normalizeLocale((conf.get("settings", {}).ui as { language?: unknown } | undefined)?.language)
    ?? detectLocale([Intl.DateTimeFormat().resolvedOptions().locale]));
  if (dataDirectory && toolsRoot)
    await initializePlugins(resolve(dataDirectory, "tools"), toolsRoot, /^[a-z][a-zA-Z0-9]*\.tool\.js$/, pluginRevision);
  if (dataDirectory && nodesRoot) await initializePlugins(resolve(dataDirectory, "nodes"), nodesRoot, /^[a-z][a-zA-Z0-9]*\.umd\.js$/, pluginRevision);
  if (dataDirectory) await removeLegacyBuiltinPlugins(dataDirectory);
  if (dataDirectory && extRoot) {
    const { default: initializeExt } = await import("@/utils/plugins/initializeExt");
    await initializeExt(resolve(dataDirectory, "ext"), extRoot, pluginRevision);
  }
  // ACT: 内置技能随版本热同步，保留用户自建的非内置技能目录；团队仍只补首次安装。
  if (dataDirectory && skillsRoot) await initializePlugins(resolve(dataDirectory, "skills"), skillsRoot, undefined, pluginRevision);
  if (dataDirectory && agentsRoot) await initializePlugins(resolve(dataDirectory, "agents"), agentsRoot);
  const app = express();
  app.locals.appVersion = appVersion;
  setClientAppVersion(appVersion);
  // ACT: 内置身份取自当前发行包的目录，不依赖作者或安装记录；更新后的同名插件仍属于内置插件。
  app.locals.builtinPlugins = Object.fromEntries(await Promise.all(
    Object.entries({ tool: toolsRoot, node: nodesRoot, ext: extRoot, skill: skillsRoot, agent: agentsRoot }).map(async ([type, root]) => {
      const entries = root ? await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      }) : [];
      const extNameFromFile = type === "ext" ? (await import("@/utils/plugins/ext")).extNameFromFile : undefined;
      const pattern = type === "tool" ? /^[a-z][a-zA-Z0-9]*\.tool\.js$/ : /^[a-z][a-zA-Z0-9]*\.umd\.js$/;
      const names = entries.filter(entry => type === "skill" || type === "agent" ? entry.isDirectory() : entry.isFile() && (extNameFromFile ? !!extNameFromFile(entry.name) : pattern.test(entry.name)))
        .map(entry => entry.isDirectory() ? entry.name : extNameFromFile ? extNameFromFile(entry.name)! : entry.name.replace(/\.(?:tool|umd)\.js$/, ""));
      return [type, new Set(names)];
    }),
  ));
  const { setBuiltinSkills } = await import("@/utils/skills/files");
  setBuiltinSkills(app.locals.builtinPlugins.skill);

  if (getRuntimePlatform().development) {
    await buildRoute();
    app.use(logger("dev"));
  }
  app.use(languageRequest);
  app.use("/api", localApiGuard);
  const { initializePluginServerRuntime } = await import("@/utils/pluginServer");
  initializePluginServerRuntime(app);
  app.use("/api/pluginServer/message", express.json({ limit: "12mb" }));
  app.use("/a2a", express.json({ limit: "2mb" }));
  app.use(express.json({ limit: "512mb" }));
  app.use(express.urlencoded({ extended: true, limit: "512mb" }));
  app.use("/api/desktop", desktopRequest);

  const router = await import("@/router");
  router.default(app);
  const [{ createMcpRouter }, { getMcpTools, runInMcpRequest }, { authorizeMcp }, { buildMcpInstructions, skillResources }, { registerMcpResourceNotifier }, { startOfficialSkillsAutoUpdater }] = await Promise.all([
    import("@wauleflow/mcp"),
    import("@/utils/mcp/tools"),
    import("@/utils/mcp/control"),
    import("@/utils/mcp/resources"),
    import("@/utils/mcp/runtime"),
    import("@/utils/skills/official"),
  ]);
  const mcpRouter = createMcpRouter({
    getTools: getMcpTools,
    authorize: authorizeMcp,
    getInstructions: buildMcpInstructions,
    resources: skillResources,
    runInRequest: runInMcpRequest,
    translate: translateMessage,
    translateError,
  });
  registerMcpResourceNotifier(mcpRouter.sendResourceListChanged);
  app.use("/mcp", mcpRouter);
  const { createA2aRouter } = await import("@/agent/a2a");
  app.use("/a2a", createA2aRouter());
  app.use(express.static(webRoot));

  // 错误处理
  app.use((err: Error & { status?: number }, request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) return next(err);
    const body = errorFromCause(err);
    // ACT: 4xx 是已回给调用方的预期失败（如先读后建的 ENOENT、幂等建目录的 EEXIST），只记录 5xx，避免淹没真正的服务端错误。
    if (body.code >= 500) console.error(err);
    response.status(body.code).json(body);
  });

  const { initializePeerSyncRuntime } = await import("@/utils/peerSync");
  void initializePeerSyncRuntime().catch(error => console.warn("初始化协作引擎失败：", error));
  startOfficialSkillsAutoUpdater();
  configureModelRunners(resolveModelRunner);
  return app;
}
