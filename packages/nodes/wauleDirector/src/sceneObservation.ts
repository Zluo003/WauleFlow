import { createSceneViewport } from "./sceneViewport";
import {
  filmFormats,
  getCameraBasis,
  getCameraShotAt,
  getCamerasDuration,
  getFilmFrameHeight,
  getProgramSegments,
  numberProgramSegments,
  sampleSceneCamera,
  type CameraFraming,
  type CameraShot,
  type CameraTracking,
  type SceneCamera,
} from "./cameraDocument";
import type { SceneAsset, SceneDocument } from "./sceneDocument";
import { measureAssetSize } from "./setDressing";
import { findAxisCrossings, getRouteAxes } from "./shotCoverage";
import type { AgentContent, AgentToolResult } from "./singleAgent";
import { footprintOf, sightProbeFor, type StageGeometry } from "./stageSeats";
import { stagePoseAt } from "./stageShots";

type SceneViewport = ReturnType<typeof createSceneViewport>;

export function createSceneObserver(loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal, scoutSpace = false) {
  let canvas: HTMLCanvasElement | undefined;
  let viewport: SceneViewport | undefined;
  let currentSignature = "";
  let viewportError = "";
  let disposed = false;
  let pending: Promise<unknown> = Promise.resolve();

  function releaseViewport() {
    viewport?.dispose();
    viewport = undefined;
    canvas?.remove();
    canvas = undefined;
    currentSignature = "";
    viewportError = "";
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", dispose);
    releaseViewport();
  }
  signal.addEventListener("abort", dispose, { once: true });

  function read<T>(document: SceneDocument, operationSignal: AbortSignal | undefined, consume: (value: SceneViewport, operation: AbortSignal) => T | Promise<T>): Promise<T> {
    const operation = operationSignal ? AbortSignal.any([signal, operationSignal]) : signal;
    const result = pending.then(async () => {
      operation.throwIfAborted();
      if (disposed) throw new Error("场景观察会话已结束");
      let rejectAborted: (reason: unknown) => void = () => {};
      const aborted = new Promise<never>((_resolve, reject) => { rejectAborted = reject; });
      const abort = () => { rejectAborted(operation.reason); dispose(); };
      operation.addEventListener("abort", abort, { once: true });
      try {
        const signature = JSON.stringify(document);
        if (!viewport) {
          canvas = window.document.createElement("canvas");
          Object.assign(canvas.style, { position: "fixed", left: "-10000px", top: "0", width: "960px", height: "540px", pointerEvents: "none" });
          canvas.setAttribute("aria-hidden", "true");
          window.document.body.append(canvas);
          viewport = createSceneViewport(canvas, {
            document: { ...document, gridVisible: false }, loadModel, showHelpers: false, pixelRatio: 1, autoRender: false, globalFilmFormat: false,
            onSelect: () => {}, onTransform: () => {},
            onViewChange: () => {}, onError: message => { viewportError = message; },
          });
        } else if (signature !== currentSignature) viewport.sync({ ...document, gridVisible: false });
        await Promise.race([viewport.whenReady(), aborted]);
        operation.throwIfAborted();
        if (viewportError) throw new Error(viewportError);
        currentSignature = signature;
        const value = await Promise.race([Promise.resolve(consume(viewport, operation)), aborted]);
        if (viewportError) throw new Error(viewportError);
        return value;
      } catch (error) {
        releaseViewport();
        throw error;
      } finally { operation.removeEventListener("abort", abort); }
    });
    pending = result.catch(() => {});
    return result;
  }
  return {
    stageProbe: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, value => value.createStageProbe()),
    inspect: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, value => value.getLifePlanningContext()),
    observe: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, (value, operation) => captureObservation(value, document, operation, scoutSpace)),
    contactSheet: (document: SceneDocument, options?: ShotContactSheetCaptureOptions, operationSignal?: AbortSignal) =>
      read(document, operationSignal, (value, operation) => captureShotContactSheet(value, document, { ...options, signal: operation })),
    dispose,
  };
}

export async function inspectLifeScene(document: SceneDocument, loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal) {
  const observer = createSceneObserver(loadModel, signal);
  try { return await observer.inspect(document); } finally { observer.dispose(); }
}

export async function observeScene(document: SceneDocument, loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal): Promise<AgentToolResult> {
  const observer = createSceneObserver(loadModel, signal);
  try { return await observer.observe(document); } finally { observer.dispose(); }
}

export async function observeShotContactSheet(
  document: SceneDocument,
  loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>,
  signal: AbortSignal,
  options?: ShotContactSheetCaptureOptions,
): Promise<ShotContactSheetResult> {
  const observer = createSceneObserver(loadModel, signal);
  try { return await observer.contactSheet(document, options, signal); } finally { observer.dispose(); }
}

function encodeObservationImage(canvas: HTMLCanvasElement) {
  const data = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  if (!data || data.length > 2 * 1024 * 1024) throw new Error("场景观察图片超过大小限制");
  return { data, width: canvas.width, height: canvas.height };
}

function round2(value: number) { return Math.round(value * 100) / 100; }

/** 计算全局斜高角鸟瞰 framing：优先采用视口真实三维包围盒（含 Kiln/GLB 模型），与主摄像机同侧偏斜 35°、俯角 42°，避免被背侧墙遮挡室内布局或切掉大型地标。 */
function buildOverviewFraming(
  document: SceneDocument,
  reference?: CameraFraming,
  measuredBounds?: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
): CameraFraming {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  if (measuredBounds
    && Number.isFinite(measuredBounds.min.x) && Number.isFinite(measuredBounds.max.x)
    && Number.isFinite(measuredBounds.min.y) && Number.isFinite(measuredBounds.max.y)
    && Number.isFinite(measuredBounds.min.z) && Number.isFinite(measuredBounds.max.z)) {
    minX = measuredBounds.min.x; maxX = measuredBounds.max.x;
    minY = measuredBounds.min.y; maxY = measuredBounds.max.y;
    minZ = measuredBounds.min.z; maxZ = measuredBounds.max.z;
  } else {
    const visible = document.objects.filter(object => object.visible);
    for (const object of visible) {
      const size = measureAssetSize(object.asset);
      const hw = (size ? size.width * Math.abs(object.scale.x) : 1) / 2;
      const hd = (size ? size.depth * Math.abs(object.scale.z) : 1) / 2;
      const h = size ? size.height * Math.abs(object.scale.y) : 1.5;
      const baseY = object.height ?? object.position.y;
      minX = Math.min(minX, object.position.x - hw);
      maxX = Math.max(maxX, object.position.x + hw);
      minZ = Math.min(minZ, object.position.z - hd);
      maxZ = Math.max(maxZ, object.position.z + hd);
      minY = Math.min(minY, baseY);
      maxY = Math.max(maxY, baseY + h);
    }
  }
  const hasBounds = Number.isFinite(minX) && Number.isFinite(maxX);
  const target = hasBounds
    ? { x: round2((minX + maxX) / 2), y: round2(minY + Math.min(8, (maxY - minY) * 0.35)), z: round2((minZ + maxZ) / 2) }
    : reference ? { x: round2(reference.target.x), y: round2(reference.target.y), z: round2(reference.target.z) } : { x: 0, y: 0.8, z: 0 };
  const spanX = hasBounds ? maxX - minX : 10;
  const spanZ = hasBounds ? maxZ - minZ : 10;
  const spanY = hasBounds ? maxY - minY : 4;
  const radius = Math.max(4, Math.hypot(spanX / 2, spanZ / 2, spanY / 2));
  // 沿参考机位来向偏转 35°（无参考机位时从南偏东方向俯瞰），确保三面墙敞开侧朝向鸟瞰机位。
  let dx = 0.57, dz = 0.82;
  if (reference) {
    const rx = reference.position.x - reference.target.x;
    const rz = reference.position.z - reference.target.z;
    const len = Math.hypot(rx, rz);
    if (len > 0.1) {
      const ux = rx / len, uz = rz / len;
      const angle = 35 * Math.PI / 180;
      dx = ux * Math.cos(angle) - uz * Math.sin(angle);
      dz = ux * Math.sin(angle) + uz * Math.cos(angle);
    }
  }
  const distance = Math.max(10, Math.min(260, radius * 2.15));
  const elevation = 42 * Math.PI / 180;
  const horiz = distance * Math.cos(elevation);
  const vertical = distance * Math.sin(elevation);
  return {
    position: { x: round2(target.x + dx * horiz), y: round2(target.y + vertical), z: round2(target.z + dz * horiz) },
    target,
    focalLength: 35,
  };
}

function shouldAutoOverview(view: SceneDocument["view"], primary: CameraFraming) {
  const camDistance = Math.hypot(view.position.x - primary.position.x, view.position.y - primary.position.y, view.position.z - primary.position.z);
  const horiz = Math.hypot(view.position.x - view.target.x, view.position.z - view.target.z);
  const pitchDeg = Math.atan2(view.position.y - view.target.y, Math.max(0.01, horiz)) * 180 / Math.PI;
  return camDistance < 3.5 || pitchDeg < 22;
}

// ACT: 从主机位向画内寻找可见的空点，再从侧方或对面拍向该点。只勘景，不增改用户机位或时间线。
// 射线只校验视线和机位中心，不能代替对整幅画面和画外推断的视觉复核。
function scoutFraming(primary: CameraFraming, probe: ReturnType<SceneViewport["createStageProbe"]>, reverse: boolean): CameraFraming | undefined {
  const { position, target } = primary;
  const dx = target.x - position.x, dz = target.z - position.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 0.1 || probe.inside(position.x, position.y, position.z)) return;
  const ux = dx / distance, uz = dz / distance;
  const reach = Math.min(8, Math.max(2, distance));
  for (const offset of [0.55, 0.35, 0.2]) {
    const aim = { x: position.x + ux * reach * offset, y: position.y, z: position.z + uz * reach * offset };
    if (probe.inside(aim.x, aim.y, aim.z) || probe.sight(position, aim) || probe.sight(aim, position)) continue;
    for (const scale of [0.8, 0.5, 0.3, 0.16]) {
      for (const side of reverse ? [1] : [1, -1]) {
        const x = round2(aim.x + (reverse ? ux : -uz * side) * reach * scale);
        const z = round2(aim.z + (reverse ? uz : ux * side) * reach * scale);
        const eye = { x, y: position.y, z };
        if (!probe.inside(x, eye.y, z) && !probe.sight(aim, eye) && !probe.sight(eye, aim)) {
          return { position: eye, target: aim, focalLength: 22 };
        }
      }
    }
  }
}

async function captureObservation(viewport: SceneViewport, document: SceneDocument, signal: AbortSignal, scoutSpace: boolean) {
  const terrainQuality = viewport.getTerrainRenderQuality();
  // 载入并落地后的真实摆放：互相穿插的物体和被托在半空的物体，Agent据此平移修正。
  const placement = viewport.getPlacementReport();
  // 导航后走不到的动线路径点（比如点落在楼下地面、屋顶上，或楼梯门洞不通）。
  const routes = viewport.getRouteReport();
  const lifeStatus = viewport.getLifeStatus();
  const terrainNotice = terrainQuality === "basic" ? "当前设备使用轻量地貌材质，本图可核对布局与颜色，不能作为精细凹凸和反光效果的验收。" : undefined;
  const visibleObjects = document.objects.filter(object => object.visible).length;

  const enabledCameras = (document.cameras ?? []).filter(camera => camera.enabled !== false);
  const primaryCamera = enabledCameras.find(camera => camera.id === "refCam1") ?? enabledCameras.find(camera => /参考机位|主视角/.test(camera.name)) ?? enabledCameras[0];
  const views: { index: number; kind: string; width: number; height: number; frame?: CameraFraming; description: string; cameraId?: string; cameraName?: string; autoFramed?: boolean }[] = [];
  const content: AgentContent[] = [];
  const warnings: string[] = [];
  let canvas: HTMLCanvasElement | undefined;
  async function capture(kind: string, frame: CameraFraming | undefined, description: string, extra: { cameraId?: string; cameraName?: string; autoFramed?: boolean } = {}) {
    signal.throwIfAborted();
    canvas = await viewport.captureCanvas(frame, kind === "side" || kind === "reverse" ? 720 : 960, canvas);
    signal.throwIfAborted();
    const { data, width, height } = encodeObservationImage(canvas);
    views.push({ index: views.length + 1, kind, width, height, frame, description, ...extra });
    content.push({ type: "image", data, mimeType: "image/jpeg" });
  }
  viewport.beginCaptureBatch();
  try {
    if (!primaryCamera) {
      await capture("editorView", undefined, "当前编辑视角，不是已匹配的参考机位");
      if (scoutSpace) warnings.push("没有启用的机位，尚不能核验参考构图与反拍；请先设置参考机位。");
    } else {
      await capture("camera", primaryCamera.frame, `机位「${primaryCamera.name}」成片画幅取景；核对透视、主体占比、左右位置与前后遮挡。`, { cameraId: primaryCamera.id, cameraName: primaryCamera.name });
      if (scoutSpace) {
        const probe = viewport.createStageProbe();
        for (const reverse of [false, true]) {
          const frame = scoutFraming(primaryCamera.frame, probe, reverse);
          const label = reverse ? "反拍" : "侧拍";
          if (frame) await capture(reverse ? "reverse" : "side", frame, `${label}勘景，检查主视角外的空间、陈设背侧和通道，不进入成片。`);
          else warnings.push(`${label}未找到可用的水平视线，未核验此方向；请检查主机位及周围遮挡。`);
        }
      } else {
        const autoFramed = shouldAutoOverview(document.view, primaryCamera.frame);
        await capture("overview", autoFramed ? buildOverviewFraming(document, primaryCamera.frame) : undefined, "斜高角观察，检查整体布局与空间尺度。", { autoFramed });
      }
    }
  } finally { viewport.endCaptureBatch(); }
  const { width, height } = views[0]!;
  const details = { loaded: true, source: "browserWebGl", terrainQuality, terrainNotice, width, height, visibleObjects, views, ...(warnings.length ? { warnings } : {}), placement, routes, lifeStatus };
  return { content: [{ type: "text", text: JSON.stringify(details) }, ...content], details } satisfies AgentToolResult;
}

// ---------- 成片剪辑语法诊断与导演审片联板 ----------

export type ShotAuditIssueCode =
  | "jumpCut30"
  | "axisCross180"
  | "tooShort"
  | "subjectOutOfSafeFrame"
  | "sightBlocked";

export type ShotAuditSeverity = "warning" | "error";

export type ShotAuditIssue = {
  code: ShotAuditIssueCode;
  severity: ShotAuditSeverity;
  shotNumber: number;
  cameraId: string;
  cameraName: string;
  shotId?: string;
  time: number;
  message: string;
  metrics?: Record<string, number | string>;
};

export type AuditedProgramShot = {
  number: number;
  cameraId: string;
  cameraName: string;
  shotId?: string;
  start: number;
  end: number;
  duration: number;
  focalLength: number;
  note?: string;
  subjectId?: string;
  issues: ShotAuditIssue[];
};

export type ProgramShotAuditReport = {
  duration: number;
  shotCount: number;
  passed: boolean;
  errorCount: number;
  warningCount: number;
  shots: AuditedProgramShot[];
  issues: ShotAuditIssue[];
  summary: string;
};

export type AuditProgramShotsOptions = {
  /** 成片总时长（秒），缺省时取所有启用机位最晚镜头结束时间。 */
  duration?: number;
  /** 视口真实几何探针（含导入 GLB）；缺省时退回内存 sightProbeFor。 */
  geometry?: StageGeometry;
  /** 自定义视线遮挡检测函数（优先于 geometry）。 */
  sight?: (aim: { x: number; y: number; z: number }, camera: { x: number; y: number; z: number }) => boolean;
  /** 过短碎镜阈值（秒），默认 0.8 秒。 */
  minDurationSeconds?: number;
  /** 画幅安全区 NDC 上限（默认 0.82，约距画面四边留出 9% 安全区）。 */
  safeFrameLimit?: number;
  /** 每镜采样点进度，默认 [0.1, 0.5, 0.9]（入/中/出点）。 */
  samplePoints?: readonly number[];
  /** 是否执行视线遮挡三维射线检测，默认 true。 */
  checkSight?: boolean;
};

export type ShotContactSheetFrameInput = {
  label?: string;
  time: number;
  image: CanvasImageSource | Blob | string;
  flagged?: boolean;
};

export type ShotContactSheetEntry = {
  shotNumber: number;
  cameraName: string;
  start: number;
  end: number;
  focalLength?: number;
  note?: string;
  warnings?: readonly string[];
  issues?: readonly ShotAuditIssue[];
  frames: readonly ShotContactSheetFrameInput[];
};

export type ShotContactSheetOptions = {
  title?: string;
  subtitle?: string;
  aspect?: number;
  tileWidth?: number;
  maxWidth?: number;
  showRuleOfThirds?: boolean;
  mimeType?: "image/jpeg" | "image/png";
  quality?: number;
  signal?: AbortSignal;
};

export type ShotContactSheetCaptureOptions = ShotContactSheetOptions & AuditProgramShotsOptions & {
  /** 联板最多抽取镜头数（防止超长镜头表画布过大），默认 24。 */
  maxShots?: number;
};

export type ShotContactSheetResult = {
  dataUrl: string;
  data: string;
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
  audit: ProgramShotAuditReport;
  shots: {
    shotNumber: number;
    cameraId: string;
    cameraName: string;
    start: number;
    end: number;
    sampleTimes: number[];
    issues: ShotAuditIssue[];
  }[];
};

type ProgramShotSlice = {
  number: number;
  camera: SceneCamera;
  shot?: CameraShot;
  start: number;
  end: number;
  subjectId?: string;
};

const defaultAuditSamples = [0.1, 0.5, 0.9] as const;
const sampleSlotNames = ["入点", "中点", "出点"] as const;
const sampleSlotShortLabels = ["IN", "MID", "OUT"] as const;
const issueBadgeLabels: Record<ShotAuditIssueCode, string> = {
  jumpCut30: "30°跳切",
  axisCross180: "180°越轴",
  tooShort: "过短碎镜",
  subjectOutOfSafeFrame: "偏离安全区",
  sightBlocked: "视线遮挡",
};

function formatClock(seconds: number) {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(1).padStart(4, "0");
  return `${String(mins).padStart(2, "0")}:${secs}`;
}

function collectProgramSlices(document: SceneDocument, overrideDuration?: number): { slices: ProgramShotSlice[]; duration: number; segmentsWithNumber: { number: number; cameraId: string; start: number; end: number }[]; enabledCameras: SceneCamera[] } {
  const enabledCameras = (document.cameras ?? []).filter(camera => camera.enabled !== false);
  const autoDuration = getCamerasDuration(enabledCameras);
  const duration = overrideDuration && overrideDuration > 0 ? overrideDuration : autoDuration;
  if (!enabledCameras.length || duration <= 0) {
    return { slices: [], duration: Math.max(0, duration), segmentsWithNumber: [], enabledCameras };
  }
  const segments = getProgramSegments(enabledCameras, duration);
  const numbers = numberProgramSegments(enabledCameras, segments);
  const segmentsWithNumber = segments.map((segment, index) => ({
    number: numbers[index]!,
    cameraId: segment.cameraId,
    start: segment.start,
    end: segment.end,
  }));
  const slices: ProgramShotSlice[] = [];
  for (const segment of segmentsWithNumber) {
    const last = slices.at(-1);
    if (last && last.number === segment.number) {
      last.end = segment.end;
      continue;
    }
    const camera = enabledCameras.find(item => item.id === segment.cameraId);
    if (!camera) continue;
    const mid = (segment.start + segment.end) / 2;
    const shot = getCameraShotAt(camera, mid);
    const track = shot?.track ?? camera.track;
    slices.push({
      number: segment.number,
      camera,
      shot,
      start: segment.start,
      end: segment.end,
      subjectId: track?.objectId,
    });
  }
  return { slices, duration, segmentsWithNumber, enabledCameras };
}

function resolveDocumentTrackAt(document: SceneDocument, track: CameraTracking, time: number): { x: number; y: number; z: number } | undefined {
  if (!track.objectId) return track.point ? { ...track.point } : undefined;
  const object = document.objects.find(item => item.id === track.objectId);
  if (!object) return undefined;
  const pose = stagePoseAt(document, object.id, time);
  const baseX = pose ? pose.at.x : object.position.x;
  const baseY = pose ? pose.y : object.position.y;
  const baseZ = pose ? pose.at.z : object.position.z;
  const height = (footprintOf(object.asset)?.height ?? 1.75) * Math.abs(object.scale.y);
  if (!track.point) return { x: baseX, y: baseY + height * 0.85, z: baseZ };
  const yaw = pose ? Math.atan2(pose.facing.x, pose.facing.z) : object.rotation.y * Math.PI / 180;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const lx = track.point.x;
  const ly = track.point.y;
  const lz = track.point.z;
  return {
    x: baseX + lx * cos + lz * sin,
    y: baseY + ly,
    z: baseZ - lx * sin + lz * cos,
  };
}

function projectPointToNdc(pose: CameraFraming, point: { x: number; y: number; z: number }, aspect: number) {
  const { forward, right, up } = getCameraBasis(pose);
  const vx = point.x - pose.position.x;
  const vy = point.y - pose.position.y;
  const vz = point.z - pose.position.z;
  const depth = vx * forward.x + vy * forward.y + vz * forward.z;
  if (depth <= 0.15) return { depth, ndcX: Infinity, ndcY: Infinity };
  let localX = vx * right.x + vy * right.y + vz * right.z;
  let localY = vx * up.x + vy * up.y + vz * up.z;
  // 存在荷兰角横滚时将屏幕坐标逆旋至真实画框方向。
  const rollRad = (pose.roll ?? 0) * Math.PI / 180;
  if (Math.abs(rollRad) > 1e-4) {
    const cos = Math.cos(-rollRad);
    const sin = Math.sin(-rollRad);
    const rx = localX * cos - localY * sin;
    const ry = localX * sin + localY * cos;
    localX = rx;
    localY = ry;
  }
  const tanHalfV = getFilmFrameHeight(aspect) / (2 * Math.max(12, pose.focalLength));
  const tanHalfH = tanHalfV * aspect;
  return {
    depth,
    ndcX: localX / (depth * tanHalfH),
    ndcY: localY / (depth * tanHalfV),
  };
}

function pointDistance3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * 成片剪辑语法诊断：
 * 检测连续镜头 30° 跳切、180° 越轴、过短碎镜、主体偏离画幅安全区与视线遮挡，
 * 输出逐镜与汇总告警供导演审片联板、holodeckAgent 与 worldSubmit 接入。
 */
export function auditProgramShots(document: SceneDocument, options: AuditProgramShotsOptions = {}): ProgramShotAuditReport {
  const { slices, duration, segmentsWithNumber, enabledCameras } = collectProgramSlices(document, options.duration);
  const minDuration = options.minDurationSeconds ?? 0.8;
  const safeLimit = Math.min(0.98, Math.max(0.5, options.safeFrameLimit ?? 0.82));
  const samplePoints = options.samplePoints?.length ? options.samplePoints : defaultAuditSamples;
  const aspect = filmFormats[document.film?.format ?? "16:9"] ?? 16 / 9;
  const checkSight = options.checkSight !== false;
  const sight = checkSight ? (options.sight ?? sightProbeFor(document, options.geometry)) : undefined;

  const resolveAt = (track: CameraTracking, time: number) => resolveDocumentTrackAt(document, track, time);
  const sampleAt = (camera: SceneCamera, time: number) =>
    sampleSceneCamera(camera, time, item => resolveAt(item, time), { resolveAt });

  // 180° 越轴检测：先走全片主轴线规则（含双人对话与单人行进线）。
  const axisCrossNumbers = new Set(
    findAxisCrossings(
      document.objects,
      enabledCameras,
      segmentsWithNumber,
      getRouteAxes(document),
      (objectId, time) => stagePoseAt(document, objectId, time)?.at,
    ),
  );

  const auditedShots: AuditedProgramShot[] = [];
  const allIssues: ShotAuditIssue[] = [];

  for (let index = 0; index < slices.length; index++) {
    const slice = slices[index]!;
    const shotDuration = Math.max(0, slice.end - slice.start);
    const midTime = slice.start + shotDuration * 0.5;
    const midPose = sampleAt(slice.camera, midTime);
    const shotIssues: ShotAuditIssue[] = [];
    const pushIssue = (issue: ShotAuditIssue) => {
      shotIssues.push(issue);
      allIssues.push(issue);
    };

    // 1. 过短碎镜检测
    if (shotDuration < minDuration - 1e-4) {
      pushIssue({
        code: "tooShort",
        severity: shotDuration < 0.4 ? "error" : "warning",
        shotNumber: slice.number,
        cameraId: slice.camera.id,
        cameraName: slice.camera.name,
        ...(slice.shot ? { shotId: slice.shot.id } : {}),
        time: round2(slice.start),
        message: `第${slice.number}镜时长仅 ${round2(shotDuration)} 秒（低于 ${round2(minDuration)} 秒），属于过短碎镜`,
        metrics: { duration: round2(shotDuration), minDuration: round2(minDuration) },
      });
    }

    // 2. 180° 越轴检测（全片规则 + 相邻双人互动对补充）
    let axisFlagged = axisCrossNumbers.has(slice.number);
    if (!axisFlagged && index > 0) {
      const prev = slices[index - 1]!;
      if (slice.start - prev.end <= 0.15 && prev.subjectId && slice.subjectId && prev.subjectId !== slice.subjectId) {
        const cutTime = slice.start;
        const posA = stagePoseAt(document, prev.subjectId, cutTime)?.at;
        const posB = stagePoseAt(document, slice.subjectId, cutTime)?.at;
        if (posA && posB) {
          const span = Math.hypot(posB.x - posA.x, posB.z - posA.z);
          if (span >= 0.4 && span <= 8) {
            const posePrev = sampleAt(prev.camera, Math.max(prev.start, prev.end - 0.04));
            const poseCurr = sampleAt(slice.camera, Math.min(slice.end, slice.start + 0.04));
            const side = (p: { x: number; z: number }) => ((posB.x - posA.x) * (p.z - posA.z) - (posB.z - posA.z) * (p.x - posA.x)) / span;
            const sPrev = side(posePrev.position);
            const sCurr = side(poseCurr.position);
            if (Math.abs(sPrev) >= 0.35 && Math.abs(sCurr) >= 0.35 && Math.sign(sPrev) !== Math.sign(sCurr)) {
              axisFlagged = true;
            }
          }
        }
      }
    }
    if (axisFlagged) {
      pushIssue({
        code: "axisCross180",
        severity: "error",
        shotNumber: slice.number,
        cameraId: slice.camera.id,
        cameraName: slice.camera.name,
        ...(slice.shot ? { shotId: slice.shot.id } : {}),
        time: round2(slice.start),
        message: `第${slice.number}镜相对上一镜跨越 180° 关系轴线，画面左右朝向可能反转`,
      });
    }

    // 3. 连续镜头 30° 跳切检测
    if (index > 0) {
      const prev = slices[index - 1]!;
      if (slice.start - prev.end <= 0.15) {
        const poseA = sampleAt(prev.camera, Math.max(prev.start, prev.end - 0.04));
        const poseB = sampleAt(slice.camera, Math.min(slice.end, slice.start + 0.04));
        const sameSubject =
          (!!prev.subjectId && prev.subjectId === slice.subjectId) ||
          pointDistance3(poseA.target, poseB.target) <= 1.2;
        if (sameSubject) {
          const distA = Math.max(0.05, pointDistance3(poseA.position, poseA.target));
          const distB = Math.max(0.05, pointDistance3(poseB.position, poseB.target));
          const uxA = (poseA.position.x - poseA.target.x) / distA;
          const uyA = (poseA.position.y - poseA.target.y) / distA;
          const uzA = (poseA.position.z - poseA.target.z) / distA;
          const uxB = (poseB.position.x - poseB.target.x) / distB;
          const uyB = (poseB.position.y - poseB.target.y) / distB;
          const uzB = (poseB.position.z - poseB.target.z) / distB;
          const dot = Math.max(-1, Math.min(1, uxA * uxB + uyA * uyB + uzA * uzB));
          const angleDeg = Math.acos(dot) * 180 / Math.PI;
          const scaleA = distA / Math.max(12, poseA.focalLength);
          const scaleB = distB / Math.max(12, poseB.focalLength);
          const sizeRatio = Math.max(scaleA, scaleB) / Math.max(1e-4, Math.min(scaleA, scaleB));
          if (angleDeg < 30 && sizeRatio < 1.55) {
            pushIssue({
              code: "jumpCut30",
              severity: "warning",
              shotNumber: slice.number,
              cameraId: slice.camera.id,
              cameraName: slice.camera.name,
              ...(slice.shot ? { shotId: slice.shot.id } : {}),
              time: round2(slice.start),
              message: `第${slice.number}镜与第${prev.number}镜同主体机位夹角仅 ${round2(angleDeg)}° 且景别接近（倍率 ${round2(sizeRatio)}×），疑似 30° 跳切`,
              metrics: { angleDeg: round2(angleDeg), sizeRatio: round2(sizeRatio), previousShot: prev.number },
            });
          }
        }
      }
    }

    // 4 & 5. 入/中/出点画幅安全区与视线遮挡检测
    const track = slice.shot?.track ?? slice.camera.track;
    let worstFrame: { severity: ShotAuditSeverity; time: number; slot: string; ndcX: number; ndcY: number; depth: number; score: number } | undefined;
    const blockedSlots: string[] = [];
    let firstBlockedTime: number | undefined;

    for (let sampleIdx = 0; sampleIdx < samplePoints.length; sampleIdx++) {
      const progress = Math.max(0, Math.min(1, samplePoints[sampleIdx]!));
      const sampleTime = slice.start + shotDuration * progress;
      const slotName = sampleSlotNames[sampleIdx] ?? `${Math.round(progress * 100)}%`;
      const pose = sampleAt(slice.camera, sampleTime);
      const subjectPoint = track ? resolveAt(track, sampleTime) : undefined;
      const aimPoint = subjectPoint ?? pose.target;

      if (subjectPoint) {
        const projected = projectPointToNdc(pose, subjectPoint, aspect);
        const absX = Math.abs(projected.ndcX);
        const absY = Math.abs(projected.ndcY);
        const edge = Math.max(absX, absY);
        if (projected.depth <= 0.15 || edge > safeLimit) {
          const outOfFrame = projected.depth <= 0.15 || edge > 1;
          const score = projected.depth <= 0.15 ? 10 : edge;
          if (!worstFrame || score > worstFrame.score) {
            worstFrame = {
              severity: outOfFrame ? "error" : "warning",
              time: sampleTime,
              slot: slotName,
              ndcX: projected.ndcX,
              ndcY: projected.ndcY,
              depth: projected.depth,
              score,
            };
          }
        }
      }

      if (sight && sight(aimPoint, pose.position)) {
        blockedSlots.push(slotName);
        if (firstBlockedTime === undefined) firstBlockedTime = sampleTime;
      }
    }

    if (worstFrame) {
      const out = worstFrame.severity === "error";
      pushIssue({
        code: "subjectOutOfSafeFrame",
        severity: worstFrame.severity,
        shotNumber: slice.number,
        cameraId: slice.camera.id,
        cameraName: slice.camera.name,
        ...(slice.shot ? { shotId: slice.shot.id } : {}),
        time: round2(worstFrame.time),
        message: out
          ? `第${slice.number}镜${worstFrame.slot}主体已出画或穿镜`
          : `第${slice.number}镜${worstFrame.slot}主体偏离画幅安全区（屏幕位置 ${round2(worstFrame.ndcX)}, ${round2(worstFrame.ndcY)}）`,
        metrics: {
          slot: worstFrame.slot,
          ndcX: Number.isFinite(worstFrame.ndcX) ? round2(worstFrame.ndcX) : 999,
          ndcY: Number.isFinite(worstFrame.ndcY) ? round2(worstFrame.ndcY) : 999,
        },
      });
    }

    if (blockedSlots.length && firstBlockedTime !== undefined) {
      pushIssue({
        code: "sightBlocked",
        severity: "error",
        shotNumber: slice.number,
        cameraId: slice.camera.id,
        cameraName: slice.camera.name,
        ...(slice.shot ? { shotId: slice.shot.id } : {}),
        time: round2(firstBlockedTime),
        message: `第${slice.number}镜在${blockedSlots.join("/")}被布景或墙体遮挡视线`,
        metrics: { slots: blockedSlots.join(",") },
      });
    }

    auditedShots.push({
      number: slice.number,
      cameraId: slice.camera.id,
      cameraName: slice.camera.name,
      ...(slice.shot ? { shotId: slice.shot.id } : {}),
      start: round2(slice.start),
      end: round2(slice.end),
      duration: round2(shotDuration),
      focalLength: Math.round(midPose.focalLength * 10) / 10,
      ...(slice.shot?.note ? { note: slice.shot.note } : {}),
      ...(slice.subjectId ? { subjectId: slice.subjectId } : {}),
      issues: shotIssues,
    });
  }

  const errorCount = allIssues.filter(issue => issue.severity === "error").length;
  const warningCount = allIssues.filter(issue => issue.severity === "warning").length;
  const summary = !auditedShots.length
    ? "当前没有成片镜头段可供诊断。"
    : errorCount === 0 && warningCount === 0
      ? `共检查 ${auditedShots.length} 个成片镜头（${round2(duration)} 秒），剪辑语法、安全区与视线全部通过。`
      : `共检查 ${auditedShots.length} 个成片镜头（${round2(duration)} 秒）：发现 ${errorCount} 项严重问题、${warningCount} 项提醒。`;

  return {
    duration: round2(duration),
    shotCount: auditedShots.length,
    passed: errorCount === 0,
    errorCount,
    warningCount,
    shots: auditedShots,
    issues: allIssues,
    summary,
  };
}

async function resolveFrameDrawable(
  source: CanvasImageSource | Blob | string,
  signal?: AbortSignal,
): Promise<{ drawable: CanvasImageSource; width: number; height: number; release?: () => void }> {
  signal?.throwIfAborted();
  if (source instanceof Blob) {
    const bitmap = await createImageBitmap(source);
    return { drawable: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
  }
  if (typeof source === "string") {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("审片联板解码帧图像失败"));
      element.src = source;
    });
    return { drawable: image, width: image.naturalWidth || image.width || 1, height: image.naturalHeight || image.height || 1 };
  }
  const width = "width" in source ? Number(source.width) || 1 : 1;
  const height = "height" in source ? Number(source.height) || 1 : 1;
  return { drawable: source, width, height };
}

function drawRoundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function truncateText(context: CanvasRenderingContext2D, text: string, maxWidth: number) {
  if (context.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && context.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

/**
 * 导演审片联板生成器：
 * 将多镜头入/中/出点渲染帧与镜号、机位、时间码、备注及审片告警标签拼合成清晰导演审片联板 DataURL。
 */
export async function buildShotContactSheet(
  entries: readonly ShotContactSheetEntry[],
  options: ShotContactSheetOptions = {},
): Promise<string> {
  options.signal?.throwIfAborted();
  const aspect = Number.isFinite(options.aspect) && (options.aspect ?? 0) > 0 ? options.aspect! : 16 / 9;
  const mimeType = options.mimeType ?? "image/jpeg";
  const quality = options.quality ?? 0.86;
  const showRuleOfThirds = options.showRuleOfThirds !== false;
  const fontFamily = '"HarmonyOS Sans SC", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

  const canvas = window.document.createElement("canvas");
  const outerPad = 20;
  const headerHeight = 56;
  const cardPad = 12;
  const cardMetaHeight = 42;
  const tileGap = 8;
  const rowGap = 14;
  const maxWidth = Math.max(640, options.maxWidth ?? 1440);

  if (!entries.length) {
    canvas.width = 720;
    canvas.height = 180;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建导演审片联板画布");
    context.fillStyle = "#111418";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#9aa4b2";
    context.font = `600 18px ${fontFamily}`;
    context.fillText(options.title ?? "导演审片联板", outerPad, 48);
    context.font = `400 14px ${fontFamily}`;
    context.fillText("当前没有可展示的成片镜头帧。", outerPad, 96);
    return canvas.toDataURL(mimeType, quality);
  }

  const maxFramesPerShot = Math.max(1, Math.min(3, Math.max(...entries.map(entry => entry.frames.length || 1))));
  const useTwoColumns = entries.length >= 7 && maxFramesPerShot <= 3;
  const columns = useTwoColumns ? 2 : 1;
  const colGap = 14;
  const availableCardWidth = Math.floor((maxWidth - outerPad * 2 - colGap * (columns - 1)) / columns);
  const defaultTileWidth = options.tileWidth ?? (useTwoColumns ? 210 : 320);
  const tileWidth = Math.max(
    120,
    Math.min(defaultTileWidth, Math.floor((availableCardWidth - cardPad * 2 - tileGap * (maxFramesPerShot - 1)) / maxFramesPerShot)),
  );
  const tileHeight = Math.max(72, Math.round(tileWidth / aspect));
  const cardWidth = cardPad * 2 + tileWidth * maxFramesPerShot + tileGap * (maxFramesPerShot - 1);
  const hasNotes = entries.some(entry => !!entry.note);
  const noteHeight = hasNotes ? 20 : 0;
  const cardHeight = cardPad * 2 + cardMetaHeight + noteHeight + tileHeight;
  const rows = Math.ceil(entries.length / columns);

  const rawWidth = outerPad * 2 + cardWidth * columns + colGap * (columns - 1);
  const rawHeight = outerPad * 2 + headerHeight + cardHeight * rows + rowGap * (rows - 1);
  const maxCanvasHeight = 4096;
  const scale = rawHeight > maxCanvasHeight ? maxCanvasHeight / rawHeight : 1;

  canvas.width = Math.max(2, Math.round(rawWidth * scale));
  canvas.height = Math.max(2, Math.round(rawHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建导演审片联板画布");
  if (scale !== 1) context.scale(scale, scale);

  // 暗色审片监视器底板
  context.fillStyle = "#101317";
  context.fillRect(0, 0, rawWidth, rawHeight);

  // 顶部信息栏
  const totalErrors = entries.reduce((sum, entry) => sum + (entry.issues?.filter(item => item.severity === "error").length ?? 0), 0);
  const totalWarnings = entries.reduce(
    (sum, entry) => sum + (entry.issues?.filter(item => item.severity === "warning").length ?? 0) + (entry.issues ? 0 : (entry.warnings?.length ?? 0)),
    0,
  );
  const maxEnd = entries.reduce((end, entry) => Math.max(end, entry.end), 0);
  const title = options.title ?? "导演审片联板 · CONTACT SHEET";
  const subtitle = options.subtitle ?? `${entries.length} 镜 · 总长 ${formatClock(maxEnd)} · 每镜入/中/出点抽帧`;

  context.fillStyle = "#f2f5f9";
  context.font = `600 18px ${fontFamily}`;
  context.fillText(title, outerPad, outerPad + 22);
  context.fillStyle = "#8d98a8";
  context.font = `400 12px ${fontFamily}`;
  context.fillText(subtitle, outerPad, outerPad + 42);

  // 顶部汇总状态徽章
  const statusText = totalErrors > 0
    ? `✕ ${totalErrors} 严重 · ⚠ ${totalWarnings} 提醒`
    : totalWarnings > 0
      ? `⚠ ${totalWarnings} 项剪辑提醒`
      : "✓ 剪辑语法与视线正常";
  context.font = `600 12px ${fontFamily}`;
  const statusWidth = Math.ceil(context.measureText(statusText).width) + 20;
  const statusX = rawWidth - outerPad - statusWidth;
  const statusY = outerPad + 10;
  drawRoundedRect(context, statusX, statusY, statusWidth, 26, 13);
  context.fillStyle = totalErrors > 0 ? "#7a1f24" : totalWarnings > 0 ? "#6e4e10" : "#174f36";
  context.fill();
  context.fillStyle = totalErrors > 0 ? "#ffd8da" : totalWarnings > 0 ? "#ffe8a3" : "#b8f5d6";
  context.fillText(statusText, statusX + 10, statusY + 17);

  // 分割线
  context.strokeStyle = "#242b35";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(outerPad, outerPad + headerHeight - 4);
  context.lineTo(rawWidth - outerPad, outerPad + headerHeight - 4);
  context.stroke();

  for (let index = 0; index < entries.length; index++) {
    options.signal?.throwIfAborted();
    const entry = entries[index]!;
    const col = index % columns;
    const row = Math.floor(index / columns);
    const cardX = outerPad + col * (cardWidth + colGap);
    const cardY = outerPad + headerHeight + row * (cardHeight + rowGap);

    const hasError = (entry.issues ?? []).some(issue => issue.severity === "error");
    const hasWarning = (entry.issues ?? []).some(issue => issue.severity === "warning") || (entry.warnings?.length ?? 0) > 0;

    // 镜头卡片底板
    drawRoundedRect(context, cardX, cardY, cardWidth, cardHeight, 8);
    context.fillStyle = "#181d24";
    context.fill();
    context.strokeStyle = hasError ? "#c93b42" : hasWarning ? "#c68b24" : "#27303c";
    context.lineWidth = hasError ? 1.5 : 1;
    context.stroke();

    // 镜号徽章
    const badgeLabel = `#${String(entry.shotNumber).padStart(2, "0")}`;
    context.font = `700 13px ${fontFamily}`;
    const badgeW = Math.max(38, Math.ceil(context.measureText(badgeLabel).width) + 14);
    drawRoundedRect(context, cardX + cardPad, cardY + cardPad, badgeW, 24, 5);
    context.fillStyle = hasError ? "#c93b42" : hasWarning ? "#b87a16" : "#2a63d4";
    context.fill();
    context.fillStyle = "#ffffff";
    context.fillText(badgeLabel, cardX + cardPad + 7, cardY + cardPad + 16);

    // 告警徽章列表（右对齐排在卡片右上角）
    const tags: { label: string; severity: ShotAuditSeverity }[] = [];
    const seenTags = new Set<string>();
    for (const issue of entry.issues ?? []) {
      const text = issueBadgeLabels[issue.code] ?? issue.code;
      if (seenTags.has(text)) continue;
      seenTags.add(text);
      tags.push({ label: text, severity: issue.severity });
    }
    for (const warning of entry.warnings ?? []) {
      if (!warning || seenTags.has(warning)) continue;
      seenTags.add(warning);
      tags.push({ label: warning, severity: "warning" });
    }

    let tagCursorX = cardX + cardWidth - cardPad;
    context.font = `600 11px ${fontFamily}`;
    for (const tag of tags.slice(0, 3)) {
      const label = tag.label.slice(0, 10);
      const w = Math.ceil(context.measureText(label).width) + 12;
      if (tagCursorX - w < cardX + cardPad + badgeW + 90) break;
      tagCursorX -= w;
      drawRoundedRect(context, tagCursorX, cardY + cardPad + 2, w, 20, 4);
      context.fillStyle = tag.severity === "error" ? "#7a1f24" : "#664912";
      context.fill();
      context.fillStyle = tag.severity === "error" ? "#ffd6d8" : "#ffe6a3";
      context.fillText(label, tagCursorX + 6, cardY + cardPad + 15);
      tagCursorX -= 6;
    }

    // 机位名、焦段与时间范围
    const metaX = cardX + cardPad + badgeW + 10;
    const metaMaxW = Math.max(80, tagCursorX - metaX - 6);
    const focalText = entry.focalLength ? ` · ${Math.round(entry.focalLength)}mm` : "";
    context.fillStyle = "#eef2f7";
    context.font = `600 13px ${fontFamily}`;
    context.fillText(truncateText(context, `${entry.cameraName}${focalText}`, metaMaxW), metaX, cardY + cardPad + 13);

    const dur = Math.max(0, entry.end - entry.start);
    context.fillStyle = "#929dad";
    context.font = `400 11px ${fontFamily}`;
    context.fillText(`${formatClock(entry.start)} – ${formatClock(entry.end)}  (${dur.toFixed(1)}s)`, metaX, cardY + cardPad + 30);

    if (hasNotes && entry.note) {
      context.fillStyle = "#b8c2d1";
      context.font = `400 11px ${fontFamily}`;
      context.fillText(truncateText(context, entry.note, cardWidth - cardPad * 2), cardX + cardPad, cardY + cardPad + cardMetaHeight + 10);
    }

    // 入/中/出点三联帧绘制
    const framesY = cardY + cardPad + cardMetaHeight + noteHeight;
    const visibleFrames = entry.frames.slice(0, maxFramesPerShot);
    for (let frameIdx = 0; frameIdx < maxFramesPerShot; frameIdx++) {
      const tileX = cardX + cardPad + frameIdx * (tileWidth + tileGap);
      const frame = visibleFrames[frameIdx];

      drawRoundedRect(context, tileX, framesY, tileWidth, tileHeight, 4);
      context.fillStyle = "#090b0e";
      context.fill();

      if (frame) {
        const decoded = await resolveFrameDrawable(frame.image, options.signal);
        try {
          context.save();
          drawRoundedRect(context, tileX, framesY, tileWidth, tileHeight, 4);
          context.clip();
          // 按目标画框等比铺满裁剪，确保无拉伸畸变。
          const srcAspect = decoded.width / Math.max(1, decoded.height);
          let sx = 0, sy = 0, sw = decoded.width, sh = decoded.height;
          if (srcAspect > aspect) {
            sw = decoded.height * aspect;
            sx = (decoded.width - sw) * 0.5;
          } else {
            sh = decoded.width / aspect;
            sy = (decoded.height - sh) * 0.5;
          }
          context.drawImage(decoded.drawable, sx, sy, sw, sh, tileX, framesY, tileWidth, tileHeight);

          if (showRuleOfThirds) {
            context.strokeStyle = "rgba(255, 255, 255, 0.14)";
            context.lineWidth = 1;
            context.beginPath();
            for (const ratio of [1 / 3, 2 / 3]) {
              const gx = tileX + tileWidth * ratio;
              const gy = framesY + tileHeight * ratio;
              context.moveTo(gx, framesY);
              context.lineTo(gx, framesY + tileHeight);
              context.moveTo(tileX, gy);
              context.lineTo(tileX + tileWidth, gy);
            }
            context.stroke();
          }

          // 底部渐变信息条：左标 IN/MID/OUT，右标时间码
          const barHeight = 20;
          context.fillStyle = "rgba(8, 10, 14, 0.68)";
          context.fillRect(tileX, framesY + tileHeight - barHeight, tileWidth, barHeight);
          const slotLabel = frame.label ?? sampleSlotShortLabels[frameIdx] ?? `F${frameIdx + 1}`;
          context.font = `600 10px ${fontFamily}`;
          context.fillStyle = frame.flagged ? "#ff9aa2" : "#e5ebf3";
          context.fillText(slotLabel, tileX + 6, framesY + tileHeight - 6);
          const timeText = formatClock(frame.time);
          const timeWidth = context.measureText(timeText).width;
          context.fillStyle = "#b4bfce";
          context.fillText(timeText, tileX + tileWidth - timeWidth - 6, framesY + tileHeight - 6);
          context.restore();

          if (frame.flagged) {
            drawRoundedRect(context, tileX + 0.5, framesY + 0.5, tileWidth - 1, tileHeight - 1, 4);
            context.strokeStyle = "#e04850";
            context.lineWidth = 2;
            context.stroke();
          }
        } finally {
          decoded.release?.();
        }
      } else {
        context.fillStyle = "#56606e";
        context.font = `400 11px ${fontFamily}`;
        context.fillText("无画面", tileX + tileWidth / 2 - 18, framesY + tileHeight / 2 + 4);
      }
    }
  }

  return canvas.toDataURL(mimeType, quality);
}

/**
 * 在已有视口上批量抓取成片各镜入/中/出点渲染帧，同时运行剪辑语法诊断并生成导演审片联板。
 */
export async function captureShotContactSheet(
  viewport: ReturnType<typeof createSceneViewport>,
  document: SceneDocument,
  options: ShotContactSheetCaptureOptions = {},
): Promise<ShotContactSheetResult> {
  options.signal?.throwIfAborted();
  const geometry = options.geometry ?? viewport.createStageProbe();
  const audit = auditProgramShots(document, { ...options, geometry });
  const { slices } = collectProgramSlices(document, options.duration ?? audit.duration);
  const maxShots = Math.max(1, Math.min(48, options.maxShots ?? 24));
  const selectedSlices = slices.slice(0, maxShots);
  const samplePoints = options.samplePoints?.length ? options.samplePoints : defaultAuditSamples;
  const aspect = options.aspect ?? filmFormats[document.film?.format ?? "16:9"] ?? 16 / 9;
  const tileWidth = options.tileWidth ?? (selectedSlices.length >= 7 ? 240 : 320);
  const mimeType = options.mimeType ?? "image/jpeg";
  const quality = options.quality ?? 0.86;

  const filmRange = viewport.getFilmRange();
  const filmOrigin = filmRange?.start ?? viewport.getWorldSeconds();
  const savedWorldSeconds = viewport.getWorldSeconds();
  const animationBase = performance.now() / 1000;

  const entries: ShotContactSheetEntry[] = [];
  const metaShots: ShotContactSheetResult["shots"] = [];

  viewport.beginCaptureBatch();
  try {
    viewport.resetExportGimbals();
    for (const slice of selectedSlices) {
      options.signal?.throwIfAborted();
      const audited = audit.shots.find(item => item.number === slice.number);
      const shotIssues = audited?.issues ?? [];
      const shotDuration = Math.max(0.01, slice.end - slice.start);
      const frames: ShotContactSheetFrameInput[] = [];
      const sampleTimes: number[] = [];

      for (let sampleIdx = 0; sampleIdx < samplePoints.length; sampleIdx++) {
        options.signal?.throwIfAborted();
        const progress = Math.max(0, Math.min(1, samplePoints[sampleIdx]!));
        const time = slice.start + shotDuration * progress;
        sampleTimes.push(round2(time));
        viewport.seekExportFrame(filmOrigin + time);
        const pose = viewport.getExportCameraPose(slice.camera, time);
        const frameCanvas = await viewport.captureCanvas(pose, tileWidth, undefined, animationBase + time);
        const slotName = sampleSlotNames[sampleIdx] ?? "";
        const flagged = shotIssues.some(
          issue =>
            issue.severity === "error" &&
            (issue.code === "axisCross180" ||
              issue.code === "tooShort" ||
              (slotName && String(issue.metrics?.slots ?? issue.metrics?.slot ?? "").includes(slotName)) ||
              Math.abs(issue.time - time) <= Math.max(0.15, shotDuration * 0.2)),
        );
        frames.push({
          label: `${sampleSlotShortLabels[sampleIdx] ?? `F${sampleIdx + 1}`} ${sampleSlotNames[sampleIdx] ?? ""}`.trim(),
          time,
          image: frameCanvas,
          flagged,
        });
      }

      entries.push({
        shotNumber: slice.number,
        cameraName: slice.camera.name,
        start: slice.start,
        end: slice.end,
        focalLength: audited?.focalLength ?? slice.camera.frame.focalLength,
        note: slice.shot?.note,
        issues: shotIssues,
        frames,
      });
      metaShots.push({
        shotNumber: slice.number,
        cameraId: slice.camera.id,
        cameraName: slice.camera.name,
        start: round2(slice.start),
        end: round2(slice.end),
        sampleTimes,
        issues: shotIssues,
      });
    }
  } finally {
    try { viewport.seekExportFrame(savedWorldSeconds); } catch { /* 恢复原时刻失败时忽略 */ }
    viewport.endCaptureBatch();
  }

  const dataUrl = await buildShotContactSheet(entries, {
    ...options,
    aspect,
    tileWidth,
    mimeType,
    quality,
    subtitle: options.subtitle ?? audit.summary,
  });
  const data = dataUrl.split(",")[1] ?? "";
  // 解码最终输出尺寸供调用方记录元信息。
  let width = 0;
  let height = 0;
  try {
    const decoded = await resolveFrameDrawable(dataUrl, options.signal);
    width = decoded.width;
    height = decoded.height;
    decoded.release?.();
  } catch { /* 尺寸探测失败不影响返回 DataURL */ }

  return { dataUrl, data, mimeType, width, height, audit, shots: metaShots };
}
