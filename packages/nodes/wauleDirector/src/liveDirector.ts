import {
  cameraTrackSchema,
  filmAspect,
  filmFormats,
  getCameraBasis,
  getCameraFov,
  getCameraShotAt,
  getCamerasDuration,
  getContinuousCameraTracking,
  getProgramSegments,
  getTopShotFront,
  maxFilmSeconds,
  minFilmSeconds,
  minShotSeconds,
  numberProgramSegments,
  sampleContinuousCamera,
  shotSizeKinds,
  splitCameraShot,
  toFraming,
  type CameraFraming,
  type CameraShot,
  type CameraSubjectResolver,
  type CameraTracking,
  type SceneCamera,
} from "./cameraDocument";
import type { SceneDocument, SceneObject, Vector3Value } from "./sceneDocument";
import { findAxisCrossings, getRouteAxes, routeAxis } from "./shotCoverage";
import { isStageActor, stageLabels } from "./stageDirector";
import { footprintOf, sightProbeFor } from "./stageSeats";
import { cameraClear, performanceBeats, stagePoseAt, type PerformanceBeats } from "./stageShots";

/*
 * ACT: 多机位 Live 自动导播与电影剪辑语法引擎。
 * 复用 cameraDocument / stageShots / shotCoverage / stageSeats 的取景采样、表演节拍、姿态估算、射线遮挡与 180° 轴线判定，
 * 提供两大入口：
 *   1. pickLiveCameraAtTime：播放期间逐帧/定步实时评估切镜，带动态停留、防抖滞回与人工 1~9 接管冷却保护；
 *   2. autoDirectLiveProgram：离线综合表演节拍与可选 AI 节拍表，在现有启用机位间生成零黑场、带理由的成片剪辑轨。
 */

export type ShotSizeKind = (typeof shotSizeKinds)[number];

export type LiveCutKind =
  | "establish"
  | "dialogue"
  | "reaction"
  | "actionMatch"
  | "follow"
  | "climax"
  | "resolve";

export type DirectorBeat = {
  start: number;
  end: number;
  tension: number;
  focusActorId?: string;
  reactActorId?: string;
  purpose?: string;
  preferredSize?: ShotSizeKind;
  actionPeakAt?: number;
  line?: string;
};

export type LiveCutDecision = {
  shotNumber: number;
  start: number;
  end: number;
  cameraId: string;
  cameraName: string;
  reason: string;
  cutKind: LiveCutKind;
  crossesAxis?: boolean;
};

export type LiveActorPose = {
  at: { x: number; z: number };
  y?: number;
  facing?: { x: number; z: number };
  moving?: boolean;
};

export type LiveSightProbe = (aim: Vector3Value, camera: Vector3Value) => boolean;

export type LiveDirectorOptions = {
  beats?: readonly DirectorBeat[];
  pace?: number;
  minHoldSeconds?: number;
  maxHoldSeconds?: number;
  enableReactionShots?: boolean;
  enableActionCuts?: boolean;
  sight?: LiveSightProbe;
  poseAt?: (objectId: string, time: number) => LiveActorPose | undefined;
  createId?: () => string;
  duration?: number;
};

export type ScoreCameraContext = {
  time: number;
  beat?: DirectorBeat;
  cutKind?: LiveCutKind;
  targetActorId?: string;
  secondaryActorId?: string;
  desiredSize?: ShotSizeKind;
  tension?: number;
  previousCameraId?: string;
  previousFraming?: CameraFraming;
  previousSize?: ShotSizeKind;
  previousSubjectId?: string;
  axisLine?: readonly [PlanarPoint, PlanarPoint];
  lastAxisSide?: number;
  requireResetAxis?: boolean;
  sight?: LiveSightProbe;
  poseAt?: (objectId: string, time: number) => LiveActorPose | undefined;
  aspect?: number;
};

export type CameraMomentScore = {
  cameraId: string;
  cameraName: string;
  total: number;
  occluded: boolean;
  estimatedSize: ShotSizeKind;
  coverageRatio: number;
  facingAlignment: number;
  inFrame: boolean;
  crossesAxis: boolean;
  violates30Deg: boolean;
  isWideOrNeutral: boolean;
  axisSide: number;
  framing: CameraFraming;
  breakdown: {
    visibility: number;
    framing: number;
    facing: number;
    lensTension: number;
    subjectMatch: number;
    grammarPenalty: number;
  };
  reason: string;
};

export type LiveDirectorState = {
  activeCameraId?: string;
  lastCutTime: number;
  lastCutKind?: LiveCutKind;
  lastSubjectId?: string;
  lastAxisSide?: number;
  manualOverrideUntil?: number;
  reactionUntil?: number;
  reactionShownForBeat?: string;
  actionCutDoneForBeat?: string;
  recentCameraIds?: string[];
};

export type LiveCameraPickResult = {
  cameraId: string;
  cameraName: string;
  switched: boolean;
  reason: string;
  cutKind: LiveCutKind;
  crossesAxis: boolean;
  score: number;
  scores: CameraMomentScore[];
  beat?: DirectorBeat;
  nextState: LiveDirectorState;
};

export type AutoDirectSummary = {
  duration: number;
  shotCount: number;
  cameraCount: number;
  averageShotSeconds: number;
  axisCrossingCount: number;
  reactionCount: number;
  actionCutCount: number;
  text: string;
};

export type AutoDirectResult = {
  updatedCameras: SceneCamera[];
  decisions: LiveCutDecision[];
  summary: AutoDirectSummary;
};

type PlanarPoint = { x: number; z: number };
type ResolvedPose = { at: PlanarPoint; y: number; facing: PlanarPoint; moving: boolean };

type PlannedCut = {
  start: number;
  end: number;
  cameraId: string;
  cameraName: string;
  reason: string;
  cutKind: LiveCutKind;
  line?: string;
  crossesAxis?: boolean;
};

const sizeOrder: Record<ShotSizeKind, number> = {
  extremeWide: 0,
  wide: 1,
  medium: 2,
  close: 3,
  closeUp: 4,
};

const sizeLabels: Record<ShotSizeKind, string> = {
  extremeWide: "大全景",
  wide: "全景",
  medium: "中景",
  close: "近景",
  closeUp: "特写",
};

const axisNeutralDistance = 0.35;
const jumpCutAngleLimit = 30;
const highTensionActPattern = /开枪|射击|开火|爆炸|倒地|击打|挥砍|拔|冲|扑|翻滚|拍桌|摔|推开|起跳|格挡|逃跑|中招/;
const climaxLinePattern = /[？?！!…]["”’」』]?$/;
const defaultManualOverrideHold = 4;

// ACT: WeakMap 按文档引用缓存派生的表演节拍、动线轴与视线探针，确保 60fps 播放期间调用 pickLiveCameraAtTime 无重复扫描和几何装配开销。
const cachedPerformanceBeats = new WeakMap<SceneDocument, PerformanceBeats>();
const cachedDerivedBeats = new WeakMap<SceneDocument, DirectorBeat[]>();
const cachedSightProbes = new WeakMap<SceneDocument, LiveSightProbe>();
const cachedRouteAxes = new WeakMap<SceneDocument, Map<string, PlanarPoint[]>>();

function clamp(value: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

function roundTime(value: number) {
  return Math.round(Math.max(0, value) * 1000) / 1000;
}

function roundScore(value: number) {
  return Math.round(value * 100) / 100;
}

function dist2d(a: PlanarPoint, b: PlanarPoint) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function norm2d(x: number, z: number): PlanarPoint {
  const length = Math.hypot(x, z);
  return length > 1e-6 ? { x: x / length, z: z / length } : { x: 0, z: 1 };
}

function dot2d(a: PlanarPoint, b: PlanarPoint) {
  return a.x * b.x + a.z * b.z;
}

function dot3(a: Vector3Value, b: Vector3Value) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub3(a: Vector3Value, b: Vector3Value): Vector3Value {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function documentAspect(document: SceneDocument) {
  return filmFormats[document.film?.format ?? "16:9"] ?? filmAspect;
}

function getCachedPerformanceBeats(document: SceneDocument) {
  let cached = cachedPerformanceBeats.get(document);
  if (!cached) {
    cached = performanceBeats(document);
    cachedPerformanceBeats.set(document, cached);
  }
  return cached;
}

function getCachedSightProbe(document: SceneDocument) {
  let probe = cachedSightProbes.get(document);
  if (!probe) {
    probe = sightProbeFor(document);
    cachedSightProbes.set(document, probe);
  }
  return probe;
}

function getCachedRouteAxes(document: SceneDocument) {
  let routes = cachedRouteAxes.get(document);
  if (!routes) {
    routes = getRouteAxes(document);
    cachedRouteAxes.set(document, routes);
  }
  return routes;
}

function actorHeightOf(object: SceneObject) {
  const base = footprintOf(object.asset)?.height ?? 1.75;
  return Math.max(0.4, base * Math.max(0.2, object.scale.y));
}

function resolveActorPose(
  document: SceneDocument,
  objectId: string,
  time: number,
  poseAt?: LiveDirectorOptions["poseAt"],
): ResolvedPose | undefined {
  const fallback = stagePoseAt(document, objectId, time);
  const custom = poseAt?.(objectId, time);
  if (!custom && !fallback) return undefined;
  return {
    at: custom?.at ?? fallback!.at,
    y: custom?.y ?? fallback?.y ?? 0,
    facing: custom?.facing ? norm2d(custom.facing.x, custom.facing.z) : fallback?.facing ?? { x: 0, z: 1 },
    moving: custom?.moving ?? fallback?.moving ?? false,
  };
}

function actorFocusPoint(
  document: SceneDocument,
  objectId: string,
  time: number,
  poseAt?: LiveDirectorOptions["poseAt"],
): { aim: Vector3Value; pose: ResolvedPose; height: number; object: SceneObject } | undefined {
  const object = document.objects.find(item => item.id === objectId);
  if (!object) return undefined;
  const pose = resolveActorPose(document, objectId, time, poseAt);
  if (!pose) return undefined;
  const height = actorHeightOf(object);
  return {
    aim: { x: pose.at.x, y: pose.y + height * 0.82, z: pose.at.z },
    pose,
    height,
    object,
  };
}

function createSubjectResolver(
  document: SceneDocument,
  time: number,
  poseAt?: LiveDirectorOptions["poseAt"],
): CameraSubjectResolver {
  return (track: CameraTracking) => {
    if (track.objectId) {
      const info = actorFocusPoint(document, track.objectId, time, poseAt);
      if (!info) return undefined;
      if (!track.point) return info.aim;
      const forward = info.pose.facing;
      const right = { x: forward.z, z: -forward.x };
      return {
        x: info.pose.at.x + right.x * track.point.x + forward.x * track.point.z,
        y: info.pose.y + track.point.y,
        z: info.pose.at.z + right.z * track.point.x + forward.z * track.point.z,
      };
    }
    return track.point ? { ...track.point } : undefined;
  };
}

function classifyShotSize(visibleHeight: number, subjectHeight: number): ShotSizeKind {
  const ratio = visibleHeight / Math.max(0.2, subjectHeight);
  if (ratio >= 2.4) return "extremeWide";
  if (ratio >= 0.95) return "wide";
  if (ratio >= 0.52) return "medium";
  if (ratio >= 0.28) return "close";
  return "closeUp";
}

function estimateFramingSizeForPoint(
  framing: CameraFraming,
  subjectPoint: Vector3Value,
  subjectHeight: number,
  aspect: number,
): { size: ShotSizeKind; coverageRatio: number; depth: number; nx: number; ny: number; inFrame: boolean } {
  const basis = getCameraBasis(framing);
  const delta = sub3(subjectPoint, framing.position);
  const depth = dot3(delta, basis.forward);
  const vFov = getCameraFov(framing.focalLength, aspect) * Math.PI / 180;
  const halfHeight = Math.max(0.01, Math.max(0.25, depth) * Math.tan(vFov / 2));
  const halfWidth = Math.max(0.01, halfHeight * aspect);
  const nx = Math.abs(dot3(delta, basis.right)) / halfWidth;
  const ny = Math.abs(dot3(delta, basis.up)) / halfHeight;
  const inFrame = depth > 0.25 && nx <= 1.0 && ny <= 1.0;
  const visibleHeight = halfHeight * 2;
  const size = classifyShotSize(visibleHeight, subjectHeight);
  const coverageRatio = clamp(subjectHeight / visibleHeight, 0, 2.5);
  return { size, coverageRatio: roundScore(coverageRatio), depth, nx, ny, inFrame };
}

function computeAxisSide(axis: readonly [PlanarPoint, PlanarPoint], point: PlanarPoint): { distance: number; side: number; neutral: boolean } {
  const [a, b] = axis;
  const length = dist2d(a, b);
  if (length < 0.25) return { distance: 0, side: 0, neutral: true };
  const distance = ((b.x - a.x) * (point.z - a.z) - (b.z - a.z) * (point.x - a.x)) / length;
  const neutral = Math.abs(distance) < axisNeutralDistance;
  return { distance, side: neutral ? 0 : Math.sign(distance), neutral };
}

function horizontalAngleBetween(origin: PlanarPoint, a: PlanarPoint, b: PlanarPoint) {
  const va = norm2d(a.x - origin.x, a.z - origin.z);
  const vb = norm2d(b.x - origin.x, b.z - origin.z);
  return Math.acos(clamp(dot2d(va, vb), -1, 1)) * 180 / Math.PI;
}

function purposeToCutKind(purpose?: string, tension = 0.5): LiveCutKind {
  const text = (purpose ?? "").toLowerCase();
  if (/establish|开场|交代|全景/.test(text)) return "establish";
  if (/react|反应|听者/.test(text)) return "reaction";
  if (/action|动作|打斗|切点/.test(text)) return "actionMatch";
  if (/follow|跟拍|移动|行走/.test(text)) return "follow";
  if (/climax|高潮|冲突|爆发/.test(text)) return "climax";
  if (/resolve|收尾|落幅|结束/.test(text)) return "resolve";
  if (/dialogue|对话|台词|说话/.test(text)) return "dialogue";
  if (tension >= 0.82) return "climax";
  if (tension <= 0.25) return "establish";
  return "dialogue";
}

function desiredSizeForBeat(beat?: DirectorBeat, cutKind?: LiveCutKind, tension = 0.5): ShotSizeKind {
  if (beat?.preferredSize) return beat.preferredSize;
  const kind = cutKind ?? purposeToCutKind(beat?.purpose, tension);
  if (kind === "establish" || kind === "resolve") return "wide";
  if (kind === "reaction") return tension >= 0.65 ? "closeUp" : "close";
  if (kind === "climax") return "closeUp";
  if (kind === "actionMatch") return tension >= 0.7 ? "medium" : "wide";
  if (kind === "follow") return "medium";
  if (tension >= 0.72) return "closeUp";
  if (tension >= 0.45) return "close";
  return "medium";
}

function beatKey(beat: DirectorBeat) {
  return `${roundTime(beat.start)}:${roundTime(beat.end)}:${beat.focusActorId ?? ""}:${beat.purpose ?? ""}`;
}

function canonicalAxisPair(
  document: SceneDocument,
  firstId: string,
  secondId: string,
  time: number,
  poseAt?: LiveDirectorOptions["poseAt"],
): readonly [PlanarPoint, PlanarPoint] | undefined {
  // 按稳定 ID 顺序固定轴线方向，避免正反打/反应镜主客互换时轴线法向翻转导致误判越轴。
  const [aId, bId] = firstId < secondId ? [firstId, secondId] : [secondId, firstId];
  const first = resolveActorPose(document, aId, time, poseAt)?.at;
  const second = resolveActorPose(document, bId, time, poseAt)?.at;
  if (first && second && dist2d(first, second) >= 0.3) return [first, second];
  return undefined;
}

function findPrimaryAxisPair(
  document: SceneDocument,
  cameras: readonly SceneCamera[],
  time: number,
  targetActorId?: string,
  secondaryActorId?: string,
  poseAt?: LiveDirectorOptions["poseAt"],
): readonly [PlanarPoint, PlanarPoint] | undefined {
  if (targetActorId && secondaryActorId && targetActorId !== secondaryActorId) {
    const pair = canonicalAxisPair(document, targetActorId, secondaryActorId, time, poseAt);
    if (pair) return pair;
  }

  // 与 findAxisCrossings 保持同源：优先采用双人机位跟踪最多的那一对人物连线，否则单人采用动线轴。
  const counts = new Map<string, number>();
  for (const camera of cameras) {
    if (camera.enabled === false) continue;
    for (const id of [camera.track?.objectId, ...(camera.shots ?? []).map(shot => shot.track?.objectId)]) {
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const trackedActors = [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => document.objects.find(item => item.id === id))
    .filter((item): item is SceneObject => !!item && isStageActor(item));

  if (trackedActors.length === 2) {
    const pair = canonicalAxisPair(document, trackedActors[0]!.id, trackedActors[1]!.id, time, poseAt);
    if (pair) return pair;
  }

  const soloId = targetActorId ?? (trackedActors.length === 1 ? trackedActors[0]!.id : undefined);
  if (soloId) {
    const route = getCachedRouteAxes(document).get(soloId);
    const axis = route ? routeAxis(route) : undefined;
    if (axis) return axis;
    const pose = resolveActorPose(document, soloId, time, poseAt);
    if (pose?.moving) {
      return [pose.at, { x: pose.at.x + pose.facing.x * 2, z: pose.at.z + pose.facing.z * 2 }];
    }
  }
  return undefined;
}

function visibleActorsOf(document: SceneDocument) {
  return document.objects.filter(object => object.visible && isStageActor(object));
}

function crowdCentroid(
  document: SceneDocument,
  time: number,
  poseAt?: LiveDirectorOptions["poseAt"],
): { aim: Vector3Value; actors: { id: string; aim: Vector3Value; height: number }[] } {
  const actors = visibleActorsOf(document).flatMap(object => {
    const info = actorFocusPoint(document, object.id, time, poseAt);
    return info ? [{ id: object.id, aim: info.aim, height: info.height }] : [];
  });
  if (!actors.length) {
    return { aim: { ...document.view.target }, actors: [] };
  }
  const sum = actors.reduce(
    (acc, item) => ({ x: acc.x + item.aim.x, y: acc.y + item.aim.y, z: acc.z + item.aim.z }),
    { x: 0, y: 0, z: 0 },
  );
  return {
    aim: { x: sum.x / actors.length, y: sum.y / actors.length, z: sum.z / actors.length },
    actors,
  };
}

function nearestOtherActor(
  document: SceneDocument,
  actorId: string,
  time: number,
  within: number,
  poseAt?: LiveDirectorOptions["poseAt"],
) {
  const self = resolveActorPose(document, actorId, time, poseAt)?.at;
  if (!self) return undefined;
  let bestId: string | undefined;
  let bestDistance = within;
  for (const object of visibleActorsOf(document)) {
    if (object.id === actorId) continue;
    const other = resolveActorPose(document, object.id, time, poseAt)?.at;
    if (!other) continue;
    const distance = dist2d(self, other);
    if (distance <= bestDistance) {
      bestDistance = distance;
      bestId = object.id;
    }
  }
  return bestId;
}

function estimateTalkTension(text: string, duration: number) {
  const trimmed = text.trim();
  let tension = 0.48;
  if (/[！!]/.test(trimmed)) tension += 0.24;
  else if (/[？?]/.test(trimmed)) tension += 0.16;
  else if (/…|\.{3}/.test(trimmed)) tension += 0.12;
  if (duration < 2.2) tension += 0.12;
  else if (duration > 6) tension -= 0.06;
  return clamp(roundScore(tension), 0.25, 0.92);
}

function estimateActTension(label: string) {
  if (highTensionActPattern.test(label)) return 0.88;
  return 0.68;
}

function normalizeBeat(beat: DirectorBeat, maxDuration: number): DirectorBeat | undefined {
  const start = roundTime(clamp(beat.start, 0, maxDuration));
  const end = roundTime(clamp(beat.end, 0, maxDuration));
  if (end - start < minShotSeconds) return undefined;
  return {
    ...beat,
    start,
    end,
    tension: clamp(beat.tension, 0, 1),
    ...(beat.actionPeakAt !== undefined ? { actionPeakAt: roundTime(clamp(beat.actionPeakAt, start, end)) } : {}),
    ...(beat.line?.trim() ? { line: beat.line.trim().slice(0, 500) } : {}),
  };
}

/**
 * 动态最短/理想/最长停留时长（电影情绪节奏曲线）：
 * - 低张力文戏（tension≈0）：~2.5–5s 停留呼吸；
 * - 高张力冲突/动作（tension≈1）：~0.8–2s 快切推进。
 */
export function computeHoldWindow(
  tension: number,
  options?: Pick<LiveDirectorOptions, "pace" | "minHoldSeconds" | "maxHoldSeconds">,
): { minHold: number; idealHold: number; maxHold: number } {
  const t = clamp(tension, 0, 1);
  const pace = clamp(options?.pace ?? 1, 0.4, 2.5);
  const dynamicMin = (3.4 - 2.55 * t) * pace;
  const dynamicMax = (6.8 - 4.4 * t) * pace;
  const minFloor = options?.minHoldSeconds !== undefined
    ? Math.max(minShotSeconds, options.minHoldSeconds)
    : Math.max(minShotSeconds, clamp(dynamicMin, 0.75, 5.2));
  // 显式给出 minHoldSeconds 时仍随高张力略微收缩，避免动作戏完全失去节奏弹性；同时不低于 minShotSeconds。
  const minHold = options?.minHoldSeconds !== undefined
    ? roundTime(Math.max(minShotSeconds, minFloor * (1 - 0.35 * t)))
    : roundTime(minFloor);
  const rawMax = options?.maxHoldSeconds !== undefined
    ? Math.max(minHold + 0.5, options.maxHoldSeconds)
    : Math.max(minHold + 0.8, clamp(dynamicMax, 1.8, 10));
  const maxHold = roundTime(rawMax);
  const idealHold = roundTime(clamp(minHold + (maxHold - minHold) * 0.45, minHold, maxHold));
  return { minHold, idealHold, maxHold };
}

/**
 * 综合场景现有表演节拍（performanceBeats）与可选 AI 导演节拍表，生成覆盖 [0, duration] 的结构化导演节拍序列。
 */
export function deriveDirectorBeats(
  document: SceneDocument,
  options: Pick<LiveDirectorOptions, "beats" | "duration" | "pace" | "poseAt"> = {},
): DirectorBeat[] {
  const rawBeats = getCachedPerformanceBeats(document);
  const labels = stageLabels(document);
  const enabledCameras = (document.cameras ?? []).filter(camera => camera.enabled !== false);
  const customEnd = Math.max(0, ...(options.beats ?? []).map(item => item.end));
  const camerasEnd = getCamerasDuration(enabledCameras);
  const targetDuration = clamp(
    options.duration && options.duration > 0
      ? options.duration
      : Math.max(customEnd, rawBeats.end, camerasEnd) || minFilmSeconds,
    Math.max(2, minShotSeconds),
    maxFilmSeconds,
  );

  // 未传自定义参数时走文档缓存，便于逐帧实时导播快速查询。
  const canUseCache = !options.beats?.length && !options.duration && !options.pace && !options.poseAt;
  if (canUseCache) {
    const cached = cachedDerivedBeats.get(document);
    if (cached) return cached;
  }

  const pace = clamp(options.pace ?? 1, 0.4, 2.5);
  const customBeats: DirectorBeat[] = [];
  if (options.beats?.length) {
    for (const beat of options.beats) {
      const clean = normalizeBeat(beat, targetDuration);
      if (clean) customBeats.push(clean);
    }
    customBeats.sort((a, b) => a.start - b.start || a.end - b.end);
  }

  // 从 performanceBeats（台词、动作、移动）自动推导基础剧情节拍，用于单独运行或填补外部 beats 的空白时段。
  const baseBeats: DirectorBeat[] = [];
  const talks = rawBeats.talks;
  const acts = rawBeats.acts;
  const moves = rawBeats.moves;

  const pushMoveOrAmbient = (from: number, to: number) => {
    let cursor = from;
    const windowMoves = moves.filter(item => item.end > from + 0.2 && item.start < to - 0.2);
    if (windowMoves.length) {
      for (const move of windowMoves) {
        const start = Math.max(cursor, move.start);
        const end = Math.min(to, move.end);
        if (end - start < minShotSeconds) continue;
        if (start - cursor >= 0.5) {
          baseBeats.push({
            start: roundTime(cursor),
            end: roundTime(start),
            tension: 0.26,
            focusActorId: move.objectId,
            purpose: cursor < 0.2 ? "establish" : "follow",
            preferredSize: cursor < 0.2 ? "wide" : "medium",
          });
        }
        const p0 = resolveActorPose(document, move.objectId, start, options.poseAt)?.at;
        const p1 = resolveActorPose(document, move.objectId, end, options.poseAt)?.at;
        const speed = p0 && p1 ? dist2d(p0, p1) / Math.max(0.2, end - start) : 1.4;
        const tension = clamp(roundScore(0.32 + Math.max(0, speed - 1.2) * 0.14), 0.3, 0.78);
        baseBeats.push({
          start: roundTime(start),
          end: roundTime(end),
          tension,
          focusActorId: move.objectId,
          purpose: "follow",
          preferredSize: speed > 3 ? "wide" : "medium",
        });
        cursor = end;
      }
    }
    if (to - cursor >= minShotSeconds) {
      const actors = visibleActorsOf(document);
      const isOpening = cursor <= 0.1 && from <= 0.1;
      const isEnding = to >= targetDuration - 0.15;
      baseBeats.push({
        start: roundTime(cursor),
        end: roundTime(to),
        tension: isOpening ? 0.2 : isEnding ? 0.24 : 0.32,
        ...(actors[0] ? { focusActorId: actors[0].id } : {}),
        ...(actors[1] ? { reactActorId: actors[1].id } : {}),
        purpose: isOpening ? "establish" : isEnding ? "resolve" : "dialogue",
        preferredSize: isOpening || isEnding ? "wide" : "medium",
      });
    }
  };

  const pushGapBeats = (from: number, to: number) => {
    if (to - from < minShotSeconds) return;
    const windowActs = acts.filter(item => item.end > from + 0.15 && item.start < to - 0.15);
    let cursor = from;
    for (const act of windowActs) {
      const start = Math.max(cursor, act.start);
      const end = Math.min(to, act.end);
      if (end - start < minShotSeconds) continue;
      if (start - cursor >= 0.4) pushMoveOrAmbient(cursor, start);
      const tension = estimateActTension(act.label);
      const reactActorId = nearestOtherActor(document, act.objectId, start, 6, options.poseAt);
      baseBeats.push({
        start: roundTime(start),
        end: roundTime(end),
        tension,
        focusActorId: act.objectId,
        ...(reactActorId ? { reactActorId } : {}),
        purpose: tension >= 0.8 ? "climax" : "action",
        preferredSize: tension >= 0.8 ? "close" : "medium",
        actionPeakAt: roundTime(start + (end - start) * 0.5),
      });
      cursor = end;
    }
    if (to - cursor >= minShotSeconds) pushMoveOrAmbient(cursor, to);
  };

  let cursor = 0;
  const firstTalkStart = talks[0]?.start ?? targetDuration;
  if (firstTalkStart >= 1.4 && talks.length) {
    const openingEnd = Math.min(firstTalkStart, roundTime(3.2 * pace), targetDuration);
    const actors = visibleActorsOf(document);
    baseBeats.push({
      start: 0,
      end: openingEnd,
      tension: 0.2,
      ...(actors[0] ? { focusActorId: actors[0].id } : {}),
      ...(actors[1] ? { reactActorId: actors[1].id } : {}),
      purpose: "establish",
      preferredSize: "wide",
    });
    cursor = openingEnd;
  }

  for (const [index, talk] of talks.entries()) {
    const next = talks[index + 1];
    const start = Math.max(cursor, talk.start);
    if (start >= targetDuration - minShotSeconds) break;
    const stop = Math.min(targetDuration, talk.end, next && next.start > start ? next.start : talk.end);
    if (stop - start < minShotSeconds) continue;
    if (start > cursor + 0.05) pushGapBeats(cursor, start);

    const speakerName = labels.get(talk.objectId) ?? document.objects.find(item => item.id === talk.objectId)?.name ?? "";
    const reactActorId = talk.target && talk.target !== talk.objectId
      ? talk.target
      : nearestOtherActor(document, talk.objectId, start, 6, options.poseAt);
    const tension = estimateTalkTension(talk.text, stop - start);
    const overlapAct = acts.find(act => act.start < stop && act.end > start);
    baseBeats.push({
      start: roundTime(start),
      end: roundTime(stop),
      tension: overlapAct ? Math.max(tension, estimateActTension(overlapAct.label)) : tension,
      focusActorId: talk.objectId,
      ...(reactActorId ? { reactActorId } : {}),
      purpose: "dialogue",
      preferredSize: tension >= 0.72 ? "closeUp" : stop - start < 2.2 ? "medium" : "close",
      ...(overlapAct ? { actionPeakAt: roundTime(clamp(overlapAct.start + (overlapAct.end - overlapAct.start) * 0.5, start, stop)) } : {}),
      ...(talk.text ? { line: `${speakerName ? `${speakerName}：` : ""}${talk.text}`.slice(0, 500) } : {}),
    });
    cursor = stop;
  }

  if (targetDuration - cursor >= minShotSeconds) {
    const hasLateClimax = [...acts, ...talks].some(item => item.end > targetDuration - 4);
    const resolveSeconds = targetDuration - cursor >= 5 && !hasLateClimax ? Math.min(2.8 * pace, targetDuration - cursor) : 0;
    if (targetDuration - resolveSeconds - cursor >= minShotSeconds) {
      pushGapBeats(cursor, targetDuration - resolveSeconds);
    }
    if (resolveSeconds >= minShotSeconds) {
      const actors = visibleActorsOf(document);
      baseBeats.push({
        start: roundTime(targetDuration - resolveSeconds),
        end: roundTime(targetDuration),
        tension: 0.22,
        ...(actors[0] ? { focusActorId: actors[0].id } : {}),
        ...(actors[1] ? { reactActorId: actors[1].id } : {}),
        purpose: "resolve",
        preferredSize: "wide",
      });
    }
  }

  // 若仍然为空（纯静态场景无任何表演轨），构造经典三段起承转合节奏节拍。
  if (!baseBeats.length) {
    const actors = visibleActorsOf(document);
    const firstActor = actors[0]?.id;
    const secondActor = actors[1]?.id;
    const openEnd = roundTime(Math.min(targetDuration * 0.3, 3.5 * pace));
    const closeStart = roundTime(Math.max(openEnd + minShotSeconds, targetDuration - Math.min(targetDuration * 0.25, 3 * pace)));
    if (openEnd >= minShotSeconds) {
      baseBeats.push({
        start: 0,
        end: openEnd,
        tension: 0.22,
        ...(firstActor ? { focusActorId: firstActor } : {}),
        ...(secondActor ? { reactActorId: secondActor } : {}),
        purpose: "establish",
        preferredSize: "wide",
      });
    }
    if (closeStart - openEnd >= minShotSeconds) {
      baseBeats.push({
        start: openEnd,
        end: closeStart,
        tension: 0.52,
        ...(firstActor ? { focusActorId: firstActor } : {}),
        ...(secondActor ? { reactActorId: secondActor } : {}),
        purpose: "dialogue",
        preferredSize: "close",
      });
    }
    if (targetDuration - closeStart >= minShotSeconds) {
      baseBeats.push({
        start: closeStart,
        end: roundTime(targetDuration),
        tension: 0.24,
        ...(firstActor ? { focusActorId: firstActor } : {}),
        ...(secondActor ? { reactActorId: secondActor } : {}),
        purpose: "resolve",
        preferredSize: "wide",
      });
    }
  }

  // 合并策略：外部 AI 导演节拍（customBeats）优先级最高，其未覆盖的时间空档由表演节拍（baseBeats）无缝裁剪补全。
  const generated: DirectorBeat[] = [];
  if (customBeats.length) {
    // 消除外部 beats 内部重叠，按开始时间依次收口
    const cleanCustom: DirectorBeat[] = [];
    for (const beat of customBeats) {
      const prev = cleanCustom.at(-1);
      const start = prev ? Math.max(prev.end, beat.start) : beat.start;
      if (beat.end - start < minShotSeconds) continue;
      cleanCustom.push({ ...beat, start: roundTime(start) });
    }
    const pushBaseWindow = (from: number, to: number) => {
      if (to - from < minShotSeconds) return;
      for (const base of baseBeats) {
        const start = Math.max(from, base.start);
        const end = Math.min(to, base.end);
        if (end - start < minShotSeconds) continue;
        generated.push({
          ...base,
          start: roundTime(start),
          end: roundTime(end),
          ...(base.actionPeakAt !== undefined ? { actionPeakAt: roundTime(clamp(base.actionPeakAt, start, end)) } : {}),
        });
      }
    };
    let filledUntil = 0;
    for (const custom of cleanCustom) {
      if (custom.start - filledUntil >= minShotSeconds) pushBaseWindow(filledUntil, custom.start);
      generated.push(custom);
      filledUntil = Math.max(filledUntil, custom.end);
    }
    if (targetDuration - filledUntil >= minShotSeconds) pushBaseWindow(filledUntil, targetDuration);
  } else {
    generated.push(...baseBeats);
  }

  generated.sort((a, b) => a.start - b.start || a.end - b.end);
  if (canUseCache) cachedDerivedBeats.set(document, generated);
  return generated;
}

function findBeatAt(beats: readonly DirectorBeat[], time: number): DirectorBeat | undefined {
  const exact = beats.find(beat => time >= beat.start - 1e-4 && time < beat.end + 1e-4);
  if (exact) return exact;
  if (!beats.length) return undefined;
  return time < beats[0]!.start ? beats[0] : beats.at(-1);
}

/**
 * 多机位实时评分函数：综合可见性遮挡、主体画幅占比与景别匹配、人物正/侧脸朝向、焦段与情绪张力匹配、
 * 是否正对焦点角色或听者，以及 30° 防跳切与 180° 轴线守恒。
 */
export function scoreCameraForMoment(
  document: SceneDocument,
  camera: SceneCamera,
  context: ScoreCameraContext,
): CameraMomentScore {
  const aspect = context.aspect && context.aspect > 0 ? context.aspect : documentAspect(document);
  const resolve = createSubjectResolver(document, context.time, context.poseAt);
  const framing = sampleContinuousCamera(camera, context.time, resolve);
  const tension = clamp(context.tension ?? context.beat?.tension ?? 0.5, 0, 1);
  const cutKind = context.cutKind ?? purposeToCutKind(context.beat?.purpose, tension);
  const desiredSize = context.desiredSize ?? desiredSizeForBeat(context.beat, cutKind, tension);

  if (camera.enabled === false) {
    return {
      cameraId: camera.id,
      cameraName: camera.name,
      total: -1000,
      occluded: true,
      estimatedSize: "medium",
      coverageRatio: 0,
      facingAlignment: 0,
      inFrame: false,
      crossesAxis: false,
      violates30Deg: false,
      isWideOrNeutral: false,
      axisSide: 0,
      framing,
      breakdown: { visibility: -1000, framing: 0, facing: 0, lensTension: 0, subjectMatch: 0, grammarPenalty: 0 },
      reason: "机位已禁用",
    };
  }

  const labels = stageLabels(document);
  const targetActorId = context.targetActorId ?? context.beat?.focusActorId;
  const secondaryActorId = context.secondaryActorId ?? context.beat?.reactActorId;
  const primaryInfo = targetActorId ? actorFocusPoint(document, targetActorId, context.time, context.poseAt) : undefined;
  const secondaryInfo = secondaryActorId && secondaryActorId !== targetActorId
    ? actorFocusPoint(document, secondaryActorId, context.time, context.poseAt)
    : undefined;
  const crowd = primaryInfo ? undefined : crowdCentroid(document, context.time, context.poseAt);
  const subjectAim = primaryInfo?.aim ?? crowd?.aim ?? framing.target;
  const subjectHeight = primaryInfo?.height ?? 1.75;

  // 1. 画幅占比与景别匹配（-42 .. +28）
  const metrics = estimateFramingSizeForPoint(framing, subjectAim, subjectHeight, aspect);
  const sizeStepDiff = Math.abs(sizeOrder[metrics.size] - sizeOrder[desiredSize]);
  const sizeMatchScore = sizeStepDiff === 0 ? 20 : sizeStepDiff === 1 ? 12 : sizeStepDiff === 2 ? 3 : -8;
  let compositionScore = 0;
  if (!metrics.inFrame) {
    compositionScore = -34;
  } else if (metrics.nx <= 0.65 && metrics.ny <= 0.72) {
    compositionScore = 8;
  } else if (metrics.nx <= 0.88 && metrics.ny <= 0.9) {
    compositionScore = 3;
  } else {
    compositionScore = -6;
  }
  const framingScore = sizeMatchScore + compositionScore;

  // 2. 可见性遮挡检测（-65 .. +24）
  let occluded = false;
  if (context.sight) {
    occluded = !cameraClear(context.sight, subjectAim, framing.position);
  }
  let visibilityScore = occluded ? -65 : 24;
  if (metrics.depth < 0.45) visibilityScore -= 22;

  // 3. 人物正/侧脸朝向评分（-14 .. +16）
  let facingAlignment = 0;
  let facingScore = 4;
  if (primaryInfo) {
    const toCamera = norm2d(framing.position.x - primaryInfo.pose.at.x, framing.position.z - primaryInfo.pose.at.z);
    facingAlignment = roundScore(dot2d(primaryInfo.pose.facing, toCamera));
    if (facingAlignment >= 0.45 && facingAlignment <= 0.96) {
      // 3/4 正侧脸（约 16°–63°）：最具立体感与电影感。
      facingScore = 16;
    } else if (facingAlignment > 0.96) {
      facingScore = 13;
    } else if (facingAlignment >= 0.1) {
      facingScore = 6;
    } else if (facingAlignment >= -0.3) {
      facingScore = cutKind === "follow" ? 2 : -3;
    } else {
      const toleratesBack = metrics.size === "extremeWide" || metrics.size === "wide" || cutKind === "follow";
      facingScore = toleratesBack ? -2 : -14;
    }
  }

  // 4. 焦段与当前情绪张力匹配（-6 .. +14）
  const isKineticAction = cutKind === "actionMatch" || cutKind === "follow";
  const idealFocal = isKineticAction && tension >= 0.65
    ? 32
    : desiredSize === "extremeWide"
      ? 24
      : desiredSize === "wide"
        ? 30
        : 28 + tension * 58;
  const focalLogDiff = Math.abs(Math.log(Math.max(12, framing.focalLength) / Math.max(12, idealFocal)));
  const lensTensionScore = roundScore(clamp(14 - focalLogDiff * 16, -6, 14));

  // 5. 是否正对焦点角色或听者（-10 .. +20）
  let subjectMatchScore = 0;
  const activeTrack = getContinuousCameraTracking(camera, context.time);
  const targetLabel = targetActorId ? labels.get(targetActorId) : undefined;
  const secondaryInFrame = secondaryInfo
    ? estimateFramingSizeForPoint(framing, secondaryInfo.aim, secondaryInfo.height, aspect).inFrame
    : false;

  if (targetActorId) {
    if (activeTrack?.objectId === targetActorId) {
      subjectMatchScore += 18;
    } else if (activeTrack?.objectId && activeTrack.objectId !== targetActorId) {
      // 跟拍着别人：若只是全景涵盖双方则温和减分，否则明显偏题。
      subjectMatchScore += metrics.inFrame && (metrics.size === "wide" || metrics.size === "extremeWide") ? -2 : -10;
    } else {
      const targetDistance = Math.hypot(
        framing.target.x - subjectAim.x,
        framing.target.y - subjectAim.y,
        framing.target.z - subjectAim.z,
      );
      if (metrics.inFrame && targetDistance < 1.2) subjectMatchScore += 14;
      else if (metrics.inFrame && Math.hypot(metrics.nx, metrics.ny) < 0.5) subjectMatchScore += 10;
      else if (metrics.inFrame) subjectMatchScore += 3;
      else subjectMatchScore -= 8;
    }
    if (targetLabel && camera.name.includes(targetLabel) && metrics.inFrame) subjectMatchScore += 3;
  } else if (crowd && crowd.actors.length > 0) {
    const visibleCount = crowd.actors.filter(actor => estimateFramingSizeForPoint(framing, actor.aim, actor.height, aspect).inFrame).length;
    subjectMatchScore += roundScore((visibleCount / crowd.actors.length) * 16);
  }

  const wantsWideTwoShot = cutKind === "establish" || cutKind === "resolve" || desiredSize === "wide" || desiredSize === "extremeWide";
  if (wantsWideTwoShot && secondaryInfo && metrics.inFrame && secondaryInFrame) {
    subjectMatchScore += 14;
  }
  subjectMatchScore = clamp(subjectMatchScore, -12, 24);

  // 6. 电影剪辑语法守恒：30° 防跳切 & 180° 轴线守恒
  let grammarPenalty = 0;
  let violates30Deg = false;
  let crossesAxis = false;
  let axisSide = 0;
  let isWideOrNeutral = metrics.size === "extremeWide" || metrics.size === "wide";

  const sameSubject = targetActorId ? context.previousSubjectId === targetActorId : !context.previousSubjectId;
  if (
    context.previousCameraId
    && context.previousCameraId !== camera.id
    && context.previousFraming
    && sameSubject
  ) {
    const pivot = primaryInfo?.pose.at ?? { x: subjectAim.x, z: subjectAim.z };
    const angleDeg = horizontalAngleBetween(pivot, context.previousFraming.position, framing.position);
    const prevSizeIdx = context.previousSize ? sizeOrder[context.previousSize] : sizeOrder[metrics.size];
    const focalRatio = Math.max(
      framing.focalLength / Math.max(12, context.previousFraming.focalLength),
      context.previousFraming.focalLength / Math.max(12, framing.focalLength),
    );
    if (angleDeg < jumpCutAngleLimit && Math.abs(sizeOrder[metrics.size] - prevSizeIdx) <= 1 && focalRatio < 1.45) {
      violates30Deg = true;
      grammarPenalty -= 34;
    } else if (angleDeg >= 35 && angleDeg <= 135) {
      grammarPenalty += 4;
    }
  }

  if (context.axisLine) {
    const axisResult = computeAxisSide(context.axisLine, framing.position);
    axisSide = axisResult.side;
    if (axisResult.neutral) isWideOrNeutral = true;
    if (
      context.lastAxisSide
      && context.lastAxisSide !== 0
      && axisResult.side !== 0
      && axisResult.side !== context.lastAxisSide
    ) {
      crossesAxis = true;
      grammarPenalty -= 48;
    }
    if (context.requireResetAxis && isWideOrNeutral && !occluded) {
      grammarPenalty += 24;
    }
  }

  const total = roundScore(visibilityScore + framingScore + facingScore + lensTensionScore + subjectMatchScore + grammarPenalty);

  // 合成精炼可读的中文评分理由
  const reason = buildMomentReason({
    cutKind,
    size: metrics.size,
    targetLabel,
    occluded,
    inFrame: metrics.inFrame,
    facingAlignment,
    crossesAxis,
    violates30Deg,
    isReset: !!context.requireResetAxis && isWideOrNeutral && !crossesAxis,
    hasBoth: !!secondaryInfo && metrics.inFrame && secondaryInFrame,
  });

  return {
    cameraId: camera.id,
    cameraName: camera.name,
    total,
    occluded,
    estimatedSize: metrics.size,
    coverageRatio: metrics.coverageRatio,
    facingAlignment,
    inFrame: metrics.inFrame,
    crossesAxis,
    violates30Deg,
    isWideOrNeutral,
    axisSide,
    framing,
    breakdown: {
      visibility: roundScore(visibilityScore),
      framing: roundScore(framingScore),
      facing: roundScore(facingScore),
      lensTension: roundScore(lensTensionScore),
      subjectMatch: roundScore(subjectMatchScore),
      grammarPenalty: roundScore(grammarPenalty),
    },
    reason,
  };
}

function buildMomentReason(info: {
  cutKind: LiveCutKind;
  size: ShotSizeKind;
  targetLabel?: string;
  occluded: boolean;
  inFrame: boolean;
  facingAlignment: number;
  crossesAxis: boolean;
  violates30Deg: boolean;
  isReset: boolean;
  hasBoth: boolean;
}) {
  if (info.occluded) return "视线被遮挡，降权避让";
  if (!info.inFrame) return "主体超出画幅，降权避让";
  if (info.isReset) return "切全景/中轴机位重置180°轴线";
  const who = info.targetLabel ?? "主体";
  const sizeText = sizeLabels[info.size];
  if (info.cutKind === "establish") {
    return info.hasBoth ? `${sizeText}交代双人站位与空间关系` : `${sizeText}交代环境与人物关系`;
  }
  if (info.cutKind === "resolve") {
    return `${sizeText}落幅收尾，留出情绪余韵`;
  }
  if (info.cutKind === "reaction") {
    return `切${who}${sizeText}捕捉听者情绪反应`;
  }
  if (info.cutKind === "actionMatch") {
    return `动作动能峰值切点衔接${who}${sizeText}`;
  }
  if (info.cutKind === "climax") {
    return `高张力时刻推进${who}${sizeText}强化情绪`;
  }
  if (info.cutKind === "follow") {
    return `${sizeText}跟拍${who}走位动线`;
  }
  const faceNote = info.facingAlignment >= 0.45 ? "正侧脸清晰" : "画幅构图贴合";
  const suffix = info.crossesAxis ? "（越轴备选）" : info.violates30Deg ? "（<30°备选）" : "";
  return `切${who}${sizeText}对白，${faceNote}${suffix}`;
}

export function createLiveDirectorState(initial: Partial<LiveDirectorState> = {}): LiveDirectorState {
  return {
    lastCutTime: 0,
    ...initial,
  };
}

/**
 * 用户按键盘 1~9 或点击监看画面人工接管切镜后调用：同步状态并设置冷却保护窗口，防止 Auto-Live 立即抢镜。
 */
export function recordManualLiveCut(
  state: LiveDirectorState | undefined,
  cameraId: string,
  time: number,
  holdSeconds = defaultManualOverrideHold,
): LiveDirectorState {
  const at = roundTime(time);
  const prev = state ?? createLiveDirectorState();
  const recent = [...(prev.recentCameraIds ?? []).slice(-3), cameraId];
  return {
    ...prev,
    activeCameraId: cameraId,
    lastCutTime: at,
    manualOverrideUntil: roundTime(at + Math.max(minShotSeconds, holdSeconds)),
    recentCameraIds: recent,
  };
}

function chooseBestCamera(
  scores: readonly CameraMomentScore[],
  options: {
    excludeCameraId?: string;
    disallowJumpCut?: boolean;
    disallowAxisCross?: boolean;
    preferWideReset?: boolean;
  } = {},
) {
  let pool = scores.filter(item => item.total > -500);
  if (options.excludeCameraId) {
    const others = pool.filter(item => item.cameraId !== options.excludeCameraId);
    if (others.length) pool = others;
  }
  if (options.preferWideReset) {
    const resets = pool.filter(item => item.isWideOrNeutral && !item.occluded && !item.crossesAxis);
    if (resets.length) pool = resets;
  }
  if (options.disallowJumpCut) {
    const safe30 = pool.filter(item => !item.violates30Deg && !item.occluded && item.inFrame);
    if (safe30.length) pool = safe30;
  }
  if (options.disallowAxisCross) {
    const safe180 = pool.filter(item => !item.crossesAxis && !item.occluded && item.inFrame);
    if (safe180.length) pool = safe180;
  }
  return [...pool].sort((a, b) => b.total - a.total)[0];
}

function isInActionCutZone(beat: DirectorBeat | undefined, time: number) {
  if (!beat) return false;
  const span = beat.end - beat.start;
  if (span < 0.7) return false;
  const isAction = beat.actionPeakAt !== undefined || beat.purpose === "action" || beat.purpose === "climax";
  if (!isAction) return false;
  const zoneStart = beat.start + span * 0.4;
  const zoneEnd = beat.start + span * 0.6;
  const peak = beat.actionPeakAt !== undefined ? clamp(beat.actionPeakAt, zoneStart, zoneEnd) : beat.start + span * 0.5;
  return time >= Math.min(zoneStart, peak - 0.12) && time <= Math.max(zoneEnd, peak + 0.12);
}

function isInReactionZone(beat: DirectorBeat | undefined, time: number, pace: number) {
  if (!beat || !beat.focusActorId || !beat.reactActorId || beat.focusActorId === beat.reactActorId) return false;
  if (purposeToCutKind(beat.purpose, beat.tension) !== "dialogue") return false;
  const span = beat.end - beat.start;
  const remaining = beat.end - time;
  const progress = (time - beat.start) / Math.max(0.01, span);
  const longDialogue = span >= 3.8 * pace && progress >= 0.58 && remaining >= 1.1;
  const heavyTail = (beat.tension >= 0.65 || !!(beat.line && climaxLinePattern.test(beat.line.trim())))
    && span >= 2.2
    && remaining <= 2.3
    && remaining >= 0.9;
  return longDialogue || heavyTail;
}

/**
 * 实时逐帧导播评估：供播放期间 Auto-Live 按当前时刻决策是否切镜，
 * 完整支持人工接管冷却保护（manualOverrideUntil）、遮挡应急避让、动态停留时长、Cut on Action、听者反应镜、30°防跳切与 180°轴线守恒。
 */
export function pickLiveCameraAtTime(
  document: SceneDocument,
  time: number,
  state?: LiveDirectorState,
  options: LiveDirectorOptions = {},
): LiveCameraPickResult {
  const at = roundTime(time);
  const enabledCameras = (document.cameras ?? []).filter(camera => camera.enabled !== false);
  const prevRaw = state ?? createLiveDirectorState({ lastCutTime: at });
  // 播放头明显向后拖拽（Seek/重播）时重置旧冷却与已触发标记，保证回看时重新按语法导播。
  const rewound = at < prevRaw.lastCutTime - 0.5;
  const prev: LiveDirectorState = rewound
    ? {
        activeCameraId: prevRaw.activeCameraId,
        lastCutTime: at,
        lastCutKind: prevRaw.lastCutKind,
        lastSubjectId: prevRaw.lastSubjectId,
        lastAxisSide: 0,
        recentCameraIds: prevRaw.activeCameraId ? [prevRaw.activeCameraId] : [],
      }
    : prevRaw;

  if (!enabledCameras.length) {
    return {
      cameraId: "",
      cameraName: "",
      switched: false,
      reason: "当前没有启用中的机位",
      cutKind: "establish",
      crossesAxis: false,
      score: 0,
      scores: [],
      nextState: prev,
    };
  }

  const beats = options.beats?.length ? deriveDirectorBeats(document, options) : deriveDirectorBeats(document, { poseAt: options.poseAt });
  const beat = findBeatAt(beats, at);
  const pace = clamp(options.pace ?? 1, 0.4, 2.5);
  const tension = clamp(beat?.tension ?? 0.45, 0, 1);
  const baseCutKind = purposeToCutKind(beat?.purpose, tension);
  const sight = options.sight ?? getCachedSightProbe(document);
  const aspect = documentAspect(document);
  const activeCamera = enabledCameras.find(camera => camera.id === prev.activeCameraId);
  const activeFraming = activeCamera
    ? sampleContinuousCamera(activeCamera, at, createSubjectResolver(document, at, options.poseAt))
    : undefined;
  const activeFocusInfo = prev.lastSubjectId ? actorFocusPoint(document, prev.lastSubjectId, at, options.poseAt) : undefined;
  const activeSize = activeFraming
    ? estimateFramingSizeForPoint(activeFraming, activeFocusInfo?.aim ?? activeFraming.target, activeFocusInfo?.height ?? 1.75, aspect).size
    : undefined;

  const axisLine = findPrimaryAxisPair(document, enabledCameras, at, beat?.focusActorId, beat?.reactActorId, options.poseAt);
  // 正在播放听者反应镜且尚在反应停留窗口内时，以听者作为当前评估主体，避免说话人不在听者近景画幅内被误判为“主体出画”。
  const holdingReaction = prev.lastCutKind === "reaction"
    && prev.reactionUntil !== undefined
    && at < prev.reactionUntil
    && !!prev.lastSubjectId;
  const evalCutKind: LiveCutKind = holdingReaction ? "reaction" : baseCutKind;
  const evalTargetActorId = holdingReaction ? prev.lastSubjectId : beat?.focusActorId;
  const evalSecondaryActorId = holdingReaction ? beat?.focusActorId : beat?.reactActorId;

  const baseContext: ScoreCameraContext = {
    time: at,
    beat,
    cutKind: evalCutKind,
    targetActorId: evalTargetActorId,
    secondaryActorId: evalSecondaryActorId,
    desiredSize: desiredSizeForBeat(beat, evalCutKind, tension),
    tension,
    previousCameraId: activeCamera?.id,
    previousFraming: activeFraming,
    previousSize: activeSize,
    previousSubjectId: prev.lastSubjectId,
    axisLine,
    lastAxisSide: prev.lastAxisSide,
    sight,
    poseAt: options.poseAt,
    aspect,
  };

  const scores = enabledCameras.map(camera => scoreCameraForMoment(document, camera, baseContext));
  const currentScore = activeCamera ? scores.find(item => item.cameraId === activeCamera.id) : undefined;

  // 1. 人工接管冷却保护窗口：期间保持人工所选机位，不越权抢切。
  if (activeCamera && prev.manualOverrideUntil !== undefined && at < prev.manualOverrideUntil) {
    const left = Math.max(0.1, roundTime(prev.manualOverrideUntil - at));
    const chosen = currentScore ?? scores[0]!;
    return {
      cameraId: activeCamera.id,
      cameraName: activeCamera.name,
      switched: false,
      reason: `人工接管保护中（${left.toFixed(1)}s 后恢复自动导播）`,
      cutKind: prev.lastCutKind ?? baseCutKind,
      crossesAxis: chosen.crossesAxis,
      score: chosen.total,
      scores,
      beat,
      nextState: {
        ...prev,
        activeCameraId: activeCamera.id,
        lastAxisSide: chosen.isWideOrNeutral ? 0 : chosen.axisSide || prev.lastAxisSide,
      },
    };
  }

  // 2. 首次开画或原机位已不可用：立即切入最优无遮挡机位。
  if (!activeCamera || !currentScore) {
    const initial = chooseBestCamera(scores, { disallowAxisCross: true }) ?? scores[0]!;
    return {
      cameraId: initial.cameraId,
      cameraName: initial.cameraName,
      switched: true,
      reason: initial.reason,
      cutKind: at < 1.5 && initial.isWideOrNeutral ? "establish" : baseCutKind,
      crossesAxis: initial.crossesAxis,
      score: initial.total,
      scores,
      beat,
      nextState: {
        ...prev,
        activeCameraId: initial.cameraId,
        lastCutTime: at,
        lastCutKind: at < 1.5 && initial.isWideOrNeutral ? "establish" : baseCutKind,
        lastSubjectId: beat?.focusActorId,
        lastAxisSide: initial.isWideOrNeutral ? 0 : initial.axisSide,
        manualOverrideUntil: undefined,
        recentCameraIds: [initial.cameraId],
      },
    };
  }

  const hold = computeHoldWindow(tension, options);
  const elapsed = Math.max(0, at - prev.lastCutTime);
  const currentBeatId = beat ? beatKey(beat) : "";

  const commitSwitch = (
    chosen: CameraMomentScore,
    cutKind: LiveCutKind,
    reason: string,
    extra: Partial<LiveDirectorState> = {},
  ): LiveCameraPickResult => ({
    cameraId: chosen.cameraId,
    cameraName: chosen.cameraName,
    switched: chosen.cameraId !== activeCamera.id,
    reason,
    cutKind,
    crossesAxis: chosen.crossesAxis,
    score: chosen.total,
    scores,
    beat,
    nextState: {
      ...prev,
      ...extra,
      activeCameraId: chosen.cameraId,
      lastCutTime: chosen.cameraId !== activeCamera.id ? at : prev.lastCutTime,
      lastCutKind: cutKind,
      lastSubjectId: cutKind === "reaction" ? beat?.reactActorId ?? prev.lastSubjectId : beat?.focusActorId ?? prev.lastSubjectId,
      lastAxisSide: chosen.isWideOrNeutral ? 0 : chosen.axisSide || prev.lastAxisSide,
      manualOverrideUntil: undefined,
      ...(cutKind !== "reaction" ? { reactionUntil: undefined } : {}),
      recentCameraIds: chosen.cameraId !== activeCamera.id
        ? [...(prev.recentCameraIds ?? []).slice(-3), chosen.cameraId]
        : prev.recentCameraIds,
    },
  });

  // 3. 紧急遮挡 / 主体出画避让（防抖硬下限 0.45s）
  if ((currentScore.occluded || !currentScore.inFrame) && elapsed >= 0.45 && enabledCameras.length > 1) {
    const rescue = chooseBestCamera(scores, { excludeCameraId: activeCamera.id, disallowAxisCross: true });
    if (rescue && !rescue.occluded && rescue.inFrame && rescue.total > currentScore.total + 15) {
      const sameSubject = !!evalTargetActorId && prev.lastSubjectId === evalTargetActorId;
      const rescueReason = currentScore.occluded
        ? `避让视线遮挡，切至${rescue.cameraName}`
        : sameSubject
          ? `主体移出原画幅，切至${rescue.cameraName}接住`
          : rescue.reason;
      return commitSwitch(rescue, baseCutKind, rescueReason);
    }
  }

  // 4. 动作切点对齐（Cut on Action）：在动作 40%–60% 区间吸附切点衔接动能，主动切换不同景别/角度
  if (
    options.enableActionCuts !== false
    && enabledCameras.length > 1
    && isInActionCutZone(beat, at)
    && prev.actionCutDoneForBeat !== currentBeatId
    && elapsed >= Math.max(0.7, hold.minHold * 0.65)
  ) {
    const contrastingSize: ShotSizeKind = currentScore.estimatedSize === "wide" || currentScore.estimatedSize === "extremeWide"
      ? "close"
      : currentScore.estimatedSize === "closeUp" || currentScore.estimatedSize === "close"
        ? "medium"
        : "wide";
    const actionScores = enabledCameras.map(camera => scoreCameraForMoment(document, camera, {
      ...baseContext,
      cutKind: "actionMatch",
      desiredSize: contrastingSize,
    }));
    const actionBest = chooseBestCamera(actionScores, {
      excludeCameraId: activeCamera.id,
      disallowJumpCut: true,
      disallowAxisCross: true,
    });
    if (actionBest && !actionBest.occluded && actionBest.inFrame && !actionBest.violates30Deg && actionBest.total >= 25) {
      return commitSwitch(
        actionBest,
        "actionMatch",
        `动作动能中段切点衔接，切至${actionBest.cameraName}`,
        { actionCutDoneForBeat: currentBeatId },
      );
    }
  }

  // 5. 听者反应镜头自动插切（长台词后段或重台词尾声）
  if (
    options.enableReactionShots !== false
    && enabledCameras.length > 1
    && beat?.reactActorId
    && isInReactionZone(beat, at, pace)
    && prev.reactionShownForBeat !== currentBeatId
    && elapsed >= Math.max(1.2, hold.minHold * 0.75)
  ) {
    const reactionScores = enabledCameras.map(camera => scoreCameraForMoment(document, camera, {
      ...baseContext,
      cutKind: "reaction",
      targetActorId: beat.reactActorId,
      secondaryActorId: beat.focusActorId,
      desiredSize: tension >= 0.65 ? "closeUp" : "close",
    }));
    const reactBest = chooseBestCamera(reactionScores, {
      excludeCameraId: activeCamera.id,
      disallowJumpCut: true,
      disallowAxisCross: true,
    });
    if (reactBest && !reactBest.occluded && reactBest.inFrame && reactBest.facingAlignment > -0.2 && reactBest.total >= 15) {
      const listenerName = stageLabels(document).get(beat.reactActorId) ?? "听者";
      const reactionHold = roundTime(clamp(1.85 * pace, 1.5, 2.5));
      const reactionUntil = roundTime(Math.min(beat.end, at + reactionHold));
      return commitSwitch(
        reactBest,
        "reaction",
        `台词后段切${listenerName}反应镜`,
        { reactionShownForBeat: currentBeatId, reactionUntil },
      );
    }
  }

  // 6. 常规停留期保护：未满动态最短停留时长时不主动切换
  if (elapsed < hold.minHold || enabledCameras.length === 1) {
    return {
      cameraId: activeCamera.id,
      cameraName: activeCamera.name,
      switched: false,
      reason: `保持${activeCamera.name}（${elapsed.toFixed(1)}s / 最短 ${hold.minHold.toFixed(1)}s）`,
      cutKind: prev.lastCutKind ?? baseCutKind,
      crossesAxis: currentScore.crossesAxis,
      score: currentScore.total,
      scores,
      beat,
      nextState: {
        ...prev,
        activeCameraId: activeCamera.id,
        manualOverrideUntil: undefined,
      },
    };
  }

  // 7. 常规择优切换（含 30° 防跳切、180° 轴线自动规避/全景重置、滞回阈值与最长停留呼吸）
  const bestCandidate = chooseBestCamera(scores, {
    disallowJumpCut: true,
    disallowAxisCross: true,
  });
  const subjectChanged = !!beat?.focusActorId && prev.lastSubjectId !== beat.focusActorId;
  const switchMargin = subjectChanged ? 6 : 12;

  if (
    bestCandidate
    && bestCandidate.cameraId !== activeCamera.id
    && !bestCandidate.occluded
    && !bestCandidate.violates30Deg
    && bestCandidate.total >= currentScore.total + switchMargin
  ) {
    if (bestCandidate.crossesAxis) {
      const resetCamera = chooseBestCamera(scores, {
        excludeCameraId: activeCamera.id,
        preferWideReset: true,
      });
      if (resetCamera && resetCamera.isWideOrNeutral && !resetCamera.occluded && !resetCamera.crossesAxis) {
        return commitSwitch(resetCamera, "establish", "切全景/中轴机位重置180°轴线");
      }
    }
    return commitSwitch(bestCandidate, baseCutKind, bestCandidate.reason);
  }

  // 超过最长停留上限时主动寻找视觉变化（换角度/景别呼吸，避免单一机位挂死）
  if (elapsed >= hold.maxHold) {
    const refreshCandidate = chooseBestCamera(scores, {
      excludeCameraId: activeCamera.id,
      disallowJumpCut: true,
      disallowAxisCross: true,
    });
    if (
      refreshCandidate
      && !refreshCandidate.occluded
      && refreshCandidate.inFrame
      && !refreshCandidate.violates30Deg
      && !refreshCandidate.crossesAxis
      && refreshCandidate.total >= currentScore.total - 10
    ) {
      return commitSwitch(refreshCandidate, baseCutKind, `镜头停留已满节奏上限，换切${refreshCandidate.cameraName}保持呼吸`);
    }
  }

  return {
    cameraId: activeCamera.id,
    cameraName: activeCamera.name,
    switched: false,
    reason: currentScore.reason,
    cutKind: prev.lastCutKind ?? baseCutKind,
    crossesAxis: currentScore.crossesAxis,
    score: currentScore.total,
    scores,
    beat,
    nextState: {
      ...prev,
      activeCameraId: activeCamera.id,
      manualOverrideUntil: undefined,
    },
  };
}

type DirectorSegmentTask = {
  start: number;
  end: number;
  beat: DirectorBeat;
  cutKind: LiveCutKind;
  targetActorId?: string;
  secondaryActorId?: string;
  desiredSize: ShotSizeKind;
  forceDifferentCamera?: boolean;
  reasonHint?: string;
  line?: string;
};

function expandBeatsToDirectorTasks(
  beats: readonly DirectorBeat[],
  duration: number,
  options: LiveDirectorOptions,
  labels: ReadonlyMap<string, string>,
): DirectorSegmentTask[] {
  const pace = clamp(options.pace ?? 1, 0.4, 2.5);
  const enableActionCuts = options.enableActionCuts !== false;
  const enableReactionShots = options.enableReactionShots !== false;
  const rawTasks: DirectorSegmentTask[] = [];

  for (const beat of beats) {
    const start = roundTime(clamp(beat.start, 0, duration));
    const end = roundTime(clamp(beat.end, 0, duration));
    const span = end - start;
    if (span < minShotSeconds) continue;

    const tension = clamp(beat.tension, 0, 1);
    const kind = purposeToCutKind(beat.purpose, tension);
    const hold = computeHoldWindow(tension, options);

    // 1. 动作节拍：若允许 Cut on Action 且时长足够，在 40%–60% 区间吸附切点拆成“动作起势 → 动能衔接”
    const isActionBeat = beat.actionPeakAt !== undefined || kind === "actionMatch" || kind === "climax";
    if (enableActionCuts && isActionBeat && span >= Math.max(1.5, hold.minHold * 1.4)) {
      const cutAt = roundTime(
        clamp(
          beat.actionPeakAt ?? start + span * 0.5,
          start + span * 0.4,
          start + span * 0.6,
        ),
      );
      if (cutAt - start >= 0.6 && end - cutAt >= 0.6) {
        rawTasks.push({
          start,
          end: cutAt,
          beat,
          cutKind: kind === "climax" ? "climax" : "follow",
          targetActorId: beat.focusActorId,
          secondaryActorId: beat.reactActorId,
          desiredSize: beat.preferredSize === "closeUp" ? "medium" : "wide",
          line: beat.line,
        });
        rawTasks.push({
          start: cutAt,
          end,
          beat,
          cutKind: "actionMatch",
          targetActorId: beat.focusActorId,
          secondaryActorId: beat.reactActorId,
          desiredSize: tension >= 0.72 ? "close" : "medium",
          forceDifferentCamera: true,
          reasonHint: "动作动能峰值切点衔接（Cut on Action）",
        });
        continue;
      }
    }

    // 2. 台词节拍：长台词后段或重台词尾声自动插入 1.5–2.5s 听者反应镜
    const hasDistinctListener = !!(beat.focusActorId && beat.reactActorId && beat.focusActorId !== beat.reactActorId);
    const isLongDialogue = kind === "dialogue" && hasDistinctListener && span >= 3.8 * pace;
    const isHeavyDialogue = kind === "dialogue" && hasDistinctListener
      && span >= 3.1
      && (tension >= 0.65 || !!(beat.line && climaxLinePattern.test(beat.line.trim())));

    if (enableReactionShots && (isLongDialogue || isHeavyDialogue)) {
      const listenerName = labels.get(beat.reactActorId!) ?? "听者";
      const reactionSeconds = roundTime(clamp(1.85 * pace, 1.5, 2.5));
      if (isLongDialogue && span >= reactionSeconds + 2.6) {
        const reactStart = roundTime(start + span * 0.56);
        const reactEnd = roundTime(Math.min(end - 0.9, reactStart + reactionSeconds));
        if (reactEnd - reactStart >= 1.3) {
          rawTasks.push({
            start,
            end: reactStart,
            beat,
            cutKind: "dialogue",
            targetActorId: beat.focusActorId,
            secondaryActorId: beat.reactActorId,
            desiredSize: desiredSizeForBeat(beat, "dialogue", tension),
            line: beat.line,
          });
          rawTasks.push({
            start: reactStart,
            end: reactEnd,
            beat,
            cutKind: "reaction",
            targetActorId: beat.reactActorId,
            secondaryActorId: beat.focusActorId,
            desiredSize: tension >= 0.65 ? "closeUp" : "close",
            forceDifferentCamera: true,
            reasonHint: `长台词后段切${listenerName}反应镜`,
          });
          if (end - reactEnd >= 0.8) {
            rawTasks.push({
              start: reactEnd,
              end,
              beat,
              cutKind: "dialogue",
              targetActorId: beat.focusActorId,
              secondaryActorId: beat.reactActorId,
              desiredSize: "medium",
              forceDifferentCamera: true,
            });
          } else {
            rawTasks.at(-1)!.end = end;
          }
          continue;
        }
      } else if (span >= reactionSeconds + 1.4) {
        const reactStart = roundTime(end - reactionSeconds);
        rawTasks.push({
          start,
          end: reactStart,
          beat,
          cutKind: "dialogue",
          targetActorId: beat.focusActorId,
          secondaryActorId: beat.reactActorId,
          desiredSize: desiredSizeForBeat(beat, "dialogue", tension),
          line: beat.line,
        });
        rawTasks.push({
          start: reactStart,
          end,
          beat,
          cutKind: "reaction",
          targetActorId: beat.reactActorId,
          secondaryActorId: beat.focusActorId,
          desiredSize: tension >= 0.65 ? "closeUp" : "close",
          forceDifferentCamera: true,
          reasonHint: `重台词尾声切${listenerName}反应镜`,
        });
        continue;
      }
    }

    // 3. 常规超长单节拍按 maxHoldSeconds 呼吸切分，交替景别避免死板挂镜
    if (span > hold.maxHold + 0.6) {
      let cursor = start;
      let stepIndex = 0;
      const baseSize = desiredSizeForBeat(beat, kind, tension);
      const sizeCycle: ShotSizeKind[] = baseSize === "wide"
        ? ["wide", "medium", "close"]
        : baseSize === "close" || baseSize === "closeUp"
          ? [baseSize, "medium", "wide"]
          : ["medium", "close", "wide"];
      while (end - cursor > 0.05) {
        let stop = Math.min(end, roundTime(cursor + hold.idealHold));
        if (end - stop < Math.max(1.2, hold.minHold * 0.75)) stop = end;
        rawTasks.push({
          start: roundTime(cursor),
          end: roundTime(stop),
          beat,
          cutKind: kind,
          targetActorId: beat.focusActorId,
          secondaryActorId: beat.reactActorId,
          desiredSize: sizeCycle[stepIndex % sizeCycle.length]!,
          forceDifferentCamera: stepIndex > 0,
          ...(stepIndex === 0 && beat.line ? { line: beat.line } : {}),
        });
        cursor = stop;
        stepIndex++;
      }
      continue;
    }

    rawTasks.push({
      start,
      end,
      beat,
      cutKind: kind,
      targetActorId: beat.focusActorId,
      secondaryActorId: beat.reactActorId,
      desiredSize: desiredSizeForBeat(beat, kind, tension),
      line: beat.line,
    });
  }

  // 严格铺满 [0, duration]，消除任何浮点微缝或超短碎片
  rawTasks.sort((a, b) => a.start - b.start);
  const continuous: DirectorSegmentTask[] = [];
  for (const task of rawTasks) {
    const prev = continuous.at(-1);
    const start = prev ? prev.end : 0;
    const end = Math.max(start, task.end);
    if (end - start < minShotSeconds) {
      if (prev) prev.end = Math.max(prev.end, end);
      continue;
    }
    continuous.push({ ...task, start: roundTime(start), end: roundTime(end) });
  }
  if (continuous.length) {
    continuous[0]!.start = 0;
    continuous.at(-1)!.end = roundTime(duration);
  }
  return continuous;
}

function buildShotForCut(
  camera: SceneCamera,
  cut: PlannedCut,
  front: number,
  createId: () => string,
): CameraShot {
  const start = roundTime(cut.start);
  const end = roundTime(cut.end);
  const sourceShot = getCameraShotAt(camera, start);

  // 如果原机位在 [start, end] 已有完整带轨迹/关键点的镜头段，优先无损截取其取景与运镜。
  if (sourceShot && sourceShot.start <= start + 1e-4 && sourceShot.end >= end - 1e-4 && (sourceShot.path || sourceShot.keys?.length || sourceShot.aimEnd)) {
    try {
      let working: SceneCamera = { ...camera, shots: [sourceShot] };
      let currentId = sourceShot.id;
      if (start - sourceShot.start >= minShotSeconds) {
        const rightId = createId();
        working = splitCameraShot(working, currentId, start, rightId);
        currentId = rightId;
      }
      const afterStart = working.shots?.find(item => item.id === currentId);
      if (afterStart && afterStart.end - end >= minShotSeconds) {
        working = splitCameraShot(working, currentId, end, createId());
      }
      const slice = working.shots?.find(item => item.id === currentId);
      if (slice) {
        const noteText = cut.line?.trim() || slice.note;
        return {
          ...slice,
          id: createId(),
          start,
          end,
          front,
          ...(noteText ? { note: noteText.slice(0, 500) } : {}),
        };
      }
    } catch {
      // 回退到连续采样静帧，确保稳定不抛错
    }
  }

  // 采样不带跟踪烘焙的原始取景，保留 camera.track / shot.track 让播放时动态跟拍不发生位移叠加。
  const basePose = sampleContinuousCamera(camera, start);
  const noteText = cut.line?.trim() || sourceShot?.note;
  return {
    id: createId(),
    start,
    end,
    frame: toFraming(basePose),
    front,
    ...(sourceShot?.track ? { track: sourceShot.track } : {}),
    ...(sourceShot?.easing && sourceShot.easing !== "smooth" ? { easing: sourceShot.easing } : {}),
    ...(sourceShot?.shake ? { shake: sourceShot.shake } : {}),
    ...(sourceShot?.shake && sourceShot.shakeRate && sourceShot.shakeRate !== 1 ? { shakeRate: sourceShot.shakeRate } : {}),
    ...(noteText ? { note: noteText.slice(0, 500) } : {}),
  };
}

function writeCutsToCameras(
  cameras: readonly SceneCamera[],
  cuts: readonly PlannedCut[],
  createId: () => string,
): SceneCamera[] {
  const rawTopFront = getTopShotFront(cameras);
  const needsCompactFront = rawTopFront >= 999900;
  const nextFront = needsCompactFront ? 2 : rawTopFront + 1;

  const cutsByCamera = new Map<string, PlannedCut[]>();
  for (const cut of cuts) {
    const list = cutsByCamera.get(cut.cameraId) ?? [];
    list.push(cut);
    cutsByCamera.set(cut.cameraId, list);
  }

  return cameras.map(camera => {
    const assigned = cutsByCamera.get(camera.id);
    if (!assigned?.length) {
      if (!needsCompactFront || !camera.shots?.length) return camera;
      return cameraTrackSchema.parse({
        ...camera,
        shots: camera.shots.map(shot => ({ ...shot, front: Math.min(1, shot.front ?? 0) })),
      });
    }

    // 保留原机位在未被自动导播占用区间的镜头段，避免粗暴清空用户已有素材；超出 64 段上限时优先保留本次新段。
    let kept: CameraShot[] = (camera.shots ?? []).map(shot => (
      needsCompactFront ? { ...shot, front: Math.min(1, shot.front ?? 0) } : shot
    ));
    for (const cut of assigned) {
      const nextKept: CameraShot[] = [];
      for (const shot of kept) {
        if (shot.end <= cut.start + 1e-6 || shot.start >= cut.end - 1e-6) {
          nextKept.push(shot);
          continue;
        }
        const cutStart = roundTime(cut.start);
        const cutEnd = roundTime(cut.end);
        if (cutStart - shot.start >= minShotSeconds) {
          nextKept.push({ ...shot, end: cutStart });
        }
        if (shot.end - cutEnd >= minShotSeconds) {
          nextKept.push({ ...shot, id: createId(), start: cutEnd });
        }
      }
      kept = nextKept;
    }

    const generatedShots = assigned.map(cut => buildShotForCut(camera, cut, nextFront, createId));
    let merged = [...kept, ...generatedShots].sort((a, b) => a.start - b.start);
    if (merged.length > 64) {
      const generatedIds = new Set(generatedShots.map(item => item.id));
      const trimmedOld = merged.filter(item => !generatedIds.has(item.id)).slice(0, Math.max(0, 64 - generatedShots.length));
      merged = [...trimmedOld, ...generatedShots].sort((a, b) => a.start - b.start).slice(0, 64);
    }
    return cameraTrackSchema.parse({ ...camera, enabled: true, shots: merged });
  });
}

/**
 * 一键自动导播剪辑：综合现有表演节拍（performanceBeats）与可选 AI 导演节拍表（beats），
 * 在现有多台启用机位间生成完整零黑场、带切镜理由、严格遵循电影剪辑语法的成片剪辑轨。
 */
export function autoDirectLiveProgram(
  document: SceneDocument,
  options: LiveDirectorOptions = {},
): AutoDirectResult {
  const allCameras = [...(document.cameras ?? [])];
  const enabledCameras = allCameras.filter(camera => camera.enabled !== false);
  const createId = options.createId ?? (() => crypto.randomUUID());

  if (!enabledCameras.length) {
    return {
      updatedCameras: allCameras,
      decisions: [],
      summary: {
        duration: 0,
        shotCount: 0,
        cameraCount: 0,
        averageShotSeconds: 0,
        axisCrossingCount: 0,
        reactionCount: 0,
        actionCutCount: 0,
        text: "场景中没有启用中的机位，无法生成自动导播剪辑轨。",
      },
    };
  }

  const beats = deriveDirectorBeats(document, options);
  const duration = roundTime(
    clamp(
      options.duration && options.duration > 0
        ? options.duration
        : beats.at(-1)?.end ?? (getCamerasDuration(enabledCameras) || minFilmSeconds),
      Math.max(2, minShotSeconds),
      maxFilmSeconds,
    ),
  );
  const labels = stageLabels(document);
  const sight = options.sight ?? getCachedSightProbe(document);
  const aspect = documentAspect(document);

  // 单机位退化处理：确保零黑场且完整输出决策表
  if (enabledCameras.length === 1) {
    const solo = enabledCameras[0]!;
    const soloCuts: PlannedCut[] = [{
      start: 0,
      end: duration,
      cameraId: solo.id,
      cameraName: solo.name,
      reason: "单机位全程连续拍摄",
      cutKind: "establish",
      line: beats.find(item => item.line)?.line,
    }];
    const updatedCameras = writeCutsToCameras(allCameras, soloCuts, createId);
    const decisions: LiveCutDecision[] = [{
      shotNumber: 1,
      start: 0,
      end: duration,
      cameraId: solo.id,
      cameraName: solo.name,
      reason: soloCuts[0]!.reason,
      cutKind: "establish",
      crossesAxis: false,
    }];
    return {
      updatedCameras,
      decisions,
      summary: {
        duration,
        shotCount: 1,
        cameraCount: 1,
        averageShotSeconds: duration,
        axisCrossingCount: 0,
        reactionCount: 0,
        actionCutCount: 0,
        text: `共生成 1 镜（${duration.toFixed(1)}s），单机位 ${solo.name} 全程连续覆盖。`,
      },
    };
  }

  const tasks = expandBeatsToDirectorTasks(beats, duration, options, labels);
  const planned: PlannedCut[] = [];
  let prevCameraId: string | undefined;
  let prevFraming: CameraFraming | undefined;
  let prevSize: ShotSizeKind | undefined;
  let prevSubjectId: string | undefined;
  let lastAxisSide = 0;

  for (const task of tasks) {
    const sampleTime = roundTime(task.start + Math.min(0.25, (task.end - task.start) * 0.25));
    const axisLine = findPrimaryAxisPair(
      document,
      enabledCameras,
      sampleTime,
      task.targetActorId,
      task.secondaryActorId,
      options.poseAt,
    );
    const context: ScoreCameraContext = {
      time: sampleTime,
      beat: task.beat,
      cutKind: task.cutKind,
      targetActorId: task.targetActorId,
      secondaryActorId: task.secondaryActorId,
      desiredSize: task.desiredSize,
      tension: task.beat.tension,
      previousCameraId: prevCameraId,
      previousFraming: prevFraming,
      previousSize: prevSize,
      previousSubjectId: prevSubjectId,
      axisLine,
      lastAxisSide,
      sight,
      poseAt: options.poseAt,
      aspect,
    };

    const scores = enabledCameras.map(camera => scoreCameraForMoment(document, camera, context));
    const chosen = chooseBestCamera(scores, {
      ...(task.forceDifferentCamera && prevCameraId ? { excludeCameraId: prevCameraId } : {}),
      disallowJumpCut: true,
      disallowAxisCross: true,
    }) ?? scores[0]!;

    // 反应镜必须确实拍到听者且无遮挡，否则退回当前机位/说话人避免无效空切。
    if (task.cutKind === "reaction" && (chosen.occluded || !chosen.inFrame || chosen.facingAlignment < -0.25)) {
      const last = planned.at(-1);
      if (last) {
        last.end = task.end;
        continue;
      }
    }

    // 180° 轴线自动规避：若不得不切到越轴机位，且本段足够长且有可用的全景/中轴重置机位，先插一段过渡重置镜。
    const segmentSpan = task.end - task.start;
    if (chosen.crossesAxis && segmentSpan >= 2.2) {
      const resetCamera = chooseBestCamera(scores, {
        excludeCameraId: prevCameraId,
        preferWideReset: true,
      });
      if (resetCamera && resetCamera.isWideOrNeutral && !resetCamera.occluded && !resetCamera.crossesAxis && resetCamera.cameraId !== chosen.cameraId) {
        const resetDuration = roundTime(clamp(segmentSpan * 0.38, 1.0, 1.6));
        const splitAt = roundTime(task.start + resetDuration);
        planned.push({
          start: task.start,
          end: splitAt,
          cameraId: resetCamera.cameraId,
          cameraName: resetCamera.cameraName,
          reason: "切全景/中轴机位重置180°轴线",
          cutKind: "establish",
          ...(task.line ? { line: task.line } : {}),
        });
        planned.push({
          start: splitAt,
          end: task.end,
          cameraId: chosen.cameraId,
          cameraName: chosen.cameraName,
          reason: task.reasonHint ?? chosen.reason,
          cutKind: task.cutKind,
        });
        prevCameraId = chosen.cameraId;
        prevFraming = chosen.framing;
        prevSize = chosen.estimatedSize;
        prevSubjectId = task.targetActorId;
        lastAxisSide = chosen.isWideOrNeutral ? 0 : chosen.axisSide;
        continue;
      }
    }

    // 检查动态最短停留：若与上一段不同机位，但上一段停留过短且非紧急动作切点/反应镜，延长上一段保证节奏稳重。
    const lastCut = planned.at(-1);
    const hold = computeHoldWindow(task.beat.tension, options);
    const urgentCut = task.cutKind === "actionMatch" || task.cutKind === "reaction" || task.cutKind === "climax";
    if (
      lastCut
      && lastCut.cameraId !== chosen.cameraId
      && !urgentCut
      && lastCut.end - lastCut.start < Math.min(hold.minHold, 1.4)
      && task.end - task.start < hold.minHold
    ) {
      lastCut.end = task.end;
      if (task.line && !lastCut.line) lastCut.line = task.line;
      continue;
    }

    // 相邻同一机位自动合并，防止同机位产生无意义硬切和重复镜号。
    if (lastCut && lastCut.cameraId === chosen.cameraId) {
      lastCut.end = task.end;
      if (task.line) lastCut.line = lastCut.line ? `${lastCut.line} ${task.line}`.slice(0, 500) : task.line;
      prevFraming = chosen.framing;
      prevSize = chosen.estimatedSize;
      prevSubjectId = task.targetActorId ?? prevSubjectId;
      if (!chosen.isWideOrNeutral && chosen.axisSide) lastAxisSide = chosen.axisSide;
      continue;
    }

    planned.push({
      start: task.start,
      end: task.end,
      cameraId: chosen.cameraId,
      cameraName: chosen.cameraName,
      reason: task.reasonHint ?? chosen.reason,
      cutKind: task.cutKind,
      ...(task.line ? { line: task.line } : {}),
    });

    prevCameraId = chosen.cameraId;
    prevFraming = chosen.framing;
    prevSize = chosen.estimatedSize;
    prevSubjectId = task.targetActorId;
    lastAxisSide = chosen.isWideOrNeutral ? 0 : chosen.axisSide || lastAxisSide;
  }

  // 兜底保证 [0, duration] 完整连续无黑场且每段均不短于 minShotSeconds
  const sanitized: PlannedCut[] = [];
  for (const cut of planned) {
    const prev = sanitized.at(-1);
    const start = prev ? prev.end : 0;
    const end = Math.max(start, roundTime(cut.end));
    if (end - start < minShotSeconds) {
      if (prev) prev.end = Math.max(prev.end, end);
      continue;
    }
    if (prev && prev.cameraId === cut.cameraId) {
      prev.end = end;
      if (cut.line) prev.line = prev.line ? `${prev.line} ${cut.line}`.slice(0, 500) : cut.line;
      continue;
    }
    sanitized.push({ ...cut, start: roundTime(start), end });
  }
  if (!sanitized.length) {
    const fallback = enabledCameras[0]!;
    sanitized.push({
      start: 0,
      end: duration,
      cameraId: fallback.id,
      cameraName: fallback.name,
      reason: "默认主镜全景覆盖",
      cutKind: "establish",
    });
  } else {
    sanitized[0]!.start = 0;
    sanitized.at(-1)!.end = duration;
  }

  const updatedCameras = writeCutsToCameras(allCameras, sanitized, createId);

  // 复用 cameraDocument 与 shotCoverage 的官方成片分段、镜号与 180° 越轴复验，确保与时间轴/镜头表 100% 口径一致。
  const programSegments = getProgramSegments(updatedCameras, duration);
  const numbers = numberProgramSegments(updatedCameras, programSegments);
  const axisCrossings = new Set(
    findAxisCrossings(
      document.objects,
      updatedCameras,
      programSegments.map((segment, index) => ({ ...segment, number: numbers[index]! })),
      getCachedRouteAxes(document),
      (objectId, atTime) => resolveActorPose(document, objectId, atTime, options.poseAt)?.at,
    ),
  );

  const decisions: LiveCutDecision[] = sanitized.map((cut, index) => {
    const midpoint = (cut.start + cut.end) / 2;
    const matchedIdx = programSegments.findIndex(segment => midpoint >= segment.start - 1e-4 && midpoint <= segment.end + 1e-4);
    const shotNumber = matchedIdx >= 0 ? numbers[matchedIdx]! : index + 1;
    const crossesAxis = axisCrossings.has(shotNumber);
    return {
      shotNumber,
      start: cut.start,
      end: cut.end,
      cameraId: cut.cameraId,
      cameraName: cut.cameraName,
      reason: cut.reason,
      cutKind: cut.cutKind,
      ...(crossesAxis ? { crossesAxis: true } : { crossesAxis: false }),
    };
  });

  const usedCameraCount = new Set(decisions.map(item => item.cameraId)).size;
  const reactionCount = decisions.filter(item => item.cutKind === "reaction").length;
  const actionCutCount = decisions.filter(item => item.cutKind === "actionMatch").length;
  const axisCrossingCount = decisions.filter(item => item.crossesAxis).length;
  const averageShotSeconds = decisions.length ? roundScore(duration / decisions.length) : 0;

  const summaryParts = [
    `共 ${decisions.length} 镜（${duration.toFixed(1)}s，均镜 ${averageShotSeconds.toFixed(1)}s）`,
    `调度 ${usedCameraCount}/${enabledCameras.length} 台机位`,
  ];
  if (actionCutCount) summaryParts.push(`动作切点 ${actionCutCount} 处`);
  if (reactionCount) summaryParts.push(`反应镜 ${reactionCount} 处`);
  summaryParts.push(axisCrossingCount ? `越轴提示 ${axisCrossingCount} 处` : "180°轴线守恒");

  return {
    updatedCameras,
    decisions,
    summary: {
      duration,
      shotCount: decisions.length,
      cameraCount: usedCameraCount,
      averageShotSeconds,
      axisCrossingCount,
      reactionCount,
      actionCutCount,
      text: summaryParts.join(" · "),
    },
  };
}
