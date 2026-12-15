import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { error } from "./responseFormat";
import { t, translateMessage, validationOptions } from "./i18n";

// ACT: 仅以下浏览器原生标签/EventSource 只读 GET 接口允许豁免自定义头，仍强制校验本机回环与严格同源。
const readOnlyBrowserAssetPaths = new Set([
  "/assets/read",
  "/workspaces/files/read",
  "/workspaces/files/stream",
  "/teamProjects/files/stream",
  "/nodes/files",
  "/tools/client",
  "/ext/read",
  "/ffmpeg/events",
  "/sharedAssets/thumb",
  "/sharedAssets/stream",
  "/inbox/stream",
]);

// 带进程内 HMAC 签名 token 的流式媒体路由，供原生 <video>/<audio>（含 macOS AppleCoreMedia Range 解码器）读取。
const signedMediaStreamPaths = new Set([
  "/workspaces/files/stream",
  "/teamProjects/files/stream",
]);

function isLocalLoopback(req: Request) {
  const remoteAddress = req.socket.remoteAddress ?? "";
  const localAddress = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remoteAddress) && req.get("x-wauleflow-local-client") !== "0";
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname);
  return localAddress && localHost;
}

function isSameOrigin(req: Request) {
  const host = req.get("host");
  if (!host) return false;
  const localOrigin = `${req.protocol}://${host}`;
  const origin = req.get("origin");
  if (origin !== undefined) return origin === localOrigin;
  const referer = req.get("referer");
  if (referer !== undefined) return referer.startsWith(`${localOrigin}/`);
  return req.get("sec-fetch-site") === "same-origin";
}

function isAllowedSignedStreamOrigin(req: Request) {
  const host = req.get("host");
  if (!host) return false;
  const localOrigin = `${req.protocol}://${host}`;
  const origin = req.get("origin");
  if (origin !== undefined && origin !== localOrigin) return false;
  const referer = req.get("referer");
  if (referer !== undefined && !referer.startsWith(`${localOrigin}/`)) return false;
  const secFetchSite = req.get("sec-fetch-site");
  if (secFetchSite !== undefined && secFetchSite !== "same-origin" && secFetchSite !== "none") return false;
  return typeof req.query.token === "string" && req.query.token.length > 0;
}

export function localApiGuard(req: Request, res: Response, next: NextFunction) {
  if (req.method === "OPTIONS") {
    return res.status(403).json(error("禁止跨域请求", null, 403));
  }
  const normalizedPath = req.path.replace(/\/+$/, "") || "/";
  const isSignedStream = req.method === "GET" && signedMediaStreamPaths.has(normalizedPath);
  const originAllowed = isSameOrigin(req) || (isSignedStream && isAllowedSignedStreamOrigin(req));
  if (!isLocalLoopback(req) || !originAllowed) {
    return res.status(403).json(error("仅允许本机同源应用访问本地接口", null, 403));
  }
  if (req.method === "GET" && readOnlyBrowserAssetPaths.has(normalizedPath)) {
    return next();
  }
  const hasWorkspaceHeader = req.get("x-wauleflow-workspace") === "1";
  const isDesktopOpenUrl = req.method === "POST" && normalizedPath === "/desktop/openUrl" && req.get("x-wauleflow-desktop") === "1";
  if (!hasWorkspaceHeader && !isDesktopOpenUrl) {
    return res.status(403).json(error("缺少必需的本地应用安全请求头", null, 403));
  }
  next();
}

export function validateFields(
  shape: Record<string, z.ZodType>,
  source: "body" | "query" | "params" = "body", // 默认校验 body
) {
  const schema = z.object(shape);

  return (req: Request, res: Response, next: NextFunction) => {
    const data = req[source];
    const parseResult = schema.safeParse(data, validationOptions());
    if (!parseResult.success) {
      const errors = parseResult.error.issues.map((issue) => t`字段 ${issue.path.join(".")} ${translateMessage(issue.message)}`);
      console.error(errors);
      return res.status(400).json(error("参数错误", errors));
    }
    next();
  };
}
