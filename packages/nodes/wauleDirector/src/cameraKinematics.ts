// ACT: 电影级运镜物理与构图防遮挡纯数学内核：临界阻尼弹簧、电影缓动曲线、确定性平滑梯度噪声手持抖动、
// 三分法构图与动态运动提前量、全路径连续视线与净空球防穿墙自愈。零渲染器依赖，任意时刻 seek 确定可复现。

export type CameraVec3 = { x: number; y: number; z: number };

export const cameraEasingKinds = ["smooth", "linear", "easeIn", "easeOut", "easeOutExpo", "cinematic"] as const;
export type CameraEasing = (typeof cameraEasingKinds)[number];

export const cameraShakeStyles = ["breath", "walk", "impact"] as const;
export type CameraShakeStyle = (typeof cameraShakeStyles)[number];

export type CameraComposition = {
  /** 主体横向目标屏位（NDC 比例 -0.8~0.8，-0.33 约左三分线、+0.33 约右三分线，0 为画心）。 */
  offsetX?: number;
  /** 主体纵向目标屏位（NDC 比例 -0.8~0.8，+0.33 约上三分线、-0.33 约下三分线，0 为画心）。 */
  offsetY?: number;
  /** 头顶留白比例（0~0.6，典型电影构图约 0.12~0.22，越大头顶空间越多）。 */
  headroom?: number;
  /** 动态运动与视线提前量强度（0~1，按主体速度/朝向在前方自然留白）。 */
  leadRoom?: number;
};

export type CompositionAimInput = {
  position: CameraVec3;
  target: CameraVec3;
  focalLength: number;
  aspect?: number;
  composition?: CameraComposition;
  subjectVelocity?: CameraVec3;
  subjectFacing?: CameraVec3;
};

export type CriticallyDampedSpringResult = {
  value: number;
  velocity: number;
};

export type CriticallyDampedSpringVec3Result = {
  value: CameraVec3;
  velocity: CameraVec3;
};

export type HandheldShakeSample = {
  shiftRight: number;
  shiftUp: number;
  shiftForward: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
};

export type CameraSightProbe = (aim: CameraVec3, camera: CameraVec3) => boolean;
export type CameraInsideProbe = (x: number, y: number, z: number) => boolean;

export type CameraSightOptions = {
  inside?: CameraInsideProbe;
  /** 机位机身与前镜片安全净空半径（米），默认 0.30。 */
  clearanceRadius?: number;
  /** 离注视点最小允许距离（米），默认 0.75。 */
  minDistance?: number;
  /** 最低离地高度（米），默认 0.30。 */
  minHeight?: number;
  /** 候选绕行偏航角（度），默认优先原方向并小角试探。 */
  candidateAngles?: readonly number[];
  /** 候选垂直微抬量（米），默认 [0, 0.2, 0.42, -0.15]。 */
  candidateLifts?: readonly number[];
  /** 上一采样点安全位置，用于连续轨迹防左右跳变。 */
  preferNear?: CameraVec3;
};

export type CameraSightResult = {
  position: CameraVec3;
  adjusted: boolean;
  clear: boolean;
};

export type CameraPathCollisionOptions = CameraSightOptions & {
  /** 整段轨迹多点检测采样数；默认按轨迹长度自适应 9~25 点。 */
  sampleCount?: number;
  /** 输出轨迹最大锚点数，默认 32。 */
  maxAnchors?: number;
};

export type CameraPathCollisionResult = {
  path: CameraVec3[];
  adjusted: boolean;
  blockedSamples: number;
  resolvedSamples: number;
};

const defaultCandidateAngles = [0, 14, -14, 28, -28, 45, -45, 65, -65] as const;
const defaultCandidateLifts = [0, 0.2, 0.42, -0.15] as const;
const defaultPullScales = [1, 0.88, 0.76, 0.64, 0.52, 0.42, 0.32, 0.24, 0.16] as const;
const expoNorm = 1 - Math.pow(2, -10);
const coordinateLimit = 10000;
const maxDampedSteps = 240;

function clamp(value: number, min: number, max: number) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

function clampUnit(value: number) {
  return clamp(value, 0, 1);
}

function clampVec3(value: CameraVec3): CameraVec3 {
  return {
    x: clamp(value.x, -coordinateLimit, coordinateLimit),
    y: clamp(value.y, -coordinateLimit, coordinateLimit),
    z: clamp(value.z, -coordinateLimit, coordinateLimit),
  };
}

function vecLength(v: CameraVec3) {
  return Math.hypot(v.x, v.y, v.z);
}

function vecDistance(a: CameraVec3, b: CameraVec3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function vecAdd(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vecSub(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vecScale(v: CameraVec3, factor: number): CameraVec3 {
  return { x: v.x * factor, y: v.y * factor, z: v.z * factor };
}

function vecLerp(a: CameraVec3, b: CameraVec3, t: number): CameraVec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

function vecDot(a: CameraVec3, b: CameraVec3) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vecCross(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vecNormalize(v: CameraVec3): CameraVec3 {
  const size = vecLength(v);
  return size > 1e-6 ? vecScale(v, 1 / size) : { x: 0, y: 0, z: -1 };
}

function basisFromLook(position: CameraVec3, target: CameraVec3) {
  const offset = vecSub(target, position);
  const distance = Math.max(1e-6, vecLength(offset));
  const forward = vecScale(offset, 1 / distance);
  const side = vecCross(forward, { x: 0, y: 1, z: 0 });
  const right = vecLength(side) > 1e-6 ? vecNormalize(side) : { x: 1, y: 0, z: 0 };
  const up = vecCross(right, forward);
  return { forward, right, up, distance };
}

/** 求解单调三次贝塞尔曲线 y(x)，控制点为 (0,0), (x1,y1), (x2,y2), (1,1)。 */
function evaluateCubicBezier(x: number, x1: number, y1: number, x2: number, y2: number) {
  const target = clampUnit(x);
  if (target <= 0) return 0;
  if (target >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sampleDx = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  const sampleY = (u: number) => ((ay * u + by) * u + cy) * u;
  let u = target;
  for (let iter = 0; iter < 5; iter++) {
    const err = sampleX(u) - target;
    if (Math.abs(err) < 1e-6) return clampUnit(sampleY(u));
    const slope = sampleDx(u);
    if (Math.abs(slope) < 1e-6) break;
    u = clampUnit(u - err / slope);
  }
  let low = 0;
  let high = 1;
  for (let iter = 0; iter < 12; iter++) {
    const mid = (low + high) * 0.5;
    if (sampleX(mid) < target) low = mid;
    else high = mid;
  }
  return clampUnit(sampleY((low + high) * 0.5));
}

/**
 * 电影缓动曲线求值：
 * - smooth：经典三次缓入缓出（兼容旧文档默认行为）
 * - linear：严格匀速
 * - easeIn：三次渐进加速
 * - easeOut：三次柔和减速落幅
 * - easeOutExpo：归一化指数急起缓刹（适合甩镜与疾推定格）
 * - cinematic：电影轨道重感贝塞尔（沉稳起步、流畅巡航、舒展长尾落幅）
 */
export function evaluateCameraEasing(easing: CameraEasing | undefined, progress: number): number {
  const t = clampUnit(progress);
  switch (easing ?? "smooth") {
    case "linear":
      return t;
    case "easeIn":
      return t * t * t;
    case "easeOut": {
      const inv = 1 - t;
      return 1 - inv * inv * inv;
    }
    case "easeOutExpo":
      return t <= 0 ? 0 : t >= 1 ? 1 : (1 - Math.pow(2, -10 * t)) / expoNorm;
    case "cinematic":
      return evaluateCubicBezier(t, 0.24, 0.04, 0.16, 1.0);
    case "smooth":
    default:
      return t * t * (3 - 2 * t);
  }
}

/** 电影缓动曲线在进度 progress 处的切线斜率，用于运动速度估计与前馈计算。 */
export function evaluateCameraEasingDerivative(easing: CameraEasing | undefined, progress: number): number {
  const t = clampUnit(progress);
  const eps = 1e-4;
  const a = clampUnit(t - eps);
  const b = clampUnit(t + eps);
  const span = Math.max(1e-6, b - a);
  return (evaluateCameraEasing(easing, b) - evaluateCameraEasing(easing, a)) / span;
}

/**
 * 标量临界阻尼弹簧单步解析求解（无条件稳定，不震荡、不发散）。
 * smoothTime 为特征收敛时间（秒），越大惯性越强、手感越柔和。
 */
export function stepCriticallyDampedSpring(
  current: number,
  target: number,
  velocity: number,
  smoothTime: number,
  deltaTime: number,
  maxSpeed = Infinity,
): CriticallyDampedSpringResult {
  const dt = Number.isFinite(deltaTime) ? Math.max(0, deltaTime) : 0;
  if (dt <= 0) return { value: current, velocity };
  const tau = Number.isFinite(smoothTime) ? Math.max(0, smoothTime) : 0;
  if (tau <= 1e-4) return { value: target, velocity: 0 };
  const omega = 2 / tau;
  const x = omega * dt;
  const decay = Math.exp(-x);
  let delta = current - target;
  if (Number.isFinite(maxSpeed) && maxSpeed > 0) {
    const maxDelta = maxSpeed * tau;
    delta = clamp(delta, -maxDelta, maxDelta);
  }
  const adjustedTarget = current - delta;
  const temp = (velocity + omega * delta) * dt;
  const nextVelocity = (velocity - omega * temp) * decay;
  let nextValue = adjustedTarget + (delta + temp) * decay;
  // 防止浮点舍入越过目标点产生极微小回弹。
  if ((target - current > 0) === (nextValue > target)) {
    nextValue = target;
    return { value: nextValue, velocity: 0 };
  }
  return { value: nextValue, velocity: nextVelocity };
}

/** 三维向量临界阻尼弹簧单步解析求解（模拟斯坦尼康机位与注视点三维惯性阻尼）。 */
export function stepCriticallyDampedSpringVec3(
  current: CameraVec3,
  target: CameraVec3,
  velocity: CameraVec3,
  smoothTime: number,
  deltaTime: number,
  maxSpeed = Infinity,
): CriticallyDampedSpringVec3Result {
  const dt = Number.isFinite(deltaTime) ? Math.max(0, deltaTime) : 0;
  if (dt <= 0) return { value: { ...current }, velocity: { ...velocity } };
  const tau = Number.isFinite(smoothTime) ? Math.max(0, smoothTime) : 0;
  if (tau <= 1e-4) return { value: { ...target }, velocity: { x: 0, y: 0, z: 0 } };
  const omega = 2 / tau;
  const decay = Math.exp(-omega * dt);
  let delta = vecSub(current, target);
  if (Number.isFinite(maxSpeed) && maxSpeed > 0) {
    const maxDelta = maxSpeed * tau;
    const dist = vecLength(delta);
    if (dist > maxDelta && dist > 1e-6) delta = vecScale(delta, maxDelta / dist);
  }
  const adjustedTarget = vecSub(current, delta);
  const temp = vecScale(vecAdd(velocity, vecScale(delta, omega)), dt);
  const nextVelocity = vecScale(vecSub(velocity, vecScale(temp, omega)), decay);
  const nextValue = vecAdd(adjustedTarget, vecScale(vecAdd(delta, temp), decay));
  return { value: nextValue, velocity: nextVelocity };
}

/** 角度（弧度）临界阻尼弹簧单步求解：自动沿最短角路径收敛，适合云台航向与俯仰阻尼。 */
export function stepCriticallyDampedAngle(
  currentRad: number,
  targetRad: number,
  velocity: number,
  smoothTime: number,
  deltaTime: number,
  maxSpeed = Infinity,
): CriticallyDampedSpringResult {
  const shortest = Math.atan2(Math.sin(targetRad - currentRad), Math.cos(targetRad - currentRad));
  return stepCriticallyDampedSpring(currentRad, currentRad + shortest, velocity, smoothTime, deltaTime, maxSpeed);
}

/**
 * 确定性临界阻尼标量轨迹采样：任意时间点 progress 均可独立复现，无状态污染（seek-safe）。
 * 适用于时间轴拖动、预览截图与离线逐帧导出。
 */
export function sampleDampedScalar(
  evaluateTarget: (progress: number) => number,
  progress: number,
  durationSeconds: number,
  dampingSeconds: number,
  stepSeconds = 1 / 60,
): number {
  const t = clampUnit(progress);
  const duration = Number.isFinite(durationSeconds) ? Math.max(0.05, durationSeconds) : 3;
  const damping = Number.isFinite(dampingSeconds) ? Math.max(0, dampingSeconds) : 0;
  if (damping <= 1e-4 || t <= 0) return evaluateTarget(t);
  const effectiveDamping = Math.min(damping, Math.max(0.05, duration * 0.45));
  const elapsed = duration * t;
  const steps = Math.max(1, Math.min(maxDampedSteps, Math.ceil(elapsed / Math.max(1 / 120, stepSeconds))));
  const dt = elapsed / steps;
  let value = evaluateTarget(0);
  let velocity = 0;
  for (let index = 1; index <= steps; index++) {
    const sampleProgress = (t * index) / steps;
    const next = stepCriticallyDampedSpring(value, evaluateTarget(sampleProgress), velocity, effectiveDamping, dt);
    value = next.value;
    velocity = next.velocity;
  }
  return value;
}

/**
 * 确定性临界阻尼三维轨迹采样：从镜头起始静止状态按固定微步积分至 progress，
 * 模拟真实斯坦尼康机位惯性与云台阻尼，任意时间点 seek 确定可复现。
 */
export function sampleDampedTrajectory(
  evaluateTarget: (progress: number) => CameraVec3,
  progress: number,
  durationSeconds: number,
  dampingSeconds: number,
  stepSeconds = 1 / 60,
): CameraVec3 {
  const t = clampUnit(progress);
  const duration = Number.isFinite(durationSeconds) ? Math.max(0.05, durationSeconds) : 3;
  const damping = Number.isFinite(dampingSeconds) ? Math.max(0, dampingSeconds) : 0;
  if (damping <= 1e-4 || t <= 0) return { ...evaluateTarget(t) };
  // 限制有效阻尼不超过镜头时长的 45%，避免短镜头被过重阻尼拖住无法到位。
  const effectiveDamping = Math.min(damping, Math.max(0.05, duration * 0.45));
  const elapsed = duration * t;
  const steps = Math.max(1, Math.min(maxDampedSteps, Math.ceil(elapsed / Math.max(1 / 120, stepSeconds))));
  const dt = elapsed / steps;
  let current = { ...evaluateTarget(0) };
  let velocity: CameraVec3 = { x: 0, y: 0, z: 0 };
  for (let index = 1; index <= steps; index++) {
    const sampleProgress = (t * index) / steps;
    const goal = evaluateTarget(sampleProgress);
    const next = stepCriticallyDampedSpringVec3(current, goal, velocity, effectiveDamping, dt);
    current = next.value;
    velocity = next.velocity;
  }
  return clampVec3(current);
}

/** 字符串确定性种子哈希（FNV-1a 32位无符号整数），用于手持噪声频道隔离。 */
export function hashCameraSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  return hash >>> 0;
}

function hashGridGradient(gridIndex: number, seed: number) {
  let h = (Math.imul(gridIndex | 0, 374761393) + Math.imul(seed | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 4294967295) * 2 - 1;
}

/** 1D 五次平滑梯度噪声（C2 连续，加速度无折角，输出约落在 [-1, 1]）。 */
export function gradientNoise1D(x: number, seed: number): number {
  const safeX = Number.isFinite(x) ? x : 0;
  const i0 = Math.floor(safeX);
  const f = safeX - i0;
  const u = f * f * f * (f * (f * 6 - 15) + 10);
  const g0 = hashGridGradient(i0, seed);
  const g1 = hashGridGradient(i0 + 1, seed);
  // 1D 梯度噪声峰值为 ±0.5，乘以 1.9 规范到约 [-0.95, 0.95]。
  return (g0 * f * (1 - u) + g1 * (f - 1) * u) * 1.9;
}

/** 多倍频平滑梯度噪声（fBm），任意时间点 seek 确定可复现。 */
export function fbmGradientNoise1D(x: number, seed: number, octaves = 3, lacunarity = 2.13, gain = 0.48): number {
  let total = 0;
  let amplitude = 1;
  let frequency = 1;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave++) {
    total += gradientNoise1D(x * frequency, seed + octave * 977) * amplitude;
    norm += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }
  return norm > 0 ? total / norm : 0;
}

/**
 * 确定性平滑梯度噪声手持抖动采样：
 * - breath：胸腔呼吸微晃与轻柔肩扛漂移
 * - walk：步行跟拍双频步韵（垂直落脚双峰 + 半频左右重心横摆 + 梯度微扰）
 * - impact：冲击震动（爆发衰减冲击脉冲 + 高频梯度震颤）
 */
export function sampleHandheldShake(params: {
  time: number;
  shotStart?: number;
  seed: number;
  amount: number;
  rate?: number;
  style?: CameraShakeStyle;
}): HandheldShakeSample {
  const amount = clamp(params.amount, 0, 1);
  if (amount <= 0) {
    return { shiftRight: 0, shiftUp: 0, shiftForward: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0 };
  }
  const rate = clamp(params.rate ?? 1, 0.25, 4);
  const t = (Number.isFinite(params.time) ? params.time : 0) * rate;
  const localTime = Math.max(0, ((Number.isFinite(params.time) ? params.time : 0) - (params.shotStart ?? 0)) * rate);
  const seed = params.seed >>> 0;
  const style = params.style ?? "breath";
  const channel = (index: number, freq: number, octaves = 3) => fbmGradientNoise1D(t * freq + index * 13.7, seed + index * 1931, octaves);

  if (style === "walk") {
    // 步频约 1.85Hz，迈步产生竖直双峰颠簸与半频左右肩摆，叠加梯度噪声消除机械循环感。
    const stepFreq = 1.85;
    const phase = 2 * Math.PI * stepFreq * t + (seed % 360) * (Math.PI / 180);
    const footBounce = Math.sin(phase) * 0.65 + Math.cos(2 * phase) * 0.22;
    const lateralSway = Math.sin(phase * 0.5 + 0.4);
    return {
      shiftRight: (lateralSway * 0.036 + channel(0, 1.35) * 0.024) * amount,
      shiftUp: (footBounce * 0.045 + channel(1, 2.2) * 0.018) * amount,
      shiftForward: (Math.cos(phase) * 0.014 + channel(2, 1.6) * 0.018) * amount,
      yawDeg: (lateralSway * 0.55 + channel(3, 1.4) * 1.05) * amount,
      pitchDeg: (footBounce * 0.85 + channel(4, 2.1) * 0.8) * amount,
      rollDeg: (lateralSway * 1.35 + channel(5, 1.3) * 1.05) * amount,
    };
  }

  if (style === "impact") {
    // 确定性冲击波：镜头初段强冲击衰减，叠加按种子间隔触发的稀疏余震脉冲与高频震颤。
    const pulsePeriod = 2.6;
    const cycleIndex = Math.floor(localTime / pulsePeriod);
    const cycleLocal = localTime - cycleIndex * pulsePeriod;
    const pulseStrength = cycleIndex === 0 ? 1 : 0.45 + 0.45 * Math.abs(hashGridGradient(cycleIndex, seed + 409));
    const envelope = Math.exp(-3.4 * cycleLocal) * pulseStrength;
    const ring = Math.cos(2 * Math.PI * 6.5 * cycleLocal);
    const burst = envelope * (0.55 + 0.45 * ring);
    const highFreq = (idx: number) => fbmGradientNoise1D(t * 7.8 + idx * 17.3, seed + idx * 2741, 3);
    const jolt = 0.28 + 0.95 * burst;
    return {
      shiftRight: highFreq(0) * 0.075 * jolt * amount,
      shiftUp: (highFreq(1) * 0.068 + envelope * Math.sin(2 * Math.PI * 5.2 * cycleLocal) * 0.04) * jolt * amount,
      shiftForward: (highFreq(2) * 0.055 - envelope * 0.035) * jolt * amount,
      yawDeg: highFreq(3) * 2.6 * jolt * amount,
      pitchDeg: (highFreq(4) * 2.2 + envelope * 1.1 * ring) * jolt * amount,
      rollDeg: highFreq(5) * 3.8 * jolt * amount,
    };
  }

  // breath：呼吸微晃（0.24Hz 柔和呼吸波 + 低频平滑梯度噪声）。
  const breathPhase = 2 * Math.PI * 0.24 * t + (seed % 360) * (Math.PI / 180);
  const breathWave = Math.sin(breathPhase) * 0.65 + Math.sin(breathPhase * 0.5 + 1.1) * 0.35;
  return {
    shiftRight: channel(0, 0.72) * 0.042 * amount,
    shiftUp: (breathWave * 0.018 + channel(1, 0.65) * 0.028) * amount,
    shiftForward: channel(2, 0.55) * 0.022 * amount,
    yawDeg: channel(3, 0.8) * 1.35 * amount,
    pitchDeg: (breathWave * 0.38 + channel(4, 0.75) * 0.92) * amount,
    rollDeg: channel(5, 0.68) * 1.65 * amount,
  };
}

/**
 * 三分法构图偏移与动态运动提前量求解：
 * - 根据 offsetX / offsetY 将主体精准安放至三分线或指定屏位，不死锁画心；
 * - 根据 headroom 自动调节注视高度，保留恰当头顶呼吸空间；
 * - 根据主体速度向量 subjectVelocity（或朝向 subjectFacing）与 leadRoom 在运动/视线前方自动留白。
 */
export function computeCompositionAim(input: CompositionAimInput): CameraVec3 {
  const comp = input.composition;
  if (!comp) return { ...input.target };
  const hasOffsetX = comp.offsetX !== undefined && Math.abs(comp.offsetX) > 1e-5;
  const hasOffsetY = comp.offsetY !== undefined && Math.abs(comp.offsetY) > 1e-5;
  const hasHeadroom = comp.headroom !== undefined;
  const hasLeadRoom = comp.leadRoom !== undefined && comp.leadRoom > 1e-5;
  if (!hasOffsetX && !hasOffsetY && !hasHeadroom && !hasLeadRoom) return { ...input.target };

  const { right, up, distance } = basisFromLook(input.position, input.target);
  const aspect = Number.isFinite(input.aspect) && (input.aspect ?? 0) > 0 ? input.aspect! : 16 / 9;
  const focal = clamp(input.focalLength, 12, 200);
  const frameHeightMm = aspect >= 1 ? 36 / aspect : 36;
  const halfHeight = distance * (frameHeightMm / (2 * focal));
  const halfWidth = halfHeight * aspect;

  // 主体期望屏位（NDC，-1~+1）：主体放右侧(+X)需注视点左移(-right)，故 shiftRight 取负号。
  let desiredSubjectNdcX = clamp(comp.offsetX ?? 0, -0.6, 0.6);
  // 运动/视线提前量：主体向右运动(+right)时，注视点应向右侧提前，使主体落到画面左侧并留出前方空间。
  let leadAimNdcX = 0;
  let leadAimNdcY = 0;
  if (hasLeadRoom) {
    const lead = clamp(comp.leadRoom ?? 0, 0, 1);
    const vel = input.subjectVelocity;
    const speed = vel ? vecLength(vel) : 0;
    if (vel && speed > 0.08) {
      const screenVx = vecDot(vel, right);
      const screenVy = vecDot(vel, up);
      leadAimNdcX = lead * 0.42 * Math.tanh(screenVx / 1.6);
      leadAimNdcY = lead * 0.16 * Math.tanh(screenVy / 2.4);
    } else if (input.subjectFacing) {
      const facing = vecNormalize(input.subjectFacing);
      const lookX = vecDot(facing, right);
      leadAimNdcX = lead * 0.24 * clamp(lookX, -1, 1);
    }
  }

  // 头顶留白映射：headroom=0.15 时主体眼平约落于上三分线附近(+0.24)，headroom 增大则主体下移留出更多顶空。
  const headroomSubjectNdcY = hasHeadroom ? clamp(0.42 - clamp(comp.headroom!, 0, 0.6) * 1.2, -0.45, 0.55) : 0;
  const desiredSubjectNdcY = clamp((comp.offsetY ?? 0) + headroomSubjectNdcY, -0.58, 0.58);

  // 合并静态构图偏移与动态提前量，并夹紧在安全构图区以内避免主体出画。
  const aimShiftNdcX = clamp(-desiredSubjectNdcX + leadAimNdcX, -0.58, 0.58);
  const aimShiftNdcY = clamp(-desiredSubjectNdcY + leadAimNdcY, -0.55, 0.55);

  const shiftWorld = vecAdd(
    vecScale(right, aimShiftNdcX * halfWidth),
    vecScale(up, aimShiftNdcY * halfHeight),
  );
  return clampVec3(vecAdd(input.target, shiftWorld));
}

/**
 * 机位视线与净空球检测：
 * 同时验证主视线（aim -> pos）以及相机机身四周净空球探测点（后、左、右、上）是否均无墙/柱遮挡，
 * 避免机位中心刚贴墙面外侧但广角近裁剪面已穿墙穿模。
 */
export function checkCameraClearance(
  sight: CameraSightProbe,
  aim: CameraVec3,
  position: CameraVec3,
  clearanceRadius = 0.3,
  inside?: CameraInsideProbe,
): boolean {
  if (inside?.(position.x, position.y, position.z)) return false;
  if (sight(aim, position)) return false;
  const radius = Math.max(0, clearanceRadius);
  if (radius <= 0.01) return true;
  const { forward, right, up, distance } = basisFromLook(position, aim);
  const probeRadius = Math.min(radius, Math.max(0.08, distance * 0.28));
  const offsets: CameraVec3[] = [
    vecScale(forward, -probeRadius),
    vecScale(right, probeRadius),
    vecScale(right, -probeRadius),
    vecScale(up, probeRadius),
  ];
  for (const offset of offsets) {
    const sample = vecAdd(position, offset);
    if (inside?.(sample.x, sample.y, sample.z)) return false;
    if (sight(aim, sample)) return false;
  }
  return true;
}

/**
 * 单机位视线与净空球自愈：
 * 遇墙/柱/家具遮挡时优先沿当前视线平滑内收并尝试微抬，其次小角度绕行寻找代价最小的净空安全位。
 */
export function stabilizeCameraSight(
  sight: CameraSightProbe,
  aim: CameraVec3,
  position: CameraVec3,
  options: CameraSightOptions = {},
): CameraSightResult {
  const clearanceRadius = options.clearanceRadius ?? 0.3;
  const minDistance = options.minDistance ?? 0.75;
  const minHeight = options.minHeight ?? 0.3;
  const angles = options.candidateAngles ?? defaultCandidateAngles;
  const lifts = options.candidateLifts ?? defaultCandidateLifts;
  const inside = options.inside;

  const basePosition = { x: position.x, y: Math.max(minHeight, position.y), z: position.z };
  if (checkCameraClearance(sight, aim, basePosition, clearanceRadius, inside)) {
    return { position: basePosition, adjusted: Math.abs(basePosition.y - position.y) > 1e-4, clear: true };
  }

  const dx = basePosition.x - aim.x;
  const dy = basePosition.y - aim.y;
  const dz = basePosition.z - aim.z;
  const horiz = Math.hypot(dx, dz) || 1;
  const fullDist = Math.hypot(dx, dy, dz) || 1;
  const scales: number[] = defaultPullScales.filter(scale => scale === 1 || fullDist * scale >= minDistance);
  if (fullDist > minDistance && !scales.some(scale => Math.abs(fullDist * scale - minDistance) < 0.05)) {
    scales.push(minDistance / fullDist);
  }

  const search = (requireSphere: boolean) => {
    let best: CameraVec3 | undefined;
    let bestScore = Infinity;
    for (const scale of scales) {
      for (const degrees of angles) {
        const rad = degrees * (Math.PI / 180);
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const rx = (dx * cos + dz * sin) * scale;
        const rz = (-dx * sin + dz * cos) * scale;
        for (const lift of lifts) {
          const y = Math.max(minHeight, aim.y + dy * Math.max(scale, 0.55) + lift);
          const candidate: CameraVec3 = { x: aim.x + rx, y, z: aim.z + rz };
          const ok = requireSphere
            ? checkCameraClearance(sight, aim, candidate, clearanceRadius, inside)
            : (!inside?.(candidate.x, candidate.y, candidate.z) && !sight(aim, candidate));
          if (!ok) continue;
          // 代价函数：偏向保持原角度与低偏离，同时兼顾与上一点的连续性避免来回跳边。
          const pullPenalty = (1 - scale) * horiz * 1.15;
          const anglePenalty = Math.abs(degrees) * 0.045;
          const liftPenalty = Math.abs(lift) * 0.7;
          const continuityPenalty = options.preferNear ? vecDistance(candidate, options.preferNear) * 0.35 : 0;
          const score = pullPenalty + anglePenalty + liftPenalty + continuityPenalty;
          if (score < bestScore) {
            bestScore = score;
            best = candidate;
          }
        }
      }
      // 已在当前尺度找到接近原方向的安全位即可提前收敛。
      if (best && bestScore < 0.65) break;
    }
    return best;
  };

  const sphereBest = search(true);
  if (sphereBest) return { position: clampVec3(sphereBest), adjusted: true, clear: true };
  // 极窄空间净空球无法同时满足时，降级到确保中心视线不穿墙。
  const rayBest = search(false);
  if (rayBest) return { position: clampVec3(rayBest), adjusted: true, clear: true };
  return { position: basePosition, adjusted: false, clear: false };
}

function samplePolylineAt(points: readonly CameraVec3[], progress: number): CameraVec3 {
  if (points.length <= 1) return { ...(points[0] ?? { x: 0, y: 1.6, z: 0 }) };
  const lengths = [0];
  for (let index = 1; index < points.length; index++) {
    lengths.push(lengths[index - 1]! + vecDistance(points[index - 1]!, points[index]!));
  }
  const total = lengths[lengths.length - 1]!;
  if (total <= 1e-6) return { ...points[0]! };
  const goal = total * clampUnit(progress);
  let segment = 1;
  while (segment < lengths.length - 1 && lengths[segment]! < goal) segment++;
  const span = lengths[segment]! - lengths[segment - 1]!;
  return vecLerp(points[segment - 1]!, points[segment]!, span > 1e-9 ? (goal - lengths[segment - 1]!) / span : 0);
}

/**
 * 全路径连续防穿墙自愈：
 * 对整段相机轨迹做多点视线与净空球检测；若中途遇墙/柱/家具，逐点连续内收微抬并对修正后的轨迹做保护性平滑，
 * 保证运镜全程无穿墙遮挡且过渡自然顺滑、不出现折角或瞬移突变。
 */
export function resolveCollisionFreeCameraPath(
  anchors: readonly CameraVec3[],
  aimAt: (progress: number) => CameraVec3,
  sight: CameraSightProbe,
  options: CameraPathCollisionOptions = {},
): CameraPathCollisionResult {
  if (anchors.length < 2) {
    return { path: anchors.map(point => ({ ...point })), adjusted: false, blockedSamples: 0, resolvedSamples: 0 };
  }
  let totalLength = 0;
  for (let index = 1; index < anchors.length; index++) totalLength += vecDistance(anchors[index - 1]!, anchors[index]!);
  const sampleCount = clamp(options.sampleCount ?? Math.ceil(totalLength / 0.55) + 1, 9, 25);
  const clearanceRadius = options.clearanceRadius ?? 0.3;
  const maxAnchors = Math.max(2, Math.min(64, options.maxAnchors ?? 32));
  const inside = options.inside;

  const rawPoints: CameraVec3[] = [];
  const aims: CameraVec3[] = [];
  for (let index = 0; index < sampleCount; index++) {
    const progress = index / (sampleCount - 1);
    rawPoints.push(samplePolylineAt(anchors, progress));
    aims.push(aimAt(progress));
  }

  let blockedSamples = 0;
  let resolvedSamples = 0;
  const safePoints: CameraVec3[] = [];
  for (let index = 0; index < sampleCount; index++) {
    const point = rawPoints[index]!;
    const aim = aims[index]!;
    if (checkCameraClearance(sight, aim, point, clearanceRadius, inside)) {
      safePoints.push(point);
      continue;
    }
    blockedSamples++;
    const fixed = stabilizeCameraSight(sight, aim, point, {
      ...options,
      preferNear: index > 0 ? safePoints[index - 1] : undefined,
    });
    if (fixed.clear) resolvedSamples++;
    safePoints.push(fixed.position);
  }

  if (blockedSamples === 0) {
    return { path: anchors.map(point => ({ ...point })), adjusted: false, blockedSamples: 0, resolvedSamples: 0 };
  }

  // 对自愈后的轨迹做两遍安全性保护拉普拉斯平滑：保持轨迹曲线顺滑，同时确保平滑不把点拉回墙体。
  let smoothed = safePoints.map(point => ({ ...point }));
  for (let pass = 0; pass < 2; pass++) {
    const next = smoothed.map(point => ({ ...point }));
    for (let index = 1; index < smoothed.length - 1; index++) {
      const prev = smoothed[index - 1]!;
      const curr = smoothed[index]!;
      const after = smoothed[index + 1]!;
      const blended: CameraVec3 = {
        x: prev.x * 0.25 + curr.x * 0.5 + after.x * 0.25,
        y: Math.max(options.minHeight ?? 0.3, prev.y * 0.25 + curr.y * 0.5 + after.y * 0.25),
        z: prev.z * 0.25 + curr.z * 0.5 + after.z * 0.25,
      };
      if (checkCameraClearance(sight, aims[index]!, blended, clearanceRadius * 0.8, inside)) {
        next[index] = blended;
      }
    }
    smoothed = next;
  }

  // 段间中点补检：若相邻两安全点连线中点擦墙，插入一次自愈保护点。
  const guarded: CameraVec3[] = [smoothed[0]!];
  for (let index = 1; index < smoothed.length; index++) {
    const prev = guarded[guarded.length - 1]!;
    const curr = smoothed[index]!;
    const mid = vecLerp(prev, curr, 0.5);
    const midAim = vecLerp(aims[index - 1]!, aims[index]!, 0.5);
    if (guarded.length < maxAnchors - 1 && !checkCameraClearance(sight, midAim, mid, clearanceRadius * 0.75, inside)) {
      const midFixed = stabilizeCameraSight(sight, midAim, mid, { ...options, preferNear: prev });
      if (midFixed.clear) guarded.push(midFixed.position);
    }
    guarded.push(curr);
  }

  // 按最大锚点数等距收口并保留首尾端点。
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const format = (point: CameraVec3): CameraVec3 => ({ x: round2(point.x), y: round2(point.y), z: round2(point.z) });
  if (guarded.length <= maxAnchors) {
    return { path: guarded.map(format), adjusted: true, blockedSamples, resolvedSamples };
  }
  const reduced: CameraVec3[] = [];
  for (let index = 0; index < maxAnchors; index++) {
    const targetIndex = Math.round((index * (guarded.length - 1)) / (maxAnchors - 1));
    reduced.push(format(guarded[targetIndex]!));
  }
  return { path: reduced, adjusted: true, blockedSamples, resolvedSamples };
}
