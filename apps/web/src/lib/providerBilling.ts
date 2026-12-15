import { ref } from "vue";
import type { ProviderBalance } from "@wauleflow/providers";

type BalanceSnapshot = { accountId: string; balance: ProviderBalance | null; revision: number };
type BalanceEntry = BalanceSnapshot & { id: string; label: string; configKey: string; loading: boolean; error: string };

// ACT: 第三方媒体供应商余额与 SSE 订阅已封堵；Wave 2 统一切换为云端账号余额会话。
export const providerBalances = ref<BalanceEntry[]>([]);

export function refreshProviderBalance(_providerId: string, _signal?: AbortSignal): Promise<void> {
  return Promise.resolve();
}

export function useProviderBalances() {
  providerBalances.value = [];
}

