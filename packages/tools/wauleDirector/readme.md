# 白模预演WauleDirector

在白模预演中，素材库没有合适的物件时，AI 可以按你的描述制作新的三维模型，并根据画面反复修改。

## 使用方式

在白模预演场景编辑器的对话中描述想要的物件，例如：“做一个带雨棚的路边报刊亭”。AI 会生成模型、查看效果并调整，满意后放进场景。

服务端需要 Node.js 22.2 及以上。首次使用或升级后，显式调用 `kilnPrepare({})` 准备运行环境。缺少依赖时需联网下载，失败后可重新调用。普通工具调用、开发和构建不会自动安装依赖。

## 调用与导出

`kilnExport` 只导出 GLB 模型，`capture.shots` 只控制模型预览。要导出无声预演视频，请在白模预演节点查 `editorState().exportShots` 的独立镜号，再调用 `editorExport({mode:"shots",shotNumber:2,to:"files",longEdge:1280})`。省略 `shotNumber` 则逐镜导出全部启用机位的镜头，包含被 LIVE 遮盖的镜头。单镜和批量均按同一全片范围重演，不按剪辑区间裁切。

1. 用 `kilnTool({name:"schemas",args:{}})` 获取本工具开放的参数定义，用 `kiln_discover` 查询建模函数。以下操作均通过 `kilnTool({name,args})` 调用。
2. 用 `kiln_validate` 校验或 `kiln_render` 出图。源码输入只选 `code`、完整的 `programRef`（`sha256:` 加 64 位小写十六进制）或已保存的 Kiln 源码相对路径 `file` 之一。用 `kiln_source` 按引用读取源码，`kiln_edit` 用 `edits:[{oldString,newString}]` 修改并取得新引用。
3. 用 `kiln_inspect` 检查部件，`kiln_view_interior` 查看内部，`kiln_screenshot_animation` 查看动画采样。指定 `capture.shots` 隐藏遮挡物时，`shot.hide` 要求 `capture.version` 为 `kiln.capture.v2`。CPU 预览用于判断形体、比例和遮挡，不代表最终 PBR 材质。
4. 确认 `kiln_render` 或 `kiln_edit` 返回图片且文本回执中 `exportReady:true` 后，在同一会话调用 `kilnExport({programRef,name?,programId?})`。修改已有模型时沿用原 `programId`。导出直接使用该次出图的 GLB，返回 `path`、`bytes`、`tris` 和 `kiln`（`programId`、`revisionId`、`sourcePath`、`glbSha256`、`deliveryPath`）。

`kiln_render` 的 `params.preset` 和 `params.values` 用于预览参数变体，不能凭相同引用导出之前的默认模型。`params:{sweep:true}` 只检查取值范围，不出图，也不能同时传 `preset` 或 `values`。确定参数后，用 `kiln_edit` 修改 `defineParams` 的默认值，再不带 `params` 重新出图。跨会话或缓存淘汰后也需重新出图。

## 版本与文件

- `@instruktlabs/kiln` 版本只在 `src/kilnRuntime.ts` 的 `kilnVersion` 中维护，`kilnPrepare` 返回实际校验过的 `version`。依赖与编译桥安装在插件旁的 `pluginResources/wauleDirector/kiln<版本>/`，不覆盖旧版安装。Kiln 采用 MIT 许可（Copyright Matthew Kissinger），不随插件打包。
- 工作区 `assets/wauleDirector/kiln/` 下的 `source/` 保存不可变源码，`models/` 保存 GLB，`deliveries/` 保存交付清单。历史 `assets/yingMap/kiln/source/` 和 `assets/trumanMap/kiln/source/` 只读兼容。读取时校验源码哈希，导出时核对预览与 GLB 哈希。
- 单份源码最多 64 KiB，单个模型最多 5 万个三角形、GLB 最多 16 MiB。复杂物件可减少细分或拆分建模。执行前检查源码白名单，编译在可取消的 Node 子进程中进行，不是系统级沙箱。
