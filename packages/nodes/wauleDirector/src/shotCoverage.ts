import { cameraTrackSchema, filmFormats, focalLimits, getContinuousCameraTracking, getFilmFrameHeight, getTopShotFront, maxFilmSeconds, minFilmSeconds, minShotSeconds, sampleSceneCamera, type CameraFraming, type SceneCamera } from "./cameraDocument";
import { getFullFilmSeconds } from "./stageDirector";
import { stagePoseAt } from "./stageShots";
import { getPerformanceTracks } from "./performanceDocument";
import { createOccupancy, faceRotation, measureAssetFootprint, rectFor, rectsOverlap } from "./setDressing";
import { createSceneObject, type SceneAsset, type SceneDocument, type SceneObject } from "./sceneDocument";
import { getSceneLife } from "./lifeDocument";
import { findMotionPreset } from "./motionPresets";
import type { PerformanceClip } from "./performanceClips";

// ACT: 一键分镜（镜头覆盖）：按影视常用的“全景交代环境→中景跟人→近景看表情→中景→…→全景收”给主体排三台机位，
// 镜头段首尾相接、互不重叠，成片一播就是剪好的预演片。每台机位、每段都是普通机位和镜头段，可在时间轴上再拖、再切、再改。

type Vector = { x: number; y: number; z: number };
/** heading：主体开始走的水平方向，中景、近景放在他前方回身拍正面（引导跟拍）。 */
/** facing：人站着时脸朝的水平方向（按素材正面和物体转角算），近景放在脸前面，不拍后脑勺。 */
export type CoverageSubject = { objectId: string; position: Vector; height: number; heading?: { x: number; z: number }; facing?: { x: number; z: number }; isPerson?: boolean };
export type CoverageInput = {
  /** 当前编辑视角：全景机位沿用它（模板会切好合适的观察视角）。 */
  view: CameraFraming;
  /** 主体：一般是正在走动线的人；没有时三台机位都对着视角中心。 */
  subject?: CoverageSubject;
  /** 旁白、动作说明或单人独白台词行；存在时按行排布或附作字幕。 */
  lines?: DialogueLine[];
  /** 成片时长（秒）：一般是演绎的长度。 */
  duration: number;
  /** 显式指定的精确目标成片时长（秒）；给出时剧本节拍铺满目标时长。 */
  exactDuration?: number;
  timing?: ReturnType<typeof visualTiming>;
  /** 剪辑节奏：镜头时长倍数，快切约0.6、标准1、舒缓约1.6。 */
  pace?: number;
  /** 新镜头段的成片优先级，叠在已有机位上面播。 */
  front: number;
  createId: () => string;
};

export const coveragePrefix = "分镜·";
/** 自动分镜机位一旦有手拍原片，重排时整台保留，不按名称覆盖。 */
export function keepCameraOnCoverage(camera: SceneCamera) {
  return !camera.name.startsWith(coveragePrefix) || !!camera.shots?.some(shot => shot.recording?.length);
}

const cutPattern: { camera: 0 | 1 | 2; seconds: number }[] = [
  { camera: 0, seconds: 4 }, { camera: 1, seconds: 4 }, { camera: 2, seconds: 3 }, { camera: 1, seconds: 4 },
];

const round = (value: number) => Math.round(value * 100) / 100;
const point = (value: Vector): Vector => ({ x: round(value.x), y: round(value.y), z: round(value.z) });

function coveragePace(pace = 1) {
  return Number.isFinite(pace) ? Math.max(0.4, Math.min(2.5, pace)) : 1;
}

function coverageDuration(input: Pick<CoverageInput, "exactDuration" | "duration">, fallback = input.duration || minFilmSeconds) {
  return round(Math.max(2, Math.min(maxFilmSeconds, input.exactDuration || fallback)));
}

// ACT: 以动作库时长为主，给起势和收势留出余量；未知距离的走位先按常规步程排期。镜头和动作共用同一份时间表。
function visualTiming(lines: DialogueLine[], input: Pick<CoverageInput, "exactDuration" | "pace" | "duration">) {
  const weights = [0.9, ...lines.map(line => {
    if (line.label) return 1.4;
    if (exitVerbs.test(line.text)) return 3.2;
    if (approachVerbs.test(line.text)) return 2;
    const word = line.text.match(poseVerbs)?.[0];
    const preset = word && findMotionPreset(word);
    if (preset) return preset.seconds + 0.6;
    return /停下|停住|停顿/.test(line.text) ? 0.75 : 1.6;
  }), 0.8];
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const duration = coverageDuration(input, total * coveragePace(input.pace));
  const slots = Math.min(weights.length, Math.floor(Math.round(duration * 100) / (minShotSeconds * 100)));
  let elapsed = 0;
  const starts = weights.slice(0, -1).map((weight, index) => {
    elapsed += weight;
    // 指定极短时长时合并相邻节拍，避免生成小于最短镜头的碎片。
    if (slots < weights.length) return round((1 + Math.floor(index * (slots - 2) / lines.length)) * duration / slots);
    return round((index + 1) * minShotSeconds + elapsed / total * (duration - weights.length * minShotSeconds));
  });
  return { starts, duration };
}

type CoverageShot = { camera: number; start: number; end: number; note?: string };

function visualShots(lines: DialogueLine[], subjects: number, input: CoverageInput) {
  const { duration, starts } = input.timing ?? visualTiming(lines, input);
  const shots: CoverageShot[] = [{ camera: 0, start: 0, end: duration }];
  if (lines.length === 1 && lines[0]!.speaker < 0) return [{ ...shots[0]!, note: lines[0]!.text.slice(0, 500) }];
  for (let index = 0; index <= lines.length; index++) {
    const start = starts[index]!;
    const line = lines[index];
    const speaker = line?.speaker ?? -1;
    // 单人走位用中景跟拍，反应切近景。署名行只取人物，不读台词内容。
    let camera = speaker >= 0 && speaker < subjects ? speaker + 1 : 0;
    if (subjects > 1 && line && !line.label && (approachVerbs.test(line.text) || exitVerbs.test(line.text))) camera = 0;
    if (subjects === 1 && camera && line && (line.label || /抬头|低头|回头|看向|望向|凝视|点头|摇头|停下|停住|微笑/.test(line.text))) camera = 2;
    const note = line?.label ? `${line.label}：${line.text}` : line && speaker < 0 ? line.text : undefined;
    const previous = shots.at(-1)!;
    if (previous.start === start) {
      if (note) previous.note = [previous.note, note].filter(Boolean).join(" ").slice(0, 500);
      if (previous.camera !== camera) previous.camera = 0;
    } else {
      previous.end = start;
      shots.push({ camera, start, end: duration, note: note?.slice(0, 500) });
    }
  }
  // 同一机位的相邻节拍无实际切换，不要在时间线上留空切点。
  for (let index = shots.length - 1; index > 0; index--) {
    if (shots[index]!.camera !== shots[index - 1]!.camera || shots[index]!.note !== shots[index - 1]!.note) continue;
    shots[index - 1]!.end = shots[index]!.end;
    shots.splice(index, 1);
  }
  return shots;
}

/** 主体看向机位的水平方向（从主体指向全景机位），用来把中景、近景放在全景同一侧，不越轴。 */
function sideDirection(from: Vector, toward: Vector, degrees: number) {
  const dx = toward.x - from.x, dz = toward.z - from.z;
  const length = Math.hypot(dx, dz) || 1;
  const angle = Math.atan2(dx / length, dz / length) + degrees * Math.PI / 180;
  return { x: Math.sin(angle), z: Math.cos(angle) };
}

export function createShotCoverage(input: CoverageInput & { lines?: DialogueLine[] }): SceneCamera[] {
  const duration = coverageDuration(input);
  const wide = input.view;
  const subject = input.subject;
  const largeSubject = !!subject && subject.height > 4;
  const focus = subject ? { ...subject.position, y: subject.position.y + subject.height * (largeSubject ? 0.5 : 0.85) } : wide.target;
  // 中景：主体行进方向斜前方约5米、比人头高一些略俯拍（人群里不被前排挡住）；近景：前方约2.6米、略高于眼平、中长焦。
  // 非人物大建筑/景观按高度比例拉远，避免贴墙穿模。两台都follow，带着机位跟人走（引导跟拍），走多远都拍得到正脸；主体不走时就是固定机位。
  const ahead = subject?.heading ? { x: focus.x + subject.heading.x, y: focus.y, z: focus.z + subject.heading.z } : subject?.facing ? { x: focus.x + subject.facing.x, y: focus.y, z: focus.z + subject.facing.z } : wide.position;
  // 跟拍时机位主要在主体正前方，只往场景中心那一侧偏一点（街边、墙边走时不钻进房子）。
  let inward = subject?.heading ? Math.sign(subject.heading.x * (wide.target.z - focus.z) - subject.heading.z * (wide.target.x - focus.x)) || 1 : 1;
  // 运动方向不越轴：中景、近景和全景机位在主体行进线的同一侧，切镜时人在画面里的走向不反过来。
  if (subject?.heading) {
    const sideOf = (x: number, z: number) => Math.sign(subject.heading!.x * z - subject.heading!.z * x);
    // 全景差不多顺着行进线看（走廊、街道纵深）时，人在画面里是朝镜头走或背着走，没有左右之分，不强制。
    const wx = wide.position.x - focus.x, wz = wide.position.z - focus.z;
    const lateral = Math.abs(subject.heading.x * wz - subject.heading.z * wx);
    const wideSide = lateral > Math.max(1.5, Math.hypot(wx, wz) * 0.25) ? sideOf(wx, wz) : 0;
    const probe = sideDirection(focus, ahead, -20 * inward);
    if (wideSide && sideOf(probe.x, probe.z) !== wideSide) inward = -inward;
  }
  const mediumSide = sideDirection(focus, ahead, subject?.heading ? -20 * inward : 28);
  const closeSide = sideDirection(focus, ahead, subject?.heading ? -10 * inward : -32);
  const mediumDistance = subject ? (largeSubject ? Math.max(10, subject.height * 1.4) : 5) : Math.max(8, Math.hypot(wide.position.x - focus.x, wide.position.z - focus.z) * 0.45);
  const closeDistance = subject ? (largeSubject ? Math.max(6, subject.height * 0.85) : 2.6) : mediumDistance * 0.5;
  const eye = subject ? (largeSubject ? subject.position.y + subject.height * 0.55 : subject.position.y + Math.min(1.6, subject.height * 0.9)) : focus.y + 1.6;
  const high = subject ? (largeSubject ? subject.position.y + subject.height * 0.85 : subject.position.y + subject.height * 1.5) : eye + 2;
  const medium: CameraFraming = { position: point({ x: focus.x + mediumSide.x * mediumDistance, y: high, z: focus.z + mediumSide.z * mediumDistance }), target: point(focus), focalLength: 35 };
  const close: CameraFraming = { position: point({ x: focus.x + closeSide.x * closeDistance, y: subject ? eye + 0.25 : eye, z: focus.z + closeSide.z * closeDistance }), target: point(focus), focalLength: 60 };
  const track = (mode: "follow") => subject && subject.isPerson !== false ? { objectId: subject.objectId, mode, smooth: 0.6 } : undefined;
  // 全景一段缓慢推近（机位沿视线前移约12%），交代环境又有运动感。
  const push = (frame: CameraFraming) => [point(frame.position), point({ x: frame.position.x + (frame.target.x - frame.position.x) * 0.12, y: frame.position.y + (frame.target.y - frame.position.y) * 0.12, z: frame.position.z + (frame.target.z - frame.position.z) * 0.12 })];
  const frames = [wide, medium, close];
  const shots: CoverageShot[] = [];
  // 15秒以内的短片按比例切一轮：全景→中景→近景→全景，三台机位都用上。
  if (input.lines?.length) {
    shots.push(...visualShots(input.lines, subject ? 1 : 0, input));
  } else if (duration < 2) {
    shots.push({ camera: 0, start: 0, end: round(duration) });
  } else if (duration < 15) {
    let time = 0;
    for (const [camera, share] of [[0, 0.3], [1, 0.3], [2, 0.25], [0, 0.15]] as const) { const end = camera === 0 && time > 0 ? duration : round(time + duration * share); shots.push({ camera, start: time, end }); time = end; }
  } else for (let time = 0, index = 0; time < duration - 0.001; index++) {
    const step = cutPattern[index % cutPattern.length]!;
    const end = Math.min(duration, time + step.seconds * coveragePace(input.pace));
    // 最后剩不到2秒就并进前一段，免得闪一下。
    if (duration - end < 2 && end < duration) { shots.push({ camera: step.camera, start: time, end: duration }); break; }
    shots.push({ camera: step.camera, start: time, end });
    time = end;
  }
  // 结尾回到全景收住。
  const last = shots.at(-1)!;
  if (input.lines?.length || duration < 15) { /* 已排好收尾 */ }
  else if (last.camera !== 0 && last.end - last.start >= 4) { const split = round(last.end - 2.5); shots.push({ camera: 0, start: split, end: last.end }); last.end = split; }
  else last.camera = 0;
  const names = ["全景", subject && subject.isPerson !== false && !largeSubject ? "中景跟拍" : "中景", "近景"];
  return frames.map((frame, index) => cameraTrackSchema.parse({
    id: input.createId(), name: coveragePrefix + names[index], frame,
    // 主体在走时全景机位不动、云台慢慢摇着跟（交代环境又不丢人）；不走的主体全景就是固定机位。
    ...(index > 0 && track("follow") ? { track: track("follow") } : index === 0 && subject?.heading ? { track: { objectId: subject.objectId, mode: "aim" as const, smooth: 1.2 } } : {}),
    shots: shots.filter(shot => shot.camera === index).map(shot => ({
      id: input.createId(), start: round(shot.start), end: round(shot.end), note: shot.note, frame, front: input.front,
      ...(index === 0 ? { path: push(frame) } : {}),
      ...(shot.note ? { note: shot.note.slice(0, 500) } : {}),
    })),
  })).filter((camera, index) => index === 0 || camera.shots?.length);
}

// ACT: 对话戏正反打：两个人时排双人全景 + 两台过肩机位，全部放在两人连线（轴线）的同一侧，遵守180°规则不越轴；
// 过肩机位在一人肩后、对着另一人的脸，跟踪对方（人走动时云台跟着转）。镜头按双人→过肩A→过肩B交替，结尾回双人。
/** speaker 指向画面主体；-1 表示全景。带 label 的画外音不是走位指令。 */
export type DialogueLine = { speaker: number; text: string; label?: string };

const sceneOpener = /^(第[一二三四五六七八九十百零\d]{1,4}[场幕集]|场景[：:\s一二三四五六七八九十\d]|场次|INT\.|EXT\.|内景|外景|\d{1,3}-\d{1,3}(?:\s|[.、：:]|$))|^\d{1,3}[.、][^：:]*$/i;
const locationHeading = /^[^：:，。！？,.!?]{1,24}[\s·-]+(?:日|夜|晨|昏|黄昏|清晨|傍晚|白天|夜晚|内|外)(?:[\s·-]*(?:内|外|日|夜))?$/;

/** 按名单、独立动作和署名中的出场顺序选角，最多6人。 */
export function extractSpeakers(script: string): string[] {
  return readVisualScript(script).names;
}

/**
 * ACT: 按场次标题把剧本切成一场一场（“第3场…”“场景：…”“INT./EXT.”“12. 码头 黄昏 外”这类标题行开新的一场）；
 * 没有标题或只有一场时返回整段。上游剧本一次连了好几场时，按剧本预演只做第一场。
 */
export function splitScenes(script: string): string[] {
  const scenes: string[][] = [];
  for (const raw of script.split(/\r?\n/)) {
    const line = raw.trim();
    if (sceneOpener.test(line) || !scenes.length) scenes.push([]);
    scenes.at(-1)!.push(raw);
  }
  const blocks = scenes.map(lines => lines.join("\n").trim()).filter(Boolean);
  return blocks.length > 1 ? blocks : [script];
}

/** 角色名去掉括号里的表演提示和画外音标记：“林冲（冷笑）”“林冲 OS”“陆谦（V.O.）”都是林冲、陆谦。 */
export function speakerName(label: string) {
  return label.replace(/[（(].*$/, "").replace(/(?:(?<![a-z])(?:O\.?S\.?|V\.?O\.?)|画外音|内心独白|独白)\s*$/i, "").trim() || label.trim();
}
const nonVisual = /^(?:旁白|画外音|内心独白|独白|字幕|解说|音效|音乐|配乐|声音|声效|音响|环境音|背景音(?:乐)?|台词|对白|O\.?S\.?|V\.?O\.?|SFX|BGM|音频|音轨|拟音|.*声)(?:说明|提示|描述|设计)?$/i;
const soundDirection = /^(?:旁白|画外音|内心独白|独白|字幕|解说|台词|对白|音效|音乐|配乐|声音|声效|环境音|环境声|背景音|脚步声|敲门声|SFX|BGM)/i;
const metadata = /^(场景.*|场次.*|时间|地点|场地|时段|内外景|标题|剧名|场号|镜号|时长|备注)$/;
const roster = /^(?:出场|登场|主要)?(?:人物|角色|演员)(?:表|名单)?$/;
const direction = /^(动作|动作说明|舞台动作|舞台提示|舞台指示|镜头(?:描述|\s*\d+)?|画面|场面|场面调度|环境|运镜|景别|全景|中景|近景|特写|远景)$/;
const voiceOver = /(?:(?<![a-z])(?:O\.?S\.?|V\.?O\.?)|画外音|内心独白|独白)[）)]?\s*$/i;
const approachVerbs = /(走到|走向|走近|走上前|上前|凑近|凑到|靠近|逼近|冲到|冲向|扑向|扑到|来到|跑到|跑向|迎上)/;
const exitVerbs = /(转身离开|转身离去|转身就走|离开|离去|走了|走出|出门|退下|退出|拂袖而去|摔门而去|夺门而出|扬长而去|跑出|跑开|跑了)/;
// 只把确切的肢体动作送给动作库，不用“同意、再见、指”等宽泛别名猜动作。
const poseVerbs = /点头|摇头|挥手|摆手|招手|鞠躬|躬身|欠身|抱拳|拱手|作揖|指向|指着|出拳|挥拳|举手|抬手|举起手|捂脸|掩面|耸肩|摊手|跪下|下跪|倒地|倒下|躺下|晕倒|昏倒/;
const visualVerb = new RegExp(`${approachVerbs.source}|${exitVerbs.source}|${poseVerbs.source}|转身|转头|回头|回身|抬头|低头|抬眼|看向|望向|凝视|注视|看着|对视|伸手|放下|拿起|推开|打开|关上|起身|站起|站在|坐下|坐在|蹲下|停下|停住|停顿|停留|后退|转过身|走进|走入|走来|走过|迈步|跑进|奔跑|微笑|冷笑|皱眉|沉默`);

// ACT: 无署名时只从动作前的短人名和明确的人物目标推断，不把地点、代词或镜头说明当演员。
function actionName(value: string) {
  const name = value.trim();
  if (!/^(?:[\p{Script=Han}]{1,4}|[a-z][\w-]{0,19})$/iu.test(name) || nonVisual.test(name) || direction.test(name) || metadata.test(name) || roster.test(name)) return;
  if (/^(我|你|他|她|它|他们|她们|自己|对方|两人|二人|众人|大家|有人|一人|随后|接着|突然|慢慢|缓缓|立刻|然后|此时|这时|远处|前方|身后|身旁|一旁|远方)$|^(?:镜头|画面|摄影机|摄像机|灯光|阳光|房门|大门|门口|窗户|桌子|椅子|沙发|客厅|房间|走廊|楼梯|街道|出口|手机|屏幕|地面|天空)|[门窗墙桌椅床边旁里外前后上下处口台道庭厅间院房室]$/.test(name)) return;
  return name;
}

type VisualBeat = { actor?: string; text: string; label?: string };

function isScriptHeading(name: string) {
  return nonVisual.test(name) || metadata.test(name) || sceneOpener.test(name) || locationHeading.test(name);
}

function readVisualScript(script: string) {
  const names: string[] = [], beats: VisualBeat[] = [], reactions: VisualBeat[] = [];
  const add = (name?: string) => {
    if (name && names.length < 6 && !names.includes(name) && !isScriptHeading(name) && !direction.test(name) && !roster.test(name)) names.push(name);
  };
  for (const raw of script.split(/\r?\n/)) {
    if (beats.length >= 60) break;
    const source = raw.trim().replace(/^[△▲▶◆•]+\s*/, "");
    const line = source.replace(/^[（(【\[]([^）)】\]]+)[）)】\]]$/, "$1").trim();
    if (!line || sceneOpener.test(line) || locationHeading.test(line) || /^[“「『"]/.test(line)) continue;
    const match = line.match(/^[【\[]([^】\]]{1,20})[】\]]\s*[：:]?\s*(.*)$/)
      ?? line.match(/^([^：:]{1,10}?)(?:说道|说|问道|问|喊道|喊)\s*(?:[：:]|(?=[“「『"]))\s*(.*)$/)
      ?? line.match(/^([^：:]{1,20})[：:]\s*(.*)$/);
    const label = match?.[1]?.trim();
    const text = (match ? match[2]! : line).trim().slice(0, 400);
    const name = label && speakerName(label);
    if (!text || (name && isScriptHeading(name))) continue;
    if (name && roster.test(name)) {
      for (const item of text.split(/[、，,；;。]/)) add(speakerName(item));
      continue;
    }
    if (name && !direction.test(name)) {
      // 只读署名和括号内的舞台指示，丢弃对白正文。
      add(name);
      const cue = label?.match(/[（(]([^）)]+)[）)]/)?.[1] ?? text.match(/^[（(]([^）)]+)[）)]/)?.[1];
      if (cue && visualVerb.test(cue) && !voiceOver.test(label!)) beats.push({ actor: name, text: name + cue });
      else if (reactions.length < 60) reactions.push({ actor: name, label, text: "" });
      continue;
    }
    const action = text.replace(/[“「『"][^”」』"]*(?:[”」』"]|$)/g, "").replace(/[（(【\[）)】\]]/g, "").trim();
    if (!action || soundDirection.test(action) || isScriptHeading(action)) continue;
    if (!visualVerb.test(action)) {
      if (name || source !== line) beats.push({ text: action });
      continue;
    }
    // 只拆独立动作，不拆对白。省略主语时只沿用同一行上一小句的演员。
    let actor: string | undefined;
    for (const clause of action.split(/[，。；！？,;!?]/)) {
      if (beats.length >= 60) break;
      const part = clause.trim();
      const verb = visualVerb.exec(part);
      if (!verb) continue;
      const before = part.slice(0, verb.index).trim().replace(/(?:缓缓|慢慢|突然|迅速|快步|大步|径直|轻轻|悄悄|立刻|默默|猛地|随即|终于|随后|接着|然后|独自|正|又|再|向前|地)+$/, "");
      if (before) actor = names.find(item => item === before) ?? actionName(before);
      add(actor);
      const target = part.match(/(?:走向|走近|走到|靠近|逼近|冲向|扑向|跑向|看向|望向|注视|凝视|看着)\s*([^、\s]+?)(?:面前|身边|身旁)?$/)?.[1];
      if (actor && target && !visualVerb.test(target)) add(actionName(target));
      beats.push({ actor, text: !before && actor ? actor + part : part });
    }
  }
  // 有明确表演时不为署名插入静止镜头；只有署名时仍可按人物关系起一版反应镜头。
  return { names, beats: beats.length ? beats : reactions };
}

export function parseDialogue(script: string, names: string[]): DialogueLine[] {
  const assigned = new Map<string, number>();
  const { beats } = readVisualScript(script);
  return beats.map(({ actor: name, label, text }) => {
    if (!name) return { speaker: names.length === 1 && visualVerb.test(text) ? 0 : -1, text };
    let speaker = assigned.get(name);
    if (speaker === undefined) {
      speaker = names.indexOf(name);
      const taken = new Set(assigned.values());
      if (speaker < 0) speaker = names.findIndex((item, i) => !taken.has(i) && (item.includes(name) || name.includes(item)));
      if (speaker < 0) speaker = names.findIndex((_, i) => !taken.has(i));
      assigned.set(name, speaker);
    }
    // 画外音只用于听者反应；群戏或未匹配角色留全景。
    if (label && voiceOver.test(label)) speaker = names.length === 2 && speaker >= 0 ? 1 - speaker : -1;
    return { speaker, text, ...(label ? { label } : {}) };
  });
}

export function createDialogueCoverage(input: Omit<CoverageInput, "subject"> & { subjects: [CoverageSubject & { name: string }, CoverageSubject & { name: string }]; lines?: DialogueLine[]; stage?: SceneDocument }): SceneCamera[] {
  const duration = coverageDuration(input);
  const [a, b] = input.subjects;
  const face = (subject: CoverageSubject) => ({ x: subject.position.x, y: subject.position.y + subject.height * 0.85, z: subject.position.z });
  const fa = face(a), fb = face(b);
  const dx = fb.x - fa.x, dz = fb.z - fa.z, distance = Math.hypot(dx, dz) || 1;
  const axis = { x: dx / distance, z: dz / distance };
  const middle = { x: (fa.x + fb.x) / 2, y: (fa.y + fb.y) / 2, z: (fa.z + fb.z) / 2 };
  // 机位一侧：取当前视角所在的那一侧，镜头全在这边。
  let normal = { x: -axis.z, z: axis.x };
  if (normal.x * (input.view.position.x - middle.x) + normal.z * (input.view.position.z - middle.z) < 0) normal = { x: -normal.x, z: -normal.z };
  // 边走边说（walk and talk）：两人朝同一方向走时，机位放到他们前进方向一侧（双人镜头在前面倒退着领拍），所有机位跟着人走。
  const walking = !!(a.heading && b.heading && a.heading.x * b.heading.x + a.heading.z * b.heading.z > 0.6);
  if (walking) {
    const lead = { x: a.heading!.x + b.heading!.x, z: a.heading!.z + b.heading!.z };
    if (normal.x * lead.x + normal.z * lead.z < 0) normal = { x: -normal.x, z: -normal.z };
  }
  const sideSign = axis.x * normal.z - axis.z * normal.x < 0 ? -1 : 1;
  const aspect = filmFormats[input.stage?.film?.format ?? "16:9"];
  const sensor = getFilmFrameHeight(aspect);
  const faceAt = (subject: CoverageSubject, time: number) => {
    const pose = input.stage && stagePoseAt(input.stage, subject.objectId, time);
    return pose ? { ...pose.at, y: pose.y + subject.height * 0.85 } : face(subject);
  };
  // 正反打用本段入点的站位而非开场站位；保留轴线的有向侧，避免走近后前景头部挡住对手。
  function pairFrame(index: number, start: number, end: number): CameraFraming {
    const left = faceAt(a, start), right = faceAt(b, start);
    const dx = right.x - left.x, dz = right.z - left.z, gap = Math.hypot(dx, dz);
    const along = gap > 0.01 ? { x: dx / gap, z: dz / gap } : axis;
    const side = { x: -along.z * sideSign, z: along.x * sideSign };
    if (index) {
      const [from, to, sign] = index === 1 ? [right, left, 1] as const : [left, right, -1] as const;
      const offset = Math.max(0.6, 0.36 * (gap + 0.9) / Math.max(0.5, gap));
      return { position: point({ x: from.x + along.x * sign * 0.9 + side.x * offset, y: from.y + 0.05, z: from.z + along.z * sign * 0.9 + side.z * offset }), target: point(to), focalLength: 45 };
    }
    // 全景同时包住起落点和全身，画幅越窄越要给左右留边。
    const positions = [left, right, faceAt(a, end), faceAt(b, end)];
    const extent = (dir: { x: number; z: number }) => {
      const values = positions.map(p => p.x * dir.x + p.z * dir.z);
      const min = Math.min(...values), max = Math.max(...values);
      return { center: (min + max) / 2, size: max - min };
    };
    const across = extent(along), depth = extent(side);
    const floor = Math.min(...positions.map((p, i) => p.y - input.subjects[i % 2]!.height * 0.85));
    const height = Math.max(...positions.map((p, i) => p.y + input.subjects[i % 2]!.height * 0.15)) - floor;
    const target = { x: along.x * across.center + side.x * depth.center, y: floor + height * 0.5, z: along.z * across.center + side.z * depth.center };
    const back = Math.max(3.5, across.size * 1.4) + depth.size / 2;
    const focal = sensor * (back - depth.size / 2) * 0.8 / Math.max(height, (across.size + 0.8) / aspect);
    return { position: point({ x: target.x + side.x * back, y: target.y + 0.5, z: target.z + side.z * back }), target: point(target), focalLength: round(Math.min(35, Math.max(focalLimits.min, focal))) };
  }
  // 两人朝同一边、不是面对面（理发、开车、同骑一前一后；沙发、长椅、拜堂并排）：过肩只会拍到后脑勺、侧脸。
  // 改成从脸前面拍：前景双人在两人前方，两个近景各在自己脸前稍斜；一前一后时都往机位一侧偏，后面那人的脸从前面那人肩旁露出来。
  const sameFacing = !walking && !!(a.facing && b.facing && a.facing.x * b.facing.x + a.facing.z * b.facing.z > 0.6);
  let frames: CameraFraming[];
  if (sameFacing) {
    const ahead = { x: a.facing!.x + b.facing!.x, z: a.facing!.z + b.facing!.z }, size = Math.hypot(ahead.x, ahead.z) || 1;
    const forward = { x: ahead.x / size, z: ahead.z / size };
    const tandem = Math.abs(axis.x * forward.x + axis.z * forward.z) > 0.6;
    const frontFace = (fa.x - fb.x) * forward.x + (fa.z - fb.z) * forward.z >= 0 ? fa : fb;
    // 侧向：和朝向垂直、取当前视角那一边。并排时侧向就沿两人连线，机位全在两人前面，不越轴；一前一后时机位全偏到这一侧。
    let side = { x: -forward.z, z: forward.x };
    if (side.x * (input.view.position.x - middle.x) + side.z * (input.view.position.z - middle.z) < 0) side = { x: -side.x, z: -side.z };
    const front = (from: Vector, to: Vector, reach: number, sideways: number, focalLength: number): CameraFraming => ({ position: point({ x: from.x + forward.x * reach + side.x * sideways, y: from.y + 0.05, z: from.z + forward.z * reach + side.z * sideways }), target: point(to), focalLength });
    const toward = (from: Vector, to: Vector) => Math.sign((to.x - from.x) * side.x + (to.z - from.z) * side.z) || 1;
    frames = tandem
      ? [front(frontFace, middle, 1.4, 0.7, 28), front(fa, fa, 0.85, fa === frontFace ? 0.55 : 0.95, 50), front(fb, fb, 0.85, fb === frontFace ? 0.55 : 0.95, 50)]
      // 并排：近景往对方那边斜一点（视线朝对方），双人在正前方。
      : [front(middle, middle, Math.max(2.2, distance * 1.6), 0, 30), front(fa, fa, 1.1, Math.min(0.35, distance * 0.25) * toward(fa, fb), 50), front(fb, fb, 1.1, Math.min(0.35, distance * 0.25) * toward(fb, fa), 50)];
  } else if (walking) {
    const back = Math.max(3.5, distance * 1.4);
    const two: CameraFraming = { position: point({ x: middle.x + normal.x * back, y: middle.y + 0.3, z: middle.z + normal.z * back }), target: point(middle), focalLength: 30 };
    // 过肩：站在一人身后0.9米、往机位一侧偏0.55米，看另一人的脸。
    const over = (from: Vector, to: Vector, sign: number): CameraFraming => ({ position: point({ x: from.x - axis.x * sign * 0.9 + normal.x * 0.55, y: from.y + 0.05, z: from.z - axis.z * sign * 0.9 + normal.z * 0.55 }), target: point(to), focalLength: 45 });
    const overB = over(fa, fb, 1); // 在A肩后拍B
    const overA = over(fb, fa, -1); // 在B肩后拍A
    frames = [two, overA, overB];
  } else frames = [0, 1, 2].map(index => pairFrame(index, 0, 0));
  const pattern: { camera: number; seconds: number }[] = [{ camera: 0, seconds: 4 }, { camera: 1, seconds: 3 }, { camera: 2, seconds: 3 }, { camera: 1, seconds: 3 }, { camera: 2, seconds: 3 }];
  const shots: CoverageShot[] = [];
  if (input.lines?.length) {
    shots.push(...visualShots(input.lines, input.subjects.length, input));
  } else if (duration < 15) {
    let time = 0;
    for (const [camera, share] of [[0, 0.3], [1, 0.25], [2, 0.25], [0, 0.2]] as const) { const end = camera === 0 && time > 0 ? duration : round(time + duration * share); shots.push({ camera, start: time, end }); time = end; }
  } else {
    for (let time = 0, index = 0; time < duration - 0.001; index++) {
      const step = pattern[index % pattern.length]!;
      const end = Math.min(duration, time + step.seconds * coveragePace(input.pace));
      if (duration - end < 2 && end < duration) { shots.push({ camera: step.camera, start: time, end: duration }); break; }
      shots.push({ camera: step.camera, start: time, end });
      time = end;
    }
    const last = shots.at(-1)!;
    if (last.camera !== 0 && last.end - last.start >= 4) { const split = round(last.end - 2.5); shots.push({ camera: 0, start: split, end: last.end }); last.end = split; }
    else last.camera = 0;
  }
  const names = sameFacing ? ["双人前景", `近景${a.name}`, `近景${b.name}`] : [walking ? "双人跟拍" : "双人全景", `过肩拍${a.name}`, `过肩拍${b.name}`];
  const tracks = walking
    ? [{ objectId: a.objectId, mode: "follow" as const, smooth: 0.8 }, { objectId: a.objectId, mode: "follow" as const, smooth: 0.6 }, { objectId: b.objectId, mode: "follow" as const, smooth: 0.6 }]
    : [undefined, { objectId: a.objectId, mode: "aim" as const, smooth: 0.6 }, { objectId: b.objectId, mode: "aim" as const, smooth: 0.6 }];
  return frames.map((frame, index) => {
    const takes = shots.filter(shot => shot.camera === index).map(shot => ({
      id: input.createId(), start: round(shot.start), end: round(shot.end), front: input.front,
      note: shot.note,
      frame: sameFacing || walking ? frame : pairFrame(index, shot.start, shot.end),
    }));
    return cameraTrackSchema.parse({
      id: input.createId(), name: coveragePrefix + names[index]!.slice(0, 40), frame: takes[0]?.frame ?? frame,
      ...(tracks[index] ? { track: tracks[index] } : {}), shots: takes,
    });
  }).filter((camera, index) => index === 0 || camera.shots?.length);
}

export { estimatePerformanceSeconds } from "./stageDirector";

function subjectOf(document: SceneDocument, object: SceneObject): CoverageSubject & { name: string } {
  const height = (measureAssetFootprint(object.asset)?.height ?? 1.75) * object.scale.y;
  const tracks = getPerformanceTracks(document.life, document.objects, document.objectGroups);
  // 行进方向：取路线里最长的一段（站位→第一个点、各点之间）的方向。路人常先往回走一小段到路线起点、再走完全程，按第一段会把跟拍机位放到身后。
  const route = tracks.find(track => track.objectId === object.id && track.enabled !== false)?.points ?? [];
  const points = [[object.position.x, object.position.z], ...route.map(point => [point[0]!, point[2]!])];
  let pick: number[] | undefined, longest = 0.5;
  for (let index = 1; index < points.length; index++) {
    const leg = [points[index]![0]! - points[index - 1]![0]!, points[index]![1]! - points[index - 1]![1]!];
    const size = Math.hypot(leg[0]!, leg[1]!);
    if (size > longest) { longest = size; pick = leg; }
  }
  const size = pick ? Math.hypot(pick[0]!, pick[1]!) : 0;
  const front = measureAssetFootprint(object.asset)?.front, turn = object.rotation.y * Math.PI / 180;
  const facing = front ? { x: front.x * Math.cos(turn) + front.z * Math.sin(turn), z: -front.x * Math.sin(turn) + front.z * Math.cos(turn) } : undefined;
  const isPerson = /person/i.test(object.asset.shape ?? "");
  return { objectId: object.id, name: object.name, isPerson, ...(facing ? { facing } : {}), position: { ...object.position }, height: Number.isFinite(height) && height > 0.2 ? height : 1.75, ...(size > 0.01 ? { heading: { x: pick![0]! / size, z: pick![1]! / size } } : {}) };
}

/** 主体没指定时：取走动线最长的人（没有人就取最长的动线主体）。 */
/** 自动挑主体：走动线最长的人；没人走动时挑离画面中心最近的站着的人（骨骼人物优先，坐席群演不算），让一键分镜总有人可拍。 */
function autoSubject(document: SceneDocument, focus?: { x: number; z: number }) {
  const tracks = getPerformanceTracks(document.life, document.objects, document.objectGroups).filter(track => track.enabled !== false && track.points.length > 1);
  const length = (points: number[][]) => points.reduce((sum, point, index) => index ? sum + Math.hypot(point[0]! - points[index - 1]![0]!, point[2]! - points[index - 1]![2]!) : 0, 0);
  const isPerson = (id: string) => /person/i.test(document.objects.find(object => object.id === id)?.asset.shape ?? "");
  const best = [...tracks].filter(track => length(track.points) > 0.5).sort((a, b) => Number(isPerson(b.objectId)) - Number(isPerson(a.objectId)) || length(b.points) - length(a.points))[0];
  const moving = document.objects.find(object => object.id === best?.objectId);
  if (moving && isPerson(moving.id) || !focus) return moving;
  const standing = document.objects.filter(object => object.visible && (object.asset.shape === "person" || object.asset.shape === "riggedPerson"));
  const distance = (object: SceneObject) => Math.hypot(object.position.x - focus.x, object.position.z - focus.z) - (object.asset.shape === "riggedPerson" ? 3 : 0);
  return standing.sort((a, b) => distance(a) - distance(b))[0] ?? moving;
}

/**
 * 给整个场景排分镜（界面“分镜”按钮和Agent共用）：subjectIds两个时排对话戏正反打，一个时围绕他排全景/中景跟拍/近景，
 * 没给时自动挑主体。替换之前生成且未手拍的“分镜·”机位，其他机位保留；返回新的机位列表。
 */
export function applySceneCoverage(document: SceneDocument, options: { view: CameraFraming; subjectIds?: string[]; duration?: number; script?: string; pace?: number; createId: () => string; resolveMoves?: (patch: NonNullable<ReturnType<typeof withStageMoves>>, ids: ReadonlySet<string>) => Pick<SceneDocument, "life" | "timeline"> }) {
  const kept = (document.cameras ?? []).filter(keepCameraOnCoverage);
  const script = options.script?.trim();
  const objects = (options.subjectIds ?? []).map(id => { const object = document.objects.find(item => item.id === id); if (!object) throw new Error("分镜主体不存在：" + id); return object; });
  if (!objects.length && script) {
    for (const name of extractSpeakers(script)) {
      const person = document.objects.find(item => item.visible && item.name === name && /person/i.test(item.asset.shape ?? ""));
      if (person) objects.push(person);
    }
  }
  if (!objects.length) {
    const automatic = autoSubject(document, options.view.target);
    if (automatic) objects.push(automatic);
  }
  if (objects.length > 6) throw new Error("群戏分镜最多6个人，请少选几个");
  if (kept.length + Math.max(3, objects.length + 1) > 24) throw new Error("最多放置24个机位，请先删掉几个机位再生成分镜");
  const hasExplicitDuration = !!(options.duration && options.duration > 0);
  const duration = hasExplicitDuration
    ? Math.min(maxFilmSeconds, Math.max(2, options.duration!))
    : getFullFilmSeconds(document) || minFilmSeconds;
  const base: CoverageInput = { view: options.view, duration, ...(hasExplicitDuration ? { exactDuration: duration } : {}), front: getTopShotFront(kept) + 1, createId: options.createId, ...(options.pace ? { pace: options.pace } : {}) };
  const sceneryPair = objects.length === 2 && !objects.every(object => /person/i.test(object.asset.shape ?? "")) && (!script || extractSpeakers(script).length < 2);
  const subjects = sceneryPair ? [] : objects.map(object => subjectOf(document, object));
  const lines = script ? parseDialogue(script, subjects.map(subject => subject.name)) : undefined;
  if (lines?.length) base.timing = visualTiming(lines, base);
  const moves = script && base.timing ? withStageMoves(document, base.timing, script) : undefined;
  const previousIds = new Set(document.life?.tracks?.map(track => track.id));
  const newIds = new Set(moves?.life?.tracks?.filter(track => !previousIds.has(track.id)).map(track => track.id));
  const staged = moves && options.resolveMoves ? options.resolveMoves(moves, newIds) : moves;
  const coverage = subjects.length >= 3 ? createGroupCoverage({ ...base, subjects, lines })
    : subjects.length === 2 ? createDialogueCoverage({ ...base, subjects: [subjects[0]!, subjects[1]!], lines, stage: { ...document, ...staged } })
    : createShotCoverage({ ...base, subject: subjects[0], lines });
  const cameras = document.film?.format === "9:16" ? fitPortrait(coverage) : coverage;
  return { cameras: [...kept, ...cameras], created: cameras, staged, newIds };
}

/** 竖屏（9:16）画面窄：全景、双人、群像机位焦段放宽到0.75倍，两三个人并排也收得进；单人近景、过肩不动。 */
function fitPortrait(cameras: SceneCamera[]): SceneCamera[] {
  const widen = (focal: number) => Math.max(focalLimits.min, Math.round(focal * 0.75 * 10) / 10);
  return cameras.map(camera => {
    if (!/全景|双人|群像/.test(camera.name) || camera.name === "分镜·双人全景") return camera;
    const frame = { ...camera.frame, focalLength: widen(camera.frame.focalLength) };
    return { ...camera, frame, shots: camera.shots?.map(shot => ({ ...shot, frame: { ...shot.frame, focalLength: widen(shot.frame.focalLength) }, ...(shot.keys ? { keys: shot.keys.map(key => ({ ...key, focal: widen(key.focal) })) } : {}) })) };
  });
}

// ACT: 群戏（3到6人：饭桌、会议、围观里的对话）：一台全景 + 每人一台单人近景。单人机位放在人群内侧、朝向这个人
// （从他看向人群中心和全景机位的方向之间），像隔着别人的肩膀拍他；镜头按全景→每人轮流切，有剧本时按人物和动作切换。
export function createGroupCoverage(input: Omit<CoverageInput, "subject"> & { subjects: (CoverageSubject & { name: string })[]; lines?: DialogueLine[] }): SceneCamera[] {
  const subjects = input.subjects.slice(0, 6);
  const duration = coverageDuration(input);
  const faces = subjects.map(subject => ({ x: subject.position.x, y: subject.position.y + subject.height * 0.85, z: subject.position.z }));
  const center = { x: faces.reduce((sum, face) => sum + face.x, 0) / faces.length, y: faces.reduce((sum, face) => sum + face.y, 0) / faces.length, z: faces.reduce((sum, face) => sum + face.z, 0) / faces.length };
  const singles: CameraFraming[] = faces.map((face, index) => {
    const toCenter = { x: center.x - face.x, z: center.z - face.z }, toView = { x: input.view.position.x - face.x, z: input.view.position.z - face.z };
    const unit = (v: { x: number; z: number }) => { const l = Math.hypot(v.x, v.z) || 1; return { x: v.x / l, z: v.z / l }; };
    const a = unit(toCenter), b = unit(toView), facing = subjects[index]!.facing;
    // 知道脸朝哪就放在脸前方（偏向人群中心一点）；不知道时取人群中心和全景机位方向之间。
    const dir = facing ? unit({ x: facing.x * 1.6 + a.x * 0.5, z: facing.z * 1.6 + a.z * 0.5 }) : unit({ x: a.x + b.x, z: a.z + b.z });
    return { position: point({ x: face.x + dir.x * 2.2, y: face.y + 0.1, z: face.z + dir.z * 2.2 }), target: point(face), focalLength: 50 };
  });
  const shots: CoverageShot[] = [];
  if (input.lines?.length) {
    shots.push(...visualShots(input.lines, subjects.length, input));
  } else {
    // 全景4秒交代，再每人3秒轮一圈，一圈后回全景3秒；最后回全景收。
    let time = 0, index = 0;
    const order = [0, ...subjects.map((_, i) => i + 1)];
    while (time < duration - 0.001) {
      const camera = order[index % order.length]!;
      const seconds = (camera === 0 ? (index === 0 ? 4 : 3) : 3) * coveragePace(input.pace);
      const end = Math.min(duration, time + seconds);
      if (duration - end < 2 && end < duration) { shots.push({ camera, start: time, end: duration }); break; }
      shots.push({ camera, start: time, end });
      time = end; index++;
    }
    const last = shots.at(-1)!;
    if (last.camera !== 0 && last.end - last.start >= 4) { const split = round(last.end - 2.5); shots.push({ camera: 0, start: split, end: last.end }); last.end = split; }
    else last.camera = 0;
  }
  const frames = [input.view, ...singles];
  return frames.map((frame, index) => cameraTrackSchema.parse({
    id: input.createId(), name: coveragePrefix + (index === 0 ? "群戏全景" : `近景${subjects[index - 1]!.name}`).slice(0, 40), frame,
    ...(index > 0 ? { track: { objectId: subjects[index - 1]!.objectId, mode: "aim", smooth: 0.6 } } : {}),
    shots: shots.filter(shot => shot.camera === index).map(shot => ({ id: input.createId(), start: round(shot.start), end: round(shot.end), frame, front: input.front })),
  }));
  // 群戏不删没轮到台词的近景机位：留着它，越轴检查才知道是群戏（跟拍三人以上不按一条轴线判），也方便手动给沉默的人插反应镜头。
}

/**
 * ACT: 越轴检查（180°规则）：对话双方取机位跟拍最多的两个人，按每一镜机位在两人连线的哪一侧判断；
 * 相邻两镜分处两侧就是越轴（观众会觉得两人左右对调）。几乎压在轴线上的机位（离轴线不到0.3米）算中性镜头，不参与判断。
 * 返回越轴的镜号（后一镜）。人在走动时按站位判断，仅作提示。
 */
/**
 * routes：各人动线的起点和终点（物体id → 点列）。只跟拍一个走动的人时，轴线取他的行进线（运动方向越轴：切镜后人在画面里的走向反过来）。
 */
export function findAxisCrossings(objects: readonly SceneObject[], cameras: readonly SceneCamera[], shots: readonly { number: number; cameraId: string; start: number; end: number }[], routes?: ReadonlyMap<string, readonly { x: number; z: number }[]>, poseAt?: (objectId: string, time: number) => { x: number; z: number } | undefined) {
  const counts = new Map<string, number>();
  const active = new Map(cameras.filter(camera => camera.enabled !== false).map(camera => [camera.id, camera]));
  for (const shot of shots) {
    const camera = active.get(shot.cameraId);
    const id = camera && getContinuousCameraTracking(camera, shot.start)?.objectId;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const tracked = [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => objects.find(object => object.id === id)).filter((object): object is SceneObject => !!object && /person/i.test(object.asset.shape ?? ""));
  // 群戏（跟拍三人及以上）：轴线随说话的那一对变化，单一轴线判断会误报，不判。
  if (tracked.length >= 3) return [];
  const pair = tracked.slice(0, 2);
  const route = pair.length === 1 ? routes?.get(pair[0]!.id) : undefined;
  const line = pair.length >= 2 ? [pair[0]!.position, pair[1]!.position] : route ? routeAxis(route) : undefined;
  if (!line) return [];
  // 两人走动时轴线按这一镜开始时两人的实际站位算（给了poseAt时），不按开场站位——人走到桌边坐下后，开场的连线早就不对了。
  const axisAt = (time: number): [{ x: number; z: number }, { x: number; z: number }] => {
    if (pair.length < 2 || !poseAt) return line as [{ x: number; z: number }, { x: number; z: number }];
    return [poseAt(pair[0]!.id, time) ?? pair[0]!.position, poseAt(pair[1]!.id, time) ?? pair[1]!.position];
  };
  let [a, b] = axisAt(shots[0]?.start ?? 0);
  let length = Math.hypot(b.x - a.x, b.z - a.z);
  if (length < 0.2 && !poseAt) return [];
  const sideOf = (point: { x: number; z: number }) => ((b.x - a.x) * (point.z - a.z) - (b.z - a.z) * (point.x - a.x)) / length;
  const crossings: number[] = [];
  let lastSide = 0;
  for (const shot of shots) {
    const camera = active.get(shot.cameraId);
    if (!camera) continue;
    if (poseAt && pair.length >= 2) { [a, b] = axisAt(shot.start); length = Math.hypot(b.x - a.x, b.z - a.z); if (length < 0.2) continue; }
    const p = sampleSceneCamera(camera, shot.start).position;
    const distance = sideOf(p);
    // 行进线模式下，机位差不多顺着行进线看（离线的横向距离不到它到线上最近点距离的四分之一）就不算哪一侧。
    const along = Math.max(0, Math.min(length, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / length));
    const reach = Math.hypot(p.x - (a.x + (b.x - a.x) / length * along), p.z - (a.z + (b.z - a.z) / length * along));
    if (Math.abs(distance) < 0.3 || route && Math.abs(distance) < 0.25 * reach) continue;
    const side = Math.sign(distance);
    if (lastSide && side !== lastSide && !crossings.includes(shot.number)) crossings.push(shot.number);
    lastSide = side;
  }
  return crossings;
}

/**
 * 动线的运动轴：取动线上相距最远的两点（直线走就是起点到终点，来回踱步不会被起终点碰巧靠近带偏）；
 * 整条动线铺开不到3米（原地踱步、几步来回）或满场乱逛就没有运动方向（人横穿画面才有银幕方向），不判越轴。
 */
export function routeAxis(points: readonly { x: number; z: number }[]): [{ x: number; z: number }, { x: number; z: number }] | undefined {
  let best: [{ x: number; z: number }, { x: number; z: number }] | undefined, reach = 3;
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
    const length = Math.hypot(points[j]!.x - points[i]!.x, points[j]!.z - points[i]!.z);
    if (length >= reach) { reach = length; best = [points[i]!, points[j]!]; }
  }
  // 满院子乱逛（各点离这条线横向散开超过线长的35%）也没有一条行进线。
  if (best) {
    const [a, b] = best;
    const spread = Math.max(...points.map(point => Math.abs((b.x - a.x) * (point.z - a.z) - (b.z - a.z) * (point.x - a.x)) / reach));
    if (spread > reach * 0.35) return undefined;
  }
  return best;
}
/** 各人的动线点（起点＋路线点），给 findAxisCrossings 判断运动方向越轴。 */
export function getRouteAxes(document: Pick<SceneDocument, "life" | "objects" | "objectGroups">) {
  const routes = new Map<string, { x: number; z: number }[]>();
  for (const track of getPerformanceTracks(document.life, document.objects, document.objectGroups)) {
    if (track.enabled === false || routes.has(track.objectId)) continue;
    const object = document.objects.find(item => item.id === track.objectId);
    if (!object) continue;
    routes.set(track.objectId, [{ x: object.position.x, z: object.position.z }, ...track.points.map(point => ({ x: point[0]!, z: point[2]! }))]);
  }
  return routes;
}

export function getScriptCast(script: string) {
  const { names: speakers, beats } = readVisualScript(script);
  const approach = speakers.length === 2 && beats.some(beat => !beat.label && parseStageMove(beat.text, speakers)?.kind === "approach");
  return { speakers, spread: approach ? 1.6 : 0.8, radii: approach ? [3.2, 3, 2.2, 1.6, 1.2] : [1.6, 2.2, 1.2, 3] };
}

/**
 * ACT: 剧本选角（Agent 用；界面版另外用射线确认脚下和视线）。已有角色不动，缺少的才新建。
 * 单人面向视角，双人面对面（有走近动作时留起步距离），三人以上围半圆。
 */
export function castSpeakers(document: SceneDocument, script: string, focus: { x: number; z: number }, asset: SceneAsset, colors: readonly string[] = ["#b8433b", "#3f6fb5", "#d29a2e", "#4f8a4a", "#7d54a6", "#2f9aa0"]): { document: SceneDocument; ids: string[]; created: string[] } | undefined {
  const { speakers, spread, radii } = getScriptCast(script);
  if (!speakers.length) return;
  const people = document.objects.filter(object => object.visible && /person/i.test(object.asset.shape ?? ""));
  const found = speakers.map(name => people.find(object => object.name === name) ?? people.find(object => object.name.includes(name) || name.includes(object.name)));
  const missing = speakers.filter((_, index) => !found[index]);
  if (!missing.length) return { document, ids: found.map(object => object!.id), created: [] };
  const footprint = measureAssetFootprint(asset);
  if (!footprint) return;
  const known = found.filter((object): object is SceneObject => !!object);
  const anchor = known.length ? { x: known.reduce((sum, object) => sum + object.position.x, 0) / known.length, z: known.reduce((sum, object) => sum + object.position.z, 0) / known.length } : focus;
  const floor = known.length ? Math.max(...known.map(object => object.position.y)) : 0;
  const environment = (object: SceneObject) => {
    if (/内景|布景·|轿厢/.test(object.asset.name)) return true;
    const print = known.length ? measureAssetFootprint(object.asset) : undefined;
    return !!print && rectsOverlap(rectFor(print, object.position.x, object.position.z, object.rotation.y, object.scale.x, object.scale.z), { x: anchor.x, z: anchor.z, hw: 0.05, hd: 0.05, angle: 0 });
  };
  const occupancy = createOccupancy({ ...document, objects: document.objects.filter(object => !/person/i.test(object.asset.shape ?? "") && !environment(object)) });
  const half = (document.terrain?.size ?? 80) / 2 - 1;
  const placed = people.map(object => ({ x: object.position.x, z: object.position.z }));
  const free = (x: number, z: number) => Math.abs(x) < half && Math.abs(z) < half && !occupancy.blocked(rectFor(footprint, x, z, 0, 1, 1, 0.1)) && !placed.some(point => Math.hypot(point.x - x, point.z - z) < 0.6);
  const spots: { x: number; z: number }[] = [];
  if (known.length) {
    for (const _ of missing) {
      let spot: { x: number; z: number } | undefined;
      for (const radius of radii) for (let step = 0; step < 12 && !spot; step++) { const angle = step * Math.PI / 6; const x = anchor.x + Math.cos(angle) * radius, z = anchor.z + Math.sin(angle) * radius; if (free(x, z)) spot = { x, z }; }
      if (!spot) return;
      spots.push(spot); placed.push(spot);
    }
  } else {
    const count = missing.length;
    const offsets = count === 1 ? [{ x: 0, z: 0 }]
      : count === 2 ? [{ x: -spread, z: 0 }, { x: spread, z: 0 }]
      : Array.from({ length: count }, (_, index) => { const angle = Math.PI * (0.15 + 0.7 * index / (count - 1)); return { x: -Math.cos(angle) * 1.3, z: -Math.sin(angle) * 1.3 }; });
    let center: { x: number; z: number } | undefined;
    for (let ring = 0; ring <= 8 && !center; ring++) for (let step = 0; step < Math.max(1, ring * 6) && !center; step++) {
      const angle = step / Math.max(1, ring * 6) * Math.PI * 2;
      const at = { x: anchor.x + Math.cos(angle) * ring * 1.5, z: anchor.z + Math.sin(angle) * ring * 1.5 };
      if (offsets.every(offset => free(at.x + offset.x, at.z + offset.z))) center = at;
    }
    if (!center) return;
    for (const offset of offsets) spots.push({ x: center.x + offset.x, z: center.z + offset.z });
  }
  const target = speakers.length === 1 ? document.view.position : known.length ? anchor : { x: spots.reduce((sum, spot) => sum + spot.x, 0) / spots.length, z: spots.reduce((sum, spot) => sum + spot.z, 0) / spots.length };
  const objects = [...document.objects];
  const ids: string[] = [], created: string[] = [];
  let slot = 0;
  for (const [index, name] of speakers.entries()) {
    const existing = found[index];
    if (existing) { ids.push(existing.id); continue; }
    const spot = spots[slot++]!;
    const x = Math.round(spot.x * 100) / 100, z = Math.round(spot.z * 100) / 100;
    const object = createSceneObject(structuredClone(asset), { x, y: floor, z });
    object.name = name;
    object.height = floor;
    object.rotation = { x: 0, y: faceRotation(footprint, { x: target.x - x, z: target.z - z }), z: 0 };
    const used = new Set(objects.filter(item => item.asset.shape === "riggedPerson").map(item => item.color.toLowerCase()));
    object.color = colors.find(color => !used.has(color)) ?? colors[index % colors.length]!;
    objects.push(object);
    ids.push(object.id); created.push(name);
  }
  return { document: { ...document, objects }, ids, created };
}

export type StageMove = { mover: string; kind: "approach" | "exit"; target?: string; run: boolean };
/**
 * ACT: 舞台提示走位：动作行里“某人走到/走向/上前/逼近某人”“某人离开/转身离去/夺门而出”认成走位；
 * names 是场景里有的角色名（长名字优先匹配），动词前面最近的角色是走的人，动词后面的角色是走近的对象。冲、扑、跑、夺门按跑步速度。
 */
export function parseStageMove(text: string, names: readonly string[]): StageMove | undefined {
  const sorted = [...names].filter(Boolean).sort((a, b) => b.length - a.length);
  const found = (part: string) => sorted.filter(name => part.includes(name)).sort((a, b) => (part.lastIndexOf(b) + b.length) - (part.lastIndexOf(a) + a.length))[0];
  for (const [kind, pattern] of [["exit", exitVerbs], ["approach", approachVerbs]] as const) {
    const match = pattern.exec(text);
    if (!match) continue;
    const before = text.slice(0, match.index), after = text.slice(match.index + match[0].length);
    // 走的人：动词前面、同一小句里最近的角色名。
    const clause = before.split(/[，。；！？,;!?]/).at(-1) ?? "";
    const mover = found(clause) ?? found(before);
    if (!mover) continue;
    const destination = after.split(/[，。；！？,;!?]/)[0]!.trim();
    const target = kind === "approach" ? sorted.filter(name => name !== mover).map(name => ({ name, at: destination.indexOf(name) })).filter(hit => hit.at >= 0 && hit.at < 8).sort((a, b) => a.at - b.at)[0]?.name : undefined;
    // 明写了地点或未选中的目标，不能改成走向最近的路人。
    if (kind === "approach" && !target && destination && !/^(?:对方|他|她)(?:面前|身边|身旁)?$/.test(destination)) continue;
    return { mover, kind, ...(target ? { target } : {}), run: /冲|扑|跑|夺门/.test(match[0]) };
  }
  return undefined;
}

/**
 * ACT: 仅为没有动线的骨骼人物按剧本动作行添加走位和姿势，保留已有轨道。
 * 走近：停在对方面前1.6米；离开：背对其他人走开4米。步行1.35米/秒，跑3.5米/秒。人已经有别的动线（手排的、群演路人）就不动它；只给骨骼人物走位。
 */
function withStageMoves(document: SceneDocument, timing: ReturnType<typeof visualTiming>, script: string): Pick<SceneDocument, "life" | "timeline"> | undefined {
  const life = getSceneLife(document.life);
  const people = document.objects.filter(object => object.visible && /^(riggedPerson|person)$/.test(object.asset.shape ?? ""));
  if (!people.length) return;
  const byName = (name: string) => people.find(object => object.name === name) ?? people.find(object => object.name.startsWith(name));
  const { starts } = timing;
  const { names: speakers, beats } = readVisualScript(script);
  const names = [...new Set([...speakers, ...people.map(object => object.name)])].filter(name => byName(name));
  const speakerIds = new Set(speakers.map(name => byName(name)?.id).filter(Boolean));
  const where = new Map(people.map(object => [object.id, { x: object.position.x, y: object.position.y, z: object.position.z }]));
  const moves = new Map<string, PerformanceClip[]>();
  const solo = speakers.length === 1 ? speakers[0] : !speakers.length && people.length === 1 ? people[0]!.name : undefined;
  for (const [index, line] of beats.entries()) {
    if (line.label) continue;
    const text = solo && visualVerb.exec(line.text)?.index === 0 ? solo + line.text : line.text;
    const move = parseStageMove(text, names);
    const actor = move?.mover ?? line.actor ?? solo;
    const mover = actor && byName(actor);
    if (!mover || mover.asset.shape !== "riggedPerson" || life.tracks?.some(track => track.objectId === mover.id)) continue;
    const at = starts[index]!;
    const clips = moves.get(mover.id) ?? [];
    if (clips.length && clips.at(-1)!.start >= at) continue;
    let next = index + 1;
    while (next < beats.length && starts[next] === at) next++;
    const span = round(starts[next]! - at);
    if (!move) {
      const word = text.match(poseVerbs)?.[0];
      const preset = word && findMotionPreset(word);
      if (!preset) continue;
      const seconds = preset.seconds;
      const lead = round(Math.min(0.25, Math.max(0, span - seconds) / 2));
      const rate = Math.min(8, Math.max(1, seconds / span));
      clips.push({ id: crypto.randomUUID(), name: preset.name, kind: "pose", start: round(at + lead), sourceDuration: seconds, sourceIn: 0, sourceOut: Math.min(seconds, span * 8), rate, motion: preset.build(seconds) });
      moves.set(mover.id, clips);
      continue;
    }
    const from = where.get(mover.id)!;
    let to: { x: number; y: number; z: number } | undefined;
    if (move.kind === "approach") {
      const others = people.filter(object => object.id !== mover.id && speakerIds.has(object.id));
      const target = move.target ? byName(move.target) : others.map(object => ({ object, at: where.get(object.id)! })).sort((a, b) => Math.hypot(a.at.x - from.x, a.at.z - from.z) - Math.hypot(b.at.x - from.x, b.at.z - from.z))[0]?.object;
      const point = target && where.get(target.id);
      if (!point) continue;
      const gap = Math.hypot(from.x - point.x, from.z - point.z);
      // 停在对方面前1.6米（说话的距离；再近导航起步会卡在对方身边，后面的离开走不动）；本来就在2.2米内不用走。
      if (gap < 2.2) continue;
      to = { x: point.x + (from.x - point.x) / gap * 1.6, y: from.y, z: point.z + (from.z - point.z) / gap * 1.6 };
    } else {
      // 背离的是对戏的人，不是满屋的群演。
      const others = people.filter(object => object.id !== mover.id && speakerIds.has(object.id)).map(object => where.get(object.id)!);
      const center = others.length ? { x: others.reduce((sum, point) => sum + point.x, 0) / others.length, z: others.reduce((sum, point) => sum + point.z, 0) / others.length } : { x: from.x, z: from.z - 1 };
      const away = { x: from.x - center.x, z: from.z - center.z }, length = Math.hypot(away.x, away.z) || 1;
      to = { x: from.x + away.x / length * 4, y: from.y, z: from.z + away.z / length * 4 };
    }
    const seconds = round(Math.min(span, Math.max(0.5, Math.hypot(to.x - from.x, to.z - from.z) / (move.run ? 3.5 : 1.35))));
    clips.push({ id: crypto.randomUUID(), name: move.kind === "exit" ? "离开" : "走近", kind: "move", start: at, sourceDuration: seconds, sourceIn: 0, sourceOut: seconds, rate: 1, points: [[round(from.x), round(from.y), round(from.z)], [round(to.x), round(to.y), round(to.z)]] });
    moves.set(mover.id, clips);
    where.set(mover.id, to);
  }
  if (!moves.size) return;
  const tracks = [...(life.tracks ?? [])];
  for (const [objectId, clips] of moves) {
    if (tracks.length >= 240) throw new Error("演绎动线总数不能超过240条");
    const person = people.find(object => object.id === objectId)!;
    tracks.push({ id: crypto.randomUUID(), objectId, name: `走位·${person.name}`.slice(0, 160), points: [[person.position.x, person.position.y, person.position.z]], clips });
  }
  return { life: { ...life, enabled: true, tracks }, timeline: document.timeline };
}
