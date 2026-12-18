import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolPlugin } from "@wauleflow/tools-scaffold/runtime";
import {
  describeKilnArgsError,
  configureKilnSchemas,
  kilnOperationNames,
  normalizeKilnOperationArgs,
  prepareKilnExportArgs,
  prepareKilnPrepareArgs,
  prepareKilnToolArgs,
  type JsonSchemaNode,
} from "./kilnArgs";
import { buildKilnCheatsheet } from "./kilnCheatsheet";
import { evaluateKiln, getKilnRuntime, kilnVersion, prepareKiln, type KilnHost, type KilnRenderResult, type KilnRuntime } from "./kilnRuntime";
import { kilnSourceGuide, normalizeKilnSource, validateSourcePolicy } from "./sourcePolicy";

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
};
type KilnCall = { artifact?: { reference: string; rendered: KilnRenderResult } };
type Review = { ok?: boolean; requirements?: unknown; viewFidelity?: { inputGlbSha256?: string }; next?: string };
const limits = { sourceBytes: 65536, triangles: 50000, glbBytes: 16777216, deadlineMs: 45000, nodeHeapMiB: 512 };

function parseToolInput<Schema extends z.ZodType>(toolName: string, schema: Schema, value: unknown): z.output<Schema> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(describeKilnArgsError(toolName, result.error));
}

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value };
}

function sourceHash(code: string) { return createHash("sha256").update(code, "utf8").digest("hex"); }

function hostCapabilities(text: string) {
  // SDK 的默认发现结果包含本机安装地址、默认上限与本插件未开放的存储工具。
  const marker = "Current host capabilities.\n";
  const capabilities = {
    engine: { version: kilnVersion }, tools: operationNames, renderer: "cpu-raster", limits,
    source: { maxBytes: limits.sourceBytes, file: sourcePattern.source, programRef: referencePattern.source },
    export: "kilnExport requires exportReady=true from kiln_render or kiln_edit in this session.",
  };
  const offset = text.lastIndexOf(marker);
  if (offset !== -1) {
    const suffix = text.indexOf("\nSuggestions:", offset);
    return text.slice(0, offset) + marker + JSON.stringify(capabilities) + (suffix < 0 ? "" : text.slice(suffix));
  }
  // 超长发现文本由 SDK 改为结构化 JSON。
  try {
    const data = JSON.parse(text);
    if (data?.capabilities) return JSON.stringify({ ...data, capabilities });
  } catch { /* 非结构化错误原样保留。 */ }
  return text;
}

async function readRevision(context: ToolContext, reference: string, requestedPath?: string) {
  const match = referencePattern.exec(reference);
  if (!match) throw new Error("请使用 Kiln 返回的完整 sha256 programRef");
  const paths = requestedPath ? [requestedPath] : [sourcePrefix, ...legacySourcePrefixes].map(prefix => `${prefix}/program${match[1]}.mjs`);
  for (const path of paths) {
    try {
      const bytes = await context.files.readFile(path, true, { maxBytes: 64 * 1024 });
      const code = bytes.toString("utf8");
      if (!bytes.equals(Buffer.from(code)) || sourceHash(code) !== match[1]) throw new Error("源码修订与 programRef 不一致，请重新读取真实修订");
      return { path, code };
    } catch (error) {
      const reason = error as { code?: string; status?: number };
      if (reason.code !== "ENOENT" && reason.status !== 404) throw error;
    }
  }
  throw new Error(`工作区未找到 ${requestedPath ?? reference} 对应的 Kiln 源码修订，请先通过 kiln_validate 或 kiln_render 提交源码`);
}

function createProgramStore(context: ToolContext, runtime: KilnRuntime) {
  return {
    retention: "immutable source revisions saved in this WauleFlow workspace; never automatically deleted",
    async put(code: string) {
      validateSourcePolicy(code, runtime.helperNames);
      const hash = sourceHash(code);
      const path = `${sourcePrefix}/program${hash}.mjs`;
      await context.files.mkdir(sourcePrefix, true);
      try { await context.files.writeFile(path, code, true); }
      catch (error) {
        const reason = error as { code?: string; status?: number };
        if (reason.code !== "EEXIST" && reason.status !== 409) throw error;
        const existing = await context.files.readFile(path, true, { maxBytes: 64 * 1024 });
        if (!existing.equals(Buffer.from(code))) throw new Error("同名源码修订内容不一致，未覆盖已有文件");
      }
      return `sha256:${hash}`;
    },
    async get(reference: string) {
      return (await readRevision(context, reference)).code;
    },
  };
}

const plugin: ToolPlugin = {
  validateConfig(config) {
    if (Object.keys(config).length) throw new Error("WauleDirector Kiln 工具没有额外配置项，模型与密钥使用 WauleFlow Agent 配置");
    return {};
  },
  createTools(context) {
    const calls = new AsyncLocalStorage<KilnCall>();
    const artifacts = new Map<string, KilnRenderResult>();
    let artifactBytes = 0;
    let hostState: HostState | undefined;
    function forgetArtifact(reference: string) {
      const previous = artifacts.get(reference);
      if (previous) artifactBytes -= previous.glb.byteLength;
      artifacts.delete(reference);
    }
    function rememberArtifact(reference: string, rendered: KilnRenderResult) {
      forgetArtifact(reference);
      artifacts.set(reference, rendered);
      artifactBytes += rendered.glb.byteLength;
      while (artifacts.size > 24 || artifactBytes > 32 * 1024 * 1024) {
        forgetArtifact(artifacts.keys().next().value!);
      }
    }
    function getHost(runtime: KilnRuntime): HostState {
      if (hostState?.runtime === runtime) return hostState;
      const evaluator = runtime.cache.createCachedEvaluatorPort({ render: evaluateKiln }, {
        identity: () => `wauleflowKiln${kilnVersion}:strict:instanceOff`,
        cache: new runtime.cache.MemoryBuildCache(16 * 1024 * 1024),
      });
      const host = runtime.mcp.createKilnToolHost({
        programStore: createProgramStore(context, runtime),
        readSourceFile: async (path: string) => {
          const match = sourcePattern.exec(path);
          if (!match) throw new Error("只读取当前工作区内 Kiln 保存的不可变源码路径");
          return (await readRevision(context, `sha256:${match[1]}`, path)).code;
        },
        evaluatorProfile: "evaluator-required",
        evaluatorPort: { render: async (...args: Parameters<typeof evaluateKiln>) => {
          args[2]?.signal?.throwIfAborted();
          validateSourcePolicy(args[0], runtime.helperNames);
          return evaluator.render(...args);
        } },
        evaluatorCacheManaged: true,
        geometryPolicy: "strict",
        // 构建命中、父版比较和参数变体都不能代替出图；只暂存官方审阅钩子给出的候选。
        programArtifacts: {
          async record({ code, rendered, review }: { code: string; rendered: KilnRenderResult; review: Review }) {
            const call = calls.getStore();
            const reference = `sha256:${sourceHash(code)}`;
            const hash = `sha256:${createHash("sha256").update(rendered.glb).digest("hex")}`;
            if (!call || !review.ok || !review.requirements || !runtime.requirementsContextsEqual(review.requirements, rendered.requirements)
              || hash !== rendered.artifactGlbSha256 || hash !== review.viewFidelity?.inputGlbSha256) {
              throw new Error("Kiln 审阅回执与构建不一致，请重新渲染");
            }
            call.artifact = { reference, rendered };
            return reference;
          },
          get(reference: string, requirements: unknown) {
            const rendered = artifacts.get(reference);
            if (!rendered || !runtime.requirementsContextsEqual(rendered.requirements, requirements)) throw new Error("请先用 kiln_render 审阅当前修订");
            return { rendered };
          },
        },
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
      configureKilnSchemas(operationSchemas, referencePattern, sourcePattern);
      hostState = { host, runtime, operationSchemas };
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
        const active = getHost(loaded);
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
          limits,
          systemSandbox: false,
        });
      },
    }, {
      name: "kilnTool",
      label: "Holodeck / Kiln 官方建模工具",
      description: `调用官方 Kiln ${kilnVersion} 的真实工具定义与实现。优先直接依据 kilnPrepare 返回的 cheatsheet 与 advertised tools schema 一次性编写源码调用 kiln_render（直接校验、构建并出图），保留返回的 programRef 用于后续 kiln_source、kiln_edit、kiln_render 与 kiln_inspect；仅需速查表未覆盖的生僻 helper 或高级组合件时再按需调用 kiln_discover，避免盲目重复 discover；传 name=schemas,args={} 可查全部官方工具完整入参结构。图片会直接返回给模型；CPU 图只用于几何审查。programRef 的源码在工作区不可变保存，跨对话仍可用。${kilnSourceGuide} 仅 exportReady=true 时可调用 kilnExport，纯 Kiln helper 与安全 THREE 能力可用，禁止主机 I/O、动态代码及反射。`,
      parameters: z.toJSONSchema(toolInput, jsonSchemaOptions),
      prepareArguments: prepareKilnToolArgs,
      executionMode: "sequential",
      async execute(_id, raw, signal) {
        signal?.throwIfAborted();
        if (Buffer.byteLength(JSON.stringify(raw ?? null), "utf8") > 256 * 1024) throw new Error("Kiln 工具参数超过 256 KiB，请按 programRef 操作");
        const input = parseToolInput("kilnTool", toolInput, prepareKilnToolArgs(raw));
        const active = getHost(await getKilnRuntime(signal));
        signal?.throwIfAborted();
        if (input.name === "schemas") {
          return textResult({
            tools: active.host.defs
              .filter(def => operationNames.includes(def.name as typeof operationNames[number]))
              .map(def => ({
                name: def.name,
                description: def.description.replace("Invalid drafts keep a ref.", "Drafts rejected by the AST policy are not saved."),
                parameters: active.operationSchemas.get(def.name) ?? active.runtime.toJsonSchema(def.inputSchema),
              })),
          });
        }
        const operationArgs = normalizeKilnOperationArgs(input.name, input.args, active.operationSchemas.get(input.name));
        const source = operationArgs.code;
        if (typeof source === "string") operationArgs.code = normalizeKilnSource(source, active.runtime.helperNames);
        const call: KilnCall = {};
        const result = await calls.run(call, () => active.host.callTool(input.name, operationArgs, { signal: signal ?? new AbortController().signal }));
        signal?.throwIfAborted();
        const { content } = result;
        const hasImage = content.some(part => part.type === "image" && part.data.length > 0);
        const details = { engine: "@instruktlabs/kiln", version: kilnVersion, tool: input.name };
        for (const part of content) {
          if (part.type !== "text") continue;
          if (input.name === "kiln_discover") {
            if (operationArgs.capabilities === true) part.text = hostCapabilities(part.text);
            continue;
          }
          let receipt: Review & { programRef?: string; render?: Review; exportReady?: boolean; sourceNote?: string };
          try { receipt = JSON.parse(part.text); } catch { continue; }
          if (!receipt || typeof receipt !== "object") continue;
          if (source !== operationArgs.code && receipt.programRef) receipt.sourceNote = "已转换为 Kiln 普通脚本。编辑前用 kiln_source 读取此 programRef 的实际源码。";
          const direct = input.name === "kiln_render" || input.name === "kiln_edit";
          const reviewed = !result.isError && hasImage && receipt.ok === true && (input.name !== "kiln_edit" || receipt.render?.ok === true);
          if (direct) {
            receipt.exportReady = false;
            if (reviewed && call.artifact && call.artifact.reference === receipt.programRef) {
              rememberArtifact(call.artifact.reference, call.artifact.rendered);
              receipt.exportReady = true;
            } else if (reviewed && receipt.programRef && operationArgs.params && !call.artifact) {
              // 参数变体沿用默认版 programRef，不得把此前的默认 GLB 当成变体导出。
              forgetArtifact(receipt.programRef);
              receipt.next = "参数变体仅供预览。用 kiln_edit 将选定值写入源码默认值，再用 kiln_render 不传 params 出图。";
            }
          }
          for (const review of [receipt, receipt.render]) {
            if (typeof review?.next !== "string") continue;
            if (review.next.includes("kiln_renderer")) review.next = "检查出图错误，必要时调用 kilnPrepare，再用 kiln_render 重试。";
            if (review.next.includes("kiln_save")) review.next = receipt.exportReady
              ? review.next.replaceAll("kiln_save", "kilnExport") : "检查诊断，用 kiln_render 对默认修订出图后再调用 kilnExport。";
          }
          part.text = JSON.stringify(receipt);
        }
        if (result.isError) throw new Error(content.filter(part => part.type === "text").map(part => part.text).join("\n") || "Kiln 工具未完成，请根据错误修订源码");
        return { content, details };
      },
    }, {
      name: "kilnExport",
      label: "导出 Kiln 模型到 WauleFlow 工作区",
      description: "导出本会话 kiln_render 或 kiln_edit 实际出图且 exportReady=true 的 programRef 的精确 GLB，不重新执行源码。独占新增到工作区 assets/wauleDirector/kiln/models/，返回 path、bytes、tris 和 kiln:{programId,revisionId,sourcePath,glbSha256,deliveryPath}。修改已有模型时传原 programId 保持谱系。参数变体、缓存淘汰或跨会话后须先对默认修订重新出图。",
      parameters: z.toJSONSchema(exportInput, jsonSchemaOptions),
      prepareArguments: prepareKilnExportArgs,
      executionMode: "sequential",
      async execute(_id, raw, signal) {
        const input = parseToolInput("kilnExport", exportInput, prepareKilnExportArgs(raw));
        signal?.throwIfAborted();
        const source = await readRevision(context, input.programRef);
        const rendered = artifacts.get(input.programRef);
        if (!rendered) throw new Error("请先对这个精确 programRef 调用 kiln_render 获取当前真实视图，再导出；旧会话或已淘汰的构建不能当作当前已审阅资产");
        const glbHash = /^sha256:([a-f0-9]{64})$/.exec(rendered.artifactGlbSha256);
        if (!glbHash || `sha256:${createHash("sha256").update(rendered.glb).digest("hex")}` !== rendered.artifactGlbSha256) throw new Error("已审阅 GLB 字节发生变化或哈希格式无效，未导出，请重新渲染");
        signal?.throwIfAborted();
        const path = `${modelsPrefix}/model${crypto.randomUUID().replaceAll("-", "")}.glb`;
        const deliveryPath = `${deliveriesPrefix}/delivery${crypto.randomUUID().replaceAll("-", "")}.json`;
        const kiln = { programId: input.programId ?? crypto.randomUUID(), revisionId: input.programRef.slice(7), sourcePath: source.path, glbSha256: glbHash[1], deliveryPath };
        const delivery = { path, bytes: rendered.glb.byteLength, kiln };
        await context.files.mkdir(modelsPrefix, true);
        await context.files.mkdir(deliveriesPrefix, true);
        // 两次独占新增之间不响应取消，避免已写入模型却缺少交付清单。
        signal?.throwIfAborted();
        await context.files.writeFile(path, rendered.glb, true);
        await context.files.writeFile(deliveryPath, JSON.stringify(delivery, null, 2), true);
        const metaName = typeof rendered.meta?.name === "string" && rendered.meta.name.trim() ? rendered.meta.name.trim().slice(0, 160) : "Kiln 模型";
        return textResult({ ...delivery, mimeType: "model/gltf-binary", tris: rendered.tris, name: input.name ?? metaName, programRef: input.programRef, artifactGlbSha256: rendered.artifactGlbSha256, warnings: rendered.warnings });
      },
    }];
    return tools;
  },
};

export default plugin;
