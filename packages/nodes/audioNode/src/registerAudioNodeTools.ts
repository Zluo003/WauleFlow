import { unref, type MaybeRef } from "vue";
import { nodeTools, z, type NodeMediaValue } from "@wauleflow/nodes-scaffold/runtime";
import type { MediaTool, MediaToolProgrammaticResult } from "@wauleflow/node-shared/mediaTools";
import { registerMediaToolboxNodeTools, type MediaToolDialogHandle } from "@wauleflow/node-shared/registerMediaToolboxNodeTools";
import type { AudioSegment } from "./audioProcessing";

export interface AudioActionsToolHandle {
  clipAudioProgrammatic(options: { segments: AudioSegment[]; signal?: AbortSignal }): Promise<MediaToolProgrammaticResult & { nodeId: string | undefined }>;
  changeAudioSpeedProgrammatic(options: { speed: number; signal?: AbortSignal }): Promise<MediaToolProgrammaticResult & { nodeId: string | undefined; speed: number }>;
  audioSourceTools?: MaybeRef<readonly MediaTool[]>;
  toolDialog?: MaybeRef<MediaToolDialogHandle | undefined>;
}

const audioSegmentSchema = z.strictObject({
  start: z.number().finite().min(0),
  end: z.number().finite().positive(),
}).refine(segment => segment.end > segment.start, "结束时间必须大于开始时间");

export function registerAudioNodeTools(options: {
  getActions: () => AudioActionsToolHandle | undefined;
  getSource: () => NodeMediaValue | undefined;
  transcribeAsync: (signal?: AbortSignal) => Promise<{ nodeId: string; text: string }>;
  ensureIdle?: () => void;
}) {
  function requireActions() {
    options.ensureIdle?.();
    const actions = options.getActions();
    if (!actions) throw new Error("音频处理能力尚未就绪，请稍后重试");
    return actions;
  }

  nodeTools.register({
    name: "transcribeAudio",
    description: "将当前节点的音频进行语音转文字，并在画布右侧创建文本节点，返回新文本节点 ID 与识别文本",
    parameters: z.strictObject({}),
    async execute(_args, { signal }) {
      signal?.throwIfAborted();
      options.ensureIdle?.();
      return options.transcribeAsync(signal);
    },
  });

  nodeTools.register({
    name: "clipAudio",
    description: "按保留片段裁剪当前音频并在画布右侧生成新音频节点；支持传入多段 segments（[{ start, end }]）或单段 start/end（单位秒），原音频保留",
    parameters: z.strictObject({
      segments: z.array(audioSegmentSchema).min(1).max(64).optional(),
      start: z.number().finite().min(0).optional(),
      end: z.number().finite().positive().optional(),
    }).refine(args => {
      const hasSegments = args.segments !== undefined;
      // 严格 JSON Schema 模型传入 segments 时常给可选 start 填占位 0（end:0 已被公共清洗剔除）；仅当 start 非零或提供 end 时才视为混用。
      const hasExplicitStartOrEnd = (args.start !== undefined && !(hasSegments && args.start === 0 && args.end === undefined)) || args.end !== undefined;
      if (hasSegments && hasExplicitStartOrEnd) return false;
      if (hasSegments) return true;
      return args.start !== undefined && args.end !== undefined && args.end > args.start;
    }, "请提供 segments 数组，或提供满足 end > start 的 start 和 end（不可混用）"),
    async execute(args, { signal }) {
      signal?.throwIfAborted();
      const segments: AudioSegment[] = args.segments ?? [{ start: args.start!, end: args.end! }];
      return requireActions().clipAudioProgrammatic({ segments, signal });
    },
  });

  nodeTools.register({
    name: "changeAudioSpeed",
    description: "调整当前音频的播放速度（0.1 至 4 倍）并在画布右侧生成新音频节点，原音频保留",
    parameters: z.strictObject({
      speed: z.number().finite().min(0.1).max(4),
    }),
    async execute({ speed }, { signal }) {
      signal?.throwIfAborted();
      return requireActions().changeAudioSpeedProgrammatic({ speed, signal });
    },
  });

  registerMediaToolboxNodeTools({
    tools: () => unref(options.getActions()?.audioSourceTools) ?? [],
    getDialog: () => unref(options.getActions()?.toolDialog),
    getSource: options.getSource,
  });
}
