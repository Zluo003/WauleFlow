import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { McpOptions } from "@wauleflow/mcp";
import skillGuide from "@wauleflow/mcp/skill" with { type: "text" };
import { readFile } from "@wauleflow/file";
import { file } from "@wauleflow/file/bun";
import { basename, dirname, relative, resolve, sep } from "node:path";
import conf from "@/utils/conf";
import { isMemoryEnabled, readDocument } from "@/utils/personalization";
import * as skillFile from "@/utils/skills/files";

const guideUri = "wauleflow://guide/wauleflow";
const memoryUri = "wauleflow://personalization/memory";
const agentsUri = "wauleflow://personalization/agents";
const maxInstructionsChars = 6000;
const maxSkillDescriptionChars = 220;
const mcpBaseInstructions = "先调用 getAppState 获取连接、工作区和当前已启用技能列表（enabledSkills）；调用 listModels 查询云端文本与媒体模型；从 tools/list 读取当前工具参数。业务工具使用 {target: {connectionId, directory, canvasId}, args: {...}}。画布与节点必须使用实时工具（多步优先 batchCanvas），禁止直接修改画布 JSON。支持直接媒体生成（generateMedia/getMediaPrice/mediaTask/transcribeAudio）、本地 AI 媒体处理（processLocalMedia）、Kiln 3D 建模（kilnPrepare/kilnTool/kilnExport）与按需应用管理/协作操作（listAppOperations/appOperation）。通过 resources/list 或 getAppState.enabledSkills 发现使用指南、全局技能及个性化文档，使用 readSkill 工具或 resources/read 读取最新内容。";

export type EnabledMcpSkill = {
  name: string;
  description: string;
  uri: string;
  source: "builtin" | "official" | "local";
  version?: string;
};

async function readSkillMetadata(filePath: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  try {
    const content = await readFile(filePath, { encoding: "utf8", signal });
    const { frontmatter } = parseFrontmatter(content);
    return frontmatter.metadata && typeof frontmatter.metadata === "object" && !Array.isArray(frontmatter.metadata)
      ? frontmatter.metadata as Record<string, unknown>
      : {};
  } catch (error) {
    if (signal?.aborted) throw error;
    return {};
  }
}

function buildSkillUri(name: string, path: string): string {
  return `wauleflow://skills/${encodeURIComponent(name)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function loadGlobalSkillsSafe() {
  try {
    return loadSkillsFromDir({ dir: skillFile.directory(), source: "user" }).skills;
  } catch {
    return [];
  }
}

export async function listEnabledGlobalSkills(signal?: AbortSignal): Promise<EnabledMcpSkill[]> {
  signal?.throwIfAborted();
  const skillsDir = skillFile.directory();
  const skills = loadGlobalSkillsSafe();
  const officialRecords = conf.get("officialSkills", {});
  const items: EnabledMcpSkill[] = [];
  for (const skill of skills) {
    signal?.throwIfAborted();
    if (!skillFile.isEnabled(skill.name)) continue;
    const mainTarget = resolve(skill.filePath);
    const topDir = relative(skillsDir, mainTarget).split(sep)[0] ?? "";
    const builtin = skillFile.isBuiltin(topDir) || skillFile.isBuiltin(skill.name);
    const metadata = await readSkillMetadata(mainTarget, signal);
    if (skillFile.isHiddenBuiltin(skill.name, metadata, builtin)) continue;
    const baseDir = dirname(mainTarget);
    const isDirectorySkill = basename(mainTarget) === "SKILL.md" && dirname(baseDir) === skillsDir;
    const mainPath = isDirectorySkill ? "SKILL.md" : relative(skillsDir, mainTarget).split(sep).join("/");
    const officialRecord = !builtin ? officialRecords[skill.name] : undefined;
    const source: EnabledMcpSkill["source"] = builtin ? "builtin" : officialRecord ? "official" : "local";
    const metaVersion = typeof metadata.version === "string" ? metadata.version.trim() : "";
    const version = officialRecord?.installedVersion || metaVersion || undefined;
    items.push({
      name: skill.name,
      description: skill.description.trim(),
      uri: buildSkillUri(skill.name, mainPath),
      source,
      ...(version ? { version } : {}),
    });
  }
  return items.sort((left, right) => left.name.localeCompare(right.name));
}

export async function buildMcpInstructions(): Promise<string> {
  const skills = await listEnabledGlobalSkills().catch(() => []);
  if (!skills.length) return mcpBaseInstructions;
  const header = "\n\n可用 WauleFlow 技能（匹配任务前必须先用 readSkill 工具或 resources/read 读取完整说明）：";
  const reserveFooter = "\n…（其余 999 个技能未展开，请调用 getAppState.enabledSkills 或 resources/list 查看完整列表）";
  const maxBodyLength = maxInstructionsChars - reserveFooter.length;
  const lines = [mcpBaseInstructions + header];
  let currentLength = lines[0]!.length;
  let includedCount = 0;

  for (const skill of skills) {
    const compact = skill.description.replace(/\s+/g, " ").trim();
    const shortDesc = compact.length > maxSkillDescriptionChars
      ? `${compact.slice(0, maxSkillDescriptionChars - 1)}…`
      : compact;
    const line = `\n- ${skill.name}: ${shortDesc || "无描述"}`;
    if (currentLength + line.length > maxBodyLength) break;
    lines.push(line);
    currentLength += line.length;
    includedCount += 1;
  }

  const remaining = skills.length - includedCount;
  if (remaining > 0) {
    lines.push(`\n…（其余 ${remaining} 个技能未展开，请调用 getAppState.enabledSkills 或 resources/list 查看完整列表）`);
  }
  const result = lines.join("");
  return result.length <= maxInstructionsChars ? result : `${result.slice(0, maxInstructionsChars - 1)}…`;
}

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
    const skillsDir = skillFile.directory();
    const skills = loadGlobalSkillsSafe();
    for (const skill of skills) {
      signal.throwIfAborted();
      if (!skillFile.isEnabled(skill.name)) continue;
      const topDir = relative(skillsDir, resolve(skill.filePath)).split(sep)[0] ?? "";
      const builtin = skillFile.isBuiltin(topDir) || skillFile.isBuiltin(skill.name);
      const metadata = await readSkillMetadata(skill.filePath, signal);
      if (skillFile.isHiddenBuiltin(skill.name, metadata, builtin)) continue;
      const { mainPath, files } = await skillFile.list(skill.name);
      for (const path of files) {
        const main = path === mainPath;
        resources.push({
          uri: buildSkillUri(skill.name, path),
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
    const { target: mainTarget } = await skillFile.locate(name);
    const skillsDir = skillFile.directory();
    const topDir = relative(skillsDir, mainTarget).split(sep)[0] ?? "";
    const builtin = skillFile.isBuiltin(topDir) || skillFile.isBuiltin(name);
    const metadata = await readSkillMetadata(mainTarget, signal);
    if (skillFile.isHiddenBuiltin(name, metadata, builtin)) throw Object.assign(new Error("技能不存在"), { status: 404 });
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
