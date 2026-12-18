import { createToolConfig } from "@wauleflow/tools-scaffold";

await createToolConfig({
  name: "wauleDirector",
  displayName: "白模预演WauleDirector",
  description: "让 AI 按描述制作和修改白模预演场景里的三维模型。",
  author: "WauleFlow",
  github: "",
  prompt: "Kiln 将编写的 JavaScript 源码构建为可编辑 GLB 资产并返回多视图图片。首次或环境未就绪时调用 kilnPrepare 准备固定版本 SDK，返回中已内联 Kiln 1.10.1 建模速查表（cheatsheet）与 kiln_render/kiln_discover 的 advertised tools schema。优先直接依据 kilnPrepare 返回的 cheatsheet 与 advertised tools schema 一次性编写完整源码调用 kiln_render，避免盲目重复调用 kiln_discover；仅在需要速查表未列出的生僻 helper 或高级组合件时再按需调用 kiln_discover。源码使用普通脚本：顶层声明 const meta 和无参 function build()，直接调用全局 helper，不传 kit，不写 import/export。保留返回的精确 programRef 用于后续 kiln_source、kiln_edit、kiln_render 和 kiln_inspect，审查真实图片并核对 viewFidelity，通过修订源码而非 JSON 图元迭代造型，验收后通过 kilnExport 导出已审阅的 programRef。CPU 渲染图仅用于几何与比例审查，不代表最终 PBR 材质表现。源码在工作区不可变保存。评估器仅接受有界纯 Kiln helper 与显式安全 THREE 构造器，拒绝 import/export、主机 I/O、动态反射与无界循环；单程序不超过 64 KiB、单模型不超过 50000 三角形；构建与开发阶段不隐式安装运行时依赖。",
  configRules: [],
}, import.meta.url);
