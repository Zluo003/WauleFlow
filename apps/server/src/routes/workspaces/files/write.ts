import { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

const router = Router();

async function collectRequestBytes(source: AsyncIterable<Buffer | Uint8Array | string>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of source) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
}

export default router.put("/", validateFields({ directory: z.string().min(1).max(4096), path: z.string().max(4096), exclusive: z.enum(["true", "false"]).optional(), expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(), encoding: z.enum(["utf-8", "utf-8-bom", "utf-16le", "utf-16be"]).optional() }, "query"), async (req, res) => {
  if (!req.is("application/octet-stream") || (req.body !== undefined && !Buffer.isBuffer(req.body))) {
    throw Object.assign(new Error("请发送文件原始内容"), { status: 400 });
  }
  const { directory, path } = await u.workspaceFile.resolveWorkspaceFile(req, req.query.directory as string, req.query.path as string);
  u.workspaceFile.protectWorkspaceRoot(directory, path);
  const release = u.workspaceFile.lockWorkspaceFiles([path]);
  let revision: string | undefined;
  try {
    const exclusive = req.query.exclusive === "true";
    const expectedRevision = req.query.expectedRevision as string | undefined;
    const encoding = req.query.encoding as string | undefined;

    if (expectedRevision) {
      const previousHash = await u.workspaceFile.hashWorkspaceFile(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") throw Object.assign(new Error("文件已被删除或移动，未覆盖磁盘内容"), { status: 409, code: "ESTALE" });
        throw error;
      });
      if (previousHash !== expectedRevision) {
        throw Object.assign(new Error("文件已被其他编辑器修改，当前修改已保留，请重新载入磁盘版本或另存副本"), { status: 409, code: "ESTALE" });
      }
    }

    if (encoding && encoding !== "utf-8") {
      let bytes = Buffer.isBuffer(req.body) ? req.body : await collectRequestBytes(req);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (encoding === "utf-8-bom") bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]);
      else {
        const encoded = Buffer.from(text, "utf16le");
        if (encoding === "utf-16be") encoded.swap16();
        bytes = Buffer.concat([Buffer.from(encoding === "utf-16be" ? [0xfe, 0xff] : [0xff, 0xfe]), encoded]);
      }
      await u.workspaceFile.writeWorkspaceFile(path, bytes, exclusive);
      if (expectedRevision) revision = createHash("sha256").update(bytes).digest("hex");
    } else if (Buffer.isBuffer(req.body)) {
      await u.workspaceFile.writeWorkspaceFile(path, req.body, exclusive);
      if (expectedRevision) revision = createHash("sha256").update(req.body).digest("hex");
    } else {
      const nextHash = expectedRevision ? createHash("sha256") : undefined;
      await u.workspaceFile.writeWorkspaceFileStream(
        path,
        req as AsyncIterable<Uint8Array>,
        exclusive,
        nextHash ? chunk => nextHash.update(chunk) : undefined,
      );
      if (nextHash) revision = nextHash.digest("hex");
    }
  }
  finally { release(); }
  res.json(success(revision ? { revision } : undefined));
});
