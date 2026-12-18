import { createSceneViewport } from "./sceneViewport";
import type { CameraFraming } from "./cameraDocument";
import type { SceneAsset, SceneDocument } from "./sceneDocument";
import { measureAssetSize } from "./setDressing";
import type { AgentContent, AgentToolResult } from "./singleAgent";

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

function encodeObservationImage(canvas: HTMLCanvasElement) {
  const data = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  if (!data || data.length > 2 * 1024 * 1024) throw new Error("场景观察图片超过大小限制");
  return { data, width: canvas.width, height: canvas.height };
}

function round2(value: number) { return Math.round(value * 100) / 100; }

/** 计算全局斜高角鸟瞰 framing：与主摄像机同侧偏斜 35°、俯角 42°，避免被背侧墙遮挡室内布局。 */
function buildOverviewFraming(document: SceneDocument, reference?: CameraFraming): CameraFraming {
  const visible = document.objects.filter(object => object.visible);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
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
  const hasBounds = Number.isFinite(minX) && Number.isFinite(maxX);
  const target = hasBounds
    ? { x: round2((minX + maxX) / 2), y: round2(minY + Math.min(2.5, (maxY - minY) * 0.35)), z: round2((minZ + maxZ) / 2) }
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
  const distance = Math.max(10, Math.min(180, radius * 2.15));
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
