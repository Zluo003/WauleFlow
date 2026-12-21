import { z } from "@wauleflow/nodes-scaffold/runtime";
import {
  cameraAngleKinds,
  cameraCompositionSchema,
  cameraEasingKinds,
  cameraMoveKinds,
  cameraMovePresets,
  cameraShakeStyles,
  focalLimits,
  maxFilmSeconds,
  maxPathPoints,
  shotKeySchema,
  shotSizeKinds,
  type CameraTracking,
} from "./cameraDocument";
import { getExportShots } from "./exportRender";
import { sceneAtmosphereSchema, sceneLightingSchema, sceneTimeSchema, sceneWeatherLayersSchema } from "./sceneValidation";
import type { SceneDocument } from "./sceneDocument";

// ACT: 编辑器界面里用户能做的每一件事，都作为一个节点函数（nodeTools）给画布上的外部总 Agent：
// 打开/保存/关闭、读状态、截图、撤销重做、面板、选中、物体与素材、布景、时间天气、播放、机位镜头、演绎、一键分镜、剧本预演、导出、内置 Agent 对话。
// 参数全用名字和中文词（物体名、机位名、第N镜），弱模型也能直接用；坐标、ID 可选。
// 这些操作像用户在编辑器里点一样立即生效、可撤销；要先私下打草稿、核验后再采用的大改动仍走 worldBegin → … → worldApply。

const target = z.string().trim().min(1).max(160).describe("物体名字或id（editorState的objects里有）；名字后加“们”或“*”表示所有名字带这几个字的物体，如“食客们”");
const coordinate = z.number().finite().min(-10000).max(10000);
const vector3 = z.strictObject({ x: coordinate, y: coordinate, z: coordinate });
const partialVector = z.strictObject({ x: coordinate.optional(), y: coordinate.optional(), z: coordinate.optional() });
const degrees = z.number().finite().min(-3600).max(3600);
const shotNumber = z.number().int().min(1).max(999).describe("第几镜（editorState里film.shots的shot，和时间轴成片行、镜头表同一套镜号）");
const cameraName = z.string().trim().min(1).max(160).describe("机位名字或id（editorState里cameras）");
const filmSeconds = z.number().finite().min(0).max(3600);
const workspacePath = z.string().trim().min(1).max(1024).describe("工作区相对路径，如 assets/xxx/model.glb");
const editorCameraMoveChoices = [
  "follow",
  ...cameraMoveKinds,
  "pushIn",
  "pullReveal",
  "dollyZoom",
  "arcOrbitLeft",
  "arcOrbitRight",
  "whipPan",
  "whipPanLeft",
  "whipPanRight",
  "steadicamFollow",
  "overShoulder",
] as const;
const editorShotKeyInputSchema = z.strictObject({
  id: z.string().trim().min(1).max(160).optional().describe("关键帧id（省略自动生成；upsert/remove时可用于匹配已有关键帧）"),
  at: shotKeySchema.shape.at.describe("段内时间进度 0–1（不是秒）"),
  focal: shotKeySchema.shape.focal.optional().describe("焦距毫米 12–200（省略沿用该时刻当前焦距）"),
  pan: shotKeySchema.shape.pan.optional().describe("相对原朝向水平转向度 -1440..1440（省略沿用该时刻当前值）"),
  tilt: shotKeySchema.shape.tilt.optional().describe("相对原朝向俯仰度 -1440..1440（省略沿用该时刻当前值）"),
  roll: shotKeySchema.shape.roll.optional().describe("相对原朝向翻滚度 -1440..1440（省略沿用该时刻当前值）"),
  height: coordinate.optional().describe("该时刻离地机高米数（可选）"),
  clearHeight: z.boolean().optional().describe("upsert时传true清除该关键帧的独立机高"),
});
const editorCameraTrackInputSchema = z.strictObject({
  target: target.optional().describe("跟踪主体物体名或id（自动解析为objectId；与objectId二选一或一致）"),
  objectId: z.string().trim().min(1).max(160).optional().describe("跟踪主体物体id"),
  point: vector3.optional().describe("跟踪点：有物体时为物体局部偏移，无物体时为场景世界定点坐标"),
  mode: z.enum(["aim", "follow"]).optional().describe("aim=云台盯住目标（默认），follow=机位保持相对位置跟拍"),
  smooth: z.number().finite().min(0).max(3).optional().describe("云台平滑时间（0–3秒）"),
  deadzone: z.number().finite().min(0).max(30).optional().describe("死区角度（0–30度）"),
  limit: z.number().finite().min(5).max(180).optional().describe("最大偏转限位角度（5–180度）"),
  stabilize: z.number().finite().min(0).max(1).optional().describe("防抖系数（0–1）"),
});

export const editorEvents = {
  editorOpen: {
    description: "打开本节点的3D场景编辑器（全屏），等视口和模型载入完再返回编辑器状态。其余editor*函数会自动打开编辑器，一般不用单独调用。",
    parameters: z.strictObject({}),
  },
  editorClose: {
    description: "保存并关闭场景编辑器（会停下内置Agent正在进行的回复和导出）。",
    parameters: z.strictObject({}),
  },
  editorSave: {
    description: "把编辑器当前场景（含当前视角、物体落地位置、演绎时刻）保存到画布。编辑器没打开时保存节点里已有的场景。",
    parameters: z.strictObject({}),
  },
  editorState: {
    description: "读编辑器现状：忙不忙、提示、打开的面板与多机位监看墙 monitorWallOpen、实时导播 liveDirector（autoLive/reason/programCamera）、选中项、物体清单（名字/id/位置）、分组、时间天气、成片（画幅、时长、播放头、LIVE 镜号 film.shots）、机位与镜头精炼相机摘要（姿态/焦距/跟踪/运镜参数/关键帧与路径计数）、逐镜全片导出镜号 exportShots、演绎人物、撤销步数、内置Agent、后台任务。操作前先读一次。",
    parameters: z.strictObject({
      objects: z.boolean().optional().describe("false=不列物体清单（场景物体很多时省篇幅）；默认列前200个"),
      query: z.string().trim().max(80).optional().describe("只列名字或素材名带这几个字的物体"),
    }),
  },
  editorWait: {
    description: "等后台任务做完并取回结果：导出视频、内置Agent回复等超过约100秒的操作会先返回{running:true, jobId}，用它接着等（每次最多等100秒）。不给jobId时等最早的那个。",
    parameters: z.strictObject({
      jobId: z.string().trim().min(1).max(40).optional(),
      seconds: z.number().finite().min(1).max(100).optional().describe("最多等几秒，默认100"),
    }),
  },
  editorCapture: {
    description: "截编辑器画面存进工作区，返回图片路径（用工作区读图工具实际查看）：默认 view=editor 按当前编辑视角、shot=第N镜（定位到该镜中间并带跟拍，截完播放头归位）或 camera=指定机位此刻画面拍单图；view=monitorWall 截取多机位同屏监看墙宫格图（含快捷键号/机位名/LIVE标/焦距）；view=contactSheet 截取全片多镜头入/中/出点审片联板图并附剪辑语法诊断。",
    parameters: z.strictObject({
      view: z.enum(["editor", "monitorWall", "contactSheet"]).optional().describe("editor=默认单图（当前视角/shot/camera）；monitorWall=多机位同屏监看墙宫格；contactSheet=成片多镜头审片联板图"),
      shot: shotNumber.optional(),
      camera: cameraName.optional(),
      width: z.number().int().min(320).max(1920).optional().describe("长边像素，默认1280"),
      columns: z.union([z.literal(2), z.literal(3)]).optional().describe("仅 view=monitorWall：宫格列数（2或3，省略时4机位以内2列、超过4机位3列）"),
    }).refine(args => !(args.view && args.view !== "editor" && (args.shot !== undefined || args.camera !== undefined)), {
      path: ["view"],
      message: "view 为 monitorWall 或 contactSheet 时不能同时指定 shot 或 camera",
    }).refine(args => args.columns === undefined || args.view === "monitorWall", {
      path: ["columns"],
      message: "columns 仅用于 view=monitorWall",
    }),
  },
  editorHistory: {
    description: "撤销或重做（和编辑器的撤销/重做按钮、Ctrl+Z一样，最多各记20步）。",
    parameters: z.strictObject({
      action: z.enum(["undo", "redo"]),
      steps: z.number().int().min(1).max(20).optional().describe("连续几步，默认1"),
    }),
  },
  editorPanel: {
    description: "打开或收起编辑器面板与浮层：scene场景、object物体（需先选中）、terrain地形、brush画笔、view世界（tab选资产/空间/时间/天气/光照）、life演绎与镜头（时间轴、取景窗）、cameras机位与多机位预演、monitorWall多机位同屏监看墙、assets素材库、chat内置Agent对话；closeAll全部收起（含监看墙）。传 open=false 可关闭对应面板/监看墙。只改界面，不改场景。",
    parameters: z.strictObject({
      panel: z.enum(["scene", "object", "terrain", "brush", "view", "life", "cameras", "monitorWall", "assets", "chat", "closeAll"]),
      open: z.boolean().optional().describe("true=打开（默认），false=收起对应面板或监看墙；panel=closeAll时忽略"),
      tab: z.enum(["assets", "space", "time", "weather", "lighting"]).optional().describe("panel=view时打开哪一页"),
    }),
  },
  editorSelect: {
    description: "选中物体或机位（和在场景里点选一样，选中的物体会作为内置Agent的修改对象）：objects选物体，camera/shot选机位或第N镜（会跳到这一镜），clear清空选择，focus把视角转过去看着选中的东西。",
    parameters: z.strictObject({
      objects: z.array(target).max(200).optional(),
      camera: cameraName.optional(),
      shot: shotNumber.optional(),
      clear: z.boolean().optional(),
      focus: z.boolean().optional(),
    }),
  },
  editorObjects: {
    description: "改场景里已有的物体，一次调用算一步撤销：edit按items逐个改名字/显隐/重力/颜色/位置/朝向/缩放/高度；remove删除targets（连带删它们的演绎）；duplicate复制targets（旁边错开1米）；group把targets建成一组（name组名）；ungroup解散group；renameGroup给group改名为name；replace把targets换成素材asset（保留位置朝向，胶囊人设为主角用asset=riggedPerson）。",
    parameters: z.strictObject({
      action: z.enum(["edit", "remove", "duplicate", "group", "ungroup", "renameGroup", "replace"]),
      targets: z.array(target).max(500).optional(),
      items: z.array(z.strictObject({
        target,
        name: z.string().trim().min(1).max(160).optional(),
        visible: z.boolean().optional(),
        gravity: z.boolean().optional().describe("false=关掉重力，物体可悬空或埋地"),
        color: z.string().regex(/^#[\da-f]{6}$/i).optional().describe("#rrggbb"),
        position: partialVector.optional().describe("世界坐标米，只给要改的轴；y只在关掉重力时有效"),
        rotation: z.strictObject({ x: degrees.optional(), y: degrees.optional(), z: degrees.optional() }).optional().describe("角度制，y是朝向"),
        scale: z.union([z.number().finite().min(0.01).max(100), z.strictObject({ x: z.number().finite().min(0.01).max(100).optional(), y: z.number().finite().min(0.01).max(100).optional(), z: z.number().finite().min(0.01).max(100).optional() })]).optional().describe("一个数=等比缩放"),
        height: coordinate.optional().describe("物体底面的世界高度米（关掉重力时用）"),
      })).max(200).optional(),
      asset: z.string().trim().min(1).max(160).optional().describe("replace用：素材名或id（editorFindAssets查）"),
      group: z.string().trim().min(1).max(160).optional().describe("分组名或id"),
      name: z.string().trim().min(1).max(40).optional(),
    }),
  },
  editorFindAssets: {
    description: "在素材库里按关键词找素材（空格分词，如“古代 椅子”），也会列出名字对得上的一键布景模板。返回素材id和名字，供editorAddAssets、editorObjects replace、editorSetTemplate使用。",
    parameters: z.strictObject({
      query: z.string().trim().max(80).optional(),
      limit: z.number().int().min(1).max(100).optional().describe("最多返回几个，默认30"),
    }),
  },
  editorAddAssets: {
    description: "从素材库往场景里放素材（和在素材库里点一下一样）：不给position放在画面中央附近的空地；给position按x、z放到地面上。放完自动选中最后一个。",
    parameters: z.strictObject({
      items: z.array(z.strictObject({
        asset: z.string().trim().min(1).max(160).describe("素材名或id（editorFindAssets查）"),
        position: z.strictObject({ x: coordinate, z: coordinate, y: coordinate.optional() }).optional(),
        rotation: degrees.optional().describe("朝向角度"),
        name: z.string().trim().min(1).max(160).optional().describe("放好后改成这个名字"),
        count: z.number().int().min(1).max(20).optional().describe("放几个，默认1"),
      })).min(1).max(20),
    }),
  },
  editorSetTemplate: {
    description: "一键布景：按模板名搭好整套景（客栈大堂、办公室、街道等，名字用editorFindAssets查），场景有东西时自动找空地。",
    parameters: z.strictObject({ template: z.string().trim().min(1).max(80).describe("布景模板名或id") }),
  },
  editorImportModel: {
    description: "把工作区里的GLB模型导入场景（和素材库的“导入”一样，单个不超过50 MB）。",
    parameters: z.strictObject({
      path: workspacePath,
      name: z.string().trim().min(1).max(160).optional(),
      position: z.strictObject({ x: coordinate, z: coordinate, y: coordinate.optional() }).optional(),
    }),
  },
  editorWorld: {
    description: "改世界设置，一次调用算一步撤销：mood一键氛围（日戏/黄昏/夜戏/阴天/雨夜）、time时间（hour几点、date日期、speed流速、paused暂停）、layers天气层0到1（clouds云/rain雨/snow雪/fog雾/thunder雷…）、clearLayers清掉全部天气、weather风力强度、lighting光照（null=恢复自动）、atmosphere大气雾、grid网格/axes坐标轴/shadows阴影显示、worldSize世界边长米。先应用mood，再叠加其余字段。",
    parameters: z.strictObject({
      mood: z.enum(["日戏", "黄昏", "夜戏", "阴天", "雨夜"]).optional(),
      time: sceneTimeSchema.partial().optional(),
      layers: sceneWeatherLayersSchema.partial().optional(),
      clearLayers: z.boolean().optional(),
      weather: z.strictObject({
        intensity: z.number().finite().min(0).max(1).optional(),
        wind: z.number().finite().min(0).max(1).optional(),
        windDirection: z.number().finite().min(0).max(360).optional(),
        auroraColor: z.string().regex(/^#[\da-f]{6}$/i).optional(),
        auroraDirection: z.number().finite().min(0).max(360).optional(),
      }).optional(),
      lighting: sceneLightingSchema.nullable().optional(),
      atmosphere: sceneAtmosphereSchema.partial().optional(),
      grid: z.boolean().optional(),
      axes: z.boolean().optional(),
      shadows: z.boolean().optional(),
      worldSize: z.number().finite().min(20).max(1024).optional().describe("世界边长米，20到1024"),
    }),
  },
  editorPlayback: {
    description: "控制演绎与成片播放：play播放、pause暂停、restart从头播放、seek定位（seconds=成片第几秒，或shot=第N镜开头）、preview全屏预演成片、exitPreview退出全屏预演。",
    parameters: z.strictObject({
      action: z.enum(["play", "pause", "restart", "seek", "preview", "exitPreview"]),
      seconds: filmSeconds.optional(),
      shot: shotNumber.optional(),
    }),
  },
  editorCameras: {
    description: "实时机位、镜头精调与多机位导播（立即生效、可撤销）：基础管理 add/remove/rename/enable/disable/format/createShot/retimeShot/removeShot/splitShot；实时精调 updateFrame（调机位或镜头的 position/target/lensMm/roll/height/heightDelta/heightMode/heightKeys/note）、setShotMove（套用 11 种电影运镜原语 movePreset、move、size/angle/style/damping/shake/shakeRate/shakeStyle/easing/composition/height）、setShotKeys（编辑/增改/删除/清空镜头关键帧）、setShotPath（编辑/清空运镜轨迹与 aimEnd）、setShotTrack（设置/清除物体或定点跟踪及云台参数）；实时导播 cutPlayheadToCamera（在当前播放头或 at 秒实时切入机位）、autoDirect（一键自动导播剪辑）、toggleAutoLive（开关 Auto-Live 自动导播）。开关监看墙用 editorPanel(panel=monitorWall)。",
    parameters: z.strictObject({
      action: z.enum([
        "add",
        "remove",
        "rename",
        "enable",
        "disable",
        "format",
        "createShot",
        "retimeShot",
        "removeShot",
        "splitShot",
        "updateFrame",
        "setShotMove",
        "setShotKeys",
        "setShotPath",
        "setShotTrack",
        "cutPlayheadToCamera",
        "autoDirect",
        "toggleAutoLive",
      ]),
      camera: cameraName.optional(),
      shot: shotNumber.optional(),
      shotId: z.string().trim().min(1).max(160).optional().describe("镜头段id（editorState里cameras[].shotDetails[].id或exportShots[].shotId），可定位任意镜头段"),
      name: z.string().trim().min(1).max(80).optional(),
      format: z.enum(["16:9", "2.39:1", "1.85:1", "4:3", "9:16"]).optional().describe("16:9横屏、2.39:1宽银幕、1.85:1遮幅、4:3、9:16竖屏"),
      start: filmSeconds.optional(),
      end: filmSeconds.optional(),
      at: filmSeconds.optional().describe("splitShot：切割时刻秒；cutPlayheadToCamera：可选指定切镜时刻秒（省略用当前播放头）"),
      position: partialVector.optional().describe("updateFrame：世界坐标米（只传要改的轴）"),
      target: partialVector.optional().describe("updateFrame：注视点世界坐标米（只传要改的轴）"),
      lensMm: z.number().finite().min(focalLimits.min).max(focalLimits.max).optional().describe("updateFrame：焦距毫米 12–200"),
      focalLength: z.number().finite().min(focalLimits.min).max(focalLimits.max).optional().describe("updateFrame：焦距毫米 12–200（lensMm 同义字段）"),
      roll: z.number().finite().min(-180).max(180).optional().describe("updateFrame：云台横滚角/荷兰角 -180..180 度（0 扶正）"),
      height: coordinate.optional().describe("updateFrame/setShotMove：机高离地米数（与 heightDelta 互斥）"),
      heightDelta: coordinate.refine(value => value !== 0, "heightDelta 不能为 0").optional().describe("updateFrame/setShotMove：整轨相对升降米数，抬高为正、降低为负（与 height/heightKeys 互斥）"),
      heightMode: z.enum(["target", "direction"]).optional().describe("updateFrame/setShotMove：调整机高时 target 保持注视点（默认），direction 保持朝向"),
      heightKeys: z.array(z.strictObject({ at: shotKeySchema.shape.at, height: coordinate })).min(1).max(64)
        .refine(keys => keys.every((key, index) => index === 0 || key.at > keys[index - 1]!.at), "机高关键点的 at 必须严格递增")
        .optional().describe("updateFrame/setShotMove：替换镜头机高曲线（at 为段内进度 0–1）"),
      note: z.string().trim().min(1).max(500).optional().describe("updateFrame：设置镜头备注/字幕（仅镜头段）"),
      clearNote: z.boolean().optional().describe("updateFrame：true 清除镜头备注（仅镜头段）"),
      movePreset: z.enum(cameraMovePresets).optional().describe("setShotMove：11种电影运镜原语预设（pushIn/pullReveal/dollyZoom/arcOrbitLeft/arcOrbitRight/whipPanLeft/whipPanRight/craneUp/craneDown/steadicamFollow/overShoulder），优先于 move"),
      move: z.enum(editorCameraMoveChoices).optional().describe("setShotMove：基础运镜、clear 清除运镜、follow 跟拍，或电影原语名称"),
      size: z.enum(shotSizeKinds).optional().describe("setShotMove：景别 extremeWide/wide/medium/close/closeUp"),
      angle: z.enum(cameraAngleKinds).optional().describe("setShotMove：机位角度 eye/high/low/overhead/dutch"),
      style: z.enum(["standard", "handheld", "steadicam"]).optional().describe("setShotMove：摄影风格 standard/handheld/steadicam"),
      damping: z.number().finite().min(0).max(2).optional().describe("setShotMove：临界阻尼弹簧时间常数 0–2 秒"),
      shake: z.number().finite().min(0).max(1).optional().describe("setShotMove：手持晃动强度 0–1"),
      shakeRate: z.number().finite().min(0.25).max(4).optional().describe("setShotMove：手持晃动频率倍数 0.25–4"),
      shakeStyle: z.enum(cameraShakeStyles).optional().describe("setShotMove：手持抖动风格 breath/walk/impact"),
      easing: z.enum(cameraEasingKinds).optional().describe("setShotMove/setShotPath：电影缓动曲线 smooth/linear/easeIn/easeOut/easeOutExpo/cinematic"),
      composition: cameraCompositionSchema.optional().describe("setShotMove：三分法与运动提前量构图 {offsetX,offsetY,headroom,leadRoom}"),
      who: target.optional().describe("setShotMove：follow/steadicamFollow 时指定跟拍主体物体名或 id"),
      keys: z.array(editorShotKeyInputSchema).max(64).optional().describe("setShotKeys：镜头关键帧列表（replace 传 [] 清空）"),
      keyMode: z.enum(["replace", "upsert", "remove"]).optional().describe("setShotKeys：replace 整体替换（默认）、upsert 增改、remove 删除"),
      keyIds: z.array(z.string().trim().min(1).max(160)).min(1).max(64).optional().describe("setShotKeys：keyMode=remove 时删除的关键帧 id 列表"),
      clearKeys: z.boolean().optional().describe("setShotKeys：true 清空该镜头全部关键帧"),
      path: z.array(vector3).max(maxPathPoints).optional().describe("setShotPath：运镜路径锚点数组（至少 2 点且总长≥0.05米；传 [] 清除路径）"),
      clearPath: z.boolean().optional().describe("setShotPath：true 清除运镜轨迹回到固定机位"),
      aimEnd: vector3.optional().describe("setShotPath：摇镜终点注视点 {x,y,z}"),
      clearAimEnd: z.boolean().optional().describe("setShotPath：true 清除摇镜终点 aimEnd"),
      track: editorCameraTrackInputSchema.nullable().optional().describe("setShotTrack：物体或定点跟踪参数；传 null 清除跟踪"),
      clearTrack: z.boolean().optional().describe("setShotTrack：true 清除机位/镜头跟踪"),
      pace: z.number().finite().min(0.4).max(2.5).optional().describe("autoDirect：剪辑节奏倍数（0.6快切、1正常、1.6舒缓）"),
      minHoldSeconds: z.number().finite().min(0.4).max(10).optional().describe("autoDirect：单镜最短停留秒数"),
      maxHoldSeconds: z.number().finite().min(1).max(20).optional().describe("autoDirect：单镜最长停留秒数"),
      enableReactionShots: z.boolean().optional().describe("autoDirect：是否插切听者反应镜（默认 true）"),
      enableActionCuts: z.boolean().optional().describe("autoDirect：是否吸附动作峰值切点（默认 true）"),
      duration: z.number().finite().min(2).max(maxFilmSeconds).optional().describe("autoDirect：目标成片总时长 2–60 秒"),
      enabled: z.boolean().optional().describe("toggleAutoLive：true 开启、false 关闭 Auto-Live 自动导播；省略时翻转当前开关"),
    }).superRefine((args, context) => {
      if (args.heightDelta !== undefined && (args.height !== undefined || !!args.heightKeys?.length)) {
        context.addIssue({ code: "custom", path: ["heightDelta"], message: "heightDelta 不能与 height 或 heightKeys 同时传入" });
      }
      if (args.lensMm !== undefined && args.focalLength !== undefined && Math.abs(args.lensMm - args.focalLength) > 0.01) {
        context.addIssue({ code: "custom", path: ["lensMm"], message: "lensMm 与 focalLength 不能同时传入不同数值" });
      }
      if (args.minHoldSeconds !== undefined && args.maxHoldSeconds !== undefined && args.minHoldSeconds > args.maxHoldSeconds) {
        context.addIssue({ code: "custom", path: ["minHoldSeconds"], message: "minHoldSeconds 不能大于 maxHoldSeconds" });
      }
      if (args.action === "setShotPath" && args.path !== undefined && args.path.length === 1) {
        context.addIssue({ code: "custom", path: ["path"], message: "运镜路径至少需要 2 个锚点（或传空数组 / clearPath:true 清除路径）" });
      }
      if (args.action === "setShotTrack" && args.track && !args.track.target && !args.track.objectId && !args.track.point) {
        context.addIssue({ code: "custom", path: ["track"], message: "跟踪至少需要提供 target（物体名/id）、objectId 或 point（定点坐标）之一" });
      }
      if (args.action === "cutPlayheadToCamera" && args.at !== undefined && args.at > maxFilmSeconds) {
        context.addIssue({ code: "custom", path: ["at"], message: `切镜时刻 at 不能超过成片最大时长 ${maxFilmSeconds} 秒` });
      }
      if (args.action === "updateFrame" && args.note !== undefined && args.clearNote === true) {
        context.addIssue({ code: "custom", path: ["note"], message: "note 与 clearNote 不能同时传入" });
      }
    }),
  },
  editorPerformance: {
    description: "改演绎轨道（时间轴上的操作）：removeTrack删掉who的整条演绎（人还在场景里）；removeClip删掉who的某个片段；splitClip在片段第at秒处把它切成两段。安排新表演用stageAct。",
    parameters: z.strictObject({
      action: z.enum(["removeTrack", "removeClip", "splitClip"]),
      who: target,
      clip: z.string().trim().min(1).max(160).optional().describe("片段名或id（editorState里performers的clips）"),
      at: z.number().finite().min(0).max(3600).optional().describe("splitClip：从片段开头算起第几秒"),
    }),
  },
  editorAutoCoverage: {
    description: "一键分镜（时间轴上的“分镜”按钮）：按场景里的人和演绎自动排“分镜·”机位并剪好，带遮挡避让；script给角色、可见动作和走位；pace节奏0.6快切、1正常、1.6舒缓。场景还空着且剧本写了地点时会先搭景。",
    parameters: z.strictObject({
      script: z.string().trim().min(1).max(20000).optional(),
      pace: z.number().finite().min(0.4).max(2.5).optional(),
    }),
  },
  editorPrevisScript: {
    description: "剧本一键预演（“粘贴剧本/按剧本一键预演”按钮）：按剧本地点搭景、按角色站位、定日夜、按可见动作分镜并打开时间轴。不给script时用画布上连进来的上游剧本。多场剧本只做第一场。",
    parameters: z.strictObject({ script: z.string().trim().min(1).max(20000).optional() }),
  },
  editorExport: {
    description: "导出 24 fps 无声白模预演视频（无音轨）。mode=shots 时，指定单镜和批量逐镜都从全片第 0 秒锁镜重演所有角色，统一到演绎、启用机位剪辑和手拍中最晚的结束时刻（最长 60 秒）。剪辑区间不裁切素材，手拍按全片时间采样。超时返回 jobId，用 editorWait 等待，不要重复导出。",
    parameters: z.strictObject({
      mode: z.enum(["program", "cameras", "shots"]).optional().describe("program=按 LIVE 自动切镜合成一条；cameras=每台启用机位一条；shots=逐镜全片。省略沿用编辑器当前有效模式"),
      // JSON Schema 声明下限，运行时在对象层检查，避免宿主把 0 当占位值清掉而误导出全部。
      shotNumber: z.number().int().optional().meta({ minimum: 1 }).describe("仅 mode=shots：取 editorState.exportShots 的 shotNumber（从 1 开始），不是 film.shots 的 LIVE 镜号。省略导出全部启用机位的原始镜头，含被 LIVE 遮盖的镜头。按开始时间升序，同起点保留机位和镜头原顺序"),
      to: z.enum(["canvas", "files"]).optional().describe("canvas=在画布右侧建视频节点（默认）；files=逐条存入工作区并返回路径"),
      longEdge: z.union([z.literal(1280), z.literal(1920)]).optional().describe("按成片画幅设置视频长边像素，默认 1280，可选 1920"),
      items: z.array(z.string()).max(16).optional().describe("兼容旧调用的可选字段，当前仅导出视频"),
    }).refine(args => args.shotNumber === undefined || (args.mode === "shots" && args.shotNumber >= 1), { path: ["shotNumber"], message: "shotNumber 仅用于 mode=shots，镜号从 1 开始" }),
  },
  editorAgentChat: {
    description: "把一句话交给节点里的内置导演Agent去做（和在编辑器对话框里发送一样，结果合并进场景并保存）。适合整段需求：“搭一个夜晚客栈，林冲进门点酒，拍成正反打”。返回它的回复；超过约100秒会先返回jobId，用editorWait取回。model不给时沿用对话框已选的模型，没选过用第一个可用文本模型。",
    parameters: z.strictObject({
      message: z.string().trim().min(1).max(8000),
      model: z.string().trim().min(1).max(200).optional().describe("模型名或modelId（editorState的agent.models里）"),
      thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
      newSession: z.boolean().optional().describe("true=开一段新对话再发"),
      performance: z.boolean().optional().describe("true=只改演绎和镜头（快速通道，不动景）；默认按场景对话"),
      images: z.array(workspacePath).max(4).optional().describe("附图（工作区里的png/jpg/webp/gif，每张≤10 MB）"),
      documents: z.array(workspacePath).max(10).optional().describe("文本附件（工作区里的txt/md/json/csv/srt等，每个≤400 KB），正文随本轮交给内置Agent"),
      whileRunning: z.enum(["queue", "steer"]).optional().describe("内置Agent正在回复时：queue=排队，本轮做完接着发；steer=作为引导交给它，按这句调整接下来的步骤（已完成的不撤销）。不给时正在回复就报错。排队和引导只能发文字"),
    }),
  },
  editorAgentStop: {
    description: "停下内置Agent正在进行的回复（已经采用的结果保留）。",
    parameters: z.strictObject({}),
  },
  editorAgentAnswer: {
    description: "回答内置Agent正在等的提问卡（editorState的agent.question）：单选题给answer（选项原文或自己的话），表单给values（按字段名）；skip=true跳过。",
    parameters: z.strictObject({
      answer: z.string().trim().min(1).max(8000).optional(),
      values: z.record(z.string().max(64), z.union([z.string().max(8000), z.number(), z.boolean(), z.null(), z.array(z.string().max(300)).max(20)])).optional(),
      skip: z.boolean().optional(),
    }),
  },
  editorAgentSessions: {
    description: "管理内置Agent的对话：list列出对话；read读某段对话最近的消息（不给id读当前，每条带序号n）；new开新对话；select切换到id；rename给id改名为name；remove删除id；compact把当前对话较早的内容压缩成摘要；deleteMessage删掉当前对话第n条（用户消息连同它的回复一起删）；branch从当前对话第n条（含它那一轮）复制出一段新对话并切过去。",
    parameters: z.strictObject({
      action: z.enum(["list", "read", "new", "select", "rename", "remove", "compact", "deleteMessage", "branch"]),
      id: z.string().trim().min(1).max(80).optional(),
      name: z.string().trim().min(1).max(80).optional(),
      limit: z.number().int().min(1).max(60).optional().describe("read：最近几条，默认10"),
      n: z.number().int().min(1).max(500).optional().describe("deleteMessage/branch：read返回的消息序号"),
    }),
  },
} satisfies Record<string, { description: string; parameters: z.ZodObject }>;

export type EditorEventName = keyof typeof editorEvents;
export type EditorEventArgs<Name extends EditorEventName> = z.output<(typeof editorEvents)[Name]["parameters"]>;
/** 由节点（index.vue）直接处理、不经过编辑器组件的事件。 */
export const nodeLevelEvents = ["editorOpen", "editorClose", "editorSave", "editorWait"] as const satisfies readonly EditorEventName[];
export type StudioEventName = Exclude<EditorEventName, (typeof nodeLevelEvents)[number]>;
/** 节点读好工作区文件后交给编辑器：导入模型的GLB、对话附图。 */
export type StudioEventInput<Name extends StudioEventName> = EditorEventArgs<Name> & { file?: File; files?: File[] };
/** 编辑器返回的待存文件（截图、镜头表、剪辑表），节点存进工作区后换成路径。 */
export type StudioEventFile = { label: string; file: File };

const round = (value: number) => Math.round(value * 100) / 100;
function summarizeTrack(track: CameraTracking, objectNames: ReadonlyMap<string, string>) {
  return {
    mode: track.mode,
    ...(track.objectId ? { objectId: track.objectId, ...(objectNames.has(track.objectId) ? { target: objectNames.get(track.objectId) } : {}) } : {}),
    ...(track.point ? { point: [round(track.point.x), round(track.point.y), round(track.point.z)] } : {}),
    ...(track.smooth !== undefined ? { smooth: round(track.smooth) } : {}),
    ...(track.deadzone !== undefined ? { deadzone: round(track.deadzone) } : {}),
    ...(track.limit !== undefined ? { limit: round(track.limit) } : {}),
    ...(track.stabilize !== undefined ? { stabilize: round(track.stabilize) } : {}),
  };
}
/** 场景摘要（editorState用；编辑器没打开时只给这一份）：物体按名字、素材、位置、朝向列出，最多200个；机位附精炼相机与镜头段摘要。 */
export function summarizeScene(scene: SceneDocument, options: { objects?: boolean; query?: string } = {}) {
  const query = options.query?.trim();
  const listed = options.objects === false ? undefined : scene.objects.filter(object => !query || object.name.includes(query) || object.asset.name.includes(query));
  const objectNames = new Map(scene.objects.map(object => [object.id, object.name]));
  const exportShots = getExportShots(scene.cameras ?? []);
  return {
    objectCount: scene.objects.length,
    ...(listed ? {
      objects: listed.slice(0, 200).map(object => ({ id: object.id, name: object.name, asset: object.asset.name, ...(object.asset.shape ? { shape: object.asset.shape } : {}), at: [round(object.position.x), round(object.position.y), round(object.position.z)], facing: Math.round(object.rotation.y), ...(object.visible ? {} : { hidden: true }) })),
      ...(listed.length > 200 ? { objectsListed: `只列了前200个（共${listed.length}个），用query缩小范围` } : {}),
    } : {}),
    groups: (scene.objectGroups ?? []).map(group => ({ id: group.id, name: group.name, objects: group.objectIds.length })),
    cameras: (scene.cameras ?? []).map(camera => {
      const shots = camera.shots ?? [];
      return {
        id: camera.id,
        name: camera.name,
        ...(camera.enabled === false ? { enabled: false } : {}),
        frame: {
          at: [round(camera.frame.position.x), round(camera.frame.position.y), round(camera.frame.position.z)],
          target: [round(camera.frame.target.x), round(camera.frame.target.y), round(camera.frame.target.z)],
          lensMm: round(camera.frame.focalLength),
          ...(camera.frame.roll ? { roll: round(camera.frame.roll) } : {}),
        },
        ...(camera.track ? { track: summarizeTrack(camera.track, objectNames) } : {}),
        shots: shots.length,
        ...(shots.length ? {
          shotDetails: shots.slice(0, 24).map(shot => ({
            id: shot.id,
            start: round(shot.start),
            end: round(shot.end),
            lensMm: round(shot.frame.focalLength),
            ...(shot.frame.roll ? { roll: round(shot.frame.roll) } : {}),
            ...(shot.movePreset ? { movePreset: shot.movePreset } : {}),
            ...(shot.style ? { style: shot.style } : {}),
            ...(shot.easing ? { easing: shot.easing } : {}),
            ...(shot.height !== undefined ? { height: round(shot.height) } : {}),
            ...(shot.heightMode ? { heightMode: shot.heightMode } : {}),
            ...(shot.damping !== undefined ? { damping: round(shot.damping) } : {}),
            ...(shot.shake !== undefined && shot.shake > 0 ? { shake: round(shot.shake) } : {}),
            ...(shot.shakeRate !== undefined ? { shakeRate: round(shot.shakeRate) } : {}),
            ...(shot.shakeStyle ? { shakeStyle: shot.shakeStyle } : {}),
            ...(shot.composition ? { composition: shot.composition } : {}),
            ...(shot.keys?.length ? { keys: shot.keys.length } : {}),
            ...(shot.path?.length ? { pathPoints: shot.path.length } : {}),
            ...(shot.recording?.length ? { recordingFrames: shot.recording.length } : {}),
            ...(shot.track ? { track: summarizeTrack(shot.track, objectNames) } : {}),
            ...(shot.note ? { note: shot.note.slice(0, 80) } : {}),
          })),
          ...(shots.length > 24 ? { shotDetailsTruncated: shots.length } : {}),
        } : {}),
      };
    }),
    exportShots: exportShots.slice(0, 200).map(({ shotNumber, camera, shot }) => ({ shotNumber, camera: camera.name, cameraId: camera.id, shotId: shot.id, start: round(shot.start), end: round(shot.end) })),
    ...(exportShots.length > 200 ? { exportShotsListed: `只列了前200镜（共${exportShots.length}镜）` } : {}),
  };
}
