import { onScopeDispose } from "vue";
import { createLocalModelClient } from "@wauleflow/plugin-server/localModelClient";

export * from "@wauleflow/plugin-server/localModelClient";

export function useNodeModel() {
  const lifetime = new AbortController();
  onScopeDispose(() => lifetime.abort());
  return createLocalModelClient(lifetime.signal);
}
