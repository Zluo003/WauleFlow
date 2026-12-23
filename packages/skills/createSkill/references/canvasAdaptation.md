# WauleFlow 画布特性适配指南

本指南用于将外部导入的技能或用户自定义流程，改造为与 WauleFlow 画布工作台、节点体系及算力守则高度契合的可执行技能。适配原则：**保留原技能的核心专业知识与审美方法，仅将执行载体、工具调用与交互节奏精准对接到 WauleFlow 原生能力**。

## 1. WauleFlow 核心画布与节点能力速查

| 创作环节 | WauleFlow 原生载体 | 推荐操作与节点函数 |
| --- | --- | --- |
| 策划、脚本、分镜表、提示词文档 | `textNode`（文本节点）+ `groupNodes`（分区分组） | 用 `batchCanvas` 一次性创建多个文本节点并分区归组，设 `fitView: true`；长篇定稿可同步落工作区 `.md` 保持全文一致 |
| 已有图片、视频、音频素材 | `imageNode` / `videoNode` / `audioNode` | 用 `importToCanvas` 从工作区或全局素材库导入，或复用画布已有输出节点；归档成果用 `saveNodesToAssets` |
| 图片生成与视觉资产 | `imageGenerationNode` | 通过 `connectNodes` 连入参考图节点，核对引用顺序后在提示词中写 `{{ref 1}}`、`{{ref 2}}`；生成用 `node:configureAndGenerateImage`；支持 `midjourney-v9` 首轮四宫格与 `node:upscaleMidjourney` 一步 4K 放大、`muse-image-2.0`（2K）等最新云端模型及 `listHistory`/`selectHistory` |
| 图像精修与衍生处理 | 图像节点内置能力 | 按节点实际注册函数调用：`splitGrid`（分格切图）、`adjustLighting`（调整光线）、`changeAngle`（更换视角）、`inpaintImage`（涂抹重绘）、`generatePanorama`（全景图）、`annotateImage`、图层拆解及 `listMediaTools`/`runMediaTool` 等 |
| 视频生成与动态分镜 | `videoGenerationNode` | 上游角色/场景/首尾帧图片或参考视频节点连线至视频节点，用 `{{ref N}}` 绑定主体与参考；生成用 `node:configureAndGenerateVideo`（支持 Seedance 最新系列含 `seedance-2.6-flash` 480p、`muse-video-2.0` 720p/4–30s 等）；支持 `upgradeDraftVideo`（Kling 草稿转正）、`setRetakeClips`（片段重拍），衔接与精修按需用 `captureFrame`、`createRetakeNode`、`createFrameAnalysisNode`、`trimVideo` |
| 配音、原创音乐与音频处理 | `audioGenerationNode` / `audioNode` | 用 `node:configureAndGenerateAudio` 生成配音或原创音乐：`seed-audio-1.5` 支持 `text-reading` / `omni-dubbing` / `voice-design` 音色设计；`suno-v6`/`suno-v6.1` 支持灵感/自定义歌词/自定义纯音乐结构指令及 `selectMusicTrack` 切曲、`spawnMusicTrackNodes` 派发独立音频节点；剪辑/变速/转写调用 `clipAudio`、`changeAudioSpeed`、`transcribeAudio`、`extractAudio`、`separateAudioVideo` |
| 逐帧拉片分析 | `frameAnalysisNode` | 绑定参考视频后调用 `getConfig`、`setConfig`、`setVideo`、`runAnalysis`、`runAiSummary`、`getAnalysisResult` 拆解镜号、景别、运镜与时间轴 |
| 3D 白模预演与导播 | `wauleDirector` + 服务端 `kiln*` | 画布节点提供 `worldBegin`、`worldTool`、`worldApply` 及 `editor*` 等 47 项 3D 建景/排演/分镜/导出函数，并配合服务端 `kilnPrepare`、`kilnTool`、`kilnExport` 代码建模工具（查询时 `getNodeTools` 默认 `limit=50`、最大 `100`） |
| 全局模型查询与无画布媒体工具 | 全局服务端工具 | 随时调用 `listModels` 查最新全模态模型与能力、`getMediaPrice` 查预估报价；无画布或批量离线处理时可直接调用 `generateMedia`、`mediaTask`、`transcribeAudio`、`processLocalMedia` |
| 多画布组织 | `addCanvas` / `switchCanvas` / `renameCanvas` | 简单任务直接在当前画布分区（`groupNodes`）；大型多集/多模块项目才拆分画布，传入 `canvasId` 可直接读写后台画布而不切换界面，跨画布通过素材引用衔接 |

## 2. 按技能形态选择适配策略

### A. 文本企划 / 剧本 / 分镜 / 提示词类技能
- **常见问题**：外部技能常要求把几千字脚本、多条提示词或分镜表全吐在聊天窗口，用户难以二次编辑和下游复用。
- **适配方案**：
  - 明确要求将正式产出通过 `batchCanvas` 写入结构化的 `textNode`（按模块或场次拆分，不截断正文），必要时用 `groupNodes` 框选分组并 `fitView: true`；
  - 聊天框仅输出简短摘要、成果位置与需要用户确认的关键决定；
  - 明确区分「规划文本节点」与「生成提示词」：不把整篇剧本或分镜表直接连线喂给生图/生视频节点，而是提炼为单张/单段专用提示词。

### B. 图像设计 / 电商海报 / 角色资产 / 修图类技能
- **常见问题**：外部技能常写「调用 Python / Stable Diffusion / Midjourney / ComfyUI / DALL·E API 脚本出图」或假设能直接输出图片文件。
- **适配方案**：
  - 将外部生图命令全部替换为 WauleFlow 画布的 `imageGenerationNode` 工作流；
  - 涉及主体一致、换装、多角度、参考风格或参考产品图时，明确写出「先建立或定位上游 `imageNode` / 已确认的资产节点 → `connectNodes` 连线到目标 `imageGenerationNode` → 提示词用 `{{ref 1}}`、`{{ref 2}}` 标明参考编号与用途」；
  - 涉及局部修改、补光、换机位、四宫格/九宫格拆图、拆图层等步骤时，优先引导调用图像节点原生工具（`inpaintImage`、`adjustLighting`、`changeAngle`、`splitGrid` 等）而非从头盲重生成。

### C. 视频 / 短片 / 动态广告 / 漫剧制作类技能
- **常见问题**：外部技能常假设能用 ffmpeg/CLI 自动拼片、直接调外部视频平台接口，或要求每隔几秒轮询生成结果。
- **适配方案**：
  - 改为「资产确认 → 逐段专用提示词 → `videoGenerationNode` 多参连线（`{{ref N}}`）生成 → 可选 `audioGenerationNode` 配音」的画布节点链路；
  - 若任务包含多步骤创作，设计清晰的确认关口，不因一句泛泛要求就一次性堆满未确认的生成节点；
  - 显式写入「**严禁轮询**」：提交异步生成任务后直接结束本轮告知用户等待画布出图，待用户告知出图后再继续下一步。

### D. 分析 / 审稿 / 改写 / 知识问答类技能
- **常见问题**：强行套用重型画布模板，导致用户只想润色一段台词或评审一张图却被迫走繁琐流程。
- **适配方案**：
  - 保持轻量直接！支持读取用户 `@` 提及的节点/素材、聊天附件或画布当前选中节点（`findCanvasNodes({ selectedOnly: true })`）作为分析对象；
  - 默认直接在对话中输出结构化结果；仅当用户明确要求「写进画布 / 做成节点 / 生成修改版」时，才操作画布节点。

## 3. 必须植入适配技能的平台通用守则

向适配后的 `SKILL.md` 融入以下简明规则（用贴合该技能语境的精炼表述，避免机械粘贴整篇手册）：

1. **优先零轮次直用初始快照**：当前画布快照（`snapshot`）与预载节点函数（`preloadedNodeTools`）已含所需节点 ID、端口和参数 Schema 时，直接调用 `batchCanvas` / `nodeTools`，不重复查询已知画布状态；未知类型、端口或函数时以 `getCanvas` / `getCanvasNodes` / `getNodeTools` 实际返回为准，不猜 ID、不直接手改画布 JSON。
2. **多步合并编排**：连续创建节点、连线、移动、分组时使用单次 `batchCanvas`（支持 `alias` 与 `"$ref:<alias>"`），完成后用 `fitView: true` 或 `fitCanvas` 居中展示。
3. **模型与参数尊重真实能力**：不把外部固定模型名写死为唯一选项，也不保留平台已移除的视频关闭音频开关或随机种子（seed）假设；优先使用用户指定模型，未指定时按 `listModels` / 节点 `node:getConfig` 返回的可用 WauleFlow 云端模型列表选择匹配规格的模型，需要估价时用 `getMediaPrice`。
4. **智能确认与算力透明**：
   - 用户本轮明确指定单步生成或媒体处理指令时直接执行，不做多余拦截；
   - 需要一次性批量发起 **≥ 2 个计费生成任务**（如多张资产、多镜视频）时，先给出对象数量、模型、规格、核心提示词与参考映射方案，经 `askUser` 或对话确认后再触发生成。
5. **安全与权限边界**：
   - 不保留要求执行不受控本机命令、读取用户敏感凭据或绕过平台调用外部付费 API 的步骤；
   - 外部技能自带的纯文本知识库、配色表、提示词范式、评审清单保存在该技能目录的 `references/` 下，在 `SKILL.md` 中按阶段指引按需读取。
