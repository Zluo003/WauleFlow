# @wauleflow/mcp

WauleFlow 的独立 MCP 适配包。宿主提供独立的本机 HTTP 监听端口，同时保留现有 Server 的 `/mcp` 路径；stdio 入口只连接正在运行的 WauleFlow，不创建第二个应用进程。使用官方 MCP TypeScript SDK v2 的 Streamable HTTP 会话传输，兼容 2025 年版客户端协议并支持取消工具调用。

已验证 `2025-03-26`、`2025-06-18`、`2025-11-25` 初始化、SDK v2 自动协商回退、HTTP/stdio 工具调用与取消。未启用 2026 年版无会话 HTTP 协议。

## 开启

1. 启动 WauleFlow，进入 **设置 → MCP**。
2. 打开 MCP 开关，复制连接地址和客户端配置。
3. 在外部 Coding 工具中添加 MCP 服务，重新连接后调用 `getAppState`。

开关默认关闭。访问凭证由设置管理；关闭或更换凭证会取消进行中的控制调用并清理活跃 MCP 会话缓存。画布、节点、当前文档和切换项目等界面操作需要打开的 WauleFlow 窗口或网页。云端模型目录、联网搜索、网页读取、全局素材库、全局技能以及服务端工作区文件、媒体生成、本地 AI 媒体处理与 Kiln 建模能力可以在没有前端连接时直接调用（工作区类操作需显式提供 `target.directory`）；Linux 服务端部署的目录必须位于 `data/workspaces` 内。

本机 MCP 默认地址为 `http://127.0.0.1:10588/mcp`，仅监听本机回环地址。可在 **设置 → MCP** 手动修改首选端口，保存后自动切换 MCP 服务，无需重启 WauleFlow。MCP 端口独立于桌面页面的随机端口，切换只影响 MCP 监听服务。

首选端口已被占用时，实例会向后顺延尝试端口；达到重试上限仍无法监听时报告失败。切换端口时先监听新地址，成功后再关闭旧地址；切换失败时保留原地址，并在设置中显示错误。多开时每个实例使用自己的实际地址，例如 `10588`、`10589`，请从目标实例的设置中复制配置。实际顺延端口不会覆盖保存的首选端口，已有实例也不会因较低端口空闲而自动迁移。共用同一数据目录的实例共用首选端口、MCP 开关和访问凭证；保存新的首选端口后，各实例会自动应用并分别顺延。这些配置不是各窗口独立设置。

实际地址改变后，请从目标实例重新复制外部客户端的 HTTP 或 stdio 配置并重新连接。

## Streamable HTTP

将设置中给出的 MCP 地址填入支持 HTTP 的客户端，同时设置请求头：

```text
Authorization: Bearer <设置中的访问凭证>
```

不同客户端配置字段可能不同；以下为常见结构：

```json
{
  "mcpServers": {
    "wauleflow": {
      "url": "http://127.0.0.1:<实际端口>/mcp",
      "headers": { "Authorization": "Bearer <访问凭证>" }
    }
  }
}
```

从本机访问设置时显示独立 MCP 监听地址；从远程访问设置时保留页面公网地址下的 `/mcp`。Linux 远程部署请通过 HTTPS 反向代理转发宿主 Server 的 `/mcp`，保留 Authorization 请求头，不将访问凭证写入 URL；本机回环监听地址不能直接用于远程连接。

MCP 凭证只保护 MCP 入口。现有 Web 页面及其接口本身就是管理端，不属于全站认证方案；Linux 远程部署应由反向代理身份认证或私有网络等部署侧措施保护整个站点。

## stdio

优先点击目标实例设置中的 **复制 stdio 配置**，其中已填写当前宿主的运行时、入口产物和运行信息文件的绝对路径。以下仅为配置结构示意：

```json
{
  "mcpServers": {
    "wauleflow": {
      "command": "node",
      "args": ["<build/mcp/stdio.js 绝对路径>", "--runtime", "<运行信息文件绝对路径>"]
    }
  }
}
```

运行信息保存在当前数据目录内并按实际 MCP 端口命名，例如 `<数据目录>/mcpRuntime10588.json`、`<数据目录>/mcpRuntime10589.json`（macOS 桌面默认为 `~/Library/Application Support/WauleFlow`，Windows 桌面默认为 `%AppData%\WauleFlow`，Linux 桌面默认为 `~/.local/share/wauleflow/data`，开发及独立服务默认为 `data/`），仅在 MCP 开启时生成。格式为 `{ "pid": 进程ID, "url": "http://127.0.0.1:端口/mcp", "token": "访问凭证" }`，由宿主维护；关闭或退出时只删除仍属于当前进程的文件。只允许连接本机地址；macOS/Linux 上文件必须属于当前用户且权限为 `0600`。

stdio 配置绑定所选数据目录内的实际端口，不会自动跟随某个窗口。修改首选端口或重启后，如果实际端口改变，需要从目标实例重新复制配置；重启后若仍取得原端口，重新连接 MCP 即可。多开顺序变化后，同一端口可能属于另一实例，连接前应核对目标实例的实际地址，并通过 `getAppState` 确认页面与工作区。各实例的 MCP 会话分别维护。

也可以显式传入 URL，并从环境变量读取访问凭证：

```json
{
  "mcpServers": {
    "wauleflow": {
      "command": "node",
      "args": ["<build/mcp/stdio.js 绝对路径>", "--url", "https://<服务域名>/mcp", "--token-env", "WAULEFLOW_MCP_TOKEN"],
      "env": { "WAULEFLOW_MCP_TOKEN": "<访问凭证>" }
    }
  }
}
```

Node.js 需要 20 或更新版本，也支持 Bun。源码开发可使用 `bun packages/mcp/src/stdio.ts`。stdio 的 stdout 只传输 MCP 消息，错误写入 stderr；桥接工具列表与调用，以及资源列表、读取和模板列表，保留取消信号。每次工具调用最长等待 30 分钟，异步生成任务按任务契约返回 `taskId`。

## Skill 与 MCP Resources

`skills/wauleflow/SKILL.md` 面向外部 Agent，随包打包到 `build/mcp/skills/wauleflow/SKILL.md`，也可以从设置中导出。将整个 `wauleflow` 目录放进外部工具支持的 Skill 目录。

此外，以下内容均通过标准 MCP Resources（`resources/list` 与 `resources/read`）实时暴露，无需手动安装 Skill 也可直接读取：

- `wauleflow://guide/wauleflow`：WauleFlow MCP 完整使用指南（与设置中导出的 `SKILL.md` 同步）
- `wauleflow://personalization/agents`：全局个性化指令（`AGENTS.md`）
- `wauleflow://personalization/memory`：跨工作区长期记忆（`memory.md`，开启记忆时可见）
- `wauleflow://skills/<技能名称编码>/<技能内文件路径分段编码>`：全局数据目录 `skills/` 中已启用技能的主文及附属资料

资源接口和工具共用 MCP 开关及 Bearer 凭证。每次请求读取最新内容，stdio 桥接也会刷新上游资源；不提供资源订阅或变更推送，模板列表为空。资源读取不会执行技能中的脚本。

## 工具约定

`getAppState` 使用 `{}`，先发现连接及工作区。其余业务工具使用以下结构，实际可用字段以 `tools/list` 返回的 JSON Schema 为准；MCP 服务端在参数校验前会自动清洗严格 JSON Schema 模型传入的空占位值（如 `target` 内空字段、可选参数 `null`/`""`/`0` 占位符）：

```json
{
  "target": { "connectionId": "连接 ID", "directory": "工作区绝对路径", "canvasId": "目标画布 ID" },
  "args": { "工具原有参数": "值" }
}
```

`target` 及其字段可选，操作画布时建议明确传入 `connectionId`、`directory` 和 `canvasId`。画布工具可用 `target.canvasId` 或 `args.canvasId` 指定工作区内的画布文件路径，例如 `画布1.json`，无需切换当前显示画布；两者同时填写时必须一致。未指定时使用调用开始时的当前画布。同一页面的不同画布可以并行控制，同一画布的命令按顺序执行；新增、切换、重命名画布及应用界面操作仍与其他控制命令互斥。`switchCanvas` 的 `args.canvasId` 表示切换目的地，不要求与 `target.canvasId` 一致。普通应用工具中的 `target.canvasId` 仍用于校验当前画布；切换项目或重命名后重新读取状态，更新目标 ID。

`runAgent` 的 `target.canvasId` 指定本轮初始画布；内置 Agent 可在后续画布工具的 `args.canvasId` 中选择其他画布，界面无需跟随。`getAppState` 中的 `canvasIds` 列出页面已加载的画布，包含后台画布；这些画布同样禁止通过原始文件写入或移动覆盖。

画布工具与内置 Agent 共用全部 29 项实现：`getCanvas`、`findCanvasNodes`、`getCanvasNodes`、`getCanvasEdges`、`getNodeTools`、`addCanvas`、`switchCanvas`、`renameCanvas`、`addNode`、`deleteNodes`、`moveNodes`、`renameNodes`、`connectNodes`、`deleteEdges`、`selectNodes`、`arrangeCanvas`、`fitCanvas`、`nodeTools`、`batchCanvas`、`duplicateNodes`、`groupNodes`、`ungroupNodes`、`mergeGroups`、`setGroupStyle`、`arrangeNodes`、`resizeNodes`、`canvasHistory`、`saveNodesToAssets`、`importToCanvas`。其中 `nodeTools` 可动态调用全部 9 个画布节点注册的函数（含图片/视频/音频/文本/生成节点/逐帧拉片节点与白模预演 `wauleDirector` 3D 场景与演绎镜头函数）。

| 能力 | 调用方式 |
| --- | --- |
| 状态与界面控制 | `getAppState` 查询页面连接与工作区；`openProject` 打开工作目录；`switchPanel` 切换 `canvas`/`document` 面板；`getSettings`/`updateSettings` 读写页面设置（自动脱敏）。 |
| 文档编辑 | 先 `openDocument` 打开文件或画布文本节点，再 `getDocument` 取得 `text`，随后 `writeDocument` 传入新 `text` 和原文 `expectedText`；原文不匹配时拒绝写入。打开中的画布与文档拒绝通过原始文件操作修改。 |
| 模型目录与直接媒体生成 | `listModels` 查询云端网关可用文本/图片/视频/音频模型；`getMediaPrice` 预估报价；`generateMedia` 直接生图/生视频/生音频并保存到工作区（支持同步等待或 `async: true`/`taskId` 异步任务）；`mediaTask` 查询/恢复/取消异步任务；`transcribeAudio` 云端语音转写。 |
| 本机 AI 媒体处理与 FFmpeg | `processLocalMedia` 直接对工作区图片/视频/音频运行本机 AI 工具箱（超分、法线、线稿、蒙版、人像抠图、去/读字幕、插帧、构图、虚化、人声分离、降噪、离线转写等）；`ffmpeg`/`ffprobe` 处理和探测工作区媒体。 |
| Kiln 3D 建模引擎 | 启用白模预演节点后自动提供 `kilnPrepare`、`kilnTool`、`kilnExport`；同一 MCP 会话内持久化保留已审阅 GLB 缓存，支持完整渲染审查到导出闭环，会话断开自动释放。 |
| 工作区文件与素材库 | `read`（含 Office/PDF/EPUB/CSV 转 Markdown）、`write`、`edit`、`ls`、`grep`、`find`、`downloadImage`；`workspaceFiles` 支持 `list`、`mkdir`（支持 `recursive`）、`rename`、`remove`、`readBinary`、`writeBinary`（Base64 不超过 20 MiB，自动创建缺失父目录，默认不覆盖）；`assetOperator` 管理全局素材库（非工作区导入操作可无工作区调用）。 |
| 联网、技能、沙盒与浏览器 | `web_search`（云端网关联网搜索）、`web_fetch`（静态网页读取）、`skillOperator`（全局/工作区技能管理与安装，全局操作可无工作区调用）、`sandbox`（隔离内存 Bash/JS/Python 沙盒）、`browser`（绑定当前 MCP 会话的专用 Chrome/Edge 自动化，会话关闭自动回收浏览器）。 |
| 应用管理与跨设备协作 | `listAppOperations`（支持 `name`/`query` 筛选）查询全部 53 项管理与协作操作，再通过 `appOperation` 执行。覆盖节点/工具/扩展/技能配置、工作区目录、云端账号状态、全局记忆与 `AGENTS.md`、Agent 对话历史与定时自动化、本地 AI 模型状态与下载、外部 MCP 列表、在线同伴、收件箱、共享素材库与团队项目浏览。 |
| 委托内置 Agent | 按用户请求调用 `runAgent`，先经 `listModels(kind="text")` 确认 `providerId`、`modelId`，传入 `prompt`（可选 `sessionFile`、`thinkingLevel`）；等待本轮完成后返回 `sessionFile` 与回复。 |

管理结果中的密钥、鉴权头和环境变量等敏感字段显示为 `[REDACTED]`。不要将读到的脱敏对象整体回写；按操作 schema 提交需要修改的字段，必须提供密钥时填写真实值。

## 宿主接入

```ts
import { createMcpRouter } from "@wauleflow/mcp";

const mcp = createMcpRouter({
  getTools: async () => tools,
  authorize: request => verifyMcpAccess(request),
  resources: {
    list: signal => listGlobalSkillFiles(signal),
    read: (uri, signal) => readGlobalSkillFile(uri, signal),
  },
});
app.use("/mcp", mcp);
```

每项工具包含 `name`、`description`、`inputSchema`（JSON Schema）、可选 `prepareArguments(args)` 与 `execute(args, signal, context)`。SDK 在校验前执行 `prepareArguments`，普通结果转换为文本与结构化结果，已有工具的 content 保留为 MCP 内容块；执行异常返回 `isError: true`。`context` 提供 `sessionId` 与 `onSessionClose(cleanup)` 以便工具按 MCP 会话复用状态并在断开时释放资源；`mcp.close()` 释放所有协议与会话资源。

`resources` 可选，提供时声明 MCP 资源能力。`list(signal)` 返回 `Promise<Resource[]>`，`read(uri, signal)` 返回 `Promise<ReadResourceResult>`；这两个官方 SDK 类型可从 `@wauleflow/mcp` 导入。目录扫描、URI 校验、文件读取和权限检查由宿主实现，包负责协议转发与取消信号传递。

宿主负责 MCP 开关、Bearer 凭证、Host/Origin 校验和工作区权限。包不依赖 `apps/server/src` 或前端组件，也不自行创建 HTTP 监听端口。

```sh
bun run --filter @wauleflow/mcp typecheck
bun run --filter @wauleflow/mcp build
```

产物位于 `build/mcp/`，包括 HTTP 模块、stdio 入口、README 和 Skill。stdio 所需 SDK 已打包，可直接使用 Node.js/Bun 运行；独立导入 HTTP 模块时宿主需提供 Express 5。
