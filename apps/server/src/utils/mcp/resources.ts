import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import type { McpOptions } from "@wauleflow/mcp";
import skillGuide from "@wauleflow/mcp/skill" with { type: "text" };
import { readFile } from "@wauleflow/file";
import { file } from "@wauleflow/file/bun";
import { resolve } from "node:path";
import { isMemoryEnabled, readDocument } from "@/utils/personalization";
import * as skillFile from "@/utils/skills/files";

const guideUri = "wauleflow://guide/wauleflow";
const memoryUri = "wauleflow://personalization/memory";
const agentsUri = "wauleflow://personalization/agents";

export const skillResources: NonNullable<McpOptions["resources"]> = {
  async list(signal) {
    signal.throwIfAborted();
    const resources = [
      {
        uri: guideUri,
        name: "wauleflow/SKILL.md",
        description: "WauleFlow MCP 完整使用指南与最佳实践（与设置中导出的 SKILL.md 同步）",
        mimeType: "text/markdown",
      },
      {
        uri: agentsUri,
        name: "personalization/AGENTS.md",
        description: "WauleFlow 全局个性化指令（AGENTS.md）",
        mimeType: "text/markdown",
      },
      ...(isMemoryEnabled() ? [{
        uri: memoryUri,
        name: "personalization/memory.md",
        description: "WauleFlow 跨工作区长期记忆（memory.md）",
        mimeType: "text/markdown",
      }] : []),
    ];
    const { skills } = loadSkillsFromDir({ dir: skillFile.directory(), source: "user" });
    for (const skill of skills) {
      signal.throwIfAborted();
      if (!skillFile.isEnabled(skill.name)) continue;
      const { mainPath, files } = await skillFile.list(skill.name);
      for (const path of files) {
        const main = path === mainPath;
        resources.push({
          uri: `wauleflow://skills/${encodeURIComponent(skill.name)}/${path.split("/").map(encodeURIComponent).join("/")}`,
          name: `${skill.name}/${path}`,
          description: main ? skill.description : `${skill.name} 的附属资料：${path}`,
          mimeType: file(main ? skill.filePath : resolve(skill.baseDir, path)).type || "application/octet-stream",
        });
      }
    }
    return resources;
  },
  async read(uri, signal) {
    signal.throwIfAborted();
    if (uri === guideUri) {
      return { contents: [{ uri, mimeType: "text/markdown", text: skillGuide }] };
    }
    if (uri === memoryUri) {
      if (!isMemoryEnabled()) throw Object.assign(new Error("本地记忆已关闭"), { status: 404 });
      const { content } = await readDocument("memory");
      return { contents: [{ uri, mimeType: "text/markdown", text: content }] };
    }
    if (uri === agentsUri) {
      const { content } = await readDocument("agents");
      return { contents: [{ uri, mimeType: "text/markdown", text: content }] };
    }
    const match = /^wauleflow:\/\/skills\/([^/]+)\/(.+)$/.exec(uri);
    if (!match) throw Object.assign(new Error("技能资源地址无效"), { status: 400 });
    const name = decodeURIComponent(match[1]!);
    if (!skillFile.isEnabled(name)) throw Object.assign(new Error("技能已禁用"), { status: 404 });
    const path = match[2]!.split("/").map(decodeURIComponent).join("/");
    const { mainPath, files } = await skillFile.list(name);
    if (!files.includes(path)) throw Object.assign(new Error("技能资源不存在"), { status: 404 });
    const { target } = await skillFile.locate(name, path === mainPath ? undefined : path);
    const bytes = await readFile(target, { signal });
    if (bytes.byteLength > skillFile.maxBytes) throw Object.assign(new Error("技能文件不能超过 20 MB"), { status: 413 });
    const mimeType = file(target).type || "application/octet-stream";
    let text: string | undefined;
    if (!bytes.includes(0)) {
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { /* 二进制附属资料使用 MCP 的 blob 内容返回。 */ }
    }
    return { contents: [text === undefined ? { uri, mimeType, blob: bytes.toString("base64") } : { uri, mimeType, text }] };
  },
};
