// 按平台维护默认优先走 CPU 的内置 ONNX 模型清单。
// 仅在调用方未显式指定 device（undefined 或 "auto"）时生效，不覆盖显式 "gpu" / "cpu" 请求；
// 且按平台精细隔离，避免 macOS CoreML 缺陷误伤 Windows DirectML（NVIDIA / AMD）加速。
const allPlatformCpuDefaultModels: ReadonlySet<string> = new Set([
  // 0.7 MB 极小模型，CPU 仅 5ms（200 FPS）；GPU 调度与编译开销远大于计算收益。
  "vitTrack",
  // 1.25 MB LSTM 循环状态小模型 + 末块变长 batch，CPU 仅 183ms（比 CoreML 快 2.1×）；GPU 调度与动态编译得不偿失。
  "sileroVad",
  // SenseVoice Small INT8（QUInt8 DynamicQuantizeLinear + MatMulInteger 变长时序），CPU 17s 音频仅 416ms（比 CoreML 快 8×），DirectML 亦不擅长 INT8 动态量化变长序列。
  "whisper",
]);

const cpuDefaultModelsByPlatform: Partial<Record<NodeJS.Platform, ReadonlySet<string>>> = {
  darwin: new Set([
    // 音频：CoreML 默认 ANE 路径下 add_67 输出 100% NaN 且总耗时 23.8s；即使切 MLProgram 仍需 59.4s，纯 CPU 仅 3.3s。
    "demucs",
    // 视频：CoreML 有限数静默崩坏（maxAbsDiff=1.0），中英文字幕识别成乱码；CPU 快 2× 且准确。
    "ppOcrV5Rec",
    // 视频：CoreML 有限数静默崩坏（前景均值坍缩发黑、pha maxAbsDiff=1.0）；CPU 快 1.6× 且正常。
    "rvmMobileNet",
    // 视频：CoreML 概率偏置导致字幕框膨胀（maxAbsDiff=1.0）且慢 1.5~1.7×；CPU 精准更快。
    "ppOcrV5Det",
    // 视频：CoreML 含 18 个 GridSample，720p 单帧 3690ms（比 CPU 985ms 慢 3.7×）；Windows DirectML 保留 auto。
    "rife",
    // 图像：CoreML 动态尺寸重复编译慢 3~12×（视频字幕擦除慢 12×）；Windows DirectML 保留 auto。
    "migan",
    // 图像：CoreML ViT 全尺寸比 CPU 慢 1.6~2.5×；Windows DirectML 保留 auto。
    "depthAnything",
    // 图像：CoreML 动态尺寸比 CPU 慢 2.3~12.7×；Windows DirectML 保留 auto。
    "animeFace",
    // 图像：CoreML 动态尺寸比 CPU 慢 1.4~3×（252 KB 极轻量模型）；Windows DirectML 保留 auto。
    "teed",
    // 图像：单图单次推理，CoreML 冷启动 1880ms vs CPU 114ms（慢 16.5×）。
    "palmDetection",
    // 图像：单图 1~2 次推理，CoreML 冷启动 806ms vs CPU 139ms（慢 5×）。
    "handPose",
    // 图像：单图对齐固定调 2 次，CoreML 0.95s vs CPU 0.31s（慢 3×）。
    "xfeat",
  ]),
  win32: new Set([
    // 随各模型组 Windows DirectML 兼容性评估按需补充。
  ]),
};

export function resolveDefaultDevice(
  modelId: string,
  requested?: "auto" | "cpu" | "gpu",
  platform: NodeJS.Platform = process.platform,
): "auto" | "cpu" | "gpu" {
  if (requested === "cpu" || requested === "gpu") return requested;
  if (allPlatformCpuDefaultModels.has(modelId)) return "cpu";
  return cpuDefaultModelsByPlatform[platform]?.has(modelId) ? "cpu" : "auto";
}
