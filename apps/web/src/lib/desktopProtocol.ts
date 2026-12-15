import type { PluginInstallType, ProtocolCallbackRequest } from "@wauleflow/server/desktop";

declare global {
  interface WindowEventMap {
    "wauleflow:plugin-installed": CustomEvent<{ type: PluginInstallType; name: string }>;
    "wauleflow:protocol": CustomEvent<ProtocolCallbackRequest>;
    "wauleflow:payment-result": CustomEvent<Record<string, string>>;
    "wauleflow:collab": CustomEvent<Record<string, string>>;
  }
}

export function registerDesktopProtocol() {
  const handleProtocol = (event: WindowEventMap["wauleflow:protocol"]) => {
    const request = event.detail;
    if (!request || typeof request.action !== "string" || !request.params || typeof request.params !== "object") return;
    if (request.action === "payment-result") {
      window.dispatchEvent(new CustomEvent("wauleflow:payment-result", { detail: request.params }));
      return;
    }
    if (request.action === "collab") {
      window.dispatchEvent(new CustomEvent("wauleflow:collab", { detail: request.params }));
    }
  };
  window.addEventListener("wauleflow:protocol", handleProtocol);
  return () => window.removeEventListener("wauleflow:protocol", handleProtocol);
}
