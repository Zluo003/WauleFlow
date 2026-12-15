import { Router } from "express";
import { z } from "zod";
import type { CanvasInfo } from "@wauleflow/tools-scaffold/runtime";
import type { AgentEvent } from "@/agent/runtime/types";
import { validateFields } from "@/lib/middleware";
import u from "@/utils";
import { translateError, translateMessage } from "@/lib/i18n";
import { thinkingLevels } from "@/lib/modelReasoning";
import { getAgentModelConfiguration } from "@/agent/runtime/model";
import { timeZoneSchema } from "@/agent/runtime/schedule";

const canvasSnapshotPortSchema = z.strictObject({
  id: z.string().min(1).max(128),
  type: z.enum(["source", "target"]),
  dataType: z.union([z.string().min(1).max(64), z.array(z.string().min(1).max(64)).min(1).max(16)]),
  label: z.string().max(200).optional(),
});

const canvasSnapshotNodeSchema = z.strictObject({
  id: z.string().min(1).max(256),
  type: z.string().min(1).max(256),
  label: z.string().max(200),
  position: z.strictObject({ x: z.number().finite(), y: z.number().finite() }),
  parentNode: z.string().min(1).max(256).optional(),
  selected: z.boolean().optional(),
  ports: z.array(canvasSnapshotPortSchema).max(32).optional(),
  outputSummary: z.record(z.string(), z.json()).optional(),
  configSummary: z.record(z.string(), z.json()).optional(),
});

const canvasSnapshotEdgeSchema = z.strictObject({
  id: z.string().min(1).max(256),
  source: z.string().min(1).max(256),
  sourceHandle: z.string().max(128).optional(),
  target: z.string().min(1).max(256),
  targetHandle: z.string().max(128).optional(),
});

const canvasSnapshotSchema = z.strictObject({
  totalNodes: z.number().int().min(0).max(100000),
  totalEdges: z.number().int().min(0).max(200000),
  selectedNodeIds: z.array(z.string().min(1).max(256)).max(100),
  availableNodeTypes: z.array(z.strictObject({
    type: z.string().min(1).max(256),
    label: z.string().max(200),
  })).max(40),
  nodes: z.array(canvasSnapshotNodeSchema).max(60),
  edges: z.array(canvasSnapshotEdgeSchema).max(120),
  truncatedNodes: z.boolean().optional(),
  truncatedEdges: z.boolean().optional(),
});

const inputSchema = z.object({
  prompt: z.string().trim(), directory: z.string().min(1),
  operation: z.literal("compact").optional(),
  runId: z.uuid().optional(),
  expectedRunId: z.uuid().optional(),
  attachments: u.agent.agentAttachmentsSchema.optional(),
  mentions: u.agent.agentMentionsSchema.optional(),
  providerId: z.string().min(1), modelId: z.string().min(1),
  thinkingLevel: z.enum(thinkingLevels).optional(),
  timeZone: timeZoneSchema.optional(),
  sessionFile: z.string().regex(/^[\w-]+\.jsonl$/).optional(),
  goalStart: z.strictObject({ id: z.uuid(), revision: z.number().int().positive() }).optional(),
  resendFrom: z.string().min(1).max(128).optional(),
  streamingBehavior: z.enum(["steer", "followUp"]).optional(),
  canvas: z.strictObject({
    // 允许空 id：尚未打开画布时前端仍会带上画布上下文，Agent 可据此调用 addCanvas/getCanvas。
    id: z.string().max(256),
    tools: z.array(z.strictObject({
      nodeId: z.string().min(1).max(256),
      name: z.string().max(101).regex(/^node:[a-z][a-zA-Z0-9]*$/),
      nodeLabel: z.string().max(200).optional(),
      description: z.string().max(4000),
      parameters: z.record(z.string(), z.json()).refine(value => value.type === "object", "函数参数必须是 object JSON Schema"),
    })).max(1000),
    snapshot: canvasSnapshotSchema.optional(),
  }).optional(),
});

export default Router().post("/", validateFields(inputSchema.shape), async (req, res) => {
  const { directory, canvas, runId = crypto.randomUUID(), ...options } = inputSchema.parse(req.body);
  if (options.operation === "compact" && (!options.sessionFile || options.prompt.trim().length > 8000 || options.resendFrom || options.streamingBehavior ||
    options.expectedRunId || options.goalStart || options.attachments?.length || options.mentions?.length || canvas)) {
    throw Object.assign(new Error("请在空闲的主对话中单独压缩上下文"), { status: 400 });
  }
  if (options.goalStart && (!options.sessionFile || options.streamingBehavior || options.expectedRunId || options.resendFrom)) {
    throw Object.assign(new Error("请在空闲的目标会话中开始新一轮"), { status: 400 });
  }
  if (options.streamingBehavior && !options.expectedRunId) {
    throw Object.assign(new Error("排队或引导需要指定当前任务标识，请刷新对话后重试"), { status: 400 });
  }
  const controller = new AbortController();
  let bridge: ReturnType<typeof u.canvas.createCanvasContext> | undefined;
  let questions: ReturnType<typeof u.question.createQuestionContext> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let send: ((event: AgentEvent) => void) | undefined;
  let unregister = () => {};
  const finished = Promise.withResolvers<void>();
  const close = () => { clearInterval(heartbeat); bridge?.dispose(); questions?.dispose(); controller.abort(); };
  const stop = () => { controller.abort(new DOMException("已停止生成", "AbortError")); close(); };
  res.once("close", close);
  req.once("aborted", close);
  req.socket.once("close", close);
  try {
    if (req.aborted || res.destroyed || req.socket.destroyed) close();
    controller.signal.throwIfAborted();
    const workspace = u.workspace.resolveWorkspace(req, directory);
    const run = { runId, directory: workspace.then(cwd => cwd, () => undefined), abort: stop, finished: finished.promise };
    unregister = u.agent.registerAgentRun(run);
    const cwd = await workspace;
    controller.signal.throwIfAborted();
    if (options.operation !== "compact") await getAgentModelConfiguration(options.providerId, options.modelId, options.thinkingLevel);
    res.set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    send = (event: AgentEvent) => {
      if (event.type === "error") event = { ...event, message: translateMessage(event.message) };
      if (event.type === "session") options.sessionFile = event.file;
      u.agent.trackAgentEvent(cwd, options.sessionFile, event);
      if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };
    bridge = canvas ? u.canvas.createCanvasContext(cwd, canvas as CanvasInfo, send, reason => controller.abort(reason)) : undefined;
    questions = u.question.createQuestionContext(cwd, send, stop);
    heartbeat = setInterval(() => {
      if (!res.destroyed && !res.writableEnded && !res.writableNeedDrain) res.write("\n");
    }, 20000);
    await u.agent.run({ ...options, runId, cwd, canvas: bridge?.context, question: questions.context, signal: controller.signal, onCancel: stop }, send);
    send({ type: "done" });
  } catch (error) {
    if (!res.headersSent) throw error;
    send?.({ type: "error", message: error instanceof Error ? translateError(error) : translateMessage("Agent 运行失败") });
  } finally {
    clearInterval(heartbeat);
    res.off("close", close);
    req.off("aborted", close);
    req.socket.off("close", close);
    bridge?.dispose();
    questions?.dispose();
    unregister();
    finished.resolve();
    if (res.headersSent && !res.writableEnded) res.end();
  }
});
