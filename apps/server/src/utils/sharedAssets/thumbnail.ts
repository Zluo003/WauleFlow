import { join } from "node:path";
import { lstat, mkdir, readFile, writeAtomic } from "@wauleflow/file";
import { getThumbsDir } from "./casStore";

const maxThumbDimension = 320;

export function getLocalThumbPath(sha256: string): string {
  const clean = sha256.trim().toLowerCase();
  return join(getThumbsDir(), `${clean}.webp`);
}

/**
 * 为图片或视频生成 <= 320px 边长的 WebP 缩略图并落盘至 data/sharedAssets/thumbs/<sha256>.webp。
 * 失败时返回 null，不阻断素材索引。
 */
export async function generateAssetThumbnail(options: {
  filePath: string;
  sha256: string;
  mimeType: string;
  signal?: AbortSignal;
}): Promise<{ thumbPath: string; buffer: Uint8Array } | null> {
  const { filePath, sha256, mimeType, signal } = options;
  const thumbPath = getLocalThumbPath(sha256);
  await mkdir(getThumbsDir(), { recursive: true, mode: 0o700 });

  const existing = await lstat(thumbPath).catch(() => null);
  if (existing?.isFile() && existing.size > 0) {
    const buffer = await readFile(thumbPath);
    return { thumbPath, buffer };
  }

  try {
    if (mimeType.startsWith("image/")) {
      const source = await readFile(filePath, { signal });
      const image = new Bun.Image(source);
      const meta = await image.metadata();
      const maxEdge = Math.max(meta.width || 1, meta.height || 1);
      const scale = maxEdge > maxThumbDimension ? maxThumbDimension / maxEdge : 1;
      const width = Math.max(1, Math.round((meta.width || maxThumbDimension) * scale));
      const height = Math.max(1, Math.round((meta.height || maxThumbDimension) * scale));
      const output = new Uint8Array(await image.resize(width, height, { fit: "inside" }).webp({ quality: 80 }).buffer());
      if (output.byteLength > 0) {
        await writeAtomic(thumbPath, output, { mode: 0o600 });
        return { thumbPath, buffer: output };
      }
      return null;
    }

    if (mimeType.startsWith("video/")) {
      // 视频优先调用已安装的 ffmpeg 截取首帧生成 320px WebP 缩略图
      const { getStatus } = await import("@/utils/ffmpeg");
      const status = await getStatus().catch(() => null);
      const ffmpegPath = status?.tools?.ffmpeg?.path;
      if (!ffmpegPath) return null;
      const proc = Bun.spawn([
        ffmpegPath,
        "-y",
        "-ss", "00:00:00.200",
        "-i", filePath,
        "-frames:v", "1",
        "-vf", `scale='min(${maxThumbDimension},iw)':'min(${maxThumbDimension},ih)':force_original_aspect_ratio=decrease`,
        "-c:v", "libwebp",
        "-quality", "80",
        thumbPath,
      ], { stdout: "ignore", stderr: "ignore", windowsHide: true });
      const code = await proc.exited;
      if (code === 0) {
        const info = await lstat(thumbPath).catch(() => null);
        if (info?.isFile() && info.size > 0) {
          return { thumbPath, buffer: await readFile(thumbPath) };
        }
      }
    }
  } catch {
    // 缩略图生成属于增强体验，失败时静默降级为类型图标。
  }
  return null;
}
