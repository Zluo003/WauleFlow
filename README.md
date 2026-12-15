# WauleFlow

WauleFlow 是一款面向创作者的 AI 影像创作工作台，结合可视化画布工作流、智能 Agent、白模预演与统一云端多模态模型能力，高效完成剧本、分镜、图片、视频与音频创作。

## 核心能力

- **可视化画布工作流**：基于节点与连线编排文本、图片、视频、音频及白模预演（TrumanMap）等创作流程，支持多画布与本地工作区文件管理。
- **内置智能 Agent 与 MCP**：支持在工作区内直接协作调用画布、文档、素材与插件工具，同时支持通过 MCP 对接外部 Coding 工具与 Agent。
- **统一云端账号与协作**：接入云端模型网关，提供个人与团队额度管理、多设备同步与共享素材库能力。
- **全平台客户端**：基于 Bun、Vue 3 与 Electrobun 构建，覆盖 Windows、macOS、Linux 桌面端及移动端。

## 快速开始

### 环境要求

- [Bun](https://bun.sh/) `1.4.5+`
- FFmpeg（媒体节点与音视频处理依赖，可在应用内下载或使用系统 PATH）

### 本地开发

```bash
# 安装依赖
bun install

# 启动前端与本地服务（开发模式）
bun run dev

# 启动桌面端开发模式
bun run dev:desktop

# 构建内置节点、工具、扩展与前后端
bun run build
```

### 常用环境变量

| 环境变量 | 说明 |
| --- | --- |
| `WAULEFLOW_DATA_DIR` | 指定客户端数据与配置目录（默认使用安装目录/仓库根目录下的 `data/`，Linux 桌面默认 `~/.local/share/wauleflow/data`） |
| `WAULEFLOW_SERVER_PORT` | 独立服务监听端口，默认 `3000` |
| `WAULEFLOW_API_BASE_URL` | 云端网关 API 根地址 |
| `WAULEFLOW_UPDATE_BASE_URL` | 桌面端更新源基地址 |

### Docker 运行

```bash
docker compose up -d --build
```

默认数据卷为 `wauleflowData:/app/data`，服务监听 `127.0.0.1:3000`。

## 文档索引

- [文档目录](./docs/readme.md)
- [开发与扩展指南](./docs/development.md)
- [Android 说明](./apps/mobile/readme.md)
- [MCP 接入说明](./packages/mcp/README.md)
- [贡献指南](./CONTRIBUTING.md)
- [开发规范](./AGENTS.md)

## 许可证

本项目基于 [MIT License](./LICENSE) 许可。
