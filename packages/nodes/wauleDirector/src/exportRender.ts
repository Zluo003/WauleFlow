// ACT: LIVE 按成片切镜；独立视频按机位或按镜头录制，同批各路共用每帧的世界状态，最多并发 6 路编码器。
import type { createSceneViewport } from "./sceneViewport";
import { getCameraShot, getFilmSize, getProgramSegments, maxFilmSeconds, minShotSeconds, type CameraShot, type SceneCamera } from "./cameraDocument";
import { createPrevisRecorder, type PrevisRecorder, type PrevisVideo } from "./previsVideo";

type Viewport = ReturnType<typeof createSceneViewport>;
export const previsFps = 24;
const maxConcurrentRecorders = 6;

export type ExportShot = { camera: SceneCamera; shot: CameraShot; shotNumber: number };

/** 逐镜素材按原始镜头编号，不按 LIVE 切段。稳定排序让同起点的镜头保持文档中机位、镜头的顺序。 */
export function getExportShots(cameras: readonly SceneCamera[], shotNumber?: number): ExportShot[] {
  const shots = cameras.filter(camera => camera.enabled !== false)
    .flatMap(camera => (camera.shots ?? []).map(shot => ({ camera, shot })))
    .sort((a, b) => a.shot.start - b.shot.start)
    .map((entry, index) => ({ ...entry, shotNumber: index + 1 }));
  if (shotNumber === undefined) return shots;
  const selected = shots.find(entry => entry.shotNumber === shotNumber);
  if (!selected) throw new Error(`没有第 ${shotNumber} 镜，当前可导出 ${shots.length} 镜`);
  return [selected];
}

/** 文件底名不含扩展名，单独导出也保留全局镜号；剪辑入出点不是视频的起止时间。 */
export function getShotVideoName({ camera, shot, shotNumber }: ExportShot): string {
  const name = Array.from(camera.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").trim()).slice(0, 32).join("") || "未命名机位";
  return `镜${String(shotNumber).padStart(4, "0")}-${name}-剪辑${shot.start.toFixed(2)}-${shot.end.toFixed(2)}秒`;
}

/** 独立素材覆盖 [0, duration) 内全部帧；扣除绝对世界秒数相减时的微秒级尾差，避免整帧多录一帧。 */
export function getFullFilmFrameCount(duration: number) {
  return Math.ceil((Math.max(minShotSeconds, duration) - 1e-6) * previsFps);
}

async function exportTiming(viewport: Viewport, range: { start: number; end: number }, mode: "program" | "independent", signal: AbortSignal) {
  await viewport.whenReady();
  signal.throwIfAborted();
  // beginCaptureBatch 会暂停演绎排期，调用方须在开启批拍前等待 whenReady 并 settleClock。
  // 加载完成后只取一次全场时钟，不能由选中的机位、镜头或下一批编码器重新定起止点。
  const { start, end } = (mode === "program" ? viewport.getFilmRange() : viewport.getFullFilmRange()) ?? range;
  const seconds = end - start;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > maxFilmSeconds) throw new Error("无效的白模预演导出时间范围");
  const duration = Math.max(minShotSeconds, seconds);
  const total = mode === "independent" ? getFullFilmFrameCount(duration) : Math.max(1, Math.round(duration * previsFps));
  return { start, duration, total };
}

// 镜头段含头不含尾，抵消分段累加产生的浮点尾差；世界和环境动画仍在精确的帧时刻采样。
const cutTolerance = 1e-9;

export async function renderLiveProgramVideo(
  viewport: Viewport,
  cameras: readonly SceneCamera[],
  range: { start: number; end: number },
  options: {
    longEdge: number;
    signal: AbortSignal;
    step: (frame: HTMLCanvasElement, cameraName: string) => Promise<void>;
  },
): Promise<PrevisVideo> {
  options.signal.throwIfAborted();
  const enabled = cameras.filter(camera => camera.enabled !== false);
  if (!enabled.length) throw new Error("没有可导出的启用机位");
  const { start, duration, total } = await exportTiming(viewport, range, "program", options.signal);
  const { width, height } = getFilmSize(options.longEdge);
  const frame = document.createElement("canvas");
  frame.width = width;
  frame.height = height;
  // 只有单台且未排镜头时才全程直出；排过镜头后，空档与 LIVE 监看一样是黑场。
  const byId = new Map(enabled.map(camera => [camera.id, camera]));
  const cuts = getProgramSegments(enabled, duration);
  if (!cuts.length && enabled.length > 1) throw new Error("多机位成片需要先安排 LIVE 切镜镜头段");
  const uncut = !cuts.length ? enabled[0] : undefined;
  const used = new Set(cuts.map(cut => byId.get(cut.cameraId)!));
  const tracked = [...used].filter(camera => camera.track || camera.shots?.some(shot => shot.track));
  let next = 0;
  let previous: SceneCamera | undefined;
  viewport.resetExportGimbals();
  const recorder = await createPrevisRecorder(width, height, previsFps, options.signal);
  try {
    for (let index = 0; index < total; index++) {
      options.signal.throwIfAborted();
      const time = index / previsFps;
      viewport.seekExportFrame(start + time);
      const at = time + cutTolerance;
      while (next < cuts.length && cuts[next]!.end <= at) next++;
      const cut = cuts[next];
      const live = cut && cut.start <= at ? byId.get(cut.cameraId) : uncut;
      // 跟拍云台有历史状态，切走时也要步进，但不渲染非 LIVE 机位，避免切回时跳变。
      for (const camera of tracked) if (camera !== live) viewport.getExportCameraPose(camera, at);
      if (live) {
        const pose = viewport.getExportCameraPose(live, at);
        await viewport.captureCanvas(pose, options.longEdge, frame, time);
      } else {
        const context = frame.getContext("2d");
        if (!context) throw new Error("无法创建成片导出画布");
        context.fillStyle = "black";
        context.fillRect(0, 0, frame.width, frame.height);
      }
      await recorder.add(frame, index, live !== previous);
      previous = live;
      await options.step(frame, live?.name ?? "黑场");
    }
    options.signal.throwIfAborted();
    return await recorder.finish();
  } finally {
    recorder.close();
  }
}

type IndependentVideoOptions = {
  longEdge: number;
  signal: AbortSignal;
  step: (frame: HTMLCanvasElement, index: number, count: number) => Promise<void>;
};

/** 传 [camera] 导出指定机位，传启用机位列表则逐台导出；两者都使用全场时间。 */
export function renderCameraVideos(
  viewport: Viewport,
  cameras: readonly SceneCamera[],
  range: { start: number; end: number },
  options: IndependentVideoOptions,
): Promise<{ camera: SceneCamera; video: PrevisVideo }[]> {
  const entries = cameras.filter(camera => camera.enabled !== false).map(camera => ({ camera }));
  return renderIndependentVideos(viewport, entries, range, options);
}

/** range 取自 getFullFilmRange()，指定单镜和全部镜头共用同一全片时长。 */
export async function renderShotVideos(
  viewport: Viewport,
  shots: readonly ExportShot[],
  range: { start: number; end: number },
  options: IndependentVideoOptions,
): Promise<(ExportShot & { video: PrevisVideo })[]> {
  for (const { camera, shot, shotNumber } of shots) {
    if (camera.enabled === false || !getCameraShot(camera, shot.id)) throw new Error(`第 ${shotNumber} 镜已失效，请重新选择镜头`);
  }
  return renderIndependentVideos(viewport, shots, range, options);
}

async function renderIndependentVideos<T extends { camera: SceneCamera; shot?: CameraShot }>(
  viewport: Viewport,
  entries: readonly T[],
  range: { start: number; end: number },
  options: IndependentVideoOptions,
): Promise<(T & { video: PrevisVideo })[]> {
  options.signal.throwIfAborted();
  if (!entries.length) return [];
  const { start, total } = await exportTiming(viewport, range, "independent", options.signal);
  const { width, height } = getFilmSize(options.longEdge);
  const frame = document.createElement("canvas");
  const results: (T & { video: PrevisVideo })[] = [];
  let batchSize = maxConcurrentRecorders;
  while (results.length < entries.length) {
    const groupStart = results.length;
    const group = entries.slice(groupStart, groupStart + batchSize);
    const active: { entry: T; recorder: PrevisRecorder }[] = [];
    viewport.resetExportGimbals();
    try {
      for (const entry of group) {
        options.signal.throwIfAborted();
        try {
          active.push({ entry, recorder: await createPrevisRecorder(width, height, previsFps, options.signal) });
        } catch (error) {
          // 会话数受设备限制。先完成已打开的编码器，释放后从下一路继续。
          if (options.signal.aborted || !active.length) throw error;
          batchSize = active.length;
          break;
        }
      }
      for (let index = 0; index < total; index++) {
        options.signal.throwIfAborted();
        const time = index / previsFps;
        // 每批都从全片第 0 秒重演所有角色；锁镜只改变取景，不平移或截短演绎时间。
        viewport.seekExportFrame(start + time);
        for (const [offset, { entry, recorder }] of active.entries()) {
          options.signal.throwIfAborted();
          const pose = entry.shot
            ? viewport.getExportCameraPose(entry.camera, time, entry.shot.id)
            : viewport.getExportCameraPose(entry.camera, time + cutTolerance);
          await viewport.captureCanvas(pose, options.longEdge, frame, time);
          await recorder.add(frame, index);
          await options.step(frame, groupStart + offset, entries.length);
        }
      }
      options.signal.throwIfAborted();
      const videos = await Promise.all(active.map(entry => entry.recorder.finish()));
      options.signal.throwIfAborted();
      active.forEach(({ entry }, index) => results.push({ ...entry, video: videos[index]! }));
    } finally {
      for (const entry of active) entry.recorder.close();
    }
  }
  return results;
}
