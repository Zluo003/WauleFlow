import type { Rule } from "@form-create/element-ui";
import type { Raw } from "vue";

export type PluginType = "node" | "skill" | "tool" | "ext";

export interface Plugin {
  key: string;
  type: PluginType;
  name: string;
  displayName: string;
  author?: string;
  description?: string;
  version?: string;
  enabled?: boolean;
  builtin?: boolean;
  canConfigure?: boolean;
  canManage?: boolean;
  configRules?: Raw<Rule[]>;
  config?: Record<string, unknown>;
  fileName?: string;
  loadError?: string;
}
