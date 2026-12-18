import { z } from "@wauleflow/nodes-scaffold/runtime";
import { markMessages } from "@wauleflow/i18n/vue";
import {
  cameraEasingKinds,
  cameraShakeStyles,
  computeCompositionAim,
  evaluateCameraEasing,
  hashCameraSeed,
  sampleDampedTrajectory,
  sampleHandheldShake,
  stepCriticallyDampedSpringVec3,
  type CameraComposition,
  type CameraEasing,
  type CameraShakeStyle,
} from "./cameraKinematics";

export { cameraEasingKinds, cameraShakeStyles };
export type { CameraComposition, CameraEasing, CameraShakeStyle };

const coordinate = z.number().finite().min(-10000).max(10000);
const vector = z.strictObject({ x: coordinate, y: coordinate, z: coordinate });
const seconds = z.number().finite().min(0).max(86400);
const identifier = z.string().trim().min(1).max(160);
type Vector = z.infer<typeof vector>;
// ACT: 轨迹锚点只管位置；镜头的焦段、转向、俯仰、翻滚由镜头关键点按时间控制。
const pathPoint = vector;
export type PathPoint = z.infer<typeof pathPoint>;
export type PathTurn = { pan: number; tilt: number; roll: number };
// ACT: 镜头关键点：在这段镜头的某一时刻（at为0–1的时间进度）定下焦段、转向、俯仰、翻滚，关键点之间平滑过渡；
// 第一个关键点之前从这段镜头原本的画面过渡过去，最后一个之后保持不变。转向/俯仰/翻滚是相对原朝向的度数，可以超过一圈（整圈翻滚、翻跟头）。
export const shotKeySchema = z.strictObject({
  id: identifier,
  at: z.number().finite().min(0).max(1),
  focal: z.number().finite().min(12).max(200),
  pan: z.number().finite().min(-1440).max(1440),
  tilt: z.number().finite().min(-1440).max(1440),
  roll: z.number().finite().min(-1440).max(1440),
  height: coordinate.optional(),
});
export type ShotKey = z.infer<typeof shotKeySchema>;
// 离地高度单独插值，不要求每个焦段、朝向关键点都指定高度。
export type ShotKeyValues = Omit<ShotKey, "id" | "at" | "height">;

/** ACT: 成片画幅（宽高比）：横屏16:9、电影宽银幕2.39:1和1.85:1、老电视4:3、竖屏短剧9:16。 */
export const filmFormats = { "16:9": 16 / 9, "2.39:1": 2.39, "1.85:1": 1.85, "4:3": 4 / 3, "9:16": 9 / 16 } as const;
export type FilmFormat = keyof typeof filmFormats;
export const filmFormatNames: Record<FilmFormat, string> = markMessages({ "16:9": "横屏 16:9", "2.39:1": "宽银幕 2.39", "1.85:1": "遮幅 1.85", "4:3": "4:3", "9:16": "竖屏 9:16" });
/** 当前成片画幅：取景窗、机位视锥、全屏预演、截图、镜头表、预演小样统一使用；由场景文档的 film.format 设定（setFilmFormat）。 */
export let filmAspect = 16 / 9;
export function setFilmFormat(format: FilmFormat | undefined) { filmAspect = filmFormats[format ?? "16:9"] ?? 16 / 9; }
/** 画幅高（毫米）：长边按全画幅36毫米算，竖屏时长边是高。 */
export function getFilmFrameHeight(aspect = filmAspect) { return aspect >= 1 ? 36 / aspect : 36; }
/** 成片像素尺寸：长边longEdge，宽高都取偶数（视频编码要求）。 */
export function getFilmSize(longEdge: number, aspect = filmAspect) {
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);
  return aspect >= 1 ? { width: even(longEdge), height: even(longEdge / aspect) } : { width: even(longEdge * aspect), height: even(longEdge) };
}
export const focalLimits = { min: 12, max: 200 } as const;
export const minShotSeconds = 0.2;
/** 只有机位、没有任何演绎动线时，成片的最短长度（秒）。 */
export const minFilmSeconds = 10;
/** 白模预演成片与演绎的最大总时长（秒）。 */
export const maxFilmSeconds = 60;
export const maxPathPoints = 256;

function separation(a: Vector, b: Vector) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }

// 一个画面：机位、注视点、焦距和云台横滚角（荷兰角）。
export const cameraFramingSchema = z.strictObject({
  position: vector,
  target: vector,
  focalLength: z.number().finite().min(focalLimits.min).max(focalLimits.max),
  roll: z.number().finite().min(-180).max(180).optional(),
}).refine(framing => separation(framing.position, framing.target) > 0.000001, { path: ["target"], message: "摄像机位置与注视点不能重合" });

// 手录帧使用成片秒数，不随剪辑段移动、拉伸或拆分；24fps 允许同时记录 0 秒和 60 秒。
const recordingFrameSchema = cameraFramingSchema.safeExtend({ time: z.number().finite().min(0).max(maxFilmSeconds) });
const recordingSchema = z.array(recordingFrameSchema).min(1).max(maxFilmSeconds * 24 + 1)
  .refine(frames => frames.every((frame, index) => !index || frame.time > frames[index - 1]!.time), "手录帧时间须严格递增");

// ACT: 点跟踪：point是点中的那一点——有objectId时记在物体自己的坐标里（物体走动、转身都跟着），没有时是场景里固定的一点。
// aim是云台盯住这一点；follow是机位带着当前相对位置跟着它走。
// 云台手感（像稳定器的智能跟随）：smooth是跟随的平滑时间（秒），目标突然变化时镜头柔和地追过去；
// deadzone是死区角度，目标在死区里晃动镜头不动；limit是限位，相对镜头原本朝向最多转多少度，超出就停在限位上。
export const cameraTrackingSchema = z.strictObject({
  objectId: identifier.optional(),
  point: vector.optional(),
  mode: z.enum(["aim", "follow"]),
  smooth: z.number().finite().min(0).max(3).optional(),
  deadzone: z.number().finite().min(0).max(30).optional(),
  limit: z.number().finite().min(5).max(180).optional(),
  // 防抖（0–1）：被拍物体剧烈抖动、高速旋转时，镜头盯的是理顺后的位置，不跟着乱晃乱甩。
  stabilize: z.number().finite().min(0).max(1).optional(),
}).refine(track => !!track.objectId || !!track.point, { path: ["point"], message: "跟踪需要一个物体或一个点" });
export const trackingDefaults = { smooth: 0.4, deadzone: 0, limit: 180, stabilize: 0.5 } as const;

// 电影运镜原语预设（全部 optional，兼容旧版文档）。
export const cameraMovePresets = [
  "pushIn",
  "pullReveal",
  "dollyZoom",
  "arcOrbitLeft",
  "arcOrbitRight",
  "whipPanLeft",
  "whipPanRight",
  "craneUp",
  "craneDown",
  "steadicamFollow",
  "overShoulder",
] as const;
export type CameraMovePreset = (typeof cameraMovePresets)[number];

// 三分法与动态运动提前量构图参数（全部 optional）。
export const cameraCompositionSchema = z.strictObject({
  offsetX: z.number().finite().min(-0.8).max(0.8).optional(),
  offsetY: z.number().finite().min(-0.8).max(0.8).optional(),
  headroom: z.number().finite().min(0).max(0.6).optional(),
  leadRoom: z.number().finite().min(0).max(1).optional(),
});

// 普通镜头从 frame 出发，沿 path 移动、摇向 aimEnd，keys 控制焦段、朝向和机高；手录直接使用完整画面。
const shotFields = {
  frame: cameraFramingSchema,
  recording: recordingSchema.optional(),
  // 离地米数，由视口按机位脚下地形换算；调整高度时保持注视点或视线方向。
  height: coordinate.optional(),
  heightMode: z.enum(["target", "direction"]).optional(),
  style: z.enum(["standard", "handheld", "steadicam"]).optional(),
  path: z.array(pathPoint).min(2).max(maxPathPoints).optional(),
  aimEnd: vector.optional(),
  easing: z.enum(cameraEasingKinds).optional(),
  // 这段镜头自己的跟踪：同一台机位不同镜头段可以盯不同的东西；没有时沿用机位的跟踪。
  track: cameraTrackingSchema.optional(),
  keys: z.array(shotKeySchema).max(64).optional(),
  // 手持感：shake是晃动强度（0–1），shakeRate是晃动节奏倍数，shakeStyle决定呼吸/步行/冲击噪声质感；按时间确定性生成。
  shake: z.number().finite().min(0).max(1).optional(),
  shakeRate: z.number().finite().min(0.25).max(4).optional(),
  shakeStyle: z.enum(cameraShakeStyles).optional(),
  // 电影构图偏移与动态运动提前量（三分法、头顶留白与运动前方留白）。
  composition: cameraCompositionSchema.optional(),
  // 临界阻尼弹簧时间常数（0–2秒），模拟斯坦尼康惯性与云台柔和启停。
  damping: z.number().finite().min(0).max(2).optional(),
  // 电影运镜原语标记（如 dollyZoom 实时同步焦段、steadicamFollow 斯坦尼康手感等）。
  movePreset: z.enum(cameraMovePresets).optional(),
  // 几台机位的镜头段时间重叠时，成片播front大的那段（在成片行里点选决定）。
  front: z.number().int().min(0).max(1000000).optional(),
  // 镜头备注仅用于编辑和镜头表，不叠加到预演画面。
  note: z.string().trim().min(1).max(500).optional(),
};

export const cameraShotSchema = z.strictObject({
  id: identifier,
  // 成片时间（秒），0是演绎开始的那一刻。
  start: seconds,
  end: seconds,
  ...shotFields,
}).refine(shot => shot.end - shot.start >= minShotSeconds - 0.000001, { path: ["end"], message: "镜头段不能短于0.2秒" });


// 机位自身的frame是没有镜头段时的画面；成片切镜只看各段的时间范围。
export const cameraTrackSchema = z.strictObject({
  id: identifier,
  name: z.string().trim().min(1).max(160),
  enabled: z.boolean().optional(),
  frame: cameraFramingSchema,
  shots: z.array(cameraShotSchema).max(64).optional(),
  track: cameraTrackingSchema.optional(),
}).superRefine((camera, context) => {
  const shots = camera.shots ?? [];
  if (new Set(shots.map(shot => shot.id)).size !== shots.length) context.addIssue({ code: "custom", path: ["shots"], message: "同一机位的镜头段ID不能重复" });
  for (let index = 1; index < shots.length; index++) {
    if (shots[index]!.start < shots[index - 1]!.end - 0.000001) context.addIssue({ code: "custom", path: ["shots", index, "start"], message: "镜头段须按时间排列且互不重叠" });
  }
});

export type CameraFraming = z.infer<typeof cameraFramingSchema>;
export type CameraShot = z.infer<typeof cameraShotSchema>;
export type CameraTracking = z.infer<typeof cameraTrackingSchema>;
export type SceneCamera = z.infer<typeof cameraTrackSchema>;
const takeKeys = ["frame", "recording", "height", "heightMode", "style", "path", "aimEnd", "easing", "shake", "shakeRate", "track", "keys", "shakeStyle", "composition", "damping", "movePreset"] as const;
export type CameraTake = Pick<CameraShot, (typeof takeKeys)[number]>;
/** 取样参数（全可选，保持旧版两参调用完全兼容）。 */
export type SampleCameraTakeOptions = {
  time?: number;
  duration?: number;
  subjectVelocity?: Vector;
  subjectFacing?: Vector;
  skipComposition?: boolean;
};
/** 跟踪求解附加选项（全可选，支持构图偏置、运动提前量、希区柯克同步变焦与弹簧阻尼）。 */
export type CameraTrackingApplyOptions = {
  composition?: CameraComposition;
  subjectVelocity?: Vector;
  subjectFacing?: Vector;
  dollyZoom?: boolean;
  dollyReferenceDistance?: number;
  previousPose?: CameraFraming;
  deltaTime?: number;
  damping?: number;
};
/** 场景机位采样扩展选项（可选提供按时间求主体位置的回调，用于估算运动速度驱动 leadRoom）。 */
export type SampleSceneCameraOptions = {
  subjectVelocity?: Vector;
  subjectFacing?: Vector;
  resolveAt?: (track: CameraTracking, time: number) => Vector | undefined;
};
/** 取样出来的画面：有关键点时带up（画面上方向），整圈翻滚、翻跟头都能表示；存回文档前用toFraming去掉。 */
export type CameraPose = CameraFraming & { up?: Vector };
export function toFraming(pose: CameraPose): CameraFraming {
  const frame = copyFraming(pose);
  if (!pose.up) return frame;
  // 手拍起幅可能来自越过垂直方向的关键点，按实际画面上方向还原横滚，不能直接丢掉 up。
  const { right, up } = getCameraBasis(pose);
  const axis = pose.up;
  const project = (onto: Vector) => axis.x * onto.x + axis.y * onto.y + axis.z * onto.z;
  const roll = wrapDegrees(Math.atan2(project(right), project(up)) * 180 / Math.PI);
  if (roll) frame.roll = roll;
  else delete frame.roll;
  return frame;
}
/** 跟踪用：给出跟踪点此刻的世界坐标；物体不存在时返回undefined，镜头退回到写下的画面。 */
export type CameraSubjectResolver = (track: CameraTracking) => Vector | undefined;

function clampUnit(value: number) { return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0; }
function clampCoordinate(value: number) { return Math.min(10000, Math.max(-10000, value)); }
function clampVector(value: Vector): Vector { return { x: clampCoordinate(value.x), y: clampCoordinate(value.y), z: clampCoordinate(value.z) }; }
function clampFocal(value: number) { return Math.min(focalLimits.max, Math.max(focalLimits.min, value)); }
function length(value: Vector) { return Math.hypot(value.x, value.y, value.z); }
function scaled(value: Vector, amount: number): Vector { return { x: value.x * amount, y: value.y * amount, z: value.z * amount }; }
function added(a: Vector, b: Vector): Vector { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
function difference(a: Vector, b: Vector): Vector { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
function mixed(a: Vector, b: Vector, amount: number): Vector { return { x: a.x + (b.x - a.x) * amount, y: a.y + (b.y - a.y) * amount, z: a.z + (b.z - a.z) * amount }; }
function normalized(value: Vector): Vector { const size = length(value); return size > 0.000001 ? scaled(value, 1 / size) : { x: 0, y: 0, z: -1 }; }
function cross(a: Vector, b: Vector): Vector { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
function copyFraming(framing: CameraFraming): CameraFraming { return { position: { ...framing.position }, target: { ...framing.target }, focalLength: framing.focalLength, ...(framing.roll ? { roll: framing.roll } : {}) }; }
function withFraming(framing: CameraFraming, position: Vector, target: Vector, focalLength = framing.focalLength): CameraFraming {
  return { ...copyFraming(framing), position, target, focalLength };
}

/** 画面的前、右、上方向和机位到注视点的距离。 */
export function getCameraBasis(framing: CameraFraming) {
  const offset = difference(framing.target, framing.position);
  const forward = normalized(offset);
  const side = cross(forward, { x: 0, y: 1, z: 0 });
  const right = length(side) > 0.000001 ? normalized(side) : { x: 1, y: 0, z: 0 };
  return { forward, right, up: cross(right, forward), distance: Math.max(0.000001, length(offset)) };
}

const pathCache = new WeakMap<readonly Vector[], number[]>();
function pathLengths(points: readonly Vector[]) {
  let lengths = pathCache.get(points);
  if (!lengths) {
    lengths = [0];
    for (let index = 1; index < points.length; index++) lengths.push(lengths[index - 1]! + separation(points[index - 1]!, points[index]!));
    pathCache.set(points, lengths);
  }
  return lengths;
}
// ACT: 轨迹存的是锚点，机位走的是穿过各锚点的平滑曲线（向心Catmull-Rom，不会打圈）；锚点i正好在曲线第i*curveSteps个点上。
// 很密的旧轨迹（几十上百个点）本身已经够顺，原样使用。
export const curveSteps = 12;
const curveCache = new WeakMap<readonly Vector[], readonly Vector[]>();
function curveSegment(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: number): Vector {
  const knot = (a: Vector, b: Vector) => Math.max(1e-4, Math.sqrt(separation(a, b)));
  const t1 = knot(p0, p1), t2 = t1 + knot(p1, p2), t3 = t2 + knot(p2, p3);
  const u = t1 + (t2 - t1) * t;
  const blend = (a: Vector, b: Vector, from: number, to: number) => mixed(a, b, (u - from) / (to - from));
  const a1 = blend(p0, p1, 0, t1), a2 = blend(p1, p2, t1, t2), a3 = blend(p2, p3, t2, t3);
  return blend(blend(a1, a2, 0, t2), blend(a2, a3, t1, t3), t1, t2);
}
export function getPathCurve(points: readonly Vector[]): readonly Vector[] {
  if (points.length < 2 || points.length > 48) return points;
  let curve = curveCache.get(points);
  if (curve) return curve;
  const result: Vector[] = [];
  for (let index = 0; index < points.length - 1; index++) {
    const p1 = points[index]!, p2 = points[index + 1]!;
    const p0 = points[index - 1] ?? difference(scaled(p1, 2), p2), p3 = points[index + 2] ?? difference(scaled(p2, 2), p1);
    for (let step = 0; step < curveSteps; step++) result.push(step ? clampVector(curveSegment(p0, p1, p2, p3, step / curveSteps)) : { ...p1 });
  }
  result.push({ ...points[points.length - 1]! });
  curve = result;
  curveCache.set(points, curve);
  return curve;
}
/** 把手画的线精简成少量锚点（保留拐弯处），最多max个；曲线穿过这些锚点，形状和画的一样顺。 */
export function toPathAnchors<T extends Vector>(points: readonly T[], max = 10): T[] {
  if (points.length <= 2) return points.map(point => ({ ...point }));
  const length = polylineLength(points);
  let tolerance = Math.max(0.03, length * 0.012);
  for (;;) {
    const keep = new Set([0, points.length - 1]);
    const stack: [number, number][] = [[0, points.length - 1]];
    while (stack.length) {
      const [from, to] = stack.pop()!;
      const a = points[from]!, b = points[to]!, chord = difference(b, a), span = Math.max(1e-9, chord.x ** 2 + chord.y ** 2 + chord.z ** 2);
      let worst = -1, worstDistance = tolerance;
      for (let index = from + 1; index < to; index++) {
        const offset = difference(points[index]!, a);
        const t = Math.min(1, Math.max(0, (offset.x * chord.x + offset.y * chord.y + offset.z * chord.z) / span));
        const distance = separation(points[index]!, added(a, scaled(chord, t)));
        if (distance > worstDistance) { worst = index; worstDistance = distance; }
      }
      if (worst > 0) { keep.add(worst); stack.push([from, worst], [worst, to]); }
    }
    if (keep.size <= max) return [...keep].sort((x, y) => x - y).map(index => ({ ...points[index]! }));
    tolerance *= 1.5;
  }
}
/** 沿轨迹曲线按弧长取第progress处的位置，机位在轨迹上匀速前进（再由缓动决定起停）。 */
export function sampleCameraPath(anchors: readonly Vector[], progress: number): Vector {
  const points = getPathCurve(anchors);
  const lengths = pathLengths(points);
  const total = lengths[lengths.length - 1]!;
  if (total <= 0.000001) return { ...points[0]! };
  const goal = total * clampUnit(progress);
  let index = 1;
  while (index < lengths.length - 1 && lengths[index]! < goal) index++;
  const span = lengths[index]! - lengths[index - 1]!;
  return mixed(points[index - 1]!, points[index]!, span > 0 ? (goal - lengths[index - 1]!) / span : 0);
}

export function getPathLength(points: readonly Vector[]) { const curve = getPathCurve(points); return pathLengths(curve)[curve.length - 1]!; }
function polylineLength(points: readonly Vector[]) { return pathLengths(points)[points.length - 1]!; }

function signedDegrees(value: number) { return ((value + 180) % 360 + 360) % 360 - 180; }

function sampleRecording(frames: NonNullable<CameraTake["recording"]>, time: number): CameraFraming {
  let left = 0, right = frames.length - 1;
  if (!Number.isFinite(time) || time <= frames[left]!.time) return copyFraming(frames[left]!);
  if (time >= frames[right]!.time) return copyFraming(frames[right]!);
  while (right - left > 1) {
    const mid = (left + right) >> 1;
    if (frames[mid]!.time <= time) left = mid;
    else right = mid;
  }
  const a = frames[left]!, b = frames[right]!;
  if (time === a.time) return copyFraming(a);
  const t = (time - a.time) / (b.time - a.time);
  const position = mixed(a.position, b.position, t);
  let target = mixed(a.target, b.target, t);
  // 两帧视线恰好相反时绕侧面转过去，避免插值穿过机位。
  const from = difference(a.target, a.position), to = difference(b.target, b.position);
  if (length(added(normalized(from), normalized(to))) < 0.000001) {
    target = added(target, scaled(getCameraBasis(a).right, Math.sin(Math.PI * t) * (length(from) + length(to)) / 2));
  }
  const focalLength = a.focalLength + (b.focalLength - a.focalLength) * t;
  const roll = signedDegrees((a.roll ?? 0) + signedDegrees((b.roll ?? 0) - (a.roll ?? 0)) * t);
  return { position, target, focalLength, ...(roll ? { roll } : {}) };
}

function computeDollyZoomFocal(frame: CameraFraming, position: Vector, target: Vector, referenceDistance?: number) {
  const initialDistance = Math.max(0.05, referenceDistance ?? separation(frame.position, frame.target));
  const currentDistance = Math.max(0.05, separation(position, target));
  return clampFocal(frame.focalLength * (currentDistance / initialDistance));
}

function resolveTakeDuration(take: CameraTake, override?: number) {
  if (override !== undefined && Number.isFinite(override) && override > 0) return override;
  const timed = take as Partial<Pick<CameraShot, "start" | "end">>;
  if (timed.start !== undefined && timed.end !== undefined && timed.end > timed.start) {
    return Math.max(minShotSeconds, timed.end - timed.start);
  }
  return 3;
}

/** 一段取景在进度progress（0–1）时的画面，不含跟踪；支持电影缓动、临界阻尼弹簧、希区柯克同步变焦与三分法构图偏移。 */
export function sampleCameraTake(take: CameraTake, progress: number, options?: SampleCameraTakeOptions): CameraPose {
  const t = clampUnit(progress);
  const frames = take.recording;
  if (frames?.length) {
    const start = frames[0]!.time;
    return sampleRecording(frames, options?.time ?? start + (frames.at(-1)!.time - start) * t);
  }
  const amount = evaluateCameraEasing(take.easing, t);
  const { frame } = take;
  const damping = take.damping ?? 0;
  const duration = resolveTakeDuration(take, options?.duration);
  const evalPosition = (sampleProgress: number): Vector => {
    const eased = evaluateCameraEasing(take.easing, sampleProgress);
    return take.path ? sampleCameraPath(take.path, eased) : { ...frame.position };
  };
  const evalTarget = (sampleProgress: number): Vector => {
    const eased = evaluateCameraEasing(take.easing, sampleProgress);
    return take.aimEnd ? mixed(frame.target, take.aimEnd, eased) : { ...frame.target };
  };
  const position = take.path
    ? damping > 0.0001
      ? sampleDampedTrajectory(evalPosition, t, duration, damping)
      : sampleCameraPath(take.path, amount)
    : { ...frame.position };
  let target = take.aimEnd
    ? damping > 0.0001
      ? sampleDampedTrajectory(evalTarget, t, duration, damping)
      : mixed(frame.target, take.aimEnd, amount)
    : { ...frame.target };
  if (separation(position, target) <= 0.000001) target = added(position, getCameraBasis(frame).forward);
  const dollyFocal = take.movePreset === "dollyZoom" ? computeDollyZoomFocal(frame, position, target) : frame.focalLength;
  const focalLength = dollyFocal;
  if (!options?.skipComposition && take.composition) {
    target = computeCompositionAim({
      position,
      target,
      focalLength,
      aspect: filmAspect,
      composition: take.composition,
      subjectVelocity: options?.subjectVelocity,
      subjectFacing: options?.subjectFacing,
    });
    if (separation(position, target) <= 0.000001) target = added(position, getCameraBasis(frame).forward);
  }
  const roll = frame.roll ?? 0;
  if (!take.keys?.length) return { position, target, focalLength, ...(Math.abs(roll) > 0.0001 ? { roll } : {}) };
  // 镜头关键点按时间（不是缓动后的位置）过渡焦段与朝向；希区柯克变焦时保持焦段与实时距离严格同步。
  const lens = getShotKeyValues(take, t);
  const finalFocal = take.movePreset === "dollyZoom" ? dollyFocal : clampFocal(lens.focal);
  return { ...orientCamera(position, target, roll, lens.pan, lens.tilt, lens.roll), focalLength: finalFocal };
}

function wrapDegrees(value: number) { const wrapped = signedDegrees(value); return Math.abs(wrapped) < 0.0001 ? 0 : Math.round(wrapped * 100) / 100; }
/**
 * 从机位看向注视点的原朝向出发，再转向pan、俯仰tilt、翻滚roll（度）。用“画面上方向”up表示结果，
 * 俯仰越过±90°（翻跟头）、翻滚转整圈都连续，不会在头顶突然翻转。
 */
export function orientCamera(position: Vector, target: Vector, baseRoll: number, pan: number, tilt: number, roll: number): CameraPose {
  const offset = difference(target, position);
  const distance = Math.max(0.000001, length(offset));
  const forward0 = scaled(offset, 1 / distance);
  const yaw = Math.atan2(forward0.x, -forward0.z) + pan * Math.PI / 180;
  const pitch = Math.asin(Math.min(1, Math.max(-1, forward0.y))) + tilt * Math.PI / 180;
  const forward = { x: Math.cos(pitch) * Math.sin(yaw), y: Math.sin(pitch), z: -Math.cos(pitch) * Math.cos(yaw) };
  const right = { x: Math.cos(yaw), y: 0, z: Math.sin(yaw) };
  const up0 = cross(right, forward);
  const angle = (baseRoll + roll) * Math.PI / 180;
  const up = normalized(added(scaled(up0, Math.cos(angle)), scaled(cross(forward, up0), Math.sin(angle))));
  const total = wrapDegrees(baseRoll + roll);
  return { position: { ...position }, target: clampVector(added(position, scaled(forward, distance))), focalLength: 35, ...(total ? { roll: total } : {}), up };
}
/**
 * 曲线穿过每个关键点：中间的关键点按前后走势定斜率（单调三次插值，不会冲过头），首尾斜率为0缓入缓出；
 * 只有两个关键点时就是普通的缓入缓出。速度在关键点处连续，推拉、转向不会每到一个点顿一下。
 */
function throughKeys(times: readonly number[], values: readonly number[], t: number) {
  const count = values.length;
  if (count === 1 || t <= times[0]!) return values[0]!;
  if (t >= times[count - 1]!) return values[count - 1]!;
  let index = 1;
  while (index < count - 1 && t > times[index]!) index++;
  const span = (at: number) => Math.max(0.000001, times[at + 1]! - times[at]!);
  const slope = (at: number) => (values[at + 1]! - values[at]!) / span(at);
  const tangent = (at: number) => {
    if (at <= 0 || at >= count - 1) return 0;
    const before = slope(at - 1), after = slope(at);
    if (before * after <= 0) return 0;
    const w1 = 2 * span(at) + span(at - 1), w2 = span(at) + 2 * span(at - 1);
    return (w1 + w2) / (w1 / before + w2 / after);
  };
  const h = span(index - 1), x = (t - times[index - 1]!) / h, x2 = x * x, x3 = x2 * x;
  return (2 * x3 - 3 * x2 + 1) * values[index - 1]! + (x3 - 2 * x2 + x) * h * tangent(index - 1) + (-2 * x3 + 3 * x2) * values[index]! + (x3 - x2) * h * tangent(index);
}
/** 这段镜头第progress（0–1时间进度）时刻的焦段、转向、俯仰、翻滚：曲线平滑穿过各关键点，焦段按倍率过渡，看起来匀速推拉。 */
export function getShotKeyValues(take: Pick<CameraTake, "frame" | "keys">, progress: number): ShotKeyValues {
  const t = clampUnit(progress);
  const keys = [...(take.keys ?? [])].sort((a, b) => a.at - b.at);
  const start = { at: 0, focal: take.frame.focalLength, pan: 0, tilt: 0, roll: 0 };
  const frames = keys.length && keys[0]!.at <= 0.0001 ? keys : [start, ...keys];
  const times = frames.map(key => key.at);
  const channel = (pick: (key: (typeof frames)[number]) => number) => throughKeys(times, frames.map(pick), t);
  const focal = clampFocal(Math.exp(channel(key => Math.log(Math.max(1, key.focal)))));
  return { focal, pan: channel(key => key.pan), tilt: channel(key => key.tilt), roll: channel(key => key.roll) };
}

/** 段内离地米数；手录已有完整世界坐标，未指定高度的普通镜头也保留原机位 Y。 */
export function getTakeHeight(take: CameraTake, progress: number): number | undefined {
  if (take.recording?.length) return undefined;
  const keys = take.keys?.filter(key => key.height !== undefined).sort((a, b) => a.at - b.at);
  if (!keys?.length) return take.height;
  const times = keys.map(key => key.at), heights = keys.map(key => key.height!);
  if (take.height !== undefined && times[0]! > 0) {
    times.unshift(0);
    heights.unshift(take.height);
  }
  return throughKeys(times, heights, clampUnit(progress));
}

/** 每个锚点在轨迹曲线上的弧长位置（米）。 */
function anchorDistances(points: readonly Vector[]) {
  const curve = getPathCurve(points);
  const lengths = pathLengths(curve);
  return points.map((_, index) => lengths[curve === points ? index : index * curveSteps]!);
}
/** 手录已经包含完整朝向和位置，不再叠加镜头段或机位的跟踪。 */
function takeTracking(camera: SceneCamera, shot?: CameraShot) {
  return shot?.recording?.length ? undefined : shot?.track ?? camera.track;
}
export function getCameraTrackingAt(camera: SceneCamera, time: number): CameraTracking | undefined {
  return getContinuousCameraTracking(camera, time);
}
// ACT: 风格只在跟踪、云台之后叠一次，手录存未叠风格的画面。新风格按机位取种子，拆段不重置相位。
export function applyHandheld(pose: CameraFraming, camera: SceneCamera, time: number): CameraFraming {
  const at = Number.isFinite(time) ? Math.max(0, time) : 0;
  const shot = getContinuousCameraShot(camera, at)?.shot;
  if (!shot || shot.style === "standard") return pose;
  const steady = shot.style === "steadicam";
  const amount = (shot.shake ?? (shot.style ? 0.35 : 0)) * (steady ? 0.3 : 1);
  if (amount <= 0) return pose;
  const fullClock = shot.style || shot.recording?.length;
  const clock = fullClock ? at : Math.min(shot.end, Math.max(shot.start, at));
  const sample = sampleHandheldShake({
    time: clock,
    shotStart: fullClock ? 0 : shot.start,
    seed: hashCameraSeed(fullClock ? camera.id : shot.id),
    amount,
    rate: (shot.shakeRate ?? 1) * (steady ? 0.45 : 1),
    style: shot.shakeStyle ?? "breath",
  });
  const posed = pose as CameraPose;
  if (posed.up) {
    // 有up（关键点控制的朝向，可能倒着拍）：在镜头自己的坐标里加位移、转向、俯仰和翻滚。
    const offsetVector = difference(pose.target, pose.position), distance = length(offsetVector);
    const forward = normalized(offsetVector), up = normalized(posed.up), right = normalized(cross(forward, up));
    const shift = added(added(scaled(right, sample.shiftRight), scaled(up, sample.shiftUp)), scaled(forward, sample.shiftForward));
    const position = clampVector(added(pose.position, shift));
    const turned = normalized(added(added(forward, scaled(right, Math.tan(sample.yawDeg * Math.PI / 180))), scaled(up, Math.tan(sample.pitchDeg * Math.PI / 180))));
    const upright = normalized(difference(up, scaled(turned, up.x * turned.x + up.y * turned.y + up.z * turned.z)));
    const angle = sample.rollDeg * Math.PI / 180;
    return { ...pose, position, target: clampVector(added(position, scaled(turned, distance))), up: normalized(added(scaled(upright, Math.cos(angle)), scaled(cross(turned, upright), Math.sin(angle)))) } as CameraPose;
  }
  const { right, up, forward } = getCameraBasis(pose);
  const offset = added(added(scaled(right, sample.shiftRight), scaled(up, sample.shiftUp)), scaled(forward, sample.shiftForward));
  const moved = withFraming(pose, clampVector(added(pose.position, offset)), clampVector(added(pose.target, offset)));
  const looked = lookCamera(moved, sample.yawDeg * Math.PI / 180, sample.pitchDeg * Math.PI / 180);
  return rollCamera(looked, sample.rollDeg);
}

export function getCameraShot(camera: SceneCamera, shotId?: string | null) {
  return shotId ? camera.shots?.find(shot => shot.id === shotId) : undefined;
}

/** 盖住这一刻的镜头段。时间范围含头不含尾，相邻两段在交界处属于后一段。 */
export function getCameraShotAt(camera: SceneCamera, time: number) {
  return camera.shots?.find(shot => time >= shot.start && time < shot.end);
}

/**
 * ACT: 多机位全程连续采样：单台机位在自身镜头段之外的时刻也保持连贯画面（首段前守起始机位与跟踪，段间/末段后守上一段落幅与跟踪），
 * 避免导出的全程机位视频在镜头段边界瞬移跳回静态原点或丢失跟拍主体。
 */
export function getContinuousCameraShot(camera: SceneCamera, time: number): { shot: CameraShot; progress: number } | undefined {
  const shots = camera.shots;
  if (!shots?.length) return undefined;
  const at = Number.isFinite(time) ? Math.max(0, time) : 0;
  const ordered = shots.length > 1 ? [...shots].sort((a, b) => a.start - b.start) : shots;
  const first = ordered[0]!;
  if (at < first.start) return { shot: first, progress: 0 };
  let previous = first;
  for (const shot of ordered) {
    if (at >= shot.start && at < shot.end) {
      return { shot, progress: (at - shot.start) / Math.max(0.000001, shot.end - shot.start) };
    }
    if (shot.end <= at) previous = shot;
    else break;
  }
  return { shot: previous, progress: 1 };
}

/** 连续机位全程导出时这一刻生效的跟踪。 */
export function getContinuousCameraTracking(camera: SceneCamera, time: number): CameraTracking | undefined {
  return takeTracking(camera, getContinuousCameraShot(camera, time)?.shot);
}

function estimateSubjectVelocity(track: CameraTracking, time: number, resolveAt?: (track: CameraTracking, at: number) => Vector | undefined): Vector | undefined {
  if (!resolveAt) return undefined;
  const eps = 0.06;
  const before = resolveAt(track, Math.max(0, time - eps));
  const after = resolveAt(track, time + eps);
  if (!before || !after) return undefined;
  const span = (time + eps) - Math.max(0, time - eps);
  if (span <= 1e-4) return undefined;
  return scaled(difference(after, before), 1 / span);
}

/** 监看和单机位导出共用采样；成片是否上画仍由 getCameraShotAt 判定。 */
export function sampleSceneCamera(
  camera: SceneCamera,
  time: number,
  resolve?: CameraSubjectResolver,
  options?: SampleSceneCameraOptions,
): CameraFraming {
  return sampleContinuousCamera(camera, time, resolve, options);
}

/** 单机位全程连续画面：无镜头段时沿用机位自身取景与跟踪；有镜头段时在首段前守起点、段内走运镜、段后守落幅。 */
export function sampleContinuousCamera(
  camera: SceneCamera,
  time: number,
  resolve?: CameraSubjectResolver,
  options?: SampleSceneCameraOptions,
): CameraFraming {
  const at = Number.isFinite(time) ? Math.max(0, time) : 0;
  const active = getContinuousCameraShot(camera, at);
  const shot = active?.shot;
  const track = takeTracking(camera, shot);
  const resolver: CameraSubjectResolver | undefined = resolve ?? (options?.resolveAt ? item => options.resolveAt!(item, at) : undefined);
  const subject = track && resolver?.(track);
  const subjectVelocity = options?.subjectVelocity ?? (track && subject ? estimateSubjectVelocity(track, at, options?.resolveAt) : undefined);
  const duration = shot ? Math.max(minShotSeconds, shot.end - shot.start) : undefined;
  const pose = active
    ? sampleCameraTake(active.shot, active.progress, {
        time: at,
        duration,
        subjectVelocity,
        subjectFacing: options?.subjectFacing,
        skipComposition: !!(subject && active.shot.composition),
      })
    : copyFraming(camera.frame);
  if (!track || !subject) return pose;
  return applyCameraTracking(pose, track, () => subject, {
    composition: shot?.composition,
    subjectVelocity,
    subjectFacing: options?.subjectFacing,
    dollyZoom: shot?.movePreset === "dollyZoom",
    dollyReferenceDistance: shot ? separation(shot.frame.position, shot.frame.target) : undefined,
    damping: shot?.damping,
  });
}

export function applyCameraTracking(
  pose: CameraFraming,
  track: CameraTracking | undefined,
  resolve?: CameraSubjectResolver,
  options?: CameraTrackingApplyOptions,
): CameraFraming {
  const subject = track && resolve?.(track);
  if (!track || !subject) return pose;
  let position = track.mode === "follow" ? clampVector(added(subject, difference(pose.position, pose.target))) : { ...pose.position };
  let aimTarget: Vector = { ...subject };
  if (options?.previousPose && options.deltaTime && options.deltaTime > 0) {
    const smoothTime = options.damping ?? track.smooth ?? trackingDefaults.smooth;
    if (smoothTime > 0.0001) {
      const zeroVelocity = { x: 0, y: 0, z: 0 };
      if (track.mode === "follow") {
        position = clampVector(stepCriticallyDampedSpringVec3(options.previousPose.position, position, zeroVelocity, smoothTime, options.deltaTime).value);
      }
      aimTarget = clampVector(stepCriticallyDampedSpringVec3(options.previousPose.target, aimTarget, zeroVelocity, smoothTime, options.deltaTime).value);
    }
  }
  if (separation(position, aimTarget) <= 0.000001) return pose;
  const focalLength = options?.dollyZoom
    ? computeDollyZoomFocal(pose, position, aimTarget, options.dollyReferenceDistance)
    : pose.focalLength;
  if (options?.composition) {
    const framedTarget = computeCompositionAim({
      position,
      target: aimTarget,
      focalLength,
      aspect: filmAspect,
      composition: options.composition,
      subjectVelocity: options.subjectVelocity,
      subjectFacing: options.subjectFacing,
    });
    if (separation(position, framedTarget) > 0.000001) aimTarget = framedTarget;
  }
  return { ...pose, position, target: aimTarget, focalLength };
}

/** 这一刻有镜头段的机位，按成片优先级排好：front大的在前，一样时开始得晚的在前。 */
export function getCoveringCameras(cameras: readonly SceneCamera[], time: number): { camera: SceneCamera; shot: CameraShot }[] {
  const result: { camera: SceneCamera; shot: CameraShot }[] = [];
  for (const camera of cameras) {
    if (camera.enabled === false) continue;
    const shot = getCameraShotAt(camera, time);
    if (shot) result.push({ camera, shot });
  }
  return result.sort((a, b) => (b.shot.front ?? 0) - (a.shot.front ?? 0) || b.shot.start - a.shot.start);
}
/** 成片这一刻用哪台机位：只有镜头段盖住这一刻的机位才上画，重叠时按优先级；没有镜头段的时刻成片是黑场。 */
export function getProgramCamera(cameras: readonly SceneCamera[], time: number): SceneCamera | undefined {
  return getCoveringCameras(cameras, time)[0]?.camera;
}
/** 所有镜头段里最大的front，新镜头段或被选中上画的镜头段取它加一。 */
export function getTopShotFront(cameras: readonly SceneCamera[]) {
  return cameras.reduce((top, camera) => Math.max(top, ...(camera.shots ?? []).map(shot => shot.front ?? 0)), 0);
}

/** 成片行保留每个上画镜头的切点，同一镜头内仅在候选机位变化时再分段。 */
export function getProgramSegments(cameras: readonly SceneCamera[], duration: number): { start: number; end: number; cameraId: string; choices: string[] }[] {
  const end = Math.max(duration, 0.000001);
  const times = new Set([0]);
  for (const camera of cameras) for (const shot of camera.shots ?? []) { times.add(shot.start); times.add(shot.end); }
  // choices：这一段时间里同时有镜头段的机位（多于一个就是重叠，可在成片行里选播哪个）。
  const segments: { start: number; end: number; cameraId: string; choices: string[] }[] = [];
  let openShot: CameraShot | undefined;
  for (const time of [...times].filter(time => time >= 0 && time < end).sort((a, b) => a - b)) {
    const covering = getCoveringCameras(cameras, time);
    const active = covering[0];
    const last = segments.at(-1);
    // 没有镜头段的空档不出现在成片行里。
    if (!active) { if (openShot && last) last.end = time; openShot = undefined; continue; }
    const { camera, shot } = active;
    const choices = covering.map(item => item.camera.id);
    if (openShot === shot && last && last.cameraId === camera.id && last.choices.join() === choices.join()) continue;
    if (openShot && last) last.end = time;
    segments.push({ start: time, end, cameraId: camera.id, choices });
    openShot = shot;
  }
  return segments;
}

/** 所有机位里最晚结束的镜头段的结束时间，用来撑开成片长度。 */
export function getCamerasDuration(cameras: readonly SceneCamera[]) {
  return cameras.reduce((duration, camera) => Math.max(duration, ...(camera.shots ?? []).map(shot => shot.end)), 0);
}

/** time所在的空档（没有镜头段的时间范围）；time落在某个镜头段里时返回undefined。ignoreId用于移动或拉伸自己时把自己排除。 */
export function getCameraGap(camera: SceneCamera, time: number, ignoreId?: string): { start: number; end: number } | undefined {
  if (time >= maxFilmSeconds) return undefined;
  let start = 0, end = maxFilmSeconds;
  for (const shot of camera.shots ?? []) {
    if (shot.id === ignoreId) continue;
    if (time >= shot.start && time < shot.end) return undefined;
    if (shot.end <= time) start = Math.max(start, shot.end);
    else end = Math.min(end, shot.start);
  }
  return end > start ? { start, end } : undefined;
}

export function createSceneCamera(id: string, name: string, frame: CameraFraming): SceneCamera {
  return { id, name, frame: copyFraming(frame) };
}

/**
 * ACT: 切割镜头段：在成片第time秒把一段镜头切成前后两段，后段id为newId。
 * 普通运镜在切点处拆分轨迹；手拍只拆上画区间，完整录制和整轨编辑用的基准画面都不变。
 */
export function splitCameraShot(camera: SceneCamera, shotId: string, time: number, newId: string): SceneCamera {
  const shot = getCameraShot(camera, shotId);
  if (!shot || !Number.isFinite(time) || time < shot.start + minShotSeconds - 1e-6 || time > shot.end - minShotSeconds + 1e-6) throw new Error("切点离镜头段两端太近（每段至少0.2秒）");
  if (shot.recording?.length) {
    const before = { ...shot, end: time };
    const after = { ...shot, id: newId, start: time };
    return { ...camera, shots: camera.shots!.flatMap(item => item.id === shotId ? [before, after] : [item]) };
  }
  const progress = (time - shot.start) / (shot.end - shot.start);
  const amount = evaluateCameraEasing(shot.easing, progress);
  const { frame } = shot;
  const actual = sampleCameraTake(shot, progress);
  const baseTarget = shot.aimEnd ? mixed(frame.target, shot.aimEnd, amount) : { ...frame.target };
  const baseFocal = shot.movePreset === "dollyZoom" ? actual.focalLength : frame.focalLength;
  const baseRoll = frame.roll ?? 0;
  let head: PathPoint[] | undefined, tail: PathPoint[] | undefined;
  if (shot.path) {
    const at = anchorDistances(shot.path);
    const cutArc = at[at.length - 1]! * amount;
    const cut = clampVector(sampleCameraPath(shot.path, amount));
    head = [...shot.path.filter((_, index) => at[index]! < cutArc - 0.01), cut];
    tail = [cut, ...shot.path.filter((_, index) => at[index]! > cutArc + 0.01)];
  }
  // 关键点按时间分到前后两段；切点两边各补一个关键点，切开后焦段、朝向接得上。
  let headKeys: ShotKey[] | undefined, tailKeys: ShotKey[] | undefined;
  if (shot.keys?.length) {
    const height = getTakeHeight(shot, progress);
    const values = { ...getShotKeyValues(shot, progress), ...(height !== undefined ? { height } : {}) };
    headKeys = [...shot.keys.filter(key => key.at < progress - 0.0001).map(key => ({ ...key, at: Math.min(1, key.at / progress) })), { id: shot.id + "-cut", at: 1, ...values }];
    tailKeys = [{ id: newId + "-cut", at: 0, ...values }, ...shot.keys.filter(key => key.at > progress + 0.0001).map(key => ({ ...key, at: Math.max(0, (key.at - progress) / (1 - progress)) }))];
  }
  const keep = (path: PathPoint[] | undefined) => path && path.length > 1 && getPathLength(path) >= 0.05 ? { path } : {};
  const { id: _id, start: _start, end: _end, path: _path, aimEnd: _aimEnd, keys: _keys, ...shared } = shot;
  const before: CameraShot = { ...shared, id: shot.id, start: shot.start, end: time, ...keep(head), ...(headKeys ? { keys: headKeys } : {}),
    ...(shot.aimEnd ? { aimEnd: baseTarget } : {}) };
  const tailFrame: CameraFraming = { position: tail ? { x: tail[0]!.x, y: tail[0]!.y, z: tail[0]!.z } : { ...frame.position }, target: baseTarget, focalLength: clampFocal(baseFocal), ...(Math.abs(baseRoll) > 0.0001 ? { roll: baseRoll } : {}) };
  const after: CameraShot = { ...shared, id: newId, start: time, end: shot.end, frame: separation(tailFrame.position, tailFrame.target) > 0.000001 ? tailFrame : toFraming(actual), ...keep(tail), ...(tailKeys ? { keys: tailKeys } : {}),
    ...(tailKeys?.[0]?.height !== undefined ? { height: tailKeys[0].height } : {}),
    ...(shot.aimEnd ? { aimEnd: shot.aimEnd } : {}) };
  return { ...camera, shots: (camera.shots ?? []).flatMap(item => item.id === shot.id ? [before, after] : [item]) };
}
export function insertCameraShot(camera: SceneCamera, shot: CameraShot): SceneCamera {
  return { ...camera, shots: [...(camera.shots ?? []), shot].sort((a, b) => a.start - b.start) };
}

export function removeCameraShot(camera: SceneCamera, shotId: string): SceneCamera {
  const shots = (camera.shots ?? []).filter(shot => shot.id !== shotId);
  const { shots: _shots, ...rest } = camera;
  return shots.length ? { ...rest, shots } : rest;
}

function cleanComposition(composition: CameraComposition | undefined): CameraComposition | undefined {
  if (!composition) return undefined;
  const cleaned: CameraComposition = {
    ...(composition.offsetX !== undefined && Math.abs(composition.offsetX) > 1e-5 ? { offsetX: composition.offsetX } : {}),
    ...(composition.offsetY !== undefined && Math.abs(composition.offsetY) > 1e-5 ? { offsetY: composition.offsetY } : {}),
    ...(composition.headroom !== undefined ? { headroom: composition.headroom } : {}),
    ...(composition.leadRoom !== undefined && composition.leadRoom > 1e-5 ? { leadRoom: composition.leadRoom } : {}),
  };
  return Object.keys(cleaned).length ? cleaned : undefined;
}

export function getCameraTake(source: CameraTake | SceneCamera): CameraTake {
  const { frame, recording, height, heightMode, style, shake, shakeRate, path, aimEnd, easing, track, keys, shakeStyle, composition, damping, movePreset }: CameraTake = source;
  const take: CameraTake = { frame };
  if (style) take.style = style;
  if (shake !== undefined) take.shake = shake;
  if (shakeRate !== undefined) take.shakeRate = shakeRate;
  if (shakeStyle) take.shakeStyle = shakeStyle;
  if (height !== undefined) take.height = height;
  if (heightMode) take.heightMode = heightMode;
  if (recording?.length) return { ...take, recording };
  if (path) take.path = path;
  if (aimEnd) take.aimEnd = aimEnd;
  if (easing && easing !== "smooth") take.easing = easing;
  if (track) take.track = track;
  if (keys?.length) take.keys = [...keys].sort((a, b) => a.at - b.at);
  const clean = cleanComposition(composition);
  if (clean) take.composition = clean;
  if (damping && damping > 0) take.damping = damping;
  if (movePreset) take.movePreset = movePreset;
  return take;
}
/** 改写一段镜头的取景；shotId为空时改机位自身的画面（只有frame）。 */
export function updateCameraTake(camera: SceneCamera, shotId: string | null | undefined, patch: (take: CameraTake) => CameraTake): SceneCamera {
  if (!shotId) return { ...camera, frame: copyFraming(patch({ frame: camera.frame }).frame) };
  return { ...camera, shots: camera.shots?.map(shot => {
    if (shot.id !== shotId) return shot;
    const next = getCameraTake(patch(getCameraTake(shot)));
    const rest = { ...shot } as Record<string, unknown>;
    for (const key of takeKeys) delete rest[key];
    return { ...rest, ...next } as CameraShot;
  }) };
}

// ACT: 取景窗里调画面是“整体改这段镜头”：相同的位移、变焦和横滚差应用于轨迹或每一帧录制，保留原时间。
export function reframeCameraTake(take: CameraTake, from: CameraFraming, to: CameraFraming): CameraTake {
  const move = difference(to.position, from.position), aim = difference(to.target, from.target);
  const zoom = to.focalLength / from.focalLength, turn = (to.roll ?? 0) - (from.roll ?? 0);
  const shift = (point: Vector) => clampVector(added(point, move));
  const adjust = (source: CameraFraming): CameraFraming => {
    const roll = turn ? signedDegrees((source.roll ?? 0) + turn) : source.roll;
    return { position: shift(source.position), target: clampVector(added(source.target, aim)), focalLength: clampFocal(source.focalLength * zoom), ...(roll ? { roll } : {}) };
  };
  const frame = adjust(take.frame);
  if (separation(frame.position, frame.target) <= 0.000001) return take;
  if (take.recording?.length) {
    const recording = take.recording.map(item => ({ ...adjust(item), time: item.time }));
    if (recording.some(item => separation(item.position, item.target) <= 0.000001)) return take;
    return { ...take, frame, recording };
  }
  const lift = (height?: number) => height === undefined ? {} : { height: clampCoordinate(height + move.y) };
  return {
    ...take, frame, ...lift(take.height),
    ...(take.path ? { path: take.path.map(shift) } : {}),
    ...(take.aimEnd ? { aimEnd: clampVector(added(take.aimEnd, aim)) } : {}),
    // 整体变焦时关键点的焦段一起按倍率变，推拉的节奏不变。
    ...(take.keys?.length ? { keys: take.keys.map(key => ({ ...key, ...lift(key.height), focal: clampFocal(key.focal * zoom) })) } : {}),
  };
}

/** 把划出的线变成机位轨迹：起点就是机位的位置，镜头仍对着原来的注视点。 */
export function setCameraTakePath(take: CameraTake, points: readonly PathPoint[]): CameraTake {
  if (take.recording?.length) return take;
  const path = simplifyPath(points);
  if (path.length < 2 || getPathLength(path) < 0.05) { const { path: _path, ...rest } = take; return rest; }
  const frame = { ...copyFraming(take.frame), position: { x: path[0]!.x, y: path[0]!.y, z: path[0]!.z } };
  if (separation(frame.position, frame.target) <= 0.000001) return take;
  return { ...getCameraTake(take), frame, path };
}

/**
 * 手绘稳定器：手画的线难免抖，这里替用户把它理顺，不需要钢笔工具。
 * 几乎是直线的一笔直接拉直；否则按弧长等距重采样，再做首尾固定的高斯平滑（线越长抹得越开），
 * 高低起伏一起抹平，机位不会跟着地面颠簸。
 */
export function smoothStroke(points: readonly Vector[]): Vector[] {
  const clean: Vector[] = [];
  for (const point of points) if (!clean.length || separation(clean[clean.length - 1]!, point) >= 0.02) clean.push(clampVector(point));
  if (clean.length < 2) return clean;
  const rawLength = polylineLength(clean);
  if (rawLength < 0.05) return [clean[0]!];
  // 先按弧长等距重采样，再做两遍首尾固定的高斯平滑（线越长抹得越开）。
  const samples = resamplePath(clean, Math.min(1, Math.max(0.1, rawLength / 200)));
  const spacing = polylineLength(samples) / (samples.length - 1);
  const sigma = Math.min(5, Math.max(0.4, rawLength * 0.06)) / spacing;
  let smooth = gaussianPath(gaussianPath(samples, sigma), sigma);
  // 理顺后偏离首尾连线不超过线长的5%，就当作想画一条直线。
  const first = smooth[0]!, last = smooth[smooth.length - 1]!;
  const chord = difference(last, first);
  const chordLength = Math.hypot(chord.x, chord.y, chord.z);
  if (chordLength > 0.05) {
    let deviation = 0;
    for (const point of smooth) {
      const offset = difference(point, first);
      const along = (offset.x * chord.x + offset.y * chord.y + offset.z * chord.z) / chordLength ** 2;
      deviation = Math.max(deviation, separation(point, added(first, scaled(chord, along))));
    }
    if (deviation <= chordLength * 0.05) return [first, last];
  }
  return smooth.length > maxPathPoints ? resamplePath(smooth, polylineLength(smooth) / (maxPathPoints - 1)) : smooth;
}
function resamplePath(points: readonly Vector[], spacing: number): Vector[] {
  const lengths = pathLengths(points);
  const length = lengths[lengths.length - 1]!;
  const count = Math.max(2, Math.min(maxPathPoints, Math.ceil(length / spacing) + 1));
  const result: Vector[] = [];
  let segment = 1;
  for (let index = 0; index < count; index++) {
    const distance = length * index / (count - 1);
    while (segment < points.length - 1 && lengths[segment]! < distance) segment++;
    const from = points[segment - 1]!, to = points[segment]!;
    const span = lengths[segment]! - lengths[segment - 1]!;
    result.push(added(from, scaled(difference(to, from), span > 1e-9 ? (distance - lengths[segment - 1]!) / span : 0)));
  }
  return result;
}
function gaussianPath(samples: readonly Vector[], sigma: number): Vector[] {
  const radius = Math.ceil(sigma * 2);
  const weights = Array.from({ length: radius + 1 }, (_, offset) => Math.exp(-(offset * offset) / (2 * sigma * sigma)));
  return samples.map((point, index) => {
    // 窗口在首尾对称收窄，起止点保持在用户落笔和收笔的位置。
    const reach = Math.min(radius, index, samples.length - 1 - index);
    if (!reach) return point;
    let total = 0; const sum = { x: 0, y: 0, z: 0 };
    for (let offset = -reach; offset <= reach; offset++) {
      const weight = weights[Math.abs(offset)]!, sample = samples[index + offset]!;
      sum.x += sample.x * weight; sum.y += sample.y * weight; sum.z += sample.z * weight; total += weight;
    }
    return { x: sum.x / total, y: sum.y / total, z: sum.z / total };
  });
}

/** 去掉划线里过密的点（相邻不足5厘米），保留起止点，最多maxPathPoints个。 */
export function simplifyPath<T extends Vector>(points: readonly T[]): T[] {
  const keep = (point: T): T => ({ ...point, ...clampVector(point) });
  const result: T[] = [];
  for (const point of points) if (!result.length || separation(result[result.length - 1]!, point) >= 0.05) result.push(keep(point));
  if (points.length > 1 && result.length && separation(result[result.length - 1]!, points[points.length - 1]!) > 0) result[result.length - 1] = keep(points[points.length - 1]!);
  if (result.length <= maxPathPoints) return result;
  const step = (result.length - 1) / (maxPathPoints - 1);
  return Array.from({ length: maxPathPoints }, (_, index) => result[Math.round(index * step)]!);
}

/** 云台转动：机位不动，yaw向右为正、pitch向上为正（弧度）；地平线保持水平，俯仰最多到±88°。 */
export function lookCamera(framing: CameraFraming, yaw: number, pitch: number): CameraFraming {
  const { forward, distance } = getCameraBasis(framing);
  const limit = 88 * Math.PI / 180;
  const nextPitch = Math.min(limit, Math.max(-limit, Math.asin(Math.min(1, Math.max(-1, forward.y))) + pitch));
  const nextYaw = Math.atan2(forward.x, -forward.z) + yaw;
  const direction = { x: Math.cos(nextPitch) * Math.sin(nextYaw), y: Math.sin(nextPitch), z: -Math.cos(nextPitch) * Math.cos(nextYaw) };
  return withFraming(framing, { ...framing.position }, clampVector(added(framing.position, scaled(direction, distance))));
}

/** 云台横滚（荷兰角）：degrees向右倾为正。 */
export function rollCamera(framing: CameraFraming, degrees: number): CameraFraming {
  const value = signedDegrees((framing.roll ?? 0) + degrees);
  const { roll: _roll, ...rest } = copyFraming(framing);
  return Math.abs(value) > 0.05 ? { ...rest, roll: Math.round(value * 100) / 100 } : rest;
}

function shifted(framing: CameraFraming, delta: Vector) {
  const { position, target } = framing;
  for (const axis of ["x", "y", "z"] as const) delta[axis] = Math.min(10000 - Math.max(position[axis], target[axis]), Math.max(-10000 - Math.min(position[axis], target[axis]), delta[axis]));
  return withFraming(framing, added(position, delta), added(target, delta));
}

/** 在场景里拖动机身或注视点，另一端保持不动。 */
export function dragCameraHandle(framing: CameraFraming, part: "position" | "target", delta: Vector): CameraFraming {
  const next = { ...framing, [part]: clampVector(added(framing[part], delta)) };
  return separation(next.position, next.target) > 0.1 ? next : framing;
}

/** 移动机位，注视点一起走：right、up、forward是沿画面右、上、前方向的米数，lift是沿世界竖直方向的米数。 */
export function moveCamera(framing: CameraFraming, right: number, up: number, forward = 0, lift = 0): CameraFraming {
  const basis = getCameraBasis(framing);
  return shifted(framing, {
    x: basis.right.x * right + basis.up.x * up + basis.forward.x * forward,
    y: basis.right.y * right + basis.up.y * up + basis.forward.y * forward + lift,
    z: basis.right.z * right + basis.up.z * up + basis.forward.z * forward,
  });
}

/** 像主视角的WASD那样飞行：forward沿水平视线、right沿画面右方、lift沿竖直方向（米），注视点一起走。 */
export function flyCamera(framing: CameraFraming, forward: number, right: number, lift: number): CameraFraming {
  const basis = getCameraBasis(framing);
  const flat = Math.hypot(basis.forward.x, basis.forward.z) > 0.000001 ? normalized({ x: basis.forward.x, y: 0, z: basis.forward.z }) : normalized({ x: basis.up.x, y: 0, z: basis.up.z });
  return shifted(framing, { x: flat.x * forward + basis.right.x * right, y: lift, z: flat.z * forward + basis.right.z * right });
}

/** 变焦：焦距乘以factor，限制在12–200毫米。 */
export function zoomCamera(framing: CameraFraming, factor: number): CameraFraming {
  return withFraming(framing, { ...framing.position }, { ...framing.target }, clampFocal(framing.focalLength * (Number.isFinite(factor) && factor > 0 ? factor : 1)));
}

/** 竖直视场角（度）：按全画幅长边36毫米换算（横画面36毫米是宽，竖画面36毫米是高），aspect是画面宽高比。 */
export function getCameraFov(focalLength: number, aspect = filmAspect): number {
  const focal = Number.isFinite(focalLength) ? clampFocal(focalLength) : 35;
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  return 2 * Math.atan(getFilmFrameHeight(ratio) / (2 * focal)) * 180 / Math.PI;
}

/** getCameraFov的反算：由竖直视场角（度）和画面宽高比得到等效焦距，保持水平视野不变。 */
export function getCameraFocalLength(fov: number, aspect: number): number {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  return clampFocal(getFilmFrameHeight(ratio) / 2 / Math.tan((Number.isFinite(fov) ? Math.min(170, Math.max(1, fov)) : 50) * Math.PI / 360));
}

/**
 * ACT: 成片镜号：成片行的段按机位重叠会被切细，相邻两段是同一台机位的同一个镜头段时算同一个镜号。
 * 时间轴成片行和镜头表共用这套编号，口头说“第5镜”两边对得上。返回与segments一一对应的镜号（从1开始）。
 */
export function numberProgramSegments(cameras: readonly SceneCamera[], segments: readonly { start: number; end: number; cameraId: string }[]) {
  const numbers: number[] = [];
  let current = 0;
  for (const [index, segment] of segments.entries()) {
    const previous = segments[index - 1];
    const camera = cameras.find(item => item.id === segment.cameraId);
    const same = previous && camera && previous.cameraId === segment.cameraId && Math.abs(previous.end - segment.start) < 0.001
      && getCameraShotAt(camera, (previous.start + previous.end) / 2)?.id === getCameraShotAt(camera, (segment.start + segment.end) / 2)?.id;
    if (!same) current++;
    numbers.push(current);
  }
  return numbers;
}

// ACT: 一键运镜和景别（界面取景窗、Agent worldCameras.moves共用）：只改这段镜头的取景、轨迹和关键点，不是开关。
export const cameraMoveKinds = ["push", "pull", "truckLeft", "truckRight", "craneUp", "craneDown", "panLeft", "panRight", "orbitLeft", "orbitRight", "zoomIn", "clear"] as const;
export const shotSizeKinds = ["extremeWide", "wide", "medium", "close", "closeUp"] as const;
const shotSizeHeights: Record<(typeof shotSizeKinds)[number], number> = { extremeWide: 4, wide: 1.3, medium: 0.65, close: 0.4, closeUp: 0.2 };

/** 运镜：推拉沿视线、横移、升降、绕注视点40°环绕写成轨迹；摇35°、焦段拉长1.8倍写成关键点；clear回到固定机位。 */
export function applyTakeMove(take: CameraTake, kind: (typeof cameraMoveKinds)[number], createId: () => string): CameraTake {
  // 手拍是完整姿态轨迹，普通运镜（含清除运镜）不能替代或删除它。
  if (take.recording?.length) return take;
  const { path: _path, keys: _keys, aimEnd: _aim, movePreset: _preset, ...base } = getCameraTake(take);
  if (_keys?.some(key => key.height !== undefined)) base.height = getTakeHeight(take, 0);
  if (kind === "clear") {
    const { damping: _damping, ...clean } = base;
    return clean;
  }
  const position = base.frame.position, target = base.frame.target;
  const dx = target.x - position.x, dy = target.y - position.y, dz = target.z - position.z;
  const distance = Math.hypot(dx, dy, dz) || 1, flat = Math.hypot(dx, dz) || 1;
  const forward = { x: dx / distance, y: dy / distance, z: dz / distance }, right = { x: -dz / flat, y: 0, z: dx / flat };
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const at = (offset: Vector, scale: number) => ({ x: position.x + offset.x * scale, y: position.y + offset.y * scale, z: position.z + offset.z * scale });
  const line = (end: Vector) => setCameraTakePath(base, [{ ...position }, end]);
  const keyed = (values: { focal?: number; pan?: number; height?: number }) => {
    const first = { id: createId(), at: 0, focal: base.frame.focalLength, pan: 0, tilt: 0, roll: 0 };
    return { ...base, keys: [first, { ...first, id: createId(), at: 1, ...values }] };
  };
  switch (kind) {
    case "push": return line(at(forward, Math.min(distance * 0.35, 6)));
    case "pull": return line(at(forward, -Math.min(distance * 0.35, 6)));
    case "truckLeft": return line(at(right, -clamp(distance * 0.3, 1, 6)));
    case "truckRight": return line(at(right, clamp(distance * 0.3, 1, 6)));
    case "craneUp": case "craneDown": {
      const rise = clamp(distance * 0.25, 1, 4);
      const delta = kind === "craneUp" ? rise : -Math.min(rise, Math.max(0.3, (base.height ?? position.y) - 0.4));
      // 已锁离地高度时，视口会覆盖轨迹的 Y，改用高度关键帧升降。
      return base.height === undefined ? line(at({ x: 0, y: 1, z: 0 }, delta)) : keyed({ height: clampCoordinate(base.height + delta) });
    }
    case "orbitLeft": case "orbitRight": {
      const sign = kind === "orbitLeft" ? -1 : 1, radius = Math.hypot(position.x - target.x, position.z - target.z), start = Math.atan2(position.x - target.x, position.z - target.z);
      return setCameraTakePath(base, Array.from({ length: 5 }, (_, index) => { const angle = start + sign * (index / 4) * 40 * Math.PI / 180; return { x: target.x + Math.sin(angle) * radius, y: position.y, z: target.z + Math.cos(angle) * radius }; }));
    }
    case "panLeft": return keyed({ pan: -35 });
    case "panRight": return keyed({ pan: 35 });
    case "zoomIn": return keyed({ focal: Math.min(focalLimits.max, Math.round(base.frame.focalLength * 1.8)) });
  }
}

/**
 * 电影运镜原语预设：一键生成带电影缓动、临界阻尼、希区柯克同步变焦、甩镜急刹、摇臂弧线与三分构图的专业运镜。
 */
export function applyTakeMovePreset(
  take: CameraTake,
  preset: CameraMovePreset,
  createId: () => string,
  options?: { sideSign?: number },
): CameraTake {
  if (take.recording?.length) return take;
  const { path: _path, keys: _keys, aimEnd: _aim, ...base } = getCameraTake(take);
  if (_keys?.some(key => key.height !== undefined)) base.height = getTakeHeight(take, 0);
  const position = base.frame.position;
  const target = base.frame.target;
  const dx = target.x - position.x;
  const dy = target.y - position.y;
  const dz = target.z - position.z;
  const distance = Math.hypot(dx, dy, dz) || 1;
  const forward = { x: dx / distance, y: dy / distance, z: dz / distance };
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  const at = (offset: Vector, scale: number) => clampVector({
    x: position.x + offset.x * scale,
    y: Math.max(0.3, position.y + offset.y * scale),
    z: position.z + offset.z * scale,
  });
  const withPath = (points: readonly Vector[], extra: Partial<CameraTake>): CameraTake => ({
    ...setCameraTakePath(base, points),
    ...extra,
    movePreset: preset,
  });

  switch (preset) {
    case "pushIn": {
      const travel = Math.min(distance * 0.34, 4.5);
      return withPath([{ ...position }, at(forward, travel)], { easing: "cinematic", damping: 0.35 });
    }
    case "pullReveal": {
      const back = Math.min(distance * 0.48, 7);
      const lift = Math.min(distance * 0.14, 1.8);
      const mid = clampVector({
        x: position.x - forward.x * back * 0.45,
        y: Math.max(0.35, position.y - forward.y * back * 0.45 + lift * 0.35),
        z: position.z - forward.z * back * 0.45,
      });
      const end = clampVector({
        x: position.x - forward.x * back,
        y: Math.max(0.35, position.y - forward.y * back + lift),
        z: position.z - forward.z * back,
      });
      return withPath([{ ...position }, mid, end], { easing: "easeOut", damping: 0.35 });
    }
    case "dollyZoom": {
      // 优先向后拉远并同步拉长焦距（透视压缩背景）；若起始焦距已偏长则改为向前推近并同步广角化，确保焦距留在有效范围。
      const preferPull = base.frame.focalLength <= 95;
      const delta = preferPull ? -clamp(distance * 0.42, 0.8, 5) : Math.min(distance * 0.36, 4);
      const end = at(forward, delta);
      const mid = mixed(position, end, 0.5);
      const midFocal = computeDollyZoomFocal(base.frame, mid, target, distance);
      const endFocal = computeDollyZoomFocal(base.frame, end, target, distance);
      return withPath([{ ...position }, end], {
        easing: "cinematic",
        damping: 0.25,
        keys: [
          { id: createId(), at: 0, focal: base.frame.focalLength, pan: 0, tilt: 0, roll: 0 },
          { id: createId(), at: 0.5, focal: Math.round(midFocal * 10) / 10, pan: 0, tilt: 0, roll: 0 },
          { id: createId(), at: 1, focal: Math.round(endFocal * 10) / 10, pan: 0, tilt: 0, roll: 0 },
        ],
      });
    }
    case "arcOrbitLeft":
    case "arcOrbitRight": {
      const sign = preset === "arcOrbitLeft" ? -1 : 1;
      const radius = Math.max(0.8, Math.hypot(position.x - target.x, position.z - target.z));
      const startAngle = Math.atan2(position.x - target.x, position.z - target.z);
      const sweepRad = 55 * Math.PI / 180;
      const arcLift = Math.min(0.28, distance * 0.05);
      const points = Array.from({ length: 7 }, (_, index) => {
        const u = index / 6;
        const angle = startAngle + sign * u * sweepRad;
        const y = Math.max(0.35, position.y + Math.sin(u * Math.PI) * arcLift);
        return clampVector({ x: target.x + Math.sin(angle) * radius, y, z: target.z + Math.cos(angle) * radius });
      });
      return withPath(points, { easing: "cinematic", damping: 0.4 });
    }
    case "whipPanLeft":
    case "whipPanRight": {
      const panTotal = preset === "whipPanLeft" ? -85 : 85;
      // 用四点关键帧刻画急甩速刹的指数甩镜节奏，落幅干净利落。
      return {
        ...base,
        easing: "easeOutExpo",
        damping: 0.08,
        movePreset: preset,
        keys: [
          { id: createId(), at: 0, focal: base.frame.focalLength, pan: 0, tilt: 0, roll: 0 },
          { id: createId(), at: 0.22, focal: base.frame.focalLength, pan: Math.round(panTotal * 0.62 * 10) / 10, tilt: 0, roll: Math.sign(panTotal) * 2.5 },
          { id: createId(), at: 0.58, focal: base.frame.focalLength, pan: Math.round(panTotal * 0.93 * 10) / 10, tilt: 0, roll: Math.sign(panTotal) * 0.6 },
          { id: createId(), at: 1, focal: base.frame.focalLength, pan: panTotal, tilt: 0, roll: 0 },
        ],
      };
    }
    case "craneUp": {
      const lift = clamp(distance * 0.3, 1.4, 4.5);
      const pull = clamp(distance * 0.16, 0.5, 2.2);
      const mid = clampVector({
        x: position.x - forward.x * pull * 0.35,
        y: Math.max(0.35, position.y + lift * 0.52),
        z: position.z - forward.z * pull * 0.35,
      });
      const end = clampVector({
        x: position.x - forward.x * pull,
        y: Math.max(0.35, position.y + lift),
        z: position.z - forward.z * pull,
      });
      return withPath([{ ...position }, mid, end], { easing: "cinematic", damping: 0.45 });
    }
    case "craneDown": {
      const maxDrop = Math.max(0.25, position.y - 0.4);
      const drop = Math.min(clamp(distance * 0.28, 1.0, 4.0), maxDrop);
      const push = Math.min(distance * 0.14, 1.6);
      const mid = clampVector({
        x: position.x + forward.x * push * 0.45,
        y: Math.max(0.35, position.y - drop * 0.55),
        z: position.z + forward.z * push * 0.45,
      });
      const end = clampVector({
        x: position.x + forward.x * push,
        y: Math.max(0.35, position.y - drop),
        z: position.z + forward.z * push,
      });
      return withPath([{ ...position }, mid, end], { easing: "cinematic", damping: 0.45 });
    }
    case "steadicamFollow": {
      return {
        ...base,
        easing: "cinematic",
        damping: 0.55,
        shake: base.shake ?? 0.14,
        shakeRate: base.shakeRate ?? 0.9,
        shakeStyle: "walk",
        composition: {
          headroom: base.composition?.headroom ?? 0.16,
          leadRoom: base.composition?.leadRoom ?? 0.65,
          ...(base.composition?.offsetX !== undefined ? { offsetX: base.composition.offsetX } : {}),
          ...(base.composition?.offsetY !== undefined ? { offsetY: base.composition.offsetY } : {}),
        },
        ...(base.track ? { track: { ...base.track, mode: "follow", smooth: Math.max(base.track.smooth ?? 0.4, 0.55) } } : {}),
        movePreset: preset,
      };
    }
    case "overShoulder": {
      const sign = options?.sideSign ? Math.sign(options.sideSign) : 1;
      return {
        ...base,
        easing: "cinematic",
        damping: 0.3,
        shake: base.shake ?? 0.08,
        shakeRate: base.shakeRate ?? 0.85,
        shakeStyle: "breath",
        composition: {
          offsetX: base.composition?.offsetX ?? sign * 0.26,
          headroom: base.composition?.headroom ?? 0.15,
          leadRoom: base.composition?.leadRoom ?? 0.32,
          ...(base.composition?.offsetY !== undefined ? { offsetY: base.composition.offsetY } : {}),
        },
        movePreset: preset,
      };
    }
  }
}

/** 景别：按被拍的人身高（米）算画面要容下的高度换算焦段（按当前画幅高）；超出12–200mm就沿视线前后挪机位，轨迹一起平移，关键点焦段按比例缩放。 */
export function applyTakeSize(take: CameraTake, kind: (typeof shotSizeKinds)[number], subjectHeight = 1.75): CameraTake {
  const { position, target } = take.frame;
  const distance = Math.hypot(target.x - position.x, target.y - position.y, target.z - position.z) || 1;
  const visible = subjectHeight * shotSizeHeights[kind];
  const half = getFilmFrameHeight() / 2;
  let focal = half / Math.tan(Math.atan(visible / 2 / distance)), next = position;
  if (focal < focalLimits.min || focal > focalLimits.max) {
    focal = Math.max(focalLimits.min, Math.min(focalLimits.max, focal));
    const scale = visible / 2 / Math.tan(Math.atan(half / focal)) / distance;
    next = { x: target.x + (position.x - target.x) * scale, y: target.y + (position.y - target.y) * scale, z: target.z + (position.z - target.z) * scale };
  }
  const frame = { ...take.frame, position: next, focalLength: Math.round(focal * 10) / 10 };
  return reframeCameraTake(take, take.frame, frame);
}

// ACT: 机位角度（分镜表最基本的一项）：平视、俯拍、仰拍、顶拍机位绕注视点上下转到对应仰角（距离不变，轨迹一起平移）；荷兰角给画面加15°倾斜（再点一次扶正）。
export const cameraAngleKinds = ["eye", "high", "low", "overhead", "dutch"] as const;
const angleElevations: Record<Exclude<(typeof cameraAngleKinds)[number], "dutch">, number> = { eye: 3, high: 32, low: -22, overhead: 78 };
export function applyTakeAngle(take: CameraTake, kind: (typeof cameraAngleKinds)[number]): CameraTake {
  const frame = take.frame;
  if (kind === "dutch") {
    const roll = Math.abs(frame.roll ?? 0) > 1 ? 0 : 15;
    return reframeCameraTake(take, frame, { ...frame, roll });
  }
  const { position, target } = frame;
  const distance = Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z) || 1;
  const flat = Math.hypot(position.x - target.x, position.z - target.z);
  // 顶拍时水平方向退化，沿用原来的朝向；完全在正上方时按+Z方向展开。
  const dir = flat > 1e-3 ? { x: (position.x - target.x) / flat, z: (position.z - target.z) / flat } : { x: 0, z: 1 };
  let elevation = angleElevations[kind] * Math.PI / 180;
  // 仰拍机位不能钻到地下：离地至少0.25米，不够就把仰角收小。
  if (target.y + Math.sin(elevation) * distance < 0.25) elevation = Math.asin(Math.max(-1, Math.min(1, (0.25 - target.y) / distance)));
  const next = { x: target.x + dir.x * Math.cos(elevation) * distance, y: target.y + Math.sin(elevation) * distance, z: target.z + dir.z * Math.cos(elevation) * distance };
  return reframeCameraTake(take, frame, { ...frame, position: { x: Math.round(next.x * 100) / 100, y: Math.round(next.y * 100) / 100, z: Math.round(next.z * 100) / 100 } });
}
/** 按机位和注视点的高低差说角度：顶拍、俯拍、平视、仰拍；有明显倾斜时加“荷兰角”。 */
export function describeCameraAngle(frame: { position: Vector; target: Vector; roll?: number }) {
  const flat = Math.hypot(frame.position.x - frame.target.x, frame.position.z - frame.target.z);
  const pitch = Math.atan2(frame.position.y - frame.target.y, flat) * 180 / Math.PI;
  const name = pitch > 60 ? "顶拍" : pitch > 15 ? "俯拍" : pitch < -10 ? "仰拍" : "平视";
  return Math.abs(frame.roll ?? 0) > 5 ? `${name}·荷兰角` : name;
}

function roundCutTime(value: number) {
  return Math.round(Math.max(0, value) * 1000) / 1000;
}

/**
 * 在 [start, end] 区间内将成片切镜轨切换到指定机位：
 * 在切点处拆段，保留区间内各自的运镜和手录，只补空档并置顶。
 */
export function switchProgramSegmentCamera(
  cameras: readonly SceneCamera[],
  segmentStart: number,
  segmentEnd: number,
  targetCameraId: string,
  createId: () => string,
): SceneCamera[] {
  const start = roundCutTime(segmentStart);
  const end = roundCutTime(segmentEnd);
  if (end - start < minShotSeconds - 1e-6) return [...cameras];
  const topFront = getTopShotFront(cameras) + 1;
  return cameras.map(camera => {
    if (camera.id !== targetCameraId) return camera;
    let divided = camera;
    for (const cut of [start, end]) {
      const shot = getCameraShotAt(divided, cut);
      if (shot && cut > shot.start + 1e-6 && cut < shot.end - 1e-6) divided = splitCameraShot(divided, shot.id, cut, createId());
    }
    const shots: CameraShot[] = [];
    let cursor = start;
    const fillGap = (until: number) => {
      if (until - cursor <= 1e-6) return;
      if (until - cursor < minShotSeconds - 1e-6) throw new Error("切镜后需补的空档不足0.2秒，请调整切点");
      const active = getContinuousCameraShot(camera, cursor);
      const { heightMode, style, shake, shakeRate, track } = active?.shot ?? {};
      const take = active?.shot.recording?.length ? getCameraTake(active.shot) : getCameraTake({
        frame: toFraming(sampleSceneCamera(camera, cursor)),
        height: active && getTakeHeight(active.shot, active.progress), heightMode, style, shake, shakeRate, track,
      });
      shots.push({ ...take, id: createId(), start: cursor, end: until, front: topFront });
    };
    for (const shot of divided.shots ?? []) {
      if (shot.end <= start + 1e-6 || shot.start >= end - 1e-6) { shots.push(shot); continue; }
      fillGap(shot.start);
      shots.push({ ...shot, front: topFront });
      cursor = shot.end;
    }
    fillGap(end);
    if (shots.length > 64) throw new Error("切镜后该机位超过64段，请先精简镜头段");
    shots.sort((a, b) => a.start - b.start);
    return cameraTrackSchema.parse({ ...camera, enabled: true, shots });
  });
}

/**
 * 导演实时切镜：在播放头时刻 time 将成片切换到 targetCameraId，
 * 自动延伸至当前镜头段末尾或成片结尾，确保零黑场且不破坏其他机位原有轨道。
 */
export function cutProgramToCamera(
  cameras: readonly SceneCamera[],
  targetCameraId: string,
  time: number,
  duration: number,
  createId: () => string,
): SceneCamera[] {
  const at = roundCutTime(time);
  const minDuration = minShotSeconds - 1e-6;
  if (maxFilmSeconds - at < minDuration) return [...cameras];
  const total = Math.min(maxFilmSeconds, Math.max(duration, getCamerasDuration(cameras)) || minFilmSeconds);
  const segments = getProgramSegments(cameras, total);
  const current = segments.find(segment => at >= segment.start && at < segment.end);
  const nextBoundary = segments.find(segment => segment.start - at >= minDuration)?.start;
  let end = current && current.end - at >= minDuration ? Math.min(maxFilmSeconds, current.end) : Math.min(maxFilmSeconds, nextBoundary ?? total);
  if (end - at < minDuration) end = Math.min(maxFilmSeconds, roundCutTime(Math.max(total, at + 3)));
  return switchProgramSegmentCamera(cameras, at, end, targetCameraId, createId);
}
