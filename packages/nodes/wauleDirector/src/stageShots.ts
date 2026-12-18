import { Euler, Quaternion, Vector3 } from "three";
import {
  applyTakeAngle,
  applyTakeMove,
  applyTakeMovePreset,
  applyTakeSize,
  cameraAngleKinds,
  cameraMoveKinds,
  cameraMovePresets,
  cameraTrackSchema,
  focalLimits,
  getShotKeyValues,
  getTakeHeight,
  getTopShotFront,
  maxFilmSeconds,
  minShotSeconds,
  reframeCameraTake,
  sampleCameraTake,
  setCameraTakePath,
  shotSizeKinds,
  updateCameraTake,
  type CameraComposition,
  type CameraEasing,
  type CameraFraming,
  type CameraMovePreset,
  type CameraShakeStyle,
  type CameraShot,
  type CameraTake,
  type CameraTracking,
  type FilmFormat,
  type SceneCamera,
  type ShotKey,
} from "./cameraDocument";
import {
  resolveCollisionFreeCameraPath,
  stabilizeCameraSight,
  type CameraInsideProbe,
  type CameraSightProbe,
  type CameraVec3,
} from "./cameraKinematics";
import { getPerformanceClipDuration, getPerformanceClips, getPerformanceClipSourceTime, type PerformanceClip } from "./performanceClips";
import { getPerformanceTracks } from "./performanceDocument";
import type { SceneDocument, SceneObject } from "./sceneDocument";
import { isStageActor, resolveStageRef, stageLabels } from "./stageDirector";
import { footprintOf, sightProbeFor, type StageGeometry } from "./stageSeats";

/*
 * ACT: 导演工具·摆镜头（给弱模型用）：模型只说“拍谁、景别、角度、哪一侧、运镜”，机位坐标、焦段、跟踪点由这里算；
 * 景别/角度/运镜和界面取景窗、worldCameras.moves 同一套算法。改镜头按成片镜号（和时间轴成片行、镜头表同一套编号）。
 */

type P = { x: number; z: number };
const round = (value: number) => Math.round(value * 1000) / 1000;
const r2 = (value: number) => Math.round(value * 100) / 100;
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.z - b.z);
const norm = (x: number, z: number): P => { const length = Math.hypot(x, z) || 1; return { x: x / length, z: z / length }; };
const yawOf = (dir: P) => Math.atan2(dir.x, dir.z) * 180 / Math.PI;
const dirOf = (yaw: number): P => ({ x: Math.sin(yaw * Math.PI / 180), z: Math.cos(yaw * Math.PI / 180) });

export type ProgramRow = { number: number; start: number; end: number; cameraId: string; shotId?: string; note?: string; crossesAxis?: boolean };
type SizeKind = (typeof shotSizeKinds)[number];
type AngleKind = (typeof cameraAngleKinds)[number];
type MoveKind = (typeof cameraMoveKinds)[number];
type StageMoveKind = MoveKind | CameraMovePreset | "follow" | "handheld" | "handheldBreath" | "handheldWalk" | "handheldImpact";
const movePresetSet = new Set<string>(cameraMovePresets);
const sizeWords: [RegExp, SizeKind, string][] = [[/大全|远景|大远|extreme/i, "extremeWide", "大全景"], [/全景|全身|wide|long/i, "wide", "全景"], [/特写|大特|close ?up/i, "closeUp", "特写"], [/近景|中近|close/i, "close", "近景"], [/中景|半身|medium|mid/i, "medium", "中景"]];
const angleWords: [RegExp, AngleKind][] = [[/顶拍|鸟瞰|上帝|正上方|overhead|top/i, "overhead"], [/俯/i, "high"], [/仰/i, "low"], [/荷兰|倾斜|斜|dutch/i, "dutch"], [/平视|平拍|eye/i, "eye"]];
// 电影运镜原语优先于泛化单字匹配，避免“慢推”“拉远揭示”“希区柯克变焦”“甩镜”“斯坦尼康跟拍”被基础词提前吞掉。
const moveWords: [RegExp, StageMoveKind][] = [
  [/希区柯克|眩晕变焦|滑动变焦|推拉变焦|dolly ?zoom|vertigo/i, "dollyZoom"],
  [/斯坦尼康|稳定器跟拍|平滑跟拍|steadicam(?: ?follow)?/i, "steadicamFollow"],
  [/左甩镜?|向左甩|甩镜左|whip ?pan ?left/i, "whipPanLeft"],
  [/右甩镜?|向右甩|甩镜|急摇|whip ?pan(?: ?right)?/i, "whipPanRight"],
  [/拉远揭示|拉远展露|后拉揭示|拉揭示|pull ?reveal|reveal/i, "pullReveal"],
  [/慢推|缓推|渐推|电影推|push ?in|slow ?push/i, "pushIn"],
  [/过肩三分|过肩构图|over ?shoulder/i, "overShoulder"],
  [/左弧线|弧线左环绕|大环绕左|arc ?orbit ?left/i, "arcOrbitLeft"],
  [/右弧线|弧线环绕|大环绕|arc ?orbit(?: ?right)?/i, "arcOrbitRight"],
  [/摇臂升|大摇臂升|摇臂上升|升起揭示|crane ?up/i, "craneUp"],
  [/摇臂降|大摇臂降|摇臂下降|crane ?down/i, "craneDown"],
  [/冲击手持|冲击震动|震动|爆炸晃|handheld ?impact|impact ?shake/i, "handheldImpact"],
  [/步行手持|走拍手持|肩扛走拍|handheld ?walk/i, "handheldWalk"],
  [/呼吸手持|呼吸微晃|微晃|handheld ?breath/i, "handheldBreath"],
  [/跟拍|跟着|跟随|跟|follow/i, "follow"],
  [/手持|晃|handheld/i, "handheld"],
  [/变焦|zoom/i, "zoomIn"],
  [/左环绕|环绕左|orbit ?left/i, "orbitLeft"],
  [/右环绕|环绕|绕|orbit/i, "orbitRight"],
  [/左摇|向左摇|pan ?left/i, "panLeft"],
  [/右摇|摇|pan/i, "panRight"],
  [/左移|向左移|truck ?left/i, "truckLeft"],
  [/右移|横移|移|truck/i, "truckRight"],
  [/升|上升|拉高/i, "craneUp"],
  [/降|下降/i, "craneDown"],
  [/拉|后退|pull/i, "pull"],
  [/推|靠近|push/i, "push"],
  [/固定|不动|static|clear/i, "clear"],
];
export function parseShotSize(text?: string) { return text ? sizeWords.find(([pattern]) => pattern.test(text)) : undefined; }
export function parseShotAngle(text?: string) { return text ? angleWords.find(([pattern]) => pattern.test(text))?.[1] : undefined; }
export function parseShotMove(text?: string) { return text ? moveWords.find(([pattern]) => pattern.test(text))?.[1] : undefined; }
export function parseFilmFormat(text?: string): FilmFormat | undefined {
  if (!text) return undefined;
  if (/竖|9[:：]16|抖音|短剧|手机|vertical|portrait/i.test(text)) return "9:16";
  if (/宽银幕|2\.39|2\.35|电影|cinema|scope/i.test(text)) return "2.39:1";
  if (/1\.85|遮幅/i.test(text)) return "1.85:1";
  if (/4[:：]3/i.test(text)) return "4:3";
  if (/横|16[:：]9|landscape/i.test(text)) return "16:9";
  return undefined;
}
export function parsePace(value?: number | string) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0.4, Math.min(2.5, value));
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (/快|急|紧张|打斗|追/.test(value)) return 0.6;
  if (/慢|舒缓|抒情|文戏/.test(value)) return 1.6;
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0.4, Math.min(2.5, number)) : 1;
}

// 稀疏关键帧未写的分量继承上一帧，与直接控制的播放规则一致。
function transformFrames(clip: Extract<PerformanceClip, { kind: "transform" }>) {
  let position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1];
  return clip.keyframes.map(frame => {
    position = frame.position ?? position;
    rotation = frame.rotation ?? rotation;
    scale = frame.scale ?? scale;
    return { time: frame.time, position, rotation, scale };
  });
}

/** 某人在成片某一刻大概站在哪、朝哪（按轨道片段估算，不跑导航）。 */
export function stagePoseAt(document: SceneDocument, objectId: string, time: number): { at: P; y: number; facing: P; moving: boolean } | undefined {
  const object = document.objects.find(item => item.id === objectId);
  if (!object) return undefined;
  const front = footprintOf(object.asset)?.front ?? { x: 0, z: 1 };
  const yaw0 = object.rotation.y + yawOf(front);
  let at: P = { x: object.position.x, z: object.position.z }, y = object.position.y, facing = dirOf(yaw0), moving = false;
  const track = getPerformanceTracks(document.life, document.objects, document.objectGroups).find(item => item.objectId === objectId && item.enabled !== false);
  if (!track) return { at, y, facing, moving };
  for (const clip of getPerformanceClips(track, object).filter(clip => clip.enabled !== false).sort((a, b) => a.start - b.start)) {
    if (clip.start > time) break;
    const local = getPerformanceClipSourceTime(clip, time - clip.start);
    const playing = time < clip.start + getPerformanceClipDuration(clip);
    if (clip.kind === "move" && clip.points.length >= 2) {
      const progress = local / clip.sourceDuration;
      const points = clip.points.map(point => ({ x: point[0], z: point[2] }));
      const lengths = points.map((point, index) => index ? dist(points[index - 1]!, point) : 0);
      let travel = progress * (lengths.reduce((sum, value) => sum + value, 0) || 1);
      for (let index = 1; index < points.length; index++) {
        if (travel <= lengths[index]! || index === points.length - 1) {
          const t = lengths[index]! ? Math.min(1, travel / lengths[index]!) : 1;
          at = { x: points[index - 1]!.x + (points[index]!.x - points[index - 1]!.x) * t, z: points[index - 1]!.z + (points[index]!.z - points[index - 1]!.z) * t };
          y = clip.points[index - 1]![1] + (clip.points[index]![1] - clip.points[index - 1]![1]) * t;
          if (lengths[index]) facing = norm(points[index]!.x - points[index - 1]!.x, points[index]!.z - points[index - 1]!.z);
          break;
        }
        travel -= lengths[index]!;
      }
      moving = playing;
    } else if (clip.kind === "transform") {
      const frames = transformFrames(clip);
      let index = 1;
      while (index < frames.length - 1 && frames[index]!.time < local) index++;
      const before = frames[index - 1]!, after = frames[index]!;
      const alpha = Math.max(0, Math.min(1, (local - before.time) / Math.max(0.001, after.time - before.time)));
      const pick = (axis: number) => before.position[axis]! + (after.position[axis]! - before.position[axis]!) * alpha;
      const lx = pick(0) * object.scale.x, lz = pick(2) * object.scale.z;
      y = object.position.y + pick(1) * object.scale.y;
      const turn = object.rotation.y * Math.PI / 180;
      at = { x: object.position.x + lx * Math.cos(turn) + lz * Math.sin(turn), z: object.position.z - lx * Math.sin(turn) + lz * Math.cos(turn) };
      const delta = after.rotation[1]! - before.rotation[1]!;
      facing = dirOf(yaw0 + before.rotation[1]! + (delta - 360 * Math.round(delta / 360)) * alpha);
      moving = playing && local < after.time && before.position.some((value, axis) => value !== after.position[axis]);
    }
  }
  return { at, y, facing, moving };
}

/** 关键帧旋转（XYZ欧拉角，度）让身体竖轴偏离竖直多少度。 */
function tiltOf(rotation: readonly number[] | undefined) {
  if (!rotation) return 0;
  const radians = Math.PI / 180;
  const up = new Vector3(0, 1, 0).applyQuaternion(new Quaternion().setFromEuler(new Euler((rotation[0] ?? 0) * radians, (rotation[1] ?? 0) * radians, (rotation[2] ?? 0) * radians, "XYZ")));
  return Math.acos(Math.max(-1, Math.min(1, up.y))) / radians;
}
export type PerformanceBeats = {
  talks: { objectId: string; start: number; end: number; text: string; target?: string }[];
  moves: { objectId: string; start: number; end: number }[];
  acts: { objectId: string; start: number; end: number; label: string }[];
  end: number;
};
function isTemplateAmbientTrack(track: { id: string; name?: string }) {
  return track.name === "路人" || track.name === "群演挪步" || /(?:Walk|Mill|Drive)\d+$/.test(track.id);
}
/** 演绎里真实发生的走动、动作和旧项目的交谈片段（按轨道片段的实际时间），一键分镜按它切镜。 */
export function performanceBeats(document: SceneDocument): PerformanceBeats {
  const beats: PerformanceBeats = { talks: [], moves: [], acts: [], end: 0 };
  const visible = new Map(document.objects.filter(object => object.visible).map(object => [object.id, object]));
  const enabledTracks = getPerformanceTracks(document.life, document.objects, document.objectGroups).filter(track => track.enabled !== false && visible.has(track.objectId));
  // 群演不抢主角的切镜节拍，但仍参与整场表演计时。
  const hasFeatured = enabledTracks.some(track => !isTemplateAmbientTrack(track));
  for (const track of enabledTracks) {
    const object = visible.get(track.objectId);
    if (!object) continue;
    const actor = isStageActor(object) && (!hasFeatured || !isTemplateAmbientTrack(track));
    for (const clip of getPerformanceClips(track, object).filter(item => item.enabled !== false).sort((a, b) => a.start - b.start)) {
      if (clip.start >= maxFilmSeconds) continue;
      const start = clip.start, end = Math.min(maxFilmSeconds, clip.start + getPerformanceClipDuration(clip));
      if (end <= start + 1e-6) continue;
      beats.end = Math.max(beats.end, end);
      if (!actor) continue;
      if (clip.kind === "move") beats.moves.push({ objectId: object.id, start, end });
      else if (clip.kind === "transform") {
        // 直接控制的人（坐着、胶囊人）：从关键帧里认出哪几段在走（位置在变）、哪几段在做动作（只转身、倾斜、压扁）。
        const frames = transformFrames(clip);
        for (let index = 1; index < frames.length; index++) {
          const before = frames[index - 1]!, after = frames[index]!;
          const from = Math.max(start, start + (before.time - clip.sourceIn) / clip.rate);
          const to = Math.min(end, start + (after.time - clip.sourceIn) / clip.rate);
          if (from >= maxFilmSeconds || to <= from) continue;
          const moved = Math.hypot((after.position?.[0] ?? 0) - (before.position?.[0] ?? 0), (after.position?.[2] ?? 0) - (before.position?.[2] ?? 0)) > 0.05;
          // 只算身体姿态的变化（倾斜、压扁、抬高：坐下、倒地、手势一倾）；只是转身不算动作。
          const changed = Math.abs(tiltOf(after.rotation) - tiltOf(before.rotation)) > 5 || JSON.stringify(after.scale ?? [1, 1, 1]) !== JSON.stringify(before.scale ?? [1, 1, 1]) || Math.abs((after.position?.[1] ?? 0) - (before.position?.[1] ?? 0)) > 0.05;
          if (moved) {
            const last = beats.moves.findLast(item => item.objectId === object.id);
            if (last && Math.abs(last.end - from) < 0.05) last.end = to; else beats.moves.push({ objectId: object.id, start: from, end: to });
          } else if (changed) {
            const last = beats.acts.findLast(item => item.objectId === object.id);
            if (last && Math.abs(last.end - from) < 0.05) last.end = to; else beats.acts.push({ objectId: object.id, start: from, end: to, label: "动作" });
          }
        }
      }
      else if (clip.kind === "pose") {
        const name = clip.name ?? "";
        if (/^说[：:]|^(?:说话|交谈)$/.test(name)) {
          const text = name.replace(/^说[：:]/, "").replace(/^(?:说话|交谈)$/, "");
          const last = beats.talks.findLast(item => item.objectId === object.id);
          if (last && last.text === text && last.target === clip.target && Math.abs(last.end - start) < 0.05) last.end = end;
          else beats.talks.push({ objectId: object.id, start, end, text, ...(clip.target ? { target: clip.target } : {}) });
        } else if (!/^(站着|坐着|看着|跪着|躺着|蹲着|停住|待机|转向|转身)$/.test(name)) beats.acts.push({ objectId: object.id, start, end, label: name });
      }
    }
  }
  beats.talks.sort((a, b) => a.start - b.start);
  beats.moves.sort((a, b) => a.start - b.start);
  beats.acts.sort((a, b) => a.start - b.start);
  beats.end = Math.min(maxFilmSeconds, round(beats.end));
  return beats;
}

/**
 * ACT: 跟着表演一键分镜：按演绎里交谈动作真实开始、结束的时刻切到说话的人（有对象就过肩），交谈动作之间有人走动就跟拍走动的人，
 * 开场大全景交代、结尾大全景升起收尾，从0秒一直排到演绎结束，中间不留黑场。指定 targetSeconds 时严格对齐目标秒数，全局上限 60 秒。
 */
export function planPerformanceCoverage(document: SceneDocument, options: { who?: readonly string[]; pace?: number; targetSeconds?: number } = {}) {
  const labels = stageLabels(document);
  const beats = performanceBeats(document);
  const pace = options.pace ?? 1;
  const focus = options.who?.length ? new Set(options.who) : undefined;
  if (focus) {
    const selected = (beat: { objectId: string }) => focus.has(beat.objectId);
    beats.moves = beats.moves.filter(selected);
    beats.acts = beats.acts.filter(selected);
    beats.talks = beats.talks.filter(selected);
  }
  // 选拍谁只影响取景，不把全片裁到这个人的最后一个动作。
  const end = options.targetSeconds && options.targetSeconds > 0
    ? Math.min(maxFilmSeconds, Math.max(1, round(options.targetSeconds)))
    : beats.end ? Math.max(2, beats.end) : 0;
  const name = (id: string) => labels.get(id) ?? document.objects.find(object => object.id === id)?.name ?? "";
  const actors = focus ? document.objects.filter(item => item.visible && focus.has(item.id)).map(item => item.id) : [...new Set([...beats.talks, ...beats.moves, ...beats.acts].map(beat => beat.objectId))];
  const poseOf = (id: string, time: number) => stagePoseAt(document, id, time)?.at;
  // 群像机位拍站在人群中间的那个人（大全景、全景跟着他取景，整群都在画里）。
  const centerActor = (time: number, among: readonly string[] = actors) => {
    const spots = among.flatMap(id => { const at = poseOf(id, time); return at ? [{ id, at }] : []; });
    if (!spots.length) return undefined;
    const cx = spots.reduce((sum, spot) => sum + spot.at.x, 0) / spots.length, cz = spots.reduce((sum, spot) => sum + spot.at.z, 0) / spots.length;
    return spots.sort((a, b) => dist(a.at, { x: cx, z: cz }) - dist(b.at, { x: cx, z: cz }))[0]!.id;
  };
  const nearest = (id: string, time: number, within: number) => {
    const at = poseOf(id, time);
    if (!at) return undefined;
    return actors.filter(other => other !== id).map(other => ({ other, d: dist(poseOf(other, time) ?? { x: 1e9, z: 1e9 }, at) })).filter(entry => entry.d <= within).sort((a, b) => a.d - b.d)[0]?.other;
  };
  const inputs: (StageShotInput & { start: number; seconds: number })[] = [];
  const push = (input: StageShotInput & { start: number; seconds: number }) => {
    const last = inputs.at(-1);
    // 太短的碎镜头并进上一镜；和上一镜同一个人同景别的跟拍接着拍，不切出一个跳切。
    if (input.seconds < 1 && last) { last.seconds = round(last.seconds + input.seconds); return; }
    // 同一个人连着走的跟拍接着拍（不切出跳切），但一镜不超过14秒；其他镜头不合并，免得一个全景挂一两分钟。
    if (last && input.move === "跟拍" && last.move === "跟拍" && last.who === input.who && last.size === input.size && last.seconds + input.seconds <= 14 * pace && Math.abs(last.start + last.seconds - input.start) < 0.05) { last.seconds = round(last.seconds + input.seconds); return; }
    inputs.push({ ...input, start: round(input.start), seconds: round(input.seconds) });
  };
  // 没有交谈动作的一段：有人走动就跟拍（一个人中景跟、几个人全景跟），有人做动作就拍他；都没有（站着等、听）就在
  // 群像全景、人群里的中景、近景之间轮换，每镜不超过7秒。
  // 没交谈动作时每镜几秒：长戏7秒左右，十几秒的短戏缩到2.5秒，关键动作（坐上凳子、开枪、倒地）各自有一镜。
  const piece = Math.max(2.5, Math.min(7, end / 5)) * pace;
  // 没有交谈动作的一段：先按动作切——谁在做动作（坐上凳子、举手、开枪、倒地、拾取）就给谁一镜；动作之间有人走就跟拍他，没人动就在全景和人群里的中景、近景之间轮换。
  const quiet = (from: number, to: number) => {
    let time = from, turn = 0;
    while (to - time > 0.05) {
      let stop = Math.min(to, time + piece);
      if (to - stop < 2.5) stop = to;
      const overlap = (beat: { start: number; end: number }) => Math.min(stop, beat.end) - Math.max(time, beat.start);
      const moverIds = [...new Set(beats.moves.filter(beat => overlap(beat) > 0.3).sort((a, b) => overlap(b) - overlap(a)).map(beat => beat.objectId))];
      if (moverIds.length) {
        const who = moverIds.length === 1 ? moverIds[0]! : centerActor(time, moverIds)!;
        push({ who: name(who), size: moverIds.length > 1 || turn % 2 === 1 ? "全景" : "中景", move: "跟拍", start: time, seconds: stop - time });
      } else {
        const center = centerActor(time);
        const at = center ? poseOf(center, time) : undefined;
        const group = at ? actors.filter(id => dist(poseOf(id, time) ?? { x: 1e9, z: 1e9 }, at) < 6) : [];
        const pickId = group.length ? group[turn % group.length]! : center;
        const kind = turn % 3;
        if (kind === 0 || !pickId) push({ ...(center ? { who: name(center) } : {}), size: "全景", start: time, seconds: stop - time });
        else push({ who: name(pickId), size: kind === 1 ? "中景" : "近景", start: time, seconds: stop - time });
      }
      time = stop; turn++;
    }
  };
  const fill = (from: number, to: number) => {
    // 同一个人挨着的几个动作（举手接开枪）合成一段。
    const acts: { objectId: string; start: number; end: number }[] = [];
    for (const beat of beats.acts.filter(item => item.end > from + 0.2 && item.start < to - 0.2).sort((a, b) => a.start - b.start)) {
      const same = acts.findLast(item => item.objectId === beat.objectId);
      if (same && beat.start - same.end < 0.8) same.end = Math.max(same.end, beat.end); else acts.push({ objectId: beat.objectId, start: beat.start, end: beat.end });
    }
    acts.sort((a, b) => a.start - b.start);
    let time = from;
    for (const [index, act] of acts.entries()) {
      if (act.end <= time + 0.2) continue;
      const begin = Math.max(time, act.start);
      if (begin - time >= 1) quiet(time, begin);
      const shotStart = begin - time < 1 ? time : begin;
      // 下一个别人的动作一开始就切过去；这一镜至少1秒。最后一个动作一直拍到结尾（停在结果上）。
      const next = acts.slice(index + 1).find(other => other.objectId !== act.objectId && other.end > shotStart + 1);
      const stop = Math.min(to, next ? Math.max(shotStart + 1, next.start) : to);
      if (stop - shotStart < 0.3) continue;
      push({ who: name(act.objectId), size: "中景", start: shotStart, seconds: stop - shotStart });
      time = stop;
    }
    if (to - time > 0.05) quiet(time, to);
  };
  const talks = beats.talks;
  let cursor = 0;
  const first = talks[0]?.start ?? end;
  if (first >= 1.5 || !talks.length) {
    const opening = Math.min(first >= 1.5 ? Math.min(5 * pace, first) : 3 * pace, end || 3);
    const center = centerActor(0);
    push({ ...(center ? { who: name(center) } : {}), size: "大全景", angle: "俯拍", start: 0, seconds: opening });
    cursor = opening;
  }
  for (const [index, talk] of talks.entries()) {
    const next = talks[index + 1];
    const start = Math.max(cursor, talk.start);
    if (start > end - minShotSeconds + 1e-6) break;
    // 两人抢话（with:true同时说）时切到后开口的人。
    const stop = Math.min(end, talk.end, next && next.start > start ? next.start : talk.end);
    if (stop - start < 0.3) continue;
    if (start > cursor + 0.05) fill(cursor, start);
    const speaker = name(talk.objectId);
    const listenerId = talk.target && talk.target !== talk.objectId && actors.includes(talk.target) ? talk.target : nearest(talk.objectId, start, 5);
    const listener = listenerId ? name(listenerId) : undefined;
    const length = stop - start;
    if (length <= 9 * pace || !listener) push({ who: speaker, size: length < 2.5 ? "中景" : "近景", ...(listener ? { side: `过肩:${listener}` } : {}), start, seconds: length });
    else {
      // 长交谈动作：说话的人过肩近景 → 听的人反应 → 说话的人中景，不一个机位拍十几秒。
      const a = round(length * 0.55), b = Math.min(2.5, round(length * 0.2));
      push({ who: speaker, size: "近景", side: `过肩:${listener}`, start, seconds: a });
      push({ who: listener, size: "近景", side: `过肩:${speaker}`, start: start + a, seconds: b });
      push({ who: speaker, size: "中景", start: start + a + b, seconds: length - a - b });
    }
    cursor = stop;
  }
  if (end - cursor > 0.05) {
    // 最后6秒里还有动作、交谈动作（开枪、倒地这种高潮）就不加大全景收尾，最后一镜拍到结果。
    const climax = [...beats.acts, ...beats.talks].some(beat => beat.end > end - 6);
    const closing = end - cursor >= 6 && !climax ? 2.5 * pace : 0;
    fill(cursor, end - closing);
    if (closing) { const center = centerActor(end - closing); push({ ...(center ? { who: name(center) } : {}), size: "大全景", angle: "俯拍", move: "升", start: end - closing, seconds: closing }); }
  }
  const bounded = inputs.flatMap(input => {
    if (input.start > end - minShotSeconds + 1e-6) return [];
    const seconds = round(Math.min(input.seconds, end - input.start));
    return seconds >= minShotSeconds ? [{ ...input, seconds }] : [];
  });
  if (bounded.length && end > 0) {
    const last = bounded.at(-1)!;
    const gap = round(end - (last.start + last.seconds));
    if (gap > 0 && gap < 0.35) last.seconds = round(end - last.start);
  }
  return { inputs: bounded, end };
}

/** 不同机位的镜头段首尾只差零点几秒的重叠（取整、手动改时长留下的）：前一段收到后一段开头，成片里不再冒出0.1秒的碎镜头、镜号重复的一行。 */
export function tidyShotOverlaps(cameras: readonly SceneCamera[]) {
  const all = cameras.filter(camera => camera.enabled !== false).flatMap(camera => (camera.shots ?? []).filter(shot => !shot.recording?.length).map(shot => ({ cameraId: camera.id, shot })));
  // 镜头段 ID 仅在同一台机位内唯一。
  const trims = new Map<CameraShot, number>();
  for (const a of all) for (const b of all) {
    if (a.cameraId === b.cameraId || a.shot.start >= b.shot.start || a.shot.end <= b.shot.start) continue;
    const overlap = a.shot.end - b.shot.start;
    if (overlap > 0.3 + 1e-6 || b.shot.start - a.shot.start < 0.2 || a.shot.end > b.shot.end) continue;
    trims.set(a.shot, Math.min(trims.get(a.shot) ?? Infinity, b.shot.start));
  }
  if (!trims.size) return [...cameras];
  return cameras.map(camera => camera.enabled === false ? camera : ({ ...camera, shots: camera.shots?.map(shot => trims.has(shot) ? { ...shot, end: round(trims.get(shot)!) } : shot) }));
}

/** 机位看得见注视点：沿视线打三维射线，中间没有布景、墙、家具挡着（机位钻进墙里也会被挡）。 */
export function cameraClear(sight: (aim: { x: number; y: number; z: number }, camera: { x: number; y: number; z: number }) => boolean, aim: { x: number; y: number; z: number }, position: { x: number; y: number; z: number }) {
  return !sight(aim, position);
}
function clearCameraPosition(
  sight: CameraSightProbe,
  aim: CameraVec3,
  position: CameraVec3,
  angles: readonly number[],
  inside?: CameraInsideProbe,
) {
  return stabilizeCameraSight(sight, aim, position, {
    inside,
    clearanceRadius: 0.3,
    minDistance: 0.78,
    minHeight: 0.3,
    candidateAngles: angles,
  }).position;
}

/** 运镜或角度调整后对整段轨迹/机位做连续防穿墙自愈，保证轨迹全程净空平滑无前景遮挡。 */
function guardTakeCollisionFree(
  take: CameraTake,
  aimAt: (progress: number) => CameraVec3,
  sight: CameraSightProbe,
  options: { inside?: CameraInsideProbe; candidateAngles: readonly number[] },
): CameraTake {
  if (take.path && take.path.length >= 2) {
    const resolved = resolveCollisionFreeCameraPath(take.path, aimAt, sight, {
      inside: options.inside,
      clearanceRadius: 0.3,
      minDistance: 0.75,
      minHeight: 0.32,
      candidateAngles: options.candidateAngles,
      maxAnchors: 32,
    });
    if (!resolved.adjusted) return take;
    const updated = setCameraTakePath(take, resolved.path);
    // 希区柯克变焦轨迹经防穿墙调整后同步刷新关键帧焦距，保持文档数据与实时同步焦段一致。
    if (updated.movePreset === "dollyZoom" && updated.path?.length && updated.keys?.length) {
      const startPos = updated.path[0]!;
      const endPos = updated.path[updated.path.length - 1]!;
      const midPos = updated.path[Math.floor(updated.path.length / 2)]!;
      const aim0 = aimAt(0);
      const d0 = Math.max(0.05, Math.hypot(startPos.x - aim0.x, startPos.y - aim0.y, startPos.z - aim0.z));
      const focalFor = (pos: CameraVec3, aim: CameraVec3) => {
        const d = Math.max(0.05, Math.hypot(pos.x - aim.x, pos.y - aim.y, pos.z - aim.z));
        return Math.round(Math.min(focalLimits.max, Math.max(focalLimits.min, updated.frame.focalLength * (d / d0))) * 10) / 10;
      };
      const midFocal = focalFor(midPos, aimAt(0.5));
      const endFocal = focalFor(endPos, aimAt(1));
      return {
        ...updated,
        keys: updated.keys.map(key => key.at >= 0.99 ? { ...key, focal: endFocal } : key.at >= 0.45 && key.at <= 0.55 ? { ...key, focal: midFocal } : key),
      };
    }
    return updated;
  }
  const fixed = stabilizeCameraSight(sight, aimAt(0), take.frame.position, {
    inside: options.inside,
    clearanceRadius: 0.3,
    minDistance: 0.75,
    minHeight: 0.3,
    candidateAngles: options.candidateAngles,
  });
  if (!fixed.adjusted) return take;
  const nextPosition = { x: r2(fixed.position.x), y: r2(Math.max(0.3, fixed.position.y)), z: r2(fixed.position.z) };
  if (Math.hypot(nextPosition.x - take.frame.target.x, nextPosition.y - take.frame.target.y, nextPosition.z - take.frame.target.z) <= 0.05) return take;
  return { ...take, frame: { ...take.frame, position: nextPosition } };
}

function applyParsedStageMove(
  take: CameraTake,
  move: StageMoveKind,
  createId: () => string,
  options: { track?: CameraTracking; sideSign?: number } = {},
): { take: CameraTake; track?: CameraTracking; missingFollowSubject?: boolean } {
  let next = take;
  let track = options.track;
  if (move === "follow") {
    if (track) {
      track = { ...track, mode: "follow", smooth: Math.max(track.smooth ?? 0.4, 0.5) };
      next = {
        ...next,
        damping: next.damping ?? 0.4,
        composition: {
          ...next.composition,
          headroom: next.composition?.headroom ?? 0.16,
          leadRoom: next.composition?.leadRoom ?? 0.55,
        },
      };
      return { take: next, track };
    }
    return { take: next, track, missingFollowSubject: true };
  }
  if (move === "handheld") return { take: { ...next, shake: 0.35, shakeStyle: next.shakeStyle ?? "breath" }, track };
  if (move === "handheldBreath") return { take: { ...next, shake: 0.25, shakeStyle: "breath" }, track };
  if (move === "handheldWalk") return { take: { ...next, shake: 0.32, shakeStyle: "walk" }, track };
  if (move === "handheldImpact") return { take: { ...next, shake: 0.65, shakeStyle: "impact" }, track };
  if (movePresetSet.has(move)) {
    const preset = move as CameraMovePreset;
    next = applyTakeMovePreset(next, preset, createId, { sideSign: options.sideSign });
    if (preset === "steadicamFollow") {
      if (track) track = { ...track, mode: "follow", smooth: Math.max(track.smooth ?? 0.4, 0.55) };
      else return { take: next, track, missingFollowSubject: true };
    }
    return { take: next, track };
  }
  return { take: applyTakeMove(next, move as MoveKind, createId), track };
}

export type StageShotCinematicOptions = {
  composition?: CameraComposition;
  damping?: number;
  shake?: number;
  shakeRate?: number;
  shakeStyle?: CameraShakeStyle;
  easing?: CameraEasing;
  movePreset?: CameraMovePreset;
};

export function applyShotCinematicOverrides(take: CameraTake, options: StageShotCinematicOptions): CameraTake {
  const hasOverride = !!(
    options.composition
    || options.damping !== undefined
    || options.shake !== undefined
    || options.shakeRate !== undefined
    || options.shakeStyle
    || options.easing
  );
  if (!hasOverride) return take;
  return {
    ...take,
    ...(options.composition ? { composition: { ...take.composition, ...options.composition } } : {}),
    ...(options.damping !== undefined ? { damping: options.damping } : {}),
    ...(options.shake !== undefined ? { shake: options.shake } : {}),
    ...(options.shakeRate !== undefined ? { shakeRate: options.shakeRate } : {}),
    ...(options.shakeStyle ? { shakeStyle: options.shakeStyle } : {}),
    ...(options.easing ? { easing: options.easing } : {}),
  };
}

type ShotControls = Pick<CameraTake, "height" | "heightMode" | "style"> & { heightDelta?: number; heightKeys?: { at: number; height: number }[] };
export type StageShotInput = StageShotCinematicOptions & ShotControls & { line?: string; who?: string; size?: string; angle?: string; side?: string; move?: string; seconds?: number; start?: number };
const styleNames = { standard: "标准", handheld: "手持", steadicam: "斯坦尼康" };

/** 只替换机高通道。同一时刻复用原关键点，新时刻按原曲线取焦段和朝向。 */
function setShotHeight(take: CameraTake, { height, heightKeys }: ShotControls, createId: () => string): CameraTake {
  const keys: ShotKey[] = (take.keys ?? []).map(({ height: _height, ...key }) => key);
  for (const point of heightKeys ?? []) {
    const existing = keys.find(key => key.at === point.at);
    if (existing) existing.height = point.height;
    else keys.push({ id: createId(), ...point, ...getShotKeyValues(take, point.at) });
  }
  if (keys.length > 64) throw new Error("合并机高与原有镜头关键点后超过64个，请减少机高点");
  const start = heightKeys?.[0]?.at === 0 ? heightKeys[0].height : height ?? getTakeHeight(take, 0);
  return { ...take, height: start, keys: keys.length ? keys.sort((a, b) => a.at - b.at) : undefined };
}

/** 摆镜、按镜号修改和精确机位工具共用。相对升降不是套升降预设，不能重建原轨迹。 */
export function applyShotControls(take: CameraTake, input: ShotControls, move: StageMoveKind | undefined, createId: () => string, inheritedTrack?: CameraTracking, sideSign?: number): CameraTake {
  const { heightDelta, heightMode, height, heightKeys } = input;
  const absolute = height !== undefined || !!heightKeys?.length;
  const style = input.style ?? (move === "handheld" ? "handheld" : undefined);
  if ((absolute || heightDelta !== undefined) && (move === "craneUp" || move === "craneDown")) move = undefined;
  if (take.recording?.length && (absolute || (move && move !== "handheld"))) throw new Error("手拍镜头已有完整轨迹，不能直接定高、添加机高点或套运镜；可用heightDelta整轨升降或style改风格");
  if (move) {
    if (heightDelta !== undefined && move !== "follow" && move !== "handheld") throw new Error("整轨升降不能同时替换运镜，请单独传heightDelta");
    const applied = applyParsedStageMove(take, move, createId, { track: take.track ?? inheritedTrack, sideSign });
    if (applied.missingFollowSubject && move === "follow") throw new Error("跟拍需要指定拍谁（who）或选择已有跟踪对象的镜头");
    take = applied.track && !take.recording?.length ? { ...applied.take, track: applied.track } : applied.take;
  }
  if (style) take = { ...take, style, ...(style !== "standard" && take.shake === 0 ? { shake: 0.35 } : {}) };
  if (heightMode) take = { ...take, heightMode };
  if (absolute) return setShotHeight(take, input, createId);
  if (heightDelta === undefined || heightDelta === 0) return take;
  const { frame } = take;
  const position = { ...frame.position, y: frame.position.y + heightDelta };
  const target = take.heightMode === "direction" ? { ...frame.target, y: frame.target.y + heightDelta } : frame.target;
  const shifted = reframeCameraTake(take, frame, { ...frame, position, target });
  if (shifted === take) throw new Error("升降后机位与注视点重合，请调整升降量或用heightMode:direction保持朝向");
  return shifted;
}

function controlChanges({ height, heightDelta, heightKeys, heightMode, style }: ShotControls) {
  const changes: string[] = [];
  if (heightKeys?.length) {
    const points = heightKeys.map(key => `${r2(key.at * 100)}%:${round(key.height)}米`);
    if (points.length > 6) points.splice(3, points.length - 5, `…共${heightKeys.length}点…`);
    changes.push(`机高${points.join("→")}`);
  }
  else if (height !== undefined) changes.push(`机高${height}米`);
  if (heightDelta !== undefined) changes.push(`整轨${heightDelta < 0 ? "降低" : "抬高"}${Math.abs(heightDelta)}米`);
  if (heightMode) changes.push(heightMode === "direction" ? "保持朝向" : "保持注视点");
  if (style) changes.push(`${styleNames[style]}摄影`);
  return changes;
}

/** 从生效的取景参数读回场记，不把动态信息追加到用户备注。 */
export function describeShotControls(take: CameraTake, inheritedTrack?: CameraTracking) {
  const recording = take.recording?.length;
  const track = recording ? undefined : take.track ?? inheritedTrack;
  const height = getTakeHeight(take, 0);
  const heightKeys = recording ? [] : take.keys?.flatMap(key => key.height === undefined ? [] : [{ at: key.at, height: key.height }]).sort((a, b) => a.at - b.at);
  if (heightKeys?.length && heightKeys[0]!.at > 0 && take.height !== undefined) heightKeys.unshift({ at: 0, height: take.height });
  const style = take.style ?? (take.shake ? "handheld" : undefined);
  const changes = controlChanges({ height, heightKeys, heightMode: take.heightMode, style });
  if (recording) changes.unshift(`手拍${recording}帧`);
  else if (track?.mode === "follow") changes.unshift("跟拍");
  return changes.join("·");
}

const sizeDistance: Record<SizeKind, number> = { extremeWide: 18, wide: 7, medium: 3.4, close: 2, closeUp: 1.3 };
const sizeSeconds: Record<SizeKind, number> = { extremeWide: 4, wide: 4, medium: 3.5, close: 3, closeUp: 2.5 };
const aimHeight: Record<SizeKind, number> = { extremeWide: 0.5, wide: 0.55, medium: 0.78, close: 0.9, closeUp: 0.93 };

/** 按“拍谁、景别、角度、哪一侧、运镜”摆镜头：同一个人同景别同一侧的镜头放在同一台机位上，按顺序接在 startAt 后面。 */
export function planExplicitShots(document: SceneDocument, shots: readonly StageShotInput[], options: { createId: () => string; startAt: number; view: CameraFraming; geometry?: StageGeometry; prefix?: string; bySubject?: boolean }) {
  const labels = stageLabels(document);
  const cameras: SceneCamera[] = [...(document.cameras ?? [])];
  const prefix = options.prefix ?? "镜头·";
  const created: number[] = [];
  const createdSubject = new Map<number, string | undefined>();
  const notes: string[] = [], done: string[] = [];
  const front = getTopShotFront(cameras) + 1;
  const sight = sightProbeFor(document, options.geometry);
  let cursor = options.startAt;
  const byKey = new Map<string, number>();
  // 180°轴线：这一镜开始时被拍的人和对手（过肩的对手，或离他最近的人）的连线；紧挨着的上一镜机位在哪一侧，新机位（没点名左右、背面的）就站哪一侧。
  // 按这一刻的实际站位算（人走动后初始站位的连线已经不准）。
  const sideOf = (axis: readonly [P, P], p: P) => ((axis[1].x - axis[0].x) * (p.z - axis[0].z) - (axis[1].z - axis[0].z) * (p.x - axis[0].x)) / Math.max(0.01, dist(axis[0], axis[1]));
  const mirror = (axis: readonly [P, P], p: { x: number; y: number; z: number }) => {
    const [a, b] = axis, length = Math.max(0.01, dist(a, b)), ux = (b.x - a.x) / length, uz = (b.z - a.z) / length;
    const along = (p.x - a.x) * ux + (p.z - a.z) * uz, fx = a.x + ux * along, fz = a.z + uz * along;
    return { x: r2(2 * fx - p.x), y: p.y, z: r2(2 * fz - p.z) };
  };
  const previousShot = (time: number) => cameras.filter(camera => camera.enabled !== false).flatMap(camera => (camera.shots ?? []).filter(shot => shot.end <= time + 0.05 && shot.end > time - 1.5)).sort((a, b) => b.end - a.end || (b.front ?? 0) - (a.front ?? 0))[0];
  for (const [index, input] of shots.entries()) {
    const tag = `第${index + 1}个镜头`;
    const subject = input.who ? resolveStageRef(document, input.who, { kind: "actor", labels }) ?? resolveStageRef(document, input.who, { labels }) : undefined;
    if (input.who && !subject) {
      notes.push(`${tag}：场景里没有“${input.who}”，已跳过该镜头`);
      continue;
    }
    const [, size, sizeName] = parseShotSize(input.size) ?? (subject ? sizeWords[4]! : sizeWords[1]!);
    if (input.size && !parseShotSize(input.size)) notes.push(`${tag}：不认识景别“${input.size}”，用${sizeName}（可用：大全景、全景、中景、近景、特写）`);
    const start = Number.isFinite(input.start) ? Math.max(0, input.start!) : cursor;
    if (start > maxFilmSeconds - minShotSeconds + 1e-6) {
      notes.push(`白模预演最长 ${maxFilmSeconds} 秒，${tag}起始时刻已达上限，未添加`);
      continue;
    }
    const seconds = input.seconds && input.seconds >= minShotSeconds ? input.seconds : sizeSeconds[size];
    const rawEnd = round(start + seconds);
    const end = Math.min(maxFilmSeconds, rawEnd);
    if (rawEnd > maxFilmSeconds + 1e-6) notes.push(`白模预演最长 ${maxFilmSeconds} 秒，${tag}已截断至 ${maxFilmSeconds} 秒`);
    if (end - start < minShotSeconds - 1e-6) continue;
    let take: CameraTake;
    let track: CameraTracking | undefined;
    let key = "establish";
    let otsSideSign = 1;
    let isOts = false;
    let subjectHeight = 1.75;
    const side = input.side ?? "";
    const candidateAngles = /肩/.test(side) ? [0, 8, -8] : /[左右背后侧]/.test(side) ? [0, 18, -18, 35, -35] : [0, 20, -20, 42, -42, 65, -65];
    if (!subject) take = { frame: { position: { ...options.view.position }, target: { ...options.view.target }, focalLength: options.view.focalLength } };
    else {
      const pose = stagePoseAt(document, subject.id, start)!;
      const height = (footprintOf(subject.asset)?.height ?? 1.75) * subject.scale.y;
      subjectHeight = height;
      const aim = { x: pose.at.x, y: pose.y + height * aimHeight[size], z: pose.at.z };
      const yaw = yawOf(pose.facing);
      let position: { x: number; y: number; z: number } | undefined;
      let axisPartner: SceneObject | undefined;
      if (/肩/.test(side)) {
        // 过肩：站在对手肩后、偏一点，越过他的肩膀拍主体的脸。
        const name = side.replace(/^过肩[:：]?|^过|的?肩.*$/g, "").trim();
        const named = name ? resolveStageRef(document, name, { kind: "actor", labels, exclude: subject.id }) : undefined;
        const other = named ?? document.objects.filter(item => item.visible && item.id !== subject.id && isStageActor(item)).sort((a, b) => dist(stagePoseAt(document, a.id, start)!.at, pose.at) - dist(stagePoseAt(document, b.id, start)!.at, pose.at))[0];
        const there = other ? stagePoseAt(document, other.id, start)!.at : undefined;
        if (other && there) {
          const d = norm(there.x - pose.at.x, there.z - pose.at.z), lateral = dirOf(yawOf(d) - 90);
          const otherHeight = (footprintOf(other.asset)?.height ?? 1.75) * other.scale.y;
          position = { x: there.x + d.x * 0.75 + lateral.x * 0.38, y: pose.y + otherHeight * 0.9, z: there.z + d.z * 0.75 + lateral.z * 0.38 };
          key = `${subject.id}|ots|${other.id}`;
          axisPartner = other;
          isOts = true;
        } else notes.push(`${tag}：没有可以过肩的对手，改成正面`);
      }
      if (!position) {
        const offset = /背|后/.test(side) ? 180 : /左/.test(side) ? 90 : /右/.test(side) ? -90 : /侧/.test(side) ? 90 : 20;
        const dir = dirOf(yaw + offset);
        const lift = size === "extremeWide" ? 4 : size === "wide" ? 1 : size === "medium" ? 0.25 : 0.05;
        position = { x: aim.x + dir.x * sizeDistance[size], y: aim.y + lift, z: aim.z + dir.z * sizeDistance[size] };
        key = `${subject.id}|${offset}|${size}`;
      }
      // 没点名左右、背面的机位不越轴：和上一镜站在两人连线的同一侧（过肩就换到对手的另一个肩膀）。
      const partnerObject = axisPartner ?? document.objects.filter(item => item.visible && item.id !== subject.id && isStageActor(item)).map(item => ({ item, at: stagePoseAt(document, item.id, start)!.at })).filter(entry => dist(entry.at, pose.at) < 4).sort((a, b) => dist(a.at, pose.at) - dist(b.at, pose.at))[0]?.item;
      const before = previousShot(start);
      if (partnerObject && before && !/[左右背后]/.test(side)) {
        const axis = [pose.at, stagePoseAt(document, partnerObject.id, start)!.at] as const;
        const was = sideOf(axis, sampleCameraTake(before, 1, { time: before.end }).position), now = sideOf(axis, position);
        if (dist(axis[0], axis[1]) > 0.3 && Math.abs(was) >= 0.3 && Math.abs(now) >= 0.3 && Math.sign(was) !== Math.sign(now)) position = mirror(axis, position);
      }
      // 过肩构图三分位符号：计算前景对手在画面左/右侧，让被拍主体自动落在对面三分线。
      if (isOts && axisPartner) {
        const partnerAt = stagePoseAt(document, axisPartner.id, start)?.at;
        if (partnerAt) {
          const forwardX = aim.x - position.x, forwardZ = aim.z - position.z;
          const rightX = -forwardZ, rightZ = forwardX;
          const partnerSide = (partnerAt.x - position.x) * rightX + (partnerAt.z - position.z) * rightZ;
          otsSideSign = partnerSide >= 0 ? -1 : 1;
        }
      }
      // 视线被墙、柜子、屏风挡住或机位钻进家具：先按净空球平滑内收微抬，再小角度绕行避障。
      position = clearCameraPosition(sight, aim, position, candidateAngles, options.geometry?.inside);
      take = applyTakeSize({ frame: { position: { x: r2(position.x), y: r2(Math.max(0.3, position.y)), z: r2(position.z) }, target: { x: r2(aim.x), y: r2(aim.y), z: r2(aim.z) }, focalLength: 35 } }, size, height);
      const moving = stagePoseAt(document, subject.id, (start + end) / 2)?.moving || stagePoseAt(document, subject.id, start)?.moving;
      track = { objectId: subject.id, point: { x: 0, y: r2(height * aimHeight[size]), z: 0 }, mode: moving ? "follow" : "aim", smooth: moving ? 0.55 : 0.45 };
      if (isOts) {
        take = { ...take, damping: 0.25, composition: { offsetX: otsSideSign * 0.24, headroom: 0.15, leadRoom: 0.25 } };
      } else if (moving) {
        take = { ...take, damping: 0.4, composition: { headroom: 0.16, leadRoom: 0.55 } };
      }
    }
    const angle = parseShotAngle(input.angle);
    if (input.angle && !angle) notes.push(`${tag}：不认识角度“${input.angle}”（平视、俯拍、仰拍、顶拍、倾斜）`);
    if (angle) take = applyTakeAngle(take, angle);
    const explicitPreset = input.movePreset && movePresetSet.has(input.movePreset) ? input.movePreset : undefined;
    const move = explicitPreset ?? parseShotMove(input.move);
    const moveLabel = input.move || explicitPreset;
    if (input.move && !explicitPreset && !move) notes.push(`${tag}：不认识运镜“${input.move}”，用固定机位（可用：推、慢推、拉、拉远揭示、希区柯克变焦、左移、右移、摇臂升、摇臂降、左摇、右摇、甩镜、环绕、弧线环绕、变焦、跟拍、斯坦尼康跟拍、过肩三分、手持）`);
    if ((move === "follow" || move === "steadicamFollow") && !track) notes.push(`${tag}：跟拍要指定拍谁（who）`);
    take = applyShotControls({ ...take, track }, input, move === "follow" && !track ? undefined : move, options.createId, undefined, otsSideSign);
    // 角度与运镜生成轨迹后统一执行全路径连续防穿墙自愈，确保整段运镜无穿墙、无前景遮挡。
    const aimAtProgress = (progress: number): CameraVec3 => {
      if (subject) {
        const sampleTime = start + (end - start) * progress;
        const atPose = stagePoseAt(document, subject.id, sampleTime);
        if (atPose) return { x: atPose.at.x, y: atPose.y + subjectHeight * aimHeight[size], z: atPose.at.z };
      }
      if (take.aimEnd) {
        return {
          x: take.frame.target.x + (take.aimEnd.x - take.frame.target.x) * progress,
          y: take.frame.target.y + (take.aimEnd.y - take.frame.target.y) * progress,
          z: take.frame.target.z + (take.aimEnd.z - take.frame.target.z) * progress,
        };
      }
      return take.frame.target;
    };
    take = guardTakeCollisionFree(take, aimAtProgress, sight, { inside: options.geometry?.inside, candidateAngles });
    take = applyShotCinematicOverrides(take, input);
    key = options.bySubject ? subject?.id ?? "establish" : `${key}|${angle ?? ""}|${move ?? ""}`;
    // 按人分机位时，紧挨着的两镜拍同一个人就换到他的第二台机位。
    if (options.bySubject && byKey.has(key) && (cameras[byKey.get(key)!]!.shots ?? []).some(other => Math.abs(other.end - start) < 0.05)) key += "|b";
    const shot = { ...take, id: options.createId(), start: round(start), end, front, ...(input.line ? { note: input.line.slice(0, 500) } : {}) };
    const free = (index: number) => !(cameras[index]!.shots ?? []).some(other => other.start < end - 0.001 && other.end > start + 0.001) && (cameras[index]!.shots ?? []).length < 64;
    let cameraIndex = byKey.get(key);
    if (cameraIndex === undefined || !free(cameraIndex)) {
      // 机位用满（文档最多24台）：镜头段各自带取景、运镜和跟拍，挂到这次新建的机位上（优先同一个人的），镜头数就不受24台限制。
      const reuse = cameras.length >= 24 ? created.filter(free).sort((a, b) => Number(createdSubject.get(b) === subject?.id) - Number(createdSubject.get(a) === subject?.id))[0] : undefined;
      if (reuse !== undefined) {
        cameraIndex = reuse;
        // 挂到别的景别、别的人的机位上：机位名去掉景别（同一个人）或改成通用名，镜头表里不再写着“大全景”拍的却是近景。
        const same = createdSubject.get(reuse) === subject?.id;
        const label = subject ? labels.get(subject.id) : undefined;
        cameras[reuse] = { ...cameras[reuse]!, name: (same && label ? `${prefix}${label}` : `${prefix}多景别`).slice(0, 160) };
      }
      else {
        const name = subject ? options.bySubject ? `${prefix}${labels.get(subject.id)}${key.endsWith("|b") ? "·二机位" : ""}` : `${prefix}${labels.get(subject.id)}·${sizeName}${/肩/.test(input.side ?? "") ? "过肩" : ""}` : `${prefix}全景交代`;
        cameras.push({ id: options.createId(), name: name.slice(0, 160), frame: take.frame, shots: [] });
        cameraIndex = cameras.length - 1;
        byKey.set(key, cameraIndex);
        created.push(cameraIndex);
        createdSubject.set(cameraIndex, subject?.id);
      }
    }
    const camera = cameras[cameraIndex]!;
    cameras[cameraIndex] = { ...camera, shots: [...(camera.shots ?? []), shot].sort((a, b) => a.start - b.start) };
    done.push([`${r2(start)}–${r2(end)}秒 ${subject ? labels.get(subject.id) : "全景"} ${sizeName}`, angle && input.angle, moveLabel, ...controlChanges(input), input.line && `「${input.line.slice(0, 20)}」`].filter(Boolean).join("·"));
    cursor = Math.max(cursor, end);
  }
  if (cameras.length > 24) throw new Error("机位最多24个：镜头太多了，请分几次摆，或先用clear清掉旧镜头");
  return { cameras: cameras.map(camera => cameraTrackSchema.parse(camera)), notes, done, end: cursor };
}

export type StageShotEdit = Omit<StageShotInput, "side" | "start"> & { shot: number; remove?: boolean };
/** 按成片镜号改镜头：景别/角度/运镜套用界面同一套算法；改时长、删镜头后面的镜头整体前后挪（波纹剪辑）。 */
export function editProgramShots(document: SceneDocument, program: readonly ProgramRow[], edits: readonly StageShotEdit[], createId: () => string, geometry?: StageGeometry) {
  let cameras: SceneCamera[] = [...(document.cameras ?? [])];
  const notes: string[] = [], done: string[] = [];
  const sight = sightProbeFor(document, geometry);
  const rows = new Map(program.map(row => [row.number, { ...row }]));
  const targets = edits.map(edit => ({ edit, row: rows.get(edit.shot) }));
  for (const { edit, row } of targets) if (!row?.shotId) notes.push(`没有第${edit.shot}镜（现在共${program.at(-1)?.number ?? 0}镜）`);
  // 以实际取用区间做波纹，跨切点的底层镜头也只移动剪辑边界，不缩放或平移 recording.time。
  const retime = (row: ProgramRow, seconds: number) => {
    const length = row.end - row.start;
    const delta = seconds - length;
    if (Math.abs(delta) < 1e-6) return 0;
    const boundary = (time: number) => {
      if (time <= row.start) return time;
      if (time >= row.end) return round(time + delta);
      return round(row.start + (time - row.start) * seconds / length);
    };
    cameras = cameras.map(camera => {
      if (camera.enabled === false || !camera.shots?.length) return camera;
      const shots = camera.shots.map(shot => ({ ...shot, start: boundary(shot.start), end: boundary(shot.end) }));
      if (shots.some(shot => shot.recording?.length && shot.end - shot.start < minShotSeconds - 1e-6)) {
        if (seconds || camera.id !== row.cameraId || shots.length > 1) throw new Error(`调整第${row.number}镜会挤掉“${camera.name}”的手拍轨迹，请先调整切点`);
        notes.push(`“${camera.name}”已停用，保留完整手拍原片`);
        return { ...camera, enabled: false };
      }
      return { ...camera, shots };
    });
    row.end = round(row.start + seconds);
    return delta;
  };
  // 从后往前改：前面镜头的时间不受后面改动影响。
  for (const { edit, row } of targets.filter(item => item.row?.shotId).sort((a, b) => b.row!.start - a.row!.start)) {
    const cameraIndex = cameras.findIndex(camera => camera.id === row!.cameraId);
    const camera = cameras[cameraIndex];
    const shot = camera?.shots?.find(item => item.id === row!.shotId);
    if (!camera || !shot || !row || row.end <= row.start) continue;
    if (edit.remove) {
      const length = row.end - row.start;
      retime(row, 0);
      done.push(`删掉第${edit.shot}镜，后面的镜头往前挪${r2(length)}秒`);
      continue;
    }
    const explicitPreset = edit.movePreset && movePresetSet.has(edit.movePreset) ? edit.movePreset : undefined;
    const size = parseShotSize(edit.size), angle = parseShotAngle(edit.angle), move = explicitPreset ?? parseShotMove(edit.move);
    const track = shot.recording?.length ? undefined : shot.track ?? camera.track;
    const who = move === "follow" || move === "steadicamFollow" ? edit.who : undefined;
    const subject = who ? resolveStageRef(document, who, { kind: "actor" }) ?? resolveStageRef(document, who) : document.objects.find(object => object.id === track?.objectId);
    if (who && !subject) { notes.push(`第${edit.shot}镜：场景里没有“${who}”，已跳过该镜头`); continue; }
    const height = subject ? (footprintOf(subject.asset)?.height ?? 1.75) * subject.scale.y : 1.75;
    if (edit.size && !size) notes.push(`第${edit.shot}镜：不认识景别“${edit.size}”（大全景、全景、中景、近景、特写）`);
    if (edit.angle && !angle) notes.push(`第${edit.shot}镜：不认识角度“${edit.angle}”（平视、俯拍、仰拍、顶拍、倾斜）`);
    if (edit.move && !explicitPreset && !move) notes.push(`第${edit.shot}镜：不认识运镜“${edit.move}”`);
    let updated = updateCameraTake(camera, shot.id, take => {
      let next = size ? applyTakeSize(take, size[1], height) : take;
      if (angle) next = applyTakeAngle(next, angle);
      if (who && subject && subject.id !== track?.objectId) next = { ...next, track: { objectId: subject.id, point: { x: 0, y: r2(height * 0.85), z: 0 }, mode: "follow" } };
      next = applyShotControls(next, edit, move, createId, camera.track);
      if (!next.recording?.length && (size || angle || move)) {
        const aimAtProgress = (progress: number): CameraVec3 => {
          if (subject) {
            const sampleTime = shot.start + (shot.end - shot.start) * progress;
            const atPose = stagePoseAt(document, subject.id, sampleTime);
            if (atPose) return { x: atPose.at.x, y: atPose.y + height * 0.85, z: atPose.at.z };
          }
          if (next.aimEnd) {
            return {
              x: next.frame.target.x + (next.aimEnd.x - next.frame.target.x) * progress,
              y: next.frame.target.y + (next.aimEnd.y - next.frame.target.y) * progress,
              z: next.frame.target.z + (next.aimEnd.z - next.frame.target.z) * progress,
            };
          }
          return next.frame.target;
        };
        next = guardTakeCollisionFree(next, aimAtProgress, sight, { inside: geometry?.inside, candidateAngles: [0, 18, -18, 35, -35] });
      }
      return applyShotCinematicOverrides(next, edit);
    });
    if (edit.line) updated = { ...updated, shots: updated.shots?.map(item => item.id === shot.id ? { ...item, note: edit.line!.slice(0, 500) } : item) };
    cameras[cameraIndex] = updated;
    const changes = [
      size?.[2],
      angle ? edit.angle : "",
      move ? (edit.move || explicitPreset) : "",
      edit.composition ? "构图" : "",
      edit.damping !== undefined ? "阻尼" : "",
      edit.shake !== undefined || edit.shakeStyle ? "手持" : "",
      edit.easing ? `缓动(${edit.easing})` : "",
      ...controlChanges(edit),
      edit.line ? "改台词" : "",
    ].filter(Boolean) as string[];
    if (edit.seconds && edit.seconds >= minShotSeconds) {
      const delta = retime(row, edit.seconds);
      changes.push(`时长${r2(edit.seconds)}秒（后面的镜头${delta >= 0 ? "往后" : "往前"}挪${r2(Math.abs(delta))}秒）`);
    }
    if (changes.length) done.push(`第${edit.shot}镜：${changes.join("、")}`);
  }
  let truncatedByLimit = false;
  const boundedCameras = cameras.map(camera => {
    if (camera.enabled === false || !camera.shots?.length) return cameraTrackSchema.parse(camera);
    const shots = camera.shots.slice().sort((a, b) => a.start - b.start).flatMap(shot => {
      if (shot.recording?.length && shot.start > maxFilmSeconds - minShotSeconds + 1e-6) throw new Error(`调整后“${camera.name}”的手拍镜头超出 ${maxFilmSeconds} 秒，已取消剪辑`);
      if (shot.end - shot.start < minShotSeconds - 1e-6) return [];
      if (shot.start > maxFilmSeconds - minShotSeconds + 1e-6) { truncatedByLimit = true; return []; }
      const end = Math.min(maxFilmSeconds, shot.end);
      if (shot.end > maxFilmSeconds + 1e-6) truncatedByLimit = true;
      return end - shot.start >= minShotSeconds - 1e-6 ? [{ ...shot, end }] : [];
    });
    return cameraTrackSchema.parse({ ...camera, shots });
  });
  if (truncatedByLimit) notes.push(`白模预演最长 ${maxFilmSeconds} 秒，超出 ${maxFilmSeconds} 秒的尾部镜头已截断`);
  return { cameras: boundedCameras, notes, done };
}
