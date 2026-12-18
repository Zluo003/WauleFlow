import { z, type NodeAiTool } from "@wauleflow/nodes-scaffold/runtime";
import { isOptionalIdPlaceholder, parseToolArgs } from "./toolArgs";
import { createAiSceneDraft, heightFromPosition, isBrushPathAssetId, maxCustomModelsPerTurn, sceneToolNames, snapshotSceneAnchor } from "./aiScene";
import {
  animationEditInstruction,
  buildFastStageSkillCard,
  directorSkillCatalog,
  directorSkillNames,
  formatDirectorSkillCatalog,
  outputBudgetInstruction,
  readDirectorSkills,
  referenceImageLifeProtocol,
  referenceImageSceneProtocol,
  seatedPerformanceInstruction,
} from "./directorSkills";
import { buildRoomShellSchema } from "./spatialShell";
import { treeBrushAssets } from "./sceneBrushAssets";
import { readTerrain, summarizeSceneTerrain } from "./aiTerrain";
import { getObjectBrushCapabilities } from "./aiPlacement";
import { createSceneObject, getObjectGravityEnabled, type SceneAnchor, type SceneAsset, type SceneDocument, type SceneObject } from "./sceneDocument";
import { parseSceneDocument } from "./sceneValidation";
import { modelSchema } from "./modelGeometry";
import { getTerrainHeight, getTerrainWaterLevel, resizeTerrainWaterColors, terrainWaterColor } from "./terrainModel";
import { getAssetDerivatives, isCatalogDerivative } from "./assetCatalog";
import { getAssetItemType } from "./assetMetadata";
import { getSceneLife, lifeScenarioSchema, sceneLifeSchema, sceneLifeSettingsSchema, type LifePlanningContext } from "./lifeDocument";
import { getSceneTime } from "./worldTime";
import { getWeatherLayers, weatherLayerKeys } from "./weatherModel";
import { terrainSurfaceOptions } from "./terrainSurfaces";
import { getTerrainPaintSample, resizeTerrainPaint } from "./terrainPaint";
import { getPerformanceEventDuration, getPerformanceTracks, maxRehearsalTracks, mergePerformanceTracks, performanceAnimationTrackSchema, performanceToolTrackSchema, validatePerformanceReferences, type PerformanceTrack } from "./performanceDocument";
import { getPerformanceClips, getPerformanceClipDuration, performanceClipSchema, type PerformanceClip } from "./performanceClips";
import { personBoneNames, type SkeletalMotion } from "./skeletalMotion";
import { reviewSkeletalMotion } from "./skeletalMotionReview";
import { characterAnimationCatalog, getCharacterAnimation } from "./characterAnimations";
import { applyTakeSize, applyTakeAngle, cameraAngleKinds, cameraCompositionSchema, cameraEasingKinds, cameraMoveKinds, cameraMovePresets, cameraShakeStyles, cameraShotSchema, cameraTrackSchema, shotKeySchema, filmFormats, setFilmFormat, getCameraFocalLength, getCameraFov, getCamerasDuration, getCameraShotAt, getProgramSegments, maxFilmSeconds, minFilmSeconds, numberProgramSegments, shotSizeKinds, updateCameraTake, type SceneCamera } from "./cameraDocument";
import { autoDirectLiveProgram, type DirectorBeat } from "./liveDirector";
import { auditProgramShots, type ProgramShotAuditReport, type ShotContactSheetCaptureOptions, type ShotContactSheetResult } from "./sceneObservation";
import { measureAssetFootprint } from "./setDressing";
import { describeStage, diagnoseWalk, getFullFilmSeconds, planStageActs, resolveStageRef, stageLabels, stageVerbNames, type StageActInput } from "./stageDirector";
import { applyShotCinematicOverrides, applyShotControls, describeShotControls, editProgramShots, parseFilmFormat, parsePace, performanceBeats, planExplicitShots, planPerformanceCoverage, stagePoseAt, tidyShotOverlaps } from "./stageShots";
import type { StageGeometry } from "./stageSeats";

// ACT: 成片段带上镜号（和时间轴成片行、导出的镜头表同一套编号）和这一段对应的镜头段id、备注：用户说“第5镜改成特写”时直接按number找到cameraId+shotId改。
function numberedProgram(cameras: readonly SceneCamera[], seconds: number, objects: readonly SceneObject[] = [], routes?: ReadonlyMap<string, readonly { x: number; z: number }[]>, poseAt?: (objectId: string, time: number) => { x: number; z: number } | undefined) {
  const segments = getProgramSegments(cameras, seconds);
  const numbers = numberProgramSegments(cameras, segments);
  const crossings = new Set(findAxisCrossings(objects, cameras, segments.map((segment, index) => ({ ...segment, number: numbers[index]! })), routes, poseAt));
  // 同一镜被别的机位短暂盖住会切成几段、镜号相同：合成一行给模型看，不出现“第17镜”两行、删一行误删真镜头。
  const rows = segments.map((segment, index) => {
    const camera = cameras.find(item => item.id === segment.cameraId);
    const shot = camera && getCameraShotAt(camera, (segment.start + segment.end) / 2);
    const controls = shot && describeShotControls(shot, camera?.track);
    return { number: numbers[index]!, ...(crossings.has(numbers[index]!) ? { crossesAxis: true } : {}), ...segment, ...(shot ? { shotId: shot.id } : {}), ...(shot?.note ? { note: shot.note } : {}), ...(controls ? { controls } : {}) };
  });
  const merged: typeof rows = [];
  for (const row of rows) {
    const last = merged.at(-1);
    if (last && last.number === row.number) last.end = row.end; else merged.push({ ...row });
  }
  return merged;
}
import { applySceneCoverage, castSpeakers, coveragePrefix, findAxisCrossings, getRouteAxes, keepCameraOnCoverage } from "./shotCoverage";

/*
 * Derived from Holodeck's author-world, integrate-asset and verify-world skills,
 * world-read and selection-context protocol. Copyright 2026 Matthew Kissinger, MIT.
 * https://github.com/instruktlabs/holodeck/tree/96eb3121e62f15aa7e761d75cbbfa3efcdbafda2
 * WauleFlow owns the Agent loop, the private proposal and the actual viewport evidence.
 */

export type HolodeckContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export type HolodeckObservation = { content: HolodeckContent[]; details: unknown };
type KilnSource = { programId: string; revisionId: string; sourcePath: string; glbSha256: string; deliveryPath: string };
type ImportedAsset = SceneAsset & { kiln?: KilnSource };
type DraftOptions = {
  document: SceneDocument;
  assets: SceneAsset[];
  mode?: "scene" | "model";
  performanceOnly?: boolean;
  referenceScene?: boolean;
  lifeGroupId?: string;
  performanceClipId?: string;
  selectedId?: string;
  anchor?: SceneAnchor;
  observe: (document: SceneDocument, signal?: AbortSignal) => Promise<HolodeckObservation>;
  contactSheet?: (document: SceneDocument, options?: ShotContactSheetCaptureOptions, signal?: AbortSignal) => Promise<ShotContactSheetResult>;
  inspect?: (document: SceneDocument, signal?: AbortSignal) => Promise<LifePlanningContext>;
  rehearse?: (document: SceneDocument, params: { trackIds?: string[]; maxSeconds?: number }, signal?: AbortSignal) => Promise<unknown>;
  validateAsset?: (asset: SceneAsset, signal?: AbortSignal) => Promise<void>;
  onPreviewDocument?: (document: SceneDocument) => void;
  loadAssets?: (signal?: AbortSignal) => Promise<SceneAsset[]>;
  /** 视口里真实载入的几何（含导入的GLB）：导演工具量占地、找座面、查视线用；无界面时不给，按素材定义在内存里搭。 */
  stageGeometry?: (document: SceneDocument, signal?: AbortSignal) => StageGeometry | Promise<StageGeometry> | undefined;
  /** 用户要求用胶囊人（stageAct默认不把胶囊人换成骨骼人物）。 */
  capsule?: boolean;
  /** stage：只给导演工具的快速通道（弱模型、只排表演和镜头时）；full：含高级工具。只影响agentTools。 */
  toolset?: "stage" | "full";
};

const identifier = z.string().min(1).max(160);
const coordinate = z.number().finite().min(-10000).max(10000);
const vector = z.strictObject({ x: coordinate, y: coordinate, z: coordinate });
const scale = z.strictObject({ x: z.number().finite().min(0.001).max(1000), y: z.number().finite().min(0.001).max(1000), z: z.number().finite().min(0.001).max(1000) });
const maxSnapshotBytes = 4 * 1024 * 1024;
const pageBytes = 24 * 1024;
const sections = ["overview", "selection", "scene", "objects", "assets", "life", "capabilities"] as const;
const pickNonEmpty = (item: Record<string, unknown>, ...keys: string[]) => {
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
};

function normalizeStageActArgs(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.actions)) return value;
  return {
    ...record,
    actions: record.actions.map(entry => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
      const item = entry as Record<string, unknown>;
      const who = pickNonEmpty(item, "who", "name", "actor", "character", "role", "subject");
      const verb = pickNonEmpty(item, "do", "action", "verb", "act", "type", "motion");
      if (who === item.who && verb === item.do) return item;
      return { ...item, ...(who !== undefined ? { who } : {}), ...(verb !== undefined ? { do: verb } : {}) };
    }),
  };
}

function normalizeWorldProposeArgs(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.useCurrentDraft === true && record.document && typeof record.document === "object" && !Array.isArray(record.document) && Object.keys(record.document).length === 0) {
    const { document: _ignored, ...rest } = record;
    return rest;
  }
  return value;
}

function normalizeKilnSha256(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const stripped = value.trim().replace(/^sha256:/i, "").toLowerCase();
  return /^[a-f\d]{64}$/.test(stripped) ? stripped : value;
}

function normalizeWorldImportAssetArgs(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!record.kiln || typeof record.kiln !== "object" || Array.isArray(record.kiln)) return value;
  const kiln = record.kiln as Record<string, unknown>;
  return {
    ...record,
    kiln: {
      ...kiln,
      ...(kiln.revisionId !== undefined ? { revisionId: normalizeKilnSha256(kiln.revisionId) } : {}),
      ...(kiln.glbSha256 !== undefined ? { glbSha256: normalizeKilnSha256(kiln.glbSha256) } : {}),
    },
  };
}

function normalizeWorldCamerasArgs(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.folders) || record.folders.length > 0) return value;
  // ACT: 严格模式模型改画幅/加机位时常把未使用的所有可选数组都填成 []，若 folders:[] 伴随其他有效操作与其他空占位同时出现，不误清时间轴分组；
  // 单独调用 worldCameras({folders:[]}) 或无占位字段时照常清空分组。
  const hasOtherAction = (Array.isArray(record.upsert) && record.upsert.length > 0)
    || (Array.isArray(record.remove) && record.remove.length > 0)
    || (Array.isArray(record.moves) && record.moves.length > 0)
    || (typeof record.format === "string" && record.format.trim().length > 0)
    || (!!record.coverage && typeof record.coverage === "object" && !Array.isArray(record.coverage) && Object.keys(record.coverage).length > 0);
  const hasOtherPlaceholders = Object.entries(record).some(([key, item]) => key !== "folders" && (
    item === null || item === "" || (Array.isArray(item) && item.length === 0)
  ));
  if (hasOtherAction && hasOtherPlaceholders) {
    const { folders: _ignored, ...rest } = record;
    return rest;
  }
  return value;
}

export const holodeckPreprocessors: Partial<Record<keyof typeof holodeckSchemas, (value: unknown) => unknown>> = {
  stageAct: normalizeStageActArgs,
  worldPropose: normalizeWorldProposeArgs,
  worldImportAsset: normalizeWorldImportAssetArgs,
  worldCameras: normalizeWorldCamerasArgs,
};
const encode = new TextEncoder();
const lifeStatusSchema = z.object({
  pedestrians: z.number().int().nonnegative(), vehicles: z.number().int().nonnegative(), roads: z.number().nonnegative(), animals: z.number().int().nonnegative().optional(),
  groups: z.array(z.object({ id: identifier, name: z.string(), count: z.number().int().nonnegative(), requested: z.number().int().nonnegative(), activity: z.string().optional(), blocked: z.string().optional() })).optional(),
  message: z.string(),
});
// 真实视口载入并落地后的摆放体检（见sceneViewport.getPlacementReport）。
const placementReportSchema = z.object({
  overlaps: z.array(z.object({ ids: z.array(z.string()), names: z.array(z.string()), depth: z.number(), move: z.object({ id: z.string(), name: z.string(), dx: z.number(), dz: z.number() }) })),
  raised: z.array(z.object({ id: z.string(), name: z.string(), aboveGround: z.number(), supportedBy: z.object({ id: z.string(), name: z.string() }).optional() })),
});
// 导航后走不到的动线路径点（见sceneViewport.getRouteReport）。
const routeReportSchema = z.array(z.object({ trackId: z.string(), name: z.string(), point: z.number().int().nonnegative(), position: z.array(z.number()) }));
const rehearsalReportSchema = z.object({
  runtimeVerified: z.boolean(), allCompleted: z.boolean(), stopReason: z.string(), error: z.string().optional(),
  sampledRange: z.object({ to: z.number().finite().nonnegative(), samples: z.number().int().nonnegative() }),
  tracks: z.array(z.object({ trackId: z.string(), name: z.string().optional(), completed: z.boolean(), blocked: z.string().optional() }).passthrough()),
}).passthrough();

function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }
/** 分批预演的报告合并成一份：主体按trackId去重，全部完成才算完成，任一批出错就带上错误。 */
function mergeRehearsalReports(reports: unknown[]) {
  const parsed = reports.map(report => rehearsalReportSchema.parse(report));
  const seen = new Set<string>();
  const tracks = parsed.flatMap(report => report.tracks).filter(track => !seen.has(track.trackId) && !!seen.add(track.trackId));
  const errors = parsed.flatMap(report => report.error ? [report.error] : []);
  const list = (key: string) => parsed.flatMap(report => Array.isArray((report as Record<string, unknown>)[key]) ? (report as Record<string, unknown[]>)[key]! : []);
  return {
    ...parsed[0],
    runtimeVerified: parsed.every(report => report.runtimeVerified),
    allCompleted: parsed.every(report => report.allCompleted),
    stopReason: parsed.find(report => report.stopReason !== "completed")?.stopReason ?? "completed",
    ...(errors.length ? { error: errors.join("；") } : {}),
    sampledRange: { ...parsed[0]!.sampledRange, to: Math.max(...parsed.map(report => report.sampledRange.to)), samples: parsed.reduce((sum, report) => sum + report.sampledRange.samples, 0) },
    tracks, attachments: list("attachments"), contacts: list("contacts"),
    batches: parsed.length,
    batchNote: "群演较多，按批分别预演后合并；不同批次的人在预演里互不避让，正式播放时会一起避让。",
  };
}
/** 演绎里能新增的演员：骨骼人物、胶囊人，以及人物、动物类素材。 */
export function isLifeCastAsset(asset: SceneAsset) {
  return asset.shape === "riggedPerson" || asset.shape === "person" || asset.shape === "seatedPerson" || asset.shape === "kneelingPerson" || ["人物", "动物"].includes(getAssetItemType(asset) ?? "");
}
const maxLifeCast = 40;
function jsonBytes(value: unknown) { return encode.encode(JSON.stringify(value)).byteLength; }
function* nearPlacementOrigins(objects: SceneDocument["objects"]) {
  const distance = 0.08;
  const cells = new Map<string, SceneDocument["objects"]>();
  for (const object of objects) {
    const { x, y, z } = object.position;
    const cx = Math.floor(x / distance), cy = Math.floor(y / distance), cz = Math.floor(z / distance);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) for (let k = cz - 1; k <= cz + 1; k++) {
      const neighbors = cells.get(`${i},${j},${k}`);
      if (!neighbors) continue;
      for (const other of neighbors) {
        const position = other.position;
        if (Math.hypot(x - position.x, y - position.y, z - position.z) < distance) yield [other.id, object.id];
      }
    }
    const key = `${cx},${cy},${cz}`;
    const cell = cells.get(key);
    if (cell) cell.push(object);
    else cells.set(key, [object]);
  }
}
function workspaceFile(value: string, extension: RegExp) {
  return value.startsWith("assets/") && value.length <= 1024 && extension.test(value)
    && value.split("/").every(part => !!part && part !== "." && part !== ".." && !/[\\<>:"|?*%\x00-\x1f]/.test(part));
}
function assetIdentity(asset: SceneAsset) {
  const recipe = !asset.path ? asset.recipe : undefined;
  const kiln = (asset as ImportedAsset).kiln;
  const blueprint = !asset.path ? asset.blueprint : undefined;
  return JSON.stringify([
    asset.id, asset.kind, asset.shape, asset.url, asset.path, asset.normalize, asset.contentTransform,
    kiln ? [kiln.programId, kiln.revisionId, kiln.sourcePath, kiln.glbSha256, kiln.deliveryPath] : undefined,
    !asset.path && asset.model ? modelSchema.parse(asset.model) : undefined,
    recipe ? [recipe.sourceId, recipe.variant, recipe.state, recipe.revision] : undefined,
    blueprint ? [blueprint.pack, blueprint.design, blueprint.revision] : undefined,
  ]);
}

// ACT: 导演工具（弱模型也能用的“技能”）：参数全是名字和中文词，坐标、时长、动作id、片段字段由stageDirector/stageShots算。
// 动作条目用looseObject：模型写成action/target/duration等近义字段也认（见normalizeStageAction）。
const stageActionSchema = z.looseObject({
  who: z.string().trim().min(1).max(80).describe("谁：stageRead里的人名或物体名；“食客们”=所有名字带“食客”的人"),
  do: z.string().trim().min(1).max(40).describe("动作词，如 走到、跑到、离开、坐下、起身、挥手、鞠躬、点头、指向、出拳、倒地、看向、起火"),
  to: z.union([z.string().trim().max(80), z.array(z.number()).min(2).max(3)]).optional().describe("去哪、对谁：人名、物体名，或[x,z]坐标"),
  seconds: z.number().min(0.2).max(maxFilmSeconds).optional().describe("持续几秒（可不填，自动估；总时长最长60秒）"),
  with: z.boolean().optional().describe("true=和上一条同时开始（默认等上一条做完）"),
  at: z.number().min(0).max(maxFilmSeconds).optional().describe("从成片第几秒开始（0–60秒，一般不填）"),
  face: z.string().trim().max(80).optional().describe("做动作时面向谁"),
  speed: z.number().min(0.2).max(12).optional().describe("走位速度米/秒（一般不填）"),
});
const shotControls = {
  height: cameraShotSchema.shape.height.describe("机高（离地米）；单独给即全段定高，替换原机高曲线；跟拍可同时给move"),
  heightDelta: cameraShotSchema.shape.height.unwrap().refine(value => value !== 0).optional().describe("整轨相对升降米数，抬高为正、降低为负；保留动态机高或手拍轨迹，不与height、heightKeys同传"),
  heightMode: cameraShotSchema.shape.heightMode.describe("调整机高时target保持注视点（默认），direction保持镜头朝向"),
  heightKeys: z.array(z.strictObject({ at: shotKeySchema.shape.at, height: shotKeySchema.shape.height.unwrap() })).min(1).max(64)
    .refine(keys => keys.every((key, index) => index === 0 || key.at > keys[index - 1]!.at), "机高关键点的at必须严格递增")
    .optional().describe("替换机高曲线，at为本镜时间进度0–1（不是秒），height离地米；缓升/降给首尾两点，不另套升降运镜"),
  style: cameraShotSchema.shape.style.describe("摄影风格：standard标准、handheld手持、steadicam斯坦尼康（稳定器）"),
};
const validShotHeight = (item: { heightDelta?: number; height?: number; heightKeys?: unknown[] }) => item.heightDelta === undefined || (item.height === undefined && !item.heightKeys);
const heightConflict = "heightDelta不能与height或heightKeys同传";
const stageShotFields = {
  ...shotControls,
  size: z.string().trim().max(20).optional().describe("景别：大全景/全景/中景/近景/特写"),
  angle: z.string().trim().max(20).optional().describe("角度：平视/俯拍/仰拍/顶拍/倾斜"),
  move: z.string().trim().max(32).optional().describe("运镜：推/拉/慢推(pushIn)/拉远揭示(pullReveal)/希区柯克变焦(dollyZoom)/左甩镜/右甩镜(whipPan)/过肩三分(overShoulder)/斯坦尼康跟拍(steadicamFollow)/摇臂升(craneUp)/摇臂降(craneDown)/左移/右移/左摇/右摇/环绕/变焦/跟拍/呼吸手持/步行手持/冲击手持"),
  movePreset: z.enum(cameraMovePresets).optional().describe("显式电影运镜原语预设（优先于 move）"),
  composition: cameraCompositionSchema.optional().describe("三分法与运动提前量构图：{offsetX,offsetY,headroom,leadRoom}"),
  damping: z.number().finite().min(0).max(2).optional().describe("临界阻尼弹簧时间常数 0–2s（斯坦尼康柔和启停）"),
  shake: z.number().finite().min(0).max(1).optional().describe("手持晃动强度 0–1"),
  shakeRate: z.number().finite().min(0.25).max(4).optional().describe("手持晃动频率倍数 0.25–4"),
  shakeStyle: z.enum(cameraShakeStyles).optional().describe("手持抖动风格：breath呼吸/walk步行/impact冲击"),
  easing: z.enum(cameraEasingKinds).optional().describe("电影缓动曲线：smooth/linear/easeIn/easeOut/easeOutExpo/cinematic"),
  line: z.string().trim().max(300).optional().describe("镜头字幕，不生成声音"),
};
const stageShotSchema = z.looseObject({
  ...stageShotFields,
  who: z.string().trim().max(80).optional().describe("拍谁（人名）；不填=全景交代环境"),
  side: z.string().trim().max(40).optional().describe("机位在人的哪边：正面/左侧/右侧/背面/过肩:对手名"),
  seconds: z.number().min(0.3).max(maxFilmSeconds).optional().describe("本镜在成片中上画几秒（不填按景别估），不限制全片表演和单镜素材时长"),
  start: z.number().min(0).max(maxFilmSeconds).optional().describe("从成片第几秒开始（0–60秒，不填=接在上一个镜头后面）"),
}).refine(validShotHeight, heightConflict);

const worldCameraMoveChoices = [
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

const directorBeatInputSchema = z.strictObject({
  start: z.number().finite().min(0).max(maxFilmSeconds).describe("节拍起始时刻（秒）"),
  end: z.number().finite().min(0).max(maxFilmSeconds).describe("节拍结束时刻（秒）"),
  tension: z.number().finite().min(0).max(1).describe("情绪张力 0–1（低张力文戏约 0.2–0.4，高张力冲突/动作 0.7–1.0）"),
  focusActor: z.string().trim().min(1).max(160).optional().describe("主焦点角色（场景人名或 objectId）"),
  focusActorId: identifier.optional().describe("主焦点角色 objectId"),
  reactActor: z.string().trim().min(1).max(160).optional().describe("听者/反应角色（场景人名或 objectId）"),
  reactActorId: identifier.optional().describe("听者/反应角色 objectId"),
  purpose: z.string().trim().max(120).optional().describe("节拍叙事目的（如建立空间/铺垫对话/冲突爆发/反转/情绪回落）"),
  preferredSize: z.enum(shotSizeKinds).optional().describe("建议景别：extremeWide/wide/medium/close/closeUp"),
  actionPeakAt: z.number().finite().min(0).max(maxFilmSeconds).optional().describe("动作动能峰值时刻（秒），供 Cut on Action 吸附切点"),
  line: z.string().trim().max(300).optional().describe("该节拍核心台词（自动写入镜头段 note 作为字幕）"),
}).refine(beat => beat.end > beat.start + 0.05, "节拍 end 必须大于 start");

export const holodeckSchemas = {
  worldSkill: z.strictObject({
    names: z.array(z.enum(directorSkillNames)).min(1).max(7).describe("要按需加载的专业技能名列表（可一次并行读取 1~3 个与当前任务相关的技能，不加载无关技能）"),
  }),
  stageRead: z.object({}),
  stageAct: z.object({
    cast: z.array(z.looseObject({ name: z.string().trim().min(1).max(40).describe("角色名"), role: z.string().trim().max(20).optional().describe("主角（默认，骨骼人物）或群演（胶囊人）"), near: z.string().trim().max(80).optional().describe("站在谁或什么旁边"), at: z.array(z.number()).min(2).max(3).optional().describe("或者直接给[x,z]坐标") })).max(20).optional().describe("场景里还没有的角色，先在这里新建"),
    actions: z.array(stageActionSchema).min(1).max(150).describe("按顺序发生的表演，一条一个动作；整场剧本尽量一次给完"),
    keep: z.boolean().optional().describe("true=保留原有表演，从现有演绎的结尾接着往下排；默认把提到的人重新安排"),
    capsule: z.boolean().optional().describe("true=用户要胶囊人：全程不换骨骼人物（已换的换回胶囊人）"),
  }),
  stageShots: z.object({
    auto: z.looseObject({
      who: z.array(z.string().trim().min(1).max(80)).max(20).optional().describe("要拍的人名：两人=正反打，3到6人=群戏，一人=围着他拍，不填=自动挑走动的人"),
      script: z.string().trim().max(6000).optional().describe("仅无表演时按角色与可见动作起稿，不含台词。已有表演用who选人，不传script"),
      pace: z.union([z.number().finite().min(0.4).max(2.5), z.string().trim().max(10)]).optional().describe("节奏：快/正常/慢，或0.6–1.6"),
      seconds: z.number().min(2).max(maxFilmSeconds).optional().describe("成片精确总时长秒（2–60秒；用户指定多少秒就填多少秒，不填按表演时长）"),
    }).optional().describe("一键分镜"),
    shots: z.array(stageShotSchema).max(40).optional().describe("逐个摆镜头，按顺序接在成片后面"),
    edit: z.array(z.looseObject({
      shot: z.number().int().min(1).max(999).describe("第几镜（stageRead/结果里的镜号）"),
      ...stageShotFields,
      who: z.string().trim().max(80).optional().describe("仅move为跟拍时指定拍谁；省略沿用原跟踪对象"),
      seconds: z.number().min(0.2).max(maxFilmSeconds).optional().describe("改成几秒，后面的镜头跟着挪"),
      remove: z.boolean().optional().describe("true=删掉这一镜"),
    }).refine(validShotHeight, heightConflict)).max(40).optional().describe("按镜号改已有镜头"),
    format: z.string().trim().max(20).optional().describe("画幅：横屏/竖屏/宽银幕/4:3"),
    clear: z.boolean().optional().describe("true=先删掉所有旧镜头再摆"),
  }),
  worldRead:z.strictObject({ section: z.enum(sections).default("overview"), cursor: z.string().max(300).optional(), inspect: z.boolean().optional().describe("仅life可用；true加载真实模型以读取爆炸effectParts，普通演绎读取省略") }),
  worldPropose: z.strictObject({ baseRevision: z.string().min(1).max(160), document: z.unknown().optional(), useCurrentDraft: z.boolean().optional(), summary: z.string().trim().min(1).max(2000) }).refine(value => Number(value.document !== undefined) + Number(value.useCurrentDraft === true) === 1, "document与useCurrentDraft=true必须二选一"),
  worldObserve: z.strictObject({
    contactSheet: z.boolean().optional().describe("多镜头成片（>=2段shots）时是否附带入/中/出点分镜 Contact Sheet 审片联板图与剪辑语法诊断；省略时默认对多镜头自动附带，单机位普通场景自动跳过"),
  }),
  worldCheck: z.strictObject({}),
  worldSubmit: z.object({ summary: z.string().trim().max(2000).optional().describe("一句话说明本轮改了什么") }),
  batch: z.object({
    calls: z.array(z.looseObject({ tool: z.string().trim().min(1).max(80).optional().describe("工具名"), args: z.unknown().optional().describe("该工具的参数对象，和单独调用时一样") })).min(1).max(40).describe("按顺序执行的工具调用"),
    stopOnError: z.boolean().optional().describe("true=有一个失败就停下；默认继续执行后面的"),
  }),
  worldLifeConfigure: sceneLifeSettingsSchema.pick({ enabled: true, running: true, seed: true }).partial().refine(value => Object.keys(value).length > 0, "至少提供一个全局演绎设置"),
  worldPerform: z.strictObject({ tracks: z.array(performanceToolTrackSchema).min(1).max(12) }),
  worldAnimate: z.strictObject({ tracks: z.array(performanceAnimationTrackSchema).min(1).max(12) }),
  worldEditAnimation: z.strictObject({ trackId: identifier, clips: z.array(performanceClipSchema).min(1).max(128) }).refine(value => new Set(value.clips.map(clip => clip.id)).size === value.clips.length, "本批修改的片段ID不能重复"),
  worldRehearse: z.strictObject({ trackIds: z.array(identifier).min(1).max(240).optional(), maxSeconds: z.number().finite().min(0.1).max(maxFilmSeconds + 2).optional() }),
  worldPerformanceRemove: z.strictObject({ ids: z.array(identifier).min(1).max(240) }),
  worldAutoDirect: z.strictObject({
    beats: z.array(directorBeatInputSchema).max(60).optional().describe("AI 导演结构化节拍表（起止时刻、情绪张力、焦点/反应角色、建议景别、动作峰值、核心台词）；省略时自动从当前表演轨道提取"),
    pace: z.number().finite().min(0.4).max(2.5).optional().describe("剪辑节奏倍数（动作快切 0.6，常规 1.0，文戏舒缓 1.6）"),
    minHoldSeconds: z.number().finite().min(0.4).max(10).optional().describe("单镜最短停留秒数"),
    maxHoldSeconds: z.number().finite().min(1).max(20).optional().describe("单镜最长停留秒数"),
    enableReactionShots: z.boolean().optional().describe("是否在长台词/重台词尾声自动插切听者反应镜（默认 true）"),
    enableActionCuts: z.boolean().optional().describe("是否在动作动能高潮区吸附 Cut on Action 切点（默认 true）"),
    duration: z.number().finite().min(2).max(maxFilmSeconds).optional().describe("目标成片总时长（2–60 秒），省略时按表演或镜头总长自动决定"),
  }),
  worldCameras: z.strictObject({
    upsert: z.array(cameraTrackSchema).max(24).optional().describe("完整机位对象：按id新增或整体替换，未列出的机位保持不变"),
    remove: z.array(identifier).max(24).optional().describe("要删除的机位id"),
    folders: z.array(z.strictObject({ id: identifier, name: z.string().trim().min(1).max(40), collapsed: z.boolean().optional(), items: z.array(z.string().min(1).max(200)).max(512) })).max(32).optional().describe("整体替换时间轴分组；items为'camera:<机位id>'或'track:<动线id>'"),
    coverage: z.strictObject({
      subjectIds: z.array(identifier).max(6).optional().describe("主体物体id（须优先选人物）：3到6人=群戏（全景+每人单人近景轮切）；两人=对话戏正反打（双人全景+两个过肩，不越轴）；一个=围绕主体排全景/中景/近景；不给=自动取走动线最长的人或空镜全景"),
      seconds: z.number().finite().min(2).max(maxFilmSeconds).optional().describe("成片精确总时长（2–60秒），用户指定秒数时必填"),
      pace: z.number().finite().min(0.4).max(2.5).optional().describe("剪辑节奏（镜头时长倍数）：打斗追逐快切0.6，常规1，文戏抒情舒缓1.6"),
      script: z.string().trim().min(1).max(6000).optional().describe("对白或旁白：每行“角色：台词”或“【角色】台词”（仅当存在两个及以上说话角色时才排双人/多人正反打；纯“旁白：”或单人独白自动走全景/单主体分镜），括号行是动作说明；“角色 OS/（V.O.）”是画外音，镜头留在听的人；台词写进镜头段note做字幕"),
    }).optional().describe("一键分镜：仅用于需要自动生成多段剪辑镜头的人物表演/剧情/旁白成片（按影视镜头语法排“分镜·”机位）；纯按参考图或文字搭建静态场景、对齐参考构图时请直接用 upsert 建「参考机位 1」并设 syncEditorView:true，不要调用 coverage。先于upsert/remove执行"),
    moves: z.array(z.strictObject({
      cameraId: identifier,
      shotId: identifier,
      ...shotControls,
      move: z.enum(worldCameraMoveChoices).optional().describe("基础运镜或电影运镜原语：push/pull/pushIn/pullReveal/dollyZoom/whipPan/whipPanLeft/whipPanRight/overShoulder/steadicamFollow/craneUp/craneDown/arcOrbitLeft/arcOrbitRight/truckLeft/truckRight/panLeft/panRight/orbitLeft/orbitRight/zoomIn/clear"),
      movePreset: z.enum(cameraMovePresets).optional().describe("显式指定电影运镜原语预设（优先于基础 move）"),
      size: z.enum(shotSizeKinds).optional(),
      angle: z.enum(cameraAngleKinds).optional(),
      composition: cameraCompositionSchema.optional().describe("三分法构图与动态提前量：{offsetX,offsetY,headroom,leadRoom}"),
      damping: z.number().finite().min(0).max(2).optional().describe("临界阻尼弹簧时间常数 0–2s"),
      shake: z.number().finite().min(0).max(1).optional().describe("手持晃动强度 0–1"),
      shakeRate: z.number().finite().min(0.25).max(4).optional().describe("手持晃动频率倍数"),
      shakeStyle: z.enum(cameraShakeStyles).optional().describe("手持抖动风格：breath/walk/impact"),
      easing: z.enum(cameraEasingKinds).optional().describe("电影缓动曲线：smooth/linear/easeIn/easeOut/easeOutExpo/cinematic"),
    }).refine(validShotHeight, heightConflict).refine(item => !!(item.style || item.heightMode || item.heightKeys || item.height !== undefined || item.heightDelta !== undefined || item.move || item.movePreset || item.size || item.angle || item.composition || item.damping !== undefined || item.shake !== undefined || item.shakeRate !== undefined || item.shakeStyle || item.easing), "至少给一个运镜、景别、角度或电影构图/阻尼/手持/缓动参数")).max(64).optional().describe("给已有镜头段套电影运镜/景别/角度/构图/阻尼/手持/缓动：支持基础 move 与电影原语（dollyZoom希区柯克变焦/whipPan甩镜/pushIn慢推/pullReveal拉远揭示/overShoulder过肩三分/steadicamFollow斯坦尼康跟拍/craneUp|craneDown摇臂升降/arcOrbitLeft|arcOrbitRight大弧线环绕），并可叠加 composition 三分法与提前量、damping 临界阻尼、shakeStyle(breath/walk/impact) 与 easing(6种电影缓动)。按 program 的 number 找到 cameraId 和 shotId。先 size 后 angle 再 move/movePreset，最后应用构图与阻尼/手持/缓动覆盖"),
    format: z.enum(["16:9", "2.39:1", "1.85:1", "4:3", "9:16"]).optional().describe("成片画幅：16:9横屏（默认）、2.39:1电影宽银幕、1.85:1遮幅、4:3、9:16竖屏短剧。用户说竖屏、短剧、抖音、宽银幕时设置；先于coverage执行（竖屏分镜的全景会放宽焦段）"),
    syncEditorView: z.boolean().optional().describe("true=将新增/更新的首台参考机位或主视角机位的position/target/focalLength同步写入编辑器初始观察视角draft.view，使生成后第一眼即与参考图构图一致；false=不改draft.view。当场景首次新建机位或创建名为“参考机位”的机位且未显式传false时默认同步"),
  }).refine(value => !!(value.upsert?.length || value.remove?.length || value.folders || value.coverage || value.moves?.length || value.format), "至少提供upsert、remove、folders、coverage、moves或format之一"),
  buildRoomShell: buildRoomShellSchema,
  worldImportAsset: z.strictObject({
    id: identifier.optional(), name: z.string().trim().min(1).max(160), path: z.string().refine(value => workspaceFile(value, /\.glb$/i), "只允许assets/内规范相对GLB路径"),
    bytes: z.number().int().min(20).max(50 * 1024 * 1024).optional(),
    kiln: z.strictObject({
      programId: z.string().uuid(), revisionId: z.string().regex(/^[a-f\d]{64}$/),
      sourcePath: z.string().refine(value => workspaceFile(value, /\.(?:mjs|json)$/i), "Kiln源码必须位于assets/内"),
      glbSha256: z.string().regex(/^[a-f\d]{64}$/),
      deliveryPath: z.string().refine(value => workspaceFile(value, /\.json$/i), "Kiln交付清单必须位于assets/内"),
    }).optional(),
    replaceId: identifier.optional(), position: vector.optional(), rotation: vector.optional(), scale: scale.optional(),
    height: coordinate.optional().describe("模型几何底面的世界Y，单位米；不是离地偏移"),
    gravityEnabled: z.boolean().optional().describe("默认开启垂直重力；关闭后保留悬空或主动埋地"),
  }),
};

export function createHolodeckDraft(options: DraftOptions) {
  const accepted = parseSceneDocument(clone(options.document));
  const original = JSON.stringify(accepted);
  const baseRevision = `world:${crypto.randomUUID()}`;
  const mode = options.mode ?? "scene";
  const lifeGroupId = options.lifeGroupId === undefined ? undefined : identifier.parse(options.lifeGroupId);
  const lifeOnly = !!(options.performanceOnly || lifeGroupId);
  const acceptedLife = getSceneLife(accepted.life);
  const scopedTrack = lifeGroupId ? getPerformanceTracks(acceptedLife, accepted.objects).find(track => track.id === lifeGroupId) : undefined;
  if (lifeOnly && mode !== "scene") throw new Error("演绎须使用场景模式");
  if (lifeGroupId && !scopedTrack) throw new Error("演绎必须引用当前场景已有物体动线");
  const anchor = snapshotSceneAnchor(options.anchor, accepted);
  const selectedId = anchor?.kind === "object" ? anchor.objectId : anchor ? undefined : options.selectedId;
  const selected = accepted.objects.find(object => object.id === selectedId);
  if (lifeOnly && selectedId && !selected) throw new Error("选中的演绎物体已不存在");
  const scopedObjectId = lifeOnly ? scopedTrack?.objectId ?? selected?.id : undefined;
  const scopedObjectTrack = scopedTrack ?? (scopedObjectId ? getPerformanceTracks(acceptedLife, accepted.objects).find(track => track.objectId === scopedObjectId) : undefined);
  const performanceClipId = options.performanceClipId === undefined ? undefined : identifier.parse(options.performanceClipId);
  const scopedObject = accepted.objects.find(object => object.id === scopedObjectTrack?.objectId);
  if (performanceClipId && (!scopedObjectTrack || !scopedObject || !getPerformanceClips(scopedObjectTrack, scopedObject).some(clip => clip.id === performanceClipId))) throw new Error("选中的动画片段不属于当前主体轨道或已不存在，请重新选择");
  const assets = new Map<string, SceneAsset>();
  for (const asset of [...treeBrushAssets, ...options.assets, ...accepted.objects.map(object => object.asset)]) assets.set(asset.id, clone(asset));
  let draft = clone(accepted);
  let sequence = 0;
  let read = false;
  let modelObjectId = selected?.id;
  let proposedRevision = "";
  let observedRevision = "";
  let checkedRevision = "";
  let observedLifeStatus: z.infer<typeof lifeStatusSchema> | undefined;
  let observedPlacement: z.infer<typeof placementReportSchema> | undefined;
  let observedRoutes: z.infer<typeof routeReportSchema> | undefined;
  let lifeReadCache: { revision: string; json: string; inspected: boolean; effectParts: Map<string, Set<string>> } | undefined;
  let lastRehearsedRevision = "";
  // 预演只取决于轨道和物体摆放：只改了机位、镜头段、画幅时沿用上次预演，不再重跑一遍（交付时省一次完整预演）。
  const rehearsalKey = () => JSON.stringify([draft.life?.tracks ?? [], draft.objects.map(object => [object.id, object.position, object.rotation, object.scale, object.asset.id, object.visible, object.height])]);
  let lastRehearsedKey = "";
  const rehearsalCurrent = () => lastRehearsedRevision === revision() || lastRehearsedKey === rehearsalKey();
  let lastRehearsal: z.infer<typeof rehearsalReportSchema> | undefined;
  const revision = () => `${baseRevision}:${sequence}`;
  const originalAssetIds = new Set(assets.keys());
  let catalogLoad: Promise<void> | undefined;
  let catalogWarning = "";
  let catalogVersion = 0;
  let assetReadCache: { revision: string; catalogVersion: number; json: string } | undefined;
  async function loadCatalog(signal?: AbortSignal) {
    if (!options.loadAssets) return;
    catalogLoad ??= options.loadAssets(signal).then(loaded => {
      let changed = false;
      for (const asset of loaded) if (!assets.has(asset.id)) { assets.set(asset.id, clone(asset)); originalAssetIds.add(asset.id); changed = true; }
      if (changed) { catalogVersion++; assetReadCache = undefined; }
    }).catch(error => {
      signal?.throwIfAborted();
      catalogWarning = `素材目录暂不可用，已有素材与 Kiln 建模仍可使用：${error instanceof Error ? error.message : String(error)}`;
    });
    await catalogLoad;
    signal?.throwIfAborted();
  }

  // ACT: 草稿预览按工具合并：一个工具里提交几次（stageShots的画幅、分镜、镜头、改镜）只在工具做完后刷新一次界面，
  // 预演进行中也不刷新——界面同步要载入模型、重建导航，会和预演抢主线程，拖慢整轮。
  let previewDepth = 0, previewPending = false;
  function previewDraft() {
    if (previewDepth) { previewPending = true; return; }
    options.onPreviewDocument?.(clone(draft));
  }
  function invalidate() { proposedRevision = ""; observedRevision = ""; checkedRevision = ""; observedLifeStatus = undefined; observedPlacement = undefined; observedRoutes = undefined; lifeReadCache = undefined; assetReadCache = undefined; }
  function requireRead() { if (!read) throw new Error("请先调用 worldRead，读取接受态、真实 ID 与当前能力"); }
  function requireCurrent(expected: string) { if (revision() !== expected) throw new Error("草稿已发生修改，请重新读取最新修订后操作"); }
  function getChangedPerformanceTrackIds() {
    const previous = new Map(getPerformanceTracks(acceptedLife, accepted.objects).map(track => [track.id, JSON.stringify(track)]));
    return getPerformanceTracks(draft.life, draft.objects).filter(track => track.enabled !== false && JSON.stringify(track) !== previous.get(track.id)).map(track => track.id);
  }
  function getRehearsalSummary() {
    if (!lastRehearsal || !rehearsalCurrent()) return undefined;
    const report = lastRehearsal;
    if (getChangedPerformanceTrackIds().some(id => !report.tracks.some(track => track.trackId === id))) return undefined;
    const blocked = report.tracks.filter(track => track.blocked);
    if (report.error || !report.runtimeVerified || !report.sampledRange.samples) return "已安排动线；预演没能跑起来（" + (report.error ?? report.stopReason) + "），动线没有经过真实验证，可以播放查看。";
    if (blocked.length) return "真实预演存在阻塞：" + blocked.slice(0, 3).map(track => (track.name ?? track.trackId) + "：" + track.blocked).join("；");
    return report.allCompleted ? "预演完成，本次安排的" + report.tracks.length + "个主体均已执行。" : "已安排动线；预演到" + report.sampledRange.to.toFixed(1) + "秒" + (report.stopReason === "wallTimeBudget" ? "（场景大、戏长，预演计算用完预算就停在这里）" : "") + "，" + report.tracks.filter(track => track.completed).length + "/" + report.tracks.length + "个主体完成，后续尚未验证。";
  }
  function requireCurrentRehearsal() {
    if (!lifeOnly || !options.rehearse || JSON.stringify(draft) === original) return;
    const changedIds = getChangedPerformanceTrackIds();
    if (!changedIds.length) return;
    if (!rehearsalCurrent() || !lastRehearsal) throw new Error("最新演绎草稿尚未取得真实预演反馈，未覆盖原动线");
    const report = lastRehearsal;
    if (changedIds.some(id => !report.tracks.some(track => track.trackId === id))) throw new Error("真实预演未覆盖本轮修改且启用的全部轨道，未覆盖原动线");
    // ACT: 预演是校验，不是交付的前提：大村子、几百秒的戏常常在预算内跑不完，预演没跑起来也不该把整轮排好的表演作废；
    // 照常交付，由getRehearsalSummary在交付说明里写明验证到哪、哪里没验证。
    // ACT: 个别人走不通（去处被家具挡住等）不再让整轮作废：照常交付，交付说明里由getRehearsalSummary写明谁被挡住、卡在哪，用户可以直接拖改。
  }

  function validateSnapshot(value: unknown, catalog = assets) {
    const complete = value && typeof value === "object" && !Array.isArray(value) ? {
      ...value,
      ...(!("terrain" in value) && draft.terrain ? { terrain: clone(draft.terrain) } : {}),
      ...(!("cameras" in value) && draft.cameras ? { cameras: clone(draft.cameras) } : {}),
      ...(!("time" in value) && draft.time ? { time: clone(draft.time) } : {}),
      ...(!("weather" in value) && draft.weather ? { weather: clone(draft.weather) } : {}),
      ...(!("atmosphere" in value) && draft.atmosphere ? { atmosphere: clone(draft.atmosphere) } : {}),
      ...(!("display" in value) && draft.display ? { display: clone(draft.display) } : {}),
      ...(!("film" in value) && draft.film ? { film: clone(draft.film) } : {}),
      ...(!("life" in value) && draft.life ? { life: clone(draft.life) } : {}),
    } : value;
    if (complete && typeof complete === "object" && !Array.isArray(complete) && !("objectGroups" in complete) && draft.objectGroups) {
      const ids = new Set("objects" in complete && Array.isArray(complete.objects) ? complete.objects.map(object => object?.id) : []);
      Object.assign(complete, { objectGroups: draft.objectGroups.map(group => ({ ...group, objectIds: group.objectIds.filter(id => ids.has(id)) })) });
    }
    if (complete && typeof complete === "object" && !Array.isArray(complete) && "life" in complete && complete.life && typeof complete.life === "object" && !Array.isArray(complete.life)) {
      const life = { ...complete.life };
      for (const field of ["groups", "scenarios", "tracks"] as const) {
        if (!(field in life) && draft.life?.[field] !== undefined) Object.assign(life, { [field]: clone(draft.life[field]) });
      }
      const scenariosChanged = "scenarios" in life && Array.isArray(life.scenarios) && JSON.stringify(lifeScenarioSchema.array().parse(life.scenarios)) !== JSON.stringify(draft.life?.scenarios);
      const previousGroups = scenariosChanged ? getSceneLife(draft.life).groups : draft.life?.groups;
      if ("groups" in life && Array.isArray(life.groups)) life.groups = life.groups.map(group => {
        if (!group || typeof group !== "object" || !("id" in group) || "scenarioId" in group) return group;
        const previous = previousGroups?.find(item => item.id === group.id);
        return previous?.scenarioId ? { ...group, scenarioId: previous.scenarioId } : group;
      });
      Object.assign(complete, { life });
    }
    const next = parseSceneDocument(complete);
    if (next.time && draft.time) {
      if (next.time.longitude === undefined) next.time.longitude = draft.time.longitude;
      if (next.time.utcOffset === undefined) next.time.utcOffset = draft.time.utcOffset;
    }
    if (next.life?.tracks) validatePerformanceReferences(next.life.tracks, next.objects, next.objectGroups);
    if (next.weather && draft.weather?.lighting) next.weather.lighting = { ...draft.weather.lighting, ...next.weather.lighting };
    if (next.weather && draft.weather?.hour !== undefined && next.weather.hour === undefined && next.weather.timeOfDay === draft.weather.timeOfDay) next.weather.hour = draft.weather.hour;
    if (next.weather && draft.weather) {
      if (next.weather.layers) {
        if (draft.weather.layers) next.weather.layers = { ...draft.weather.layers, ...next.weather.layers };
      } else if (next.weather.condition !== draft.weather.condition) next.weather.layers = { ...getWeatherLayers(draft.weather), clouds: Number(next.weather.condition === "cloudy"), rain: Number(next.weather.condition === "rain"), snow: Number(next.weather.condition === "snow"), fog: Number(next.weather.condition === "fog") };
      else if (draft.weather.layers) next.weather.layers = clone(draft.weather.layers);
      if (next.weather.auroraColor === undefined && draft.weather.auroraColor !== undefined) next.weather.auroraColor = draft.weather.auroraColor;
      if (next.weather.auroraDirection === undefined && draft.weather.auroraDirection !== undefined) next.weather.auroraDirection = draft.weather.auroraDirection;
    }
    for (const group of next.life?.groups ?? []) {
      const previous = draft.life?.groups?.find(item => item.id === group.id);
      if (!previous) continue;
      for (const field of ["role", "intent", "scenarioId"] as const) if (!(field in group) && previous[field] !== undefined) group[field] = previous[field];
      const changedIntent = group.role !== previous.role || group.intent !== previous.intent;
      if (!("plan" in group) && previous.plan && !changedIntent) group.plan = clone(previous.plan);
    }
    if (next.terrain && draft.terrain) {
      if (draft.terrain.surfaceColors && !next.terrain.surfaceColors) next.terrain.surfaceColors = { ...draft.terrain.surfaceColors };
      if (draft.terrain.surfacePaint && !next.terrain.surfacePaint) {
        if (next.terrain.size === draft.terrain.size) next.terrain.surfacePaint = clone(draft.terrain.surfacePaint);
        else resizeTerrainPaint(draft.terrain, next.terrain);
      }
    }
    if (next.terrain && draft.terrain && next.terrain.size === draft.terrain.size && next.terrain.segments === draft.terrain.segments) {
      if (draft.terrain.waterLevels && !next.terrain.waterLevels) next.terrain.waterLevels = [...draft.terrain.waterLevels];
      if (draft.terrain.surfaceBlend && !next.terrain.surfaceBlend) {
        const previous = draft.terrain;
        next.terrain.surfaceBlend = {
          surfaces: previous.surfaceBlend!.surfaces.map((surface, index) => next.terrain!.surfaces[index] === previous.surfaces[index] ? surface : next.terrain!.surfaces[index]!),
          weights: previous.surfaceBlend!.weights.map((weight, index) => next.terrain!.surfaces[index] === previous.surfaces[index] ? weight : 0),
        };
      }
    }
    if (next.terrain && draft.terrain?.waterColors && !next.terrain.waterColors) resizeTerrainWaterColors(draft.terrain, next.terrain);
    if (next.terrain && draft.terrain?.removedTrees && !next.terrain.removedTrees && next.terrain.seed === draft.terrain.seed && next.terrain.size === draft.terrain.size) next.terrain.removedTrees = [...draft.terrain.removedTrees];
    const previousObjects = new Map(draft.objects.map(object => [object.id, object]));
    for (const object of next.objects) {
      const previous = previousObjects.get(object.id);
      if (!object.navigation && previous?.navigation) object.navigation = clone(previous.navigation);
      if (previous) {
        if (object.height === undefined && previous.height !== undefined) object.height = previous.height;
        if (object.gravityEnabled === undefined && previous.gravityEnabled !== undefined) object.gravityEnabled = previous.gravityEnabled;
      }
      const known = catalog.get(object.asset.id);
      if (!known || assetIdentity(known) !== assetIdentity(object.asset)) throw new Error(`资产 ${object.asset.id} 未登记或已被替换，请先使用真实资产库或 worldImportAsset`);
      object.asset = clone(known);
    }
    if (new Set(next.objects.filter(object => object.asset.model && !originalAssetIds.has(object.asset.id) && !isBrushPathAssetId(object.asset.id) && !object.asset.id.startsWith("roomShell")).map(object => object.asset.id)).size > maxCustomModelsPerTurn) throw new Error(`本轮最多使用 ${maxCustomModelsPerTurn} 个不同的基础 JSON 生成模型`);
    return next;
  }

  function validateModelScope(next: SceneDocument) {
    if (mode !== "model") return modelObjectId;
    const { objects: previousObjects, ...previousSettings } = accepted;
    const { objects: nextObjects, ...nextSettings } = next;
    if (JSON.stringify(previousSettings) !== JSON.stringify(nextSettings)) throw new Error("生成模型模式不能修改场景设置，请切换搭建场景模式");
    const previousIds = new Set(previousObjects.map(object => object.id));
    const replacements = new Map(nextObjects.map(object => [object.id, object]));
    const additions = nextObjects.filter(object => !previousIds.has(object.id));
    if (additions.length > (selected ? 0 : 1)) throw new Error("生成模型模式每轮只创建或修改一个模型");
    const target = modelObjectId ?? additions[0]?.id;
    for (const object of previousObjects) {
      const replacement = replacements.get(object.id);
      if (!replacement || object.id !== target && JSON.stringify(object) !== JSON.stringify(replacement)) throw new Error("生成模型模式须保留其他场景物体");
      if (JSON.stringify(object.navigation) !== JSON.stringify(replacement.navigation)) throw new Error("模型修订须保留已有道路或步行路径，不在建模时修改navigation");
    }
    if (target && !replacements.has(target)) throw new Error("本轮模型不可被移除");
    return target;
  }


  function validateLifeScope(next: SceneDocument) {
    if (!lifeOnly) return;
    // ACT: 演绎模块包括动线/片段、机位与镜头段、时间轴分组，以及新增群演/NPC等演员；已有物体、地形、时间、天气等仍不在本轮范围。
    const acceptedIds = new Set(accepted.objects.map(object => object.id));
    const cast = next.objects.filter(object => !acceptedIds.has(object.id));
    const stranger = cast.find(object => !isLifeCastAsset(object.asset));
    if (stranger) throw new Error(`演绎里只能新增人物或动物当演员（群演、NPC默认assetId=person胶囊人，主角用riggedPerson），“${stranger.name}”不是；其他物件请到场景对话里添加`);
    if (cast.length > maxLifeCast) throw new Error(`演绎一轮最多新增${maxLifeCast}个演员，请分批`);
    // 成片画幅（film）和机位、镜头段一样属于演绎与镜头范围：竖屏、宽银幕可以在演绎对话里改。
    const { life: previousLife, cameras: _previousCameras, timeline: _previousTimeline, film: _previousFilm, ...previousScene } = accepted;
    // 胶囊人要做肢体动作时就地换成同名同位置的骨骼人物（导演工具stageAct），只换素材，其余不变也算保留了已有物体。
    const acceptedById = new Map(accepted.objects.map(object => [object.id, object]));
    const comparable = next.objects.filter(object => acceptedIds.has(object.id)).map(object => {
      const before = acceptedById.get(object.id)!;
      const person = /^(person|seatedPerson|kneelingPerson|riggedPerson)$/;
      return person.test(before.asset.shape ?? "") && person.test(object.asset.shape ?? "") && before.asset.shape !== object.asset.shape ? { ...object, asset: before.asset } : object;
    });
    const { life: nextLife, cameras: _nextCameras, timeline: _nextTimeline, film: _nextFilm, ...nextScene } = { ...next, objects: comparable };
    if (JSON.stringify(previousScene) !== JSON.stringify(nextScene)) throw new Error("本轮只安排演绎（动线、片段、机位、镜头段、时间轴和新增的演员），不能修改或删除已有物体、地形、时间、天气等场景设置");
    const { groups: previousGroups, scenarios: previousScenarios, tracks: previousTracks, enabled: previousEnabled, running: previousRunning, ...previousGlobal } = getSceneLife(previousLife);
    const { groups: nextGroups, scenarios: nextScenarios, tracks: nextTracks, enabled: nextEnabled, running: nextRunning, ...nextGlobal } = getSceneLife(nextLife);
    if (JSON.stringify(previousGlobal) !== JSON.stringify(nextGlobal) || previousEnabled && !nextEnabled || previousRunning && !nextRunning) throw new Error("演绎只能按需开启全局运行，不能修改其他全局设置");
    if (JSON.stringify(previousGroups) !== JSON.stringify(nextGroups) || JSON.stringify(previousScenarios) !== JSON.stringify(nextScenarios)) throw new Error("演绎须保留原有历史数据");
  }

  function commit(value: unknown, catalog = assets) {
    const next = validateSnapshot(value, catalog);
    validateLifeScope(next);
    const target = validateModelScope(next);
    if (JSON.stringify(next) === JSON.stringify(draft)) return;
    draft = next;
    modelObjectId = target;
    sequence++;
    invalidate();
    previewDraft();
  }

  function tool<Schema extends z.ZodType>(
    name: string,
    description: string,
    schema: Schema,
    execute: (args: z.output<Schema>, signal?: AbortSignal) => unknown | Promise<unknown>,
    preprocess?: (value: unknown) => unknown,
  ): NodeAiTool {
    return {
      name, description, parameters: z.toJSONSchema(schema, { io: "input" }),
      async execute(value, signal) {
        signal?.throwIfAborted();
        if (jsonBytes(value) > maxSnapshotBytes + 1024) throw new Error("工具参数超过世界提案大小限制");
        previewDepth++;
        try {
          const result = await execute(parseToolArgs(name, schema, preprocess ? preprocess(value) : value), signal);
          signal?.throwIfAborted();
          return result;
        } finally {
          previewDepth--;
          if (!previewDepth && previewPending) { previewPending = false; options.onPreviewDocument?.(clone(draft)); }
        }
      },
    };
  }

  function assetDetails(asset: SceneAsset) {
    const { model, ...details } = asset;
    return { ...clone(details), basicJsonModel: !!model, ...(model ? { parts: model.parts.length } : {}), ...(asset.shape === "riggedPerson" ? { preferredFor: "protagonistOrBodyActions", rig: "riggedPerson", customSkeletalMotion: true } : asset.shape === "person" ? { preferredFor: "defaultNpc", rig: "capsule3", customSkeletalMotion: "hips/spine/chest/neck/head/thighs only, no arms" } : {}) };
  }

  function terrainNeighborhood(center?: { x: number; z: number }) {
    const terrain = draft.terrain;
    if (!center || !terrain) return null;
    const step = terrain.size / terrain.segments;
    const column = Math.round((center.x / terrain.size + 0.5) * terrain.segments);
    const row = Math.round((center.z / terrain.size + 0.5) * terrain.segments);
    const samples = [];
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
      const xIndex = column + dx * 2, zIndex = row + dz * 2;
      if (xIndex < 0 || zIndex < 0 || xIndex > terrain.segments || zIndex > terrain.segments) continue;
      const x = xIndex * step - terrain.size / 2, z = zIndex * step - terrain.size / 2;
      const index = zIndex * (terrain.segments + 1) + xIndex;
      const surface = terrain.surfaces[index]!;
      const blendSurface = terrain.surfaceBlend?.surfaces[index] ?? surface;
      const blendWeight = terrain.surfaceBlend?.weights[index] ?? 0;
      const paint = getTerrainPaintSample(terrain, x, z);
      const waterLevel = getTerrainWaterLevel(terrain, index);
      samples.push({ x, z, ...(paint ? { surfacePaint: { ...paint, baseName: terrainSurfaceOptions[paint.base]!.name, topName: terrainSurfaceOptions[paint.top]!.name } } : {}), height: terrain.heights[index], waterLevel, waterColor: waterLevel === null ? null : terrain.waterColors?.[index] ?? terrainWaterColor, surface, surfaceName: terrainSurfaceOptions[surface]!.name, ...(blendWeight > 0 ? { surfaceBlend: { surface: blendSurface, name: terrainSurfaceOptions[blendSurface]!.name, weight: blendWeight } } : {}) });
    }
    return { spacing: step * 2, radius: step * 6, samples, note: "锚点附近的真实网格采样，可估计坡地、河床和河岸；最终仍需真实视口观察。" };
  }

  function lifeCapabilities() {
    return {
      tools: ["worldEditAnimation", "worldAnimate", "worldPerform", "worldPerformanceRemove", "worldCameras", "worldAutoDirect", "readModelParts", "listAssets", "addAsset", "updateObject", "removeObject", ...(options.rehearse ? ["worldRehearse"] : [])],
      cast: `需要群演、NPC或新角色时用addAsset新增演员：有戏份、对话、近景/特写或互动表演的角色默认用骨骼人物assetId=riggedPerson（已内置平滑融合、防滑步、LookAt视线注视、微呼吸、手臂IK、白模身份色带与39个影视动作预设）；大场面背景群演、路人、NPC默认用轻量胶囊人assetId=person（头、身子、腿三段关节：能寻路走动线、停留、坐、蹲、跪、弯腰、点头、倒地，没有手臂，开销小）；也可用listAssets找场景里已有的人物/动物素材复用。胶囊人走move动线、停留，pose不能用动作库animation，motion只认hips、spine、chest、neck、head和左右大腿（身子、头、腿三段，没有手臂）。position给站位坐标（y写0即可，默认开着重力会自动落到地面），name按身份起（如“挑夫1”）；新增后用worldAnimate为它建轨道。一轮最多${maxLifeCast}个，只能新增人物或动物；updateObject/removeObject只能改本轮新增的演员，不能动已有物体。`,
      cameras: {
        tool: "worldCameras({upsert?,remove?,folders?,coverage?,moves?,format?}) + worldAutoDirect({beats?,pace?,enableReactionShots?,enableActionCuts?,duration?})：架设4~8台分工机位后用worldAutoDirect按电影剪辑语法自动在多机位间切镜成片；coverage一步排好基础分镜，moves支持套用新电影运镜原语与构图阻尼参数。先worldRead life读取cameras、film.program。",
        camera: "{id,name,frame:{position,target,focalLength(12–200毫米),roll?(度)},shots?,track?}；机位无镜头段时用frame监看。单镜全片监看时，普通镜头段外保持首尾画面和跟踪，手拍按全片时间采样；上成片仍只看剪辑区间。",
        shots: "成片时间秒（0=演绎开始）：{id,start,end(≥start+0.2),frame,recording?,height?,heightMode?,style?,path?,keys?,easing?:'smooth'|'linear'|'easeIn'|'easeOut'|'easeOutExpo'|'cinematic',movePreset?:'pushIn'|'pullReveal'|'dollyZoom'|'arcOrbitLeft'|'arcOrbitRight'|'whipPanLeft'|'whipPanRight'|'craneUp'|'craneDown'|'steadicamFollow'|'overShoulder',composition?:{offsetX?,offsetY?,headroom?,leadRoom?},damping?(0–2秒临界阻尼),shake?(0–1手持晃动),shakeRate?(0.25–4),shakeStyle?:'breath'|'walk'|'impact',track?,front?,note?}。同一机位镜头段按时间排列、互不重叠；只有镜头段覆盖的时刻机位才上成片，空档黑场；几台机位重叠时front大的上画。切镜就是相邻时间放不同机位的镜头段。",
        recording: "手拍完整取景数组{time,position,target,focalLength,roll?}，time从成片起点算秒，严格递增，剪辑段移动或变速不改它。不叠加path、keys、跟踪或定高；升降用moves的heightDelta，勿重建采样。",
        height: "height为离地米数，heightMode为target保持目标（默认）或direction保持朝向。moves中用height定高、heightKeys:[{at,height}]替换机高曲线、heightDelta相对升降整轨。style为standard标准、handheld手持或steadicam斯坦尼康。",
        path: "机位轨迹锚点（2–256个）世界坐标{x,y,z}，只管位置；机位沿穿过锚点的平滑曲线走完这段镜头，frame.position应等于第一个锚点。推拉移环绕用锚点表达；离地机高、朝向和焦段的变化写在keys里。",
        keys: "镜头关键点（≤64个，按at排序）{id,at(0–1，这段镜头里的时间进度),focal(12–200毫米),pan,tilt,roll(度，−1440–1440，相对机位看向注视点的原朝向：pan左右转、tilt抬低头、roll绕镜头翻滚),height?(离地米，仅指定机高的点参与机高插值)}。曲线平滑穿过各关键点，焦段按倍率过渡；第一个关键点不在0时，0处取frame的焦段与原朝向，最后一个关键点之后保持不变。roll:360是整圈翻滚、720两圈；tilt超过90到360是翻跟头；pan:360原地转一圈。变焦就是不同关键点给不同focal；希区柯克变焦=path向主体推近的同时，关键点focal按机位到主体距离成比例减小（拉远则增大）。",
        track: "点跟踪{objectId?,point,mode:'aim'|'follow',smooth?(0–3秒),deadzone?(0–30度),limit?(5–180度),stabilize?(0–1防抖)}。有objectId时point是该物体本地坐标（人物头部约{x:0,y:1.6,z:0}），没有时是世界坐标定点。镜头段自己的track优先于机位的track，同一机位不同镜头段可跟不同目标。",
        folders: "{id,name,collapsed?,items:['camera:<机位id>'|'track:<动线id>']}",
      },
      rehearsal: { available: !!options.rehearse, note: "有worldRehearse时，提交片段后用独立真实模型与生产WorldLife预演当前草稿；按实际blocked、手到道具距离与初末位姿修订，再预演。默认90世界秒、最多120秒及12条依赖轨道，0.1秒采样；CPU运行证据不代表画面或完整物理批准。" },
      format: "续改已有片段优先worldEditAnimation({trackId,clips})，clips仅列修改后的已有完整片段，保留其他片段和全部轨道元数据。新建/新增片段/整轨重排才worldAnimate，其clips完整替换原轨数组；每物体一轨且沿用id。worldPerform仅兼容旧points/events。",
      editing: animationEditInstruction,
      execution: "Navcat寻路避障，Yuka执行动线与关键事件；物件效果按世界时间采样真实渲染。各主体独立，可直接编辑片段。",
      limits: { tracks: 240, batch: 12, pointsPerTrack: 64 },
      scope: { focus: "trackId/objectId是用户当前选中的主体，优先围绕它；可按用户要求修改任意主体的动线与片段、机位和时间轴。", trackId: scopedObjectTrack?.id, objectId: scopedObjectId, selectedClipId: performanceClipId, directPassengers: "可续改接受态中已合法直属当前主体的riggedPerson轨，包括取消其附着；新接管的可见人物须直接attach当前主体且仅attach/pose，不递归扩展其他对象" },
      seating: seatedPerformanceInstruction,
      clips: {
        fields: ["id", "name", "start", "sourceDuration", "sourceIn", "sourceOut", "rate", "kind"],
        timing: "无trigger时start为轨道秒；有trigger时start是触发源片段实际开始后的相对延迟，立即随源开始填0，不重复填写全局排期。实际时长=(sourceOut-sourceIn)/rate，入出点只裁切源时间。",
        actorTrigger: "导航人物move/pose不支持trigger；乘坐摆拍人物可使用controller=object的attach及同轨pose，按start同时排期。",
        objectLoop: "controller=object不支持轨道loop=true；坐姿保持使用相应pose源时间；所有动线固定为开放路径，到末点结束，不循环。",
        actorKinds: { move: { points: "至少两个世界坐标[x,y,z]，y为落脚面顶面高度（楼板、平台、踏步，不是楼下地形）", traversal: ["auto", "walk", "crouch", "jump", "climb", "vault"] }, pose: { motion: "真实关节关键帧", animation: "仅使用实际动作库返回的id", action: "兼容基础动作", target: "仅面向目标，不执行目标交互" } },
        objectKinds: { controller: "object", transform: "整个主体相对接受态的position/rotation/scale关键帧；pivot为根局部轴心，不改编辑初态。", attach: "直接附着真实targetId，position/rotation为目标根局部偏移。无bone可将已有骨骼人物摆入真实座椅；bone仅用于附着真实目标骨骼，拾物仍须接触验证。", pose: "controller=object也支持已有riggedPerson的动画库或motion骨骼姿态，可与attach同时播放，控制坐姿和手势。" },
        trigger: "跨物件开门/拾物用真实源片段trigger，start仅为实际开始后的延迟。原地乘坐attach、同轨pose及本体effect直接按start排期，无需trigger。",
        embeddedParts: "常规part变换暂不可播放；爆炸effect可按真实effectParts飞散既有部件。座位位置读取readModelParts，门开合仍需独立物件。",
      },
      followLine: "车辆、机械、道具等大物体的动线给mode:'path'：严格沿points贴地走、不寻路绕行，不会因导航网格在坡上或窄处卡住；人物保持默认导航。",
      parkour: "武侠轻功、跑酷、动作戏的人物轨道给parkour:true（飞檐走壁）：points可直接放在屋顶瓦面、屋脊、墙头、桌面上（y取那个顶面高度）；每段走得通且不绕远就照常走（含屋面上跑），走不通或绕远就沿抛物线飞身（上房、翻屋脊、跨巷、翻墙、跃下），弧顶自动抬高避开屋檐。没写到达时间的段按直线距离/速度计时，parkour默认速度5米/秒。普通人物不要开。",
      traversal: { modes: ["auto", "walk", "crouch", "jump", "climb", "vault"], note: "按真实通路和动作能力执行；没有可站位、门未打开或通路不完整会返回blocked，不能把关键点文字当跳跃/攀爬已实现。" },
      effects: { target: "场景已有物体的controller=object轨道", maxSceneClips: 128, kinds: ["fire", "smoke", "explosion"], format: "kind=effect，effect指定真实效果；沿用id/name/start/sourceDuration/sourceIn/sourceOut/rate。intensity可选0.1..3，offset为物体局部[x,y,z]米。", parts: "explosion的parts可选；需要飞散时先worldRead({section:'life',inspect:true})读取当前objects[].effectParts精确id，最多32个。name只供理解，每个id是实际渲染节点或实例slot，不能用readModelParts的partIndex或名称。省略parts只播放火烟冲击，无需inspect。strength可选0.1..30，为部件初速度米/秒。", timing: "同一物体的火烟爆炸按start排期，可叠加；不能用同轨trigger相互触发。片段裁切、改速、暂停与世界时间定位共用现有时钟。", limits: "这是可回放的效果和已有部件飞散，无真实网格碎裂、火势蔓延或完整刚体破坏。单Mesh没有独立车门/轮胎时须说明不能独立炸飞这些部件，不重造车型，不把剧情文字当效果。" },
      animations: { target: "riggedPerson及包含它的分组", catalog: characterAnimationCatalog, selection: "animation必须是catalog中的精确id，sourceDuration使用对应真实duration，sourceIn/sourceOut裁切源动作；不能猜动作名称或虚构许可。同一pose可同时animation+motion：CC0动作作基底，motion只覆盖触门/拾物等必要关节，未列骨保留库动作，不必重写全身。" },
      skeletalMotion: { target: "riggedPerson及包含它的分组", path: "clips[kind=pose].motion；旧events[].motion兼容", bones: personBoneNames, format: { keyframes: [{ time: 0, rotations: { head: [0, 0, 0] } }, { time: 1, rotations: { head: [-25, 0, 0] } }, { time: 2, rotations: { head: [0, 0, 0] } }], loop: false }, coordinates: "绑定姿态局部XYZ欧拉角度数，每轴-180..180；正面+Z，人物左侧+X，右侧-X；hips正X前俯，约+80..90度为胸朝下趴姿；负X是仰身/仰卧，不能混淆。肘ForeArm负X屈曲，小腿Shin正X屈膝，左右肘膝不要反向掰折。手臂负X向前抬、左臂正Z/右臂负Z向外展开；父hips/spine/chest旋转会连带手足，俯卧撑手需据合成后坐标调整。hipsOffset=[x,y,z]为绑定髋位移米，x/z±1，y -0.75..1。", timing: "2..32帧，首time=0，严格递增，末帧≤300秒；省略关节保持前值，首次遗漏为绑定姿态。seconds省略时按末帧时长。motion.loop仅循环此动作，循环时末帧回到首帧姿势；轨道动线固定为开放路径，到末点结束，不循环。", behavior: "按事件实际时间四元数插值，未指定骨保留基础动作；可以自编动作而不局限预设。不执行脚本，不包含完整物理接触或足部IK。worldAnimate/worldPerform返回motionReviews的实际骨点、胸前朝向和网格最低点，按它校正动作，工具成功不代表动作符合描述。", limits: { framesPerTrack: 256, framesPerScene: 4096 } },
      note: "只控制场景已有物体，不新增、复制或生成角色/门/钥匙。人物姿态、目标物件transform/attach必须分别有真实clips；事件文字本身不会执行交互。局部几何编辑需场景模式readModelParts→updateModelParts，不能在演绎中改初态来绕过阻塞。",
    };
  }

  function lifeState(context?: LifePlanningContext) {
    const life = getSceneLife(draft.life);
    const tracks = getPerformanceTracks(life, draft.objects);
    const { date, hour, speed, paused } = getSceneTime(draft);
    const effectParts = new Map(context?.objects.map(object => [object.objectId, object.effectParts]));
    const lifeCameras = draft.cameras ?? [];
    const lifeShotsDuration = getCamerasDuration(lifeCameras);
    const lifeFilmSeconds = Math.min(maxFilmSeconds, lifeShotsDuration > 0 ? lifeShotsDuration : minFilmSeconds);
    return {
      trackId: scopedObjectTrack?.id, objectId: scopedObjectId, selectedClipId: performanceClipId, anchor, worldTime: { date, hour, speed, paused },
      tracks: tracks.map(({ scenarioId, ...track }) => ({ ...track, clips: getPerformanceClips(track, draft.objects.find(object => object.id === track.objectId)!) })),
      cameras: lifeCameras,
      timeline: draft.timeline ?? {},
      film: { format: draft.film?.format ?? "16:9", seconds: lifeFilmSeconds, fullSeconds: getFullFilmSeconds(draft), program: numberedProgram(lifeCameras, lifeFilmSeconds, draft.objects, getRouteAxes(draft)), note: "成片时间0秒=演绎开始；仅剪辑成片的空档为黑场，单镜素材沿用全片表演时间线；白模预演总时长上限60秒" },
      objects: draft.objects.filter(object => object.visible).map(object => ({ id: object.id, name: object.name, assetId: object.asset.id, shape: object.asset.shape, rig: object.asset.shape === "riggedPerson" ? "riggedPerson" : undefined, at: [object.position.x, object.position.y, object.position.z], rotation: object.rotation, scale: object.scale, kind: object.asset.itemType, editableParts: !!(object.asset.model || object.asset.recipe || object.asset.blueprint), effectParts: effectParts.get(object.id), ...(object.navigation ? { route: object.navigation } : {}) })),
      objectGroups: draft.objectGroups ?? [],
      capabilities: lifeCapabilities(),
      terrain: draft.terrain ? { size: draft.terrain.size, nearby: terrainNeighborhood(anchor?.position ?? selected?.position) } : null,
      note: "位置和旋转为接受态初始值，不保证可站立。导航用move/pose；原地乘坐用已有骨骼人物的controller=object轨道同时attach与pose，不强迫导航进入封闭车体。座位定义由readModelParts读取，effectParts仅inspect:true时取得。route.points为物体局部坐标，每批1至12个体，保留scope外轨道。自定义骨骼采样只在提交时返回，不在普通读取重复计算；写入成功不是运行或视觉验收。",
    };
  }

  function performanceSummary() {
    const { enabled, running } = getSceneLife(draft.life);
    return { enabled, running, tracks: getPerformanceTracks(draft.life, draft.objects).map(({ id, objectId, name, enabled }) => ({ id, objectId, name, enabled })) };
  }

  function reviewPerformanceMotions(tracks: readonly PerformanceTrack[]) {
    const authored: { trackId: string; eventAt?: number; clipId?: string; motion: SkeletalMotion; animation?: string; duration: number; sourceIn?: number; sourceOut?: number; rate?: number; playbackDuration?: number }[] = [];
    for (const track of tracks) {
      if (track.enabled === false) continue;
      if (track.clips) {
        for (const clip of track.clips) if (clip.enabled !== false && clip.kind === "pose" && clip.motion) authored.push({ trackId: track.id, clipId: clip.id, motion: clip.motion, animation: clip.animation, duration: clip.sourceDuration, sourceIn: clip.sourceIn, sourceOut: clip.sourceOut, rate: clip.rate, playbackDuration: getPerformanceClipDuration(clip) });
      } else for (const event of track.events ?? []) if (event.motion) authored.push({ trackId: track.id, eventAt: event.at, motion: event.motion, animation: event.animation, duration: getPerformanceEventDuration(event) });
    }
    return {
      motionReviews: authored.slice(0, 3).map(({ motion, duration, ...details }) => ({ ...details, ...reviewSkeletalMotion(motion, duration, details.animation), ...(details.clipId ? { reviewScope: "完整源动作及局部关节覆盖的同时间采样；sourceIn/sourceOut/rate另示实际播放区间与速率，不代表已裁切片段的运行验收。" } : {}) })),
      ...(authored.length ? { motionReviewCoordinates: "反馈骨点和参考平面均为人物根局部坐标；车内乘坐须另合成人物缩放、attach及目标变换与真实座垫比较，minY/groundPenetrating不表示已经验证座椅、车厢或地形接触。" } : {}),
      ...(authored.length > 3 ? { unreviewedMotions: authored.length - 3 } : {}),
    };
  }

  async function readLifePage(cursor?: string, signal?: AbortSignal, inspect = false) {
    const current = revision();
    if (!lifeReadCache || lifeReadCache.revision !== current || inspect && !lifeReadCache.inspected) {
      signal?.throwIfAborted();
      if (cursor && inspect) throw new Error("真实模型检查须从worldRead({section:'life',inspect:true})首屏开始，不能沿用轻量读取的游标");
      if (inspect && !options.inspect) throw new Error("当前会话没有真实模型检查能力，不能取得爆炸effectParts；乘坐位置可用readModelParts读取已有座椅定义");
      // ACT: 普通读取只序列化草稿；只有显式inspect才等待整场真实模型加载。
      const context = inspect ? await options.inspect!(clone(draft), signal) : undefined;
      requireCurrent(current);
      const payload = lifeState(context);
      requireCurrent(current);
      lifeReadCache = { revision: current, json: JSON.stringify(payload), inspected: inspect, effectParts: new Map(context?.objects.map(object => [object.objectId, new Set(object.effectParts?.map(part => part.id))])) };
    }
    requireCurrent(current);
    return readPage("life", undefined, cursor, lifeReadCache.json, lifeReadCache.inspected ? "lifeInspected" : "life");
  }

  function capabilities() {
    return {
      protocol: "holodeckWauleflowWorldV1", upstreamCommit: "96eb3121e62f15aa7e761d75cbbfa3efcdbafda2",
      coordinates: { unit: "metre", up: "+Y", objectRotation: "XYZ Euler degrees" },
      limits: { snapshotBytes: maxSnapshotBytes, readPageBytes: pageBytes, glbBytes: 50 * 1024 * 1024 },
      supported: ["independent GLB placements", "local authored asset catalog", ...(options.loadAssets ? ["additional asset catalog loader"] : []), "Kiln-authored source revisions", "basic JSON model helper", "editable terrain heightfields", "river surface animation", "forest instances", "world-space model-bottom height", "optional vertical gravity and support collisions", "independent calendar, latitude, world north and time flow", "date-based or manual moon phase with moonlight and stars", "weather intensity and wind", "weather-linked sun direction, light colors, fill and exposure", "13 mixed weather and sky layers with independent weights", "shared wind direction for clouds, precipitation, dust, water and trees", "independent editable performance tracks and key events with Navcat navigation and Yuka execution"],
      placement: { height: "geometry-bottom world Y in metres, not ground-relative; -10000 to 10000", gravityEnabled: "new objects default true; false preserves deliberate floating or buried height", positionY: "model origin; vertical edits must provide height" },
      modelEditing: { tools: ["readModelParts", "updateModelParts"], revision: "真实SHA256 assetRevision+partIndex，局部patch保留其他部件与对象摆放；修改创建新assetId并重新交付GLB。", source: "已有model/recipe/blueprint可解析；Kiln走原源码子修订，纯GLB没有JSON源定义时报告限制，不重建整屋。", scope: "演绎模式只读部件，几何修订需场景模式。" },
      terrainEditing: { tools: ["readTerrain", "editTerrain"], ...readTerrain(draft, {}), behavior: "direct area/path editing through the editor's actual terrain algorithm; cloned atomic batch, preserve untouched heights/water/blends/deleted trees; no mouse simulation or full heightfield transcription" },
      objectBrushes: { tools: ["buildRoomShell", "useSetTemplate", "replaceAsset", "scatterAssets", "createBrushPath", "layoutStreet", "arrangeAssets", "placeCrowd"], ...getObjectBrushCapabilities(), skill: "详细布景、街道与套景规程请调用 worldSkill({names:['sceneBuild']})", behavior: "real independent placements using catalog IDs; buildRoomShell creates architectural room shells with real door/window cutouts, platforms and columns; native brush trees available without opening a panel; walls and paving share the manual brush generator" },
      time: { tool: "setTime", configuration: getSceneTime(draft), date: "real YYYY-MM-DD calendar date, years 1900 to 2200", hour: [0, 24], latitude: [-89, 89], longitude: [-180, 180], utcOffset: [-12, 14], northOffset: [0, 360], speed: [1, 3600], paused: "boolean", moonPhase: "0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter; null restores date-based automatic phase", moonIntensity: [0, 2], starIntensity: [0, 2], behavior: "partial fields merge into independent SceneDocument.time; weather edits never reset the clock. SunCalc 2 calculates real-date apparent sun/moon positions and automatic phase; utcOffset is fixed, no automatic DST during playback. Manual phase is an artistic orbit override." },
      weather: { tool: "setWeather", conditions: ["clear", "cloudy", "rain", "snow", "fog"], legacyTimesOfDay: ["day", "sunset", "night"], legacyHour: [0, 24], intensity: [0, 1], wind: [0, 1], windDirection: [0, 360], auroraColor: "#rrggbb", auroraDirection: [0, 360], lighting: { sunIntensity: [0, 10], sunAzimuth: [0, 360], sunElevation: [0, 90], sunColor: "#rrggbb", ambientIntensity: [0, 3], ambientColor: "#rrggbb", skyIntensity: [0, 5], exposure: [0.1, 3], weatherInfluence: [0, 1], directionConvention: "source bearing: 0 east +X, 90 south +Z, 180 west -X, 270 north -Z; elevation above horizon", behavior: "partial fields merge; omitted fields follow world time. Combined weather modulates final light with weatherInfluence (default 1, 0 preserves manual light)" }, windDirectionConvention: "degrees blowing towards: 0 east +X, 90 south +Z, 180 west -X, 270 north -Z", layers: Object.fromEntries(weatherLayerKeys.map(key => [key, [0, 1]])), mixing: "layers is a partial patch: omitted weights are preserved, explicit 0 clears one layer; intensity multiplies every layer. Providing only condition changes the legacy clouds/rain/snow/fog weights but preserves the nine additional layers. Clear all 13 weights explicitly for a clear sky without residual phenomena. Legacy hour/timeOfDay edits migrate into independent time; other weather edits preserve the clock.", defaults: { condition: "clear", timeOfDay: "day", intensity: 0.6, wind: 0.25, windDirection: 45 } },
      life: lifeCapabilities(),
      unsupported: ["fluid simulation", "full rigid body dynamics", "object-to-object mesh collision", "character possession", "mood board", "cove"],
      proposal: "worldPropose stages a private snapshot against baseRevision. snapshotBytes applies to a document sent through the tool. For larger scenes use local edit tools and submit useCurrentDraft=true. Finish with worldObserve and then worldCheck on the same proposal (the in-app agent calls worldSubmit, which does all three in one call); the host commits after the Agent turn succeeds.",
      observation: "worldObserve waits for actual viewport loading and returns current rendered pixels. A missing/failed observation is not verification. worldCheck is advisory, not visual approval.",
      assets: "Use known catalog IDs. Render and review the exact Kiln programRef before exporting its cached artifact. Register the exported assets/ GLB only through worldImportAsset. Preserve kiln.programId/revisionId/sourcePath/glbSha256/deliveryPath: the immutable delivery manifest binds the source revision hash to the actual GLB hash and path. Recompiling identical source is not proof of identical artifact bytes.",
    };
  }

  function readPage(section: typeof sections[number], payload: unknown, cursor?: string, serializedJson?: string, cursorSection: string = section) {
    const current = revision();
    let offset = 0;
    if (cursor) {
      const parts = cursor.split("|");
      if (parts.length !== 3 || parts[0] !== current || parts[1] !== cursorSection || !/^\d+$/.test(parts[2]!)) throw new Error("分页游标不属于当前草稿、分区或检查模式，请从首屏重新读取");
      offset = Number(parts[2]);
    }
    const json = serializedJson ?? JSON.stringify(payload);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > json.length) throw new Error("分页游标无效");
    const header = { baseRevision, revision: current, section };
    if (!cursor && json.length <= pageBytes) {
      const data = serializedJson === undefined ? payload : JSON.parse(json);
      if (jsonBytes({ ...header, data, next: null }) <= pageBytes) return { ...header, data: serializedJson === undefined ? clone(data) : data, next: null };
    }
    const fragment = (end: number) => ({ ...header, encoding: "jsonFragment", jsonFragment: json.slice(offset, end), offset, totalCharacters: json.length, next: end < json.length ? `${current}|${cursorSection}|${end}` : null });
    let low = offset + 1;
    let high = Math.min(json.length, offset + pageBytes);
    let end = offset;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      if (jsonBytes(fragment(middle)) <= pageBytes) { end = middle; low = middle + 1; } else high = middle - 1;
    }
    if (end < json.length && end > offset && /[\uD800-\uDBFF]/.test(json[end - 1]!)) end--;
    if (end === offset && offset < json.length) throw new Error("无法在页面预算内返回世界记录");
    return fragment(end);
  }

  const worldReadSchema = lifeOnly ? holodeckSchemas.worldRead.extend({ section: z.enum(["life"]).default("life") }) : holodeckSchemas.worldRead;
  const worldRead = tool("worldRead", lifeOnly ? "先读取life的真实物体ID/位置、当前主体轨道和其他主体摘要，默认不加载模型。仅需爆炸真实部件时加inspect:true；乘坐位置用readModelParts读取目标真实座垫及contentTransform。每页24KiB，有next才继续；检查模式升级须从首屏读取。" : "Holodeck接受态/私有提案读取协议。编辑前先读overview，selection返回真实选择与anchor，scene为SceneDocument。life默认只读文档主体、轨道和能力，不加载整场模型；仅需爆炸effectParts时加inspect:true。assets只返回真实目录元数据，款式与状态用listAssetVariants。每页24KiB，next作为同一section的cursor继续，jsonFragment按offset拼接。修改草稿或升级检查模式后旧游标失效。", worldReadSchema, async ({ section, cursor, inspect }, signal) => {
    if (inspect && section !== "life") throw new Error("inspect仅用于worldRead的life分区");
    if (section === "life") {
      const result = await readLifePage(cursor, signal, inspect);
      read = true;
      return { ...result, ...(catalogWarning ? { catalogWarning } : {}) };
    }
    if (section === "assets") {
      await loadCatalog(signal);
      const current = revision();
      // ACT: 大目录每个修订只序列化一次，仅保留当前修订的元数据 JSON，不还原模型。
      if (!assetReadCache || assetReadCache.revision !== current || assetReadCache.catalogVersion !== catalogVersion) {
        assetReadCache = { revision: current, catalogVersion, json: JSON.stringify([...assets.values()].filter(asset => !isCatalogDerivative(asset)).map(assetDetails)) };
      }
      const result = readPage(section, undefined, cursor, assetReadCache.json);
      read = true;
      return { ...result, ...(catalogWarning ? { catalogWarning } : {}) };
    }
    const selectedObject = draft.objects.find(object => object.id === (modelObjectId ?? selected?.id));
    const selection = {
      selectedId: selectedObject?.id ?? null,
      anchor: anchor && (anchor.kind === "point" || draft.objects.some(object => object.id === anchor.objectId)) ? clone(anchor) : null,
      selected: selectedObject ? { ...clone(selectedObject), asset: assetDetails(selectedObject.asset) } : null,
      localTerrain: terrainNeighborhood(anchor?.position ?? selectedObject?.position),
    };
    const sceneRead = section === "scene" && draft.terrain?.surfacePaint ? { ...draft, terrain: { ...draft.terrain, surfacePaint: undefined } } : draft;
    const payload = section === "selection" ? selection : section === "scene" ? sceneRead : section === "objects" ? draft.objects : section === "capabilities" ? capabilities() : {
      acceptedBaseRevision: baseRevision, proposed: proposedRevision === revision(), objects: draft.objects.length,
      view: clone(draft.view),
      terrain: summarizeSceneTerrain(draft.terrain),
      weather: draft.weather ? clone(draft.weather) : null,
      time: getSceneTime(draft),
      life: performanceSummary(),
      ...selection,
      defaultNpcAsset: assets.has("person") ? assetDetails(assets.get("person")!) : null,
      protagonistAsset: assets.has("riggedPerson") ? assetDetails(assets.get("riggedPerson")!) : null,
      objectIndex: draft.objects.map(object => ({ id: object.id, name: object.name, assetId: object.asset.id, shape: object.asset.shape, rig: object.asset.shape === "riggedPerson" ? "riggedPerson" : undefined })),
      cameras: (draft.cameras ?? []).map(camera => ({ id: camera.id, name: camera.name, enabled: camera.enabled !== false, shots: camera.shots?.length ?? 0 })),
      availableSkills: directorSkillCatalog.map(({ name, title }) => ({ name, title })),
      capabilitiesSummary: {
        coordinates: { unit: "metre", up: "+Y", objectRotation: "XYZ Euler degrees" },
        limits: { snapshotBytes: maxSnapshotBytes, maxCustomModelsPerTurn, maxFilmSeconds },
        note: "完整能力元数据按需调用 worldRead({section:'capabilities'})，表演与机位详情调用 worldRead({section:'life'})，各领域专业规程按需调用 worldSkill({names:[...]})。",
      },
    };
    const result = readPage(section, payload, cursor);
    read = true;
    return { ...result, ...(catalogWarning ? { catalogWarning } : {}) };
  });

  function commitPerformance(life: ReturnType<typeof getSceneLife>) {
    const next = { ...draft, life: sceneLifeSchema.parse(life) };
    validatePerformanceReferences(next.life.tracks ?? [], next.objects, next.objectGroups);
    validateLifeScope(next);
    if (JSON.stringify(next.life) === JSON.stringify(draft.life)) return;
    draft = next;
    sequence++;
    invalidate();
    previewDraft();
  }
  function applyPerformanceTracks(updates: PerformanceTrack[]) {
    requireRead();
    const life = getSceneLife(draft.life);
    const tracks = getPerformanceTracks(life, draft.objects);
    if (new Set(updates.map(track => track.id)).size !== updates.length) throw new Error("本批个体ID不能重复");
    const cleanedUpdates: PerformanceTrack[] = [];
    for (const update of updates) {
      const { startAt: _ignoredStartAt, ...cleanUpdate } = update;
      const index = tracks.findIndex(track => track.id === cleanUpdate.id);
      const existing = tracks[index];
      const previous = existing?.objectId === cleanUpdate.objectId ? existing : undefined;
      const acceptedTrack = getPerformanceTracks(acceptedLife, accepted.objects).find(track => track.id === cleanUpdate.id && track.objectId === cleanUpdate.objectId);
      const targetObject = draft.objects.find(item => item.id === cleanUpdate.objectId);
      if (cleanUpdate.enabled !== false && targetObject) {
        const trackEnd = getPerformanceClips(cleanUpdate, targetObject)
          .filter(clip => clip.enabled !== false && !clip.trigger)
          .reduce((end, clip) => Math.max(end, clip.start + getPerformanceClipDuration(clip)), 0);
        if (trackEnd > maxFilmSeconds + 0.05) {
          throw new Error(`白模预演总时长最长限制为 ${maxFilmSeconds} 秒，轨道“${cleanUpdate.name ?? cleanUpdate.id}”结束于 ${trackEnd.toFixed(1)} 秒，请将动作控制在 0–${maxFilmSeconds} 秒内`);
        }
      }
      for (const clip of cleanUpdate.enabled === false ? [] : cleanUpdate.clips ?? []) if (clip.enabled !== false && clip.kind === "effect" && clip.parts?.length) {
        const retainedParts = [previous, acceptedTrack].some(track => track?.clips?.some(value => value.id === clip.id && value.kind === "effect" && value.effect === "explosion" && JSON.stringify(value.parts) === JSON.stringify(clip.parts)));
        if (retainedParts) continue;
        const parts = lifeReadCache?.revision === revision() ? lifeReadCache.effectParts.get(cleanUpdate.objectId) : undefined;
        if (!parts || clip.parts.some(part => !parts.has(part))) throw new Error("爆炸部件须先调用worldRead({section:'life',inspect:true})读取当前effectParts精确id；模型未载入或部件已变更时不能凭名称猜测：" + cleanUpdate.objectId);
      }
      for (const event of cleanUpdate.enabled === false ? [] : cleanUpdate.events ?? []) if (event.animation) {
        const animation = getCharacterAnimation(event.animation);
        if (!animation) throw new Error("动作库中不存在该animation，请先worldRead life读取真实id：" + event.animation);
        if ((event.sourceIn ?? 0) >= animation.duration || (event.sourceOut ?? animation.duration) > animation.duration + 0.001) throw new Error(`动作${animation.id}的真实源时长为${animation.duration}秒，请修正裁切区间`);
      }
      for (const clip of cleanUpdate.enabled === false ? [] : cleanUpdate.clips ?? []) if (clip.enabled !== false && clip.kind === "pose" && clip.animation) {
        const animation = getCharacterAnimation(clip.animation);
        if (!animation) throw new Error("动作库中不存在该animation，请先worldRead life读取真实id：" + clip.animation);
        if (Math.abs(clip.sourceDuration - animation.duration) > 0.001) throw new Error(`动作${animation.id}的真实sourceDuration为${animation.duration}秒，不能用虚构源时长代替裁切或改速`);
      }
      if (!existing && life.tracks?.some(track => track.id === cleanUpdate.id)) throw new Error("此ID属于历史演绎记录，请使用新的动线ID");
      const next = { ...cleanUpdate, ...(existing?.scenarioId ? { scenarioId: existing.scenarioId } : {}) };
      cleanedUpdates.push(next);
      if (index < 0) tracks.push(next); else tracks[index] = next;
    }
    const review = reviewPerformanceMotions(cleanedUpdates);
    commitPerformance({ ...life, enabled: true, running: true, tracks: mergePerformanceTracks(life, tracks, draft.objects) });
    return { previewed: cleanedUpdates.map(track => track.id), total: tracks.length, runtimeVerified: false, effectClips: cleanedUpdates.flatMap(track => (track.clips ?? []).filter(clip => clip.kind === "effect").map(clip => ({ trackId: track.id, clipId: clip.id, effect: clip.effect, parts: clip.parts?.length ?? 0 }))), ...review };
  }
  const worldEditAnimation = tool("worldEditAnimation", "续改已有动画片段。先worldRead life读取当前trackId、selectedClipId和clips；clips仅列要修改的已有完整片段，每项id须精确匹配该轨当前clip.id，不重复、不新增。保留所有未提交片段、轨道controller/startAt/scenarioId/points及其他元数据，复用worldAnimate的公共类型、作用域和运行校验。需新增片段或整轨重排才用worldAnimate；此工具不改变轨道绑定或controller。校验后预览，runtimeVerified=false仍需真实预演。", holodeckSchemas.worldEditAnimation, ({ trackId, clips }) => {
    requireRead();
    const track = getPerformanceTracks(draft.life, draft.objects).find(value => value.id === trackId);
    const object = draft.objects.find(value => value.id === track?.objectId);
    if (!track || !object) throw new Error("待修改的动画轨道不存在，请先worldRead life读取当前trackId");
    const currentClips = getPerformanceClips(track, object);
    if (clips.some(clip => !currentClips.some(value => value.id === clip.id))) throw new Error("只能修改当前轨道已有的精确clip.id；新增片段请用worldAnimate并提供需保留的完整轨道");
    const replacements = new Map(clips.map(clip => [clip.id, clip]));
    const result = applyPerformanceTracks([{ ...track, clips: currentClips.map(clip => replacements.get(clip.id) ?? clip) }]);
    return { ...result, editedClipIds: clips.map(clip => clip.id) };
  });
  const worldPerform = tool("worldPerform", "兼容已有points/events动线。每批1至12条，真实objectId，points为世界坐标[x,y,z]，events可含motion。修改同id完整动线，保留其余物体；text仅是标签、target仅面向目标，不会执行开门/拿物。新编排优先worldAnimate使用独立move/pose/transform/attach/effect片段。统一按成片0–60秒相对起点排期，segmentSeconds控制分段秒数。校验后预览，返回motionReviews但不代表运行或视觉验收通过。", holodeckSchemas.worldPerform, ({ tracks }) => applyPerformanceTracks(tracks));
  const worldSkill = tool("worldSkill", "按需加载白模预演分模块专业技能（参考图建景 referenceImage、搭景布景 sceneBuild、Kiln/复合建模 modeling、地形水体时间天气光照 terrainEnv、放相机构图运镜 camera、演员调度表演 acting、导演多机位自动剪辑 directing）。可一次并行传入多个技能名，并与 worldRead / kilnPrepare 同轮并发；严禁加载与当前用户任务无关的技能。", holodeckSchemas.worldSkill, ({ names }) => readDirectorSkills(names));
  const worldAnimate = tool("worldAnimate", "编排已有主体的完整动画轨道（每对象一轨沿用 id，每批 1~12 条；详细规程见 worldSkill({names:['acting']})）。导航人物用 move/pose，乘车摆拍用 controller='object' 同轨 attach+pose，独立物件用 transform/attach/effect（火烟爆炸飞散 parts 先 worldRead({section:'life',inspect:true})）。校验后预览，runtimeVerified=false 不是运行或视觉通过。", holodeckSchemas.worldAnimate, ({ tracks: updates }) => {
    const tracks = updates.map(update => {
      const object = draft.objects.find(object => object.id === update.objectId);
      if (!object) throw new Error("动画主体不是场景已有物体：" + update.objectId);
      return performanceToolTrackSchema.parse({ ...update, points: update.points ?? [[object.position.x, object.position.y, object.position.z]] });
    });
    return applyPerformanceTracks(tracks);
  });
  const worldRehearse = options.rehearse ? tool("worldRehearse", "使用当前私有草稿、独立真实模型及生产WorldLife实际预演，读取每主体completed/blocked、首末位置旋转、人物手骨和道具接触距离。可选trackIds自动包含交互依赖闭包；一次超过60轨时自动分批预演再合并结果（不同批的人互不避让）；maxSeconds最多62（覆盖60秒白模预演上限），0.1秒采样。不改变场景初态或磁盘，不返回截图，visuallyApproved=false。worldAnimate后调用，按实际阻塞和手距修改站位/动作/触发偏移再预演；不能降低接触容差、移动道具初态或以附着后的距离冒充拾取前接触。", holodeckSchemas.worldRehearse, async (params, signal) => {
    requireRead();
    const current = revision();
    const scoped = scopedObjectId ? getPerformanceTracks(draft.life, draft.objects).find(track => track.objectId === scopedObjectId) : undefined;
    const changedIds = getChangedPerformanceTrackIds();
    const defaultIds = changedIds.length ? changedIds : scoped ? [scoped.id] : undefined;
    // ACT: 群演多时按maxRehearsalTracks分批预演并合并报告，交付检查仍覆盖本轮全部修改的轨道。
    const snapshot = clone(validateSnapshot(draft));
    const requested = params.trackIds ?? defaultIds ?? getPerformanceTracks(draft.life, draft.objects, draft.objectGroups).filter(track => track.enabled !== false && draft.objects.some(object => object.id === track.objectId && object.visible)).map(track => track.id);
    const batches: string[][] = [];
    for (let index = 0; index < requested.length; index += maxRehearsalTracks) batches.push(requested.slice(index, index + maxRehearsalTracks));
    const reports: unknown[] = [];
    for (const batch of batches) {
      reports.push(await options.rehearse!(snapshot, { ...params, trackIds: batch }, signal));
      signal?.throwIfAborted();
    }
    const report = reports.length === 1 ? reports[0] : mergeRehearsalReports(reports);
    signal?.throwIfAborted();
    requireCurrent(current);
    lastRehearsal = rehearsalReportSchema.parse(report);
    lastRehearsedRevision = current;
    lastRehearsedKey = rehearsalKey();
    return { revision: current, report };
  }) : undefined;
  const worldPerformanceRemove = tool("worldPerformanceRemove", "移除演绎中的动线（不删除场景物体）：ids一次传多个，可以是真实个体ID或舞台简报里的人名。", holodeckSchemas.worldPerformanceRemove, ({ ids }) => {
    // 舞台简报只给人名：快速通道不用先读ID，名字和ID都认；找不到的报回去，不让整批作废。
    read = true;
    const life = getSceneLife(draft.life);
    const tracks = getPerformanceTracks(life, draft.objects);
    const labels = stageLabels(draft);
    const removing = new Set<string>(), missing: string[] = [];
    for (const ref of ids) {
      const objectId = resolveStageRef(draft, ref, { kind: "actor", labels })?.id;
      const matched = tracks.filter(track => track.id === ref || track.objectId === ref || (!!objectId && track.objectId === objectId));
      for (const track of matched) removing.add(track.id);
      if (!matched.length) missing.push(ref);
    }
    if (!removing.size) throw new Error(`这些人没有动线可移除：${missing.slice(0, 8).join("、")}`);
    commitPerformance({ ...life, tracks: mergePerformanceTracks(life, tracks.filter(track => !removing.has(track.id)), draft.objects) });
    return { removed: [...removing], ...(missing.length ? { notFound: missing } : {}) };
  });

  // ACT: 机位与镜头段：按id整体新增/替换或删除机位，附带时间轴分组；草稿里实时预览，宿主统一校验。
  function coverageView(document: SceneDocument) {
    const { view } = document;
    return { position: { ...view.position }, target: { ...view.target }, focalLength: getCameraFocalLength(view.fov ?? 50, filmFormats[document.film?.format ?? "16:9"]) };
  }
  function planCameras(draft: SceneDocument, { upsert, remove, folders, coverage, moves, format, syncEditorView }: z.output<typeof holodeckSchemas.worldCameras>) {
    const hadCameras = (draft.cameras ?? []).length > 0;
    let cameras = [...(draft.cameras ?? [])];
    const film = format ? { ...draft.film, format } : draft.film;
    let staged: ReturnType<typeof applySceneCoverage>["staged"];
    let castObjects: SceneObject[] | undefined, castNames: string[] = [];
    if (coverage) {
      const view = draft.view;
      // 仅首次起稿可按剧本选角和排走位。已有轨道（包括静态姿势）时，补拍不能借分镜增人或写入表演。
      const script = coverage.script && !getPerformanceTracks(draft.life, draft.objects, draft.objectGroups).length ? coverage.script : undefined;
      let subjectIds = coverage.subjectIds;
      const rigged = assets.get("riggedPerson");
      if (script && !subjectIds?.length && rigged) {
        const cast = castSpeakers({ ...draft, cameras }, script, { x: view.target.x, z: view.target.z }, rigged);
        if (cast) { castObjects = cast.document.objects; subjectIds = cast.ids; castNames = cast.created; }
      }
      const base = { ...draft, cameras, ...(film ? { film } : {}), ...(castObjects ? { objects: castObjects } : {}) };
      const result = applySceneCoverage(base, { view: coverageView(base), subjectIds, duration: coverage.seconds, script, pace: coverage.pace, createId: () => crypto.randomUUID() });
      cameras = result.cameras;
      staged = result.staged;
    }
    for (const id of remove ?? []) {
      if (!cameras.some(camera => camera.id === id)) throw new Error("要删除的机位不存在：" + id);
      cameras = cameras.filter(camera => camera.id !== id);
    }
    for (const camera of upsert ?? []) {
      for (const shot of camera.shots ?? []) {
        if (shot.end > maxFilmSeconds + 0.05) {
          throw new Error(`白模预演总时长最长限制为 ${maxFilmSeconds} 秒，机位“${camera.name}”存在结束于 ${shot.end.toFixed(1)} 秒的镜头段，请将镜头控制在 0–${maxFilmSeconds} 秒内`);
        }
      }
      const index = cameras.findIndex(item => item.id === camera.id);
      if (index < 0) cameras.push(camera); else cameras[index] = camera;
    }
    for (const item of moves ?? []) {
      const index = cameras.findIndex(camera => camera.id === item.cameraId);
      const camera = cameras[index];
      const shot = camera?.shots?.find(entry => entry.id === item.shotId);
      if (!camera || !shot) throw new Error(`镜头段不存在：${item.cameraId}/${item.shotId}，先worldRead life看film.program`);
      const subject = (castObjects ?? draft.objects).find(object => object.id === (shot.track ?? camera.track)?.objectId);
      const height = subject ? (measureAssetFootprint(subject.asset)?.height ?? 1.75) * subject.scale.y : 1.75;
      cameras[index] = updateCameraTake(camera, item.shotId, take => {
        const sized = item.size ? applyTakeSize(take, item.size, height) : take;
        const angled = item.angle ? applyTakeAngle(sized, item.angle) : sized;
        const move = item.movePreset ?? (item.move === "whipPan" ? "whipPanRight" : item.move);
        const next = applyShotControls(angled, item, move, () => crypto.randomUUID(), camera.track);
        return applyShotCinematicOverrides(next, item);
      });
    }
    if (cameras.length > 24) throw new Error("机位最多24个");
    const objectIds = new Set((castObjects ?? draft.objects).map(object => object.id));
    for (const camera of cameras) for (const track of [camera.track, ...(camera.shots ?? []).map(shot => shot.track)]) {
      if (track?.objectId && !objectIds.has(track.objectId)) throw new Error(`机位“${camera.name}”跟踪的物体不存在：${track.objectId}`);
    }
    // 同步参考机位/首台机位到编辑器初始视角 draft.view，保证生成结束第一眼构图与参考图一致。
    const syncTarget = upsert?.length
      ? (upsert.find(camera => /参考机位|主视角/.test(camera.name)) ?? upsert[0])
      : undefined;
    const shouldSyncView = !!syncTarget && (syncEditorView === true || (syncEditorView !== false && (!hadCameras || /参考机位/.test(syncTarget.name))));
    let nextView: SceneDocument["view"] | undefined;
    if (shouldSyncView && syncTarget) {
      const activeFormat = film?.format ?? "16:9";
      const aspect = filmFormats[activeFormat] ?? 16 / 9;
      const fov = Math.round(Math.min(120, Math.max(10, getCameraFov(syncTarget.frame.focalLength, aspect))) * 100) / 100;
      nextView = { position: clone(syncTarget.frame.position), target: clone(syncTarget.frame.target), fov };
    }
    const timeline = folders ? (folders.length ? { ...draft.timeline, folders } : undefined) : staged?.timeline ?? draft.timeline;
    const { timeline: _timeline, cameras: _cameras, ...rest } = draft;
    const document: SceneDocument = { ...rest, ...(nextView ? { view: nextView } : {}), ...(castObjects ? { objects: castObjects } : {}), ...(staged?.life ? { life: staged.life } : {}), ...(film ? { film } : {}), ...(cameras.length ? { cameras } : {}), ...(timeline ? { timeline } : {}) };
    return { document, cameras, nextView, castNames };
  }

  const worldCameras = tool("worldCameras", "新增、整体替换或删除机位（含精确frame:{position,target,focalLength,roll}、镜头段shots、轨迹锚点、镜头关键点、跟踪、手拍录制、成片优先级）。局部修改用moves，支持height定高、heightDelta整轨相对升降、heightKeys机高曲线、heightMode、style摄影风格；手拍升降只用heightDelta。可设画幅format并可选syncEditorView将参考机位同步为编辑器初始视角draft.view。用户要“分镜/拍成片/给这场戏排镜头/正反打”时优先用coverage一步排好；按参考图反推精准机位、焦段和构图时直接用upsert创建“参考机位 1”并设syncEditorView:true。用户说“第N镜”指成片program里number=N的那段（和界面时间轴成片行、导出的镜头表同一套镜号），按它的cameraId和shotId修改。先worldRead读取现状；upsert给完整机位对象，未列出的机位保持不变。", holodeckSchemas.worldCameras, args => {
    requireRead();
    const { document, cameras, nextView, castNames } = planCameras(draft, args);
    commit(document);
    const shotsDuration = getCamerasDuration(cameras);
    const seconds = Math.min(maxFilmSeconds, shotsDuration > 0 ? shotsDuration : minFilmSeconds);
    return { revision: revision(), cameras: cameras.map(camera => ({ id: camera.id, name: camera.name, shots: (camera.shots ?? []).map(shot => ({ id: shot.id, start: shot.start, end: shot.end, path: shot.path?.length ?? 0, track: shot.track?.objectId ?? (shot.track ? "point" : undefined) })) })), program: numberedProgram(cameras, seconds, draft.objects, getRouteAxes(draft)), ...(nextView ? { viewSynced: true, view: nextView } : {}), applied: false, ...(castNames.length ? { castCreated: castNames, castNote: "按剧本新建了这些骨骼人物并站好位，需要调整站位用updateObject" } : {}) };
  }, normalizeWorldCamerasArgs);

  // ---------- 导演工具：弱模型也能用的演绎与镜头“技能” ----------
  async function readStageGeometry(signal?: AbortSignal) {
    const current = revision();
    const geometry = await options.stageGeometry?.(draft, signal);
    signal?.throwIfAborted();
    requireCurrent(current);
    return geometry;
  }
  function describeProgram(rows: ReturnType<typeof numberedProgram>, geometry?: StageGeometry) {
    const brief = describeStage(draft, rows, geometry);
    brief.shots = brief.shots.map((line, index) => rows[index]?.controls ? `${line} · ${rows[index]!.controls}` : line);
    return brief;
  }
  async function stageBrief(signal?: AbortSignal) {
    const geometry = await readStageGeometry(signal);
    return describeProgram(programRows(), geometry);
  }
  function programRows(document = draft) {
    const cameras = document.cameras ?? [];
    const shotsDuration = getCamerasDuration(cameras);
    const seconds = Math.min(maxFilmSeconds, shotsDuration > 0 ? shotsDuration : minFilmSeconds);
    return cameras.length ? numberedProgram(cameras, seconds, document.objects, getRouteAxes(document), (id, time) => stagePoseAt(document, id, time)?.at) : [];
  }
  const pick = (item: Record<string, unknown>, ...keys: string[]) => { for (const key of keys) if (item[key] !== undefined && item[key] !== null && item[key] !== "") return item[key]; return undefined; };
  const text = (value: unknown) => typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
  const number = (value: unknown) => { const result = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN; return Number.isFinite(result) ? result : undefined; };
  function normalizeStageAction(item: Record<string, unknown>): StageActInput["actions"][number] {
    const to = pick(item, "to", "target", "place", "where", "destination", "toward", "towards", "object");
    return {
      who: text(pick(item, "who", "name", "actor", "character", "role", "subject")) ?? "",
      do: text(pick(item, "do", "action", "verb", "act", "type", "motion")) ?? "",
      ...(Array.isArray(to) ? { to: to.map(Number) } : text(to) ? { to: text(to)! } : {}),
      ...(number(pick(item, "seconds", "duration", "time", "length")) !== undefined ? { seconds: number(pick(item, "seconds", "duration", "time", "length"))! } : {}),
      ...(pick(item, "with", "together", "simultaneous", "parallel", "same") === true ? { with: true } : {}),
      ...(number(pick(item, "at", "start", "startAt", "begin")) !== undefined ? { at: number(pick(item, "at", "start", "startAt", "begin"))! } : {}),
      ...(text(pick(item, "face", "look", "lookAt", "facing")) ? { face: text(pick(item, "face", "look", "lookAt", "facing"))! } : {}),
      ...(number(item.speed) !== undefined ? { speed: number(item.speed)! } : {}),
    };
  }
  function summarizeRehearsal(value: unknown) {
    const parsed = rehearsalReportSchema.safeParse(value);
    if (!parsed.success) return undefined;
    const report = parsed.data;
    const blocked = report.tracks.filter(track => track.blocked);
    if (report.error || !report.sampledRange.samples) return "预演没能跑起来（" + (report.error ?? report.stopReason) + "），表演照常保留、交付，只是没有经过真实验证；不用为此重排。";
    if (blocked.length) return "预演发现走不通：" + blocked.slice(0, 6).map(track => `${track.name ?? track.trackId}（${track.blocked}）`).join("；") + "。多半是去处被家具挡住或太挤：给这个人换个去处（to写旁边的物体名或[x,z]坐标）再stageAct一次。";
    return report.allCompleted ? `预演通过：${report.tracks.length}个人都演完了。` : `预演到${report.sampledRange.to.toFixed(1)}秒${report.stopReason === "wallTimeBudget" ? "（场景大、戏长，预演计算用完预算就停在这里）" : ""}，${report.tracks.filter(track => track.completed).length}/${report.tracks.length}个人演完，后面的没有验证。`;
  }
  const stageRead = tool("stageRead", "看舞台（演绎、摆镜头前先调用一次）：用名字列出场景里的人（在哪、朝哪、正在做什么）、能当走位目标的物件、已有镜头（第N镜）。之后stageAct、stageShots都直接用这里的名字，不用ID、不用算坐标。", holodeckSchemas.stageRead, async (_args, signal) => {
    const brief = await stageBrief(signal);
    read = true;
    return { revision: revision(), ...brief };
  });
  const stageAct = tool("stageAct", `安排表演（首选）：用名字说“谁、做什么、去哪/对谁”，坐标、时长、动作库、寻路、坐到椅子上、胶囊人换骨骼人物、预演全部自动完成。主角/有戏份/对话/互动角色默认骨骼人物（内置39个影视表演动作、动作平滑融合、防滑步、LookAt视线注视、微呼吸、手臂IK与身份色带）。actions按顺序一条接一条发生；with:true=和上一条同时开始；同一个人总是做完一条再做下一条。do可用：移动 走到/跑到/冲到/蹲行到/飞身到（轻功上房翻墙）/开到（车辆）/离开/拔腿逃跑/蹲伏潜行；绕圈 绕圈/绕圈跑（to写绕着谁或哪件东西）；说话 交谈（line写台词，to写对谁说）；姿势 坐下（to写椅子、凳子、沙发或桌子名就坐到空座位）/起身/站着/蹲下/跪下/倒地/抱臂/看向/停下；影视高频表演动作（39个预设） 挥手/招手/挥手招呼/鞠躬/鞠躬行礼/抱拳/点头/倾听点头/摇头/指向/指责/对峙/震惊后退/拍桌/推门/递物/举杯/搀扶/回眸/警戒观察/出拳/拔械/挥砍/格挡/中招踉跄/拥抱/摊手无奈/沉思踱步/托腮思考/鼓掌/捂脸/捂脸崩溃/耸肩/举手/双臂展开/开枪（to写打谁）；动作 拾取/伸手/推/起跳/翻滚/攀爬/吃喝/开箱/干活；物体效果 起火/冒烟/爆炸（who写物体名）。场景里没有的角色先放cast里新建；已经在场的角色直接用他的名字，不要换个名字再建一个。胶囊人有头、身子、腿三段关节，坐下、蹲、跪、倒地、点头、摇头、鞠躬自己就能做；用户要求用胶囊人就给capsule:true：全程保持胶囊人（之前被换成骨骼人物的会换回来），挥手、开枪这类手上的动作做成朝对方身子一倾。默认把提到的人整个重新安排；keep:true=保留原有表演，从现有演绎的结尾接着往下排（整场剧本一次最多150条，再长就分两次，后半段加keep:true）。返回done（实际安排）、skipped（没做成的原因）、rehearsal（预演结果）。`, holodeckSchemas.stageAct, async (args, signal) => {
    read = true;
    const input: StageActInput = {
      ...(args.cast?.length ? { cast: args.cast.map(member => ({ name: member.name, ...(member.role ? { role: member.role } : {}), ...(member.near ? { near: member.near } : {}), ...(member.at ? { at: member.at } : {}) })) } : {}),
      actions: args.actions.map(item => normalizeStageAction(item as Record<string, unknown>)),
      ...(args.keep ? { keep: true } : {}),
      // 用户在这段对话里要过胶囊人（还没改口要骨骼人物）时，模型忘了给也照样保持胶囊人。
      ...(args.capsule ?? options.capsule ? { capsule: true } : {}),
    };
    const base = draft;
    const geometry = await readStageGeometry(signal);
    const plan = (forceObject?: ReadonlySet<string>) => planStageActs(base, input, { rigged: assets.get("riggedPerson"), capsule: assets.get("person"), createId: () => crypto.randomUUID(), maxCast: maxLifeCast, ...(forceObject ? { forceObject } : {}), ...(geometry ? { geometry } : {}) });
    let result = plan();
    const report: { done: string[]; removed?: string[]; created?: string[]; upgraded?: string[]; notes?: string[]; skipped?: string[] } = { done: result.done, ...(result.removed.length ? { removed: result.removed } : {}), ...(result.created.length ? { created: result.created } : {}), ...(result.upgraded.length ? { upgraded: result.upgraded } : {}), ...(result.notes.length ? { notes: result.notes } : {}), ...(result.skipped.length ? { skipped: result.skipped } : {}) };
    if (!result.changedTrackIds.length && !result.removed.length) return { ok: false, ...report, verbs: stageVerbNames.join("、"), hint: "一条都没安排成：按skipped里的原因改参数再调用（人名、物体名用stageRead列出的name）。" };
    commit(result.document);
    if (result.changedTrackIds.length) {
      stageActUsed = true;
      for (const action of input.actions) {
        if (!action.who || /们$|全部|所有|大家/.test(action.who)) continue;
        if (!stagedActors.includes(action.who)) stagedActors.push(action.who);
      }
    }
    let rehearsal: string | undefined;
    if (worldRehearse && result.changedTrackIds.length) {
      try {
        // 预演时长按这次安排的轨道实际结束时刻（含坐着、倒地保持到片尾的那段），不跑默认的90秒。
        const plannedEnd = (id: string) => { const track = getPerformanceTracks(draft.life, draft.objects).find(item => item.id === id); const object = track && draft.objects.find(item => item.id === track.objectId); return track && object ? getPerformanceClips(track, object).reduce((end, clip) => Math.max(end, clip.start + getPerformanceClipDuration(clip)), 0) : 0; };
        const rehearse = async (ids: string[]) => rehearsalReportSchema.safeParse(((await worldRehearse.execute({ trackIds: ids, maxSeconds: Math.min(maxFilmSeconds + 2, Math.max(10, ...ids.map(plannedEnd)) + 2) }, signal)) as { report?: unknown }).report);
        let checked = await rehearse(result.changedTrackIds);
        // 自动修复：导航走不通（起点、去处被家具卡住）或到点了还在挤（去处夹在两排座位中间）的人，改成按占地网格算好的路线直接走，再预演一次；模型不用自己排错。
        // 直接控制的人在导航里算静止障碍，可能把身边人的起点堵住，所以还卡着的人再改一轮，最多三轮。
        const forced = new Set<string>();
        for (let round = 0; round < 3 && checked.success; round++) {
          const report_ = checked.data;
          const tracksNow = getPerformanceTracks(draft.life, draft.objects);
          const stuck = report_.tracks.filter(track => result.changedTrackIds.includes(track.trackId) && (track.blocked || !track.completed && report_.sampledRange.to >= plannedEnd(track.trackId) + 1)).map(track => tracksNow.find(item => item.id === track.trackId)).filter((track): track is PerformanceTrack => !!track && track.controller !== "object").map(track => track.objectId);
          if (!stuck.length) break;
          // 本轮新建的角色重新规划时会拿到新id，按名字认人。
          const names = stuck.map(id => draft.objects.find(object => object.id === id)?.name ?? id);
          for (const value of [...stuck, ...names]) forced.add(value);
          const retry = plan(forced);
          commit(retry.document);
          result = retry;
          // 说清楚卡在哪：沿这个人到他要去的地方量一遍地面，找跨不过去的门槛、墙基或太高的台阶。
          const reasons = stuck.map(id => {
            const track = tracksNow.find(item => item.objectId === id);
            const object = draft.objects.find(item => item.id === id);
            const target = track && object ? getPerformanceClips(track, object).filter(clip => clip.kind === "move" && clip.enabled !== false).at(-1) : undefined;
            const last = target?.kind === "move" ? target.points.at(-1) : undefined;
            try { return object && last ? diagnoseWalk(draft, { x: object.position.x, z: object.position.z }, { x: last[0]!, z: last[2]! }, geometry) : undefined; } catch { return undefined; }
          });
          report.notes = [...new Set([...(report.notes ?? []), ...names.map((name, index) => reasons[index] ? `${name}的导航走不到：${reasons[index]}。这次已改成按算好的路线直接走过去，照样能到` : `${name}的导航走不通（去处太挤或被家具挡住），已改成按算好的路线直接走过去，照样能到`)])];
          report.done = retry.done;
          checked = await rehearse(retry.changedTrackIds);
        }
        rehearsal = checked.success ? summarizeRehearsal(checked.data) : undefined;
      } catch (error) { signal?.throwIfAborted(); rehearsal = "预演没有跑完：" + (error instanceof Error ? error.message : String(error)).slice(0, 300); }
    }
    return { ok: true, ...report, performanceSeconds: result.seconds, ...(rehearsal ? { rehearsal } : {}), next: draft.cameras?.some(camera => camera.enabled !== false && camera.shots?.length) ? "已有镜头，仅在用户要求改剪辑或补拍时用stageShots.edit或shots。" : "要拍成片就调用stageShots（可用auto一键分镜）。" };
  }, normalizeStageActArgs);
  // 只有取景框的勘景机位不参与成片；明确清空镜头时不自动补镜。
  let stageActUsed = false, clearedShots = false, autoCoverageNote = "";
  const stagedActors: string[] = [];
  async function autoCoverage(signal?: AbortSignal) {
    if (!stageActUsed || clearedShots || draft.cameras?.some(camera => camera.enabled !== false && camera.shots?.length)) return;
    const labels = stageLabels(draft);
    const who = stagedActors.filter(name => resolveStageRef(draft, name, { kind: "actor", labels })).slice(0, 6);
    try {
      const result = await stageShots.execute({ auto: who.length ? { who } : {} }, signal) as { ok: boolean; notes?: string[] };
      autoCoverageNote = result.ok && programRows().length ? "已按表演自动分镜。" : `已保留表演，自动分镜未完成：${result.notes?.join("；") || "没有可播放的镜头段"}`;
    } catch (error) {
      signal?.throwIfAborted();
      autoCoverageNote = "已保留表演，自动分镜未完成：" + (error instanceof Error ? error.message : String(error)).slice(0, 300);
    }
  }
  const stageShots = tool("stageShots", "摆镜头（首选）：auto一键分镜——who给要拍的人名（两人=正反打，3到6人=群戏，一人=围着他拍），优先跟随已编排的走位和动作切镜，仅无表演时可用script按角色与可见动作起稿，seconds成片总秒数，pace节奏快/正常/慢。shots逐个摆镜头，按顺序接在成片后面：{who拍谁, size景别 大全景/全景/中景/近景/特写, angle角度 平视/俯拍/仰拍/顶拍/倾斜, side机位在哪 正面/左侧/右侧/背面/过肩:对手名, move运镜、movePreset电影预设、composition构图、damping阻尼、shakeStyle手持、easing缓动、line字幕、seconds上画时长}。shots和edit均支持height离地米、heightDelta整轨相对升降米、heightKeys:[{at:0–1进度,height:米}]、heightMode保持目标或朝向、style摄影风格；定高跟拍用move:跟拍+height。edit按镜号改已有镜头：{shot:3,size:'特写'}、{shot:2,seconds:5}（后面的镜头跟着挪）、{shot:4,remove:true}。format画幅 横屏/竖屏/宽银幕。clear:true先删掉所有旧镜头。机位坐标、焦段、跟拍都自动算，返回现在的镜头表（第N镜）。", holodeckSchemas.stageShots, async ({ auto, shots, edit, format, clear }, signal) => {
    read = true;
    const done: string[] = [], notes: string[] = [];
    // 先在局部排完整套镜头；找不到人、镜头超限或校验失败时，旧片和画幅都不变。
    let planned = draft;
    const subjectIds: string[] = [];
    if (auto?.who?.length) {
      const labels = stageLabels(draft);
      for (const name of auto.who) {
        const object = resolveStageRef(draft, name, { kind: "actor", labels }) ?? resolveStageRef(draft, name, { labels });
        if (!object) notes.push(`分镜：场景里没有“${name}”`);
        else if (!subjectIds.includes(object.id)) subjectIds.push(object.id);
      }
      if (!subjectIds.length) return { ok: false, notes, hint: "请先用 stageRead 核对主体名称。" };
    }
    if (format) {
      const value = parseFilmFormat(format);
      if (!value) return { ok: false, notes: [`不认识画幅“${format}”（横屏、竖屏、宽银幕、4:3）`] };
      planned = { ...planned, film: { ...planned.film, format: value } };
      done.push(`画幅改成${value}`);
    }
    if (clear && planned.cameras?.length) { planned = { ...planned, cameras: [] }; done.push("删掉了所有旧镜头"); }
    const setupCount = done.length;
    const geometry = auto || shots?.length || edit?.length ? await readStageGeometry(signal) : undefined;
    if (auto) {
      const pace = parsePace(auto.pace as number | string | undefined);
      const seconds = number(auto.seconds);
      const beats = performanceBeats(planned);
      // 有表演就按真实时间切镜，不能让剧本文字覆盖已经排好的动作。
      if (beats.talks.length || beats.moves.length || beats.acts.length) {
        const coverage = planPerformanceCoverage(planned, { ...(subjectIds.length ? { who: subjectIds } : {}), ...(pace ? { pace } : {}), ...(seconds && seconds >= 2 ? { targetSeconds: seconds } : {}) });
        const kept = (planned.cameras ?? []).filter(keepCameraOnCoverage);
        const plan = planExplicitShots({ ...planned, cameras: kept }, coverage.inputs, { geometry, createId: () => crypto.randomUUID(), startAt: 0, prefix: coveragePrefix, bySubject: true, view: coverageView(planned) });
        if (plan.done.length) {
          planned = { ...planned, cameras: tidyShotOverlaps(plan.cameras) };
          done.push(`按表演分镜，新增${plan.done.length}镜`);
        }
        notes.push(...plan.notes.slice(0, 6));
      } else {
        const result = planCameras(planned, { coverage: { ...(subjectIds.length ? { subjectIds } : {}), ...(auto.script ? { script: auto.script } : {}), ...(pace ? { pace } : {}), ...(seconds && seconds >= 2 ? { seconds } : {}) } });
        planned = result.document;
        done.push(`一键分镜（${subjectIds.length >= 3 ? "群戏" : subjectIds.length === 2 ? "正反打" : subjectIds.length === 1 ? "围绕一人" : "自动挑主体"}）`);
        if (result.castNames.length) notes.push(`按剧本新建了角色：${result.castNames.join("、")}`);
      }
    }
    if (shots?.length) {
      // 花哨运镜太多画面会晕（2026-11-16 用户：镜头有点迷幻、不够清晰）：提醒模型收着用。
      const fancy = shots.filter(item => item.style === "handheld" || /环绕|绕|倾斜|荷兰|斜|手持|晃|变焦|甩镜|dolly ?zoom|whip ?pan/i.test(`${item.move ?? ""}${item.movePreset ?? ""}${item.angle ?? ""}`)).length;
      if (fancy >= 3) notes.push(`环绕、倾斜、手持、变焦用了${fancy}次，画面容易晕、看不清；没特别要求时只留一两个关键镜头用，其余用固定机位、推拉或跟拍`);
      const rows = programRows(planned);
      const plan = planExplicitShots(planned, shots.map(item => {
        const value = item as Record<string, unknown>;
        return { ...item, line: text(pick(value, "line", "text", "note", "dialogue")), who: text(pick(value, "who", "subject", "name", "target")), size: text(pick(value, "size", "shotSize", "景别")), angle: text(pick(value, "angle", "角度")), side: text(pick(value, "side", "position", "from")), move: text(pick(value, "move", "movement", "motion", "运镜")), seconds: number(pick(value, "seconds", "duration", "length")), start: number(value.start) };
      }), { geometry, createId: () => crypto.randomUUID(), startAt: rows.at(-1)?.end ?? 0, view: coverageView(planned) });
      if (plan.done.length) planned = { ...planned, cameras: tidyShotOverlaps(plan.cameras) };
      done.push(...plan.done); notes.push(...plan.notes);
    }
    if (edit?.length) {
      const plan = editProgramShots(planned, programRows(planned), edit, () => crypto.randomUUID(), geometry);
      const retimed = edit.some(item => item.remove || item.seconds !== undefined);
      if (plan.done.length) planned = { ...planned, cameras: retimed ? tidyShotOverlaps(plan.cameras) : plan.cameras };
      done.push(...plan.done); notes.push(...plan.notes);
    }
    if ((auto || shots?.length || edit?.length) && done.length === setupCount) return { ok: false, notes, hint: "没有镜头操作成功，已保留原片和画幅。" };
    if (!done.length) return { ok: false, hint: "没有要做的：给auto（一键分镜）、shots（逐个镜头）、edit（按镜号改）、format或clear之一。" };
    if ((planned.cameras?.length ?? 0) > 24) throw new Error("机位最多24个，请减少新增机位，未经用户指定不要清空旧镜头");
    commit(planned);
    const rows = programRows();
    if (clear || edit?.some(item => item.remove) || rows.length) clearedShots = !rows.length;
    const { shots: shotList, performanceSeconds, filmSeconds, fullSeconds } = describeProgram(rows);
    return { ok: true, done, ...(notes.length ? { notes } : {}), shots: shotList, performanceSeconds, filmSeconds, fullSeconds, next: "按实际镜头表核对时长和动作覆盖，完成后用一两句话告诉用户结果。" };
  });

  const worldAutoDirect = tool("worldAutoDirect", "AI 导演自动剪辑：在当前场景已架设的多台启用机位间，融合表演轨道与可选 AI 结构化节拍表（beats），按 30° 防跳切、180° 轴线守恒、Cut on Action 动作切点、情绪张力停留时长曲线与长台词听者反应镜自动生成零黑场成片剪辑轨，并返回逐镜决策摘要与剪辑语法审计。建议先架设 4~8 台分工机位（主机位 Master、正反打 OTS、跟拍游机、特写/细节、高位摇臂），再调用本工具自动切镜。", holodeckSchemas.worldAutoDirect, async (args, signal) => {
    read = true;
    const enabledCameras = (draft.cameras ?? []).filter(camera => camera.enabled !== false);
    if (!enabledCameras.length) {
      throw new Error("当前场景还没有启用的机位，请先用 worldCameras 或 stageShots 架设多台分工机位后再调用 worldAutoDirect");
    }
    const labels = stageLabels(draft);
    const resolveActorId = (ref: string | undefined): string | undefined => {
      if (!ref?.trim()) return undefined;
      if (draft.objects.some(object => object.id === ref)) return ref;
      return resolveStageRef(draft, ref, { kind: "actor", labels })?.id ?? resolveStageRef(draft, ref, { labels })?.id;
    };
    const beats: DirectorBeat[] | undefined = args.beats?.map(beat => {
      const focusActorId = resolveActorId(beat.focusActorId ?? beat.focusActor);
      const reactActorId = resolveActorId(beat.reactActorId ?? beat.reactActor);
      return {
        start: beat.start,
        end: beat.end,
        tension: beat.tension,
        ...(focusActorId ? { focusActorId } : {}),
        ...(reactActorId ? { reactActorId } : {}),
        ...(beat.purpose ? { purpose: beat.purpose } : {}),
        ...(beat.preferredSize ? { preferredSize: beat.preferredSize } : {}),
        ...(beat.actionPeakAt !== undefined ? { actionPeakAt: beat.actionPeakAt } : {}),
        ...(beat.line ? { line: beat.line } : {}),
      };
    });
    const geometry = await readStageGeometry(signal);
    const directed = autoDirectLiveProgram(draft, {
      ...(beats?.length ? { beats } : {}),
      ...(args.pace !== undefined ? { pace: args.pace } : {}),
      ...(args.minHoldSeconds !== undefined ? { minHoldSeconds: args.minHoldSeconds } : {}),
      ...(args.maxHoldSeconds !== undefined ? { maxHoldSeconds: args.maxHoldSeconds } : {}),
      ...(args.enableReactionShots !== undefined ? { enableReactionShots: args.enableReactionShots } : {}),
      ...(args.enableActionCuts !== undefined ? { enableActionCuts: args.enableActionCuts } : {}),
      ...(args.duration !== undefined ? { duration: args.duration } : {}),
      ...(geometry ? { sight: geometry.sight } : {}),
      createId: () => crypto.randomUUID(),
    });
    if (directed.updatedCameras.length > 24) throw new Error("机位最多24个，请减少机位");
    commit({ ...draft, cameras: directed.updatedCameras });
    clearedShots = false;
    const audit = auditProgramShots(draft, { duration: directed.summary.duration, geometry });
    const rows = programRows();
    return {
      ok: true,
      revision: revision(),
      summary: directed.summary,
      decisions: directed.decisions,
      audit: {
        passed: audit.passed,
        shotCount: audit.shotCount,
        duration: audit.duration,
        errorCount: audit.errorCount,
        warningCount: audit.warningCount,
        summary: audit.summary,
        issues: audit.issues.slice(0, 24),
      },
      shots: describeStage(draft, rows).shots,
      next: audit.errorCount > 0 || audit.warningCount > 0
        ? "剪辑审计发现可优化镜位（见 audit.issues），建议调 worldSubmit 查看分镜 Contact Sheet 联板后微调机位或镜头，再复核。"
        : "剪辑语法审计通过；建议调用 worldSubmit 查看分镜 Contact Sheet 联板复核构图后交付。",
    };
  });

  const worldLifeConfigure = tool("worldLifeConfigure", "仅合并演绎全局enabled/running/seed，保留所有个体动线。暂停仅传running=false，未要求重置则不改seed。演绎跟随世界时间与倍率；个体用worldPerform，场景编辑后用worldSubmit核对。", holodeckSchemas.worldLifeConfigure, patch => {
    requireRead();
    const current = getSceneLife(draft.life);
    commit({ ...draft, life: { ...current, ...patch } });
    return { baseRevision, revision: revision(), configuration: performanceSummary(), applied: false, next: "worldSubmit" };
  });

  const worldPropose = tool("worldPropose", "对照baseRevision校验并暂存完整SceneDocument。优先useCurrentDraft=true保留所有局部编辑；document仅用于完整快照，不能遗漏本轮新增物体，明确删除请先removeObject。二者互斥。提案尚未应用，随后必须worldObserve再worldCheck；旧证据不能证明新提案。", holodeckSchemas.worldPropose, args => {
    requireRead();
    if (args.baseRevision !== baseRevision) throw new Error("提案的baseRevision不匹配本轮接受态，请重新worldRead");
    // 4 MiB 约束模型传入的完整文档；用宿主已有草稿提交时只传修订号。
    if ("document" in args && jsonBytes(args.document) > maxSnapshotBytes) throw new Error("工具传入的完整世界提案不能超过 4 MiB，请使用局部编辑工具和 useCurrentDraft");
    if (!args.useCurrentDraft && args.document && typeof args.document === "object" && "objects" in args.document && Array.isArray(args.document.objects)) {
      const proposedIds = new Set(args.document.objects.map(object => object && typeof object === "object" && "id" in object ? object.id : undefined));
      const acceptedIds = new Set(accepted.objects.map(object => object.id));
      const omitted = draft.objects.filter(object => !acceptedIds.has(object.id) && !proposedIds.has(object.id));
      if (omitted.length) throw new Error(`完整提案遗漏本轮新增物体：${omitted.map(object => object.id).slice(0, 8).join("、")}。请使用useCurrentDraft=true；确需删除时先调用removeObject。当前草稿已保留。`);
    }
    commit(args.useCurrentDraft ? clone(draft) : "document" in args ? args.document : undefined);
    proposedRevision = revision();
    observedRevision = "";
    checkedRevision = "";
    observedLifeStatus = undefined;
    return { baseRevision, revision: revision(), staged: true, applied: false, changed: JSON.stringify(draft) !== original, summary: args.summary, next: "worldObserve, then worldCheck" };
  }, normalizeWorldProposeArgs);

  function countMultiShotProgram(scene: SceneDocument) {
    const enabledCameras = (scene.cameras ?? []).filter(camera => camera.enabled !== false);
    const totalShots = enabledCameras.reduce((sum, camera) => sum + (camera.shots?.length ?? 0), 0);
    if (totalShots < 2) return 0;
    const duration = Math.min(maxFilmSeconds, getCamerasDuration(enabledCameras));
    if (duration <= 0) return 0;
    const segments = getProgramSegments(enabledCameras, duration);
    const numbers = numberProgramSegments(enabledCameras, segments);
    return new Set(numbers).size;
  }
  function compactShotAudit(report: ProgramShotAuditReport) {
    return {
      passed: report.passed,
      duration: report.duration,
      shotCount: report.shotCount,
      errorCount: report.errorCount,
      warningCount: report.warningCount,
      summary: report.summary,
      issues: report.issues.slice(0, 24),
    };
  }
  // ACT: 多段成片镜头（>=2段shots）时自动生成分镜 Contact Sheet 与剪辑语法诊断，严格控制联板分辨率和 base64 大小避免撑爆上下文；单机位普通场景不触发。
  async function collectShotContactReview(scene: SceneDocument, includeSheet: boolean, signal?: AbortSignal): Promise<{
    shotAudit: ReturnType<typeof compactShotAudit>;
    contactSheet?: { width: number; height: number; shotCount: number; mimeType: string; description: string };
    image?: { type: "image"; data: string; mimeType: string };
  } | undefined> {
    const programShotCount = countMultiShotProgram(scene);
    if (programShotCount < 2) return undefined;
    const maxContactSheetBase64Chars = 900 * 1024;
    if (includeSheet && options.contactSheet) {
      try {
        const maxShots = Math.min(12, programShotCount);
        const tileWidth = maxShots <= 4 ? 240 : maxShots <= 8 ? 196 : 164;
        let sheet = await options.contactSheet(scene, {
          maxShots,
          tileWidth,
          maxWidth: 1280,
          mimeType: "image/jpeg",
          quality: 0.78,
          showRuleOfThirds: true,
        }, signal);
        signal?.throwIfAborted();
        if (sheet.data.length > maxContactSheetBase64Chars) {
          sheet = await options.contactSheet(scene, {
            maxShots: Math.min(9, maxShots),
            tileWidth: 148,
            maxWidth: 1024,
            mimeType: "image/jpeg",
            quality: 0.64,
            showRuleOfThirds: true,
          }, signal);
          signal?.throwIfAborted();
        }
        const audit = compactShotAudit(sheet.audit);
        if (sheet.data && sheet.data.length <= 1200 * 1024) {
          return {
            shotAudit: audit,
            contactSheet: {
              width: sheet.width,
              height: sheet.height,
              shotCount: sheet.shots.length,
              mimeType: sheet.mimeType,
              description: `最后一张图为分镜入/中/出点 Contact Sheet 审片联板（覆盖 ${sheet.shots.length}/${sheet.audit.shotCount} 镜，含三分线与越轴/跳切/遮挡告警徽章），请逐镜审片并修正问题镜头。`,
            },
            image: { type: "image", data: sheet.data, mimeType: sheet.mimeType },
          };
        }
        return { shotAudit: audit };
      } catch (error) {
        signal?.throwIfAborted();
        // Contact Sheet 渲染失败时优雅退回纯文本剪辑审计，不阻断主视口观察与交付。
      }
    }
    const audit = auditProgramShots(scene, { geometry: await options.stageGeometry?.(scene, signal) });
    return { shotAudit: compactShotAudit(audit) };
  }

  const worldObserve = tool("worldObserve", "加载当前已暂存提案并取得真实3D视口截图和观察信息。等待全部模型载入；当场景存在多段成片镜头（>=2段shots）且未关闭contactSheet时，自动附带分镜入/中/出点 Contact Sheet 审片联板图与剪辑语法诊断（30°跳切/180°越轴/视线遮挡/出画）。失败、取消或草稿变化不能记为已观察。不把生成成功冒充画面已经采用。", holodeckSchemas.worldObserve, async (args, signal) => {
    if (proposedRevision !== revision()) throw new Error("请先worldPropose当前完整草稿，再观察该提案");
    const current = revision();
    const snapshot = clone(draft);
    const observation = await options.observe(snapshot, signal);
    signal?.throwIfAborted();
    requireCurrent(current);
    if (!observation.content.some(block => block.type === "image" && /^image\/(png|jpeg|webp)$/.test(block.mimeType) && block.data.length > 0)) throw new Error("没有取得当前提案的真实视口图片，不能标记为已观察");
    const shotReview = await collectShotContactReview(snapshot, args.contactSheet !== false, signal);
    signal?.throwIfAborted();
    requireCurrent(current);
    const detail = observation.details && typeof observation.details === "object" ? observation.details : undefined;
    const viewport = detail && "viewport" in detail && detail.viewport && typeof detail.viewport === "object" ? detail.viewport : undefined;
    const directStatus = lifeStatusSchema.safeParse(detail && "lifeStatus" in detail ? detail.lifeStatus : undefined);
    const nestedStatus = lifeStatusSchema.safeParse(viewport && "lifeStatus" in viewport ? viewport.lifeStatus : undefined);
    observedLifeStatus = directStatus.success ? directStatus.data : nestedStatus.success ? nestedStatus.data : undefined;
    const placement = placementReportSchema.safeParse(detail && "placement" in detail ? detail.placement : viewport && "placement" in viewport ? viewport.placement : undefined);
    observedPlacement = placement.success ? placement.data : undefined;
    const routes = routeReportSchema.safeParse(detail && "routes" in detail ? detail.routes : viewport && "routes" in viewport ? viewport.routes : undefined);
    observedRoutes = routes.success ? routes.data : undefined;
    const details = {
      baseRevision,
      revision: current,
      observed: true,
      accepted: false,
      lifeStatus: observedLifeStatus ?? null,
      viewport: observation.details ?? null,
      ...(shotReview ? { shotAudit: shotReview.shotAudit, ...(shotReview.contactSheet ? { contactSheet: shotReview.contactSheet } : {}) } : {}),
    };
    const text = JSON.stringify(details);
    observedRevision = current;
    checkedRevision = "";
    const content: HolodeckContent[] = [{ type: "text" as const, text }, ...observation.content.filter(block => block.type === "image")];
    if (shotReview?.image) content.push(shotReview.image);
    return { content, details };
  });

  const worldCheck = tool("worldCheck", "在真实观察后读取当前提案的结构、真实网格穿插（meshOverlap，附建议平移move.dx/dz）、被托在别的物体上方（raisedOnObject）和演绎活动advisory。穿插的物体落地时不会被顶上去而是原地互相插着，除非用户要求叠放，应按move用updateObject平移小的那个后重新propose→observe→check。不是视觉质量批准，不自动修改。", holodeckSchemas.worldCheck, () => {
    if (proposedRevision !== revision() || observedRevision !== revision()) throw new Error("请对当前提案依次完成worldPropose与worldObserve，再worldCheck");
    validateSnapshot(draft);
    const findings: { kind: string; ids: string[]; message: string }[] = [];
    const visible = draft.objects.filter(object => object.visible);
    for (const object of visible) if (object.position.y < getTerrainHeight(draft.terrain, object.position.x, object.position.z) - 0.05) findings.push({ kind: "originBelowGround", ids: [object.id], message: "物体原点低于当前位置地形，可能是用户主动下沉；原点不等于几何底部，需结合height、gravityEnabled与截图核对，不作为自动上移理由" });
    if (findings.length < 80) for (const ids of nearPlacementOrigins(visible)) {
      findings.push({ kind: "nearPlacementOrigins", ids, message: "放置原点接近；可能为有意组合，需从实际视图检查，未计算网格碰撞" });
      if (findings.length === 80) break;
    }
    for (const overlap of observedPlacement?.overlaps ?? []) {
      if (findings.length >= 90) break;
      findings.push({ kind: "meshOverlap", ids: overlap.ids, message: `“${overlap.names[0]}”与“${overlap.names[1]}”的模型互相插进${overlap.depth}米；不是有意叠放的话，把“${overlap.move.name}”平移dx=${overlap.move.dx}、dz=${overlap.move.dz}米（保留height）` });
    }
    for (const item of observedPlacement?.raised ?? []) {
      if (findings.length >= 95) break;
      findings.push({ kind: "raisedOnObject", ids: [item.id, ...(item.supportedBy ? [item.supportedBy.id] : [])], message: `“${item.name}”落地后离地${item.aboveGround}米${item.supportedBy ? "，被“" + item.supportedBy.name + "”托着" : ""}；本应在地面的话把它平移到空地，放在楼上、台面上则忽略` });
    }
    const life = getSceneLife(draft.life);
    const activeIds = new Set(getPerformanceTracks(life, draft.objects).filter(track => track.enabled !== false).map(track => track.id));
    for (const status of observedLifeStatus?.groups ?? []) if (status.blocked && activeIds.has(status.id)) findings.push({ kind: "performanceBlocked", ids: [status.id], message: status.name + "：" + status.blocked });
    for (const route of observedRoutes ?? []) if (activeIds.has(route.trackId) && findings.length < 99) findings.push({ kind: "routeUnreachable", ids: [route.trackId], message: `“${route.name}”第${route.point + 1}个路径点[${route.position.join(", ")}]导航走不到。点在楼板、平台、楼梯上时y取那块面的顶面高度（不是地形高度），上楼由导航自动走楼梯；点不能落在屋顶、家具或墙里，门洞和楼梯要真实连通；剧情需要上房、跨巷、翻墙、从高处跃下时给该轨道parkour:true（飞檐走壁），仍报走不到就是飞身路线会撞到东西或太远（超过40米），挪开起落点或中间加落脚点。改点的位置或高度后再观察` });
    checkedRevision = revision();
    return { baseRevision, revision: revision(), advisory: true, visuallyApproved: false, observedRevision, canCommit: true, lifeStatus: observedLifeStatus ?? null, objects: draft.objects.length, visibleObjects: visible.length, time: getSceneTime(draft), weather: draft.weather ? clone(draft.weather) : null, life: performanceSummary(), findings: findings.slice(0, 100), placementChecked: !!observedPlacement, limitations: ["网格穿插按真实部件包围盒近似，薄片铺装、关掉重力的悬挂物和植物互相交叠不报", "没有逐帧验证整段演绎行为", "图片只证明本次载入与构图，advisory不代表审美批准"] };
  });

  // ACT: 一步交付：提交、观察、核对合成一次调用，模型少等两次往返；三步各自的校验照旧，任一步失败就整体报错。
  const worldSubmit = tool("worldSubmit", "改完后一步提交并核对（等于worldPropose(useCurrentDraft)→worldObserve→worldCheck）：返回真实视口截图和findings（穿插、被托高、走不到的路径点、演绎阻塞）；当场景存在多段成片镜头（>=2段shots）时，自动附带分镜入/中/出点 Contact Sheet 审片联板图与剪辑语法诊断（30°跳切/180°越轴/视线遮挡/出画），供看片修镜。按findings与shotAudit改完再调用一次；没问题就直接用一两句话总结。同修订沿用上次截图，提交不等于采用。简单的删除、改名、显隐、挪动、换款式可以不调用，结束时系统自动补齐。", holodeckSchemas.worldSubmit, async ({ summary }, signal) => {
    requireRead();
    if (proposedRevision !== revision()) await worldPropose.execute({ baseRevision, useCurrentDraft: true, summary: summary || "提交本轮草稿" }, signal);
    const current = revision();
    const observed = observedRevision === current
      ? undefined
      : await worldObserve.execute({ contactSheet: true }, signal) as {
        content: HolodeckContent[];
        details?: { viewport?: unknown; shotAudit?: unknown; contactSheet?: unknown };
      };
    signal?.throwIfAborted();
    requireCurrent(current);
    const checked = await worldCheck.execute({}, signal);
    const fallbackReview = !observed && countMultiShotProgram(draft) >= 2
      ? await collectShotContactReview(clone(draft), false, signal)
      : undefined;
    const details = {
      submitted: true,
      ...(observed
        ? {
          viewport: observed.details?.viewport ?? null,
          ...(observed.details?.shotAudit ? { shotAudit: observed.details.shotAudit } : {}),
          ...(observed.details?.contactSheet ? { contactSheet: observed.details.contactSheet } : {}),
        }
        : {
          observation: "本修订已观察过，沿用上次截图",
          ...(fallbackReview ? { shotAudit: fallbackReview.shotAudit } : {}),
        }),
      ...(checked as object),
    };
    return { content: [{ type: "text" as const, text: JSON.stringify(details) }, ...(observed?.content.filter(block => block.type === "image") ?? [])], details };
  });

  const worldImportAsset = tool("worldImportAsset", "登记服务器真实Kiln导出的GLB。仅接受assets/内规范相对路径，无网络地址或任意文件路径；宿主读取并验证GLB及精确Kiln源码双哈希，并由不可变deliveryPath清单核对交付关联后才加入私有草稿。replaceId保留指定物体ID、摆放、高度与重力。height是模型几何底面的世界Y，不是离地偏移；新增默认开启重力，悬空或主动埋地需gravityEnabled=false。竖直调整必须提供height，不能只改模型原点position.y。返回实际assetId用于复用。", holodeckSchemas.worldImportAsset, async (args, signal) => {
    requireRead();
    if (!options.validateAsset) throw new Error("当前宿主未提供真实GLB/源码验证能力，无法登记生成资产");
    const current = revision();
    const replaceId = args.replaceId ?? (mode === "model" ? modelObjectId : undefined);
    const previous = replaceId ? draft.objects.find(object => object.id === replaceId) : undefined;
    if (replaceId && !previous) throw new Error("要替换的场景物体不存在");
    const derivedHeight = previous ? heightFromPosition(previous, args.position, args.height) : args.height;
    const asset: ImportedAsset = { id: args.id ?? crypto.randomUUID(), name: args.name, category: "生成", kind: "model", path: args.path, normalize: false, ...(args.bytes ? { bytes: args.bytes } : {}), ...(args.kiln ? { kiln: clone(args.kiln) } : {}) };
    const known = assets.get(asset.id);
    if (known && assetIdentity(known) !== assetIdentity(asset)) throw new Error("资产ID已绑定其他内容，请保留原资产并为新修订使用新的assetId");
    await options.validateAsset(clone(asset), signal);
    signal?.throwIfAborted();
    requireCurrent(current);
    const registered = known ?? asset;
    const object = createSceneObject(registered, args.position ?? previous?.position ?? (anchor?.kind === "point" ? clone(anchor.position) : { x: 0, y: 0, z: 0 }));
    object.id = previous?.id ?? object.id;
    object.name = args.name;
    object.rotation = clone(args.rotation ?? previous?.rotation ?? object.rotation);
    object.scale = clone(args.scale ?? previous?.scale ?? object.scale);
    object.visible = previous?.visible ?? true;
    if (previous) {
      object.height = previous.height;
      object.gravityEnabled = getObjectGravityEnabled(previous);
    }
    if (derivedHeight !== undefined) object.height = derivedHeight;
    if (args.gravityEnabled !== undefined) object.gravityEnabled = args.gravityEnabled;
    const catalog = new Map(assets);
    catalog.set(asset.id, registered);
    commit({ ...draft, objects: previous ? draft.objects.map(item => item.id === previous.id ? object : item) : [...draft.objects, object] }, catalog);
    assets.set(asset.id, clone(registered));
    catalogVersion++;
    assetReadCache = undefined;
    return { revision: revision(), assetId: asset.id, objectId: object.id, path: asset.path, kiln: asset.kiln, validated: true, applied: false };
  }, normalizeWorldImportAssetArgs);

  const helperNames: readonly string[] = lifeOnly ? ["readModelParts", "listAssets", "addAsset", "updateObject", "removeObject"] : mode === "model" ? ["inspectScene", "readModelParts", "updateModelParts", "createModel"] : sceneToolNames;
  const helperTemplate = createAiSceneDraft({ document: draft, assets: [...assets.values()], readonlyCatalog: true, mode, selectedId: modelObjectId ?? selected?.id, anchor });
  const helpers: NodeAiTool[] = (helperTemplate?.tools ?? []).filter(def => helperNames.includes(def.name)).map(def => ({
    ...def,
    description: def.name === "readModelParts" ? def.description + "乘坐摆拍也用此工具读取真实座垫、靠背局部position/rotation/scale及effectiveContentTransform，再换算attach.position；只读取不修改几何，不按车型猜座位。" :
      lifeOnly && def.name === "addAsset" ? "新增演员（群演、NPC、新角色）：群演、NPC、路人、背景人群默认用胶囊人assetId=person（头、身子、腿三段关节：能寻路走动线、停留、坐、蹲、跪、弯腰、点头、倒地，没有手臂，开销小）；只有主角（用户点名的主要角色）、用户明确要求骨骼人物、或用户明确要某人做挥手、坐下、鞠躬、拾物等肢体动作时，才用骨骼人物assetId=riggedPerson；胶囊人有头、身子、腿三段关节，能走、坐、蹲、跪、弯腰、点头、倒地，没有手臂、不能用动作库；也可复用listAssets返回的人物/动物assetId。position为站位坐标（y写0即可，开着重力自动落地），name按身份起；新增后用worldAnimate为它建轨道。只能新增人物或动物。" + def.description :
      lifeOnly && def.name === "listAssets" ? "列出可以新增为演员的人物/动物素材（NPC默认person胶囊人，主角或要做肢体动作的用riggedPerson骨骼人物）。" + def.description :
      lifeOnly && (def.name === "updateObject" || def.name === "removeObject") ? "只能调整或删除本轮新增的演员，已有物体保持不变。" + def.description : def.name === "createModel" ? "轻量 JSON 几何辅助，仅限极简规则配角或简单占位；凡按文本/参考图创建定制模型、真实地标、复杂建筑、桥梁、雕塑或特色道具，一律优先使用服务器 Kiln 代码建模（kilnPrepare → kilnTool(kiln_render) → kilnExport → worldImportAsset）；已有模型局部修改用 readModelParts → updateModelParts，人物角色用 addAsset（riggedPerson/person）。" + def.description : def.description,
    async execute(args, signal) {
      signal?.throwIfAborted();
      if (def.name === "listAssets" || def.name === "listAssetVariants" || def.name === "useSetTemplate") await loadCatalog(signal);
      const mutation = !["listAssets", "listAssetVariants", "inspectScene", "readTerrain", "readModelParts"].includes(def.name);
      if (mutation) requireRead();
      const current = revision();
      const helperAnchor = anchor?.kind === "object" && !draft.objects.some(object => object.id === anchor.objectId) ? undefined : anchor;
      const helper = createAiSceneDraft({ document: draft, assets: [...assets.values()], readonlyCatalog: true, mode, selectedId: modelObjectId ?? selected?.id, anchor: helperAnchor });
      const selectedTool = helper.tools.find(item => item.name === def.name)!;
      let values = args;
      if (options.referenceScene && def.name === "buildRoomShell") {
        const room = buildRoomShellSchema.parse(args);
        values = { ...room, walls: { south: true, ...room.walls } };
      }
      if (mode === "model" && def.name === "createModel" && modelObjectId && args && typeof args === "object") {
        const replaceId = (args as { replaceId?: unknown }).replaceId;
        if (isOptionalIdPlaceholder(replaceId)) values = { ...args, replaceId: modelObjectId };
      }
      const result = await selectedTool.execute(values, signal);
      signal?.throwIfAborted();
      requireCurrent(current);
      if (def.name === "listAssetVariants" && args && typeof args === "object" && "assetId" in args && typeof args.assetId === "string") {
        const main = assets.get(args.assetId.trim());
        if (main) for (const asset of getAssetDerivatives(main)) {
          if (!assets.has(asset.id)) assets.set(asset.id, clone(asset));
          originalAssetIds.add(asset.id);
        }
      }
      if (mutation) {
        const next = helper.getResult().document;
        const additions = new Map(next.objects.filter(object => object.asset.model && !assets.has(object.asset.id)).map(object => [object.asset.id, clone(object.asset)]));
        const catalog = additions.size ? new Map([...assets, ...additions]) : assets;
        commit(next, catalog);
        if (additions.size) {
          for (const [id, asset] of additions) assets.set(id, asset);
          catalogVersion++;
          assetReadCache = undefined;
        }
      }
      if (lifeOnly && def.name === "listAssets" && result && typeof result === "object" && "assets" in result && Array.isArray(result.assets)) {
        const cast = result.assets.filter((item: { assetId?: unknown }) => { const asset = typeof item.assetId === "string" ? assets.get(item.assetId) : undefined; return !!asset && isLifeCastAsset(asset); });
        return { revision: revision(), result: { ...result, total: cast.length, nextOffset: null, assets: cast }, applied: false };
      }
      return { revision: revision(), result, applied: false, ...(catalogWarning ? { catalogWarning } : {}) };
    },
  }));

  // ACT: 通用批量：弱模型常常一条回复只发一个工具调用，几件互不依赖的操作（删几件、改几件、换时间天气、最后核对）合成一次调用，少几次往返。
  // 按顺序执行，默认某件失败也继续；预览在整批做完后刷新一次。
  let batchTargets = new Map<string, NodeAiTool>();
  const batch = tool("batch", "批量执行：把几件互不依赖的操作合成一次调用，按顺序执行，例如calls:[{tool:'removeObject',args:{ids:['a','b']}},{tool:'updateObject',args:{items:[{id:'c',visible:false}]}},{tool:'setTime',args:{hour:18}},{tool:'worldSubmit',args:{}}]。args和单独调用该工具时一样。默认某件失败也继续执行后面的，结果逐条返回ok/error。需要前一件结果（比如新物体的id）才能写的操作不要放进同一批。", holodeckSchemas.batch, async ({ calls, stopOnError }, signal) => {
    const results: { tool: string; ok: boolean; result?: unknown; error?: string; skipped?: true }[] = [];
    const images: unknown[] = [];
    for (const [index, call] of calls.entries()) {
      const name = String(call.tool || call.name || "").trim();
      let args: unknown = call.args ?? call.arguments ?? call.input ?? call.params ?? call.parameters ?? {};
      if (typeof args === "string") try { args = JSON.parse(args); } catch { /* 交给工具报参数错误 */ }
      try {
        const target = batchTargets.get(name);
        if (!target) throw new Error(`本轮没有工具“${name}”，可用：${[...batchTargets.keys()].join("、")}`);
        // 参数不是对象（模型漏写、写成数组）就按空参数交给工具，让它报出具体缺哪些字段；
        // 类型转换与可选占位清洗已由 parseToolArgs 按目标工具 schema 精准执行，不再无差别转换数字字符串 ID。
        const record = (args && typeof args === "object" && !Array.isArray(args) ? args : {}) as Record<string, unknown>;
        let value: unknown = await target.execute(record, signal);
        signal?.throwIfAborted();
        if (value && typeof value === "object" && "content" in value && Array.isArray(value.content)) {
          const blocks = value.content as { type: string; text?: unknown }[];
          images.push(...blocks.filter(block => block.type === "image"));
          const texts = blocks.flatMap(block => block.type === "text" && typeof block.text === "string" ? [block.text] : []);
          value = texts.map(text => { try { return JSON.parse(text); } catch { return text; } });
          if (Array.isArray(value) && value.length === 1) value = value[0];
        }
        results.push({ tool: name, ok: true, result: value });
      } catch (error) {
        signal?.throwIfAborted();
        results.push({ tool: name, ok: false, error: error instanceof Error ? error.message.slice(0, 2000) : String(error) });
        if (stopOnError) {
          for (const rest of calls.slice(index + 1)) results.push({ tool: String(rest.tool ?? rest.name ?? ""), ok: false, skipped: true });
          break;
        }
      }
    }
    const summary = { done: results.filter(item => item.ok).length, failed: results.filter(item => !item.ok && !item.skipped).length, results };
    return images.length ? { content: [{ type: "text" as const, text: JSON.stringify(summary) }, ...images], details: summary } : summary;
  });

  const tools = lifeOnly
    ? [worldSkill, stageRead, stageAct, stageShots, worldAutoDirect, worldRead, worldEditAnimation, worldAnimate, worldPerform, worldPerformanceRemove, worldCameras, ...(worldRehearse ? [worldRehearse] : []), ...helpers, batch]
    : [worldSkill, worldRead, ...(mode === "scene" ? [stageRead, stageAct, stageShots, worldAutoDirect] : []), worldSubmit, worldPropose, worldObserve, worldCheck, ...(mode === "scene" ? [worldEditAnimation, worldAnimate, worldPerform, worldPerformanceRemove, worldCameras, worldLifeConfigure, ...(worldRehearse ? [worldRehearse] : [])] : []), worldImportAsset, ...helpers, batch];
  batchTargets = new Map(tools.filter(item => item.name !== "batch").map(item => [item.name, item]));
  // 自带Agent不给分开的提交/观察/核对三步（worldSubmit一次做完），也不给只为兼容旧存档的worldPerform（参数表一万多字，弱模型容易误用）；外部宿主的公开工具仍用完整tools。
  const hiddenFromAgent = new Set(["worldPerform", "worldPropose", "worldObserve", "worldCheck"]);
  return {
    tools,
    agentTools: options.toolset === "stage" && lifeOnly ? [stageRead, stageAct, stageShots, worldAutoDirect, worldPerformanceRemove] : tools.filter(item => !hiddenFromAgent.has(item.name)),
    /** 舞台简报（和stageRead同一份）：快速通道直接附在用户消息里，省掉一次往返。 */
    stageBrief,
    baseRevision,
    getRehearsalSummary,
    get autoCoverageNote() { return autoCoverageNote; },
    async finalize(signal?: AbortSignal) {
      signal?.throwIfAborted();
      if (JSON.stringify(draft) === original) return;
      await autoCoverage(signal);
      signal?.throwIfAborted();
      if (lifeOnly) {
        const changedIds = getChangedPerformanceTrackIds();
        if (worldRehearse && changedIds.length && (!rehearsalCurrent() || changedIds.some(id => !lastRehearsal?.tracks.some(track => track.trackId === id)))) await worldRehearse.execute({ trackIds: changedIds }, signal);
        requireCurrentRehearsal();
        return;
      }
      let current = revision();
      // ACT: 模型结束回复后补齐漏掉的交付步骤，仍取得真实视口证据，不代替审美或视觉质量批准；交付兜底跳过分镜 Contact Sheet 离屏抓帧以节省时间。
      if (proposedRevision !== current) {
        const staged = await worldPropose.execute({ baseRevision, useCurrentDraft: true, summary: "保留本轮完整草稿并完成交付校验" }, signal) as { revision: string };
        current = staged.revision;
      }
      signal?.throwIfAborted();
      requireCurrent(current);
      if (observedRevision !== current) await worldObserve.execute({ contactSheet: false }, signal);
      signal?.throwIfAborted();
      requireCurrent(current);
      if (checkedRevision !== current) await worldCheck.execute({}, signal);
      signal?.throwIfAborted();
      requireCurrent(current);
    },
    get changed() { return JSON.stringify(draft) !== original; },
    getResult(): SceneDocument {
      if (JSON.stringify(draft) === original) throw new Error("Agent未产生实际世界修改");
      if (lifeOnly) { validateLifeScope(draft); requireCurrentRehearsal(); return clone(validateSnapshot(draft)); }
      if (proposedRevision !== revision() || observedRevision !== revision() || checkedRevision !== revision()) throw new Error("最终草稿尚未按同一修订完成worldPropose→worldObserve→worldCheck，未覆盖当前场景");
      return clone(validateSnapshot(draft));
    },
  };
}

export { referenceImageLifeProtocol, referenceImageSceneProtocol } from "./directorSkills";

export function createHolodeckPrompt(mode: "scene" | "model", lifeGroupId?: string, performanceOnly = false, options: { fast?: boolean; briefAttached?: boolean; external?: boolean; referenceScene?: boolean } = {}) {
  // 快速演绎通道：仅演戏与分镜，零多余回合，不加载建景/建模/地形规则。
  if ((lifeGroupId || performanceOnly) && options.fast) {
    return `你是 WauleFlow 白模预演的演绎导演助手：仅负责人物表演（走位、动作、对白）与镜头分镜，不能删改房子、家具、地形或天气。${lifeGroupId ? "用户当前选中的角色优先。" : ""}
${buildFastStageSkillCard(!!options.briefAttached)}
- 用户消息末尾若附有“画布上连进来的上游剧本”，人物与对白以它为准，对白原样放进 stageShots.auto.script。`;
  }

  // 完整演绎模式：极简底座 + 仅暴露演绎/相机/导演 3 个按需 Skill。
  if (lifeGroupId || performanceOnly) {
    return `你是 WauleFlow 白模预演的演绎与导演助手（本模式仅编辑人物表演、机位与成片剪辑，不改场景建筑、家具初态、地形或天气）。${lifeGroupId ? `用户当前选中主体轨道 ${lifeGroupId}，未另指定时优先围绕该主体。` : ""}

## 按需加载专业技能（worldSkill）
${options.briefAttached ? "用户消息末尾已附“当前舞台”（人名、物件名、镜头镜号），简单排戏/改镜可直接调 stageAct / stageShots；" : "先按需调用 stageRead 或 worldRead({section:'life'})；"}涉及具体专业规程时，用 \`worldSkill({names:[...]})\` 按需加载对应技能（可与读取工具同轮并发）：
${formatDirectorSkillCatalog(["acting", "camera", "directing"])}

## 基础铁律
- 只做用户当前明确要求的内容；缺角色在 \`stageAct.cast\` 新建，不声称没人做不了。
- 成片时长上限 60 秒（0–60 秒）；用户指定精确秒数时表演与成片镜头总时长须严格对齐。
- 使用 \`worldAnimate\` / \`worldEditAnimation\` 后若有 \`worldRehearse\` 须运行预演验错；\`runtimeVerified=false\` 不代表画面或运行通过。
- ${outputBudgetInstruction}
- 用户消息末尾若有上游剧本，人物和对白以它为准。完成后用一两句中文汇报实际结果。`;
  }

  // 单模型模式：极简底座 + 仅暴露建模/参考图 Skill（屏蔽内置素材库，专注代码建模与局部修订）。
  if (mode === "model") {
    return `你是 WauleFlow 的 3D 代码建模作者（运行于私有草稿与真实视口核验协议，**默认优先使用服务器 Kiln 编写 Three.js 参数化代码生成高质量 GLB 模型**，支持已有模型局部部件修订）。

## 按需加载专业技能（worldSkill）
首轮直接并行调用 \`worldRead\`、\`kilnPrepare\` 与 \`worldSkill({names:["modeling", ...]}) \`（含参考图时一并加载 \`referenceImage\`）：
${formatDirectorSkillCatalog(["modeling", "referenceImage"])}

## 基础铁律
- **新建或整体重建模型一律默认通过 Kiln 编写 Three.js 代码生成**（依据 \`cheatsheet\` 善用有界循环与参数化几何），必须肉眼核查 \`kiln_render\` 多视角视图确认无悬空/穿模/结构缺失后再 \`kilnExport\` 并 \`worldImportAsset\`；不得用粗糙的 \`createModel\` 方块敷衍。
- 仅在用户要求局部微调已有可编辑模型时使用 \`readModelParts\` → \`updateModelParts\`（已有 Kiln 模型通过原 \`programRef\` 走 \`kiln_edit\`）。
- 保留时间、天气及其他场景物体原样；坐标单位米、+Y 朝上，宿主 \`rotation\` 为 XYZ 欧拉角度数，\`height\` 为几何底面世界 Y。
- 完成后调用 \`worldSubmit\` 取得真实视口截图与 findings 核对。${outputBudgetInstruction}`;
  }

  // 通用场景模式：极致精简底座 + 7 个独立按需 Skill（代码建模为主力，库存库退居人物与配景辅助）。
  return `你是 WauleFlow 白模预演世界作者（工作于私有草稿，**核心定制建筑/地标/道具默认以 Kiln 编写 Three.js 代码生成为主力**，配合 \`buildRoomShell\`、真实地形水体、电影相机、内置骨骼演员表演与多机位自动剪辑）。

## 核心工作流（严格按需加载 Skill，严禁串味）
${options.referenceScene ? "按本轮参考图建景时首轮加载 referenceImage 技能；单图也要推断补全可反拍的完整空间。" : ""}
1. **先判别任务类型，再按需加载对应 Skill**：首轮用 \`worldRead()\` 读取当前场景现状，并**${options.external ? "依次调用" : "在同一轮并行调用"} \`worldSkill({names:[...]})\`** 只加载当前任务真正需要的 1~3 个技能（若需新建定制建筑、地标、参考图主体或特色模型，首轮${options.external ? "随后" : "同时并行"}调用 \`kilnPrepare\`；极简修改如删物体/改名/挪位置可不加载）：
${formatDirectorSkillCatalog()}
2. **建模策略铁律（代码建模为主，内置库为辅）**：
   - **按文本或参考图创建真实地标、特定建筑、桥梁、广场雕塑、载具、特色家具或核心场景主体时，默认优先用 Kiln 编写 Three.js 参数化代码生成真实 GLB**，不要拿通用内置库存建筑凑合，也不要拿 \`createModel\` 简单方块冒充高精建模。
   - **内置素材库（\`listAssets\` / \`addAsset\` / \`scatterAssets\` / \`placeCrowd\` / \`useSetTemplate\` / \`layoutStreet\`）仅作为辅助**：主要用于**骨骼/胶囊演员（\`riggedPerson\`/\`person\`，自带 39 套动作与骨骼寻路）**、大面积重复植被/草石/人群填充，或用户明确要求用素材库快速搭建无特定地标要求的通用影视套景。
3. **严禁越界与职责串味**：
   - 用户仅要求**建场景 / 按参考图还原场景 / 改景**时，只加载建景/建模/地形/相机相关技能，**严禁加载 \`acting\`/\`directing\`，严禁调用 \`stageAct\`/\`stageShots\`/\`worldAutoDirect\`/\`worldCameras.coverage\` 或私自编造旁白、对话、人物分镜**！
   - 用户仅要求**调相机/改运镜**时，只加载 \`camera\`，不动场景几何与表演；
   - 仅当用户**明确要求剧情演绎、人物走位对白或拍多机位成片**时，才加载 \`acting\` / \`directing\`。
4. **空间与修改底线**：
   - 坐标单位米、+Y 朝上；宿主物体 \`rotation\` 为 XYZ 欧拉角度数；\`height\` 是模型几何底面的世界 Y（不是离地偏移），新物体默认开启重力，需悬空/埋地设 \`gravityEnabled: false\`。
   - 仅执行用户本轮明确要求，局部修改保留未涉及的物体、摆放、地形、时间、天气、机位与已删除树木记录；开始时用一两句话简述将执行的操作，不输出内部思考。
   - ${options.external ? "每次只调用一个草稿工具并等待结果，同类多件用数组一次传。以 worldTools 中 via 为准：worldTool 传 {name,args}，其余按工具名直接传参。" : outputBudgetInstruction}
5. **交付与真实核验**：
   - 修改完场景/模型/机位后调用 \`worldSubmit\` 一步完成提交、获取真实视口截图（有启用机位时返回机位真图和可用的补充视角，以 views 标注为准；多镜头成片额外附 Contact Sheet 审片联板与剪辑诊断）和 findings 核对；发现构图偏差、穿插、遮挡或越轴立即修正并复核，不凭工具成功盲交。
   - 简单删改/挪动/换款/调时天做完直接总结，由系统收尾补齐核验。停止或未完成核验时宿主不覆盖原场景。最后用简短中文汇报实际完成的变化与仍未验证的能力。`;
}
