// ACT: 预演小样视频：逐帧离线渲染后用 WebCodecs 编码，自带最小的 MP4（H.264）/WebM（VP9、VP8）封装，不依赖第三方库。
// 帧时间戳按帧号精确给出，渲染慢也不会变成慢动作；MP4 把 moov 放在最前，网页和剪辑软件都能直接拖进去。

export interface PrevisVideo { blob: Blob; mimeType: string; extension: "mp4" | "webm" }
export interface PrevisRecorder {
  add(frame: CanvasImageSource, index: number, forceKeyFrame?: boolean): Promise<void>;
  finish(): Promise<PrevisVideo>;
  close(): void;
}

interface Chunk { data: Uint8Array<ArrayBuffer>; key: boolean; timestamp: number }

/** 只编码画面：优先 H.264（MP4），否则 VP9/VP8（WebM）。 */
export async function createPrevisRecorder(width: number, height: number, fps: number, signal?: AbortSignal): Promise<PrevisRecorder> {
  signal?.throwIfAborted();
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") throw new Error("当前浏览器不支持视频编码（WebCodecs），请用新版 Chrome 或 Edge 打开再导出预演小样");
  if (![width, height, fps].every(value => Number.isSafeInteger(value) && value > 0) || width % 2 || height % 2) throw new Error("预演视频需要正偶数宽高和正整数帧率");
  // 按实际画幅选级别：同为长边 1920，4:3 的 1920×1440 已超出 AVC Level 4 的宏块上限。
  const blocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  const rate = blocks * fps;
  const level = blocks <= 3600 && rate <= 108000 ? "1f" : blocks <= 5120 && rate <= 216000 ? "20" : blocks <= 8192 && rate <= 245760 ? "28" : "32";
  const pixels = width * height;
  const vp9Level = pixels <= 983040 && pixels * fps <= 36864000 ? 31 : pixels <= 2228224 && pixels * fps <= 83558400 ? 40 : 50;
  const codecs = [`avc1.6400${level}`, `avc1.4d00${level}`, `avc1.4200${level}`, `vp09.00.${vp9Level}.08`, "vp8"];
  for (const codec of codecs) {
    for (const hardwareAcceleration of ["prefer-hardware", "no-preference"] as const) {
      // 离线导出不能用 realtime：编码器跟不上时允许丢帧。硬编不可用时让浏览器自行选择实现。
      const config: VideoEncoderConfig = { codec, width, height, framerate: fps, bitrate: Math.round(pixels * fps * 0.1), hardwareAcceleration, latencyMode: "quality" };
      if (codec.startsWith("avc1")) config.avc = { format: "avc" };
      signal?.throwIfAborted();
      if (!(await VideoEncoder.isConfigSupported(config).catch(() => undefined))?.supported) continue;
      signal?.throwIfAborted();
      try { return await startRecorder(config, fps, signal); } catch { signal?.throwIfAborted(); }
    }
  }
  signal?.throwIfAborted();
  throw new Error("当前浏览器没有可用的 H.264 / VP9 / VP8 视频编码器，无法导出预演小样");
}

async function startRecorder(config: VideoEncoderConfig, fps: number, signal?: AbortSignal): Promise<PrevisRecorder> {
  const chunks: Chunk[] = [];
  let description: Uint8Array | undefined;
  let failure: unknown;
  let submitted = 0;
  let resume: (() => void) | undefined;
  const wake = () => { resume?.(); resume = undefined; };
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, key: chunk.type === "key", timestamp: chunk.timestamp });
      const value = metadata?.decoderConfig?.description;
      if (value && !description) {
        const bytes = ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
        description = bytes.slice();
      }
    },
    error(error) { failure = error; wake(); },
  });
  function close() {
    signal?.removeEventListener("abort", close);
    if (encoder.state !== "closed") encoder.close();
    chunks.length = 0;
    wake();
  }
  function ensureOpen() {
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (encoder.state !== "configured") throw new Error("预演视频编码器已关闭");
  }
  signal?.addEventListener("abort", close, { once: true });
  const supportsDequeue = Reflect.has(encoder, "ondequeue");
  if (supportsDequeue) encoder.ondequeue = wake;
  try {
    encoder.configure(config);
    // configure 异步分配编码会话。空队列先等初始化，失败仍可换编码器，不必重拍。
    await encoder.flush();
    ensureOpen();
  } catch (error) {
    close();
    throw error;
  }
  const timestamp = (index: number) => Math.round(index * 1e6 / fps);
  return {
    async add(source, index, forceKeyFrame = false) {
      ensureOpen();
      if (index !== submitted) throw new Error("预演视频帧号不连续");
      // 每路只有一个顺序写入者。旧版 WebCodecs 没有 dequeue 时用 flush 限制积压。
      while (encoder.encodeQueueSize >= 6) {
        if (supportsDequeue) await new Promise<void>(resolve => { resume = resolve; });
        else await encoder.flush();
        ensureOpen();
      }
      const pts = timestamp(index);
      const frame = new VideoFrame(source, { timestamp: pts, duration: timestamp(index + 1) - pts });
      try {
        // LIVE 切换机位、进出黑场时也请求关键帧，不改变帧号或显示时间。
        encoder.encode(frame, { keyFrame: forceKeyFrame || index % (fps * 2) === 0 });
        submitted++;
      } finally { frame.close(); }
    },
    async finish() {
      try {
        ensureOpen();
        await encoder.flush();
        ensureOpen();
        if (!chunks[0]?.key || chunks[0].timestamp !== 0) throw new Error("预演视频缺少零时刻的起始关键帧");
        if (chunks.length !== submitted) throw new Error(`预演视频编码帧数不符：提交 ${submitted} 帧，收到 ${chunks.length} 帧`);
        // 允许 B 帧按解码顺序返回，但每个显示帧只能出现一次。
        const seen = new Uint8Array(submitted);
        for (const chunk of chunks) {
          const index = Math.round(chunk.timestamp * fps / 1e6);
          if (seen[index] !== 0 || !chunk.data.length) throw new Error("预演视频编码帧为空或时间戳异常");
          seen[index] = 1;
          // 各路硬编的时间戳精度可能不同，按显示帧号对齐 MP4 和 WebM，不改变解码顺序。
          chunk.timestamp = timestamp(index);
        }
        const { width, height } = config;
        if (config.avc) {
          if (!description?.length) throw new Error("H.264 编码器没有给出解码参数，无法封装 MP4");
          return { blob: new Blob(mp4Parts(chunks, description, width, height, fps), { type: "video/mp4" }), mimeType: "video/mp4", extension: "mp4" };
        }
        const codecId = config.codec === "vp8" ? "V_VP8" : "V_VP9";
        return { blob: new Blob(webmParts(chunks, codecId, width, height, fps), { type: "video/webm" }), mimeType: "video/webm", extension: "webm" };
      } finally { close(); }
    },
    close,
  };
}

// ---------- MP4 ----------
const text = (value: string) => [...value].map(char => char.charCodeAt(0));
const u32 = (value: number) => [value >>> 24 & 255, value >>> 16 & 255, value >>> 8 & 255, value & 255];
const u16 = (value: number) => [value >>> 8 & 255, value & 255];
type Part = number[] | Uint8Array;
const byteLength = (parts: Part[]) => parts.reduce((sum, part) => sum + part.length, 0);
function joinParts(parts: Part[]) {
  const out = new Uint8Array(byteLength(parts));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
function box(type: string, ...parts: Part[]) {
  return joinParts([u32(8 + byteLength(parts)), text(type), ...parts]);
}
const fullBox = (type: string, version: number, flags: number, ...parts: (number[] | Uint8Array)[]) => box(type, [version, flags >>> 16 & 255, flags >>> 8 & 255, flags & 255], ...parts);
const matrix = [...u32(0x00010000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x00010000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

export function muxMp4(chunks: Chunk[], avcC: Uint8Array, width: number, height: number, fps: number): Uint8Array<ArrayBuffer> {
  return joinParts(mp4Parts(chunks, avcC, width, height, fps));
}

// 导出直接把各段交给 Blob，避免先在 JS 堆中再拼出一份整片。三个时间表共用每帧一刻度。
function mp4Parts(chunks: Chunk[], avcC: Uint8Array, width: number, height: number, fps: number) {
  const count = chunks.length;
  // 硬件编码器可能输出B帧（解码顺序≠显示顺序）：这时写 ctts（v1，允许负偏移）给出每帧显示时间，没有重排就不写。
  const reordered = chunks.some((chunk, index) => Math.round(chunk.timestamp * fps / 1e6) !== index);
  const ftyp = box("ftyp", text("isom"), u32(512), text("isomiso2avc1mp41"));
  const moov = (dataOffset: number) => box("moov",
    fullBox("mvhd", 0, 0, u32(0), u32(0), u32(fps), u32(count), u32(0x00010000), u16(0x0100), new Array(10).fill(0), matrix, new Array(24).fill(0), u32(2)),
    box("trak",
      fullBox("tkhd", 0, 3, u32(0), u32(0), u32(1), u32(0), u32(count), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), matrix, u32(width << 16), u32(height << 16)),
      box("mdia",
        fullBox("mdhd", 0, 0, u32(0), u32(0), u32(fps), u32(count), u16(0x55c4), u16(0)),
        fullBox("hdlr", 0, 0, u32(0), text("vide"), new Array(12).fill(0), text("VideoHandler"), [0]),
        box("minf",
          fullBox("vmhd", 0, 1, new Array(8).fill(0)),
          box("dinf", fullBox("dref", 0, 0, u32(1), fullBox("url ", 0, 1))),
          box("stbl",
            fullBox("stsd", 0, 0, u32(1), box("avc1", new Array(6).fill(0), u16(1), new Array(16).fill(0), u16(width), u16(height), u32(0x00480000), u32(0x00480000), u32(0), u16(1), new Array(32).fill(0), u16(0x18), u16(0xffff), box("avcC", avcC))),
            fullBox("stts", 0, 0, u32(1), u32(count), u32(1)),
            ...(reordered ? [fullBox("ctts", 1, 0, u32(count), chunks.flatMap((chunk, index) => [...u32(1), ...u32(Math.round(chunk.timestamp * fps / 1e6) - index)]))] : []),
            fullBox("stss", 0, 0, u32(chunks.filter(chunk => chunk.key).length), chunks.flatMap((chunk, index) => chunk.key ? u32(index + 1) : [])),
            fullBox("stsc", 0, 0, u32(1), u32(1), u32(count), u32(1)),
            fullBox("stsz", 0, 0, u32(0), u32(count), chunks.flatMap(chunk => u32(chunk.data.length))),
            fullBox("stco", 0, 0, u32(1), u32(dataOffset)))))));
  // moov 放前面（边下边播）；它的大小与偏移值无关，先量一次再填真实偏移。
  const moovSize = moov(0).length;
  const dataSize = chunks.reduce((sum, chunk) => sum + chunk.data.length, 0);
  const head = moov(ftyp.length + moovSize + 8);
  const mdat = new Uint8Array([...u32(8 + dataSize), ...text("mdat")]);
  return [ftyp, head, mdat, ...chunks.map(chunk => chunk.data)];
}

// ---------- WebM ----------
function ebmlId(id: number) { const bytes: number[] = []; for (let value = id; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 255); return bytes; }
function ebmlSize(size: number) { const bytes = [0x01]; for (let shift = 6; shift >= 0; shift--) bytes.push(Math.floor(size / 2 ** (shift * 8)) & 255); return bytes; }
const elementHeader = (id: number, size: number) => new Uint8Array([...ebmlId(id), ...ebmlSize(size)]);
function element(id: number, ...parts: Part[]) {
  return joinParts([elementHeader(id, byteLength(parts)), ...parts]);
}
function uint(value: number, width = 0) { const bytes: number[] = []; for (let rest = value; rest > 0 || bytes.length === 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 255); while (bytes.length < width) bytes.unshift(0); return bytes; }
function float64(value: number) { const out = new Uint8Array(8); new DataView(out.buffer).setFloat64(0, value); return out; }

export function muxWebm(chunks: Chunk[], codecId: string, width: number, height: number, fps: number): Uint8Array<ArrayBuffer> {
  return joinParts(webmParts(chunks, codecId, width, height, fps));
}

function webmParts(chunks: Chunk[], codecId: string, width: number, height: number, fps: number) {
  const scale = 100000; // 每刻度 0.1ms，2 秒关键帧间距仍在有符号 16 位范围内。
  const header = element(0x1A45DFA3, element(0x4286, uint(1)), element(0x42F7, uint(1)), element(0x42F2, uint(4)), element(0x42F3, uint(8)), element(0x4282, text("webm")), element(0x4287, uint(4)), element(0x4285, uint(2)));
  const info = element(0x1549A966, element(0x2AD7B1, uint(scale)), element(0x4D80, text("WauleDirector")), element(0x5741, text("WauleDirector")), element(0x4489, float64(chunks.length * 1e9 / fps / scale)));
  const tracks = element(0x1654AE6B, element(0xAE, element(0xD7, uint(1)), element(0x73C5, uint(1)), element(0x83, uint(1)), element(0x86, text(codecId)), element(0x23E383, uint(Math.round(1e9 / fps))), element(0xE0, element(0xB0, uint(width)), element(0xBA, uint(height)))));
  // 按编码顺序写入，块内用真实 PTS。关键帧延迟时另开 Cluster，非关键帧不写入跳转表。
  const body: Uint8Array<ArrayBuffer>[] = [];
  const keys: { time: number; offset: number }[] = [];
  let cluster: Uint8Array<ArrayBuffer>[] = [];
  let start = 0, bodySize = 0;
  function flushCluster() {
    if (!cluster.length) return;
    const size = byteLength(cluster);
    const head = elementHeader(0x1F43B675, size);
    body.push(head, ...cluster);
    bodySize += head.length + size;
  }
  for (const chunk of chunks) {
    const time = Math.round(chunk.timestamp * 1000 / scale);
    if (!cluster.length || chunk.key || time - start > 32767 || time - start < -32768) {
      flushCluster();
      if (chunk.key) keys.push({ time, offset: bodySize });
      start = time;
      cluster = [element(0xE7, uint(time))];
    }
    cluster.push(elementHeader(0xA3, 4 + chunk.data.length), new Uint8Array([0x81, ...u16(time - start), chunk.key ? 0x80 : 0]), chunk.data);
  }
  flushCluster();
  // Cues 放在 Cluster 前面，位置用定长 8 字节，偏移相对 Segment 内容起点。
  const cues = (base: number) => element(0x1C53BB6B, ...keys.map(key => element(0xBB, element(0xB3, uint(key.time, 8)), element(0xB7, element(0xF7, uint(1)), element(0xF1, uint(base + key.offset, 8))))));
  const base = info.length + tracks.length + cues(0).length;
  return [header, elementHeader(0x18538067, base + bodySize), info, tracks, cues(base), ...body];
}
