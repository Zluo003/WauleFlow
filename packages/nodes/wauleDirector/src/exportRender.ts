// ACT: 白模视频导出：支持按 LIVE 成片切镜录制 1 条干净完整合成视频，或为每台启用机位按统一时间轴（0 ~ duration）同步录制各自独立视频。
// 多机位模式同一帧只定位一次世界状态并复用于本批所有机位，每批最多并发 6 路编码器以兼顾渲染效率与硬编会话上限。
import type { createSceneViewport } from "./sceneViewport";
import { getFilmSize, getProgramCamera, type SceneCamera } from "./cameraDocument";
import { createPrevisRecorder, type PrevisRecorder, type PrevisVideo } from "./previsVideo";

type Viewport = ReturnType<typeof createSceneViewport>;
export const previsFps = 24;
const maxConcurrentRecorders = 6;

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
  if (!cameras.length) throw new Error("没有可导出的启用机位");
  const duration = Math.max(0.2, range.end - range.start);
  const { width, height } = getFilmSize(options.longEdge);
  const total = Math.max(1, Math.round(duration * previsFps));
  const frame = document.createElement("canvas");
  const animationBase = performance.now() / 1000;
  // 若成片开头或镜头段间存在极小空档，延续首段/上一台 LIVE 机位，避免成片闪黑。
  let fallbackCamera = cameras[0]!;
  let earliestStart = Infinity;
  for (const camera of cameras) {
    const start = camera.shots?.[0]?.start;
    if (start !== undefined && start < earliestStart) {
      earliestStart = start;
      fallbackCamera = camera;
    }
  }
  viewport.resetExportGimbals();
  const recorder = await createPrevisRecorder(width, height, previsFps);
  try {
    for (let index = 0; index < total; index++) {
      options.signal.throwIfAborted();
      const time = index / previsFps;
      viewport.seekExportFrame(range.start + time);
      const live = getProgramCamera(cameras, time) ?? fallbackCamera;
      fallbackCamera = live;
      const pose = viewport.getExportCameraPose(live, time);
      await viewport.captureCanvas(pose, options.longEdge, frame, animationBase + time);
      await recorder.add(frame, index);
      await options.step(frame, live.name);
    }
    return await recorder.finish();
  } finally {
    recorder.close();
  }
}

export async function renderCameraVideos(
  viewport: Viewport,
  cameras: readonly SceneCamera[],
  range: { start: number; end: number },
  options: {
    longEdge: number;
    signal: AbortSignal;
    step: (frame: HTMLCanvasElement, cameraIndex: number, cameraCount: number) => Promise<void>;
  },
): Promise<{ camera: SceneCamera; video: PrevisVideo }[]> {
  if (!cameras.length) return [];
  const duration = Math.max(0.2, range.end - range.start);
  const { width, height } = getFilmSize(options.longEdge);
  const total = Math.max(1, Math.round(duration * previsFps));
  const frame = document.createElement("canvas");
  const animationBase = performance.now() / 1000;
  const results: { camera: SceneCamera; video: PrevisVideo }[] = [];
  for (let groupStart = 0; groupStart < cameras.length; groupStart += maxConcurrentRecorders) {
    const group = cameras.slice(groupStart, groupStart + maxConcurrentRecorders);
    const active: { camera: SceneCamera; recorder: PrevisRecorder }[] = [];
    viewport.resetExportGimbals();
    try {
      for (const camera of group) {
        options.signal.throwIfAborted();
        active.push({ camera, recorder: await createPrevisRecorder(width, height, previsFps) });
      }
      for (let index = 0; index < total; index++) {
        options.signal.throwIfAborted();
        const time = index / previsFps;
        // 离线逐帧导出走轻量确定性采样定位，本批多台机位共用同一次世界状态步进。
        viewport.seekExportFrame(range.start + time);
        for (const [offset, entry] of active.entries()) {
          options.signal.throwIfAborted();
          const pose = viewport.getExportCameraPose(entry.camera, time);
          await viewport.captureCanvas(pose, options.longEdge, frame, animationBase + time);
          await entry.recorder.add(frame, index);
          await options.step(frame, groupStart + offset, cameras.length);
        }
      }
      for (const entry of active) {
        options.signal.throwIfAborted();
        results.push({ camera: entry.camera, video: await entry.recorder.finish() });
      }
    } finally {
      for (const entry of active) entry.recorder.close();
    }
  }
  return results;
}
