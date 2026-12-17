import { createHash } from "node:crypto";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolPlugin } from "@wauleflow/tools-scaffold/runtime";
import {
  describeKilnArgsError,
  extractSharedKilnSchemas,
  kilnOperationNames,
  normalizeKilnOperationArgs,
  prepareKilnExportArgs,
  prepareKilnPrepareArgs,
  prepareKilnToolArgs,
  type JsonSchemaNode,
  type SharedKilnSchemas,
} from "./kilnArgs";
import { buildKilnCheatsheet } from "./kilnCheatsheet";
import { ensureKilnRuntime, evaluateKiln, kilnVersion, prepareKiln, type KilnHost, type KilnRenderResult, type KilnRuntime } from "./kilnRuntime";
import { validateSourcePolicy } from "./sourcePolicy";

const operationNames = kilnOperationNames;
const sourcePrefix = "assets/wauleDirector/kiln/source";
const legacySourcePrefixes = ["assets/yingMap/kiln/source", "assets/trumanMap/kiln/source"] as const;
const modelsPrefix = "assets/wauleDirector/kiln/models";
const deliveriesPrefix = "assets/wauleDirector/kiln/deliveries";
const sourcePattern = /^assets\/(?:wauleDirector|yingMap|trumanMap)\/kiln\/source\/program([a-f0-9]{64})\.mjs$/;
const referencePattern = /^sha256:([a-f0-9]{64})$/;
const jsonSchemaOptions = { io: "input", target: "draft-07" } as const;
const prepareInput = z.strictObject({});
const toolInput = z.strictObject({
  name: z.enum(["schemas", ...operationNames]),
  args: z.record(z.string(), z.json()).optional().default({}),
});
const exportInput = z.strictObject({
  programRef: z.string().regex(referencePattern),
  name: z.string().trim().min(1).max(160).optional(),
  programId: z.uuid().optional(),
});

type HostState = {
  host: KilnHost;
  runtime: KilnRuntime;
  operationSchemas: Map<string, JsonSchemaNode>;
  sharedSchemas: SharedKilnSchemas;
};

function parseToolInput<Schema extends z.ZodType>(toolName: string, schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(describeKilnArgsError(toolName, result.error));
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value };
}

function sourceHash(code: string) { return createHash("sha256").update(code, "utf8").digest("hex"); }

function sourcePath(reference: string) {
  const match = referencePattern.exec(reference);
  if (!match) throw new Error("请使用 Kiln 返回的完整 sha256 programRef");
  return `${sourcePrefix}/program${match[1]}.mjs`;
}

function createProgramStore(context: ToolContext) {
  return {
    retention: "immutable source revisions saved in this WauleFlow workspace; never automatically deleted",
    async put(code: string) {
      const runtime = await ensureKilnRuntime();
      validateSourcePolicy(code, runtime.helperNames);
      const reference = `sha256:${sourceHash(code)}`;
      const path = sourcePath(reference);
      await context.files.mkdir(sourcePrefix, true);
      try { await context.files.writeFile(path, code, true); }
      catch (error) {
        const reason = error as { code?: string; status?: number };
        if (reason.code !== "EEXIST" && reason.status !== 409) throw error;
        const existing = await context.files.readFile(path, true, { maxBytes: 64 * 1024 });
        if (existing.toString("utf8") !== code) throw new Error("同名源码修订内容不一致，未覆盖已有文件");
      }
      return reference;
    },
    async get(reference: string) {
      const match = referencePattern.exec(reference);
      if (!match) throw new Error("请使用 Kiln 返回的完整 sha256 programRef");
      const fileName = `program${match[1]}.mjs`;
      const candidates = [sourcePrefix, ...legacySourcePrefixes].map(prefix => `${prefix}/${fileName}`);
      let code: string | undefined;
      for (const path of candidates) {
        try {
          code = (await context.files.readFile(path, true, { maxBytes: 64 * 1024 })).toString("utf8");
          break;
        } catch (error) {
          const reason = error as { code?: string; status?: number };
          if (reason.code !== "ENOENT" && reason.status !== 404) throw error;
        }
      }
      if (code === undefined) {
        throw new Error(`工作区未找到 ${reference} 对应的 Kiln 源码修订，请先通过 kiln_validate 或 kiln_render 提交源码`);
      }
      if (`sha256:${sourceHash(code)}` !== reference) throw new Error("源码修订与 programRef 不一致，请重新读取真实修订");
      return code;
    },
  };
}

const plugin: ToolPlugin = {
  validateConfig(config) {
    if (Object.keys(config).length) throw new Error("WauleDirector Kiln 工具没有额外配置项，模型与密钥使用 WauleFlow Agent 配置");
    return {};
  },
  createTools(context) {
    const store = createProgramStore(context);
    const artifacts = new Map<string, { rendered: KilnRenderResult; reviewed: boolean; cacheKey?: string }>();
    let artifactBytes = 0;
    let hostState: Promise<HostState> | undefined;
    // 记录当次 kilnTool 调用中实际评估生成的精确 GLB 哈希，兼容 detail="lean" 剥离 inputGlbSha256 的回执。
    let activeCallEvaluations: Map<string, string> | undefined;
    function rememberArtifact(reference: string, rendered: KilnRenderResult, cacheKey?: string) {
      const previous = artifacts.get(reference);
      const preservedReviewed = Boolean(previous?.reviewed && previous.rendered.artifactGlbSha256 === rendered.artifactGlbSha256);
      if (previous) artifactBytes -= previous.rendered.glb.byteLength;
      artifacts.delete(reference);
      artifacts.set(reference, { rendered, reviewed: preservedReviewed, cacheKey });
      artifactBytes += rendered.glb.byteLength;
      // ACT: 同一会话最多保留24份且总计32MiB精确构建；优先淘汰未审阅草稿，避免多资产建模时刚审阅的模型被后续迭代顶掉。
      while (artifacts.size > 24 || (artifacts.size > 1 && artifactBytes > 32 * 1024 * 1024)) {
        let evictKey: string | undefined;
        for (const [key, entry] of artifacts) {
          if (key === reference) continue;
          if (!entry.reviewed) { evictKey = key; break; }
          evictKey ??= key;
        }
        if (!evictKey) break;
        artifactBytes -= artifacts.get(evictKey)!.rendered.glb.byteLength;
        artifacts.delete(evictKey);
      }
    }
    function buildHostState(runtime: KilnRuntime): HostState {
      const host = runtime.mcp.createKilnToolHost({
        programStore: store,
        readSourceFile: async (path: string) => {
          const match = sourcePattern.exec(path);
          if (!match) throw new Error("只读取当前工作区内 Kiln 保存的不可变源码路径");
          return store.get(`sha256:${match[1]}`);
        },
        evaluatorProfile: "evaluator-required",
        evaluatorPort: { render: async (...args: Parameters<typeof evaluateKiln>) => {
          args[2]?.signal?.throwIfAborted();
          validateSourcePolicy(args[0], runtime.helperNames);
          const reference = `sha256:${sourceHash(args[0])}`;
          const previous = artifacts.get(reference);
          // 官方wrapper会拒绝Math.random等环境输入、核对构建选项/限制并检查取消；命中仅复用同一GLB。
          const evaluator = runtime.cache.createCachedEvaluatorPort({ render: evaluateKiln }, {
            identity: () => `wauleflowKiln${kilnVersion}:strict:instanceOff`,
            cache: {
              async get(key) {
                const artifact = artifacts.get(reference);
                if (artifact?.cacheKey !== key) return;
                artifacts.delete(reference);
                artifacts.set(reference, artifact);
                return artifact.rendered;
              },
              async put(key, rendered) { rememberArtifact(reference, rendered, key); },
            },
          });
          try {
            const rendered = await evaluator.render(...args);
            args[2]?.signal?.throwIfAborted();
            // 被官方判为不可复用的构建仍可按原规则审阅和导出，不能把旧修订的reviewed带过来。
            if (!rendered.buildCache || artifacts.get(reference)?.cacheKey !== rendered.buildCache.key) rememberArtifact(reference, rendered);
            activeCallEvaluations?.set(reference, rendered.artifactGlbSha256);
            return rendered;
          } catch (error) {
            const current = artifacts.get(reference);
            if (args[2]?.signal?.aborted && current && current !== previous) {
              artifactBytes -= current.rendered.glb.byteLength;
              artifacts.delete(reference);
            }
            throw error;
          }
        } },
        evaluatorCacheManaged: true,
        cacheCaptures: true,
        captureCache: new runtime.views.MemoryCaptureCache(16 * 1024 * 1024),
        captureLimits: { maxTotalPixels: 3 * 1024 * 1024, maxOutputBytes: 6 * 1024 * 1024 },
      });
      const operationSchemas = new Map<string, JsonSchemaNode>();
      for (const def of host.defs) {
        if (operationNames.includes(def.name as typeof operationNames[number])) {
          operationSchemas.set(def.name, runtime.toJsonSchema(def.inputSchema) as JsonSchemaNode);
        }
      }
      const sharedSchemas = extractSharedKilnSchemas(operationSchemas.get("kiln_render"));
      return { host, runtime, operationSchemas, sharedSchemas };
    }
    function getHost(signal?: AbortSignal, loadedRuntime?: KilnRuntime) {
      if (loadedRuntime) {
        hostState ??= Promise.resolve(buildHostState(loadedRuntime));
        return hostState;
      }
      hostState ??= ensureKilnRuntime(signal).then(buildHostState).catch(error => { hostState = undefined; throw error; });
      return hostState;
    }
    const tools: ToolDefinition[] = [{
      name: "kilnPrepare",
      label: "准备 Holodeck / Kiln 运行环境",
      description: `按文本或参考图定制 3D 模型、真实地标、复杂建筑与特色道具的首选代码建模引擎：显式准备 @instruktlabs/kiln ${kilnVersion} 服务端运行环境，并在返回中内联 Three.js 建模速查表（cheatsheet）及 kiln_render/kiln_discover 参数 schema。可与 worldRead 同轮并发调用，无须先查内置素材库。首次下载依赖到插件私有 pluginResources；不写作品、不删除文件。需要 Node.js 22.2+。就绪后优先直接按返回的 cheatsheet 与 advertised tools schema 一次性编写源码调用 kiln_render，仅需生僻 helper 或高级组合件时再按需调用 kiln_discover，避免重复 discover。`,
      parameters: z.toJSONSchema(prepareInput, jsonSchemaOptions),
      prepareArguments: prepareKilnPrepareArgs,
      executionMode: "sequential",
      async execute(_id, raw, signal) {
        parseToolInput("kilnPrepare", prepareInput, prepareKilnPrepareArgs(raw));
        const loaded = await prepareKiln(signal);
        signal?.throwIfAborted();
        const active = await getHost(signal, loaded);
        signal?.throwIfAborted();
        const advertised = active.host.defs
          .filter(def => def.name === "kiln_discover" || def.name === "kiln_render")
          .map(def => ({ name: def.name, parameters: active.operationSchemas.get(def.name) ?? active.runtime.toJsonSchema(def.inputSchema) }));
        return textResult({
          ready: true,
          engine: "@instruktlabs/kiln",
          version: kilnVersion,
          nodeVersion: loaded.nodeVersion,
          tools: advertised,
          cheatsheet: buildKilnCheatsheet(active.runtime.helperNames),
          evaluator: "AST allowlist + cancellable Node subprocess",
          renderer: "cpu-raster",
          limits: { sourceBytes: 65536, triangles: 50000, glbBytes: 16777216, deadlineMs: 45000, nodeHeapMiB: 512 },
          systemSandbox: false,
        });
      },
    }, {
      name: "kilnTool",
      label: "Holodeck / Kiln 官方建模工具",
      description: `调用官方 Kiln ${kilnVersion} 的真实工具定义与实现。优先直接依据 kilnPrepare 返回的 cheatsheet 与 advertised tools schema 一次性编写源码调用 kiln_render（直接校验、构建并出图），保留返回的 programRef 用于后续 kiln_source、kiln_edit、kiln_render 与 kiln_inspect；仅需速查表未覆盖的生僻 helper 或高级组合件时再按需调用 kiln_discover，避免盲目重复 discover；传 name=schemas,args={} 可查全部官方工具完整入参结构。图片会直接返回给模型；CPU 图只用于几何审查。programRef 的源码在工作区不可变保存，跨对话仍可用。纯 Kiln kit 与安全 THREE 能力可用，禁止主机 I/O、动态代码及反射。`,
      parameters: z.toJSONSchema(toolInput, jsonSchemaOptions),
      prepareArguments: prepareKilnToolArgs,
      executionMode: "sequential",
      async execute(_id, raw, signal) {
        signal?.throwIfAborted();
        if (Buffer.byteLength(JSON.stringify(raw ?? null), "utf8") > 256 * 1024) throw new Error("Kiln 工具参数超过 256 KiB，请按 programRef 操作");
        const input = parseToolInput("kilnTool", toolInput, prepareKilnToolArgs(raw));
        const active = await getHost(signal);
        signal?.throwIfAborted();
        if (input.name === "schemas") {
          return textResult({
            tools: active.host.defs
              .filter(def => operationNames.includes(def.name as typeof operationNames[number]))
              .map(def => ({
                name: def.name,
                description: def.description,
                parameters: active.operationSchemas.get(def.name) ?? active.runtime.toJsonSchema(def.inputSchema),
              })),
          });
        }
        const operationArgs = normalizeKilnOperationArgs(
          input.name,
          input.args,
          active.operationSchemas.get(input.name),
          active.sharedSchemas,
        );
        const callEvaluations = new Map<string, string>();
        activeCallEvaluations = callEvaluations;
        let result: Awaited<ReturnType<KilnHost["callTool"]>>;
        try {
          result = await active.host.callTool(input.name, operationArgs, { signal: signal ?? new AbortController().signal });
        } finally {
          if (activeCallEvaluations === callEvaluations) activeCallEvaluations = undefined;
        }
        signal?.throwIfAborted();
        if (result.isError) throw new Error(result.content.filter(part => part.type === "text").map(part => (part as { text: string }).text).join("\n") || "Kiln 工具未完成，请根据错误修订源码");
        const content = result.content.filter((part): part is { type: "text"; text: string } | { type: "image"; data: string; mimeType: string } => part.type === "text" || part.type === "image");
        if (content.some(part => part.type === "image")) {
          const canReviewDirect = input.name === "kiln_render" || input.name === "kiln_edit";
          for (const part of content) {
            if (part.type !== "text") continue;
            let receipt: { programRef?: string; ok?: boolean; artifactGlbSha256?: string; viewFidelity?: { inputGlbSha256?: string }; render?: { ok?: boolean; viewFidelity?: { inputGlbSha256?: string } } };
            try { receipt = JSON.parse(part.text); } catch { continue; }
            const artifact = receipt.programRef && artifacts.get(receipt.programRef);
            if (!artifact || receipt.ok === false || receipt.render?.ok === false) continue;
            const hash = receipt.viewFidelity?.inputGlbSha256 ?? receipt.render?.viewFidelity?.inputGlbSha256 ?? receipt.artifactGlbSha256;
            const matchesExactHash = hash !== undefined
              ? hash === artifact.rendered.artifactGlbSha256
              : canReviewDirect && callEvaluations.get(receipt.programRef!) === artifact.rendered.artifactGlbSha256;
            if (matchesExactHash) artifact.reviewed = true;
          }
        }
        return { content, details: { engine: "@instruktlabs/kiln", version: kilnVersion, tool: input.name } };
      },
    }, {
      name: "kilnExport",
      label: "导出 Kiln 模型到 WauleFlow 工作区",
      description: "导出本会话刚经 kiln_render 或其他出图工具实际审阅的 programRef 的精确 GLB 字节，绝不重新执行源码来冒充同一资产。新增保存到当前工作区 assets/wauleDirector/kiln/models/，不覆盖、不删除已有素材。返回 path、bytes、tris 和持久化 kiln:{programId,revisionId,sourcePath,glbSha256}。修改已有模型时传原 programId 保持谱系；之后用世界资产导入工具放入场景。缓存已淘汰或跨会话时须先重新出图，不能把声明路径当已生成文件。",
      parameters: z.toJSONSchema(exportInput, jsonSchemaOptions),
      prepareArguments: prepareKilnExportArgs,
      executionMode: "sequential",
      async execute(_id, raw, signal) {
        const input = parseToolInput("kilnExport", exportInput, prepareKilnExportArgs(raw));
        signal?.throwIfAborted();
        await store.get(input.programRef);
        const artifact = artifacts.get(input.programRef);
        if (!artifact?.reviewed) throw new Error("请先对这个精确 programRef 调用 kiln_render 获取当前真实视图，再导出；旧会话或已淘汰的构建不能当作当前已审阅资产");
        const rendered = artifact.rendered;
        const glbHash = /^sha256:([a-f0-9]{64})$/.exec(rendered.artifactGlbSha256);
        if (!glbHash || `sha256:${createHash("sha256").update(rendered.glb).digest("hex")}` !== rendered.artifactGlbSha256) throw new Error("已审阅 GLB 字节发生变化或哈希格式无效，未导出，请重新渲染");
        signal?.throwIfAborted();
        const path = `${modelsPrefix}/model${crypto.randomUUID().replaceAll("-", "")}.glb`;
        const deliveryPath = `${deliveriesPrefix}/delivery${crypto.randomUUID().replaceAll("-", "")}.json`;
        const kiln = { programId: input.programId ?? crypto.randomUUID(), revisionId: input.programRef.slice(7), sourcePath: sourcePath(input.programRef), glbSha256: glbHash[1], deliveryPath };
        const delivery = { path, bytes: rendered.glb.byteLength, kiln };
        await context.files.mkdir(modelsPrefix, true);
        await context.files.mkdir(deliveriesPrefix, true);
        await context.files.writeFile(path, rendered.glb, true);
        signal?.throwIfAborted();
        await context.files.writeFile(deliveryPath, JSON.stringify(delivery, null, 2), true);
        signal?.throwIfAborted();
        const metaName = typeof rendered.meta?.name === "string" && rendered.meta.name.trim() ? rendered.meta.name.trim().slice(0, 160) : "Kiln 模型";
        return textResult({ ...delivery, mimeType: "model/gltf-binary", tris: rendered.tris, name: input.name ?? metaName, programRef: input.programRef, artifactGlbSha256: rendered.artifactGlbSha256, warnings: rendered.warnings });
      },
    }];
    return tools;
  },
};

export default plugin;
