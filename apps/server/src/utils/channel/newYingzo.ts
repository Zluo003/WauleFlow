import { randomUUID } from "node:crypto";
import type { Response } from "express";
import {
  clearAuthSession,
  establishAuthSession,
  fetchCloudJson,
  getCloudApiBaseUrl,
  getStoredSession,
  setSessionCookie,
} from "@/utils/auth";
import { getAppCatalog } from "@/utils/ai/catalog";
import { LegacyChannel } from "./legacyChannel";
import type {
  AccountSessionProfile,
  AccountTeamApplication,
  AccountTeamProfile,
  AccountType,
  AffiliateInvitee,
  AffiliateOverview,
  AffiliateRebateRecord,
  AffiliateRebatesPage,
  AffiliateRebateStatus,
  AffiliateTransferResult,
  AffiliateWithdrawalChannel,
  AffiliateWithdrawalRecord,
  AffiliateWithdrawalRecordType,
  AffiliateWithdrawalsPage,
  AffiliateWithdrawalStatus,
  AffiliateWithdrawRequestParams,
  AffiliateWithdrawRequestResult,
  AuthenticatedOptions,
  CaptchaProofInput,
  ClientApiKeyItem,
  ClientApiKeyPlatform,
  ClientApiKeysResponse,
  EmailLoginParams,
  EmailRegisterParams,
  Login2faParams,
  PreviewData,
  PublicAuthSettings,
  RequestOptions,
  ResetPasswordParams,
  SendEmailCodeParams,
  TaskBillingStage,
  TaskRecord,
  TaskRecordsPage,
  TaskRecordsParams,
  UsageStatistics,
  UsageStatisticsParams,
  WalletCheckoutInfo,
  WalletCheckoutMethod,
  WalletCreateOrderParams,
  WalletCreateOrderResult,
  WalletOrderStatusResult,
  WalletOrdersPage,
  WalletOrdersParams,
} from "./types";

type RawRecord = Record<string, unknown>;

function asRecord(value: unknown): RawRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RawRecord : {};
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function toTimestampMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function toOptionalTimestampMs(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function normalizeTeamInvitation(raw: unknown): RawRecord {
  const item = asRecord(camelCaseKeys(raw));
  return {
    ...item,
    createdAt: toOptionalTimestampMs(item.createdAt) ?? Date.now(),
    expiresAt: toOptionalTimestampMs(item.expiresAt) ?? null,
    respondedAt: toOptionalTimestampMs(item.respondedAt) ?? null,
  };
}

function normalizeTeamMember(raw: unknown): RawRecord {
  const item = asRecord(camelCaseKeys(raw));
  const memberId = asNumber(item.memberId ?? item.id, 0);
  const userId = asNumber(item.userId, 0);
  return {
    ...item,
    id: memberId,
    memberId,
    userId,
    ...(typeof item.totalConsumed === "number" ? { totalConsumed: item.totalConsumed } : {}),
    joinedAt: toOptionalTimestampMs(item.joinedAt) ?? Date.now(),
    leavingAt: toOptionalTimestampMs(item.leavingAt) ?? null,
    leftAt: toOptionalTimestampMs(item.leftAt) ?? null,
  };
}

function normalizeTeamOverview(raw: unknown): RawRecord {
  const data = asRecord(camelCaseKeys(raw));
  return {
    ...data,
    memberCount: asNumber(data.memberCount ?? data.activeMemberCount, 0),
    pendingInvitationCount: asNumber(data.pendingInvitationCount, 0),
    poolBalance: asNumber(data.poolBalance ?? data.ownerAvailableBalance, 0),
    poolFrozenBalance: asNumber(data.poolFrozenBalance ?? data.ownerFrozenBalance, 0),
    totalMemberAllocatedBalance: asNumber(data.totalMemberAllocatedBalance ?? data.totalMemberAvailableQuota, 0),
    totalMemberFrozenBalance: asNumber(data.totalMemberFrozenBalance ?? data.totalMemberFrozenQuota, 0),
    createdAt: toOptionalTimestampMs(data.createdAt) ?? Date.now(),
  };
}

function normalizeTeamLedgerItem(raw: unknown): RawRecord {
  const item = asRecord(camelCaseKeys(raw));
  const memberId = asNumber(item.memberId ?? item.teamMemberId, 0);
  const balanceBefore = item.balanceBefore ?? item.memberAllocatedBefore ?? item.ownerBalanceBefore;
  const balanceAfter = item.balanceAfter ?? item.memberAllocatedAfter ?? item.ownerBalanceAfter;
  return {
    ...item,
    ...(memberId > 0 ? { memberId } : {}),
    memberEmail: asString(item.memberEmail),
    memberName: asString(item.memberName ?? item.memberUsername ?? item.username),
    ...(typeof balanceBefore === "number" ? { balanceBefore } : {}),
    ...(typeof balanceAfter === "number" ? { balanceAfter } : {}),
    createdAt: toOptionalTimestampMs(item.createdAt) ?? Date.now(),
  };
}

function parseOptionalNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseMediaBillingMeta(rawMeta: unknown, fallbackModality = "") {
  const meta = asRecord(rawMeta);
  const rawStage = asString(meta.billing_stage ?? meta.billingStage).trim().toLowerCase();
  const billingStage: TaskBillingStage | undefined = rawStage === "precharged" || rawStage === "settled" || rawStage === "refunded"
    ? rawStage
    : undefined;
  const taskStatus = asString(meta.task_status ?? meta.taskStatus).trim().toLowerCase();
  const modality = asString(meta.modality, fallbackModality) || undefined;
  const prechargedAmount = parseOptionalNumber(meta.precharged_cost ?? meta.prechargedCost ?? meta.estimated_cost ?? meta.estimatedCost);
  const settledAmount = parseOptionalNumber(meta.settled_cost ?? meta.settledCost);
  const refundedAmount = parseOptionalNumber(meta.refunded_cost ?? meta.refundedCost);
  const supplementAmount = parseOptionalNumber(meta.supplement_cost ?? meta.supplementCost);
  const billingSeconds = parseOptionalNumber(
    meta.billing_seconds ?? meta.billingSeconds
    ?? meta.output_audio_duration ?? meta.outputAudioDuration
    ?? meta.duration_seconds ?? meta.durationSeconds,
  );
  const pricingRule = asString(meta.pricing_rule ?? meta.pricingRule) || undefined;
  const errorReason = asString(meta.error_message ?? meta.errorMessage);
  const completedAt = toOptionalTimestampMs(meta.completed_at ?? meta.completedAt) ?? null;

  let status = "completed";
  if (billingStage === "precharged") {
    status = "precharged";
  } else if (billingStage === "settled") {
    status = "settled";
  } else if (billingStage === "refunded") {
    status = taskStatus === "cancelled" || taskStatus === "canceled" ? "cancelled_refunded" : "failed_refunded";
  }
  return {
    billingStage,
    taskStatus,
    status,
    modality,
    prechargedAmount,
    settledAmount,
    refundedAmount,
    supplementAmount,
    billingSeconds,
    pricingRule,
    errorReason,
    completedAt,
  };
}

function normalizeTeamUsageItem(raw: unknown): RawRecord {
  const item = asRecord(camelCaseKeys(raw));
  const memberId = asNumber(item.memberId ?? item.teamMemberId, 0);
  const parsed = parseMediaBillingMeta(item.billingMetadata, asString(item.mediaModality));
  const rawAmount = asNumber(item.amount ?? item.actualCost ?? item.totalCost, 0);
  const amount = parsed.billingStage === "refunded"
    ? 0
    : parsed.billingStage === "precharged"
      ? (parsed.prechargedAmount ?? rawAmount)
      : parsed.billingStage === "settled"
        ? (parsed.settledAmount ?? rawAmount)
        : rawAmount;
  const duration = typeof item.durationMs === "number"
    ? Math.round(item.durationMs / 1000)
    : parsed.billingSeconds !== null
      ? Math.ceil(parsed.billingSeconds)
      : undefined;
  return {
    ...item,
    ...(memberId > 0 ? { memberId } : {}),
    userId: asNumber(item.userId, 0),
    taskId: asString(item.mediaTaskId ?? item.taskId ?? item.requestId),
    memberEmail: asString(item.memberEmail ?? item.userEmail),
    memberName: asString(item.memberName ?? item.username),
    modelName: asString(item.modelName ?? item.model),
    inputTokens: asNumber(item.inputTokens, 0),
    outputTokens: asNumber(item.outputTokens, 0),
    ...(parsed.modality ? { modality: parsed.modality } : {}),
    ...(parsed.billingStage ? { billingStage: parsed.billingStage } : {}),
    status: parsed.status,
    amount,
    ...(parsed.prechargedAmount !== null ? { prechargedAmount: parsed.prechargedAmount } : {}),
    ...(parsed.settledAmount !== null ? { settledAmount: parsed.settledAmount } : {}),
    ...(parsed.refundedAmount !== null ? { refundedAmount: parsed.refundedAmount } : {}),
    ...(parsed.supplementAmount !== null ? { supplementAmount: parsed.supplementAmount } : {}),
    ...(parsed.pricingRule ? { pricingRule: parsed.pricingRule } : {}),
    ...(parsed.errorReason ? { errorReason: parsed.errorReason } : {}),
    ...(duration !== undefined ? { duration } : {}),
    createdAt: toOptionalTimestampMs(item.createdAt) ?? Date.now(),
  };
}

function mapAccountType(raw: unknown): AccountType {
  if (raw === "team_owner" || raw === "teamOwner") return "teamOwner";
  if (raw === "team_member" || raw === "teamMember") return "teamMember";
  return "personal";
}

function mapTeamProfile(raw: unknown): AccountTeamProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const data = asRecord(raw);
  const teamId = asNumber(data.team_id ?? data.teamId, 0);
  if (teamId <= 0) return null;
  const availableBalance = asNumber(data.available_balance ?? data.availableBalance, 0);
  const frozenBalance = asNumber(data.frozen_balance ?? data.frozenBalance, 0);
  const totalAllocatedBalance = asNumber(
    data.total_allocated_balance ?? data.totalAllocatedBalance,
    availableBalance + frozenBalance,
  );
  const poolRaw = data.pool_balance ?? data.poolBalance;
  return {
    teamId,
    teamName: asString(data.team_name ?? data.teamName),
    ownerEmail: asString(data.owner_email ?? data.ownerEmail),
    teamMemberId: asNumber(data.team_member_id ?? data.teamMemberId, 0),
    role: data.role === "owner" ? "owner" : "member",
    status: asString(data.status, "active"),
    ...(typeof poolRaw === "number" && Number.isFinite(poolRaw) ? { poolBalance: poolRaw } : {}),
    availableBalance,
    frozenBalance,
    totalAllocatedBalance,
    activeTaskCount: asNumber(data.active_hold_count ?? data.active_task_count ?? data.activeTaskCount, 0),
  };
}

function mapTeamApplication(raw: unknown): AccountTeamApplication | null {
  if (!raw || typeof raw !== "object") return null;
  const data = asRecord(raw);
  const id = asNumber(data.id, 0);
  if (id <= 0) return null;
  return {
    id,
    status: asString(data.status, "pending"),
    teamName: asString(data.team_name ?? data.teamName),
    reason: asString(data.reason),
    rejectReason: asString(data.reject_reason ?? data.rejectReason) || undefined,
    submittedAt: asString(data.created_at ?? data.submitted_at ?? data.submittedAt),
  };
}

function mapSessionProfile(raw: unknown): AccountSessionProfile {
  const data = asRecord(raw);
  const accountType = mapAccountType(data.account_type ?? data.accountType);
  const personalBalance = asNumber(data.personal_balance ?? data.balance, 0);
  const personalFrozenBalance = asNumber(data.personal_frozen_balance ?? data.personalFrozenBalance, 0);
  const team = mapTeamProfile(data.team);
  const effectiveBalance = asNumber(
    data.effective_balance ?? data.effectiveBalance,
    accountType === "teamMember" ? (team?.availableBalance ?? 0) : personalBalance,
  );
  const effectiveFrozenBalance = asNumber(
    data.effective_frozen_balance ?? data.effectiveFrozenBalance,
    accountType === "teamMember" ? (team?.frozenBalance ?? 0) : personalFrozenBalance,
  );
  const availableBalance = asNumber(data.available_balance ?? data.availableBalance, effectiveBalance);
  const frozenBalance = asNumber(data.frozen_balance ?? data.frozenBalance, effectiveFrozenBalance);
  const totalAllocatedBalance = asNumber(
    data.total_allocated_balance ?? data.totalAllocatedBalance,
    team?.totalAllocatedBalance ?? (availableBalance + frozenBalance),
  );
  const rechargeAllowed = data.recharge_allowed !== undefined
    ? asBoolean(data.recharge_allowed, accountType !== "teamMember")
    : accountType !== "teamMember";
  return {
    loggedIn: true,
    userId: asNumber(data.id ?? data.user_id ?? data.userId, 0),
    email: asString(data.email),
    username: asString(data.username).trim(),
    avatarUrl: asString(data.avatar_url ?? data.avatarUrl).trim() || undefined,
    role: asString(data.role, "user"),
    accountType,
    personalBalance,
    personalFrozenBalance,
    effectiveBalance,
    effectiveFrozenBalance,
    availableBalance,
    frozenBalance,
    totalAllocatedBalance,
    rechargeAllowed,
    team,
    teamApplication: mapTeamApplication(data.pending_team_application ?? data.team_application ?? data.teamApplication),
    pendingInvitationsCount: asNumber(data.pending_invitations_count ?? data.pendingInvitationsCount, 0),
  };
}

function loggedOutProfile(): AccountSessionProfile {
  return {
    loggedIn: false,
    accountType: "personal",
    personalBalance: 0,
    personalFrozenBalance: 0,
    effectiveBalance: 0,
    effectiveFrozenBalance: 0,
    availableBalance: 0,
    frozenBalance: 0,
    totalAllocatedBalance: 0,
    rechargeAllowed: false,
    team: null,
    teamApplication: null,
    pendingInvitationsCount: 0,
  };
}

function camelCaseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(camelCaseKeys);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as RawRecord)) {
    const camel = key.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
    out[camel] = camelCaseKeys(item);
  }
  return out;
}

function defaultPaymentLabel(paymentType: string): string {
  const normalized = paymentType.toLowerCase();
  if (normalized.includes("alipay")) return "支付宝";
  if (normalized.includes("wx") || normalized.includes("wechat")) return "微信支付";
  if (normalized.includes("stripe")) return "Stripe";
  if (normalized.includes("airwallex")) return "Airwallex";
  if (normalized.includes("usdt") || normalized.includes("crypto")) return "USDT";
  return paymentType;
}

function resolveInteractionMode(paymentType: string, rawMode: unknown): "qrcode" | "redirect" | "stripe_hosted" {
  if (rawMode === "qrcode" || rawMode === "redirect" || rawMode === "stripe_hosted") return rawMode;
  const normalized = paymentType.toLowerCase();
  if (normalized.includes("stripe")) return "stripe_hosted";
  if (normalized.includes("wx") || normalized.includes("wechat") || normalized.includes("alipay")) return "qrcode";
  return "redirect";
}

function isOrderPaidStatus(status: string): boolean {
  return [
    "PAID", "COMPLETED", "REFUND_REQUESTED", "REFUNDING",
    "REFUND_PENDING", "PARTIALLY_REFUNDED", "REFUNDED", "REFUND_FAILED",
  ].includes(status.toUpperCase());
}

function orderStatusToLegacyCode(status: string): number {
  const upper = status.toUpperCase();
  if (upper === "PAID" || upper === "COMPLETED") return 1;
  if (upper === "PENDING") return 0;
  if (upper.includes("REFUND")) return 3;
  return 2;
}

function buildCaptchaBody(input?: CaptchaProofInput) {
  return {
    ...(input?.turnstileToken ? { turnstile_token: input.turnstileToken } : {}),
    ...(input?.tencentCaptchaTicket ? { tencent_captcha_ticket: input.tencentCaptchaTicket } : {}),
    ...(input?.tencentCaptchaRandstr ? { tencent_captcha_randstr: input.tencentCaptchaRandstr } : {}),
  };
}

export class NewYingzoChannel extends LegacyChannel {
  private cachedProfile: { profile: AccountSessionProfile; expiresAt: number } | null = null;

  invalidateSessionCache() {
    this.cachedProfile = null;
  }

  async getPublicSettings(options?: RequestOptions): Promise<PublicAuthSettings> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/settings/public", {
      method: "GET",
      authenticated: false,
      signal: options?.signal,
    });
    const docs = Array.isArray(raw.login_agreement_documents)
      ? raw.login_agreement_documents.map(item => {
        const doc = asRecord(item);
        return {
          id: asString(doc.id),
          title: asString(doc.title),
          required: asBoolean(doc.required, false),
          url: asString(doc.url) || undefined,
          content: asString(doc.content) || undefined,
        };
      })
      : [];
    const clientHelpLinks = Array.isArray(raw.client_help_links)
      ? raw.client_help_links.flatMap(item => {
        const row = asRecord(item);
        const title = asString(row.title).trim();
        const url = asString(row.url).trim();
        if (!title || !url) return [];
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
        } catch {
          return [];
        }
        return [{ title, url }];
      })
      : [];
    return {
      registrationEnabled: asBoolean(raw.registration_enabled, true),
      emailVerifyEnabled: asBoolean(raw.email_verify_enabled, true),
      passwordResetEnabled: asBoolean(raw.password_reset_enabled, true),
      invitationCodeEnabled: asBoolean(raw.invitation_code_enabled, false),
      promoCodeEnabled: asBoolean(raw.promo_code_enabled, false),
      affiliateEnabled: asBoolean(raw.affiliate_enabled ?? raw.affiliateEnabled, false),
      totpEnabled: asBoolean(raw.totp_enabled, false),
      turnstileEnabled: asBoolean(raw.turnstile_enabled, false),
      turnstileSiteKey: asString(raw.turnstile_site_key),
      tencentCaptchaEnabled: asBoolean(raw.tencent_captcha_enabled, false),
      tencentCaptchaAppId: asString(raw.tencent_captcha_app_id),
      tencentCaptchaRegion: asString(raw.tencent_captcha_region),
      aliyunCaptchaEnabled: asBoolean(raw.aliyun_captcha_enabled, false),
      aliyunCaptchaSceneId: asString(raw.aliyun_captcha_scene_id),
      aliyunCaptchaPrefix: asString(raw.aliyun_captcha_prefix),
      aliyunCaptchaRegion: asString(raw.aliyun_captcha_region),
      siteName: asString(raw.site_name, "WauleFlow"),
      siteLogo: asString(raw.site_logo),
      siteSubtitle: asString(raw.site_subtitle),
      docUrl: asString(raw.doc_url).trim(),
      clientHelpLinks,
      apiBaseUrl: asString(raw.api_base_url, getCloudApiBaseUrl()),
      paymentEnabled: asBoolean(raw.payment_enabled, true),
      subscriptionEnabled: false,
      loginAgreementEnabled: asBoolean(raw.login_agreement_enabled, false),
      loginAgreementMode: asString(raw.login_agreement_mode),
      loginAgreementDocuments: docs,
    };
  }

  async sendEmailCode(params: SendEmailCodeParams, options?: RequestOptions): Promise<{ message: string; countdown: number }> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/send-verify-code", {
      method: "POST",
      authenticated: false,
      clientSigned: true,
      body: {
        email: params.email.trim(),
        scene: params.scene ?? "register",
        ...buildCaptchaBody(params),
      },
      signal: options?.signal,
    });
    return {
      message: asString(raw.message, "验证码已发送"),
      countdown: asNumber(raw.countdown, 60),
    };
  }

  async registerByEmail(params: EmailRegisterParams, res: Response, options?: RequestOptions): Promise<AccountSessionProfile> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/register", {
      method: "POST",
      authenticated: false,
      clientSigned: true,
      body: {
        email: params.email.trim(),
        password: params.password,
        verify_code: params.verifyCode?.trim() || "",
        ...(params.promoCode ? { promo_code: params.promoCode.trim() } : {}),
        ...(params.invitationCode ? { invitation_code: params.invitationCode.trim() } : {}),
        ...(params.affCode ? { aff_code: params.affCode.trim() } : {}),
        ...buildCaptchaBody(params),
      },
      signal: options?.signal,
    });
    return this.finishAuthLogin(raw, res, options);
  }

  async loginByEmail(
    params: EmailLoginParams,
    res: Response,
    options?: RequestOptions,
  ): Promise<{ requires2fa: true; tempToken: string; userEmailMasked: string } | { requires2fa: false; session: AccountSessionProfile }> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/login", {
      method: "POST",
      authenticated: false,
      clientSigned: true,
      body: {
        email: params.email.trim(),
        password: params.password,
        ...buildCaptchaBody(params),
      },
      signal: options?.signal,
    });
    if (asBoolean(raw.requires_2fa, false)) {
      return {
        requires2fa: true,
        tempToken: asString(raw.temp_token),
        userEmailMasked: asString(raw.user_email_masked),
      };
    }
    const session = await this.finishAuthLogin(raw, res, options);
    return { requires2fa: false, session };
  }

  async login2fa(params: Login2faParams, res: Response, options?: RequestOptions): Promise<{ requires2fa: false; session: AccountSessionProfile }> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/login/2fa", {
      method: "POST",
      authenticated: false,
      clientSigned: true,
      body: {
        temp_token: params.tempToken,
        totp_code: params.totpCode.trim(),
      },
      signal: options?.signal,
    });
    const session = await this.finishAuthLogin(raw, res, options);
    return { requires2fa: false, session };
  }

  private async finishAuthLogin(raw: RawRecord, res: Response, options?: RequestOptions): Promise<AccountSessionProfile> {
    const accessToken = asString(raw.access_token);
    if (!accessToken) {
      throw Object.assign(new Error("云端未返回有效访问令牌"), { status: 502 });
    }
    const user = asRecord(raw.user);
    await establishAuthSession({
      accessToken,
      refreshToken: asString(raw.refresh_token),
      expiresIn: asNumber(raw.expires_in, 3600),
      userId: asNumber(user.id, 0),
      email: asString(user.email),
      username: asString(user.username, asString(user.email)),
    }, res);
    this.invalidateSessionCache();
    return this.getAccountSession(res, options, true);
  }

  async forgotPasswordByEmail(params: CaptchaProofInput & { email: string }, options?: RequestOptions): Promise<{ message: string }> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/forgot-password", {
      method: "POST",
      authenticated: false,
      clientSigned: true,
      body: {
        email: params.email.trim(),
        ...buildCaptchaBody(params),
      },
      signal: options?.signal,
    });
    return { message: asString(raw.message, "密码重置邮件已发送") };
  }

  async resetPasswordByEmail(params: ResetPasswordParams, options?: RequestOptions): Promise<{ message: string }> {
    if (params.verifyCode?.trim()) {
      const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/reset-password-by-code", {
        method: "POST",
        authenticated: false,
        clientSigned: true,
        body: {
          email: params.email.trim(),
          verify_code: params.verifyCode.trim(),
          new_password: params.newPassword,
        },
        signal: options?.signal,
      });
      return { message: asString(raw.message, "密码已重置") };
    }
    const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/reset-password", {
      method: "POST",
      authenticated: false,
      clientSigned: true,
      body: {
        email: params.email.trim(),
        token: params.token?.trim() || "",
        new_password: params.newPassword,
      },
      signal: options?.signal,
    });
    return { message: asString(raw.message, "密码已重置") };
  }

  async logoutSession(res: Response, options?: RequestOptions): Promise<{ loggedOut: true }> {
    const current = await getStoredSession();
    if (current) {
      await fetchCloudJson("/api/v1/auth/logout", {
        method: "POST",
        authenticated: true,
        body: current.refreshToken ? { refresh_token: current.refreshToken } : {},
        signal: options?.signal,
        timeoutMs: 8000,
      }).catch(() => {});
    }
    this.invalidateSessionCache();
    await clearAuthSession(res);
    return { loggedOut: true };
  }

  async getAccountSession(res?: Response, options?: RequestOptions, force = false): Promise<AccountSessionProfile> {
    const stored = await getStoredSession();
    if (!stored) {
      this.invalidateSessionCache();
      return loggedOutProfile();
    }
    if (!force && this.cachedProfile && this.cachedProfile.expiresAt > Date.now()) {
      if (res && !res.headersSent) setSessionCookie(res, stored.sessionId);
      return this.cachedProfile.profile;
    }
    try {
      const raw = await fetchCloudJson<RawRecord>("/api/v1/auth/me", {
        method: "GET",
        authenticated: true,
        signal: options?.signal,
      });
      const profile = mapSessionProfile(raw);
      this.cachedProfile = { profile, expiresAt: Date.now() + 5000 };
      if (res && !res.headersSent) setSessionCookie(res, stored.sessionId);
      return profile;
    } catch (error) {
      if ((error as { status?: number })?.status === 401) {
        this.invalidateSessionCache();
        await clearAuthSession(res);
        return loggedOutProfile();
      }
      throw error;
    }
  }

  async assertRechargeAllowed(options?: RequestOptions): Promise<AccountSessionProfile> {
    const profile = await this.getAccountSession(undefined, options, true);
    if (!profile.loggedIn) {
      throw Object.assign(new Error("未登录或会话已过期，请重新登录"), { status: 401 });
    }
    if (profile.accountType === "teamMember" || !profile.rechargeAllowed) {
      throw Object.assign(new Error("团队成员无法直接充值或兑换，请联系团队主账号分配额度"), {
        status: 403,
        code: "TEAM_MEMBER_RECHARGE_DISABLED",
      });
    }
    return profile;
  }

  override async getPreviewData(options: AuthenticatedOptions): Promise<PreviewData & {
    availableBalance: number;
    frozenBalance: number;
    effectiveBalance: number;
    effectiveFrozenBalance: number;
    accountType: AccountType;
  }> {
    const profile = await this.getAccountSession(undefined, options, true);
    if (!profile.loggedIn) {
      throw Object.assign(new Error("未登录或会话已过期，请重新登录"), { status: 401 });
    }
    const end = new Date();
    const start = new Date(end.getTime() - 13 * 24 * 3600 * 1000);
    const fmt = (date: Date) => date.toISOString().slice(0, 10);
    const [statsRes, trendRes] = await Promise.all([
      fetchCloudJson<RawRecord>("/api/v1/usage/dashboard/stats", {
        method: "GET",
        authenticated: true,
        signal: options.signal,
      }).catch(() => ({} as RawRecord)),
      fetchCloudJson<RawRecord>("/api/v1/usage/dashboard/trend", {
        method: "GET",
        authenticated: true,
        query: { start_date: fmt(start), end_date: fmt(end), granularity: "day" },
        signal: options.signal,
      }).catch(() => ({} as RawRecord)),
    ]);
    const trendList = Array.isArray(trendRes.trend) ? trendRes.trend : Array.isArray(trendRes) ? trendRes : [];
    const daily = trendList.map(entry => {
      const row = asRecord(entry);
      return {
        date: asString(row.date),
        total: asNumber(row.actual_cost ?? row.cost ?? row.total, 0),
      };
    }).filter(item => item.date);
    return {
      totalPoints: profile.effectiveBalance,
      bonusBalance: 0,
      totalConsumption: asNumber(statsRes.total_actual_cost ?? statsRes.total_cost, 0),
      availableBalance: profile.availableBalance,
      frozenBalance: profile.frozenBalance,
      effectiveBalance: profile.effectiveBalance,
      effectiveFrozenBalance: profile.effectiveFrozenBalance,
      accountType: profile.accountType,
      daily,
    };
  }

  override async getUsageStatistics(params: UsageStatisticsParams, options: AuthenticatedOptions): Promise<UsageStatistics> {
    const start = new Date(params.startTime);
    const finish = new Date(params.finishTime);
    const fmt = (date: Date) => date.toISOString().slice(0, 10);
    const [modelsRes, trendRes] = await Promise.all([
      fetchCloudJson<RawRecord>("/api/v1/usage/dashboard/models", {
        method: "GET",
        authenticated: true,
        query: { start_date: fmt(start), end_date: fmt(finish) },
        signal: options.signal,
      }).catch(() => ({} as RawRecord)),
      fetchCloudJson<RawRecord>("/api/v1/usage/dashboard/trend", {
        method: "GET",
        authenticated: true,
        query: { start_date: fmt(start), end_date: fmt(finish), granularity: "day" },
        signal: options.signal,
      }).catch(() => ({} as RawRecord)),
    ]);
    const modelRows = Array.isArray(modelsRes.models) ? modelsRes.models : Array.isArray(modelsRes) ? modelsRes : [];
    const trendRows = Array.isArray(trendRes.trend) ? trendRes.trend : Array.isArray(trendRes) ? trendRes : [];
    const dates = trendRows.map(item => asString(asRecord(item).date)).filter(Boolean);
    const totalRequests = modelRows.reduce((sum, item) => sum + asNumber(asRecord(item).requests, 0), 0);
    const totalAmount = modelRows.reduce((sum, item) => sum + asNumber(asRecord(item).actual_cost ?? asRecord(item).cost, 0), 0);
    const models = modelRows.map(item => asString(asRecord(item).model)).filter(Boolean);
    const series = dates.length
      ? [{ name: "总消费", data: trendRows.map(item => asNumber(asRecord(item).actual_cost ?? asRecord(item).cost, 0)) }]
      : modelRows.map(item => {
        const row = asRecord(item);
        return { name: asString(row.model, "unknown"), data: [asNumber(row.actual_cost ?? row.cost, 0)] };
      });
    return {
      summary: { totalRequests, totalAmount },
      dates: dates.length ? dates : [fmt(start)],
      series,
      models,
      keys: [],
    };
  }

  override async getTaskRecords(params: TaskRecordsParams, options: AuthenticatedOptions): Promise<TaskRecordsPage> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/usage", {
      method: "GET",
      authenticated: true,
      query: {
        page: params.page,
        page_size: params.limit,
        ...(params.taskId ? { search: params.taskId } : {}),
      },
      signal: options.signal,
    });
    const items = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : [];
    const list: TaskRecord[] = items.map((entry, idx) => {
      const row = asRecord(entry);
      const id = asNumber(row.id, idx + 1);
      const createdAt = toTimestampMs(row.created_at ?? row.createdAt);
      const parsed = parseMediaBillingMeta(row.billing_metadata ?? row.billingMetadata, asString(row.media_modality ?? row.mediaModality));
      const rawAmount = typeof row.actual_cost === "number" ? row.actual_cost : typeof row.total_cost === "number" ? row.total_cost : null;
      const amount = parsed.billingStage === "refunded"
        ? 0
        : parsed.billingStage === "precharged"
          ? (parsed.prechargedAmount ?? rawAmount)
          : parsed.billingStage === "settled"
            ? (parsed.settledAmount ?? rawAmount)
            : rawAmount;
      const completedAt = parsed.billingStage === "precharged"
        ? null
        : (parsed.completedAt ?? createdAt);
      return {
        id,
        taskId: asString(row.media_task_id ?? row.request_id ?? row.task_id ?? row.id, String(id)),
        modelName: asString(row.model ?? row.response_model, "unknown"),
        ...(parsed.modality ? { modality: parsed.modality } : {}),
        ...(parsed.billingStage ? { billingStage: parsed.billingStage } : {}),
        amount,
        ...(parsed.prechargedAmount !== null ? { prechargedAmount: parsed.prechargedAmount } : {}),
        ...(parsed.settledAmount !== null ? { settledAmount: parsed.settledAmount } : {}),
        ...(parsed.refundedAmount !== null ? { refundedAmount: parsed.refundedAmount } : {}),
        ...(parsed.supplementAmount !== null ? { supplementAmount: parsed.supplementAmount } : {}),
        ...(parsed.pricingRule ? { pricingRule: parsed.pricingRule } : {}),
        duration: typeof row.duration_ms === "number"
          ? Math.round(row.duration_ms / 1000)
          : parsed.billingSeconds !== null
            ? Math.ceil(parsed.billingSeconds)
            : null,
        status: parsed.status,
        result: "",
        resultUrl: "",
        keyName: asString(row.billing_mode, ""),
        errorReason: parsed.errorReason,
        createdAt,
        completedAt,
      };
    });
    return { list, total: asNumber(raw.total, list.length) };
  }

  async getWalletCheckoutInfo(options?: RequestOptions): Promise<WalletCheckoutInfo> {
    const [raw, profile] = await Promise.all([
      fetchCloudJson<RawRecord>("/api/v1/payment/checkout-info", {
        method: "GET",
        authenticated: true,
        signal: options?.signal,
      }),
      this.getAccountSession(undefined, options, false).catch(() => loggedOutProfile()),
    ]);
    const intersectPositiveMin = (a: number, b: number) => (a > 0 && b > 0 ? Math.max(a, b) : a > 0 ? a : b > 0 ? b : 0);
    const intersectPositiveMax = (a: number, b: number) => (a > 0 && b > 0 ? Math.min(a, b) : a > 0 ? a : b > 0 ? b : 0);
    const globalMin = intersectPositiveMin(asNumber(raw.global_min ?? raw.globalMin, 0), asNumber(raw.min_amount ?? raw.minAmount, 0));
    const globalMax = intersectPositiveMax(asNumber(raw.global_max ?? raw.globalMax, 0), asNumber(raw.max_amount ?? raw.maxAmount, 0));
    const methodsRaw = asRecord(raw.methods);
    const methods: WalletCheckoutMethod[] = [];
    for (const [type, item] of Object.entries(methodsRaw)) {
      const entry = asRecord(item);
      const enabled = entry.enabled !== undefined ? asBoolean(entry.enabled, true) : true;
      if (!enabled) continue;
      methods.push({
        type,
        label: asString(entry.display_name ?? entry.displayName ?? entry.label ?? entry.name, defaultPaymentLabel(type)),
        enabled,
        minAmount: intersectPositiveMin(asNumber(entry.single_min ?? entry.singleMin ?? entry.min_amount ?? entry.minAmount, 0), globalMin),
        maxAmount: intersectPositiveMax(asNumber(entry.single_max ?? entry.singleMax ?? entry.max_amount ?? entry.maxAmount, 0), globalMax),
        feeRate: asNumber(entry.fee_rate ?? entry.feeRate, asNumber(raw.recharge_fee_rate, 0)),
        interactionMode: resolveInteractionMode(type, entry.interaction_mode ?? entry.interactionMode),
      });
    }
    const teamBlocked = profile.loggedIn && profile.accountType === "teamMember";
    const rechargeAllowed = teamBlocked ? false : asBoolean(raw.recharge_allowed, !asBoolean(raw.balance_disabled, false));
    const rechargeBlockedReason = teamBlocked
      ? "TEAM_MEMBER_RECHARGE_DISABLED"
      : asString(raw.recharge_blocked_reason) || undefined;
    return {
      methods,
      globalMin,
      globalMax,
      rechargeAllowed,
      rechargeBlockedReason,
      subscriptionEnabled: false,
      agreementMarkdown: asString(raw.agreement_markdown, asString(raw.help_text)),
      helpText: asString(raw.help_text),
      helpImageUrl: asString(raw.help_image_url),
      balanceRechargeMultiplier: asNumber(raw.balance_recharge_multiplier, 1),
      rechargeFeeRate: asNumber(raw.recharge_fee_rate, 0),
      rechargeBonusMode: asString(raw.recharge_bonus_mode),
      rechargeBonusNotice: asString(raw.recharge_bonus_notice),
      rechargeBonusTiers: Array.isArray(raw.recharge_bonus_tiers) ? raw.recharge_bonus_tiers.map(camelCaseKeys) : [],
      alipayForceQrcode: asBoolean(raw.alipay_force_qrcode, false),
      stripePublishableKey: asString(raw.stripe_publishable_key),
    };
  }

  async createWalletOrder(params: WalletCreateOrderParams, options?: RequestOptions): Promise<WalletCreateOrderResult> {
    await this.assertRechargeAllowed(options);
    const raw = await fetchCloudJson<RawRecord>("/api/v1/payment/orders", {
      method: "POST",
      authenticated: true,
      body: {
        amount: params.amount,
        payment_type: params.paymentType,
        order_type: "balance",
        ...(params.returnUrl ? { return_url: params.returnUrl } : {}),
        ...(typeof params.isMobile === "boolean" ? { is_mobile: params.isMobile } : {}),
      },
      signal: options?.signal,
    });
    const paymentType = asString(raw.payment_type ?? raw.paymentType, params.paymentType);
    const qrCode = asString(raw.qr_code ?? raw.qrCode ?? raw.code_url ?? raw.codeUrl) || undefined;
    const payUrl = asString(raw.pay_url ?? raw.payUrl ?? raw.checkout_url ?? raw.checkoutUrl) || undefined;
    const interactionMode = qrCode
      ? "qrcode"
      : resolveInteractionMode(paymentType, raw.interaction_mode ?? raw.interactionMode);
    return {
      orderId: asNumber(raw.order_id ?? raw.id, 0),
      outTradeNo: asString(raw.out_trade_no ?? raw.outTradeNo),
      amount: asNumber(raw.amount, params.amount),
      payAmount: asNumber(raw.pay_amount ?? raw.payAmount, params.amount),
      feeRate: asNumber(raw.fee_rate ?? raw.feeRate, 0),
      bonusAmount: asNumber(raw.bonus_amount ?? raw.bonusAmount, 0),
      currency: asString(raw.currency, "CNY"),
      paymentType,
      status: asString(raw.status, "PENDING"),
      interactionMode,
      qrCode,
      payUrl,
      clientSecret: asString(raw.client_secret ?? raw.clientSecret) || undefined,
      expiresAt: asString(raw.expires_at ?? raw.expiresAt) || undefined,
    };
  }

  async getWalletOrderStatus(query: { orderId?: number; outTradeNo?: string }, options?: RequestOptions): Promise<WalletOrderStatusResult> {
    let raw: RawRecord;
    if (query.orderId && query.orderId > 0) {
      raw = await fetchCloudJson<RawRecord>(`/api/v1/payment/orders/${query.orderId}`, {
        method: "GET",
        authenticated: true,
        signal: options?.signal,
      });
    } else if (query.outTradeNo) {
      raw = await fetchCloudJson<RawRecord>("/api/v1/payment/orders/verify", {
        method: "POST",
        authenticated: true,
        body: { out_trade_no: query.outTradeNo },
        signal: options?.signal,
      });
    } else {
      throw Object.assign(new Error("缺少订单号参数"), { status: 400 });
    }
    const status = asString(raw.status, "PENDING");
    const paid = isOrderPaidStatus(status);
    if (paid) this.invalidateSessionCache();
    return {
      id: asNumber(raw.id, 0) || undefined,
      outTradeNo: asString(raw.out_trade_no ?? raw.outTradeNo, query.outTradeNo ?? ""),
      status,
      paid,
      amount: typeof raw.amount === "number" ? raw.amount : undefined,
      payAmount: typeof raw.pay_amount === "number" ? raw.pay_amount : undefined,
      bonusAmount: typeof raw.bonus_amount === "number" ? raw.bonus_amount : undefined,
      currency: asString(raw.currency) || undefined,
      paymentType: asString(raw.payment_type) || undefined,
      createdAt: asString(raw.created_at) || undefined,
      paidAt: typeof raw.paid_at === "string" ? raw.paid_at : null,
      completedAt: typeof raw.completed_at === "string" ? raw.completed_at : null,
      expiresAt: asString(raw.expires_at) || undefined,
    };
  }

  async verifyWalletOrder(outTradeNo: string, options?: RequestOptions): Promise<WalletOrderStatusResult> {
    return this.getWalletOrderStatus({ outTradeNo }, options);
  }

  async redeemCode(code: string, options?: RequestOptions): Promise<unknown> {
    await this.assertRechargeAllowed(options);
    const raw = await fetchCloudJson<RawRecord>("/api/v1/redeem", {
      method: "POST",
      authenticated: true,
      body: { code: code.trim() },
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  override async getModelData(params: { type: "all" | "text" | "image" | "video" | "audio" }, options: AuthenticatedOptions) {
    const catalog = await getAppCatalog({ signal: options.signal });
    const rows: {
      id: number;
      name: string;
      type: "text" | "image" | "video" | "audio";
      abilities: string[];
      qualities: string[];
      available: boolean;
      description: string;
      currency: string;
      priceUnit: string;
      billing: {
        type: number;
        tokenUnit?: number;
        inputPrice?: number;
        outputPrice?: number;
        ruleDescription?: string;
      };
    }[] = [];
    let seq = 1;
    if (params.type === "all" || params.type === "text") {
      for (const m of catalog.textModels) {
        const hasTokenPrice = m.inputPricePerM !== undefined || m.outputPricePerM !== undefined;
        rows.push({
          id: seq++,
          name: m.id,
          type: "text",
          abilities: [m.protocol],
          qualities: [],
          available: true,
          description: m.description || m.label,
          currency: "cny",
          priceUnit: "元",
          billing: hasTokenPrice
            ? {
                type: 0,
                tokenUnit: 1000000,
                inputPrice: m.inputPricePerM ?? 0,
                outputPrice: m.outputPricePerM ?? 0,
              }
            : {
                type: 4,
                ruleDescription: m.pricingSummary || "按实际 Token 用量人民币计费",
              },
        });
      }
    }
    const pushMedia = (list: typeof catalog.imageModels, type: "image" | "video" | "audio") => {
      if (params.type !== "all" && params.type !== type) return;
      for (const m of list) {
        const videoResolutions = type === "video" && m.durationResolutionMap?.length
          ? Array.from(new Set(m.durationResolutionMap.flatMap(rule => rule.resolution)))
          : [];
        rows.push({
          id: seq++,
          name: m.modelId,
          type,
          abilities: [
            ...(m.supportsReferenceOrder ? ["referenceOrder"] : []),
            ...(m.supportsRetake ? ["retake"] : []),
            ...(type === "video" && m.supportsDraftMode ? ["draftMode"] : []),
            ...(type === "image" && m.supportsGridUpscale ? ["gridUpscale"] : []),
            ...(type === "audio" && m.scenarios?.length ? m.scenarios : []),
            ...(type === "audio" && m.supportsVoiceDesign ? ["voiceDesign"] : []),
            ...(type === "audio" && m.supportsMusicGeneration ? ["musicGeneration"] : []),
          ],
          qualities: type === "video" ? videoResolutions : type === "image" ? (m.imageSizes ?? []) : [],
          available: true,
          description: m.description || m.label,
          currency: "cny",
          priceUnit: "元",
          billing: {
            type: 4,
            ruleDescription: m.pricingSummary || (
              type === "video"
                ? "按分辨率秒数人民币计费"
                : type === "audio"
                  ? "按实际输出音频秒数人民币计费"
                  : "按分辨率张数人民币计费"
            ),
          },
        });
      }
    };
    pushMedia(catalog.imageModels, "image");
    pushMedia(catalog.videoModels, "video");
    pushMedia(catalog.audioModels, "audio");
    return rows;
  }

  override async getWalletOrders(params: WalletOrdersParams & { status?: string }, options: AuthenticatedOptions): Promise<WalletOrdersPage> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/payment/orders/my", {
      method: "GET",
      authenticated: true,
      query: {
        page: params.page,
        page_size: params.limit,
        ...(params.status ? { status: params.status } : {}),
      },
      signal: options.signal,
    });
    const items = Array.isArray(raw.items) ? raw.items : [];
    const list = items.map((entry, idx) => {
      const row = asRecord(entry);
      const statusText = asString(row.status, "PENDING");
      return {
        id: asNumber(row.id, idx + 1),
        name: "余额充值",
        amount: asNumber(row.pay_amount ?? row.amount, 0),
        points: asNumber(row.amount, 0),
        bonusAmount: asNumber(row.bonus_amount, 0),
        orderNumber: asString(row.out_trade_no),
        outTradeNo: asString(row.out_trade_no),
        type: 0,
        status: orderStatusToLegacyCode(statusText),
        statusText,
        paymentMethod: asString(row.payment_type),
        createdAt: toTimestampMs(row.created_at),
        paidAt: row.paid_at ? toTimestampMs(row.paid_at) : null,
        remark: asString(row.currency, "CNY"),
      };
    });
    return { list, total: asNumber(raw.total, list.length) };
  }

  // ==================== 团队管理 15 接口 ====================

  async applyTeam(params: { teamName: string; reason?: string }, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/team/applications", {
      method: "POST",
      authenticated: true,
      body: { team_name: params.teamName.trim(), reason: params.reason?.trim() ?? "" },
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  async updateUserProfile(
    params: { username?: string; avatarUrl?: string },
    options?: RequestOptions,
  ): Promise<AccountSessionProfile> {
    const body: Record<string, unknown> = {};
    if (params.username !== undefined) {
      const trimmed = params.username.trim();
      if (trimmed.length > 64) {
        throw Object.assign(new Error("昵称长度不能超过 64 个字符"), { status: 400 });
      }
      body.username = trimmed;
    }
    if (params.avatarUrl !== undefined) {
      let avatar = params.avatarUrl.trim();
      if (avatar.startsWith("data:image/")) {
        const commaIndex = avatar.indexOf(",");
        const base64Body = commaIndex > 0 ? avatar.slice(commaIndex + 1) : "";
        const rawBytes = Buffer.from(base64Body, "base64");
        if (rawBytes.byteLength > 0) {
          try {
            const image = new Bun.Image(rawBytes);
            const resized = await image.resize(160, 160, { fit: "inside" }).jpeg({ quality: 82 }).buffer();
            if (resized.byteLength > 0) {
              avatar = `data:image/jpeg;base64,${Buffer.from(resized).toString("base64")}`;
            }
          } catch {
            // 若原图已足够小，直接原样提交由网关校验
          }
        }
      }
      body.avatar_url = avatar;
    }
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user", {
      method: "PUT",
      authenticated: true,
      body,
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    const latest = await this.getAccountSession(undefined, options, true).catch(() => mapSessionProfile(raw));
    return latest;
  }

  async getTeamApplicationStatus(options?: RequestOptions) {
    const raw = await fetchCloudJson<unknown>("/api/v1/team/applications/me", {
      method: "GET",
      authenticated: true,
      signal: options?.signal,
    });
    return raw ? camelCaseKeys(raw) : null;
  }

  async listTeamInvitations(params: { status?: string; page?: number; limit?: number }, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/team/invitations", {
      method: "GET",
      authenticated: true,
      query: { status: params.status, page: params.page ?? 1, page_size: params.limit ?? 20 },
      signal: options?.signal,
    });
    const normalized = asRecord(camelCaseKeys(raw));
    const sourceList = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : [];
    const list = sourceList.map(normalizeTeamInvitation);
    return {
      ...normalized,
      items: list,
      list,
      total: asNumber(normalized.total, list.length),
    };
  }

  async inviteTeamMember(params: { email: string; initialQuota: number }, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/team/invitations", {
      method: "POST",
      authenticated: true,
      body: { email: params.email.trim(), initial_quota: params.initialQuota },
      signal: options?.signal,
    });
    return normalizeTeamInvitation(raw);
  }

  async listReceivedInvitations(params: { status?: string }, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord | unknown[]>("/api/v1/team/invitations/received", {
      method: "GET",
      authenticated: true,
      query: { status: params.status },
      signal: options?.signal,
    });
    const sourceList = Array.isArray(raw)
      ? raw
      : Array.isArray(raw.items)
        ? raw.items
        : Array.isArray(raw.list)
          ? raw.list
          : [];
    const list = sourceList.map(normalizeTeamInvitation);
    return { items: list, list };
  }

  async revokeTeamInvitation(id: number, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>(`/api/v1/team/invitations/${id}`, {
      method: "DELETE",
      authenticated: true,
      signal: options?.signal,
    });
    return camelCaseKeys(raw);
  }

  async acceptTeamInvitation(id: number, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>(`/api/v1/team/invitations/${id}/accept`, {
      method: "POST",
      authenticated: true,
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  async rejectTeamInvitation(id: number, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>(`/api/v1/team/invitations/${id}/reject`, {
      method: "POST",
      authenticated: true,
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  async getTeamOverview(options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/team/overview", {
      method: "GET",
      authenticated: true,
      signal: options?.signal,
    });
    return normalizeTeamOverview(raw);
  }

  async listTeamMembers(params: { includeInactive?: boolean }, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord | unknown[]>("/api/v1/team/members", {
      method: "GET",
      authenticated: true,
      query: { include_inactive: params.includeInactive ? "true" : undefined },
      signal: options?.signal,
    });
    const sourceList = Array.isArray(raw)
      ? raw
      : Array.isArray(raw.items)
        ? raw.items
        : Array.isArray(raw.list)
          ? raw.list
          : [];
    const list = sourceList.map(normalizeTeamMember);
    return { items: list, list };
  }

  async adjustTeamMemberQuota(
    params: { memberId: number; action: "allocate" | "reclaim"; amount: number; idempotencyKey?: string; note?: string },
    options?: RequestOptions,
  ) {
    const endpoint = params.action === "reclaim"
      ? `/api/v1/team/members/${params.memberId}/reclaim`
      : `/api/v1/team/members/${params.memberId}/allocate`;
    const raw = await fetchCloudJson<RawRecord>(endpoint, {
      method: "POST",
      authenticated: true,
      body: {
        amount: params.amount,
        idempotency_key: params.idempotencyKey?.trim() || randomUUID(),
        note: params.note?.trim() ?? "",
      },
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  async removeTeamMember(memberId: number, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>(`/api/v1/team/members/${memberId}`, {
      method: "DELETE",
      authenticated: true,
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  async leaveTeam(options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/team/leave", {
      method: "POST",
      authenticated: true,
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return camelCaseKeys(raw);
  }

  async getTeamQuotaLedger(params: { memberUserId?: number; page?: number; limit?: number }, options?: RequestOptions) {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/team/quota-ledger", {
      method: "GET",
      authenticated: true,
      query: {
        member_user_id: params.memberUserId,
        page: params.page ?? 1,
        page_size: params.limit ?? 20,
      },
      signal: options?.signal,
    });
    const normalized = asRecord(camelCaseKeys(raw));
    const sourceList = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : [];
    const list = sourceList.map(normalizeTeamLedgerItem);
    return {
      ...normalized,
      items: list,
      list,
      total: asNumber(normalized.total, list.length),
    };
  }

  async getTeamUsage(
    params: { memberUserId?: number; model?: string; startDate?: string; endDate?: string; period?: string; page?: number; limit?: number },
    options?: RequestOptions,
  ) {
    const query = {
      member_user_id: params.memberUserId,
      model: params.model,
      start_date: params.startDate,
      end_date: params.endDate,
      period: params.period,
      page: params.page ?? 1,
      page_size: params.limit ?? 20,
    };
    const [records, stats, byMember] = await Promise.all([
      fetchCloudJson<RawRecord>("/api/v1/team/usage", { method: "GET", authenticated: true, query, signal: options?.signal }),
      fetchCloudJson<RawRecord>("/api/v1/team/usage/stats", { method: "GET", authenticated: true, query, signal: options?.signal }).catch(() => null),
      fetchCloudJson<RawRecord>("/api/v1/team/usage/by-member", { method: "GET", authenticated: true, query, signal: options?.signal }).catch(() => null),
    ]);
    const normalized = asRecord(camelCaseKeys({
      ...records,
      stats,
      by_member: byMember && Array.isArray(byMember.items) ? byMember.items : byMember,
    }));
    const sourceList = Array.isArray(records.items) ? records.items : Array.isArray(records.list) ? records.list : [];
    const list = sourceList.map(normalizeTeamUsageItem);
    return {
      ...normalized,
      items: list,
      list,
      total: asNumber(normalized.total, list.length),
    };
  }

  private normalizeClientApiKeyItem(raw: unknown): ClientApiKeyItem | null {
    const item = asRecord(raw);
    const platformRaw = asString(item.platform).trim().toLowerCase();
    if (platformRaw !== "openai" && platformRaw !== "gemini" && platformRaw !== "claude") {
      return null;
    }
    const cloudBase = getCloudApiBaseUrl().replace(/\/+$/, "");
    const fallbackNative = platformRaw === "gemini"
      ? `${cloudBase}/v1beta`
      : platformRaw === "claude"
        ? cloudBase
        : `${cloudBase}/v1`;
    const availableModels = Array.isArray(item.available_models)
      ? item.available_models.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      : Array.isArray(item.availableModels)
        ? item.availableModels.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        : [];
    return {
      platform: platformRaw,
      label: asString(item.label, platformRaw === "openai" ? "OpenAI" : platformRaw === "gemini" ? "Gemini" : "Claude"),
      groupId: asNumber(item.group_id ?? item.groupId, 0),
      groupName: asString(item.group_name ?? item.groupName, platformRaw),
      key: asString(item.key),
      maskedKey: asString(item.masked_key ?? item.maskedKey),
      baseUrl: asString(item.base_url ?? item.baseUrl) || `${cloudBase}/v1`,
      nativeBaseUrl: asString(item.native_base_url ?? item.nativeBaseUrl) || fallbackNative,
      billingTier: asString(item.billing_tier ?? item.billingTier, "yingzo"),
      availableModels,
      createdAt: asString(item.created_at ?? item.createdAt) || undefined,
      lastUsedAt: item.last_used_at === null || item.lastUsedAt === null
        ? null
        : asString(item.last_used_at ?? item.lastUsedAt) || undefined,
    };
  }

  async getClientApiKeys(options?: RequestOptions): Promise<ClientApiKeysResponse> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user/client-api-keys", {
      method: "GET",
      authenticated: true,
      signal: options?.signal,
    });
    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const items = rawItems
      .map(entry => this.normalizeClientApiKeyItem(entry))
      .filter((entry): entry is ClientApiKeyItem => entry !== null);
    return {
      enabledCount: asNumber(raw.enabled_count ?? raw.enabledCount, items.length),
      requireRecharged: asBoolean(raw.require_recharged ?? raw.requireRecharged, false),
      recharged: asBoolean(raw.recharged, false),
      lockedReason: asString(raw.locked_reason ?? raw.lockedReason) || undefined,
      lockedMessage: asString(raw.locked_message ?? raw.lockedMessage) || undefined,
      billingTier: asString(raw.billing_tier ?? raw.billingTier, "yingzo"),
      items,
    };
  }

  async resetClientApiKey(platform: ClientApiKeyPlatform, options?: RequestOptions): Promise<ClientApiKeyItem> {
    const raw = await fetchCloudJson<RawRecord>(`/api/v1/user/client-api-keys/${encodeURIComponent(platform)}/reset`, {
      method: "POST",
      authenticated: true,
      signal: options?.signal,
    });
    const normalized = this.normalizeClientApiKeyItem(raw);
    if (!normalized) {
      throw new Error("重置 API 密钥返回格式不正确");
    }
    return normalized;
  }

  private normalizeAffiliateInvitee(raw: unknown): AffiliateInvitee {
    const item = asRecord(raw);
    return {
      userId: asNumber(item.user_id ?? item.userId, 0),
      email: asString(item.email),
      username: asString(item.username),
      createdAt: toOptionalTimestampMs(item.created_at ?? item.createdAt) ?? Date.now(),
      totalRebate: asNumber(item.total_rebate ?? item.totalRebate, 0),
    };
  }

  private normalizeAffiliateRebate(raw: unknown): AffiliateRebateRecord {
    const item = asRecord(raw);
    const frozenUntil = toOptionalTimestampMs(item.frozen_until ?? item.frozenUntil) ?? null;
    const rawStatus = asString(item.status).trim().toLowerCase();
    const status: AffiliateRebateStatus = rawStatus === "frozen" || rawStatus === "available"
      ? rawStatus
      : frozenUntil !== null && frozenUntil > Date.now()
        ? "frozen"
        : "available";
    return {
      id: asNumber(item.id, 0),
      inviteeId: parseOptionalNumber(item.invitee_id ?? item.inviteeId),
      inviteeEmail: asString(item.invitee_email ?? item.inviteeEmail),
      inviteeUsername: asString(item.invitee_username ?? item.inviteeUsername),
      orderId: parseOptionalNumber(item.order_id ?? item.orderId),
      orderAmount: parseOptionalNumber(item.order_amount ?? item.orderAmount),
      rebateAmount: asNumber(item.rebate_amount ?? item.rebateAmount, 0),
      frozenUntil,
      status,
      createdAt: toOptionalTimestampMs(item.created_at ?? item.createdAt) ?? Date.now(),
    };
  }

  private normalizeAffiliateWithdrawal(raw: unknown): AffiliateWithdrawalRecord {
    const item = asRecord(raw);
    const rawChannel = asString(item.channel).trim().toLowerCase();
    const rawType = asString(item.record_type ?? item.recordType).trim().toLowerCase();
    const recordType: AffiliateWithdrawalRecordType = rawType === "alipay_withdraw" || rawType === "balance_transfer" || rawType === "offline_withdraw"
      ? rawType
      : rawChannel === "balance"
        ? "balance_transfer"
        : rawChannel === "offline"
          ? "offline_withdraw"
          : "alipay_withdraw";
    const channel: AffiliateWithdrawalChannel = rawChannel === "alipay" || rawChannel === "balance" || rawChannel === "offline"
      ? rawChannel
      : recordType === "balance_transfer"
        ? "balance"
        : recordType === "offline_withdraw"
          ? "offline"
          : "alipay";
    const rawStatus = asString(item.status).trim().toLowerCase();
    const status: AffiliateWithdrawalStatus = rawStatus === "pending" || rawStatus === "paid" || rawStatus === "rejected" || rawStatus === "completed"
      ? rawStatus
      : recordType === "alipay_withdraw"
        ? "pending"
        : "completed";
    return {
      id: asNumber(item.id, 0),
      recordType,
      channel,
      amount: asNumber(item.amount, 0),
      alipayAccount: asString(item.alipay_account ?? item.alipayAccount),
      alipayRealName: asString(item.alipay_real_name ?? item.alipayRealName),
      status,
      adminNote: asString(item.admin_note ?? item.adminNote),
      processedAt: toOptionalTimestampMs(item.processed_at ?? item.processedAt) ?? null,
      createdAt: toOptionalTimestampMs(item.created_at ?? item.createdAt) ?? Date.now(),
    };
  }

  async getAffiliateOverview(options?: RequestOptions): Promise<AffiliateOverview> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user/aff", {
      method: "GET",
      authenticated: true,
      signal: options?.signal,
    });
    const rawInvitees = Array.isArray(raw.invitees) ? raw.invitees : [];
    const rawInviterId = raw.inviter_id ?? raw.inviterId;
    return {
      userId: asNumber(raw.user_id ?? raw.userId, 0),
      affCode: asString(raw.aff_code ?? raw.affCode),
      inviterId: typeof rawInviterId === "number" && Number.isFinite(rawInviterId) ? rawInviterId : null,
      affCount: asNumber(raw.aff_count ?? raw.affCount, rawInvitees.length),
      affQuota: asNumber(raw.aff_quota ?? raw.affQuota, 0),
      affFrozenQuota: asNumber(raw.aff_frozen_quota ?? raw.affFrozenQuota, 0),
      affHistoryQuota: asNumber(raw.aff_history_quota ?? raw.affHistoryQuota, 0),
      effectiveRebateRatePercent: asNumber(raw.effective_rebate_rate_percent ?? raw.effectiveRebateRatePercent, 0),
      enabled: asBoolean(raw.enabled, true),
      freezeHours: asNumber(raw.freeze_hours ?? raw.freezeHours, 0),
      alipayMinWithdrawAmount: asNumber(raw.alipay_min_withdraw_amount ?? raw.alipayMinWithdrawAmount, 100),
      pendingWithdrawQuota: asNumber(raw.pending_withdraw_quota ?? raw.pendingWithdrawQuota, 0),
      invitees: rawInvitees.map(entry => this.normalizeAffiliateInvitee(entry)),
    };
  }

  async getAffiliateRebates(params: { page?: number; pageSize?: number }, options?: RequestOptions): Promise<AffiliateRebatesPage> {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user/aff/rebates", {
      method: "GET",
      authenticated: true,
      query: { page, page_size: pageSize },
      signal: options?.signal,
    });
    const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : [];
    const items = rawItems.map(entry => this.normalizeAffiliateRebate(entry));
    return {
      items,
      total: asNumber(raw.total, items.length),
      page: asNumber(raw.page, page),
      pageSize: asNumber(raw.page_size ?? raw.pageSize, pageSize),
    };
  }

  async getAffiliateWithdrawals(params: { page?: number; pageSize?: number }, options?: RequestOptions): Promise<AffiliateWithdrawalsPage> {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user/aff/withdrawals", {
      method: "GET",
      authenticated: true,
      query: { page, page_size: pageSize },
      signal: options?.signal,
    });
    const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.list) ? raw.list : [];
    const items = rawItems.map(entry => this.normalizeAffiliateWithdrawal(entry));
    return {
      items,
      total: asNumber(raw.total, items.length),
      page: asNumber(raw.page, page),
      pageSize: asNumber(raw.page_size ?? raw.pageSize, pageSize),
    };
  }

  async transferAffiliateQuota(params: { amount?: number }, options?: RequestOptions): Promise<AffiliateTransferResult> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user/aff/transfer", {
      method: "POST",
      authenticated: true,
      body: params.amount !== undefined ? { amount: params.amount } : {},
      signal: options?.signal,
    });
    this.invalidateSessionCache();
    return {
      transferredQuota: asNumber(raw.transferred_quota ?? raw.transferredQuota, 0),
      balance: asNumber(raw.balance, 0),
      remainingQuota: asNumber(raw.remaining_quota ?? raw.remainingQuota, 0),
    };
  }

  async createAffiliateWithdrawRequest(params: AffiliateWithdrawRequestParams, options?: RequestOptions): Promise<AffiliateWithdrawRequestResult> {
    const raw = await fetchCloudJson<RawRecord>("/api/v1/user/aff/withdraw-requests", {
      method: "POST",
      authenticated: true,
      body: {
        amount: params.amount,
        alipay_account: params.alipayAccount.trim(),
        alipay_real_name: params.alipayRealName.trim(),
      },
      signal: options?.signal,
    });
    const rawRequest = raw.request && typeof raw.request === "object" && !Array.isArray(raw.request)
      ? raw.request
      : raw;
    return {
      request: this.normalizeAffiliateWithdrawal(rawRequest),
      remainingQuota: asNumber(raw.remaining_quota ?? raw.remainingQuota, 0),
      pendingWithdrawQuota: asNumber(raw.pending_withdraw_quota ?? raw.pendingWithdrawQuota, 0),
    };
  }
}
