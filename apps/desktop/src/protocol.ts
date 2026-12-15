import { t } from "@wauleflow/server/i18n";
import type { ProtocolCallbackAction, ProtocolCallbackRequest } from "@wauleflow/server/desktop";

const supportedActions = new Set<ProtocolCallbackAction>(["payment-result", "collab"]);

export function parseProtocolUrl(value: string): ProtocolCallbackRequest {
  try {
    if (value.length > 8192) throw new Error(t`协议链接不能超过 8192 个字符`);
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(t`协议链接不能包含换行或控制字符`);
    if (!URL.canParse(value)) throw new Error(t`协议链接格式不正确，应以 wauleflow:// 开头`);
    const link = new URL(value);
    if (!["wauleflow:", "yingflow:", "newyingzo:"].includes(link.protocol) || !["", "/"].includes(link.pathname)) {
      throw new Error(t`不支持的协议链接，仅支持 wauleflow:// 回调地址`);
    }
    if (link.username || link.password || link.port || link.hash) {
      throw new Error(t`协议链接不能包含账号、密码、端口或 # 片段`);
    }
    const action = link.hostname as ProtocolCallbackAction;
    if (!supportedActions.has(action)) {
      throw new Error(t`不支持的协议回调类型`);
    }
    const params: Record<string, string> = {};
    let count = 0;
    for (const [key, item] of link.searchParams.entries()) {
      count += 1;
      if (count > 50) throw new Error(t`协议链接参数过多`);
      params[key] = item;
    }
    return { action, params, rawUrl: link.href };
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(t`协议链接无效`), { status: 400 });
  }
}
