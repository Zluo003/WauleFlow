import { createNodeConfig } from "@wauleflow/nodes-scaffold";
import { compressNode } from "./nodeCompression.ts";
import { compactAnimationData } from "./animationDataCompaction.ts";

const config = createNodeConfig({
  name: "wauleDirector",
  displayName: "白模预演WauleDirector",
  author: "WauleFlow",
  github: "",
}, import.meta.url);

export default { ...config, plugins: [compactAnimationData(), compressNode(), ...config.plugins ?? []] };
