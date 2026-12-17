import { join } from "node:path";
import { open, writeFile } from "@wauleflow/file";
import { packLocalTensor, unpackLocalTensor } from "@wauleflow/plugin-server/localModelClient";
import { runLocalModel } from "@/utils/localModel/inference";
import { audioFormatArgs } from "@/utils/localModel/audio/speech";
import { runAudioCommand } from "@/utils/localModel/audio/command";
// SenseVoiceSmall (FunAudioLLM, MIT) / sherpa-onnx ONNX export (Apache-2.0), revision 2365baeacb507f821a0c8120fcee3d484dba7a07.
import senseVoiceData from "@/utils/localModel/audio/senseVoiceData.json";

const sampleRate = 16000;
const fftSize = 512;
const frameLength = 400;
const frameShift = 160;
const melBins = 80;
const lfrWindow = 7;
const lfrShift = 6;
const languageIds: Record<string, number> = { auto: 0, zh: 3, en: 4, ja: 11, ko: 12 };
const withTextNorm = 14;
const cjkPattern = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
const hardBreakPattern = /[。！？!?;；]/;
const softBreakPattern = /[，,、：:]/;
const trailingPunctPattern = /^[,.;:!?'")\]}]$/;
const meaningfulPattern = /[\p{L}\p{N}]/u;

const negMean = Float32Array.from(senseVoiceData.negMean);
const invStddev = Float32Array.from(senseVoiceData.invStddev);
const tokens = senseVoiceData.tokens.split("\n");

const hammingWindow = Float32Array.from({ length: frameLength }, (_, i) => 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (frameLength - 1)));
const melFilters = Array.from({ length: melBins }, (_, bin) => {
  const hzToMel = (hz: number) => 1127 * Math.log(1 + hz / 700);
  const low = hzToMel(20), high = hzToMel(sampleRate / 2);
  const step = (high - low) / (melBins + 1);
  const left = low + bin * step, center = low + (bin + 1) * step, right = low + (bin + 2) * step;
  const binWidth = sampleRate / fftSize;
  let first = -1;
  const weights: number[] = [];
  for (let k = 0; k <= fftSize / 2; k++) {
    const mel = hzToMel(k * binWidth);
    const weight = mel > left && mel < right ? (mel <= center ? (mel - left) / (center - left) : (right - mel) / (right - center)) : 0;
    if (weight > 0) {
      if (first < 0) first = k;
      weights.push(weight);
    } else if (first >= 0) break;
  }
  return { first: Math.max(0, first), weights: Float32Array.from(weights) };
});

function computePowerSpectrum(real: Float32Array, imag: Float32Array, power: Float32Array) {
  for (let i = 1, j = 0; i < fftSize; i++) {
    let bit = fftSize >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = real[i]!; real[i] = real[j]!; real[j] = tr;
      const ti = imag[i]!; imag[i] = imag[j]!; imag[j] = ti;
    }
  }
  for (let len = 2; len <= fftSize; len <<= 1) {
    const angle = -2 * Math.PI / len;
    const stepRe = Math.cos(angle), stepIm = Math.sin(angle);
    for (let i = 0; i < fftSize; i += len) {
      let curRe = 1, curIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const ur = real[i + j]!, ui = imag[i + j]!;
        const vr = real[i + j + half]! * curRe - imag[i + j + half]! * curIm;
        const vi = real[i + j + half]! * curIm + imag[i + j + half]! * curRe;
        real[i + j] = ur + vr; imag[i + j] = ui + vi;
        real[i + j + half] = ur - vr; imag[i + j + half] = ui - vi;
        const nextRe = curRe * stepRe - curIm * stepIm;
        curIm = curRe * stepIm + curIm * stepRe;
        curRe = nextRe;
      }
    }
  }
  for (let k = 0; k <= fftSize / 2; k++) power[k] = real[k]! * real[k]! + imag[k]! * imag[k]!;
}

// 与 sherpa-onnx SenseVoice 前端对齐：16 kHz、25 ms 窗 / 10 ms 移、Hamming 窗、80 维 Fbank + LFR(7,6) + CMVN。
function extractFeatures(pcm: Int16Array) {
  const padded = pcm.length >= frameLength ? pcm : (() => { const copy = new Int16Array(frameLength); copy.set(pcm); return copy; })();
  const fbankFrames = Math.floor((padded.length - frameLength) / frameShift) + 1;
  const fbank = new Float32Array(fbankFrames * melBins);
  const real = new Float32Array(fftSize), imag = new Float32Array(fftSize), power = new Float32Array(fftSize / 2 + 1);
  for (let frame = 0; frame < fbankFrames; frame++) {
    const start = frame * frameShift;
    let mean = 0;
    for (let i = 0; i < frameLength; i++) mean += padded[start + i]!;
    mean /= frameLength;
    real.fill(0);
    imag.fill(0);
    for (let i = 0; i < frameLength; i++) {
      const current = padded[start + i]! - mean;
      const previous = i === 0 ? current : padded[start + i - 1]! - mean;
      real[i] = (current - 0.97 * previous) * hammingWindow[i]!;
    }
    computePowerSpectrum(real, imag, power);
    const offset = frame * melBins;
    for (let bin = 0; bin < melBins; bin++) {
      const { first, weights } = melFilters[bin]!;
      let energy = 0;
      for (let j = 0; j < weights.length; j++) energy += power[first + j]! * weights[j]!;
      fbank[offset + bin] = Math.log(Math.max(energy, 1.1920929e-7));
    }
  }
  const frames = 1 + Math.floor((fbankFrames - 1) / lfrShift);
  const featureDim = melBins * lfrWindow;
  const features = new Float32Array(frames * featureDim);
  const leftContext = Math.floor((lfrWindow - 1) / 2);
  for (let i = 0; i < frames; i++) {
    const center = i * lfrShift, outOffset = i * featureDim;
    for (let j = 0; j < lfrWindow; j++) {
      const source = Math.min(fbankFrames - 1, Math.max(0, center + j - leftContext));
      const inOffset = source * melBins;
      for (let bin = 0; bin < melBins; bin++) {
        const idx = j * melBins + bin;
        features[outOffset + idx] = (fbank[inOffset + bin]! + negMean[idx]!) * invStddev[idx]!;
      }
    }
  }
  return { features, frames };
}

// 将块内语音按自然停顿切为不超过 18 秒的片段（单次输出 <= 29 MiB，远低于 64 MiB 限制），同时跳过纯静音防幻觉。
function segmentSpeech(pcm: Int16Array): [number, number][] {
  const step = 320; // 20 ms
  const totalFrames = Math.floor(pcm.length / step);
  if (!totalFrames) {
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]!) / 32768);
    return peak >= 0.002 ? [[0, pcm.length]] : [];
  }
  const rms = new Float32Array(totalFrames);
  const sorted = new Float32Array(totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    let sum = 0;
    const base = f * step;
    for (let i = 0; i < step; i++) {
      const value = pcm[base + i]! / 32768;
      sum += value * value;
    }
    const level = Math.sqrt(sum / step);
    rms[f] = level;
    sorted[f] = level;
  }
  sorted.sort();
  const peakRms = sorted[Math.floor(totalFrames * 0.98)] ?? 0;
  if (peakRms < 0.0015) return [];
  const floorRms = sorted[Math.floor(totalFrames * 0.15)] ?? 0;
  const threshold = Math.max(0.004, Math.min(peakRms * 0.22, floorRms * 2 + 0.004));
  const regions: [number, number][] = [];
  let start = -1, quiet = 0;
  for (let f = 0; f < totalFrames; f++) {
    if (rms[f]! >= threshold) {
      if (start < 0) start = f;
      quiet = 0;
    } else if (start >= 0) {
      quiet++;
      if (quiet >= 40) {
        const end = f - quiet + 1;
        if (end - start >= 3) regions.push([Math.max(0, start - 10), Math.min(totalFrames, end + 10)]);
        start = -1; quiet = 0;
      }
    }
  }
  if (start >= 0) {
    const end = totalFrames - quiet;
    if (end - start >= 3) regions.push([Math.max(0, start - 10), Math.min(totalFrames, end + 10)]);
  }
  if (!regions.length) regions.push([0, totalFrames]);
  const maxFrames = 900; // 18 s
  const merged: [number, number][] = [];
  for (const [from, to] of regions) {
    const prev = merged.at(-1);
    if (prev && from - prev[1] <= 60 && to - prev[0] <= maxFrames) prev[1] = Math.max(prev[1], to);
    else merged.push([from, to]);
  }
  const segments: [number, number][] = [];
  for (let [from, to] of merged) {
    while (to - from > maxFrames) {
      let cut = from + 750, lowest = Infinity;
      for (let at = from + 600; at <= from + 890; at++) {
        let energy = 0;
        for (let k = -3; k <= 3; k++) energy += rms[at + k] ?? 0;
        if (energy < lowest) { lowest = energy; cut = at; }
      }
      segments.push([from * step, cut * step]);
      from = cut;
    }
    segments.push([from * step, Math.min(pcm.length, to * step)]);
  }
  return segments;
}

// 长录音分块读取时，在 5 分钟边界前 4 秒最安静的 50 ms 处切开。
function chooseCut(audio: Buffer) {
  const window = sampleRate / 20 * 2;
  let cut = audio.length, lowest = Infinity;
  for (let at = audio.length - sampleRate * 4; at + window <= audio.length; at += window) {
    let energy = 0;
    for (let i = at; i < at + window; i += 2) energy += Math.abs(audio.readInt16LE(i));
    if (energy <= lowest) { lowest = energy; cut = at + window / 2; }
  }
  return cut;
}

function appendPiece(text: string, token: string) {
  const hasBoundary = token.startsWith("▁");
  const piece = hasBoundary ? token.slice(1) : token;
  if (!piece) return text;
  if (!text) return piece;
  const prevChar = text.at(-1)!, nextChar = piece[0]!;
  if (hasBoundary && !cjkPattern.test(prevChar) && !cjkPattern.test(nextChar) && !trailingPunctPattern.test(nextChar)) {
    return `${text} ${piece}`;
  }
  return text + piece;
}

function visualWidth(text: string) {
  let width = 0;
  for (const ch of text) width += cjkPattern.test(ch) ? 2 : 1;
  return width;
}

function formatTimestamp(ms: number) {
  const clamped = Math.max(0, Math.round(ms));
  const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
  return `${pad(clamped / 3600000)}:${pad(clamped / 60000 % 60)}:${pad(clamped / 1000 % 60)},${String(clamped % 1000).padStart(3, "0")}`;
}

interface SubtitleCue { start: number; end: number; text: string }

function decodeSegmentCues(logits: Float32Array, timeSteps: number, vocabSize: number, segStartMs: number, segEndMs: number, minStartMs: number) {
  let previous = 0;
  const items: { token: string; ms: number }[] = [];
  for (let t = 0; t < timeSteps; t++) {
    let best = 0, bestScore = -Infinity;
    const base = t * vocabSize;
    for (let v = 0; v < vocabSize; v++) {
      const score = logits[base + v]!;
      if (!Number.isFinite(score)) throw new Error("语音模型输出了无效的采样数据");
      if (score > bestScore) { bestScore = score; best = v; }
    }
    if (best !== 0 && best !== previous) {
      const token = tokens[best] ?? "";
      // 前 4 帧为语种、情感、事件与文本规范化查询输出，正文从第 4 帧起每帧对应 60 ms。
      if (t >= 4 && !(token.startsWith("<|") && token.endsWith("|>"))) {
        items.push({ token, ms: segStartMs + (t - 4) * 60 });
      }
    }
    previous = best;
  }
  const cues: SubtitleCue[] = [];
  let text = "", start = -1, lastMs = -1, prevEnd = minStartMs;
  function flush(endMs: number) {
    const cleaned = text.trim();
    if (cleaned && meaningfulPattern.test(cleaned) && start >= 0) {
      const cueStart = Math.max(prevEnd, start);
      const cueEnd = Math.min(segEndMs, Math.max(cueStart + 180, endMs));
      if (cueEnd > cueStart) {
        cues.push({ start: cueStart, end: cueEnd, text: cleaned });
        prevEnd = cueEnd;
      }
    }
    text = ""; start = -1; lastMs = -1;
  }
  for (let i = 0; i < items.length; i++) {
    const { token, ms } = items[i]!;
    if (start >= 0 && ms - lastMs >= 650) flush(Math.min(ms, lastMs + 240));
    if (start < 0) start = Math.max(prevEnd, segStartMs, ms - 60);
    text = appendPiece(text, token);
    lastMs = ms;
    const nextMs = items[i + 1]?.ms;
    const width = visualWidth(text);
    const shouldBreak = hardBreakPattern.test(token)
      || (softBreakPattern.test(token) && width >= 32)
      || (width >= 68 && (cjkPattern.test(token) || (items[i + 1]?.token.startsWith("▁") ?? true)));
    if (shouldBreak) {
      const nextStart = nextMs !== undefined ? Math.max(ms + 60, nextMs - 60) : segEndMs;
      flush(Math.min(ms + 240, nextStart));
    }
  }
  flush(lastMs >= 0 ? Math.min(segEndMs, lastMs + 300) : segEndMs);
  return cues;
}

export async function transcribeSpeech(ffmpeg: string, source: string, temporary: string,
  options: { language: string; pcm?: { format: string; sampleRate: number; channels: number } },
  progress: (completed: number, total: number) => void, signal: AbortSignal) {
  const languageId = languageIds[options.language];
  if (languageId === undefined) throw new Error("字幕语言无效");
  await runAudioCommand(ffmpeg, ["-hide_banner", "-loglevel", "error", "-nostdin", "-n", ...audioFormatArgs(options.pcm), "-i", source,
    "-map", "0:a:0", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "speech.pcm"], temporary, signal);
  const file = await open(join(temporary, "speech.pcm"), "r");
  const target = join(temporary, "subtitles.srt");
  try {
    const { size } = await file.stat();
    if (!size || size % 2) throw new Error("音频中没有可识别的采样");
    const cues: SubtitleCue[] = [];
    const chunk = 5 * 60 * sampleRate * 2;
    const languageTensor = packLocalTensor("int32", [1], new Int32Array([languageId]));
    const normTensor = packLocalTensor("int32", [1], new Int32Array([withTextNorm]));
    progress(0, size);
    for (let pos = 0; pos < size;) {
      signal.throwIfAborted();
      const audio = Buffer.alloc(Math.min(chunk, size - pos));
      for (let at = 0; at < audio.length;) {
        const { bytesRead } = await file.read(audio, at, audio.length - at, pos + at);
        if (!bytesRead) throw new Error("读取音频片段失败");
        at += bytesRead;
      }
      const segment = pos + audio.length === size ? audio : audio.subarray(0, chooseCut(audio));
      const sampleCount = segment.length / 2;
      const pcm = new Int16Array(segment.buffer, segment.byteOffset, sampleCount);
      const chunkOffsetMs = pos * 1000 / (2 * sampleRate);
      for (const [from, to] of segmentSpeech(pcm)) {
        signal.throwIfAborted();
        const { features, frames } = extractFeatures(pcm.subarray(from, to));
        const { outputs } = await runLocalModel({
          id: "whisper",
          device: "cpu",
          inputs: {
            x: packLocalTensor("float32", [1, frames, melBins * lfrWindow], features),
            x_length: packLocalTensor("int32", [1], new Int32Array([frames])),
            language: languageTensor,
            text_norm: normTensor,
          },
          outputs: ["logits"],
        }, signal);
        const logitsTensor = outputs.logits;
        if (logitsTensor?.type !== "float32" || logitsTensor.dims.length !== 3 || logitsTensor.dims[0] !== 1 || logitsTensor.dims[2] !== tokens.length) {
          throw new Error("字幕模型返回了无效的结果");
        }
        const timeSteps = logitsTensor.dims[1]!;
        const bytes = unpackLocalTensor(logitsTensor);
        if (bytes.byteLength !== timeSteps * tokens.length * 4) throw new Error("字幕模型返回了无效的结果");
        const logits = new Float32Array(bytes.buffer, bytes.byteOffset, timeSteps * tokens.length);
        const segStartMs = chunkOffsetMs + from * 1000 / sampleRate;
        const segEndMs = chunkOffsetMs + to * 1000 / sampleRate;
        cues.push(...decodeSegmentCues(logits, timeSteps, tokens.length, segStartMs, segEndMs, cues.at(-1)?.end ?? 0));
        progress(pos + to * 2, size);
      }
      pos += segment.length;
      progress(pos, size);
    }
    if (!cues.length) throw new Error("未识别到对白，可尝试指定对白语言");
    const srt = cues.map((cue, index) => `${index + 1}\n${formatTimestamp(cue.start)} --> ${formatTimestamp(cue.end)}\n${cue.text}\n`).join("\n");
    await writeFile(target, srt, { flag: "wx" });
    return [target];
  } finally {
    await file.close();
  }
}
