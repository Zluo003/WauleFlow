---
name: createSkill
description: 创建、安装并适配 WauleFlow 技能（Skill）。当用户要求建立自定义技能、安装外部技能文件或压缩包（.md/.zip/.tar/.tar.gz/.tgz）、从链接（含 GitHub）或文本/提示词导入技能，并将技能改造适配为契合 WauleFlow 画布特性的可执行工作流时使用。
metadata:
  version: "1.1.0"
  displayName: 创建技能
  author: WauleFlow
---

# 创建技能

帮助用户快速建立自定义技能或安装外部技能，并按 WauleFlow 画布与工具特性做好轻量、高保真的适应性匹配。全程使用 `skillOperator` 落盘到全局技能目录（`scope: "global"`，除非用户明确指定仅在当前工作区创建）。讨论、创建或安装技能本身时，**不启动其他制作工作流，也不向当前作品画布乱建业务节点**。

## 一、极速分流与安装（2–4 轮完成）

### 1. 安装外部技能（压缩包 / `.md` / 工作区目录 / HTTP 或 GitHub 链接）
- **直接安装，禁止用 `sandbox` 拆包或扫描**：收到用户上传的 `.zip`、`.tar`、`.tar.gz`、`.tgz`、`.md`、工作区目录或链接后，**直接调用** `skillOperator({ action: "install", source, name?, displayName? })`：
  - `install` 原生支持剥离压缩包外层包装目录（自动忽略外围 `README`、`SHA256SUMS`、`安装说明` 等文件）并完整安装 `SKILL.md` 及全部 `references/`、`scripts/` 等附属资料；
  - 默认 `overwrite: false` 安全防误覆盖。若返回同名技能已存在，向用户说明并确认是 `overwrite: true` 覆盖更新还是换新名称，**严禁覆盖内置技能**；
  - **严禁调用 `sandbox` 解压压缩包、批量扫描 `references/` 或手工重打包 ZIP**。
- **最小侵入式 `patch` 适配**：
  - 直接阅读 `install` 返回的 `mainContent`（若 `mainContentTruncated: true`，结合 `headings` 目录仅按需用 `skillOperator({ action: "read", name, offset, limit })` 查看特定段落，不盲读全文）；
  - 使用**单次** `skillOperator({ action: "patch", scope: "global", name, edits })` 完成主 `SKILL.md` 的 WauleFlow 适配（完善中文 `description`/`metadata.displayName`、在正文顶部插入精炼的 `## WauleFlow 使用约定`、局部替换明确冲突的外部 CLI/脚本调用）；
  - **完整保留原技能的专业方法论与 `references/` 知识库**，不逐行改写或批量重写十几个附属参考文件（仅当某个附属文件明确写死了冲突的外部生图/CLI 工具命令且直接影响执行时，才对该处做定点 `patch`）。

### 2. 从零创建自定义技能（口述需求 / 粘贴提示词、规范、SOP）
- 先用 `skillOperator({ action: "list" })` 检查是否重名；
- 目标、输入与产出清晰时直接拟定结构并创建；仅当核心用途或交付形态模糊无法推断时，合并提出 1–2 个简洁问题确认；
- 使用 `skillOperator({ action: "create", scope: "global", name, content })` 写入主 `SKILL.md`，长篇参考表/风格库再按需创建 `references/<小驼峰名>.md`。

## 二、WauleFlow 画布特性适配速查（内联直用）

按目标技能的业务形态精准植入精炼的 `## WauleFlow 使用约定`（如需更详尽案例才按需读取 [画布特性适配指南](references/canvasAdaptation.md)，默认无需额外轮次读取）：

| 技能业务形态 | WauleFlow 原生落点与工具 | 适配要点 |
| --- | --- | --- |
| 策划、剧本、分镜、提示词产出 | `textNode` + `groupNodes` + `batchCanvas` | 用户只要文字时对话直出；正式分镜/脚本/提示词合并写入画布 `textNode` 并分组（`fitView: true`），不把整篇规划直接连线喂给生成节点 |
| 图像设计、视觉资产、修图衍生 | `imageGenerationNode` / `imageNode`、`connectNodes` + `{{ref N}}` | 将外部生图脚本/CLI 替换为画布生图节点与参考连线（最新模型用 `listModels` 查，含 `midjourney-v9` 四宫格 + `upscaleMidjourney` 4K 放大、`muse-image-2.0` 2K 等）；局部精修优先调用节点内置能力（`inpaintImage`、`adjustLighting`、`changeAngle`、`splitGrid`、`generatePanorama`、图层拆解等）；归档用 `saveNodesToAssets` |
| 视频、短片、动态分镜、配音与配乐 | `videoGenerationNode` / `audioGenerationNode` / `videoNode` / `audioNode` | 上游确认资产连线并用 `{{ref N}}` 标注职责；视频支持 Seedance 最新系列（含 `seedance-2.6-flash` 480p）、`muse-video-2.0`、Kling `upgradeDraftVideo` 草稿转正、`setRetakeClips` 片段重拍；音频支持 `seed-audio-1.5` 配音/音色设计与 `suno-v6`/`suno-v6.1` 原创音乐/自定义纯音乐结构指令（`selectMusicTrack`/`spawnMusicTrackNodes`）；提交异步生成后**禁止轮询** |
| 逐帧拉片与 3D 白模预演导播 | `frameAnalysisNode` / `wauleDirector` + 服务端 `kiln*` | 实拍/样片拆解用 `frameAnalysisNode`（`runAnalysis`/`runAiSummary`/`getAnalysisResult`）；3D 场景走位与多机位预演用 `wauleDirector`（47 项画布节点函数：`worldBegin`/`worldTool`/`worldApply`/`editor*`，配合服务端 `kilnPrepare`/`kilnTool`/`kilnExport` 代码建模） |
| 分析、审稿、润色、轻量问答与离线批处理 | 聊天直出 + 选中/`@` 节点，或全局媒体工具 | 保持轻量直接，仅用户要求落画布或出图时才操作画布节点；查最新模型/报价用 `listModels`/`getMediaPrice`，无画布直出媒体或本地离线工具箱可用 `generateMedia`/`mediaTask`/`transcribeAudio`/`processLocalMedia` |

所有适配技能统一遵循以下平台执行守则（融入 `## WauleFlow 使用约定`）：
1. **零轮次直用快照**：初始画布快照与预载节点函数已含所需信息时直接调用 `batchCanvas` / `nodeTools`（`getNodeTools` 默认 `limit=50`、最大 `100`），不猜 ID、不手改画布 JSON；
2. **多步合并与算力透明**：连续建节点/连线/分组用单次 `batchCanvas`；模型能力与费用以 `listModels`/`getMediaPrice`/`node:getConfig` 为准；单步明确指令直接执行；一次性发起 **≥ 2 个计费生成任务**前先列方案、参考映射与预估费用并请用户确认；
3. **清除不兼容外部假设**：替换外部 CLI、本地生图脚本、第三方 API Key 环境变量、已移除的视频关音频/seed 参数假设与不存在的工具名，保留全部领域知识与 `references/`。

## 三、编写规范与写入约束

1. **命名与 YAML Frontmatter**：
   - `name`：不超过 64 字符的小驼峰英文标识（例如 `fightDesign`、`ecommercePoster`），不得与内置技能重名；
   - `description`：1–1024 字符，清晰说明用途、适用场景与不适用边界；
   - `metadata.displayName`：简洁中文显示名（支持用户在对话中直接 `/<displayName>` 调用）；`metadata.version` 默认 `"1.0.0"`。
2. **严格使用 `patch` 修改已有长文件**：
   - 已有文件超过 150 行时，**严禁调用 `action: "update"` 默写全文**，必须使用 `action: "patch"` 局部精确替换（避免耗时与输出截断）；
   - `patch` 与 `create` 已在落盘前自动校验 YAML frontmatter 与名称匹配，**调用成功后无需再全文 `read` 回读**。

## 四、向用户交付

用简短清晰的语言回复以下 3 点（不贴冗长原文）：
1. **已创建/安装的技能名称**、保留的文件数与核心能力；
2. **针对 WauleFlow 画布所做的适配要点**；
3. **调用与管理方式**：在对话中输入 `/<displayName>`（或点 `/` 技能菜单选择）即可调用；可前往「设置 → 本地引擎 → 技能管理」编辑、导出 ZIP、启停或删除。
