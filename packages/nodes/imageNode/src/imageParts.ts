import { packLocalTensor, unpackLocalTensor, type LocalModelClient } from "@wauleflow/plugin-server/localModelClient";

export type PartsOptions = { operation: "lineArt"; ink: "black" | "white" } | { operation: "animeMask"; part: number };
type Source = { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray };

export async function predictParts(image: Source, line: boolean, run: LocalModelClient["run"], signal: AbortSignal, side = 512) {
  const { width, height, rgba } = image;
  const scale = Math.min(side / Math.min(width, height), 2 * side / Math.max(width, height));
  const sw = Math.max(1, Math.round(width * scale)), sh = Math.max(1, Math.round(height * scale));
  const w = Math.ceil(sw / 64) * 64, h = Math.ceil(sh / 64) * 64, area = w * h;
  const input = new Float32Array(3 * area);
  const scaleBack = line ? 1 : 255;
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(height - 1, (Math.min(sh - 1, y) + 0.5) * height / sh - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(height - 1, y0 + 1), dy = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.max(0, Math.min(width - 1, (Math.min(sw - 1, x) + 0.5) * width / sw - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(width - 1, x0 + 1), dx = fx - x0;
      const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
      const w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy;
      const dst = y * w + x;
      for (let c = 0; c < 3; c++) {
        const s00 = rgba[i00 + c]! * (rgba[i00 + 3]! / 255) + 255 * (1 - rgba[i00 + 3]! / 255);
        const s10 = rgba[i10 + c]! * (rgba[i10 + 3]! / 255) + 255 * (1 - rgba[i10 + 3]! / 255);
        const s01 = rgba[i01 + c]! * (rgba[i01 + 3]! / 255) + 255 * (1 - rgba[i01 + 3]! / 255);
        const s11 = rgba[i11 + c]! * (rgba[i11 + 3]! / 255) + 255 * (1 - rgba[i11 + 3]! / 255);
        input[c * area + dst] = (s00 * w00 + s10 * w10 + s01 * w01 + s11 * w11) / scaleBack;
      }
    }
  }
  const outputName = line ? "edge_fused" : "parts";
  const result = await run({ id: line ? "teed" : "animeFace", inputs: {
    rgb: packLocalTensor("float32", [1, 3, h, w], input),
  }, outputs: [outputName] }, signal);
  const tensor = result.outputs[outputName];
  const channels = line ? 1 : 7;
  if (tensor?.type !== "float32" || tensor.dims.join() !== [1, channels, h, w].join()) throw new Error("模型输出与原图不匹配");
  const bytes = unpackLocalTensor(tensor);
  if (bytes.byteLength !== channels * area * 4) throw new Error("模型输出数据不完整");
  const values = new Float32Array(bytes.buffer, bytes.byteOffset, channels * area);
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) throw new Error("模型返回了无效的像素");
  const map = new Uint8ClampedArray(area);
  if (line) {
    // TEED 的 edge_fused 经过 Smish 激活，下界约为 -0.25（sigmoid ≈ 0.438），按有效区域做 min-max 归一化避免整张线稿偏灰。
    const edges = new Float32Array(area);
    const padX = sw > 8 ? 2 : 0, padY = sh > 8 ? 2 : 0;
    let min = Infinity, max = -Infinity;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const edge = 1 / (1 + Math.exp(-values[i]!));
        edges[i] = edge;
        if (y >= padY && y < sh - padY && x >= padX && x < sw - padX) {
          if (edge < min) min = edge;
          if (edge > max) max = edge;
        }
      }
    }
    const span = max - min;
    if (span > 0.05) {
      for (let i = 0; i < area; i++) map[i] = Math.round(Math.max(0, Math.min(1, (edges[i]! - min) / span)) * 255);
    }
  } else {
    for (let i = 0; i < area; i++) {
      let part = 0;
      for (let c = 1; c < 7; c++) if (values[c * area + i]! > values[part * area + i]!) part = c;
      map[i] = part;
    }
  }
  return { w, sw, sh, map };
}

export function renderParts(image: Source, options: PartsOptions, prediction: Awaited<ReturnType<typeof predictParts>>) {
  const { width, height, rgba } = image;
  const { w, sw, sh, map } = prediction;
  const line = options.operation === "lineArt";
  function sample(i: number) {
    if (options.operation === "animeMask") return map[i] === options.part ? 255 : 0;
    return options.ink === "black" ? 255 - map[i]! : map[i]!;
  }
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const fy = Math.max(0, (y + 0.5) * sh / height - 0.5), y0 = Math.floor(fy), dy = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.max(0, (x + 0.5) * sw / width - 0.5), x0 = Math.floor(fx), dx = fx - x0;
      const a = y0 * w + x0, b = y0 * w + Math.min(sw - 1, x0 + 1);
      const n = Math.min(sh - 1, y0 + 1) * w - y0 * w;
      const v = Math.round((sample(a) * (1-dx) + sample(b) * dx) * (1-dy) + (sample(a+n) * (1-dx) + sample(b+n) * dx) * dy);
      const i = (y * width + x) * 4;
      out[i] = out[i+1] = out[i+2] = v;
      out[i+3] = line ? rgba[i+3]! : 255;
    }
  }
  return out;
}
