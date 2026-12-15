import type { NodeAiModel } from "@wauleflow/nodes-scaffold/nodeAi";

const officialProviderIds = new Set(["wauleflow", "yingzo", "newyingzo"]);

export function groupNodeModels<T extends Pick<NodeAiModel, "providerId" | "providerLabel">>(models: readonly T[]) {
  return [...Map.groupBy(models, item => item.providerId)].map(([id, items]) => ({
    id,
    label: officialProviderIds.has(id.toLowerCase()) ? "WauleFlow" : items[0]!.providerLabel,
    models: items,
  })).sort((left, right) => Number(officialProviderIds.has(right.id.toLowerCase())) - Number(officialProviderIds.has(left.id.toLowerCase())));
}
