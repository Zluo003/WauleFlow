import { createToolConfig } from "@wauleflow/tools-scaffold";

await createToolConfig({
  name: "wauleDirector",
  displayName: "白模预演WauleDirector",
  description: "让 AI 按描述制作和修改白模预演场景里的三维模型。",
  author: "WauleFlow",
  github: "",
  prompt: "Kiln turns JavaScript into editable GLB assets. Call kilnPrepare when not ready. Use kilnTool with name=schemas for tool inputs and kiln_discover for helper contracts. Follow the code example in the kiln_render schema: use a plain script with top-level const meta and a parameterless function build() returning the root. Call helpers directly, never import/export or build(kit). Send code once to kiln_validate or kiln_render, then use the full returned programRef for kiln_source, kiln_edit, kiln_render and kiln_inspect. Use only one source: code, programRef or a saved Kiln source file. Inspect the actual CPU images and viewFidelity for geometry, not final PBR fidelity. Render params are previews only; write selected values into source defaults with kiln_edit and render without params. Only call kilnExport for an accepted kiln_render or kiln_edit receipt with exportReady=true in this session. Keep the original programId when revising a model. Source revisions are immutable. Use pure Kiln helpers and allowed THREE constructors, no host I/O, reflection or dynamic property access. Limits: 64 KiB source, 50000 triangles, 16 MiB GLB. Only kilnPrepare installs runtime dependencies.",
  configRules: [],
}, import.meta.url);
