import { createSceneViewport } from "./sceneViewport";
import type { CameraFraming } from "./cameraDocument";
import type { SceneAsset, SceneDocument } from "./sceneDocument";
import { measureAssetSize } from "./setDressing";
import type { AgentContent, AgentToolResult } from "./singleAgent";

export function createSceneObserver(loadModel: (asset: SceneAsset) => Promise<ArrayBuffer>, signal: AbortSignal) {
  let canvas: HTMLCanvasElement | undefined;
  let viewport: ReturnType<typeof createSceneViewport> | undefined;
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

  function read<T>(document: SceneDocument, operationSignal: AbortSignal | undefined, consume: (value: ReturnType<typeof createSceneViewport>, operation: AbortSignal) => T | Promise<T>): Promise<T> {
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
    inspect: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, value => value.getLifePlanningContext()),
    observe: (document: SceneDocument, operationSignal?: AbortSignal) => read(document, operationSignal, (value, operation) => captureObservation(value, document, operation)),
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

async function encodeObservationImage(captured: Blob, signal: AbortSignal) {
  const bitmap = await createImageBitmap(captured);
  try {
    signal.throwIfAborted();
    const output = window.document.createElement("canvas");
    const ratio = Math.min(1, 960 / bitmap.width, 720 / bitmap.height);
    output.width = Math.max(1, Math.round(bitmap.width * ratio));
    output.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = output.getContext("2d");
    if (!context) throw new Error("无法创建 Agent 场景观察画布");
    context.drawImage(bitmap, 0, 0, output.width, output.height);
    const data = output.toDataURL("image/jpeg", 0.85).split(",")[1];
    if (!data || data.length > 2 * 1024 * 1024) throw new Error("场景观察图片超过大小限制");
    signal.throwIfAborted();
    return { data, width: output.width, height: output.height };
  } finally { bitmap.close(); }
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

async function captureObservation(viewport: ReturnType<typeof createSceneViewport>, document: SceneDocument, signal: AbortSignal): Promise<AgentToolResult> {
  const terrainQuality = viewport.getTerrainRenderQuality();
  // 载入并落地后的真实摆放：互相穿插的物体和被托在半空的物体，Agent据此平移修正。
  const placement = viewport.getPlacementReport();
  // 导航后走不到的动线路径点（比如点落在楼下地面、屋顶上，或楼梯门洞不通）。
  const routes = viewport.getRouteReport();
  const lifeStatus = viewport.getLifeStatus();
  const terrainNotice = terrainQuality === "basic" ? "当前设备使用轻量地貌材质，本图可核对布局与颜色，不能作为精细凹凸和反光效果的验收。" : undefined;
  const visibleObjects = document.objects.filter(object => object.visible).length;

  const enabledCameras = (document.cameras ?? []).filter(camera => camera.enabled !== false);
  const primaryCamera = enabledCameras.find(camera => /参考机位|主视角/.test(camera.name)) ?? enabledCameras[0];

  if (primaryCamera) {
    const primaryCaptured = await viewport.capture(primaryCamera.frame, 960, "image/jpeg");
    const primaryImage = await encodeObservationImage(primaryCaptured, signal);
    const autoOverview = shouldAutoOverview(document.view, primaryCamera.frame);
    const overviewFraming = autoOverview ? buildOverviewFraming(document, primaryCamera.frame) : undefined;
    const overviewCaptured = await viewport.capture(overviewFraming, 960, "image/jpeg");
    const overviewImage = await encodeObservationImage(overviewCaptured, signal);
    const views = [
      {
        index: 1, kind: "camera" as const, cameraId: primaryCamera.id, cameraName: primaryCamera.name,
        width: primaryImage.width, height: primaryImage.height, frame: primaryCamera.frame,
        description: `第1张图：机位「${primaryCamera.name}」成片画幅真实取景画面（焦段 ${primaryCamera.frame.focalLength}mm），请直接与用户参考图逐区域对比透视、主体占比、左右位置与前后遮挡。`,
      },
      {
        index: 2, kind: "overview" as const, autoFramed: autoOverview,
        width: overviewImage.width, height: overviewImage.height, ...(overviewFraming ? { frame: overviewFraming } : {}),
        description: "第2张图：全局斜高角鸟瞰视角，用于核查整体空间拓扑、尺度边界、背侧结构与物体穿插。",
      },
    ];
    const details = { loaded: true, source: "browserWebGl", terrainQuality, terrainNotice, width: primaryImage.width, height: primaryImage.height, visibleObjects, views, placement, routes, lifeStatus };
    const content: AgentContent[] = [
      { type: "text", text: JSON.stringify(details) },
      { type: "image", data: primaryImage.data, mimeType: "image/jpeg" },
      { type: "image", data: overviewImage.data, mimeType: "image/jpeg" },
    ];
    return { content, details };
  }

  const captured = await viewport.capture(undefined, 960, "image/jpeg");
  const editorImage = await encodeObservationImage(captured, signal);
  const views = [{ index: 1, kind: "editorView" as const, width: editorImage.width, height: editorImage.height, description: "当前编辑器观察视角截图" }];
  const details = { loaded: true, source: "browserWebGl", terrainQuality, terrainNotice, width: editorImage.width, height: editorImage.height, visibleObjects, views, placement, routes, lifeStatus };
  return {
    content: [
      { type: "text", text: JSON.stringify(details) },
      { type: "image", data: editorImage.data, mimeType: "image/jpeg" },
    ],
    details,
  };
}
