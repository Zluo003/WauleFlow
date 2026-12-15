import axios from "axios";
import { ElMessage } from "element-plus";
import type { useVueFlow } from "@vue-flow/core";
import { uploadNodeFile } from "@wauleflow/nodes-scaffold/workspaceFiles";
import type { NodeOutput } from "@wauleflow/nodes-scaffold/values";
import http from "@/lib/http";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { getMediaMimeType, mediaMimeTypes } from "@wauleflow/node-shared/mediaTypes";

const assetDragType = "application/wauleflow-asset";
const sharedAssetDragType = "application/wauleflow-shared-asset";

export interface SharedAssetDragPayload {
  libraryId: string;
  itemId: string;
  filename: string;
  mimeType?: string;
  assetKind?: "image" | "video" | "audio" | "text" | "file";
}

export interface MaterializedAssetInput {
  relativePath: string;
  filename: string;
  mimeType?: string;
  assetKind?: "image" | "video" | "audio" | "text" | "file";
  textContent?: string;
}

const fileMimeTypes: Record<string, string> = {
  ...mediaMimeTypes,
  txt: "text/plain", md: "text/markdown", markdown: "text/markdown", csv: "text/csv", log: "text/plain",
  json: "application/json", xml: "application/xml", html: "text/html", css: "text/css", js: "text/javascript", ndjson: "application/x-ndjson",
};

const mediaExtensions: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/avif": "avif",
  "image/apng": "apng", "image/bmp": "bmp", "image/svg+xml": "svg", "image/x-icon": "ico",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/aac": "aac", "audio/flac": "flac",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "video/x-matroska": "mkv", "video/x-msvideo": "avi",
};

function inferredMediaType(file: File) {
  const type = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (/^(image|audio|video)\//.test(type)) return type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return fileMimeTypes[extension] ?? "";
}

export function getCanvasFileType(file: Pick<File, "name" | "type">) {
  const fileType = getMediaMimeType(file);
  const extension = file.name.split(".").pop()!.toLowerCase();
  const mimeType = !fileType || fileType === "application/octet-stream" ? fileMimeTypes[extension] ?? fileType : fileType;
  const kind = mimeType.startsWith("image/") ? "image" : mimeType.startsWith("audio/") ? "audio" : mimeType.startsWith("video/") ? "video"
    : mimeType.startsWith("text/") || /^application\/(json|xml|javascript|x-ndjson)$/.test(mimeType) ? "text" : undefined;
  return { mimeType, kind, type: kind ? `remote-${kind}Node` : undefined };
}

function clipboardMediaName(type: string, index: number) {
  const extension = mediaExtensions[type] ?? (type.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin");
  return "pasted-media-" + Date.now() + "-" + (index + 1) + "." + extension;
}

export function createClipboardMediaFile(blob: Blob, index = 0) {
  const file = blob instanceof File ? blob : undefined;
  const type = (file && inferredMediaType(file)) || (/^(image|audio|video)\//.test(blob.type) ? blob.type : "application/octet-stream");
  return new File([blob], clipboardMediaName(type, index), { type });
}

export function getClipboardMediaFiles(event: ClipboardEvent) {
  const transfer = event.clipboardData;
  if (!transfer) return [];
  const files: File[] = [];
  for (const item of transfer.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && inferredMediaType(file)) files.push(file);
  }
  if (!files.length) files.push(...Array.from(transfer.files).filter(file => !!inferredMediaType(file)));
  return files.map((file, index) => createClipboardMediaFile(file, index));
}

export function startAssetDrag(event: DragEvent, entry: { type: string; path: string }) {
  if (entry.type !== "file" || !event.dataTransfer) return;
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData(assetDragType, entry.path);
}

export function startSharedAssetDrag(event: DragEvent, payload: SharedAssetDragPayload) {
  if (!event.dataTransfer) return;
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData(sharedAssetDragType, JSON.stringify(payload));
}

export function isCanvasFileDrag(event: DragEvent) {
  return event.dataTransfer?.types.some(type => type === assetDragType || type === sharedAssetDragType || type === "Files") ?? false;
}

type CanvasFileContext = {
  directory: string;
  availableNodes: { type: string }[];
  signal: AbortSignal;
  flow: Pick<ReturnType<typeof useVueFlow>, "addNodes" | "screenToFlowCoordinate">;
};

export async function dropCanvasFiles(event: DragEvent, context: CanvasFileContext) {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  const position = context.flow.screenToFlowCoordinate({ x: event.clientX, y: event.clientY });
  const sharedRaw = transfer.getData(sharedAssetDragType);
  if (sharedRaw) {
    try {
      const payload = JSON.parse(sharedRaw) as SharedAssetDragPayload;
      if (payload?.libraryId && payload?.itemId) {
        await importSharedCanvasAsset(payload, position, context);
        return;
      }
    } catch {
      // 非合法共享拖拽载荷时回退
    }
  }
  await importCanvasSource(transfer.getData(assetDragType), Array.from(transfer.files), position, context);
}

// 零浏览器内存拷贝：通过本地服务端 /api/sharedAssets/materialize 实体落盘至工作区后直接挂载画布节点
export async function importSharedCanvasAsset(payload: SharedAssetDragPayload, position: { x: number; y: number }, context: CanvasFileContext) {
  const { signal } = context;
  try {
    signal.throwIfAborted();
    const nodeId = crypto.randomUUID();
    const result = await http<{
      state?: "ready" | "relaying" | "waitingSourceOnline";
      path?: string;
      relativePath?: string;
      workspacePath?: string;
      filename?: string;
      mimeType?: string;
      textContent?: string;
    }>({
      method: "POST",
      url: "/api/sharedAssets/materialize",
      signal,
      data: {
        libraryId: payload.libraryId,
        itemId: payload.itemId,
        directory: context.directory,
      },
    });
    if (signal.aborted) return;
    if (result.state === "waitingSourceOnline") {
      ElMessage.warning("该共享素材的源设备当前离线，已加入自动同步队列，待上线后将自动拉取到本地缓存。");
      return;
    }
    if (result.state === "relaying") {
      ElMessage.info("正在从源设备经云端加速通道拉取原件，请稍候重试插入。");
      return;
    }
    const relPath = result.relativePath || result.workspacePath || result.path;
    if (!relPath) throw new Error("素材落盘失败，未返回工作区文件路径");
    await importMaterializedCanvasAsset({
      relativePath: relPath,
      filename: result.filename || payload.filename,
      mimeType: result.mimeType || payload.mimeType,
      assetKind: payload.assetKind,
      textContent: result.textContent,
    }, position, context, nodeId);
  } catch (error) {
    if (!signal.aborted) showError(error);
  }
}

export async function importMaterializedCanvasAsset(
  asset: MaterializedAssetInput,
  position: { x: number; y: number },
  context: CanvasFileContext,
  presetId?: string,
) {
  const { signal, flow, availableNodes } = context;
  signal.throwIfAborted();
  const { mimeType, kind, type } = getCanvasFileType({ name: asset.filename, type: asset.mimeType || "" });
  const resolvedKind = kind ?? (asset.assetKind && asset.assetKind !== "file" ? asset.assetKind : undefined);
  const resolvedType = type ?? (resolvedKind ? `remote-${resolvedKind}Node` : undefined);
  if (!resolvedKind || !resolvedType) throw new Error(`${asset.filename}：该文件类型暂不支持导入画布`);
  if (!availableNodes.some(node => node.type === resolvedType)) throw new Error(`${asset.filename}：请先启用对应的基础节点`);
  const id = presetId || crypto.randomUUID();
  let textSnapshot = asset.textContent;
  if (resolvedKind === "text" && textSnapshot === undefined) {
    textSnapshot = await useWorkspaceFiles(context.directory).readText(asset.relativePath);
  }
  const output: NodeOutput | undefined = resolvedKind === "text"
    ? undefined
    : {
      dataType: resolvedKind === "image" ? "IMAGE" : resolvedKind === "audio" ? "AUDIO" : "VIDEO",
      value: { url: asset.relativePath, mimeType: asset.mimeType || mimeType },
    };
  signal.throwIfAborted();
  flow.addNodes({
    id,
    type: resolvedType,
    position,
    data: resolvedKind === "text" ? { label: asset.filename, textSnapshot: textSnapshot ?? "" } : { label: asset.filename, outputs: { [resolvedKind]: output } },
  });
  return id;
}

// 拖放与素材菜单「插入到画布」共用：素材库路径先读成文件，再按普通文件导入；错误在此提示。
export async function importCanvasSource(path: string, droppedFiles: File[], position: { x: number; y: number }, context: CanvasFileContext) {
  const { signal } = context;
  try {
    signal.throwIfAborted();
    if (path) {
      const { data, headers } = await axios.get<ArrayBuffer>("/api/assets/read", { params: { path }, responseType: "arraybuffer", signal });
      droppedFiles = [new File([data], path.split("/").pop()!, { type: String(headers["content-type"] || "") })];
    }
    await importCanvasFiles(droppedFiles, position, context);
  } catch (error) {
    if (!signal.aborted) showError(error);
  }
}

export async function importCanvasFiles(droppedFiles: File[], position: { x: number; y: number }, context: CanvasFileContext) {
  const { signal, flow, availableNodes } = context;
  const files = useWorkspaceFiles(context.directory);
  const importedIds: string[] = [];
  for (const [index, file] of droppedFiles.entries()) {
    if (signal.aborted) break;
    const id = crypto.randomUUID();
    let copiedPath: string | undefined;
    try {
      const { mimeType, kind, type } = getCanvasFileType(file);
      if (!kind || !type) throw new Error(`${file.name}：该文件类型暂不支持导入画布`);
      if (!availableNodes.some(node => node.type === type)) throw new Error(`${file.name}：请先安装并启用对应的基础节点`);
      let output: NodeOutput | undefined;
      let textSnapshot: string | undefined;
      if (kind === "text") {
        textSnapshot = await file.text();
      } else {
        copiedPath = await uploadNodeFile(files, id, file);
        output = { dataType: kind === "image" ? "IMAGE" : kind === "audio" ? "AUDIO" : "VIDEO", value: { url: copiedPath, mimeType } };
      }
      signal.throwIfAborted();
      flow.addNodes({ id, type, position: { x: position.x + index * 32, y: position.y + index * 32 },
        data: kind === "text" ? { label: file.name, textSnapshot } : { label: file.name, outputs: { [kind]: output } } });
      importedIds.push(id);
    } catch (error) {
      if (copiedPath) await files.remove(copiedPath).catch(showError);
      if (!signal.aborted) showError(error);
    }
  }
  return importedIds;
}

function showError(error: unknown) {
  ElMessage.error(axios.isAxiosError<{ message: string }>(error) ? error.response?.data.message || error.message : error instanceof Error ? error.message : "文件导入失败");
}
