import type { LocalModelClient, LocalModelTensor } from "@wauleflow/plugin-server/localModelClient";
import { floats, imageTensor, pixelRect, type PercentRect, type PixelRect } from "./videoTextDetection";

function square(box: PixelRect, factor: number) {
  const side = Math.max(2, Math.ceil(Math.sqrt(box.w * box.h) * factor));
  return { x: Math.trunc(box.x + (box.w - side) / 2), y: Math.trunc(box.y + (box.h - side) / 2), w: side, h: side };
}

function meanRgb(frame: Uint8Array): [number, number, number] {
  const pixels = frame.length / 3;
  if (!pixels) return [0, 0, 0];
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < frame.length; i += 3) { r += frame[i]!; g += frame[i + 1]!; b += frame[i + 2]!; }
  return [r / pixels, g / pixels, b / pixels];
}

export function createTargetTracker(width: number, height: number, region: PercentRect, run: LocalModelClient["run"], signal: AbortSignal) {
  let box = pixelRect(width, height, region), template: LocalModelTensor | undefined;
  const hann = Array.from({ length: 16 }, (_, i) => (1 - Math.cos(2 * Math.PI * (i + 1) / 17)) / 2);
  return async (frame: Uint8Array) => {
    signal.throwIfAborted();
    if (frame.length !== width * height * 3) throw new Error("视频跟踪需要完整的 RGB 视频帧");
    const pad = meanRgb(frame);
    if (!template) template = imageTensor(frame, width, height, square(box, 2), 128, 128, "imagenet", 3, 128, "rgb", pad);
    else {
      const crop = square(box, 4);
      const { outputs } = await run({ id: "vitTrack", inputs: { template, search: imageTensor(frame, width, height, crop, 256, 256, "imagenet", 3, 256, "rgb", pad) } }, signal);
      signal.throwIfAborted();
      const confidence = floats(outputs.output1), size = floats(outputs.output2), offset = floats(outputs.output3);
      if (confidence.length !== 256 || size.length !== 512 || offset.length !== 512) throw new Error("跟踪模型返回的尺寸无效");
      let best = 0, max = -1;
      for (let i = 0; i < 256; i++) {
        const score = confidence[i]! * hann[i % 16]! * hann[Math.floor(i / 16)]!;
        if (score > max) { best = i; max = score; }
      }
      if (max < 0.2) throw new Error("目标离开画面或被遮挡，请截取连续可见的片段重试");
      const rawW = Math.max(2, Math.round(size[best]! * crop.w)), rawH = Math.max(2, Math.round(size[best + 256]! * crop.h));
      const rawX = Math.round(crop.x + (best % 16 + offset[best]!) * crop.w / 16 - rawW / 2);
      const rawY = Math.round(crop.y + (Math.floor(best / 16) + offset[best + 256]!) * crop.h / 16 - rawH / 2);
      const left = Math.max(0, rawX), top = Math.max(0, rawY);
      const right = Math.min(width, rawX + rawW), bottom = Math.min(height, rawY + rawH);
      if (right - left < 2 || bottom - top < 2) throw new Error("目标离开画面或被遮挡，请截取连续可见的片段重试");
      box = { x: left, y: top, w: right - left, h: bottom - top };
    }
    // 在目标框内铺马赛克，跟踪丢失时终止输出，避免发布遗漏遮挡的成片。
    const block = Math.max(6, Math.ceil(Math.min(box.w, box.h) / 9));
    for (let by = box.y; by < box.y + box.h; by += block) for (let bx = box.x; bx < box.x + box.w; bx += block) {
      const ex = Math.min(box.x + box.w, bx + block), ey = Math.min(box.y + box.h, by + block);
      const sample = (Math.floor((by + ey - 1) / 2) * width + Math.floor((bx + ex - 1) / 2)) * 3;
      const r = frame[sample]!, g = frame[sample + 1]!, b = frame[sample + 2]!;
      for (let y = by; y < ey; y++) for (let x = bx; x < ex; x++) {
        const at = (y * width + x) * 3; frame[at] = r; frame[at + 1] = g; frame[at + 2] = b;
      }
    }
    return frame;
  };
}
