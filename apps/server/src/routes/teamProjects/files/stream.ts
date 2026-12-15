import { Router } from "express";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const router = Router();

// 供只读画布中的图片/视频/音频元素按 Range 流式加载成员项目媒体；签发时已校验团队管理员身份，播放前再次实时复核。
export default router.get("/", validateFields({
  userId: z.coerce.number().int().positive(),
  deviceId: z.string().min(1).max(128),
  projectId: z.string().regex(/^[a-f0-9]{16,64}$/),
  path: z.string().min(1).max(4096),
  token: z.string().regex(/^[\w-]{43}$/),
}, "query"), async (req, res) => {
  const { viewerUserId } = await u.teamProjects.assertTeamOwnerSession();
  const userId = Number(req.query.userId);
  const deviceId = String(req.query.deviceId).trim();
  const projectId = String(req.query.projectId).trim().toLowerCase();
  const path = String(req.query.path).trim();
  const token = String(req.query.token);

  if (!u.teamProjects.verifyTeamStreamToken(token, { viewerUserId, userId, deviceId, projectId, path })) {
    throw Object.assign(new Error("文件访问令牌无效"), { status: 404 });
  }
  await u.teamProjects.proxyMemberProjectFile(req, res, {
    viewerUserId,
    targetUserId: userId,
    deviceId,
    projectId,
    relPath: path,
  });
});
