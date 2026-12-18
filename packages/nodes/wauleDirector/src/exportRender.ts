// ACT: LIVE 按成片切镜；独立视频按机位或按镜头录制，同批各路共用每帧的世界状态，最多并发 6 路编码器。
import type { createSceneViewport } from "./sceneViewport";
import { getCameraShot, getCameraShotAt, getContinuousCameraShot, getFilmSize, getProgramSegments, maxFilmSeconds, minShotSeconds, type CameraShot, type SceneCamera } from "./cameraDocument";
import { createPrevisRecorder, type PrevisRecorder, type PrevisVideo } from "./previsVideo";

type Viewport = ReturnType<typeof createSceneViewport>;
export const previsFps = 24;
const maxConcurrentRecorders = 6;
const defaultLetterboxAspect = 2.39;
const overlayFontStack = '"SF Mono", "JetBrains Mono", Menlo, Consolas, "PingFang SC", "Microsoft YaHei", sans-serif';
const subtitleFontStack = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif';

export interface DirectorSubtitleCue {
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

export interface DirectorOverlayOptions {
  enabled?: boolean;
  slate?: boolean;
  subtitles?: boolean;
  letterbox?: boolean;
  letterboxAspect?: number;
  sceneTitle?: string;
  subtitleTrack?: readonly DirectorSubtitleCue[];
  fps?: number;
}

export interface DirectorOverlayInfo {
  shotNumber?: number;
  cameraName?: string;
  focalLength?: number;
  timeSeconds?: number;
  frameIndex?: number;
  fps?: number;
  subtitle?: string;
  speaker?: string;
  sceneTitle?: string;
  slate?: boolean;
  subtitles?: boolean;
  letterbox?: boolean;
  letterboxAspect?: number;
}

/** 将帧号或秒数格式化为标准 SMPTE 非丢帧时间码（HH:MM:SS:FF）。 */
export function formatSmpteTimecode(frameOrSeconds: number, fps = previsFps, isFrameIndex = true): string {
  const safeFps = Math.max(1, Math.round(Number.isFinite(fps) ? fps : previsFps));
  const rawFrames = isFrameIndex
    ? Math.max(0, Math.floor(Number.isFinite(frameOrSeconds) ? frameOrSeconds : 0))
    : Math.max(0, Math.round((Number.isFinite(frameOrSeconds) ? frameOrSeconds : 0) * safeFps));
  const frame = rawFrames % safeFps;
  const totalSeconds = Math.floor(rawFrames / safeFps);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60) % 100;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}:${pad(frame)}`;
}

function roundedRectPath(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.lineTo(x + width - r, y);
  context.quadraticCurveTo(x + width, y, x + width, y + r);
  context.lineTo(x + width, y + height - r);
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  context.lineTo(x + r, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - r);
  context.lineTo(x, y + r);
  context.quadraticCurveTo(x, y, x + r, y);
  context.closePath();
}

function wrapSubtitleLines(context: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 2): string[] {
  const normalized = text.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const lines: string[] = [];
  let current = "";
  const characters = Array.from(normalized);
  for (let index = 0; index < characters.length; index++) {
    const char = characters[index]!;
    const candidate = current + char;
    if (context.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
      continue;
    }
    if (lines.length + 1 >= maxLines) {
      let clipped = current;
      while (clipped.length > 1 && context.measureText(clipped + "…").width > maxWidth) {
        clipped = clipped.slice(0, -1);
      }
      lines.push(clipped + "…");
      return lines;
    }
    lines.push(current.trim());
    current = char.trimStart();
  }
  if (current) lines.push(current.trim());
  return lines;
}

/**
 * 导演场记、电影遮幅与字幕烧录绘制工具：
 * 支持电影宽银幕遮幅、左上角镜号+机位名+焦段（如 SHOT 03 · B机过肩 · 50mm）、
 * 右上角 SMPTE 时间码（HH:MM:SS:FF）以及底部半透明黑底高清晰字幕条。
 */
export function drawDirectorOverlay(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  info: DirectorOverlayInfo,
): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;

  const showLetterbox = info.letterbox === true;
  const showSlate = info.slate !== false;
  const showSubtitles = info.subtitles !== false;
  const unit = Math.max(0.55, Math.min(width, height) / 720);

  context.save();
  try {
    // 1. 可选电影宽银幕遮幅（Letterbox）
    let letterboxBarHeight = 0;
    if (showLetterbox) {
      const targetAspect = Math.max(1.33, Math.min(3.2, info.letterboxAspect ?? defaultLetterboxAspect));
      const idealHeight = width / targetAspect;
      const computedBar = Math.round((height - idealHeight) / 2);
      const minBar = Math.round(height * 0.075);
      const maxBar = Math.round(height * 0.16);
      letterboxBarHeight = Math.max(minBar, Math.min(maxBar, computedBar));
      context.fillStyle = "#050608";
      context.fillRect(0, 0, width, letterboxBarHeight);
      context.fillRect(0, height - letterboxBarHeight, width, letterboxBarHeight);
      context.fillStyle = "rgba(255, 255, 255, 0.09)";
      context.fillRect(0, letterboxBarHeight, width, 1);
      context.fillRect(0, height - letterboxBarHeight - 1, width, 1);
    }

    const marginX = Math.round(22 * unit);
    const pillHeight = Math.round(30 * unit);
    const topSafeY = showLetterbox && letterboxBarHeight >= pillHeight + Math.round(8 * unit)
      ? Math.round((letterboxBarHeight - pillHeight) / 2)
      : Math.round(18 * unit);

    // 2. 左上角场记信息栏 + 右上角 SMPTE 时间码
    if (showSlate) {
      const fontSize = Math.max(11, Math.round(14 * unit));
      const padX = Math.round(12 * unit);
      const radius = Math.round(6 * unit);
      context.font = `600 ${fontSize}px ${overlayFontStack}`;
      context.textBaseline = "middle";
      context.textAlign = "left";

      const slateParts: string[] = [];
      if (info.sceneTitle?.trim()) slateParts.push(info.sceneTitle.trim());
      if (info.shotNumber !== undefined && Number.isFinite(info.shotNumber) && info.shotNumber > 0) {
        slateParts.push(`SHOT ${String(Math.round(info.shotNumber)).padStart(2, "0")}`);
      }
      if (info.cameraName?.trim()) slateParts.push(info.cameraName.trim());
      if (info.focalLength !== undefined && Number.isFinite(info.focalLength) && info.focalLength > 0) {
        slateParts.push(`${Math.round(info.focalLength)}mm`);
      }

      const fps = info.fps ?? previsFps;
      const timecode = info.frameIndex !== undefined
        ? formatSmpteTimecode(info.frameIndex, fps, true)
        : formatSmpteTimecode(info.timeSeconds ?? 0, fps, false);
      const tcLabel = `TC ${timecode}`;
      const tcTextWidth = context.measureText(tcLabel).width;
      const dotRadius = Math.max(2.5, 3.2 * unit);
      const dotGap = Math.round(8 * unit);
      const tcBoxWidth = Math.ceil(padX * 2 + dotRadius * 2 + dotGap + tcTextWidth);
      const tcX = Math.max(marginX, width - marginX - tcBoxWidth);

      // 绘制左上角镜号/机位/焦段胶囊
      if (slateParts.length) {
        let slateText = slateParts.join(" · ");
        const maxLeftWidth = Math.max(Math.round(120 * unit), tcX - marginX - Math.round(14 * unit));
        const accentWidth = Math.max(2.5, Math.round(3 * unit));
        const innerBudget = Math.max(40, maxLeftWidth - padX * 2 - accentWidth - Math.round(6 * unit));
        if (context.measureText(slateText).width > innerBudget) {
          let clipped = slateText;
          while (clipped.length > 4 && context.measureText(clipped + "…").width > innerBudget) {
            clipped = clipped.slice(0, -1);
          }
          slateText = clipped + "…";
        }
        const slateBoxWidth = Math.min(
          maxLeftWidth,
          Math.ceil(padX * 2 + accentWidth + Math.round(6 * unit) + context.measureText(slateText).width),
        );
        roundedRectPath(context, marginX, topSafeY, slateBoxWidth, pillHeight, radius);
        context.fillStyle = showLetterbox ? "rgba(18, 21, 28, 0.82)" : "rgba(10, 12, 16, 0.72)";
        context.fill();
        context.strokeStyle = "rgba(255, 255, 255, 0.14)";
        context.lineWidth = Math.max(1, unit * 0.9);
        context.stroke();

        // 左侧导演琥珀色标记竖条
        const accentY = topSafeY + Math.round(6 * unit);
        const accentH = Math.max(8, pillHeight - Math.round(12 * unit));
        roundedRectPath(context, marginX + Math.round(8 * unit), accentY, accentWidth, accentH, accentWidth / 2);
        context.fillStyle = "#f59e0b";
        context.fill();

        context.fillStyle = "#f8fafc";
        context.fillText(slateText, marginX + Math.round(8 * unit) + accentWidth + Math.round(8 * unit), topSafeY + pillHeight / 2 + 0.5);
      }

      // 绘制右上角 SMPTE 时间码胶囊
      roundedRectPath(context, tcX, topSafeY, tcBoxWidth, pillHeight, radius);
      context.fillStyle = showLetterbox ? "rgba(18, 21, 28, 0.82)" : "rgba(10, 12, 16, 0.74)";
      context.fill();
      context.strokeStyle = "rgba(255, 255, 255, 0.14)";
      context.lineWidth = Math.max(1, unit * 0.9);
      context.stroke();

      context.beginPath();
      context.arc(tcX + padX + dotRadius, topSafeY + pillHeight / 2, dotRadius, 0, Math.PI * 2);
      context.fillStyle = "#ef4444";
      context.fill();

      context.fillStyle = "#e2e8f0";
      context.fillText(tcLabel, tcX + padX + dotRadius * 2 + dotGap, topSafeY + pillHeight / 2 + 0.5);
    }

    // 3. 底部半透明黑底清晰台词字幕条
    const rawSubtitle = info.subtitle?.trim() ?? "";
    if (showSubtitles && rawSubtitle) {
      const displayText = info.speaker?.trim() && !rawSubtitle.startsWith(info.speaker.trim())
        ? `${info.speaker.trim()}：${rawSubtitle}`
        : rawSubtitle;
      const subFontSize = Math.max(14, Math.round(22 * unit));
      const lineHeight = Math.round(subFontSize * 1.38);
      const subPadX = Math.round(20 * unit);
      const subPadY = Math.round(10 * unit);
      const maxTextWidth = Math.round(width * 0.82) - subPadX * 2;

      context.font = `500 ${subFontSize}px ${subtitleFontStack}`;
      const lines = wrapSubtitleLines(context, displayText, Math.max(120, maxTextWidth), 2);
      if (lines.length) {
        const widestLine = Math.max(...lines.map(line => context.measureText(line).width));
        const boxWidth = Math.min(Math.round(width * 0.88), Math.ceil(widestLine + subPadX * 2));
        const boxHeight = lines.length * lineHeight + subPadY * 2;
        const boxX = Math.round((width - boxWidth) / 2);
        const bottomGap = showLetterbox && letterboxBarHeight >= boxHeight + Math.round(8 * unit)
          ? Math.round((letterboxBarHeight - boxHeight) / 2)
          : Math.max(letterboxBarHeight + Math.round(14 * unit), Math.round(height * 0.055));
        const boxY = Math.max(topSafeY + pillHeight + Math.round(10 * unit), height - bottomGap - boxHeight);

        roundedRectPath(context, boxX, boxY, boxWidth, boxHeight, Math.round(8 * unit));
        context.fillStyle = "rgba(8, 10, 14, 0.78)";
        context.fill();
        context.strokeStyle = "rgba(255, 255, 255, 0.12)";
        context.lineWidth = Math.max(1, unit * 0.8);
        context.stroke();

        context.textAlign = "center";
        context.textBaseline = "middle";
        context.shadowColor = "rgba(0, 0, 0, 0.75)";
        context.shadowBlur = Math.round(4 * unit);
        context.shadowOffsetY = Math.round(1 * unit);

        lines.forEach((line, lineIndex) => {
          const centerY = boxY + subPadY + lineHeight * (lineIndex + 0.5);
          // 首行若含“说话人：台词”前缀，用暖金色轻区分说话人，提升对白样片可读性。
          const speakerMatch = lineIndex === 0 ? line.match(/^([^：:]{1,16}[：:])(.+)$/) : null;
          if (speakerMatch) {
            const prefix = speakerMatch[1]!;
            const body = speakerMatch[2]!;
            const totalW = context.measureText(line).width;
            const prefixW = context.measureText(prefix).width;
            const startX = width / 2 - totalW / 2;
            context.textAlign = "left";
            context.fillStyle = "#fbbf24";
            context.fillText(prefix, startX, centerY);
            context.fillStyle = "#f8fafc";
            context.fillText(body, startX + prefixW, centerY);
            context.textAlign = "center";
          } else {
            context.fillStyle = "#f8fafc";
            context.fillText(line, width / 2, centerY);
          }
        });
      }
    }
  } finally {
    context.restore();
  }
}

function resolveSubtitleCue(
  overlay: DirectorOverlayOptions | undefined,
  time: number,
  fallbackNote: string | undefined,
): { subtitle?: string; speaker?: string } {
  const cue = overlay?.subtitleTrack?.find(item => time >= item.start && time < item.end);
  if (cue) return { subtitle: cue.text, speaker: cue.speaker };
  return fallbackNote ? { subtitle: fallbackNote } : {};
}

function applyOverlayIfEnabled(
  frame: HTMLCanvasElement,
  overlay: DirectorOverlayOptions | undefined,
  info: Omit<DirectorOverlayInfo, "slate" | "subtitles" | "letterbox" | "letterboxAspect" | "sceneTitle" | "fps">,
): void {
  if (!overlay?.enabled) return;
  const context = frame.getContext("2d");
  if (!context) return;
  drawDirectorOverlay(context, frame.width, frame.height, {
    ...info,
    slate: overlay.slate ?? true,
    subtitles: overlay.subtitles ?? true,
    letterbox: overlay.letterbox ?? false,
    letterboxAspect: overlay.letterboxAspect,
    sceneTitle: overlay.sceneTitle,
    fps: overlay.fps ?? previsFps,
  });
}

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
    directorOverlay?: DirectorOverlayOptions;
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
        if (options.directorOverlay?.enabled) {
          const activeShot = getCameraShotAt(live, at);
          const { subtitle, speaker } = resolveSubtitleCue(options.directorOverlay, time, activeShot?.note);
          applyOverlayIfEnabled(frame, options.directorOverlay, {
            shotNumber: next + 1,
            cameraName: live.name,
            focalLength: pose.focalLength,
            frameIndex: index,
            timeSeconds: time,
            subtitle,
            speaker,
          });
        }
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
  directorOverlay?: DirectorOverlayOptions;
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

async function renderIndependentVideos<T extends { camera: SceneCamera; shot?: CameraShot; shotNumber?: number }>(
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
          if (options.directorOverlay?.enabled) {
            const shot = entry.shot ?? getContinuousCameraShot(entry.camera, time + cutTolerance)?.shot;
            const shotIndex = entry.shotNumber ?? (shot && entry.camera.shots
              ? Math.max(1, entry.camera.shots.findIndex(item => item.id === shot.id) + 1)
              : groupStart + offset + 1);
            const { subtitle, speaker } = resolveSubtitleCue(options.directorOverlay, time, shot?.note);
            applyOverlayIfEnabled(frame, options.directorOverlay, {
              shotNumber: shotIndex,
              cameraName: entry.camera.name,
              focalLength: pose.focalLength,
              frameIndex: index,
              timeSeconds: time,
              subtitle,
              speaker,
            });
          }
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
