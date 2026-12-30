import { computed, ref } from "vue";
import { invalidateNodeModels } from "@wauleflow/nodes-scaffold/nodeAi";
import http from "@/lib/http";
import { refreshModelChoices } from "@/stores/settings";

export type AccountType = "personal" | "teamOwner" | "teamMember";

export interface TeamSessionInfo {
  teamId: number;
  teamName: string;
  ownerEmail: string;
  teamMemberId: number;
  role: "owner" | "member";
  status: "active" | "leaving" | "left" | "removed";
  poolBalance?: number;
  availableBalance: number;
  frozenBalance: number;
  totalAllocatedBalance: number;
  activeTaskCount: number;
}

export interface TeamApplicationInfo {
  id: number;
  status: "none" | "pending" | "approved" | "rejected" | "cancelled";
  teamName: string;
  reason?: string;
  rejectReason?: string;
  submittedAt?: number;
}

export interface AccountSessionProfile {
  loggedIn: boolean;
  userId?: number;
  email: string;
  username: string;
  avatarUrl?: string;
  accountType: AccountType;
  personalBalance: number;
  personalFrozenBalance: number;
  effectiveBalance: number;
  effectiveFrozenBalance: number;
  rechargeAllowed: boolean;
  rechargeBlockedReason?: string;
  team?: TeamSessionInfo | null;
  teamApplication?: TeamApplicationInfo | null;
  pendingInvitationsCount: number;
}

export interface ClientHelpLink {
  title: string;
  url: string;
}

export interface PublicAuthSettings {
  registrationEnabled?: boolean;
  emailVerifyEnabled?: boolean;
  passwordResetEnabled?: boolean;
  invitationCodeEnabled?: boolean;
  promoCodeEnabled?: boolean;
  affiliateEnabled?: boolean;
  totpEnabled?: boolean;
  turnstileEnabled?: boolean;
  turnstileSiteKey?: string;
  tencentCaptchaEnabled?: boolean;
  tencentCaptchaAppId?: string;
  tencentCaptchaRegion?: string;
  aliyunCaptchaEnabled?: boolean;
  aliyunCaptchaSceneId?: string;
  aliyunCaptchaPrefix?: string;
  aliyunCaptchaRegion?: string;
  apiBaseUrl?: string;
  paymentEnabled?: boolean;
  subscriptionEnabled?: boolean;
  siteName?: string;
  docUrl?: string;
  clientHelpLinks?: ClientHelpLink[];
}

export interface CheckoutMethod {
  type: string;
  label: string;
  enabled?: boolean;
  currency?: string;
  feeRate?: number;
  minAmount?: number;
  maxAmount?: number;
  interactionMode: "qrcode" | "redirect" | "stripe_hosted";
}

export interface RechargeBonusTier {
  minAmount: number;
  bonusRate?: number;
  bonusAmount?: number;
  discountRate?: number;
}

export interface CheckoutInfo {
  enabled?: boolean;
  rechargeAllowed: boolean;
  rechargeBlockedReason?: string;
  subscriptionEnabled?: boolean;
  globalMin: number;
  globalMax: number;
  presetAmounts?: number[];
  balanceDisabled?: boolean;
  balanceRechargeMultiplier?: number;
  rechargeFeeRate?: number;
  rechargeBonusTiers?: RechargeBonusTier[];
  rechargeBonusMode?: "bonus" | "discount" | string;
  rechargeBonusNotice?: string;
  agreementMarkdown?: string;
  helpText?: string;
  helpImageUrl?: string;
  methods: CheckoutMethod[];
}

export interface CreateOrderResult {
  orderId: number | string;
  outTradeNo: string;
  orderNumber?: string;
  amount: number;
  payAmount?: number;
  feeRate?: number;
  bonusAmount?: number;
  currency?: string;
  paymentType: string;
  status?: string;
  interactionMode?: "qrcode" | "redirect" | "stripe_hosted";
  qrCode?: string;
  qrCodeImage?: string;
  payUrl?: string;
  expiresAt?: number | string;
}

export interface OrderStatusResult {
  id?: number | string;
  orderId?: number | string;
  outTradeNo?: string;
  orderNumber?: string;
  status: string;
  paid?: boolean;
  amount?: number;
  paidAt?: number | string | null;
  message?: string;
}

export interface WalletOrderItem {
  id: string | number;
  orderId?: string;
  orderNumber: string;
  name?: string;
  orderType?: string;
  paymentType?: string;
  paymentMethod?: string;
  amount: number;
  creditedAmount?: number;
  status: string | number;
  createdAt: number;
  paidAt?: number | null;
  remark?: string;
}

export interface WalletOrdersPage {
  list: WalletOrderItem[];
  total: number;
}

export interface PreviewData {
  totalPoints: number;
  bonusBalance?: number;
  frozenBalance?: number;
  totalAllocatedBalance?: number;
  totalConsumption: number;
  daily?: { date: string; total: number }[];
}

export interface UsageStatistics {
  dates: string[];
  series: { name: string; data: number[] }[];
  summary: { totalRequests: number; totalAmount: number };
}

export type TaskBillingStage = "precharged" | "settled" | "refunded";

export interface TaskRecordItem {
  id: string | number;
  taskId: string;
  modelName: string;
  modality?: string;
  billingStage?: TaskBillingStage;
  memberEmail?: string;
  memberName?: string;
  status: string | number;
  amount: number | null;
  prechargedAmount?: number | null;
  settledAmount?: number | null;
  refundedAmount?: number | null;
  supplementAmount?: number | null;
  pricingRule?: string;
  duration: number | null;
  createdAt: number | null;
  completedAt: number | null;
  errorReason?: string | null;
  resultUrl?: string | null;
  result?: string | null;
}

export interface TaskRecordsPage {
  list: TaskRecordItem[];
  total: number;
}

export interface TeamOverviewData {
  teamId: number;
  teamName: string;
  ownerEmail: string;
  status: string;
  maxMembers: number;
  memberCount: number;
  pendingInvitationCount: number;
  poolBalance: number;
  poolFrozenBalance: number;
  totalMemberAllocatedBalance: number;
  totalMemberFrozenBalance: number;
}

export interface TeamMemberItem {
  memberId: number;
  userId: number;
  email: string;
  username: string;
  role: "owner" | "member";
  status: "active" | "leaving" | "left" | "removed";
  availableBalance: number;
  frozenBalance: number;
  totalAllocatedBalance: number;
  activeTaskCount?: number;
  totalConsumed?: number;
  joinedAt: number;
}

export interface TeamInvitationItem {
  id: number;
  teamId: number;
  teamName: string;
  ownerEmail?: string;
  inviterEmail?: string;
  inviteeEmail: string;
  initialQuota: number;
  status: "pending" | "accepted" | "rejected" | "cancelled" | "expired";
  createdAt: number;
  expiresAt?: number | null;
}

export interface TeamLedgerItem {
  id: number | string;
  action: string;
  memberId?: number;
  memberEmail?: string;
  memberName?: string;
  amount: number;
  balanceBefore?: number;
  balanceAfter?: number;
  note?: string;
  createdAt: number;
}

export interface TeamUsageItem {
  id: number | string;
  taskId?: string;
  memberId?: number;
  memberEmail?: string;
  memberName?: string;
  modelName: string;
  modality?: string;
  billingStage?: TaskBillingStage;
  status?: string;
  amount: number;
  prechargedAmount?: number | null;
  settledAmount?: number | null;
  refundedAmount?: number | null;
  supplementAmount?: number | null;
  pricingRule?: string;
  errorReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  duration?: number | null;
  createdAt: number;
}

function createEmptySession(): AccountSessionProfile {
  return {
    loggedIn: false,
    email: "",
    username: "",
    avatarUrl: "",
    accountType: "personal",
    personalBalance: 0,
    personalFrozenBalance: 0,
    effectiveBalance: 0,
    effectiveFrozenBalance: 0,
    rechargeAllowed: false,
    team: null,
    teamApplication: null,
    pendingInvitationsCount: 0,
  };
}

function normalizeSession(raw: Partial<AccountSessionProfile> | null | undefined): AccountSessionProfile {
  if (!raw || raw.loggedIn !== true) return createEmptySession();
  const accountType: AccountType = raw.accountType === "teamOwner" || raw.accountType === "teamMember" ? raw.accountType : "personal";
  const personalBalance = Number.isFinite(Number(raw.personalBalance)) ? Number(raw.personalBalance) : 0;
  const personalFrozenBalance = Number.isFinite(Number(raw.personalFrozenBalance)) ? Number(raw.personalFrozenBalance) : 0;
  const effectiveBalance = Number.isFinite(Number(raw.effectiveBalance)) ? Number(raw.effectiveBalance) : personalBalance;
  const effectiveFrozenBalance = Number.isFinite(Number(raw.effectiveFrozenBalance)) ? Number(raw.effectiveFrozenBalance) : personalFrozenBalance;
  return {
    loggedIn: true,
    userId: typeof raw.userId === "number" ? raw.userId : undefined,
    email: typeof raw.email === "string" ? raw.email : "",
    username: typeof raw.username === "string" ? raw.username : "",
    avatarUrl: typeof raw.avatarUrl === "string" ? raw.avatarUrl : "",
    accountType,
    personalBalance,
    personalFrozenBalance,
    effectiveBalance,
    effectiveFrozenBalance,
    rechargeAllowed: accountType === "teamMember" ? false : raw.rechargeAllowed !== false,
    rechargeBlockedReason: typeof raw.rechargeBlockedReason === "string" ? raw.rechargeBlockedReason : undefined,
    team: raw.team ?? null,
    teamApplication: raw.teamApplication ?? null,
    pendingInvitationsCount: typeof raw.pendingInvitationsCount === "number" && Number.isFinite(raw.pendingInvitationsCount) ? raw.pendingInvitationsCount : 0,
  };
}

export const accountSession = ref<AccountSessionProfile>(createEmptySession());
export const sessionLoaded = ref(false);
export const sessionLoading = ref(false);
export const sessionError = ref("");
export const reloginVisible = ref(false);
export const sessionRevision = ref(0);
export const publicSettings = ref<PublicAuthSettings | null>(null);

function normalizeClientHelpLinks(raw: unknown): ClientHelpLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    if (!item || typeof item !== "object") return [];
    const record = item as { title?: unknown; url?: unknown };
    const title = typeof record.title === "string" ? record.title.trim() : "";
    const url = typeof record.url === "string" ? record.url.trim() : "";
    if (!title || !url) return [];
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
    } catch {
      return [];
    }
    return [{ title, url }];
  });
}

export const clientHelpLinks = computed<ClientHelpLink[]>(() => normalizeClientHelpLinks(publicSettings.value?.clientHelpLinks));

export const isLoggedIn = computed(() => accountSession.value.loggedIn);
export const accountType = computed<AccountType>(() => accountSession.value.accountType);
export const isTeamOwner = computed(() => accountSession.value.loggedIn && accountSession.value.accountType === "teamOwner");
export const isTeamMember = computed(() => accountSession.value.loggedIn && accountSession.value.accountType === "teamMember");
export const isPersonalAccount = computed(() => accountSession.value.loggedIn && accountSession.value.accountType === "personal");
export const effectiveBalance = computed(() => accountSession.value.effectiveBalance);
export const effectiveFrozenBalance = computed(() => accountSession.value.effectiveFrozenBalance);
export const rechargeAllowed = computed(() => accountSession.value.loggedIn && accountSession.value.accountType !== "teamMember" && accountSession.value.rechargeAllowed);
export const pendingInvitationsCount = computed(() => accountSession.value.pendingInvitationsCount);
export const displayAccountName = computed(() => {
  const nickname = accountSession.value.username.trim();
  if (nickname) return nickname;
  const email = accountSession.value.email.trim();
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
});

let inFlightSession: Promise<AccountSessionProfile> | undefined;

function syncSessionModels() {
  invalidateNodeModels("language");
  invalidateNodeModels("media");
  window.dispatchEvent(new Event("wauleflow:provider-config-changed"));
  void refreshModelChoices(true).catch(() => {});
}

export async function loadAccountSession(force = false, signal?: AbortSignal): Promise<AccountSessionProfile> {
  if (!force && sessionLoaded.value) return accountSession.value;
  if (!force && inFlightSession) return inFlightSession;
  const previousLoggedIn = accountSession.value.loggedIn;
  const previousUserId = accountSession.value.userId;
  const previousType = accountSession.value.accountType;
  let task!: Promise<AccountSessionProfile>;
  task = (async () => {
    sessionLoading.value = true;
    sessionError.value = "";
    try {
      const result = await http<AccountSessionProfile>({
        method: "GET",
        url: "/api/channel/account/session",
        ...(force ? { params: { fresh: "1" } } : {}),
        signal,
      });
      const normalized = normalizeSession(result);
      accountSession.value = normalized;
      sessionLoaded.value = true;
      sessionRevision.value++;
      if (normalized.loggedIn) reloginVisible.value = false;
      if (previousLoggedIn !== normalized.loggedIn || previousUserId !== normalized.userId || previousType !== normalized.accountType) {
        syncSessionModels();
      }
      return normalized;
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 401) {
        accountSession.value = createEmptySession();
        sessionLoaded.value = true;
        sessionRevision.value++;
        if (previousLoggedIn) syncSessionModels();
        return accountSession.value;
      }
      sessionError.value = error instanceof Error ? error.message : "读取账号会话失败";
      if (!sessionLoaded.value) {
        accountSession.value = createEmptySession();
        sessionLoaded.value = true;
      }
      return accountSession.value;
    } finally {
      sessionLoading.value = false;
      if (inFlightSession === task) inFlightSession = undefined;
    }
  })();
  inFlightSession = task;
  return task;
}

export async function refreshAccountSession(signal?: AbortSignal) {
  return loadAccountSession(true, signal);
}

let publicSettingsFetchedAt = 0;
let inFlightPublicSettings: Promise<PublicAuthSettings | null> | undefined;

export async function loadPublicSettings(force = false, signal?: AbortSignal): Promise<PublicAuthSettings | null> {
  if (!force && publicSettings.value && Date.now() - publicSettingsFetchedAt < 30_000) {
    return publicSettings.value;
  }
  if (inFlightPublicSettings && !force) return inFlightPublicSettings;
  let task!: Promise<PublicAuthSettings | null>;
  task = (async () => {
    try {
      const result = await http<PublicAuthSettings>({
        method: "GET",
        url: "/api/channel/user/publicSettings",
        signal,
        skipAuthGuard: true,
      });
      if (result && typeof result === "object") {
        publicSettings.value = result;
        publicSettingsFetchedAt = Date.now();
        return result;
      }
      return publicSettings.value;
    } catch {
      return publicSettings.value;
    } finally {
      if (inFlightPublicSettings === task) inFlightPublicSettings = undefined;
    }
  })();
  inFlightPublicSettings = task;
  return task;
}

export async function updateAccountProfile(patch: { username?: string; avatarUrl?: string }) {
  const result = await http<AccountSessionProfile>({
    method: "PUT",
    url: "/api/channel/user/updateProfile",
    data: patch,
  });
  const normalized = normalizeSession(result);
  accountSession.value = normalized;
  sessionLoaded.value = true;
  sessionRevision.value++;
  return normalized;
}

export async function applyLoggedInSession(profile?: Partial<AccountSessionProfile>) {
  if (profile && profile.loggedIn === true) {
    accountSession.value = normalizeSession(profile);
    sessionLoaded.value = true;
    reloginVisible.value = false;
    sessionRevision.value++;
    syncSessionModels();
    return accountSession.value;
  }
  const latest = await loadAccountSession(true);
  if (latest.loggedIn) {
    reloginVisible.value = false;
    syncSessionModels();
  }
  return latest;
}

export async function logoutAccountSession() {
  try {
    await http({ method: "POST", url: "/api/channel/user/logout" });
  } finally {
    accountSession.value = createEmptySession();
    sessionLoaded.value = true;
    reloginVisible.value = false;
    sessionRevision.value++;
    syncSessionModels();
  }
}

export function notifySessionExpired() {
  if (!accountSession.value.loggedIn) return;
  reloginVisible.value = true;
}

export function registerAccountSessionListeners() {
  const onBalanceRefresh = () => {
    if (accountSession.value.loggedIn) void refreshAccountSession();
  };
  window.addEventListener("wauleflow:payment-result", onBalanceRefresh);
  window.addEventListener("wauleflow:balanceChanged", onBalanceRefresh);
  return () => {
    window.removeEventListener("wauleflow:payment-result", onBalanceRefresh);
    window.removeEventListener("wauleflow:balanceChanged", onBalanceRefresh);
  };
}
