import type { Request, Response } from "express";
import u from "@/utils";
import type { AuthenticatedOptions, Channel } from "@/utils/channel/types";
import { success } from "@/lib/responseFormat";

export default async function channelRequest(
  req: Request,
  res: Response,
  action: (channel: Channel, options: AuthenticatedOptions) => Promise<unknown>,
  authenticated = false,
) {
  res.set("Cache-Control", "no-store");
  u.mcpControl.assertAppRequest(req);
  if (authenticated) {
    await u.auth.assertAuthenticatedRequest(req, res);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  req.once("aborted", abort);
  req.socket.once("close", abort);
  if (req.aborted || res.destroyed || req.socket.destroyed) abort();
  try {
    controller.signal.throwIfAborted();
    const result = await action(u.channel.getChannel(), { token: "", signal: controller.signal });
    if (!controller.signal.aborted && !res.destroyed) res.json(success(result));
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.off("close", abort);
    req.off("aborted", abort);
    req.socket.off("close", abort);
  }
}

export async function newYingzoRequest(
  req: Request,
  res: Response,
  action: (channel: ReturnType<typeof u.channel.getNewYingzoChannel>, signal: AbortSignal) => Promise<unknown>,
  authenticated = true,
) {
  res.set("Cache-Control", "no-store");
  u.mcpControl.assertAppRequest(req);
  if (authenticated) {
    await u.auth.assertAuthenticatedRequest(req, res);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  req.once("aborted", abort);
  req.socket.once("close", abort);
  if (req.aborted || res.destroyed || req.socket.destroyed) abort();
  try {
    controller.signal.throwIfAborted();
    const result = await action(u.channel.getNewYingzoChannel(), controller.signal);
    if (!controller.signal.aborted && !res.destroyed) res.json(success(result));
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.off("close", abort);
    req.off("aborted", abort);
    req.socket.off("close", abort);
  }
}
