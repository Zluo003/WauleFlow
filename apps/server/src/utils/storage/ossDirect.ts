import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
  chmod,
  createReadStream,
  createWriteStream,
  link,
  mkdir,
  open,
  rename,
  stat,
  unlink,
} from "@wauleflow/file";
import { fetchCloudJson } from "@/utils/auth";

export const maxOssFileBytes = Number.MAX_SAFE_INTEGER;
const headTailBytes = 4096;
const defaultMultipartConcurrency = 4;
const maxDownloadResumeRetries = 3;
const downloadRetryDelayMs = 1500;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise(resolve => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type OssUploadPurpose = "input" | "relay" | "thumb";

export type FileHashSummary = {
  sizeBytes: number;
  sha256: string;
  headTailHash: string;
};

type UploadPartSignature = {
  part_number: number;
  url: string;
  headers?: Record<string, string>;
};

type UploadInitResponse = {
  session_id: string;
  object_key: string;
  instant_hit?: boolean;
  upload_mode?: "single" | "multipart";
  put_url?: string;
  headers?: Record<string, string>;
  upload_id?: string;
  part_size?: number;
  part_urls?: UploadPartSignature[];
  expires_at?: string;
  accelerated?: boolean;
};

type UploadCompleteResponse = {
  object_key: string;
  size_bytes: number;
  sha256: string;
  status: string;
};

export type OssUploadResult = {
  objectKey: string;
  sizeBytes: number;
  sha256: string;
  headTailHash: string;
  instantHit: boolean;
  accelerated: boolean;
};

export function computeBufferHashes(buffer: Uint8Array): FileHashSummary {
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const head = buffer.subarray(0, Math.min(headTailBytes, buffer.byteLength));
  const tailStart = Math.max(0, buffer.byteLength - headTailBytes);
  const tail = buffer.subarray(tailStart);
  const headTailHash = createHash("sha256").update(head).update(tail).digest("hex");
  return { sizeBytes: buffer.byteLength, sha256, headTailHash };
}

export async function computeFileHashes(filePath: string, signal?: AbortSignal): Promise<FileHashSummary> {
  signal?.throwIfAborted();
  const info = await stat(filePath);
  if (!info.isFile()) throw Object.assign(new Error("只能上传普通文件"), { status: 400 });
  if (info.size <= 0) {
    throw Object.assign(new Error("文件不能为空"), { status: 400 });
  }
  const sizeBytes = info.size;

  // 计算首尾各 4KB 的快速指纹
  const handle = await open(filePath, "r");
  let headTailHash: string;
  try {
    const headLen = Math.min(headTailBytes, sizeBytes);
    const headBuf = Buffer.allocUnsafe(headLen);
    await handle.read(headBuf, 0, headLen, 0);
    const tailLen = Math.min(headTailBytes, sizeBytes);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    await handle.read(tailBuf, 0, tailLen, Math.max(0, sizeBytes - tailLen));
    headTailHash = createHash("sha256").update(headBuf).update(tailBuf).digest("hex");
  } finally {
    await handle.close();
  }

  // 全量流式计算 SHA-256（零整文件内存驻留）
  const hash = createHash("sha256");
  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024, signal });
  for await (const chunk of stream) {
    signal?.throwIfAborted();
    hash.update(chunk as Buffer);
  }
  return { sizeBytes, sha256: hash.digest("hex"), headTailHash };
}

function sanitizeHeaders(raw?: Record<string, string>): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

function extractEtag(response: Response): string {
  const raw = response.headers.get("etag") ?? response.headers.get("ETag") ?? "";
  return raw.trim();
}

async function putStreamToOss(
  url: string,
  headers: Record<string, string>,
  body: ReadableStream<Uint8Array> | Uint8Array,
  contentLength: number,
  signal?: AbortSignal,
): Promise<string> {
  const finalHeaders: Record<string, string> = { ...headers };
  if (!Object.keys(finalHeaders).some(name => name.toLowerCase() === "content-length")) {
    finalHeaders["Content-Length"] = String(contentLength);
  }
  const init: RequestInit & { duplex?: "half" } = {
    method: "PUT",
    headers: finalHeaders,
    body: body as unknown as RequestInit["body"],
    signal,
    redirect: "error",
  };
  if (!(body instanceof Uint8Array)) {
    init.duplex = "half";
  }
  const response = await fetch(url, init);
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw Object.assign(
      new Error(`直传对象存储失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 200)}` : ""}`),
      { status: response.status >= 500 ? 502 : response.status },
    );
  }
  await response.body?.cancel().catch(() => {});
  return extractEtag(response);
}

export async function uploadFileToOss(options: {
  filePath: string;
  purpose: OssUploadPurpose;
  filename?: string;
  mimeType?: string;
  signal?: AbortSignal;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
}): Promise<OssUploadResult> {
  const { filePath, purpose, signal, onProgress } = options;
  const filename = options.filename || basename(filePath) || "file.bin";
  const mimeType = options.mimeType || "application/octet-stream";

  const hashes = await computeFileHashes(filePath, signal);
  const initRes = await fetchCloudJson<UploadInitResponse>("/api/v1/storage/uploads/init", {
    method: "POST",
    authenticated: true,
    body: {
      purpose,
      filename,
      mime_type: mimeType,
      size_bytes: hashes.sizeBytes,
      sha256: hashes.sha256,
      head_tail_hash: hashes.headTailHash,
    },
    signal,
  });

  if (initRes.instant_hit) {
    onProgress?.(hashes.sizeBytes, hashes.sizeBytes);
    return {
      objectKey: initRes.object_key,
      sizeBytes: hashes.sizeBytes,
      sha256: hashes.sha256,
      headTailHash: hashes.headTailHash,
      instantHit: true,
      accelerated: Boolean(initRes.accelerated),
    };
  }

  let completeBody: { etag?: string; parts?: { part_number: number; etag: string }[] };
  if (initRes.upload_mode === "multipart" && Array.isArray(initRes.part_urls) && initRes.part_urls.length > 0) {
    const partSize = initRes.part_size && initRes.part_size > 0
      ? initRes.part_size
      : Math.ceil(hashes.sizeBytes / initRes.part_urls.length);
    const orderedParts = [...initRes.part_urls].sort((a, b) => a.part_number - b.part_number);
    const completedParts: { part_number: number; etag: string }[] = new Array(orderedParts.length);
    let uploadedBytes = 0;
    let cursor = 0;

    const worker = async () => {
      while (cursor < orderedParts.length) {
        signal?.throwIfAborted();
        const index = cursor++;
        const part = orderedParts[index]!;
        const start = (part.part_number - 1) * partSize;
        const end = Math.min(hashes.sizeBytes - 1, start + partSize - 1);
        const chunkLength = end - start + 1;
        const nodeStream = createReadStream(filePath, { start, end, highWaterMark: 512 * 1024, signal });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
        const etag = await putStreamToOss(part.url, sanitizeHeaders(part.headers), webStream, chunkLength, signal);
        completedParts[index] = { part_number: part.part_number, etag };
        uploadedBytes += chunkLength;
        onProgress?.(Math.min(uploadedBytes, hashes.sizeBytes), hashes.sizeBytes);
      }
    };

    const concurrency = Math.min(defaultMultipartConcurrency, orderedParts.length);
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    completeBody = { parts: completedParts };
  } else {
    if (!initRes.put_url) {
      throw Object.assign(new Error("云端未返回有效的对象存储预签名上传地址"), { status: 502 });
    }
    const nodeStream = createReadStream(filePath, { highWaterMark: 1024 * 1024, signal });
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    const etag = await putStreamToOss(initRes.put_url, sanitizeHeaders(initRes.headers), webStream, hashes.sizeBytes, signal);
    onProgress?.(hashes.sizeBytes, hashes.sizeBytes);
    completeBody = { etag };
  }

  const completed = await fetchCloudJson<UploadCompleteResponse>(
    `/api/v1/storage/uploads/${encodeURIComponent(initRes.session_id)}/complete`,
    {
      method: "POST",
      authenticated: true,
      body: completeBody,
      signal,
    },
  );
  return {
    objectKey: completed.object_key || initRes.object_key,
    sizeBytes: hashes.sizeBytes,
    sha256: hashes.sha256,
    headTailHash: hashes.headTailHash,
    instantHit: false,
    accelerated: Boolean(initRes.accelerated),
  };
}

export async function uploadBufferToOss(options: {
  buffer: Uint8Array;
  purpose: OssUploadPurpose;
  filename: string;
  mimeType: string;
  signal?: AbortSignal;
}): Promise<OssUploadResult> {
  const { buffer, purpose, filename, mimeType, signal } = options;
  if (!buffer.byteLength) {
    throw Object.assign(new Error("缓冲区上传大小无效"), { status: 400 });
  }
  const hashes = computeBufferHashes(buffer);
  const initRes = await fetchCloudJson<UploadInitResponse>("/api/v1/storage/uploads/init", {
    method: "POST",
    authenticated: true,
    body: {
      purpose,
      filename,
      mime_type: mimeType,
      size_bytes: hashes.sizeBytes,
      sha256: hashes.sha256,
      head_tail_hash: hashes.headTailHash,
    },
    signal,
  });
  if (initRes.instant_hit) {
    return {
      objectKey: initRes.object_key,
      sizeBytes: hashes.sizeBytes,
      sha256: hashes.sha256,
      headTailHash: hashes.headTailHash,
      instantHit: true,
      accelerated: Boolean(initRes.accelerated),
    };
  }
  if (!initRes.put_url) {
    throw Object.assign(new Error("云端未返回有效的预签名上传地址"), { status: 502 });
  }
  const etag = await putStreamToOss(initRes.put_url, sanitizeHeaders(initRes.headers), buffer, hashes.sizeBytes, signal);
  const completed = await fetchCloudJson<UploadCompleteResponse>(
    `/api/v1/storage/uploads/${encodeURIComponent(initRes.session_id)}/complete`,
    {
      method: "POST",
      authenticated: true,
      body: { etag },
      signal,
    },
  );
  return {
    objectKey: completed.object_key || initRes.object_key,
    sizeBytes: hashes.sizeBytes,
    sha256: hashes.sha256,
    headTailHash: hashes.headTailHash,
    instantHit: false,
    accelerated: Boolean(initRes.accelerated),
  };
}

async function writeChunkToStream(stream: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      stream.off("error", onError);
      resolve();
    };
    const onError = (err: Error) => {
      stream.off("drain", onDrain);
      reject(err);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

async function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.once("error", reject);
    stream.end(() => {
      stream.off("error", reject);
      resolve();
    });
  });
}

function parseContentRange(header: string | null): { start: number; end: number; total: number | null } | null {
  if (!header) return null;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return null;
  if (match[3] === "*") return { start, end, total: null };
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || total <= end) return null;
  return { start, end, total };
}

export async function downloadUrlToFileStream(options: {
  url: string;
  targetPath: string;
  headers?: Record<string, string>;
  expectedSha256?: string;
  maxBytes?: number;
  exclusive?: boolean;
  signal?: AbortSignal;
  onProgress?: (downloadedBytes: number, totalBytes?: number) => void;
}): Promise<{ sizeBytes: number; sha256: string; contentType: string }> {
  const { url, targetPath, expectedSha256, exclusive = false, signal, onProgress } = options;
  const maxBytes = options.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : undefined;
  if (!/^https?:\/\//i.test(url)) {
    throw Object.assign(new Error("下载地址必须使用 HTTP 或 HTTPS 协议"), { status: 400 });
  }
  await mkdir(dirname(targetPath), { recursive: true });
  const tempPath = join(dirname(targetPath), `.download-${randomUUID()}.tmp`);
  const writer = createWriteStream(tempPath, { flags: "wx", mode: 0o600 });
  const hash = createHash("sha256");
  let downloadedBytes = 0;
  let contentType = "";
  let committed = false;

  try {
    let offset = 0;
    let totalBytes: number | undefined;
    let resumeAttempts = 0;
    const baseHeaders = sanitizeHeaders(options.headers);

    while (true) {
      signal?.throwIfAborted();
      const requestHeaders = offset > 0
        ? { ...baseHeaders, Range: `bytes=${offset}-` }
        : baseHeaders;

      let response: Response;
      try {
        response = await fetch(url, {
          method: "GET",
          headers: requestHeaders,
          signal,
        });
      } catch (error) {
        if (!signal?.aborted && resumeAttempts < maxDownloadResumeRetries) {
          resumeAttempts += 1;
          await sleepWithAbort(downloadRetryDelayMs * resumeAttempts, signal);
          continue;
        }
        throw error;
      }

      if (response.status !== 200 && response.status !== 206) {
        await response.body?.cancel().catch(() => {});
        const code = [401, 403, 404, 410].includes(response.status)
          ? "MEDIA_ASSET_URL_EXPIRED"
          : "MEDIA_ASSET_DOWNLOAD_FAILED";
        throw Object.assign(new Error(`流式下载文件失败（HTTP ${response.status}）`), {
          status: response.status,
          code,
        });
      }

      if (!contentType) {
        contentType = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      }

      let skipBytes = 0;
      if (response.status === 206) {
        const parsedRange = parseContentRange(response.headers.get("content-range"));
        if (offset > 0 && (!parsedRange || parsedRange.start !== offset)) {
          await response.body?.cancel().catch(() => {});
          throw Object.assign(new Error("断点续传响应范围与本地偏移不一致"), {
            status: 502,
            code: "MEDIA_ASSET_DOWNLOAD_FAILED",
          });
        }
        if (parsedRange?.total !== null && parsedRange?.total !== undefined) {
          if (maxBytes !== undefined && parsedRange.total > maxBytes) {
            await response.body?.cancel().catch(() => {});
            throw Object.assign(new Error("下载文件超过最大尺寸上限"), { status: 413 });
          }
          if (totalBytes !== undefined && totalBytes !== parsedRange.total) {
            await response.body?.cancel().catch(() => {});
            throw Object.assign(new Error("断点续传响应总大小与初始文件不一致"), {
              status: 502,
              code: "MEDIA_ASSET_DOWNLOAD_FAILED",
            });
          }
          totalBytes = parsedRange.total;
        }
      } else {
        const contentLen = Number(response.headers.get("content-length") ?? "0");
        if (maxBytes !== undefined && Number.isFinite(contentLen) && contentLen > maxBytes) {
          await response.body?.cancel().catch(() => {});
          throw Object.assign(new Error("下载文件超过最大尺寸上限"), { status: 413 });
        }
        if (offset === 0 && Number.isFinite(contentLen) && contentLen > 0) {
          totalBytes = contentLen;
        }
        if (offset > 0) {
          skipBytes = offset;
        }
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw Object.assign(new Error("下载响应体为空"), { status: 502 });
      }

      let streamInterrupted = false;
      try {
        while (true) {
          signal?.throwIfAborted();
          let readResult: Awaited<ReturnType<typeof reader.read>>;
          try {
            readResult = await reader.read();
          } catch (error) {
            if (!signal?.aborted && resumeAttempts < maxDownloadResumeRetries) {
              streamInterrupted = true;
              break;
            }
            throw error;
          }
          if (readResult.done) break;
          let chunk = readResult.value;
          if (!chunk || chunk.byteLength === 0) continue;

          if (skipBytes > 0) {
            if (chunk.byteLength <= skipBytes) {
              skipBytes -= chunk.byteLength;
              continue;
            }
            chunk = chunk.subarray(skipBytes);
            skipBytes = 0;
          }

          if (maxBytes !== undefined && downloadedBytes + chunk.byteLength > maxBytes) {
            throw Object.assign(new Error("下载文件超过最大尺寸上限"), { status: 413 });
          }
          await writeChunkToStream(writer, chunk);
          hash.update(chunk);
          downloadedBytes += chunk.byteLength;
          offset = downloadedBytes;
          onProgress?.(downloadedBytes, totalBytes);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }

      if (streamInterrupted) {
        resumeAttempts += 1;
        await sleepWithAbort(downloadRetryDelayMs * resumeAttempts, signal);
        continue;
      }
      if (totalBytes !== undefined && offset < totalBytes) {
        if (offset > 0 && resumeAttempts < maxDownloadResumeRetries) {
          resumeAttempts += 1;
          await sleepWithAbort(downloadRetryDelayMs * resumeAttempts, signal);
          continue;
        }
      }
      break;
    }

    await closeWriteStream(writer);
    if (downloadedBytes <= 0) {
      throw Object.assign(new Error("下载结果为空"), { status: 502 });
    }
    if (totalBytes !== undefined && downloadedBytes !== totalBytes) {
      throw Object.assign(new Error(`下载文件字节数不完整（预期 ${totalBytes}，实际 ${downloadedBytes}）`), {
        status: 502,
        code: "MEDIA_ASSET_DOWNLOAD_FAILED",
      });
    }
    const sha256 = hash.digest("hex");
    if (expectedSha256 && expectedSha256.trim().toLowerCase() !== sha256) {
      throw Object.assign(new Error("下载文件 SHA-256 完整性校验失败"), { status: 502, code: "SHA256_MISMATCH" });
    }

    if (exclusive) {
      await link(tempPath, targetPath);
      await unlink(tempPath).catch(() => {});
    } else {
      await rename(tempPath, targetPath);
    }
    if (process.platform !== "win32") {
      await chmod(targetPath, 0o644).catch(() => {});
    }
    committed = true;
    return { sizeBytes: downloadedBytes, sha256, contentType };
  } catch (error) {
    writer.destroy();
    if (!committed) {
      await unlink(tempPath).catch(() => {});
    }
    throw error;
  }
}
