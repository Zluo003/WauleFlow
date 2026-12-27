import { unref, type MaybeRef } from "vue";
import { nodeTools, z, type NodeMediaValue } from "@wauleflow/nodes-scaffold/runtime";
import type { MediaTool } from "@wauleflow/node-shared/mediaTools";
import { registerMediaToolboxNodeTools, type MediaToolDialogHandle } from "@wauleflow/node-shared/registerMediaToolboxNodeTools";
import { videoTools } from "./videoTools";

export interface VideoPlayerToolHandle {
  captureFrameProgrammatic(options?: {
    position?: "current" | "first" | "last";
    timeSeconds?: number;
    signal?: AbortSignal;
  }): Promise<{
    nodeId: string;
    url: string;
    mimeType: string;
    timeSeconds: number;
  }>;
}

export interface VideoActionsToolHandle {
  extractAudioProgrammatic(signal?: AbortSignal): Promise<{
    nodeId: string;
    audioNodeId: string;
    url: string;
    mimeType: string;
    duration: number;
  }>;
  separateAudioVideoProgrammatic(signal?: AbortSignal): Promise<{
    nodeIds: string[];
    videoNodeId: string;
    audioNodeId: string;
    video: { nodeId: string; type: string; label: string; url: string; mimeType: string };
    audio: { nodeId: string; type: string; label: string; url: string; mimeType: string };
    duration: number;
  }>;
  trimVideoProgrammatic(options: { start: number; end: number; signal?: AbortSignal }): Promise<{
    nodeId: string;
    videoNodeId: string;
    url: string;
    mimeType: string;
    start: number;
    end: number;
    duration: number;
  }>;
  createRetakeNodeProgrammatic(signal?: AbortSignal): Promise<{
    nodeId: string;
    type: string;
    label: string;
  }>;
  createFrameAnalysisNodeProgrammatic(signal?: AbortSignal): Promise<{
    nodeId: string;
    type: string;
    label: string;
  }>;
  tools?: readonly MediaTool[];
  toolDialog?: MaybeRef<MediaToolDialogHandle | undefined>;
}

export function registerVideoNodeTools(options: {
  getPlayer: () => VideoPlayerToolHandle | undefined;
  getActions: () => VideoActionsToolHandle | undefined;
  getSource: () => NodeMediaValue | undefined;
  ensureIdle?: () => void;
}) {
  function requireActions() {
    options.ensureIdle?.();
    const actions = options.getActions();
    if (!actions) throw new Error("视频处理能力尚未就绪，请稍后重试");
    return actions;
  }

  nodeTools.register({
    name: "captureFrame",
    description: "截取当前视频的一帧并在画布右侧生成图片节点；可传 position（current/first/last，默认 current）或精确秒数 timeSeconds，返回新图片节点 ID、路径与截帧时间",
    parameters: z.strictObject({
      position: z.enum(["current", "first", "last"]).optional(),
      timeSeconds: z.number().finite().min(0).optional(),
    }),
    async execute({ position, timeSeconds }, { signal }) {
      signal?.throwIfAborted();
      options.ensureIdle?.();
      let player = options.getPlayer();
      if (!player && options.getSource()) {
        const deadline = Date.now() + 5000;
        while (!player && Date.now() < deadline) {
          signal?.throwIfAborted();
          await new Promise<void>(resolve => setTimeout(resolve, 40));
          player = options.getPlayer();
        }
      }
      if (!player) throw new Error("当前节点没有可截帧的视频或播放器尚未就绪");
      // 严格 JSON Schema 模型指定 position（current/first/last）时常顺手为可选 timeSeconds 填占位 0，避免把当前帧或尾帧误截成第 0 秒。
      const effectiveTimeSeconds = (position === "current" || position === "first" || position === "last") && timeSeconds === 0 ? undefined : timeSeconds;
      return player.captureFrameProgrammatic({ position, timeSeconds: effectiveTimeSeconds, signal });
    },
  });

  nodeTools.register({
    name: "extractAudio",
    description: "从当前视频提取音轨并在画布右侧创建音频节点，原视频保留，返回新音频节点 ID 与文件信息",
    parameters: z.strictObject({}),
    async execute(_args, { signal }) {
      signal?.throwIfAborted();
      return requireActions().extractAudioProgrammatic(signal);
    },
  });

  nodeTools.register({
    name: "separateAudioVideo",
    description: "将当前视频分离为静音视频节点和音频节点并在画布右侧创建，原视频保留，返回新节点 ID 与文件信息",
    parameters: z.strictObject({}),
    async execute(_args, { signal }) {
      signal?.throwIfAborted();
      return requireActions().separateAudioVideoProgrammatic(signal);
    },
  });

  nodeTools.register({
    name: "trimVideo",
    description: "按起止秒数（0 <= start < end <= 视频时长）截取当前视频片段并在画布右侧生成新视频节点，原视频保留",
    parameters: z.strictObject({
      start: z.number().finite().min(0),
      end: z.number().finite().positive(),
    }).refine(args => args.end > args.start, "结束时间必须大于开始时间"),
    async execute({ start, end }, { signal }) {
      signal?.throwIfAborted();
      return requireActions().trimVideoProgrammatic({ start, end, signal });
    },
  });

  nodeTools.register({
    name: "createRetakeNode",
    description: "基于当前视频在画布右侧创建一个已连线的片段重拍视频生成节点，返回新节点 ID",
    parameters: z.strictObject({}),
    async execute(_args, { signal }) {
      signal?.throwIfAborted();
      return requireActions().createRetakeNodeProgrammatic(signal);
    },
  });

  nodeTools.register({
    name: "createFrameAnalysisNode",
    description: "基于当前视频在画布右侧创建一个已连线的逐帧拉片分析节点，返回新节点 ID",
    parameters: z.strictObject({}),
    async execute(_args, { signal }) {
      signal?.throwIfAborted();
      return requireActions().createFrameAnalysisNodeProgrammatic(signal);
    },
  });

  registerMediaToolboxNodeTools({
    tools: () => options.getActions()?.tools ?? videoTools,
    getDialog: () => unref(options.getActions()?.toolDialog),
    getSource: options.getSource,
  });
}
