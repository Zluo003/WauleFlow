# 白模预演WauleDirector

用剧本、场景描述或参考图搭建可编辑的三维白模，在同一空间里安排表演、运镜和剪辑，输出供视频模型参考的无声样片。样片表达人物、空间、动作、构图与节奏，不制作配音或口型。导出时可选择叠加导演场记和台词字幕，默认关闭。

## 输入与输出

- 快速起稿：空场景可粘贴剧本或连接上游文字，使用“按剧本一键预演”。本地规则优先处理可识别人物或地点的第一场，按地点尝试匹配整套景；不能替代 AI 对复杂文本和画外空间的推理。
- AI 建景：在对话框描述空间，或连入、添加参考图，点击“按参考图生成 3D 白模”。上游图片在前，合计最多 4 张不同的参考图，首图为主参考。只有一张图也可建景；画外部分是合理推断，不代表真实户型。
- 右上角“导出”可选择预演小样（720p 或 1080p，最长 60 秒）、镜头表（含每镜截图的网页，可打印或另存 PDF）和分镜到画布。优先导出 H.264 MP4，不支持时尝试 WebM；交给视频模型前请确认其接受对应格式、画幅与时长。
- 分镜到画布会在节点右侧逐镜创建图片节点，可继续连接图生图、图生视频；需要启用图片节点插件。

## 使用方法

1. 点击节点封面打开场景编辑器。
2. 搭景：选择上述入口，或从素材库拖入建筑、家具和人物，用画笔铺地形、地貌、道路和河流。单图建景时可直接说明哪些地方要留通道、从哪里进出、要拍哪些角度。
3. 演绎：拖动人物脚底的蓝圈画出路线，点击锚点调整到达时间、速度和停靠；也可让 AI 安排动作。在演绎对话中附图只参考动作与构图，明确点击参考图建景按钮才切回建景。
4. 分镜：在时间轴点击“分镜”自动排机位并剪辑，在取景窗中调整景别、焦段和运镜。先看整段动作是否连贯，再调整剪点。
5. 光照：在“世界 → 光照”一键切换日戏、黄昏、夜戏、阴天或雨夜，再按需细调。
6. 按 Ctrl+S 保存，关闭场景时自动保存；完成后从右上角导出。

## 操作

- 滚轮朝鼠标所指位置推近或拉远；按住右键环视，WASD 飞行，此时滚轮调整移动速度。
- 按住物体可直接拖动；框选多件后可整批拖动，滚轮或 R 旋转，Shift 抬高，Ctrl+D 复制。
- 场景编辑支持撤销和重做。

## AI 与建模引擎

- 在 WauleFlow Agent 中选择支持工具调用的模型；参考图建景和多角度复核还需要模型能看图。
- 新建造型使用“白模预演WauleDirector”建模工具。服务端需要 Node.js 22.2 及以上；升级后首次使用时，通过 `kilnPrepare` 联网准备插件私有版本的 Kiln，无需全局安装。

画布节点的场景保存在工作区的 `assets/<节点ID>/scene.json`，Kiln 交付的模型保存在 `assets/wauleDirector/kiln/`。插件不会自动删除作品或缓存。

## 分阶段优化计划

目标是尽快得到一段能看清空间关系、动作和镜头变化的无声视频。先保住走位和构图，再补造型细节。前六阶段已接入插件；第七阶段是交付前仍需用真实输入和目标视频模型完成的验证，不是自动执行的步骤。

| 阶段 | 实现与取舍 | 进入下一阶段的条件 |
| --- | --- | --- |
| 1. 剧本与文本起稿 | 明确的首场剧本走本地快速起稿；复杂空间、多人关系交给模型。对白只帮助理解意图，不占用朗读时长。 | 能辨认地点、角色、开始站位和可见动作顺序。 |
| 2. 单图空间推理 | 多模态模型先锁定可见锚点，再按空间用途、出入口和通行关系补全画外布局。同一套几何供主视角、侧拍、反拍使用。 | 标明推断内容；若某方向无法勘景，明确报告，不把该方向算作已核验。 |
| 3. 资产与建模 | 优先用房间壳体和库存模型，缺少影响表演或轮廓的物件时才调用 Kiln。先预览，确认版本和比例再放入场景。 | 复核门窗开口、穿插、悬空和演员通道，重要物件换角度后仍成立。 |
| 4. 演员调度 | 先解算走位、绕障和入座离座，再对齐骨骼动作、停顿及物件附着事件。 | 从头播放和跳到同一时刻，站位、姿态与道具状态一致。 |
| 5. 导演与摄影 | 根据实际走位和动作节拍布置全景、跟拍或正反打。检查轴线、遮挡与画幅，优先调整机位，不挪动已确认的布景。 | 关键动作的起点、落点和反应可读；分镜失败保留原镜头。 |
| 6. 剪辑与交付 | 按 24 fps 调整剪点，逐帧检查动作衔接。多机位共享同一时刻的场景采样，按 LIVE 切镜输出无声视频。 | 导出与监看一致，不含编辑界面和音轨。 |
| 7. 实片与效率验证 | 用单张真实室内照片走完读图、推断、搭建、勘景和反拍，再将样片交给目标视频模型。固定工程、设备、片长、画幅和编码，冷启动与热缓存分开记录。 | 分开评估参考构图、画外合理性、下游动作与剪点遵循度；同工作量比较耗时、调用次数和内存。 |

## 用代码驱动预演

以下为节点工具调用顺序。快速起稿和私有草稿是两个入口，不要在编辑同一份草稿时混用。

- **快速起稿**：空场景调用 `editorPrevisScript({script})`，或省略 `script` 使用上游剧本。它直接修改编辑器，只处理第一场，完成后可直接播放和导出，无需 `worldApply`。
- **可复核的私有草稿**：按以下步骤串行调用，每步等待成功回执。建景与表演可以在同一草稿内完成。

1. 按图建景时，调用方先实际读取本轮参考图，再调用 `worldBegin({referenceScene:true})`。该开关启用完整空间推理与勘景，不会替调用方读取图片。纯文本建景或只排演时用 `worldBegin({})`。保留返回的 `baseRevision`、`protocol` 和 `worldTools`，先调用 `worldRead({})`。重新调用 `worldBegin` 会放弃未采用的草稿。
2. 以 `worldTools` 的参数定义和 `via` 为准：`via` 是 `worldTool` 时调用 `worldTool({name,args})`，其余直接向对应工具传参。室内用 `buildRoomShell` 定米制尺寸、四面墙和真实门窗开口，按图保留明确开放的区域；布置物件并留出演员通道。用 `worldCameras` 建立参考机位 `refCam1`，不为勘景添加剪辑段。
3. 建景后调用 `worldSubmit({})`。用工作区读取工具实际查看 `frames` 对应图片，按 `viewport.views` 的顺序核对参考机位、侧拍和反拍，同时查看 `viewport.warnings` 与 `findings`。同一修订可能复用上次截图；看不到旧图时调用 `worldObserve({})` 重新取图（此时视角信息位于 `observation.viewport`），再调用 `worldCheck({})`。有问题就修正后重提。提交不等于采用，也不代表画面合格。
4. 排演时先 `stageRead({})`。例如场上已有林夏、陈默，可调用 `stageAct({actions:[{who:"林夏",do:"走近",to:"陈默"},{who:"陈默",do:"点头"},{who:"林夏",do:"挥手"}]})`，再调用 `stageShots({auto:{who:["林夏","陈默"]}})`。缺少角色时在 `stageAct` 的 `cast` 中创建。若改变走位或布景，重新核查通道与遮挡。
5. 调用 `worldApply({baseRevision})` 采用草稿。基线过期时重新读取最新场景，按新基线重做需要的修改，不直接写画布 JSON。保存未确认时先查看错误和恢复路径，不重复提交。
6. 采用后用 `editorPlayback({action:"restart"})` 回放；可用 `editorCapture({shot:1})` 复核指定镜头。调用 `editorExport({mode:"program",to:"files",longEdge:1280})` 导出完整样片，或用 `mode:"cameras"` 导出同步机位视频。收到 `running:true` 和 `jobId` 时用 `editorWait({jobId})` 取回结果，不重复发起导出。

## 优化目标与验收口径

1. **剧本与文本**：用同一段动作分别输入无对白版和长对白版。人物、空间关系与可见动作应保留，不以台词字数定片长，不把正文写进新镜头。旧工程的手写备注仍可读。
2. **单图完整建景**：以室内照片为例，先对齐参考机位中的门窗、家具、比例与遮挡；再从侧面和对面检查墙体、家具背面、出入口和通道是否构成同一空间。模型应说明哪些是推断。若没有合适的勘景视线，应提示未核验；勘景图不进入剪辑。
3. **导演与演绎**：让人物从画外进入、绕过家具、向另一人做出反应再落座。检查路径可达、停顿和动作衔接；拖动时间线、裁剪和变速后再回放，确认位置和动作一致。
4. **拍摄与剪辑**：检查单人跟拍、双人正反打和群戏的主体、视线与切点。切换横竖画幅后复核构图；指定主体不存在或重排失败时，原镜头不应被清空。
5. **交付与效率**：用相同工程、画幅、时长和设备记录首个可用预览耗时、模型调用次数、导出耗时和峰值内存。复查样片仅有视频轨，无编辑器叠层，切镜与监看一致。用目标视频模型试投，核对起止动作、路径、镜头方向和剪点是否被采纳。

## 许可

本地素材为原创程序化几何。AI 部分派生自 Holodeck（MIT），其 examples 数据为 CC0，范围见 https://github.com/instruktlabs/holodeck/blob/96eb3121e62f15aa7e761d75cbbfa3efcdbafda2/LICENSING.md 。

人形动作来自 Quaternius 的 Universal Animation Library（https://quaternius.com/packs/universalanimationlibrary.html 及 https://quaternius.com/packs/universalanimationlibrary2.html ），采用 CC0 1.0 Universal，已重定向到插件人物骨架。

以下 MIT 条款适用于 Holodeck 派生内容和加载解压器 fzstd 0.1.1：

MIT License

Holodeck: Copyright (c) 2026 Matthew Kissinger
fzstd: Copyright (c) 2020 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

SunCalc 2.1.1（BSD-2-Clause），来源 https://github.com/mourner/suncalc/tree/v2.1.1 。

Copyright (c) 2026, Volodymyr Agafonkin
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are
permitted provided that the following conditions are met:

   1. Redistributions of source code must retain the above copyright notice, this list of
      conditions and the following disclaimer.

   2. Redistributions in binary form must reproduce the above copyright notice, this list
      of conditions and the following disclaimer in the documentation and/or other materials
      provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
