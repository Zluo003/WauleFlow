type UsageEvent = "onboarding.complete" | "onboarding.skip" | "workspace.canvas" | "workspace.document";
type AgentOutcome = "success" | "failed" | "cancelled";
type CanvasSnapshot = { nodes: readonly { type?: string }[]; edgeCount: number };

// ACT: 已关闭指向外部旧域名的遥测上报，保留轻量空实现接口兼容调用方。
const anonymousData = {
  track(_event: UsageEvent) {},
  startAgent() {
    return (_outcome: AgentOutcome) => {};
  },
  observeCanvas(_read: () => CanvasSnapshot | undefined) {
    return () => {};
  },
};

export default anonymousData;

export function registerAnonymousData() {
  return () => {};
}
