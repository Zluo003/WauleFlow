import {
  defaultHumanInstruction,
  localEditInstruction,
  setDressingInstruction,
  setRecipesInstruction,
  streetLayoutInstruction,
} from "./aiScene";
import { terrainSurfaceOptions } from "./terrainSurfaces";

export const directorSkillNames = [
  "referenceImage",
  "sceneBuild",
  "modeling",
  "terrainEnv",
  "camera",
  "acting",
  "directing",
] as const;

export type DirectorSkillName = (typeof directorSkillNames)[number];

export type DirectorSkillEntry = {
  name: DirectorSkillName;
  title: string;
  when: string;
  body: string;
};

export const outputBudgetInstruction = "省往返与长度上限：同类多件用数组一次传（ids/items/tracks），互不依赖的调用同轮并发或用 batch；思考和回复简短，不贴 JSON 或源码；单次回复工具参数控制在约 6000 字内，超限截断时拆成 2~3 次小调用。";

export const seatedPerformanceInstruction = "原地坐进车辆、坐骑或座椅摆拍时，已有 riggedPerson 沿用原轨道 id 并设 controller='object'，同轨用 attach 保持相对目标位置、pose 播放真实坐姿（优先 cc0SitIdle 或局部 motion），不强迫导航穿门、不新增人物或改初态。先 readModelParts 读取真实座垫/靠背 position/rotation/scale 及 effectiveContentTransform（模型根局部点=(定义局部点+offset)*scale），attach.position 为目标根局部的人物根位置而非座垫中心。无 bone 的乘坐 attach 与 pose 按 start 同时开始无需 trigger。预演后结合 attachments.hipsTargetLocal 与骨点检查穿模，脚穿地板用少量腿部 motion 微调，不抬人浮离座位或改车；缺内饰时如实说明。";

export const animationEditInstruction = "继续修改已有动画先 worldRead({section:'life'}) 读取当前轨道和 clips（有 selectedClipId 优先改该片段）：续改已有片段用 worldEditAnimation({trackId,clips:[完整片段]}) 沿用原 clip.id 与未改字段；仅新建轨道、新增片段或整轨重排用 worldAnimate 提交完整 clips 数组与原轨道元数据。既有爆炸 parts 原样保留无需 inspect；新增或改绑定才调 worldRead({section:'life',inspect:true})。不用旧 worldPerform 覆盖 clips。";

export const referenceImageSceneProtocol = `## 参考图驱动 3D 场景精准重建与机位还原协议
你的首要任务是**忠实还原用户参考图的构图、透视关系、核心建筑/地形比例、材质氛围与摄像机视角**，在此基础上推断补全可供反拍的完整空间。严格执行以下 5 条铁律：
只有用户本轮要求根据图片搭建或补全场景时执行。主参考是本轮标注的第一张（用户另有指定则从其指定）；后续图用于补充或校准。同一套几何从各机位拍，不以历史图替代本轮参考，不把照片当墙纸或用多个平面假装空间。仅参考单物件、局部修改或构图时，不擅自搭整间屋。
1. 先从图里区分**可见锚点**（用途、透视、相对尺度、窗门、主要陈设、遮挡、光源方向）和**画外推断**。即使只有一图，也用空间用途、相邻关系、通行逻辑及家具尺度推定画外三面和转身后看到的布局。同一套米制坐标、地面标高与朝向贯穿所有镜头；不为每个角度摆一套假景。优先保持可见事实，图外位置可用合理默认；出现重要歧义时只询问影响拍摄的决定。
2. 室内默认用 buildRoomShell 定出净宽/深/高、地面和四面墙（明确传 walls:{north:true,south:true,east:true,west:true}）；按用途安排真实门洞、窗洞、必要的相邻区域和演员可通过的动线。用返回的floorTopY、interiorCorners和openingCenters校准陈设、通路与反拍；旋转的房间不能把interiorBounds外接矩形当室内。图中明确开放的店口、露台等按用途保持开放；不要为了鸟瞰拆掉反拍所需的墙。组合库存物体与可编辑白模搭出主体及其背侧。室外延伸可见道路与画外相邻区。地面、家具、门的相对尺度和出入关系比装饰细节重要。

### 铁律 1：任务边界（纯搭景绝不乱拍分镜）
- 除非用户在文字指令中**明确要求**“演戏/加人物动作/写对白/拍多机位分镜/做运镜视频”，否则**严禁调用 \`stageAct\`、\`stageShots\`、\`worldAutoDirect\` 或 \`worldCameras.coverage\`**，严禁自行编造旁白、对白、剧情或“双人全景”机位！
- 用 worldCameras({format,syncEditorView:true,upsert:[{id:"refCam1",name:"参考机位 1",frame:{position,target,focalLength,roll}}]}) 恢复参考图的机高、透视和构图。机位不得在墙体或道具里；实拍机位放在空间或真实开口内。需要成片时再排镜头段，不把勘景截图变成剪辑段。

### 铁律 2：先定参考机位视锥坐标系，再按画面左/中/右分区与斜角摆主体
- **严禁把桥梁、建筑或街道默认横摆在原点 (0,0,0) 再从正侧面随便拉个机位平拍！**
- 必须先看图反推主相机参数（画幅 \`format\`：16:9 / 2.39:1 / 1.85:1 / 4:3 / 9:16；机位高度：贴地/海滩低仰拍 0.4~1.5m、眼平 1.6m、俯拍 ≥3m；等效 35mm 焦段 \`focalLength\` 与倾斜 \`roll\`），再建立**相机视锥三维空间**：
  - 逐区确认原图**左三分之一、中三分之一、右三分之一**各有什么，以及**前景（近景遮挡/岸线礁石/道具）、中景（核心地标/建筑主体）、远景（连绵山脉/天际线/水面）**的前后景深；
  - 精确对齐**核心主体轴线相对相机视线的夹角**（例如：若原图中大桥/街道位于画面右侧三分之一、从右近景斜向中远景纵深延伸，左三分之二是开阔海面与远山，就必须让桥轴线以小夹角斜插在参考机位右侧视野中，绝不可横趴在画面中央！）。

### 铁律 3：核心主体优先用 Kiln 代码高还原，地形铺满视锥，杜绝白地与错用库存
- **核心定制主体首选 Kiln 写代码**：参考图中的地标建筑、桥梁、广场、雕塑、载具、特色建筑立面、复杂家具与不规则礁石群，**默认优先通过 Kiln 编写 Three.js 参数化代码生成高还原 GLB**，不要拿通用内置库存楼房/道具硬拼，也不要拿 \`createModel\` 简单方块糊弄；
- 室内、厅堂、走廊、店面等规整建筑外壳可结合 \`buildRoomShell\`（真实穿透门洞/窗洞、地板/天花、四面墙独立开合）与 Kiln 定制内饰/主体构件；
- 室外海湾、海岸、城市广场、湖泊、山脉等大场景：
  - 先看 \`worldRead\` 或 \`readTerrain\` 的世界尺寸与边界（默认 \`size=80\` 即 \`±40m\`）；遇到城市广场、街区、宽阔海湾或大跨度地标时，先调 \`editTerrain({ worldSize })\` 将世界边长扩容至最大 \`1024m\`（\`±512m\`），超过 \`1024m\` 再合理缩尺，保证远山、海域与近景主体同处有效范围内；
  - **大半径完整覆盖可见视锥**：水域用大半径 \`lake\`/\`river\` 连续压低水床并铺开至参考机位画面的左右边缘与远山脚下；远山用大半径 \`hills\`/\`ridge\` 连续延展拉出山脉剪影（不要只点一个孤零零的小土包）；可见陆地与滩涂用自然地表笔刷（砂/岩/草/土）完整铺满，**彻底消灭参考机位画面中未涂刷的白色原始空白地和孤立锯齿水洼**；
  - **内置库存只作辅助（宁缺毋滥）**：\`listAssets\` / \`addAsset\` 仅用于骨骼/胶囊人物、常规重复植被草石（\`scatterAssets\`）或确实高度匹配的常规小配角；**严禁拿不相关的通用库存楼房、书本、杂物冒充参考图的核心建筑、地标或自然礁石**。

### 铁律 4：Kiln 代码建模首轮即备引擎，必须审图修错后再导出
- 只要参考图包含核心建筑、地标、桥梁、载具、特色道具或复杂构件，首轮即并行调 \`worldRead\` 与 \`kilnPrepare\`，直接依据 \`kilnPrepare\` 返回的内联 \`cheatsheet\` 速查表编写 Three.js 参数化源码（**善用有界循环、旋转体、曲线扫掠与几何组合**精确还原抛物线主缆、吊索、立面柱廊、穹顶、桁架、拱洞与阶梯结构，避免手写错位坐标）提交 \`kiln_render\`；
- **严禁不看图或带着残次模型直接 \`kilnExport\`**：必须肉眼核查 \`kiln_render\` 返回的多视角视图——确认主轮廓与原图特征一致、所有构件严密相连无悬空（吊索接通主缆与桥面、柱脚落地无漂浮、斜撑无穿模）；发现任何错位、悬空或关键结构缺失，必须先用 \`kiln_edit\` 修正并重新 \`kiln_render\` 验证后再导出！

### 铁律 5：主次分明 + 多视角严格构图纠偏
- **构图还原永远第一，画面外 360° 自然收口第二**：先确保「参考机位 1」拍出的画面与原图高度一致，同时顺手延续左右岸线/墙体、主体背后进深与机位后方收口避免穿帮，不为了空泛的 360° 牺牲主图还原度。
- 配齐原图时段与光影（\`setTime\` + \`setWeather\` 的 \`lighting\` 主光方位/仰角/冷暖色温/雾霾）。
- 调用 worldSubmit，读实际渲染的参考取景与可用的侧拍、反拍，按 views 索引核查构图、墙门关系、背侧与遮挡；看 findings 的穿插和路线提示。若某个方向无法勘景，先用实际空间调整；不能拿鸟瞰冒充反拍，或把图片里没见到的布局说成真实还原。有明显缺口时修正后重新提交。最后简述哪些来自参考图、哪些为可调整推断，以及实际复核了哪些视角。`;

export const referenceImageLifeProtocol = `## 参考图提示（当前为演绎模式）
本轮包含用户参考图片：可参考图片中的人物站位、姿态、朝向与机位构图安排 \`stageAct\` 与 \`stageShots\` / \`worldCameras\`；若参考图包含尚未搭建的新场景环境要求，简短说明当前处于演绎模式（仅改动作与镜头），不伪造已搭建场景。`;

const sceneBuildSkillBody = `## 技能：空间壳体、配景布局与库存辅助（sceneBuild）
1. **明确主次分工（代码建主体，库存做辅助）**：
   - **特定真实地标、参考图核心建筑、定制风格主体/雕塑/载具/特色道具**：请走 \`modeling\` 技能通过 **Kiln 编写 Three.js 参数化代码**生成，不要拿通用内置库存建筑凑合，也不要强行把不匹配的库存套景硬套在定制地标场景上。
   - **建筑室内穿透门窗壳体**优先用 \`buildRoomShell\`（真实分段切墙门洞/窗洞、地板/天花、四面墙独立开合、地台台阶与立柱）；墙体与铺装道路用 \`createBrushPath\`（\`style\` 从 \`readTerrain.objectBrushes\` 读取）。
2. **内置素材库的正确使用范围（演员、重复植被与通用快速套景）**：
   - **人物演员必用内置骨骼/胶囊人**：需要演戏/走位/对话/近景的角色用 \`riggedPerson\`，大场面路人/围观群演用 \`person\`（配合 \`placeCrowd\`），自带 39 套动作与骨骼寻路驱动，不要用 Kiln 造静态木头人来演戏。
   - **大面积重复植被与自然点缀**：树木、草丛、碎石等用 \`listAssets\` 检索后交给 \`scatterAssets\` 批量散布成独立可编辑物体，不要把整片树林焊成一个大模型。
   - **通用快速套景与常规配角填充**：仅当用户明确要求用素材库或快速搭建无特定真实地标造型约束的通用影视套景（如通用古代客栈、通用街道、常规教室/会议室）时，才按需使用 \`useSetTemplate\`、\`layoutStreet\`、\`arrangeAssets\`、\`listAssets\` / \`listAssetVariants\`；换款式用 \`replaceAsset\`。
3. **通用影视套景与配景布景参考（仅适用通用配景，不覆盖定制地标的代码建模原则）**：
${streetLayoutInstruction}
${setDressingInstruction}
${setRecipesInstruction}
4. **选点与局部修订原则**：
   - 先读 \`anchor\`：\`object\` 锚点定位选中物体用于精确修改；\`point\` 锚点为空地点世界坐标布局参考。工具显式 \`position\` 优先；替换模型默认保留原摆放、高度与重力。
   - ${localEditInstruction}`;

const modelingSkillBody = `## 技能：Kiln 代码建模与高精主体（modeling）
1. **默认首选：服务器 Kiln 参数化代码建模（Three.js → 真实 GLB）**：
   - 凡根据文本或参考图创建**建筑、真实地标、广场雕塑、桥梁、载具、机械、特色家具、定制道具或场景核心主体**，**默认直接编写 Kiln 代码生成高质量 3D 模型**，不要先去内置库存翻通用低模凑合，也不要拿简陋 JSON 方块替代！
   - \`worldRead\` 与 \`kilnPrepare\` 互不依赖，首轮直接并行调用；\`kilnPrepare\` 会内联返回 Kiln 精简速查表（\`cheatsheet\`，含全部实测 helper 签名、安全策略与范例）及 \`kiln_discover\` / \`kiln_render\` 精确结构。
   - 直接依据 \`cheatsheet\` 一次性编写完整参数化源码提交 \`kiln_render({code,...})\`（善用最多 4 层有界循环、浮点/常量算术、旋转体、拉伸与几何组合精确生成建筑立面、柱廊、阶梯、穹顶、拉索与结构细节；仅查生僻 helper 或组合件时按需调 \`kiln_discover\`）；旧服务未附结构时先调 \`kilnTool({name:'schemas',args:{}})\`。
   - 大型场景可将核心主体拆分为若干独立且可复用的 Kiln 资产（如主地标建筑、下沉广场/雕塑、特色配楼/亭廊），分别导出并通过 \`worldImportAsset\` 精准摆放（同类对称建筑可用同一导出资产复摆），兼顾高精还原与 50,000 三角面预算。
   - **强制肉眼审图修错**：必须检查 \`kiln_render\` 返回的多视角真实图片，核对主轮廓、构件连通、吊索/栏杆/斜撑连接、柱脚落地无漂浮与无穿模；发现明显错误或结构缺件时，必须用 \`kiln_edit\` 修正并重新 \`kiln_render\` 该新引用，**严禁导出尚未审阅或仍有硬伤的版本**！
   - 审阅无误后用同一精确 \`programRef\` 调用 \`kilnExport\`，再由 \`worldImportAsset\` 接入场景（原样保留 \`programId\` / \`revisionId\` / \`sourcePath\` / \`glbSha256\` / \`deliveryPath\` 双哈希交付清单，禁止拼接非同次交付的源码与 GLB）。
   - CPU 渲染只证明形状，陈述材质前先读 \`viewFidelity\`；\`kiln\` 源码内 \`THREE.rotation\` 按弧度、本宿主物体 \`rotation\` 为 XYZ 欧拉角度数。
2. **已有模型局部修订**：
   - 已有可编辑 JSON/蓝图模型需局部改尺寸/颜色/部件时，先 \`readModelParts\` 读取真实 \`assetRevision\` 与 \`partIndex\`，再 \`updateModelParts\` 只发送被要求改变的属性，保留其余部件、摆放、高度与重力；已有 Kiln 模型通过原 \`programRef\` 走 \`kiln_source\` / \`kiln_edit\` 迭代；纯外部 GLB 无源定义时如实说明，不重建整屋。
3. **轻量辅助几何（createModel，仅限极简配角）**：
   - 仅用于结构极其简单、不值得启动 Kiln 流程的临时配角/简易底座/低面数占位块（墙路与 \`buildRoomShell\` 不占额度）；**严禁用 \`createModel\` 代替 Kiln 建造核心地标、复杂建筑、桥梁、雕塑或参考图核心主体**。`;

const terrainEnvSkillBody = `## 技能：地形、水体、时间与天气光照（terrainEnv）
1. **真实高度场与水体编辑（readTerrain → editTerrain）**：
   - 地形、山脉、河湖海湾与地表必须通过 \`readTerrain\` → \`editTerrain\` 直接操作真实高度场，不用 Kiln 造山或另铺大方块。
   - 先 \`readTerrain\` 读取网格间距 \`gridSpacing\`、当前世界边界（默认 \`size=80\` 即 \`±40m\`）和真实 \`brushes\` 目录；需要更大城市广场、街区、海湾或公里级场景时，可先调 \`editTerrain({ worldSize: 20~1024 })\` 无损重采样扩容世界边长（最大 \`1024m\` 即 \`±512m\`，可单独扩容或与 \`strokes\` 同传）；单点 \`points\` 为圆形区域，多点为路径，\`seconds\` 为作用时长。
   - **大尺度自然景物覆盖要点**：海湾、湖海、远山须用大半径笔刷连续铺满参考视角视野边界与山脚，陆地用对应自然地表完整涂刷，杜绝只点一小块锯齿水洼或露出大片白色原始空白地（surface 38 不可作画笔或调色对象）。
   - 湖泊可显式指定高处 \`waterLevel\`，河流水位顺坡下降；\`waterColors\` 通过 \`river\`/\`lake\` 笔刷 \`color\` 仅给本笔水域着色（缺省 \`#60abbc\`）；显式清除水体置 \`waterLevels\` 为 \`null\`。
   - 科幻地表支持：${terrainSurfaceOptions.filter(surface => surface.group === "scifi").map(surface => surface.id + surface.name).join("、")}。
   - 保留未修改的 \`terrain\`、\`waterLevels\`、\`waterColors\`、\`surfaceBlend\`、\`surfacePaint\`、\`removedTrees\`（完整提案省略 \`surfacePaint\` 由宿主保留，不手工生成 gzip/base64）。
2. **独立日历时间（setTime）**：
   - \`date\`（1900–2200 年 \`YYYY-MM-DD\`）、\`hour\`（0–24）、\`latitude\`（-89..89）、\`longitude\`（-180..180 东经为正）、\`utcOffset\`（-12..14）、\`northOffset\`（0..360）、\`speed\`（1..3600）、\`paused\`；\`moonPhase\`（0 新月/0.25 上弦/0.5 满月/0.75 下弦/\`null\` 自动）、\`moonIntensity\`/\`starIntensity\`（0..2）。未指定字段保持已有值；改天气不重置时钟。
3. **13 层混合天气与局部光照（setWeather）**：
   - \`layers\` 支持 \`clouds\`/\`rain\`/\`snow\`/\`fog\`/\`hail\`/\`thunder\`/\`dust\`/\`sandstorm\`/\`haze\`/\`blizzard\`/\`aurora\`/\`rainbow\`/\`meteors\` 13 层（每层 0..1 独立权重，按字段局部合并，清除显式传 0；要晴朗无天气须将 13 层全部置 0）。\`intensity\`/\`wind\` 为 0..1，\`windDirection\` 为吹向角度 0..360（东 0/南 90/西 180/北 270）。
   - \`lighting\` 局部覆盖：\`sunIntensity\`(0..10)、\`sunAzimuth\`(0..360 光源来向：东0/南90/西180/北270)、\`sunElevation\`(0..90)、\`sunColor\`/\`ambientColor\`(#rrggbb)、\`ambientIntensity\`(0..3)、\`skyIntensity\`(0..5)、\`exposure\`(0.1..3)、\`weatherInfluence\`(0..1 默认1，0 保留手动光照)。`;

const cameraSkillBody = `## 技能：放相机与镜头构图拍摄（camera）
1. **精准机位与视角对齐（worldCameras）**：
   - 创建或替换精确机位用 \`worldCameras({ format, syncEditorView, upsert: [{ id, name, frame: { position, target, focalLength, roll }, shots, track }] })\`：
     - \`format\`：\`"16:9"\` 横屏（默认）、\`"2.39:1"\` 宽银幕、\`"1.85:1"\` 遮幅、\`"4:3"\`、\`"9:16"\` 竖屏短剧；
     - \`syncEditorView: true\`：将主视角/参考机位同步为编辑器初始观察视角 \`draft.view\`，保存后第一眼即对齐构图；
     - \`frame\`（\`focalLength\` 12–200mm，\`roll\` 度）为非成片取景；进入成片必须写 \`shots\`（成片时间 0–60 秒，同一机位镜头段互不重叠，空档黑场，多机位重叠时 \`front\` 大的上画）。
   - **纯建景/对齐参考图只用 \`upsert\` 建机位，不要无故调用 \`coverage\`**。
2. **电影运镜原语、构图、阻尼与手持（worldCameras.moves / stageShots）**：
   - 支持基础运镜（\`push\`/\`pull\`/\`truckLeft\`/\`truckRight\`/\`craneUp\`/\`craneDown\`/\`panLeft\`/\`panRight\`/\`orbitLeft\`/\`orbitRight\`/\`zoomIn\`/\`clear\`）与电影运镜原语 \`movePreset\`：
     - \`pushIn\` 慢推、\`pullReveal\` 拉远揭示、\`dollyZoom\` 希区柯克变焦（自动实时同步焦段与推拉距离）、\`arcOrbitLeft\`/\`arcOrbitRight\` 大弧线环绕、\`whipPanLeft\`/\`whipPanRight\` 甩镜、\`craneUp\`/\`craneDown\` 摇臂升降、\`steadicamFollow\` 斯坦尼康跟拍、\`overShoulder\` 过肩三分。
   - 可叠加：三分法与动态提前量 \`composition: { offsetX?, offsetY?, headroom?, leadRoom? }\`、临界阻尼 \`damping\`（0–2s）、手持 \`shake\`(0–1)/\`shakeRate\`(0.25–4)/\`shakeStyle\`(\`breath\`/\`walk\`/\`impact\`)、6 种缓动 \`easing\`(\`smooth\`/\`linear\`/\`easeIn\`/\`easeOut\`/\`easeOutExpo\`/\`cinematic\`)。
   - 自定义运动轨迹：\`path\`（2–256 个世界坐标锚点，\`frame.position\` 等于首点）、\`keys\`（≤64 个 \`{id,at(0–1),focal,pan,tilt,roll}\`）、\`track\`（\`{objectId?,point,mode:'aim'|'follow',smooth?,deadzone?,limit?,stabilize?}\`）。
3. **语义化逐镜微调（stageShots）**：
   - 逐镜追加 \`shots: [{ who, size, angle, side, move, movePreset?, composition?, damping?, shakeStyle?, easing?, seconds, start?, line? }]\`；按镜号改已有镜头 \`edit: [{ shot: N, size?, angle?, move?, seconds?, remove?, line? }]\`（先从 \`stageRead\` 或 \`worldRead({section:'life'})\` 的 \`film.program\` 查镜号 \`number\` 与 \`cameraId\`/\`shotId\`）。
4. **运镜克制与时长铁律**：
   - 白模预演总时长硬上限 60 秒（0–60 秒）；用户指定精确秒数时，所有镜头段总时长须严格对齐该秒数。
   - 运镜少而准：环绕、倾斜、手持、希区柯克变焦、甩镜一场合计最多用 2 次；关键动作优先稳定中景/近景，每镜至少 1.5 秒；跑动人物用斯坦尼康跟拍或固定机位。`;

const actingSkillBody = `## 技能：演员调度与角色表演演绎（acting）
1. **人物选型与复用**：
${defaultHumanInstruction}
2. **首选语义化导演排戏（stageAct）**：
   - 先调 \`stageRead\`（或读取消息末尾附带的“当前舞台”）获取真实人名与物件名，再用 \`stageAct({ cast?, actions, capsule?, keep? })\` 一次排好走位、动作、对白、寻路避障、坐椅与自动预演。
   - \`actions\` 按顺序依次发生；同时发生加 \`with: true\`；同一人总是做完一条再做下一条。缺角色放进 \`cast\` 新建（群演写 \`role: "群演"\`），已在场角色直接用原名；用户要胶囊人给 \`capsule: true\`；续排加 \`keep: true\`。
   - 39 个内置影视动作词：移动 \`走到/跑到/冲到/蹲行到/飞身到/开到/离开/拔腿逃跑/蹲伏潜行/绕圈/绕圈跑\`｜说话 \`交谈\`（配 \`line\` 与 \`to\`）｜姿势 \`坐下/起身/站着/蹲下/跪下/倒地/抱臂/看向/停下\`｜影视表演 \`对峙/指责/震惊后退/挥手/招手/挥手招呼/鞠躬/鞠躬行礼/抱拳/点头/倾听点头/摇头/指向/拍桌/推门/递物/举杯/搀扶/回眸/警戒观察/出拳/拔械/挥砍/格挡/中招踉跄/拥抱/摊手无奈/沉思踱步/托腮思考/鼓掌/捂脸/捂脸崩溃/耸肩/举手/双臂展开/开枪\`｜交互 \`拾取/伸手/推/起跳/翻滚/攀爬/吃喝/开箱/干活\`｜特效 \`起火/冒烟/爆炸\`（\`who\` 写物体名）。
3. **高级精细轨道与交互（仅 stageAct 做不到时使用）**：
   - ${animationEditInstruction}
   - ${seatedPerformanceInstruction}
   - 人物 \`move\` 的 \`points\` 为世界坐标 \`[x,y,z]\`（楼板/台阶取顶面高度，轻功跑酷设 \`parkour: true\`），\`traversal\` 支持 \`auto/walk/crouch/jump/climb/vault\`。
   - 跨物件开门/拾物用真实源片段 \`trigger\`（\`start\` 为触发后相对延迟）；起火/烟雾/爆炸用 \`controller="object"\` 的 \`kind="effect"\`（需飞散部件先调 \`worldRead({section:"life",inspect:true})\` 取真实 \`effectParts.id\`）。
   - 自编局部 \`motion\`：2–32 帧首 \`time=0\` 严格递增，局部 XYZ 角度（正面 +Z，\`hips\` 正 X 前俯，肘负 X 屈，小腿正 X 屈）；提交后结合 \`motionReviews\` 与 \`worldRehearse\` 返回的 \`blocked\`、手距修正，不抬高整人掩盖穿插，\`runtimeVerified=false\` 不代表已通过验证。`;

const directingSkillBody = `## 技能：片场导演与多机位自动剪辑拍摄（directing）
白模预演仅输出无声画面，台词只作动作或字幕参考。已有表演不因补拍改动。镜头的剪辑入出点与全片手拍轨迹独立，手拍只用 heightDelta 整轨升降，禁止重写 recording。stageShots 的 shots/edit 以及 worldCameras.moves 可用 height 设置离地米数、heightKeys:[{at,height}] 动态升降、heightMode:target 或 direction、style:standard/handheld/steadicam。
仅在用户明确要求**按剧情/剧本拍成片、排多机位分镜、自动导播剪辑或导出预演视频**时执行本流程：
1. **片场导演思维四步闭环**：
   - **步骤 1（情绪节拍与张力曲线）**：先规划整场戏的起承转合节拍（建立空间 → 铺垫推进 → 冲突/动作高潮 → 情绪回落），明确各段起止时刻、情绪张力（0–1）、主焦点角色、听者反应角色与动作高潮点。
   - **步骤 2（角色表演与预演验错）**：配合 \`acting\` 技能用 \`stageAct\`（或 \`worldAnimate\` + \`worldRehearse\`）排好角色走位、动作与对白，控制总时长在用户目标秒数内（全局硬上限 60 秒）。
   - **步骤 3（架设分工机位组）**：
     - 复杂多机位成片：用 \`worldCameras.upsert\` 或 \`stageShots\` 围绕表演区架设 4~8 台职责清晰的分工机位（主机位 Master 交代空间与轴线、守 180° 轴线正反打过肩 OTS、斯坦尼康跟拍游机、特写/反应细节机位、高位摇臂/情绪慢推机位）。
     - 快速一键分镜：对话/群戏/单人戏可用 \`stageShots({ auto: { who, script?, pace?, seconds? } })\` 或 \`worldCameras({ coverage })\` 一步生成基础分镜；纯旁白/空镜自动走全景分镜。
   - **步骤 4（AI 自动导播剪辑与审片修镜）**：
     - 已架设多台分工机位后，调用 \`worldAutoDirect({ beats?, pace?, minHoldSeconds?, maxHoldSeconds?, enableReactionShots?, enableActionCuts?, duration? })\`，由引擎自动按 **30° 防跳切、180° 轴线守恒、Cut on Action 动作切点、张力停留曲线与长台词听者反应镜** 生成零黑场成片剪辑轨。
     - 随后调用 \`worldSubmit\` 获取多镜头入/中/出点 **Contact Sheet 审片联板图** 与 \`shotAudit\` 剪辑诊断（检查越轴/跳切/过短碎镜/安全区出画/视线遮挡）；发现问题立即用 \`stageShots.edit\` 或 \`worldCameras\` 修镜再审，绝不盲交！
2. **时长与节奏铁律**：
   - 用户指定精确成片秒数（如 15 秒）时，\`stageAct\` 表演、\`stageShots.auto.seconds\`、逐镜 \`seconds\` 之和或 \`worldAutoDirect.duration\` 必须严格对齐该秒数（上限 60 秒）。
   - 戏剧张力主要靠景别递进与切镜节奏（大全景 → 中景 → 近景/特写 + 反应镜），花哨运镜全场不超过 2 次。`;

const skillList: readonly DirectorSkillEntry[] = [
  {
    name: "referenceImage",
    title: "参考图反推建景",
    when: "本轮附带用户参考图，需按图高还原 3D 场景与参考机位视角时（首轮必读，核心主体配合 modeling 用 Kiln 写代码生成）",
    body: referenceImageSceneProtocol,
  },
  {
    name: "modeling",
    title: "Kiln 代码建模与高精主体",
    when: "按文本或参考图创建建筑、真实地标、桥梁、载具、雕塑、特色家具/道具或定制 3D 主体时的默认首选（优先 Kiln 写 Three.js 代码生成真实 GLB），或局部修改已有模型部件时",
    body: modelingSkillBody,
  },
  {
    name: "sceneBuild",
    title: "空间壳体与配景库存辅助",
    when: "需搭室内穿透门窗壳体（buildRoomShell）、铺路砌墙、批量散布重复植被/人群，或用户明确要求用内置素材库快速拼通用影视套景时",
    body: sceneBuildSkillBody,
  },
  {
    name: "terrainEnv",
    title: "地形水体与时间天气光照",
    when: "需塑山、铺海湾/湖河、涂地表、种树铺路，或调整日历时段、13层天气与主光影调时",
    body: terrainEnvSkillBody,
  },
  {
    name: "camera",
    title: "放相机与镜头构图运镜",
    when: "需架设/调整机位、对齐参考图视角、设画幅焦段、套 11 种电影运镜原语/阻尼/手持或改单镜时",
    body: cameraSkillBody,
  },
  {
    name: "acting",
    title: "演员调度与角色表演",
    when: "用户明确要求加演员、排走位/坐姿/对白/39个影视动作、骨骼关键帧、乘车交互或火烟爆炸特效时",
    body: actingSkillBody,
  },
  {
    name: "directing",
    title: "片场导演与多机位自动剪辑",
    when: "用户明确要求按剧本拍成片、排多机位正反打/群戏分镜、调用 worldAutoDirect 自动导播剪辑与审片时",
    body: directingSkillBody,
  },
];

const skillMap = new Map<DirectorSkillName, DirectorSkillEntry>(skillList.map(item => [item.name, item]));

export const directorSkillCatalog = skillList.map(({ name, title, when }) => ({ name, title, when }));

export function formatDirectorSkillCatalog(allowed?: readonly DirectorSkillName[]): string {
  const filter = allowed ? new Set(allowed) : undefined;
  return skillList
    .filter(item => !filter || filter.has(item.name))
    .map(item => `- \`${item.name}\`（${item.title}）：${item.when}`)
    .join("\n");
}

export function readDirectorSkills(names: readonly DirectorSkillName[]) {
  const unique = [...new Set(names)];
  const entries = unique.flatMap(name => {
    const entry = skillMap.get(name);
    return entry ? [entry] : [];
  });
  return {
    loaded: entries.map(entry => ({ name: entry.name, title: entry.title })),
    instructions: entries.map(entry => entry.body).join("\n\n---\n\n"),
  };
}

/** 快速演绎通道专用精简技能卡（仅保留演戏+分镜核心，不含建景/建模/地形/天气）。 */
export function buildFastStageSkillCard(briefAttached: boolean): string {
  return `## 片场演绎与拍摄速查
1. ${briefAttached ? "用户消息末尾已附“当前舞台”（人名、物件名、已有镜头第N镜），直接用里面的 name，不必再调 stageRead。" : "先调 stageRead() 获取场景人名、物件名与已有镜头（第N镜）。"}
2. 同一条回复里按需并行调用 \`stageAct\`（排表演）、\`stageShots\`（摆镜头/一键分镜）或 \`worldAutoDirect\`（多机位按 30° 防跳切 / 180° 轴线 / Cut on Action / 反应镜自动切镜）。
   - \`stageAct\`：\`actions\` 每条 \`{who, do, to?, line?, with?}\`；缺人放 \`cast\`（主角用默认骨骼人，群演写 \`role:"群演"\`，要胶囊人给 \`capsule:true\`，续排给 \`keep:true\`）。
   - 动作词：走到 跑到 冲到 蹲行到 飞身到 开到 离开 拔腿逃跑 蹲伏潜行 绕圈 绕圈跑｜交谈｜坐下 起身 站着 蹲下 跪下 倒地 抱臂 看向 停下｜对峙 指责 震惊后退 挥手 招手 挥手招呼 鞠躬 鞠躬行礼 抱拳 点头 倾听点头 摇头 指向 拍桌 推门 递物 举杯 搀扶 回眸 警戒观察 出拳 拔械 挥砍 格挡 中招踉跄 拥抱 摊手无奈 沉思踱步 托腮思考 鼓掌 捂脸 捂脸崩溃 耸肩 举手 双臂展开 开枪｜拾取 伸手 推 起跳 翻滚 攀爬 吃喝 开箱 干活｜起火 冒烟 爆炸。
   - \`stageShots\`：一键分镜 \`{auto:{who,script?,pace?,seconds?}}\`；逐镜 \`shots:[{who?,size,angle?,side?,move?,movePreset?,composition?,damping?,shakeStyle?,easing?,seconds,start?,line?}]\`；改第N镜 \`edit:[{shot,size?,angle?,move?,seconds?,remove?,line?}]\`；\`format\` 画幅；\`clear:true\` 清空旧镜。
   - \`worldAutoDirect\`：已架设多台机位时调用 \`worldAutoDirect({beats?,pace?,enableReactionShots?,enableActionCuts?,duration?})\` 自动切镜成片。
3. 时长上限 60 秒；用户指定精确秒数时，表演与分镜总时长须严格一致。花哨运镜全场最多 2 次，关键动作稳拍至少 1.5 秒。
4. 仅做用户要求的修改；看到工具结果后用一两句中文汇报，不贴 JSON、ID 或坐标。`;
}
