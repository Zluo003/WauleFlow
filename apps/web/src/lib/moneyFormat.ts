const balanceNumberFormat = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usageNumberFormat = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

/**
 * 格式化账户余额、冻结金额、团队总池与成员分配额度：统一人民币，固定精确到分（2 位小数）。
 */
export function formatBalanceMoney(value?: number | null): string {
  const amount = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const normalized = Math.abs(amount) < 0.0000005 ? 0 : amount;
  return normalized < 0
    ? `-¥${balanceNumberFormat.format(Math.abs(normalized))}`
    : `¥${balanceNumberFormat.format(normalized)}`;
}

/**
 * 格式化 LLM 与单笔/累计消费金额：统一人民币，保留 2 至 6 位有效小数，与网关实际计费精度一致。
 */
export function formatUsageMoney(value?: number | null): string {
  const amount = typeof value === "number" && Number.isFinite(value) ? value : 0;
  const normalized = Math.abs(amount) < 0.0000005 ? 0 : amount;
  return normalized < 0
    ? `-¥${usageNumberFormat.format(Math.abs(normalized))}`
    : `¥${usageNumberFormat.format(normalized)}`;
}
