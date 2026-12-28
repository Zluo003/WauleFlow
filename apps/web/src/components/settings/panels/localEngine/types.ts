import type { Rule } from "@form-create/element-ui";
import type { Raw } from "vue";

export type PluginType = "node" | "skill" | "tool" | "ext";

export type OfficialSkillUpdateStatus =
  | "not_installed"
  | "up_to_date"
  | "update_available"
  | "modified_up_to_date"
  | "modified_update_available";

export type OfficialSkillInstallMode = "install" | "update" | "overwrite" | "copy";

export interface LocalSkillOfficialMeta {
  slug: string;
  installedVersion: string;
  remoteVersion?: string;
  changelog?: string;
  locallyModified: boolean;
  hasUpdate: boolean;
  updateStatus: Exclude<OfficialSkillUpdateStatus, "not_installed">;
}

export interface OfficialSkillItem {
  id: number;
  slug: string;
  displayName: string;
  description: string;
  category: string;
  version: string;
  changelog: string;
  recommended: boolean;
  sortOrder: number;
  packageSize: number;
  contentSha256: string;
  fileCount: number;
  updatedAt: string;
  installed: boolean;
  enabled: boolean;
  installedVersion?: string;
  locallyModified: boolean;
  hasUpdate: boolean;
  updateStatus: OfficialSkillUpdateStatus;
}

export interface OfficialSkillFileChange {
  path: string;
  status: "added" | "removed" | "modified" | "unchanged";
}

export interface OfficialSkillDiff {
  slug: string;
  localVersion: string;
  remoteVersion: string;
  changelog: string;
  localSkillMd: string;
  remoteSkillMd: string;
  fileChanges: OfficialSkillFileChange[];
}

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
  official?: LocalSkillOfficialMeta;
}
