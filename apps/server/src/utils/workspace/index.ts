import type { Request } from "express";
import { lstat, mkdir, realpath, stat } from "@wauleflow/file";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import conf from "@/utils/conf";
import { getRuntimePlatform } from "@/lib/platform";

export function isLocalHostRequest(req: Request) {
  const localAddress = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "") && req.get("x-wauleflow-local-client") !== "0";
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(req.hostname);
  return localAddress && localHost;
}

export async function getWorkspaceRoot(_req: Request) {
  let root = await realpath(dirname(conf.path));
  const path = resolve(root, "workspaces");
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Object.assign(new Error("工作区目录必须是普通目录"), { status: 403 });
  const actual = await realpath(path);
  const offset = relative(root, actual);
  if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
    throw Object.assign(new Error("只能访问当前工作区根目录"), { status: 403 });
  }
  return actual;
}

export function isLocalWorkspaceRequest(req: Request) {
  const origin = req.get("origin");
  const localOrigin = `${req.protocol}://${req.get("host")}`;
  const sameOrigin = origin === undefined ? req.get("referer")?.startsWith(`${localOrigin}/`) : origin === localOrigin;
  return isLocalHostRequest(req) && sameOrigin && req.get("x-wauleflow-workspace") === "1";
}

export async function resolveWorkspace(req: Request, path: string) {
  if (!isAbsolute(path)) throw Object.assign(new Error("工作目录必须是绝对路径"), { status: 400 });
  const directory = await realpath(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") throw Object.assign(new Error("工作目录不存在，请重新选择文件夹"), { status: 404 });
    throw err;
  });
  if (!(await stat(directory)).isDirectory()) throw Object.assign(new Error("工作目录不是文件夹，请重新选择"), { status: 404 });
  if (getRuntimePlatform().desktop) {
    // 桌面程序目录会被更新替换且可能只读：macOS 为 .app（bun 位于 Contents/MacOS），其他系统为 bin 的上一级。
    const appRoot = await realpath(resolve(process.execPath, process.platform === "darwin" ? "../../.." : "../.."));
    const offset = relative(appRoot, directory);
    if (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset)) {
      throw Object.assign(new Error("不能使用应用安装目录作为工作目录，请选择其他文件夹"), { status: 400 });
    }
  }
  if (getRuntimePlatform().local && isLocalWorkspaceRequest(req)) return directory;

  const root = await realpath(resolve(dirname(conf.path), "workspaces")).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw err;
  });
  if (root) {
    const offset = relative(root, directory);
    if (offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset)) return directory;
  }
  throw Object.assign(new Error("服务器部署只能使用服务器工作区"), { status: 403 });
}
