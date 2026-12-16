import { createReadToolDefinition } from "@earendil-works/pi-coding-agent";
import { createReadStream, lstat, realpath } from "@wauleflow/file";
import { parseAssetRequest } from "@wauleflow/tool-asset-operator/runtime";
import type { ToolContext } from "@wauleflow/tools-scaffold/runtime";
import { resolve } from "node:path";
import {
  createAssetDirectory,
  getAssetsDirectory,
  importAssetFile,
  moveAsset,
  normalizeAssetPath,
  readAssetFile,
  readAssetMeta,
  removeAsset,
  writeAssetFile,
  writeAssetFileStream,
} from "@/utils/assets";
import { protectWorkspaceRoot, resolveWorkspacePath } from "@/utils/workspace/files";
import { queryMentionAssets } from "./mentionFiles";
import { mentionAssetType } from "./mentionSources";
import { getDocumentMimeType } from "@/lib/documentFormats";
import { readDocument } from "@/utils/documents";

const supportedImageMimeTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp"]);

function detectImageMimeTypeFromBuffer(buffer: Uint8Array): string | null {
  if (buffer.byteLength >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return buffer[3] === 0xf7 ? null : "image/jpeg";
  }
  if (
    buffer.byteLength >= 16
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
    && buffer[12] === 0x49 && buffer[13] === 0x48 && buffer[14] === 0x44 && buffer[15] === 0x52
  ) {
    // 排除 APNG（与 pi-coding-agent 的 detectSupportedImageMimeType 一致）
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    let offset = 8;
    while (offset + 8 <= buffer.byteLength) {
      const length = view.getUint32(offset);
      const type = String.fromCharCode(buffer[offset + 4]!, buffer[offset + 5]!, buffer[offset + 6]!, buffer[offset + 7]!);
      if (type === "acTL") return null;
      if (type === "IDAT") break;
      const next = offset + 8 + length + 4;
      if (next <= offset || next > buffer.byteLength) break;
      offset = next;
    }
    return "image/png";
  }
  if (
    buffer.byteLength >= 6
    && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38
    && (buffer[4] === 0x37 || buffer[4] === 0x39) && buffer[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    buffer.byteLength >= 12
    && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return "image/webp";
  }
  if (buffer.byteLength >= 26 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const declaredSize = view.getUint32(2, true);
    const pixelOffset = view.getUint32(10, true);
    const dibSize = view.getUint32(14, true);
    if ((declaredSize === 0 || declaredSize >= 26) && pixelOffset >= 14 + dibSize && (declaredSize === 0 || pixelOffset < declaredSize)) {
      const planes = dibSize === 12 ? view.getUint16(22, true) : (dibSize >= 40 && dibSize <= 124 && buffer.byteLength >= 30 ? view.getUint16(26, true) : 0);
      const bpp = dibSize === 12 ? view.getUint16(24, true) : (dibSize >= 40 && dibSize <= 124 && buffer.byteLength >= 30 ? view.getUint16(28, true) : 0);
      if (planes === 1 && [1, 4, 8, 16, 24, 32].includes(bpp)) return "image/bmp";
    }
  }
  return null;
}

function normalizeSnapshotPath(value: string): string {
  return resolve(value)
    .normalize("NFC")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ")
    .replace(/[\u2018\u2019]/g, "'");
}

async function resolveWorkspaceSourceFile(cwd: string, rawPath: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const normalized = normalizeAssetPath(rawPath);
  let directory: string;
  try { directory = await realpath(cwd); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") throw Object.assign(new Error("当前工作目录不存在，无法读取来源文件"), { status: 404, code });
    throw error;
  }
  let source;
  try { source = await resolveWorkspacePath(directory, normalized); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") throw Object.assign(new Error(`工作区来源文件不存在：${normalized}`), { status: 404, code });
    if (code === "ENOTDIR") throw Object.assign(new Error(`工作区来源路径的父级不是文件夹：${normalized}`), { status: 400, code });
    throw error;
  }
  protectWorkspaceRoot(directory, source.path);
  signal?.throwIfAborted();
  let info;
  try { info = await lstat(source.path); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") throw Object.assign(new Error(`工作区来源文件不存在：${normalized}`), { status: 404, code });
    throw error;
  }
  if (!info.isFile()) throw Object.assign(new Error(`来源必须是当前工作区内的普通文件：${normalized}`), { status: 400 });
  return source.path;
}

export function createAssetContext(cwd: string, workspaceAvailable = true): NonNullable<ToolContext["assets"]> {
  return {
    async execute(id, params, signal, onUpdate, executionContext) {
      const request = parseAssetRequest(params);
      const { action, path, target } = request;
      signal?.throwIfAborted();
      let result;
      if (action === "list") {
        result = await queryMentionAssets({ path, query: request.query, cursor: request.cursor, limit: request.limit, signal });
      } else if (action === "read") {
        const normalizedPath = normalizeAssetPath(path!);
        const { mimeType, dataType } = mentionAssetType(normalizedPath);
        const isDocument = !!getDocumentMimeType(normalizedPath, mimeType);
        const isPotentialImage = supportedImageMimeTypes.has(mimeType);
        if (dataType !== "STRING" && !isPotentialImage && !isDocument) {
          const meta = await readAssetMeta(normalizedPath, signal);
          const details = { path: meta.path, revision: meta.revision, mimeType, size: meta.size };
          return {
            content: [{ type: "text", text: `${JSON.stringify(details)}\n此格式不直接展示内容；使用 import 复制到工作区后预览或交给相应节点。` }],
            details,
          };
        }
        const file = await readAssetFile(normalizedPath, signal);
        const detectedImageMime = isPotentialImage ? detectImageMimeTypeFromBuffer(file.content) : null;
        if (isPotentialImage && !detectedImageMime) {
          const details = { path: file.path, revision: file.revision, mimeType, size: file.content.byteLength };
          return {
            content: [{ type: "text", text: `${JSON.stringify(details)}\n此图片文件无法识别或已损坏，未直接展示图像；可使用 import 复制到工作区排查。` }],
            details,
          };
        }
        const effectiveMimeType = detectedImageMime ?? mimeType;
        const details = {
          path: file.path,
          revision: file.revision,
          mimeType: effectiveMimeType,
          size: file.content.byteLength,
          ...(isDocument ? { contentType: "text/markdown" } : {}),
        };
        const root = await getAssetsDirectory();
        const absolutePath = resolve(root, file.path);
        const expectedSnapshotPath = normalizeSnapshotPath(absolutePath);
        const allowSnapshot = (candidate: string) => {
          signal?.throwIfAborted();
          if (normalizeSnapshotPath(candidate) !== expectedSnapshotPath) throw new Error("只能读取本次已授权的素材快照");
        };
        const reader = createReadToolDefinition(root, { operations: {
          access: async candidate => { allowSnapshot(candidate); },
          readFile: async candidate => { allowSnapshot(candidate); return detectedImageMime ? file.content : readDocument(file.path, file.content, effectiveMimeType); },
          detectImageMimeType: async candidate => { allowSnapshot(candidate); return detectedImageMime; },
        } });
        const readContext = executionContext ? { ...executionContext, cwd: root } : executionContext;
        let read;
        try {
          read = await reader.execute(id, { path: absolutePath, offset: request.offset, limit: request.limit }, signal, onUpdate, readContext);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const offsetMatch = /^Offset (\d+) is beyond end of file \((\d+) lines total\)$/.exec(message);
          if (offsetMatch) {
            throw Object.assign(new Error(`起始行号 offset (${offsetMatch[1]}) 超出文件总行数（共 ${offsetMatch[2]} 行），请调整 offset 后重试`), { status: 400 });
          }
          throw error;
        }
        const sanitizedContent = read.content.map(part =>
          part.type === "text" && part.text.includes(absolutePath)
            ? { ...part, text: part.text.replaceAll(absolutePath, file.path) }
            : part,
        );
        return { content: [{ type: "text", text: JSON.stringify(details) }, ...sanitizedContent], details: { ...read.details, ...details } };
      } else if (action === "create" || action === "update") {
        if (request.content !== undefined) {
          result = await writeAssetFile(path!, request.content, request.revision);
        } else {
          if (!workspaceAvailable) {
            throw Object.assign(new Error("当前对话未提供工作目录，无法从工作区读取来源文件 sourcePath"), { status: 400 });
          }
          const sourceFile = await resolveWorkspaceSourceFile(cwd, request.sourcePath!, signal);
          signal?.throwIfAborted();
          const stream = createReadStream(sourceFile, { highWaterMark: 1024 * 1024, signal });
          try {
            result = await writeAssetFileStream(path!, stream, request.revision, signal);
          } finally {
            stream.destroy();
          }
        }
      } else if (action === "import") {
        if (!workspaceAvailable) {
          throw Object.assign(new Error("当前对话未提供工作目录，无法将素材导入工作区"), { status: 400 });
        }
        const imported = await importAssetFile(cwd, path!, target, signal);
        const { mimeType, dataType } = mentionAssetType(imported.path);
        const details = { ...imported, mimeType };
        const url = imported.workspacePath.split("/").map(encodeURIComponent).join("/");
        const preview = dataType === "IMAGE" ? `\n![导入素材](<${url}>)` : "";
        return { content: [{ type: "text", text: `${JSON.stringify(details)}${preview}` }], details };
      } else if (action === "mkdir") {
        const created = await createAssetDirectory(path!, true);
        result = { action, path: created.path, ...(created.existed ? { existed: true } : {}) };
      } else if (action === "move") {
        const moved = await moveAsset(path!, target!, true);
        result = { action, path: moved.path, target: moved.target };
      } else {
        const removed = await removeAsset(path!);
        result = { action, path: removed.path };
      }
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  };
}
