import { Bone, Euler, MathUtils, Quaternion, SkinnedMesh, Vector3 } from "three";
import type { Object3D } from "three";
import { personBoneNames, type SkeletalMotion } from "./skeletalMotion";

type BoneName = (typeof personBoneNames)[number];
type Angles = [number, number, number];
type MotionFrame = { time: number; rotations?: Partial<Record<BoneName, Angles>>; hipsOffset?: [number, number, number] };

export type ArmSide = "left" | "right";
export type Vector3Like = Vector3 | { x: number; y: number; z: number };

export interface ArmIkChain {
  side: ArmSide;
  clavicle?: Bone;
  upperArm: Bone;
  foreArm: Bone;
  hand: Bone;
}

export interface ActorRigBones {
  mesh?: SkinnedMesh;
  all: Bone[];
  byName: Map<BoneName, Bone>;
  hips?: Bone;
  spine?: Bone;
  chest?: Bone;
  neck?: Bone;
  head?: Bone;
  leftClavicle?: Bone;
  leftUpperArm?: Bone;
  leftForeArm?: Bone;
  leftHand?: Bone;
  rightClavicle?: Bone;
  rightUpperArm?: Bone;
  rightForeArm?: Bone;
  rightHand?: Bone;
}

export interface ActorLookAtState {
  yaw: number;
  pitch: number;
  weight: number;
  lastTime?: number;
}

export interface ActorLookAtOptions {
  weight?: number;
  maxYawDeg?: number;
  maxPitchUpDeg?: number;
  maxPitchDownDeg?: number;
  smoothTime?: number;
  time?: number;
  state?: ActorLookAtState;
  chestShare?: number;
  neckShare?: number;
  headShare?: number;
}

export interface ActorBreathingOptions {
  seed?: number | string;
  intensity?: number;
  moving?: boolean;
  rate?: number;
}

export interface ArmReachIkOptions {
  weight?: number;
  poleWorld?: Vector3Like;
  maxReachRatio?: number;
  clavicleFollow?: number;
  handAlignTarget?: boolean;
}

export interface ActorPoseSnapshot {
  rotations: Map<Bone, Quaternion>;
  hipsPosition?: Vector3;
}

export interface ActorExpressionRuntime {
  savedRotations: Map<Bone, Quaternion>;
  savedPositions: Map<Bone, Vector3>;
  lookAtState: ActorLookAtState;
  lastPoseKey?: string;
  lastTime?: number;
  previousPose?: ActorPoseSnapshot;
  fadeFrom?: ActorPoseSnapshot;
  fadeStartTime?: number;
  fadeDuration: number;
  speedBucket: "idle" | "walk" | "run" | "sprint";
}

export interface ActorGaitMatch {
  matchedSpeed: number;
  timeScale: number;
  bucket: "idle" | "walk" | "run" | "sprint";
}

export interface CinematicMotionPreset {
  id: string;
  name: string;
  aliases: readonly string[];
  seconds: number;
  hold?: boolean;
  build: (seconds: number) => SkeletalMotion;
}

const boneNameSet = new Set<string>(personBoneNames);
const rigCache = new WeakMap<Object3D, { meshUuid: string; bones: ActorRigBones }>();
const defaultCrossFadeSeconds = 0.28;

// 复用临时数学对象，避免逐帧分配。
const tempTarget = new Vector3();
const tempEye = new Vector3();
const tempLocalDir = new Vector3();
const tempParentWorldQuat = new Quaternion();
const tempInvParentQuat = new Quaternion();
const tempDeltaQuat = new Quaternion();
const tempEuler = new Euler(0, 0, 0, "YXZ");

const ikShoulderPos = new Vector3();
const ikElbowPos = new Vector3();
const ikWristPos = new Vector3();
const ikTargetVec = new Vector3();
const ikDir = new Vector3();
const ikPoleDir = new Vector3();
const ikBendDir = new Vector3();
const ikElbowTarget = new Vector3();
const ikWristTarget = new Vector3();
const ikUpperNow = new Vector3();
const ikUpperTarget = new Vector3();
const ikForeNow = new Vector3();
const ikForeTarget = new Vector3();
const ikPlaneNormal = new Vector3();
const ikCurFlexAxis = new Vector3();
const ikProjCur = new Vector3();
const ikProjTarget = new Vector3();
const ikCross = new Vector3();
const ikCurWorldQuat = new Quaternion();
const ikParentWorldQuat = new Quaternion();
const ikDeltaWorldQuat = new Quaternion();
const ikTwistQuat = new Quaternion();
const ikNewWorldQuat = new Quaternion();
const ikNewLocalQuat = new Quaternion();
const ikOriginLocalQuat = new Quaternion();
const ikBodyWorldQuat = new Quaternion();
const ikOutward = new Vector3();
const ikBackward = new Vector3();
const ikDownward = new Vector3();
const ikTempEuler = new Euler(0, 0, 0, "XYZ");

function hashSeed(seed: number | string | undefined): number {
  if (typeof seed === "number" && Number.isFinite(seed)) return Math.abs(Math.imul(Math.floor(seed * 1000) | 0, 2654435761)) >>> 0;
  const text = String(seed ?? "actor");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return hash >>> 0;
}

function toVector3(source: Vector3Like, out: Vector3): Vector3 {
  return out.set(source.x, source.y, source.z);
}

/** 检索并缓存内置 24 骨角色的标准骨骼引用；非标准骨骼模型返回 undefined。 */
export function findActorRigBones(group: Object3D): ActorRigBones | undefined {
  let skinnedMesh: SkinnedMesh | undefined;
  group.traverse(node => {
    if (!skinnedMesh && node instanceof SkinnedMesh && node.name === "riggedPersonBody") skinnedMesh = node;
  });
  const meshUuid = skinnedMesh?.uuid ?? group.uuid;
  const cached = rigCache.get(group);
  if (cached && cached.meshUuid === meshUuid) return cached.bones;

  const all: Bone[] = [];
  const byName = new Map<BoneName, Bone>();
  const register = (bone: Bone) => {
    all.push(bone);
    if (boneNameSet.has(bone.name) && !byName.has(bone.name as BoneName)) byName.set(bone.name as BoneName, bone);
  };
  if (skinnedMesh) {
    for (const bone of skinnedMesh.skeleton.bones) register(bone);
  } else {
    group.traverse(node => {
      if (node instanceof Bone) register(node);
    });
  }
  if (!byName.size) return undefined;
  const bones: ActorRigBones = {
    mesh: skinnedMesh,
    all,
    byName,
    hips: byName.get("hips"),
    spine: byName.get("spine"),
    chest: byName.get("chest"),
    neck: byName.get("neck"),
    head: byName.get("head"),
    leftClavicle: byName.get("leftClavicle"),
    leftUpperArm: byName.get("leftUpperArm"),
    leftForeArm: byName.get("leftForeArm"),
    leftHand: byName.get("leftHand"),
    rightClavicle: byName.get("rightClavicle"),
    rightUpperArm: byName.get("rightUpperArm"),
    rightForeArm: byName.get("rightForeArm"),
    rightHand: byName.get("rightHand"),
  };
  rigCache.set(group, { meshUuid, bones });
  return bones;
}

/** 创建单角色的程序化表演运行时状态（用于 Cross-Fade 与 LookAt 平滑插值，不写入存档）。 */
export function createActorExpressionRuntime(fadeDuration = defaultCrossFadeSeconds): ActorExpressionRuntime {
  return {
    savedRotations: new Map(),
    savedPositions: new Map(),
    lookAtState: { yaw: 0, pitch: 0, weight: 0 },
    fadeDuration,
    speedBucket: "idle",
  };
}

/** 在每帧动画采样前还原上一帧叠加的程序化骨骼偏移，避免暂停重绘或叠加造成旋转漂移。 */
export function restoreActorExpressionPose(runtime: ActorExpressionRuntime): void {
  runtime.savedRotations.forEach((quaternion, bone) => bone.quaternion.copy(quaternion));
  runtime.savedPositions.forEach((position, bone) => bone.position.copy(position));
  runtime.savedRotations.clear();
  runtime.savedPositions.clear();
}

/** 跳转或重置后清空 Cross-Fade 与 LookAt 历史，确保时间轴 seek 确定性。 */
export function resetActorExpressionRuntime(runtime: ActorExpressionRuntime): void {
  restoreActorExpressionPose(runtime);
  runtime.lastPoseKey = undefined;
  runtime.lastTime = undefined;
  runtime.previousPose = undefined;
  runtime.fadeFrom = undefined;
  runtime.fadeStartTime = undefined;
  runtime.lookAtState.yaw = 0;
  runtime.lookAtState.pitch = 0;
  runtime.lookAtState.weight = 0;
  runtime.lookAtState.lastTime = undefined;
  runtime.speedBucket = "idle";
}

function captureSnapshot(bones: ActorRigBones, target?: ActorPoseSnapshot): ActorPoseSnapshot {
  const snapshot: ActorPoseSnapshot = target ?? { rotations: new Map() };
  snapshot.rotations.clear();
  for (const bone of bones.all) snapshot.rotations.set(bone, bone.quaternion.clone());
  if (bones.hips) snapshot.hipsPosition = bones.hips.position.clone();
  return snapshot;
}

/** 在开始叠加程序化微动之前保存当前帧的基准骨骼姿态，以便下一帧安全还原。 */
export function captureActorExpressionBase(runtime: ActorExpressionRuntime, group: Object3D): void {
  const rig = findActorRigBones(group);
  if (!rig) return;
  runtime.savedRotations.clear();
  runtime.savedPositions.clear();
  for (const bone of rig.all) runtime.savedRotations.set(bone, bone.quaternion.clone());
  if (rig.hips) runtime.savedPositions.set(rig.hips, rig.hips.position.clone());
}

/**
 * 动作姿态平滑 Cross-Fade（默认 ~0.28s）：
 * 检测动作状态签名变化时锁定上一帧骨骼姿态并按 smoothstep 平滑混合至新动作，
 * 覆盖待机/行走/奔跑、动作库与自定义骨骼动作之间的无缝切换；大跨度跳转或时间倒退时自动直通保证可 seek。
 */
export function crossFadeActorPose(
  runtime: ActorExpressionRuntime,
  group: Object3D,
  poseKey: string,
  time: number,
  fadeDuration = runtime.fadeDuration,
): boolean {
  const rig = findActorRigBones(group);
  if (!rig || !Number.isFinite(time)) return false;

  const delta = runtime.lastTime === undefined ? 0 : time - runtime.lastTime;
  const sequential = runtime.lastTime !== undefined && delta > 0 && delta < 0.45;
  if (!sequential) {
    // 拖动播放头、随机 seek 或时间回退：取消过渡，直接呈现当前精确姿态。
    if (runtime.lastTime !== undefined && (delta < 0 || delta >= 0.45)) {
      runtime.fadeFrom = undefined;
      runtime.fadeStartTime = undefined;
      runtime.lastPoseKey = poseKey;
      runtime.previousPose = captureSnapshot(rig, runtime.previousPose);
      runtime.lastTime = time;
      return false;
    }
    if (runtime.lastTime === undefined) {
      runtime.lastPoseKey = poseKey;
      runtime.previousPose = captureSnapshot(rig, runtime.previousPose);
      runtime.lastTime = time;
      return false;
    }
  }

  if (runtime.lastPoseKey !== undefined && poseKey !== runtime.lastPoseKey && runtime.previousPose && fadeDuration > 0.01) {
    // 锁定上一帧已混合的骨骼快照作为过渡起点，支持连续打断再过渡而不闪跳。
    const frozen: ActorPoseSnapshot = {
      rotations: new Map(),
      hipsPosition: runtime.previousPose.hipsPosition?.clone(),
    };
    runtime.previousPose.rotations.forEach((quaternion, bone) => frozen.rotations.set(bone, quaternion.clone()));
    runtime.fadeFrom = frozen;
    runtime.fadeStartTime = runtime.lastTime ?? time;
  }

  let blended = false;
  if (runtime.fadeFrom && runtime.fadeStartTime !== undefined && fadeDuration > 0.01) {
    const elapsed = time - runtime.fadeStartTime;
    if (elapsed >= 0 && elapsed < fadeDuration) {
      const weight = MathUtils.smoothstep(elapsed / fadeDuration, 0, 1);
      for (const bone of rig.all) {
        const fromQuat = runtime.fadeFrom.rotations.get(bone);
        if (!fromQuat) continue;
        tempDeltaQuat.copy(fromQuat).slerp(bone.quaternion, weight);
        bone.quaternion.copy(tempDeltaQuat);
      }
      if (rig.hips && runtime.fadeFrom.hipsPosition) {
        rig.hips.position.lerpVectors(runtime.fadeFrom.hipsPosition, rig.hips.position, weight);
      }
      blended = true;
    } else if (elapsed >= fadeDuration) {
      runtime.fadeFrom = undefined;
      runtime.fadeStartTime = undefined;
    }
  }

  runtime.lastPoseKey = poseKey;
  runtime.lastTime = time;
  runtime.previousPose = captureSnapshot(rig, runtime.previousPose);
  return blended;
}

/**
 * 步速匹配防滑步计算：
 * 按角色水平缩放归一化真实地面位移速度，并加滞回区间避免在走/跑/冲刺临界速度来回抖动。
 */
export function computeActorGaitMatch(
  horizontalSpeed: number,
  actorScale = 1,
  previousBucket: "idle" | "walk" | "run" | "sprint" = "idle",
): ActorGaitMatch {
  const safeScale = Math.max(0.25, Number.isFinite(actorScale) ? actorScale : 1);
  const rawSpeed = Number.isFinite(horizontalSpeed) ? Math.max(0, horizontalSpeed) : 0;
  const normalized = rawSpeed / safeScale;
  if (normalized < 0.035) return { matchedSpeed: 0, timeScale: 1, bucket: "idle" };

  // 走/跑/冲刺切换带滞回，避免临界速度（2.2m/s、4.5m/s）频繁切剪辑。
  let bucket: "idle" | "walk" | "run" | "sprint" = previousBucket;
  if (previousBucket === "sprint") {
    bucket = normalized < 4.15 ? (normalized < 1.95 ? "walk" : "run") : "sprint";
  } else if (previousBucket === "run") {
    bucket = normalized > 4.65 ? "sprint" : normalized < 1.95 ? "walk" : "run";
  } else {
    bucket = normalized > 4.65 ? "sprint" : normalized > 2.35 ? "run" : "walk";
  }

  // 让传给底层动画选择器的速度稳定落在所选档位区间，同时尽量贴合真实步速驱动 timeScale。
  const nominal = bucket === "sprint" ? 5.5 : bucket === "run" ? 3.5 : 1.35;
  const matchedSpeed = bucket === "sprint"
    ? Math.max(4.55, normalized)
    : bucket === "run"
      ? MathUtils.clamp(normalized, 2.25, 4.45)
      : Math.min(2.15, normalized);
  const timeScale = MathUtils.clamp(normalized / nominal, 0.15, 2.8);
  return { matchedSpeed, timeScale, bucket };
}

/**
 * 转弯自然微倾（Banking）与加减速躯干惯性前倾：
 * 遵循人体向心微倾规律（左转向左微倾、右转向右微倾），并对头部施加反向水平稳定补偿。
 */
export function applyActorTurnLean(
  group: Object3D,
  leanAngleRad: number,
  forwardPitchRad = 0,
): boolean {
  const rig = findActorRigBones(group);
  if (!rig) return false;
  const lean = MathUtils.clamp(Number.isFinite(leanAngleRad) ? leanAngleRad : 0, -0.22, 0.22);
  const pitch = MathUtils.clamp(Number.isFinite(forwardPitchRad) ? forwardPitchRad : 0, -0.12, 0.16);
  if (Math.abs(lean) < 0.001 && Math.abs(pitch) < 0.001) return false;

  const applyBoneTilt = (bone: Bone | undefined, pitchPart: number, rollPart: number) => {
    if (!bone) return;
    tempDeltaQuat.setFromEuler(tempEuler.set(pitchPart, 0, rollPart, "YXZ"));
    bone.quaternion.multiply(tempDeltaQuat);
  };

  applyBoneTilt(rig.hips, pitch * 0.2, lean * 0.36);
  applyBoneTilt(rig.spine, pitch * 0.4, lean * 0.34);
  applyBoneTilt(rig.chest, pitch * 0.4, lean * 0.3);
  // 头部前庭水平稳定反向补偿，转弯倾斜时视线仍保持自然水平。
  applyBoneTilt(rig.neck, -pitch * 0.25, -lean * 0.22);
  applyBoneTilt(rig.head, -pitch * 0.35, -lean * 0.32);
  return true;
}

/**
 * 程序化视线注视（LookAt）：
 * 基于目标世界坐标计算上胸椎/颈部/头部的局部偏航与俯仰，带生理舒适角钳制、背后平滑衰减与可选时间平滑插值。
 */
export function applyActorLookAt(
  group: Object3D,
  targetWorld: Vector3Like | undefined,
  options: ActorLookAtOptions = {},
): boolean {
  const rig = findActorRigBones(group);
  if (!rig || !rig.head) return false;

  const baseWeight = MathUtils.clamp(options.weight ?? 1, 0, 1);
  const state = options.state;
  const time = options.time;
  const smoothTime = Math.max(0.02, options.smoothTime ?? 0.18);

  let desiredYaw = 0;
  let desiredPitch = 0;
  let effectiveWeight = 0;

  if (targetWorld && baseWeight > 0.001) {
    group.updateWorldMatrix(true, true);
    toVector3(targetWorld, tempTarget);
    rig.head.getWorldPosition(tempEye);
    tempEye.y += 0.03;

    const reference = rig.spine ?? rig.hips ?? group;
    reference.getWorldQuaternion(tempParentWorldQuat);
    tempInvParentQuat.copy(tempParentWorldQuat).invert();
    tempLocalDir.copy(tempTarget).sub(tempEye);
    const distance = tempLocalDir.length();
    if (distance > 0.18 && Number.isFinite(distance)) {
      tempLocalDir.divideScalar(distance).applyQuaternion(tempInvParentQuat);
      // 正面为 +Z、左侧为 +X，故 atan2(x, z) 即绕 +Y 的偏航角。
      const rawYaw = Math.atan2(tempLocalDir.x, tempLocalDir.z);
      const horizontal = Math.hypot(tempLocalDir.x, tempLocalDir.z);
      // 目标偏高（y > 0）需仰头，对应局部 -X 旋转。
      const rawPitch = -Math.atan2(tempLocalDir.y, Math.max(1e-5, horizontal));

      // 目标落到身后时平滑回落权重，绝不扭断脖子或在 ±180° 处突跳。
      const absYawDeg = MathUtils.radToDeg(Math.abs(rawYaw));
      const behindFalloff = absYawDeg <= 92
        ? 1
        : absYawDeg >= 145
          ? 0
          : 1 - MathUtils.smoothstep(absYawDeg, 92, 145);

      const maxYaw = MathUtils.degToRad(MathUtils.clamp(options.maxYawDeg ?? 68, 10, 82));
      const maxPitchUp = MathUtils.degToRad(MathUtils.clamp(options.maxPitchUpDeg ?? 28, 5, 42));
      const maxPitchDown = MathUtils.degToRad(MathUtils.clamp(options.maxPitchDownDeg ?? 32, 5, 48));

      // 使用平滑软饱和曲线替代硬折角，逼近生理极限时自然减速。
      const softClamp = (value: number, limit: number) => Math.tanh(value / limit) * limit;
      desiredYaw = softClamp(MathUtils.clamp(rawYaw, -maxYaw * 1.4, maxYaw * 1.4), maxYaw);
      desiredPitch = rawPitch < 0
        ? -softClamp(-rawPitch, maxPitchUp)
        : softClamp(rawPitch, maxPitchDown);
      effectiveWeight = baseWeight * behindFalloff;
    }
  }

  let appliedYaw = desiredYaw;
  let appliedPitch = desiredPitch;
  let appliedWeight = effectiveWeight;

  if (state) {
    const canSmooth = time !== undefined
      && Number.isFinite(time)
      && state.lastTime !== undefined
      && time > state.lastTime
      && time - state.lastTime < 0.45;
    if (canSmooth) {
      const dt = time - state.lastTime!;
      const lambda = 1 / smoothTime;
      state.weight = MathUtils.damp(state.weight, effectiveWeight, lambda, dt);
      state.yaw = MathUtils.damp(state.yaw, effectiveWeight > 0.001 ? desiredYaw : 0, lambda, dt);
      state.pitch = MathUtils.damp(state.pitch, effectiveWeight > 0.001 ? desiredPitch : 0, lambda, dt);
    } else {
      state.yaw = desiredYaw;
      state.pitch = desiredPitch;
      state.weight = effectiveWeight;
    }
    if (time !== undefined && Number.isFinite(time)) state.lastTime = time;
    appliedYaw = state.yaw;
    appliedPitch = state.pitch;
    appliedWeight = state.weight;
  }

  if (appliedWeight < 0.002 || (Math.abs(appliedYaw) < 0.001 && Math.abs(appliedPitch) < 0.001)) return false;

  const chestShare = options.chestShare ?? 0.22;
  const neckShare = options.neckShare ?? 0.36;
  const headShare = options.headShare ?? 0.42;
  const totalShare = Math.max(1e-4, chestShare + neckShare + headShare);

  const yaw = appliedYaw * appliedWeight;
  const pitch = appliedPitch * appliedWeight;
  const applySegment = (bone: Bone | undefined, yFrac: number, pFrac: number, roll = 0) => {
    if (!bone) return;
    tempDeltaQuat.setFromEuler(tempEuler.set(pitch * pFrac, yaw * yFrac, roll, "YXZ"));
    bone.quaternion.multiply(tempDeltaQuat);
  };

  // 上胸椎、颈部、头部按生理比例分层旋转，并叠加极轻微侧倾联动。
  applySegment(rig.chest, chestShare / totalShare, (chestShare / totalShare) * 0.55, -yaw * 0.04);
  applySegment(rig.neck, neckShare / totalShare, neckShare / totalShare, -yaw * 0.025);
  applySegment(rig.head, headShare / totalShare, headShare / totalShare, yaw * 0.03);
  return true;
}

/**
 * 待机微呼吸与重心微摆：
 * 按角色稳定种子与时间确定性叠加胸腔起伏、肩胛微抬、重心轻摆与头部微稳，拖播放头画面绝对稳定。
 */
export function applyActorBreathing(
  group: Object3D,
  time: number,
  options: ActorBreathingOptions = {},
): boolean {
  if (!Number.isFinite(time)) return false;
  const rig = findActorRigBones(group);
  if (!rig) return false;

  const intensity = MathUtils.clamp(options.intensity ?? 1, 0, 1.5);
  if (intensity <= 0.001) return false;
  const moving = options.moving === true;
  const rate = MathUtils.clamp(options.rate ?? 1, 0.4, 2.5);

  const seed = hashSeed(options.seed ?? group.name ?? group.uuid);
  const phaseA = ((seed & 0xffff) / 65536) * Math.PI * 2;
  const phaseB = (((seed >>> 16) & 0xffff) / 65536) * Math.PI * 2;
  // 为不同角色分配略微错开的呼吸与微摆周期，避免群像同步整齐晃动。
  const breathFreq = (0.24 + ((seed % 97) / 97) * 0.06) * rate;
  const swayFreq = 0.13 + (((seed >>> 7) % 89) / 89) * 0.04;

  const breathPhase = time * Math.PI * 2 * breathFreq + phaseA;
  const breathWave = (Math.sin(breathPhase) + 0.22 * Math.sin(breathPhase * 2 - 0.55)) / 1.18;
  const swayPhase = time * Math.PI * 2 * swayFreq + phaseB;
  const swayWave = Math.sin(swayPhase) * 0.72 + Math.sin(swayPhase * 1.63 + 1.1) * 0.28;
  const microHeadYaw = Math.sin(time * 0.57 + phaseB * 1.3) * 0.6 + Math.sin(time * 1.19 + phaseA) * 0.4;
  const microHeadPitch = Math.sin(time * 0.43 + phaseA * 1.7) * 0.65 + Math.cos(time * 0.91 + phaseB) * 0.35;

  const swayScale = (moving ? 0.2 : 1) * intensity;
  const breathScale = (moving ? 0.65 : 1) * intensity;

  if (rig.hips && swayScale > 0.001) {
    rig.hips.position.x += swayWave * 0.0055 * swayScale;
    rig.hips.position.y += breathWave * 0.0022 * swayScale;
    tempDeltaQuat.setFromEuler(tempEuler.set(0, swayWave * 0.008 * swayScale, -swayWave * 0.009 * swayScale, "YXZ"));
    rig.hips.quaternion.multiply(tempDeltaQuat);
  }
  if (rig.spine) {
    tempDeltaQuat.setFromEuler(tempEuler.set(-breathWave * 0.009 * breathScale, swayWave * 0.011 * swayScale, swayWave * 0.013 * swayScale, "YXZ"));
    rig.spine.quaternion.multiply(tempDeltaQuat);
  }
  if (rig.chest) {
    tempDeltaQuat.setFromEuler(tempEuler.set(-breathWave * 0.02 * breathScale, -swayWave * 0.006 * swayScale, swayWave * 0.008 * swayScale, "YXZ"));
    rig.chest.quaternion.multiply(tempDeltaQuat);
  }
  if (rig.leftClavicle) {
    tempDeltaQuat.setFromEuler(tempEuler.set(0, 0, breathWave * 0.02 * breathScale, "YXZ"));
    rig.leftClavicle.quaternion.multiply(tempDeltaQuat);
  }
  if (rig.rightClavicle) {
    tempDeltaQuat.setFromEuler(tempEuler.set(0, 0, -breathWave * 0.02 * breathScale, "YXZ"));
    rig.rightClavicle.quaternion.multiply(tempDeltaQuat);
  }
  if (rig.neck) {
    tempDeltaQuat.setFromEuler(tempEuler.set(breathWave * 0.014 * breathScale, microHeadYaw * 0.007 * swayScale, -swayWave * 0.007 * swayScale, "YXZ"));
    rig.neck.quaternion.multiply(tempDeltaQuat);
  }
  if (rig.head) {
    tempDeltaQuat.setFromEuler(tempEuler.set(
      breathWave * 0.01 * breathScale + microHeadPitch * 0.009 * swayScale,
      microHeadYaw * 0.012 * swayScale,
      -swayWave * 0.005 * swayScale,
      "YXZ",
    ));
    rig.head.quaternion.multiply(tempDeltaQuat);
  }
  return true;
}

/**
 * 轻量 2-Bone 手臂解析法 IK 解算器：
 * 直接接收肩/肘/腕骨骼链与目标世界坐标，通过余弦定理与弯曲平面法线扭转对齐求解自然抬臂伸手姿态。
 */
export function solveTwoBoneArmIk(
  chain: ArmIkChain,
  targetWorld: Vector3Like,
  options: ArmReachIkOptions = {},
): boolean {
  const weight = MathUtils.clamp(options.weight ?? 1, 0, 1);
  if (weight <= 0.001) return false;
  const { side, clavicle, upperArm, foreArm, hand } = chain;
  const sign = side === "left" ? 1 : -1;

  toVector3(targetWorld, tempTarget);
  if (!Number.isFinite(tempTarget.x + tempTarget.y + tempTarget.z)) return false;

  // 刷新父链世界矩阵，读取骨骼实时空间位置。
  (clavicle?.parent ?? upperArm.parent)?.updateWorldMatrix(true, false);
  clavicle?.updateWorldMatrix(false, true);
  upperArm.updateWorldMatrix(false, true);

  upperArm.getWorldPosition(ikShoulderPos);
  foreArm.getWorldPosition(ikElbowPos);
  hand.getWorldPosition(ikWristPos);

  const upperLength = ikShoulderPos.distanceTo(ikElbowPos);
  const foreLength = ikElbowPos.distanceTo(ikWristPos);
  if (upperLength < 1e-4 || foreLength < 1e-4) return false;

  // 可选锁骨轻柔协同跟抬，避免高举或前伸时肩部僵死。
  const clavicleFollow = MathUtils.clamp(options.clavicleFollow ?? 0.22, 0, 0.45);
  if (clavicle && clavicleFollow > 0.001 && clavicle.parent) {
    clavicle.parent.getWorldQuaternion(ikBodyWorldQuat);
    ikTargetVec.copy(tempTarget).sub(ikShoulderPos);
    const reachDistance = ikTargetVec.length();
    if (reachDistance > (upperLength + foreLength) * 0.55) {
      ikTargetVec.divideScalar(Math.max(1e-5, reachDistance)).applyQuaternion(ikParentWorldQuat.copy(ikBodyWorldQuat).invert());
      const liftAngle = MathUtils.clamp(ikTargetVec.y * 0.24 * clavicleFollow * weight, -0.1, 0.22);
      const forwardAngle = MathUtils.clamp(ikTargetVec.z * 0.22 * clavicleFollow * weight, -0.12, 0.2);
      tempDeltaQuat.setFromEuler(ikTempEuler.set(0, -sign * forwardAngle, sign * liftAngle, "XYZ"));
      clavicle.quaternion.multiply(tempDeltaQuat);
      clavicle.updateWorldMatrix(false, true);
      upperArm.getWorldPosition(ikShoulderPos);
      foreArm.getWorldPosition(ikElbowPos);
      hand.getWorldPosition(ikWristPos);
    }
  }

  ikTargetVec.copy(tempTarget).sub(ikShoulderPos);
  const rawDistance = ikTargetVec.length();
  const maxReach = (upperLength + foreLength) * MathUtils.clamp(options.maxReachRatio ?? 0.992, 0.85, 0.999);
  const minReach = Math.abs(upperLength - foreLength) + 0.02;
  const clampedDistance = MathUtils.clamp(rawDistance, minReach, maxReach);
  if (rawDistance > 1e-5) ikDir.copy(ikTargetVec).divideScalar(rawDistance);
  else ikDir.set(0, -1, 0);

  // 构造解剖学自然肘部极向量（偏外、偏后、偏下），支持外部自定义 poleWorld。
  if (options.poleWorld) {
    toVector3(options.poleWorld, ikPoleDir).sub(ikShoulderPos);
    if (ikPoleDir.lengthSq() > 1e-6) ikPoleDir.normalize();
  } else {
    (clavicle?.parent ?? upperArm.parent)?.getWorldQuaternion(ikBodyWorldQuat);
    ikOutward.set(sign, 0, 0).applyQuaternion(ikBodyWorldQuat);
    ikBackward.set(0, 0, -1).applyQuaternion(ikBodyWorldQuat);
    ikDownward.set(0, -1, 0).applyQuaternion(ikBodyWorldQuat);
    ikPoleDir.copy(ikOutward).multiplyScalar(0.55).addScaledVector(ikBackward, 0.58).addScaledVector(ikDownward, 0.42).normalize();
  }

  // 把极向量投影到垂直于肩-目标连线的平面上得到肘部弯曲方向。
  ikBendDir.copy(ikPoleDir).addScaledVector(ikDir, -ikPoleDir.dot(ikDir));
  if (ikBendDir.lengthSq() < 1e-6) {
    ikBendDir.set(0, 1, 0).cross(ikDir);
    if (ikBendDir.lengthSq() < 1e-6) ikBendDir.set(1, 0, 0).cross(ikDir);
  }
  ikBendDir.normalize();

  // 余弦定理解算目标肘点与腕点世界坐标。
  const cosAlpha = MathUtils.clamp(
    (upperLength * upperLength + clampedDistance * clampedDistance - foreLength * foreLength) / (2 * upperLength * clampedDistance),
    -1,
    1,
  );
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));
  ikElbowTarget.copy(ikShoulderPos)
    .addScaledVector(ikDir, upperLength * cosAlpha)
    .addScaledVector(ikBendDir, upperLength * sinAlpha);
  ikWristTarget.copy(ikShoulderPos).addScaledVector(ikDir, clampedDistance);

  // 第一段：更新上臂旋转，并把局部肘屈轴（-X）对齐到目标弯曲面法线，防止反折手肘。
  ikUpperNow.copy(ikElbowPos).sub(ikShoulderPos).normalize();
  ikUpperTarget.copy(ikElbowTarget).sub(ikShoulderPos).normalize();
  ikForeTarget.copy(ikWristTarget).sub(ikElbowTarget).normalize();

  upperArm.getWorldQuaternion(ikCurWorldQuat);
  if (upperArm.parent) upperArm.parent.getWorldQuaternion(ikParentWorldQuat);
  else ikParentWorldQuat.identity();

  ikDeltaWorldQuat.setFromUnitVectors(ikUpperNow, ikUpperTarget);
  ikNewWorldQuat.copy(ikDeltaWorldQuat).multiply(ikCurWorldQuat);

  ikPlaneNormal.crossVectors(ikUpperTarget, ikForeTarget);
  if (ikPlaneNormal.lengthSq() > 1e-6) {
    ikPlaneNormal.normalize();
    // 绑定姿态下前臂绕局部 -X 弯曲时，upper x fore 指向局部 -X。
    ikCurFlexAxis.set(-1, 0, 0).applyQuaternion(ikNewWorldQuat);
    ikProjCur.copy(ikCurFlexAxis).addScaledVector(ikUpperTarget, -ikCurFlexAxis.dot(ikUpperTarget));
    ikProjTarget.copy(ikPlaneNormal).addScaledVector(ikUpperTarget, -ikPlaneNormal.dot(ikUpperTarget));
    if (ikProjCur.lengthSq() > 1e-6 && ikProjTarget.lengthSq() > 1e-6) {
      ikProjCur.normalize();
      ikProjTarget.normalize();
      const cosTwist = MathUtils.clamp(ikProjCur.dot(ikProjTarget), -1, 1);
      const sinTwist = ikCross.crossVectors(ikProjCur, ikProjTarget).dot(ikUpperTarget);
      const twistAngle = Math.atan2(sinTwist, cosTwist);
      ikTwistQuat.setFromAxisAngle(ikUpperTarget, twistAngle);
      ikNewWorldQuat.premultiply(ikTwistQuat);
    }
  }

  ikOriginLocalQuat.copy(upperArm.quaternion);
  ikNewLocalQuat.copy(ikParentWorldQuat).invert().multiply(ikNewWorldQuat);
  upperArm.quaternion.copy(ikOriginLocalQuat).slerp(ikNewLocalQuat, weight);
  upperArm.updateWorldMatrix(false, true);

  // 第二段：刷新世界矩阵后求解前臂对齐目标腕点。
  foreArm.getWorldPosition(ikElbowPos);
  hand.getWorldPosition(ikWristPos);
  ikForeNow.copy(ikWristPos).sub(ikElbowPos);
  ikForeTarget.copy(ikWristTarget).sub(ikElbowPos);
  if (ikForeNow.lengthSq() > 1e-6 && ikForeTarget.lengthSq() > 1e-6) {
    ikForeNow.normalize();
    ikForeTarget.normalize();
    foreArm.getWorldQuaternion(ikCurWorldQuat);
    upperArm.getWorldQuaternion(ikParentWorldQuat);
    ikDeltaWorldQuat.setFromUnitVectors(ikForeNow, ikForeTarget);
    ikNewWorldQuat.copy(ikDeltaWorldQuat).multiply(ikCurWorldQuat);
    ikOriginLocalQuat.copy(foreArm.quaternion);
    ikNewLocalQuat.copy(ikParentWorldQuat).invert().multiply(ikNewWorldQuat);
    // 生理防反折约束：前臂绕局部 X 轴不允许向背侧过度反折。
    ikTempEuler.setFromQuaternion(ikNewLocalQuat, "XYZ");
    if (ikTempEuler.x > 0.12) {
      ikTempEuler.x = Math.min(ikTempEuler.x, 0.12);
      ikNewLocalQuat.setFromEuler(ikTempEuler);
    }
    foreArm.quaternion.copy(ikOriginLocalQuat).slerp(ikNewLocalQuat, weight);
    foreArm.updateWorldMatrix(false, true);
  }

  // 可选腕部微朝向调整，让手掌更自然面向目标。
  if (options.handAlignTarget && hand.children.length) {
    const fingers = hand.children[0]!;
    hand.getWorldPosition(ikWristPos);
    fingers.getWorldPosition(ikElbowPos);
    ikForeNow.copy(ikElbowPos).sub(ikWristPos);
    ikForeTarget.copy(tempTarget).sub(ikWristPos);
    if (ikForeNow.lengthSq() > 1e-6 && ikForeTarget.lengthSq() > 0.0025) {
      ikForeNow.normalize();
      ikForeTarget.normalize();
      hand.getWorldQuaternion(ikCurWorldQuat);
      foreArm.getWorldQuaternion(ikParentWorldQuat);
      ikDeltaWorldQuat.setFromUnitVectors(ikForeNow, ikForeTarget);
      ikNewWorldQuat.copy(ikDeltaWorldQuat).multiply(ikCurWorldQuat);
      ikOriginLocalQuat.copy(hand.quaternion);
      ikNewLocalQuat.copy(ikParentWorldQuat).invert().multiply(ikNewWorldQuat);
      hand.quaternion.copy(ikOriginLocalQuat).slerp(ikNewLocalQuat, weight * 0.35);
      hand.updateWorldMatrix(false, true);
    }
  }
  return true;
}

/**
 * 轻量 2-Bone 手臂 IK 入口：
 * 支持传入角色根 Group + 左右侧，或直接传入肩/肘/腕骨骼链（ArmIkChain）与目标世界坐标。
 */
export function applyArmReachIk(
  group: Object3D,
  side: ArmSide,
  targetWorld: Vector3Like,
  options?: ArmReachIkOptions,
): boolean;
export function applyArmReachIk(
  chain: ArmIkChain,
  targetWorld: Vector3Like,
  options?: ArmReachIkOptions,
): boolean;
export function applyArmReachIk(
  rigOrChain: Object3D | ArmIkChain,
  sideOrTarget: ArmSide | Vector3Like,
  targetOrOptions?: Vector3Like | ArmReachIkOptions,
  maybeOptions?: ArmReachIkOptions,
): boolean {
  if ("upperArm" in rigOrChain && "foreArm" in rigOrChain && "hand" in rigOrChain) {
    return solveTwoBoneArmIk(rigOrChain, sideOrTarget as Vector3Like, targetOrOptions as ArmReachIkOptions | undefined);
  }
  const rig = findActorRigBones(rigOrChain);
  const side = sideOrTarget as ArmSide;
  const targetWorld = targetOrOptions as Vector3Like | undefined;
  if (!rig || !targetWorld) return false;
  const upperArm = side === "left" ? rig.leftUpperArm : rig.rightUpperArm;
  const foreArm = side === "left" ? rig.leftForeArm : rig.rightForeArm;
  const hand = side === "left" ? rig.leftHand : rig.rightHand;
  const clavicle = side === "left" ? rig.leftClavicle : rig.rightClavicle;
  if (!upperArm || !foreArm || !hand) return false;
  return solveTwoBoneArmIk({ side, clavicle, upperArm, foreArm, hand }, targetWorld, maybeOptions);
}

// ---------- 26 个影视高频表演动作预设 ----------

const uprightTorso: Partial<Record<BoneName, Angles>> = { hips: [0, 0, 0], spine: [0, 0, 0], chest: [0, 0, 0] };
const roundTime = (value: number) => Math.round(value * 1000) / 1000;
const roundDeg = (value: number) => Math.round(value * 10) / 10;

function zeroBones(bones: readonly BoneName[]): Partial<Record<BoneName, Angles>> {
  const map: Partial<Record<BoneName, Angles>> = {};
  for (const bone of bones) map[bone] = [0, 0, 0];
  return map;
}

/** 按 riggedPerson 真实腿长（大腿 0.41m / 小腿 0.375m）解析双腿屈膝站位，保证脚掌稳贴参考地面不穿地。 */
function stanceLegs(
  hipsDrop: number,
  leftZ = 0,
  rightZ = 0,
  leftLift = 0,
  rightLift = 0,
): Partial<Record<BoneName, Angles>> {
  const upper = 0.41;
  const lower = 0.375;
  const hipsY = 0.9 - hipsDrop;
  const solveSide = (z: number, lift: number): [Angles, Angles, Angles] => {
    const vertical = Math.max(0.18, hipsY - 0.025 - (0.092 + lift));
    const distance = MathUtils.clamp(Math.hypot(vertical, z), Math.abs(upper - lower) + 0.002, upper + lower - 0.002);
    const thighRad = -Math.atan2(z, vertical) - Math.acos(MathUtils.clamp((upper * upper + distance * distance - lower * lower) / (2 * upper * distance), -1, 1));
    const kneeRad = Math.PI - Math.acos(MathUtils.clamp((upper * upper + lower * lower - distance * distance) / (2 * upper * lower), -1, 1));
    const footRad = -(thighRad + kneeRad);
    return [
      [roundDeg(MathUtils.radToDeg(thighRad)), 0, 0],
      [roundDeg(MathUtils.clamp(MathUtils.radToDeg(kneeRad), 0, 140)), 0, 0],
      [roundDeg(MathUtils.clamp(MathUtils.radToDeg(footRad), -70, 50)), 0, 0],
    ];
  };
  const [lt, ls, lf] = solveSide(leftZ, leftLift);
  const [rt, rs, rf] = solveSide(rightZ, rightLift);
  return {
    leftThigh: lt, leftShin: ls, leftFoot: lf,
    rightThigh: rt, rightShin: rs, rightFoot: rf,
  };
}

const fullBodyBones: readonly BoneName[] = [
  "hips", "spine", "chest", "neck", "head",
  "leftClavicle", "leftUpperArm", "leftForeArm", "leftHand",
  "rightClavicle", "rightUpperArm", "rightForeArm", "rightHand",
  "leftThigh", "leftShin", "leftFoot",
  "rightThigh", "rightShin", "rightFoot",
];

function buildHoldPreset(frames: MotionFrame[], seconds: number, release?: MotionFrame): SkeletalMotion {
  const keyframes: MotionFrame[] = [...frames];
  const last = frames[frames.length - 1]!;
  const releaseSpan = release ? 0.45 : 0;
  const holdEnd = Math.max(last.time + 0.1, seconds - releaseSpan);
  keyframes.push({ ...last, time: roundTime(holdEnd) });
  if (release) keyframes.push({ ...release, time: roundTime(holdEnd + releaseSpan) });
  return { keyframes: keyframes as SkeletalMotion["keyframes"] };
}

function buildCyclePreset(
  bones: readonly BoneName[],
  enter: MotionFrame,
  cycle: MotionFrame[],
  seconds: number,
  step = 0.34,
  loop = false,
): SkeletalMotion {
  const restFrame: MotionFrame = { time: 0, rotations: zeroBones(bones), ...(enter.hipsOffset ? { hipsOffset: [0, 0, 0] } : {}) };
  const enterTime = Math.max(0.2, enter.time);
  const keyframes: MotionFrame[] = [restFrame, { ...enter, time: roundTime(enterTime) }];
  let cursor = enterTime;
  const tailSpan = loop ? 0.25 : 0.4;
  const end = Math.max(enterTime + step, seconds - tailSpan);
  for (let index = 0; cycle.length && cursor + step <= end - 0.04 && keyframes.length < 29; index++) {
    cursor += step;
    keyframes.push({ ...cycle[index % cycle.length]!, time: roundTime(cursor) });
  }
  if (end - cursor > 0.06) keyframes.push({ ...enter, time: roundTime(end) });
  keyframes.push({ ...restFrame, time: roundTime(Math.max(end + tailSpan, cursor + 0.3)) });
  return { keyframes: keyframes as SkeletalMotion["keyframes"], ...(loop ? { loop: true } : {}) };
}

export const cinematicMotionPresets: readonly CinematicMotionPreset[] = [
  {
    id: "confront",
    name: "对峙",
    aliases: ["对峙", "逼视", "紧逼", "怒视", "挑衅", "剑拔弩张", "confront", "standoff"],
    seconds: 3.2,
    hold: true,
    build: seconds => {
      const legs = stanceLegs(0.05, 0.14, -0.14);
      const base: MotionFrame = {
        time: 0.45,
        hipsOffset: [0, -0.05, 0.04],
        rotations: {
          ...uprightTorso, ...legs,
          spine: [8, -6, 0], chest: [6, 10, 0], neck: [-4, -4, 0], head: [6, 0, 0],
          leftClavicle: [0, 0, 6], rightClavicle: [0, 0, -6],
          leftUpperArm: [-24, 10, 18], leftForeArm: [-46, 0, 0],
          rightUpperArm: [-26, -12, -20], rightForeArm: [-52, 0, 0],
        },
      };
      const tense: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.06, 0.06],
        rotations: {
          ...base.rotations,
          chest: [9, 12, 0], head: [9, -2, 0],
          rightUpperArm: [-32, -14, -22], rightForeArm: [-60, 0, 0],
        },
      };
      return buildCyclePreset(fullBodyBones, base, [tense, base], Math.max(1.8, seconds), 0.75);
    },
  },
  {
    id: "accuse",
    name: "指责",
    aliases: ["指责", "怒指", "呵斥", "控诉", "责问", "质问", "训斥", "accuse", "blame"],
    seconds: 2.6,
    build: seconds => {
      const legs = stanceLegs(0.03, 0.12, -0.1);
      const pointHigh: MotionFrame = {
        time: 0.32,
        hipsOffset: [0, -0.03, 0.05],
        rotations: {
          ...uprightTorso, ...legs,
          spine: [10, 12, 0], chest: [8, 16, 0], head: [-4, -18, 0],
          rightUpperArm: [-96, -8, 10], rightForeArm: [-8, 0, 0], rightHand: [8, 0, 0],
          leftUpperArm: [-18, 0, 22], leftForeArm: [-65, 0, 0],
        },
      };
      const jab: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.04, 0.08],
        rotations: {
          ...pointHigh.rotations,
          chest: [12, 20, 0], head: [4, -20, 0],
          rightUpperArm: [-82, -6, 6], rightForeArm: [-14, 0, 0],
        },
      };
      return buildCyclePreset(fullBodyBones, pointHigh, [jab, pointHigh], Math.max(1.4, seconds), 0.34);
    },
  },
  {
    id: "shockStepBack",
    name: "震惊后退",
    aliases: ["震惊后退", "惊退", "吓退", "震惊", "骇然", "大惊失色", "后退半步", "惊慌后退", "shock", "recoil", "startle"],
    seconds: 2.2,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.24,
        hipsOffset: [0, -0.06, -0.14],
        rotations: {
          ...stanceLegs(0.06, -0.16, 0.12),
          hips: [-4, 4, 0], spine: [-12, -4, 0], chest: [-14, -6, 0], neck: [-6, 0, 0], head: [-10, 4, 0],
          leftClavicle: [0, 0, 14], rightClavicle: [0, 0, -14],
          leftUpperArm: [-52, 16, 26], leftForeArm: [-92, 0, 0], leftHand: [-22, 0, 0],
          rightUpperArm: [-56, -16, -26], rightForeArm: [-96, 0, 0], rightHand: [-22, 0, 0],
        },
      },
      {
        time: 0.65,
        hipsOffset: [0, -0.04, -0.12],
        rotations: {
          ...stanceLegs(0.04, -0.14, 0.1),
          hips: [-2, 2, 0], spine: [-7, -3, 0], chest: [-8, -4, 0], neck: [-2, 0, 0], head: [-5, 2, 0],
          leftClavicle: [0, 0, 8], rightClavicle: [0, 0, -8],
          leftUpperArm: [-40, 12, 18], leftForeArm: [-78, 0, 0], leftHand: [-12, 0, 0],
          rightUpperArm: [-44, -12, -18], rightForeArm: [-82, 0, 0], rightHand: [-12, 0, 0],
        },
      },
    ], Math.max(1.4, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "hailWave",
    name: "挥手招呼",
    aliases: ["挥手招呼", "热情招手", "高举挥手", "挥手示意", "招呼过来", "hail", "greetWave"],
    seconds: 2.6,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "rightClavicle", "rightUpperArm", "rightForeArm", "rightHand", "leftUpperArm", "leftForeArm"];
      const open: MotionFrame = {
        time: 0.35,
        rotations: {
          spine: [-3, -6, -4], chest: [-4, -8, -5], head: [-6, 6, 4],
          rightClavicle: [0, 0, -14], rightUpperArm: [-18, 0, -148], rightForeArm: [-24, 0, -24], rightHand: [0, 0, -12],
          leftUpperArm: [-10, 0, 14], leftForeArm: [-28, 0, 0],
        },
      };
      const inward: MotionFrame = {
        time: 0,
        rotations: {
          ...open.rotations,
          head: [-4, 10, -3],
          rightForeArm: [-30, 0, 24], rightHand: [0, 0, 16],
        },
      };
      return buildCyclePreset(bones, open, [inward, open], Math.max(1.3, seconds), 0.28);
    },
  },
  {
    id: "pushDoor",
    name: "推门",
    aliases: ["推门", "推开大门", "用力推门", "推开房门", "双手推门", "pushDoor", "openDoor"],
    seconds: 2.2,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.35,
        hipsOffset: [0, -0.04, 0.04],
        rotations: {
          ...stanceLegs(0.04, 0.14, -0.14),
          spine: [10, 0, 0], chest: [8, 0, 0], head: [-8, 0, 0],
          leftUpperArm: [-68, 8, 8], leftForeArm: [-78, 0, 0], leftHand: [-42, 0, 0],
          rightUpperArm: [-72, -8, -8], rightForeArm: [-74, 0, 0], rightHand: [-42, 0, 0],
        },
      },
      {
        time: 0.9,
        hipsOffset: [0, -0.06, 0.14],
        rotations: {
          ...stanceLegs(0.06, 0.2, -0.18),
          spine: [18, 0, 0], chest: [14, 0, 0], head: [-14, 0, 0],
          leftUpperArm: [-88, 6, 4], leftForeArm: [-18, 0, 0], leftHand: [-52, 0, 0],
          rightUpperArm: [-90, -6, -4], rightForeArm: [-15, 0, 0], rightHand: [-52, 0, 0],
        },
      },
    ], Math.max(1.4, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "handOver",
    name: "递物",
    aliases: ["递物", "递东西", "递过去", "交出", "呈上", "递交", "双手奉上", "递出", "handOver", "offer"],
    seconds: 2.4,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "leftUpperArm", "leftForeArm", "leftHand", "rightUpperArm", "rightForeArm", "rightHand"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.45,
          rotations: {
            spine: [10, 0, 0], chest: [8, 0, 0], head: [-6, 0, 0],
            leftUpperArm: [-52, 16, -12], leftForeArm: [-48, 0, 0], leftHand: [12, 0, 0],
            rightUpperArm: [-56, -16, 12], rightForeArm: [-44, 0, 0], rightHand: [12, 0, 0],
          },
        },
      ], Math.max(1.4, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "toast",
    name: "举杯",
    aliases: ["举杯", "敬酒", "干杯", "碰杯", "举杯致意", "饮酒", "toast", "cheers"],
    seconds: 2.6,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "rightClavicle", "rightUpperArm", "rightForeArm", "rightHand", "leftUpperArm", "leftForeArm"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.42,
          rotations: {
            spine: [-2, 6, 0], chest: [-3, 8, 0], head: [6, -6, 0],
            rightClavicle: [0, 0, -6], rightUpperArm: [-68, -14, -8], rightForeArm: [-62, 0, 0], rightHand: [16, 0, 0],
            leftUpperArm: [-12, 0, 8], leftForeArm: [-35, 0, 0],
          },
        },
        {
          time: 0.85,
          rotations: {
            spine: [3, 8, 0], chest: [2, 10, 0], head: [10, -8, 0],
            rightClavicle: [0, 0, -8], rightUpperArm: [-78, -10, -4], rightForeArm: [-42, 0, 0], rightHand: [8, 0, 0],
            leftUpperArm: [-12, 0, 8], leftForeArm: [-35, 0, 0],
          },
        },
      ], Math.max(1.5, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "slamTable",
    name: "拍桌",
    aliases: ["拍桌", "拍案", "拍案而起", "猛拍桌子", "一巴掌拍桌", "砸桌", "slamTable", "bangTable"],
    seconds: 2.0,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.25,
        hipsOffset: [0, 0, 0],
        rotations: {
          ...stanceLegs(0, 0.08, -0.08),
          spine: [-8, -16, 0], chest: [-10, -18, 0], head: [4, 24, 0],
          rightClavicle: [0, 0, -14], rightUpperArm: [-115, -18, -28], rightForeArm: [-58, 0, 0],
          leftUpperArm: [-24, 0, 14], leftForeArm: [-52, 0, 0],
        },
      },
      {
        time: 0.44,
        hipsOffset: [0, -0.05, 0.08],
        rotations: {
          ...stanceLegs(0.05, 0.14, -0.12),
          spine: [20, 14, 0], chest: [18, 16, 0], head: [-14, -22, 0],
          rightClavicle: [0, 0, 4], rightUpperArm: [-54, -8, 6], rightForeArm: [-18, 0, 0], rightHand: [-46, 0, 0],
          leftUpperArm: [-42, 8, 14], leftForeArm: [-36, 0, 0], leftHand: [-28, 0, 0],
        },
      },
      {
        time: 0.62,
        hipsOffset: [0, -0.04, 0.07],
        rotations: {
          ...stanceLegs(0.04, 0.14, -0.12),
          spine: [16, 10, 0], chest: [14, 12, 0], head: [-12, -16, 0],
          rightClavicle: [0, 0, 2], rightUpperArm: [-52, -8, 6], rightForeArm: [-22, 0, 0], rightHand: [-38, 0, 0],
          leftUpperArm: [-38, 8, 12], leftForeArm: [-36, 0, 0], leftHand: [-22, 0, 0],
        },
      },
    ], Math.max(1.3, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "supportActor",
    name: "搀扶",
    aliases: ["搀扶", "扶住", "扶起", "架着走", "扶着", "搀着", "扶住伤员", "support", "assist"],
    seconds: 3.0,
    hold: true,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.48,
        hipsOffset: [0, -0.05, 0.02],
        rotations: {
          ...stanceLegs(0.05, 0.1, -0.08),
          spine: [8, 12, 8], chest: [8, 10, 6], head: [6, -14, -6],
          leftUpperArm: [-58, 22, 12], leftForeArm: [-72, 0, 0], leftHand: [10, 0, 0],
          rightUpperArm: [-46, -24, 24], rightForeArm: [-84, 0, 0], rightHand: [8, 0, 0],
        },
      },
    ], Math.max(1.6, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "lookBack",
    name: "回眸",
    aliases: ["回眸", "回头看", "回首", "猛回头", "扭头回望", "回望", "lookBack", "glanceBack"],
    seconds: 2.4,
    build: seconds => {
      const bones: BoneName[] = ["hips", "spine", "chest", "neck", "head", "leftUpperArm", "rightUpperArm", "leftForeArm", "rightForeArm"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.48,
          rotations: {
            hips: [0, -14, 0], spine: [2, -24, 2], chest: [3, -34, 3], neck: [2, -30, 0], head: [-2, -38, -4],
            leftUpperArm: [-12, 0, 8], leftForeArm: [-24, 0, 0],
            rightUpperArm: [14, 0, -10], rightForeArm: [-20, 0, 0],
          },
        },
      ], Math.max(1.4, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "vigilantScan",
    name: "警戒观察",
    aliases: ["警戒观察", "警戒", "环顾四周", "左右张望", "侦查", "巡视警戒", "警觉观察", "vigilant", "scan"],
    seconds: 3.4,
    build: seconds => {
      const legs = stanceLegs(0.06, 0.14, -0.14);
      const center: MotionFrame = {
        time: 0.35,
        hipsOffset: [0, -0.06, 0],
        rotations: {
          ...uprightTorso, ...legs,
          spine: [8, 0, 0], chest: [6, 0, 0], neck: [0, 0, 0], head: [-4, 0, 0],
          leftUpperArm: [-26, 12, 16], leftForeArm: [-74, 0, 0],
          rightUpperArm: [-28, -12, -16], rightForeArm: [-78, 0, 0],
        },
      };
      const lookLeft: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.06, 0],
        rotations: { ...center.rotations, chest: [6, 18, 0], neck: [0, 18, 0], head: [-4, 28, 0] },
      };
      const lookRight: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.06, 0],
        rotations: { ...center.rotations, chest: [6, -18, 0], neck: [0, -18, 0], head: [-4, -28, 0] },
      };
      return buildCyclePreset(fullBodyBones, lookLeft, [lookRight, lookLeft], Math.max(2.0, seconds), 0.8);
    },
  },
  {
    id: "drawWeapon",
    name: "拔械",
    aliases: ["拔械", "拔剑", "拔刀", "拔枪", "抽刀", "亮兵器", "出鞘", "drawWeapon", "unsheathe"],
    seconds: 2.0,
    hold: true,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.32,
        hipsOffset: [0, -0.06, 0],
        rotations: {
          ...stanceLegs(0.06, 0.14, -0.14),
          spine: [8, 18, 0], chest: [8, 22, 0], head: [-6, -32, 0],
          leftUpperArm: [-24, 18, -10], leftForeArm: [-68, 0, 0],
          rightUpperArm: [-36, 26, 46], rightForeArm: [-92, 0, 0],
        },
      },
      {
        time: 0.65,
        hipsOffset: [0, -0.07, 0.04],
        rotations: {
          ...stanceLegs(0.07, 0.18, -0.16),
          spine: [6, -16, 0], chest: [6, -22, 0], head: [-4, 30, 0],
          leftUpperArm: [-34, 12, 22], leftForeArm: [-78, 0, 0],
          rightUpperArm: [-66, -24, -26], rightForeArm: [-44, 0, 0], rightHand: [18, 0, 0],
        },
      },
    ], Math.max(1.3, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "slash",
    name: "挥砍",
    aliases: ["挥砍", "劈砍", "斩击", "挥刀", "挥剑", "横斩", "斜劈", "slash", "strike"],
    seconds: 1.8,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.28,
        hipsOffset: [0, -0.05, -0.04],
        rotations: {
          ...stanceLegs(0.05, 0.14, -0.16),
          spine: [-6, -24, 0], chest: [-8, -28, 0], head: [6, 38, 0],
          rightClavicle: [0, 0, -16], rightUpperArm: [-126, -22, -34], rightForeArm: [-62, 0, 0],
          leftUpperArm: [-32, 16, 18], leftForeArm: [-86, 0, 0],
        },
      },
      {
        time: 0.52,
        hipsOffset: [0, -0.09, 0.14],
        rotations: {
          ...stanceLegs(0.09, 0.22, -0.18),
          spine: [16, 26, 0], chest: [14, 32, 0], head: [-10, -44, 0],
          rightClavicle: [0, 0, 6], rightUpperArm: [-34, 30, 44], rightForeArm: [-24, 0, 0], rightHand: [20, 0, 0],
          leftUpperArm: [18, -14, 24], leftForeArm: [-52, 0, 0],
        },
      },
      {
        time: 0.85,
        hipsOffset: [0, -0.05, 0.06],
        rotations: {
          ...stanceLegs(0.05, 0.16, -0.14),
          spine: [8, 8, 0], chest: [6, 10, 0], head: [-4, -14, 0],
          rightUpperArm: [-54, -12, -16], rightForeArm: [-54, 0, 0],
          leftUpperArm: [-28, 12, 14], leftForeArm: [-72, 0, 0],
        },
      },
    ], Math.max(1.3, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "block",
    name: "格挡",
    aliases: ["格挡", "招架", "架开", "护头", "防御", "抵挡", "挡住", "block", "parry", "guard"],
    seconds: 2.0,
    hold: true,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.22,
        hipsOffset: [0, -0.07, -0.06],
        rotations: {
          ...stanceLegs(0.07, 0.14, -0.14, 0.012, 0.012),
          hips: [4, -14, 0], spine: [10, -10, 0], chest: [8, -8, 0], head: [10, 22, 0],
          leftClavicle: [0, 0, 12], rightClavicle: [0, 0, -12],
          leftUpperArm: [-92, 32, -32], leftForeArm: [-108, 0, 0],
          rightUpperArm: [-84, -26, 28], rightForeArm: [-104, 0, 0],
        },
      },
      {
        time: 0.42,
        hipsOffset: [0, -0.085, -0.09],
        rotations: {
          ...stanceLegs(0.085, 0.15, -0.16, 0.015, 0.015),
          hips: [6, -16, 0], spine: [14, -12, 0], chest: [10, -10, 0], head: [14, 24, 0],
          leftClavicle: [0, 0, 14], rightClavicle: [0, 0, -14],
          leftUpperArm: [-96, 36, -34], leftForeArm: [-114, 0, 0],
          rightUpperArm: [-88, -30, 32], rightForeArm: [-110, 0, 0],
        },
      },
    ], Math.max(1.2, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "stagger",
    name: "中招踉跄",
    aliases: ["中招踉跄", "踉跄", "受击", "中招", "挨打", "吃痛后仰", "捂腹踉跄", "击退", "stagger", "hitReact"],
    seconds: 2.2,
    build: seconds => buildHoldPreset([
      { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) },
      {
        time: 0.2,
        hipsOffset: [0, -0.08, -0.14],
        rotations: {
          ...stanceLegs(0.08, -0.16, 0.14),
          hips: [-8, 10, -4], spine: [-18, 8, -4], chest: [-16, 10, -6], head: [-24, -12, 8],
          leftUpperArm: [-30, 0, 52], leftForeArm: [-44, 0, 0],
          rightUpperArm: [-42, -26, 42], rightForeArm: [-108, 0, 0],
        },
      },
      {
        time: 0.58,
        hipsOffset: [-0.04, -0.11, -0.22],
        rotations: {
          ...stanceLegs(0.11, -0.18, 0.16),
          hips: [8, -8, 6], spine: [20, -6, 6], chest: [18, -6, 4], head: [18, 8, -6],
          leftUpperArm: [-44, 24, -36], leftForeArm: [-106, 0, 0],
          rightUpperArm: [-24, 0, -42], rightForeArm: [-52, 0, 0],
        },
      },
      {
        time: 1.05,
        hipsOffset: [0, -0.05, -0.14],
        rotations: {
          ...stanceLegs(0.05, -0.1, 0.1),
          hips: [2, 0, 0], spine: [10, 0, 0], chest: [8, 0, 0], head: [6, 0, 0],
          leftUpperArm: [-36, 18, -28], leftForeArm: [-92, 0, 0],
          rightUpperArm: [-18, 0, -18], rightForeArm: [-42, 0, 0],
        },
      },
    ], Math.max(1.5, seconds), { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) }),
  },
  {
    id: "formalBow",
    name: "鞠躬行礼",
    aliases: ["鞠躬行礼", "深鞠躬", "庄重行礼", "致敬行礼", "躬身行礼", "formalBow"],
    seconds: 2.6,
    build: seconds => {
      const bones: BoneName[] = ["hips", "spine", "chest", "neck", "head", "leftUpperArm", "rightUpperArm", "leftForeArm", "rightForeArm"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.6,
          rotations: {
            hips: [10, 0, 0], spine: [26, 0, 0], chest: [20, 0, 0], neck: [8, 0, 0], head: [10, 0, 0],
            leftUpperArm: [-12, 0, -6], leftForeArm: [-18, 0, 0],
            rightUpperArm: [-12, 0, 6], rightForeArm: [-18, 0, 0],
          },
        },
      ], Math.max(1.6, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "hug",
    name: "拥抱",
    aliases: ["拥抱", "抱住", "相拥", "张臂拥抱", "安慰拥抱", "抱一抱", "hug", "embrace"],
    seconds: 3.0,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "leftUpperArm", "leftForeArm", "rightUpperArm", "rightForeArm"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.36,
          rotations: {
            spine: [-2, 0, 0], chest: [-4, 0, 0], head: [-4, 0, 0],
            leftUpperArm: [-42, -22, 46], leftForeArm: [-36, 0, 0],
            rightUpperArm: [-42, 22, -46], rightForeArm: [-36, 0, 0],
          },
        },
        {
          time: 0.8,
          rotations: {
            spine: [8, 0, 0], chest: [8, 0, 0], head: [8, 14, -12],
            leftUpperArm: [-62, 34, -36], leftForeArm: [-96, 0, 0],
            rightUpperArm: [-56, -34, 36], rightForeArm: [-92, 0, 0],
          },
        },
      ], Math.max(1.8, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "helplessShrug",
    name: "摊手无奈",
    aliases: ["摊手无奈", "双手一摊", "无奈摊手", "摆烂摊手", "爱莫能助", "helpless", "openShrug"],
    seconds: 2.0,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "leftClavicle", "rightClavicle", "leftUpperArm", "rightUpperArm", "leftForeArm", "rightForeArm", "leftHand", "rightHand"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.36,
          rotations: {
            spine: [-3, 0, 3], chest: [-4, 0, 4], head: [4, -6, -12],
            leftClavicle: [0, 0, 18], rightClavicle: [0, 0, -18],
            leftUpperArm: [-18, -20, 34], rightUpperArm: [-18, 20, -34],
            leftForeArm: [-88, 0, 18], rightForeArm: [-88, 0, -18],
            leftHand: [14, 0, 18], rightHand: [14, 0, -18],
          },
        },
      ], Math.max(1.2, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "paceThink",
    name: "沉思踱步",
    aliases: ["沉思踱步", "踱步", "背手沉思", "来回踱步", "焦虑踱步", "背手思考", "paceThink", "pacing"],
    seconds: 3.6,
    build: seconds => {
      const leftStep: MotionFrame = {
        time: 0.45,
        hipsOffset: [0, -0.02, 0],
        rotations: {
          ...stanceLegs(0.02, 0.14, -0.14, 0.04, 0),
          hips: [0, 6, 0], spine: [8, 4, 0], chest: [8, 6, 0], neck: [6, 0, 0], head: [14, -6, 4],
          leftUpperArm: [24, -18, -14], leftForeArm: [-68, 0, 0],
          rightUpperArm: [26, 18, 14], rightForeArm: [-72, 0, 0],
        },
      };
      const rightStep: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.02, 0],
        rotations: {
          ...stanceLegs(0.02, -0.14, 0.14, 0, 0.04),
          hips: [0, -6, 0], spine: [8, -4, 0], chest: [8, -6, 0], neck: [6, 0, 0], head: [16, 6, -4],
          leftUpperArm: [24, -18, -14], leftForeArm: [-68, 0, 0],
          rightUpperArm: [26, 18, 14], rightForeArm: [-72, 0, 0],
        },
      };
      return buildCyclePreset(fullBodyBones, leftStep, [rightStep, leftStep], Math.max(2.0, seconds), 0.65);
    },
  },
  {
    id: "applaud",
    name: "鼓掌",
    aliases: ["鼓掌", "拍手", "喝彩", "掌声", "叫好", "赞许鼓掌", "applaud", "clap"],
    seconds: 2.6,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "leftUpperArm", "leftForeArm", "leftHand", "rightUpperArm", "rightForeArm", "rightHand"];
      const together: MotionFrame = {
        time: 0.3,
        rotations: {
          ...uprightTorso,
          chest: [-2, 0, 0], head: [6, 0, 0],
          leftUpperArm: [-44, 24, -22], leftForeArm: [-92, 0, 0], leftHand: [0, 0, -10],
          rightUpperArm: [-44, -24, 22], rightForeArm: [-92, 0, 0], rightHand: [0, 0, 10],
        },
      };
      const apart: MotionFrame = {
        time: 0,
        rotations: {
          ...together.rotations,
          head: [0, 0, 0],
          leftUpperArm: [-40, 10, -4], leftForeArm: [-84, 0, 0],
          rightUpperArm: [-40, -10, 4], rightForeArm: [-84, 0, 0],
        },
      };
      return buildCyclePreset(bones, together, [apart, together], Math.max(1.3, seconds), 0.22);
    },
  },
  {
    id: "facepalm",
    name: "捂脸崩溃",
    aliases: ["捂脸崩溃", "单手捂脸", "掩面叹息", "崩溃捂脸", "无语捂脸", "facepalm"],
    seconds: 2.6,
    hold: true,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "neck", "head", "rightUpperArm", "rightForeArm", "rightHand", "leftUpperArm", "leftForeArm"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.42,
          rotations: {
            spine: [6, 0, 0], chest: [8, 0, 0], neck: [8, 0, 0], head: [16, -8, -6],
            rightUpperArm: [-92, -16, 46], rightForeArm: [-126, 0, 0], rightHand: [-14, 0, 0],
            leftUpperArm: [8, 0, 12], leftForeArm: [-28, 0, 0],
          },
        },
        {
          time: 0.9,
          rotations: {
            spine: [8, 0, 0], chest: [10, 0, 0], neck: [10, 0, 0], head: [20, 8, 5],
            rightUpperArm: [-92, -16, 46], rightForeArm: [-126, 0, 0], rightHand: [-14, 0, 0],
            leftUpperArm: [8, 0, 12], leftForeArm: [-28, 0, 0],
          },
        },
      ], Math.max(1.5, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "listenNod",
    name: "倾听点头",
    aliases: ["倾听点头", "认真倾听", "点头赞同", "倾听回应", "侧耳倾听", "倾听", "listenNod", "listen"],
    seconds: 2.8,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "neck", "head", "leftUpperArm", "leftForeArm", "rightUpperArm", "rightForeArm"];
      const attentive: MotionFrame = {
        time: 0.35,
        rotations: {
          spine: [5, 4, 0], chest: [4, 6, 0], neck: [4, -4, 4], head: [4, -4, 6],
          leftUpperArm: [-12, 8, -4], leftForeArm: [-38, 0, 0],
          rightUpperArm: [-12, -8, 4], rightForeArm: [-38, 0, 0],
        },
      };
      const nodDown: MotionFrame = {
        time: 0,
        rotations: {
          ...attentive.rotations,
          neck: [10, -4, 4], head: [18, -4, 6],
        },
      };
      return buildCyclePreset(bones, attentive, [nodDown, attentive], Math.max(1.4, seconds), 0.38);
    },
  },
  {
    id: "fleeSprint",
    name: "拔腿逃跑",
    aliases: ["拔腿逃跑", "落荒而逃", "夺路狂奔", "惊慌逃跑", "撒腿就跑", "逃窜", "fleeSprint", "panicRun"],
    seconds: 2.0,
    build: seconds => {
      const strideA: MotionFrame = {
        time: 0.22,
        hipsOffset: [0, -0.09, 0.04],
        rotations: {
          ...stanceLegs(0.09, 0.28, -0.26, 0.14, 0.04),
          hips: [8, -14, 0], spine: [18, 10, 0], chest: [16, 16, 0], head: [-20, -10, 0],
          leftUpperArm: [54, 0, 10], leftForeArm: [-102, 0, 0],
          rightUpperArm: [-62, 0, -10], rightForeArm: [-106, 0, 0],
        },
      };
      const strideB: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.09, 0.04],
        rotations: {
          ...stanceLegs(0.09, -0.26, 0.28, 0.04, 0.14),
          hips: [8, 14, 0], spine: [18, -10, 0], chest: [16, -16, 0], head: [-20, 10, 0],
          leftUpperArm: [-62, 0, 10], leftForeArm: [-106, 0, 0],
          rightUpperArm: [54, 0, -10], rightForeArm: [-102, 0, 0],
        },
      };
      return buildCyclePreset(fullBodyBones, strideA, [strideB, strideA], Math.max(1.2, seconds), 0.26, true);
    },
  },
  {
    id: "crouchSneak",
    name: "蹲伏潜行",
    aliases: ["蹲伏潜行", "潜行", "猫腰潜行", "潜伏", "蹑手蹑脚", "蹲行", "猫腰", "crouchSneak", "sneak"],
    seconds: 3.0,
    build: seconds => {
      const restFrame: MotionFrame = { time: 0, hipsOffset: [0, 0, 0], rotations: zeroBones(fullBodyBones) };
      const halfCrouch: MotionFrame = {
        time: 0.22,
        hipsOffset: [0, -0.09, 0],
        rotations: {
          ...stanceLegs(0.09, 0.06, -0.06, 0.015, 0.015),
          hips: [5, 0, 0], spine: [12, 0, 0], chest: [10, 0, 0], neck: [-8, 0, 0], head: [-10, 0, 0],
          leftUpperArm: [-14, 8, 12], leftForeArm: [-46, 0, 0],
          rightUpperArm: [-14, -8, -12], rightForeArm: [-46, 0, 0],
        },
      };
      const stepLeft: MotionFrame = {
        time: 0.48,
        hipsOffset: [0, -0.2, 0],
        rotations: {
          ...stanceLegs(0.2, 0.14, -0.14, 0.045, 0.018),
          hips: [10, 6, 0], spine: [20, 6, 0], chest: [16, 8, 0], neck: [-14, 0, 0], head: [-18, -8, 0],
          leftUpperArm: [-24, 12, 16], leftForeArm: [-88, 0, 0],
          rightUpperArm: [12, -10, -16], rightForeArm: [-82, 0, 0],
        },
      };
      const stepRight: MotionFrame = {
        time: 0,
        hipsOffset: [0, -0.2, 0],
        rotations: {
          ...stanceLegs(0.2, -0.14, 0.14, 0.018, 0.045),
          hips: [10, -6, 0], spine: [20, -6, 0], chest: [16, -8, 0], neck: [-14, 0, 0], head: [-18, 8, 0],
          leftUpperArm: [12, 10, 16], leftForeArm: [-82, 0, 0],
          rightUpperArm: [-24, -12, -16], rightForeArm: [-88, 0, 0],
        },
      };
      const keyframes: MotionFrame[] = [restFrame, halfCrouch, stepLeft];
      let cursor = 0.48;
      const end = Math.max(1.8, seconds) - 0.46;
      const cycle = [stepRight, stepLeft];
      for (let index = 0; cursor + 0.58 <= end - 0.04 && keyframes.length < 27; index++) {
        cursor += 0.58;
        keyframes.push({ ...cycle[index % cycle.length]!, time: roundTime(cursor) });
      }
      keyframes.push({ ...halfCrouch, time: roundTime(cursor + 0.24) });
      keyframes.push({ ...restFrame, time: roundTime(cursor + 0.46) });
      return { keyframes: keyframes as SkeletalMotion["keyframes"], loop: true };
    },
  },
  {
    id: "chinThink",
    name: "托腮思考",
    aliases: ["托腮思考", "托腮", "摸下巴", "沉思", "思考", "思索", "托下巴", "chinThink", "think"],
    seconds: 3.2,
    hold: true,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "neck", "head", "leftUpperArm", "leftForeArm", "rightUpperArm", "rightForeArm", "rightHand"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.5,
          rotations: {
            spine: [4, -4, 0], chest: [4, -4, 2], neck: [4, 6, 4], head: [10, 8, 8],
            leftUpperArm: [-32, 26, -34], leftForeArm: [-96, 0, 0],
            rightUpperArm: [-72, -16, 42], rightForeArm: [-122, 0, 0], rightHand: [-16, 0, 0],
          },
        },
      ], Math.max(1.6, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
  {
    id: "openArms",
    name: "双臂展开",
    aliases: ["双臂展开", "张开双臂", "展开双臂", "欢迎", "拥抱天空", "敞开怀抱", "振臂高呼", "openArms", "spreadArms"],
    seconds: 2.6,
    hold: true,
    build: seconds => {
      const bones: BoneName[] = ["spine", "chest", "head", "leftClavicle", "rightClavicle", "leftUpperArm", "rightUpperArm", "leftForeArm", "rightForeArm", "leftHand", "rightHand"];
      return buildHoldPreset([
        { time: 0, rotations: zeroBones(bones) },
        {
          time: 0.52,
          rotations: {
            spine: [-8, 0, 0], chest: [-10, 0, 0], head: [-14, 0, 0],
            leftClavicle: [0, 0, 12], rightClavicle: [0, 0, -12],
            leftUpperArm: [-20, -24, 96], rightUpperArm: [-20, 24, -96],
            leftForeArm: [-18, 0, 0], rightForeArm: [-18, 0, 0],
            leftHand: [10, 0, 14], rightHand: [10, 0, -14],
          },
        },
      ], Math.max(1.5, seconds), { time: 0, rotations: zeroBones(bones) });
    },
  },
];
