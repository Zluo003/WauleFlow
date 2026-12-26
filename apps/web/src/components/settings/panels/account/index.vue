<template>
  <div class="accountPanel">
    <div v-if="isLoggedIn" class="overview" :aria-busy="overviewLoading">
      <section class="profileCard" aria-label="当前账户">
        <button
          type="button"
          class="avatarTrigger"
          :class="{ busy: avatarSaving }"
          :disabled="avatarSaving"
          title="点击更换头像"
          aria-label="更换头像"
          @click="avatarInput?.click()">
          <userAvatar
            :avatarUrl="accountSession.avatarUrl"
            :name="accountSession.username"
            :email="accountSession.email"
            :size="48"
            clickable />
          <span class="avatarOverlay" aria-hidden="true">
            <icon-camera :size="16" />
          </span>
        </button>
        <input
          ref="avatarInput"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          aria-label="上传头像图片"
          @change="handleAvatarSelected" />
        <div class="profileInfo">
          <div v-if="editingNickname" class="nicknameEditor">
            <el-input
              ref="nicknameInput"
              v-model="nicknameDraft"
              class="nicknameInput"
              size="small"
              :maxlength="32"
              :disabled="nicknameSaving"
              placeholder="输入昵称（仅用于显示，不可用于登录）"
              aria-label="用户昵称"
              @keydown.enter.prevent="saveNickname"
              @keydown.esc.prevent="cancelEditNickname" />
            <el-button type="primary" size="small" :loading="nicknameSaving" @click="saveNickname">保存</el-button>
            <el-button size="small" :disabled="nicknameSaving" @click="cancelEditNickname">取消</el-button>
          </div>
          <div v-else class="profileHeading">
            <h3>{{ displayAccountName || "WauleFlow 账号" }}</h3>
            <el-button
              class="editNicknameButton"
              text
              size="small"
              :icon="IconPencil"
              title="修改昵称（仅用于显示，不可用于登录）"
              aria-label="修改昵称"
              @click="startEditNickname" />
            <el-tag size="small" :type="roleTagType" effect="light">{{ roleLabel }}</el-tag>
          </div>
          <p v-if="accountSession.email">{{ accountSession.email }}</p>
        </div>
        <div class="profileActions">
          <el-button text :icon="IconRefresh" :loading="overviewLoading" :disabled="loggingOut" @click="refreshAccount">刷新</el-button>
          <el-button text type="danger" :icon="IconLogout" :loading="loggingOut" @click="logout">退出登录</el-button>
        </div>
      </section>

      <div class="accountTabs">
        <el-segmented v-model="accountTab" class="tabSwitch" :options="accountOptions" aria-label="账号页面" />

        <div v-show="accountTab === 'overview'" class="overviewContent">
          <el-alert v-if="overviewError" :title="overviewError" type="error" :closable="false" showIcon />

          <teamInvitationsBanner v-if="isPersonalAccount" ref="invitationsRef" :visible="visible !== false && accountTab === 'overview'" @updated="refreshAccount" />

          <teamMemberCard v-if="isTeamMember" @left="handleTeamStateChanged" />

          <div v-else class="summaryGrid">
            <section class="summaryCard" :aria-label="isTeamOwner ? '团队总池余额' : '可用余额'">
              <div class="summaryLabel">
                <span>{{ isTeamOwner ? "团队总池可用余额" : "账户可用余额" }}</span>
                <icon-wallet :size="20" aria-hidden="true" />
              </div>
              <strong>{{ formatMoney(effectiveBalance) }}</strong>
              <div class="summaryActions">
                <el-button v-if="rechargeAllowed" class="rechargeButton" type="primary" :icon="IconCreditCard" @click="accountTab = 'wallet'">
                  {{ isTeamOwner ? "总池充值" : "充值" }}
                </el-button>
                <el-button v-if="isTeamOwner" plain :icon="IconUsersGroup" @click="accountTab = 'team'">团队管理</el-button>
              </div>
            </section>
            <section class="summaryCard" aria-label="在途任务冻结">
              <div class="summaryLabel"><span>在途任务冻结</span><icon-clock :size="20" aria-hidden="true" /></div>
              <strong :class="{ warningAmount: effectiveFrozenBalance > 0 }">{{ formatMoney(effectiveFrozenBalance) }}</strong>
            </section>
            <section class="summaryCard" aria-label="累计消费金额">
              <div class="summaryLabel"><span>累计消费金额</span><icon-chart-bar :size="20" aria-hidden="true" /></div>
              <strong>{{ formatUsageAmount(previewData?.totalConsumption) }}</strong>
            </section>
          </div>

          <section v-if="isPersonalAccount" class="teamApplicationCard" aria-label="团队主账号申请">
            <div class="applicationHeader">
              <div class="applicationTitle">
                <icon-users-group :size="18" aria-hidden="true" />
                <h4>团队协作与主从额度</h4>
              </div>
              <el-tag v-if="applicationStatus === 'pending'" size="small" type="warning">审核中</el-tag>
              <el-tag v-else-if="applicationStatus === 'rejected'" size="small" type="danger">已驳回</el-tag>
            </div>
            <p v-if="applicationStatus === 'pending'" class="applicationDesc">
              您申请创建团队「{{ teamApplication?.teamName }}」正在等待管理员审核，审核通过后将自动开通团队主账号权限。
            </p>
            <template v-else-if="applicationStatus === 'rejected'">
              <p class="applicationDesc">
                您此前提交的「{{ teamApplication?.teamName }}」申请未通过审核{{ teamApplication?.rejectReason ? `：${teamApplication.rejectReason}` : "" }}。
              </p>
              <div>
                <el-button type="primary" plain size="small" @click="applyDialogVisible = true">修改并重新申请</el-button>
              </div>
            </template>
            <template v-else>
              <p class="applicationDesc">
                需要为工作室或项目组成员统一管理 AI 额度与账单？可申请升级为团队主账号，或等待团队主账号通过邮箱邀请您加入。
              </p>
              <div>
                <el-button type="primary" plain size="small" :icon="IconUsersGroup" @click="applyDialogVisible = true">
                  申请成为团队主账号
                </el-button>
              </div>
            </template>
          </section>

          <section class="usageCard" aria-labelledby="usageTitle">
            <h3 id="usageTitle">用量概览（今日）</h3>
            <dl class="usageMetrics">
              <div>
                <dt>API 请求次数</dt>
                <dd>{{ usageStatistics?.summary.totalRequests ?? "0" }}</dd>
              </div>
              <div>
                <dt>消费金额</dt>
                <dd>{{ formatUsageAmount(usageStatistics?.summary.totalAmount) }}</dd>
              </div>
            </dl>
            <div class="chartHeader">
              <span>消费金额（CNY）</span>
            </div>
            <accountChart
              kind="bar"
              :dates="usageStatistics?.dates ?? []"
              :series="usageStatistics?.series ?? []"
              label="按模型统计消费金额"
              :loading="usageLoading" />
          </section>

          <section class="trendCard" aria-labelledby="trendTitle">
            <h3 id="trendTitle">余额消耗趋势（最近 14 天）</h3>
            <accountChart kind="line" :dates="trendData.dates" :series="trendData.series" label="最近 14 天的余额消耗趋势" :loading="previewLoading" />
          </section>
        </div>

        <wallet
          v-if="rechargeAllowed"
          ref="walletPanel"
          v-show="accountTab === 'wallet'"
          v-model:loading="walletLoading"
          :visible="visible !== false && accountTab === 'wallet'"
          :balance="effectiveBalance"
          @balanceChanged="refreshAccount" />

        <teamOverview
          v-if="isTeamOwner"
          ref="teamPanel"
          v-show="accountTab === 'team'"
          v-model:loading="teamLoading"
          :visible="visible !== false && accountTab === 'team'"
          @goRecharge="accountTab = 'wallet'"
          @balanceChanged="refreshAccount" />

        <taskRecords
          ref="records"
          v-show="accountTab === 'taskRecords'"
          v-model:loading="recordsLoading"
          :visible="visible !== false && accountTab === 'taskRecords'" />

        <modelCatalog
          ref="catalog"
          v-show="accountTab === 'models'"
          v-model:loading="modelsLoading"
          :visible="visible !== false && accountTab === 'models'" />

        <apiKeysPanel
          v-if="hasClientApiKeys"
          ref="apiKeysRef"
          v-show="accountTab === 'apiKeys'"
          v-model:loading="apiKeysLoading"
          :visible="visible !== false && accountTab === 'apiKeys'"
          :initialData="clientApiKeysPayload"
          @updated="handleClientApiKeysUpdated"
          @goRecharge="accountTab = 'wallet'" />
      </div>

      <teamApplyDialog
        v-model="applyDialogVisible"
        :initialTeamName="teamApplication?.teamName"
        :initialReason="teamApplication?.reason"
        @submitted="refreshAccount" />
    </div>

    <section v-else class="authSection" aria-label="登录与注册">
      <div class="authContent">
        <header class="authHeader">
          <div class="authLogo"><img :src="logoUrl" alt="WauleFlow" /></div>
          <div class="authInfo">
            <h3>WauleFlow</h3>
            <p>登录后直接使用云端模型与团队协作</p>
          </div>
          <el-segmented
            v-if="registrationAllowed"
            v-model="authTab"
            class="authTabs"
            :options="authOptions"
            :disabled="submitting || !!pending2faToken"
            block
            aria-label="登录或注册" />
        </header>

        <el-form v-if="pending2faToken" class="authForm" labelPosition="top" :disabled="submitting" @submit.prevent="submitTwoFactor">
          <el-alert title="该账号已启用两步验证，请输入身份验证器中的动态验证码。" type="info" :closable="false" showIcon />
          <el-form-item label="6 位动态验证码">
            <el-input v-model="totpCode" autocomplete="one-time-code" placeholder="请输入 6 位验证码" :maxlength="8" />
          </el-form-item>
          <div class="authActions">
            <el-button link :disabled="submitting" @click="cancelTwoFactor">返回密码登录</el-button>
            <el-button class="submitButton" type="primary" nativeType="submit" :loading="submitting" :disabled="!totpCode.trim()">
              验证并登录
            </el-button>
          </div>
        </el-form>

        <el-form v-else-if="authTab === 'login'" class="authForm" labelPosition="top" :disabled="submitting" @submit.prevent="submitLogin">
          <el-form-item label="邮箱">
            <el-input v-model="loginForm.email" type="email" autocomplete="email" placeholder="请输入注册邮箱" />
          </el-form-item>
          <el-form-item label="密码">
            <el-input v-model="loginForm.password" type="password" autocomplete="current-password" showPassword placeholder="请输入密码" />
          </el-form-item>
          <div class="authActions">
            <el-button link type="primary" @click="forgotPasswordVisible = true">忘记密码</el-button>
            <el-button class="submitButton" type="primary" nativeType="submit" :loading="submitting" :disabled="!loginReady">登录</el-button>
          </div>
        </el-form>

        <el-form v-else class="authForm" labelPosition="top" :disabled="submitting" @submit.prevent="submitRegister">
          <el-form-item label="邮箱" :error="registerForm.email.trim() && !emailPattern.test(registerForm.email.trim()) ? '请输入有效的邮箱地址' : ''">
            <el-input v-model="registerForm.email" type="email" autocomplete="email" placeholder="请输入常用邮箱" />
          </el-form-item>
          <el-form-item label="邮箱验证码">
            <div class="verificationRow">
              <el-input v-model="registerForm.verifyCode" autocomplete="one-time-code" placeholder="请输入邮箱验证码" aria-label="邮箱验证码" />
              <emailCodeButton
                :email="registerForm.email"
                scene="register"
                :publicSettings="publicSettings"
                :disabled="submitting"
                :visible="visible" />
            </div>
          </el-form-item>
          <el-form-item label="昵称（选填）">
            <el-input v-model="registerForm.username" autocomplete="nickname" placeholder="请输入显示昵称" />
          </el-form-item>
          <el-form-item label="密码" :error="registerForm.password && registerForm.password.length < 6 ? '密码至少 6 位' : ''">
            <el-input v-model="registerForm.password" type="password" autocomplete="new-password" showPassword placeholder="请输入至少 6 位密码" />
          </el-form-item>
          <el-form-item label="确认密码" :error="registerForm.confirmPassword && registerForm.confirmPassword !== registerForm.password ? '两次输入的密码不一致' : ''">
            <el-input v-model="registerForm.confirmPassword" type="password" autocomplete="new-password" showPassword placeholder="请再次输入密码" />
          </el-form-item>
          <el-form-item v-if="invitationCodeRequired" label="注册邀请码">
            <el-input v-model="registerForm.invitationCode" autocomplete="off" placeholder="请输入注册邀请码" />
          </el-form-item>
          <el-form-item v-if="affiliateEnabled" label="好友邀请码（选填）">
            <el-input v-model="registerForm.affCode" autocomplete="off" placeholder="如有好友返利邀请码可填写" />
          </el-form-item>
          <el-button class="submitButton" type="primary" nativeType="submit" :loading="submitting" :disabled="!registerReady">注册并登录</el-button>
        </el-form>
      </div>
    </section>

    <forgotPasswordDialog
      v-if="!isLoggedIn"
      v-model="forgotPasswordVisible"
      :email="loginForm.email"
      :publicSettings="publicSettings"
      @reset="onPasswordReset" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, type InputInstance } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import { IconCamera, IconChartBar, IconClock, IconCreditCard, IconLogout, IconPencil, IconRefresh, IconUsersGroup, IconWallet } from "@tabler/icons-vue";
import logoUrl from "@wauleflow/assets/logo.svg";
import http from "@/lib/http";
import { formatBalanceMoney, formatUsageMoney } from "@/lib/moneyFormat";
import {
  accountSession,
  applyLoggedInSession,
  displayAccountName,
  effectiveBalance,
  effectiveFrozenBalance,
  isLoggedIn,
  isPersonalAccount,
  isTeamMember,
  isTeamOwner,
  logoutAccountSession,
  rechargeAllowed,
  refreshAccountSession,
  sessionLoading,
  updateAccountProfile,
  type AccountSessionProfile,
  type PreviewData,
  type PublicAuthSettings,
  type UsageStatistics,
} from "@/stores/accountSession";
import userAvatar from "@/components/collaboration/userAvatar.vue";
import emailCodeButton from "./emailCodeButton.vue";
import forgotPasswordDialog from "./forgotPasswordDialog.vue";
import accountChart from "./accountChart.vue";
import modelCatalog from "./modelCatalog.vue";
import apiKeysPanel, { type ClientApiKeysPayload } from "./apiKeysPanel.vue";
import taskRecords from "./taskRecords.vue";
import wallet from "./wallet.vue";
import teamInvitationsBanner from "./team/teamInvitationsBanner.vue";
import teamApplyDialog from "./team/teamApplyDialog.vue";
import teamMemberCard from "./team/teamMemberCard.vue";
import teamOverview from "./team/teamOverview.vue";

type LoginResult = {
  requires2fa?: boolean;
  tempToken?: string;
  session?: AccountSessionProfile;
} & Partial<AccountSessionProfile>;

const props = withDefaults(defineProps<{ visible?: boolean }>(), { visible: true });
const emit = defineEmits<{ loggedIn: [] }>();
const router = useRouter();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const accountTab = ref("overview");
const catalog = ref<InstanceType<typeof modelCatalog>>();
const modelsLoading = ref(false);
const apiKeysRef = ref<InstanceType<typeof apiKeysPanel>>();
const apiKeysLoading = ref(false);
const clientApiKeysPayload = ref<ClientApiKeysPayload | null>(null);
const hasClientApiKeys = computed(() => (clientApiKeysPayload.value?.enabledCount ?? 0) > 0);
const records = ref<InstanceType<typeof taskRecords>>();
const recordsLoading = ref(false);
const walletPanel = ref<InstanceType<typeof wallet>>();
const walletLoading = ref(false);
const teamPanel = ref<InstanceType<typeof teamOverview>>();
const teamLoading = ref(false);
const invitationsRef = ref<InstanceType<typeof teamInvitationsBanner>>();
const applyDialogVisible = ref(false);
const avatarInput = ref<HTMLInputElement>();
const avatarSaving = ref(false);
const editingNickname = ref(false);
const nicknameDraft = ref("");
const nicknameSaving = ref(false);
const nicknameInput = ref<InputInstance>();

const accountOptions = computed(() => {
  const options = [{ label: translate("总览"), value: "overview" }];
  if (rechargeAllowed.value) options.push({ label: translate("钱包与充值"), value: "wallet" });
  if (isTeamOwner.value) options.push({ label: translate("团队管理"), value: "team" });
  if (hasClientApiKeys.value) options.push({ label: translate("API 密钥"), value: "apiKeys" });
  options.push({ label: translate("使用记录"), value: "taskRecords" });
  options.push({ label: translate("模型列表"), value: "models" });
  return options;
});

const roleLabel = computed(() => isTeamOwner.value ? translate("团队主账号") : isTeamMember.value ? translate("团队成员") : translate("个人账号"));
const roleTagType = computed(() => isTeamOwner.value ? "success" : isTeamMember.value ? "primary" : "info");
const teamApplication = computed(() => accountSession.value.teamApplication);
const applicationStatus = computed(() => teamApplication.value?.status ?? "none");

const previewData = ref<PreviewData>();
const usageStatistics = ref<UsageStatistics>();
const previewLoading = ref(false);
const usageLoading = ref(false);
const overviewLoading = computed(() => sessionLoading.value || previewLoading.value || usageLoading.value || modelsLoading.value || apiKeysLoading.value || recordsLoading.value || walletLoading.value || teamLoading.value);
const previewError = ref("");
const usageError = ref("");
const overviewError = computed(() => [...new Set([previewError.value, usageError.value].filter(Boolean))].join("；"));
const trendData = computed(() => {
  const daily = [...(previewData.value?.daily ?? [])].sort((left, right) => left.date.localeCompare(right.date));
  return { dates: daily.map(item => item.date), series: [{ name: translate("消费金额"), data: daily.map(item => item.total) }] };
});

const publicSettings = ref<PublicAuthSettings>();
const registrationAllowed = computed(() => publicSettings.value?.registrationEnabled !== false);
const invitationCodeRequired = computed(() => publicSettings.value?.invitationCodeEnabled === true);
const affiliateEnabled = computed(() => publicSettings.value?.affiliateEnabled === true);
const authTab = ref<"login" | "register">("login");
const authOptions = [{ label: "登录", value: "login" }, { label: "注册", value: "register" }];
const loginForm = reactive({ email: "", password: "" });
const registerForm = reactive({ email: "", username: "", password: "", confirmPassword: "", verifyCode: "", invitationCode: "", affCode: "" });
const pending2faToken = ref("");
const totpCode = ref("");
const submitting = ref(false);
const loggingOut = ref(false);
const forgotPasswordVisible = ref(false);

const loginReady = computed(() => emailPattern.test(loginForm.email.trim()) && !!loginForm.password && !submitting.value);
const registerReady = computed(() => emailPattern.test(registerForm.email.trim())
  && !!registerForm.verifyCode.trim()
  && (!invitationCodeRequired.value || !!registerForm.invitationCode.trim())
  && registerForm.password.length >= 6
  && registerForm.password === registerForm.confirmPassword
  && !submitting.value);

let previewRequest: AbortController | undefined;
let usageRequest: AbortController | undefined;
let clientApiKeysRequest: AbortController | undefined;
let publicSettingsRequest: AbortController | undefined;
let authRequest: AbortController | undefined;

function formatMoney(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? formatBalanceMoney(value) : "—";
}

function formatUsageAmount(value?: number) {
  return typeof value === "number" && Number.isFinite(value) ? formatUsageMoney(value) : "—";
}

async function loadPublicSettings() {
  publicSettingsRequest?.abort();
  if (props.visible === false || isLoggedIn.value) return;
  const request = new AbortController();
  publicSettingsRequest = request;
  try {
    const result = await http<PublicAuthSettings>({
      method: "GET",
      url: "/api/channel/user/publicSettings",
      signal: request.signal,
      skipAuthGuard: true,
    });
    if (!request.signal.aborted) {
      publicSettings.value = result;
      if (result.registrationEnabled === false) authTab.value = "login";
    }
  } catch {
    // 读取公开配置失败时使用默认配置，不阻塞登录表单
  }
}

async function refreshPreview() {
  previewRequest?.abort();
  previewError.value = "";
  previewLoading.value = false;
  if (props.visible === false || !isLoggedIn.value) return;
  const request = new AbortController();
  previewRequest = request;
  previewLoading.value = true;
  try {
    const result = await http<PreviewData>({
      method: "GET",
      url: "/api/channel/account/getPreviewData",
      signal: request.signal,
    });
    if (!request.signal.aborted && isLoggedIn.value) previewData.value = result;
  } catch (error) {
    if (!request.signal.aborted) previewError.value = error instanceof Error ? error.message : translate("加载账务概览失败");
  } finally {
    if (previewRequest === request) previewLoading.value = false;
  }
}

async function refreshUsage() {
  usageRequest?.abort();
  usageError.value = "";
  usageLoading.value = false;
  if (props.visible === false || !isLoggedIn.value) return;
  const request = new AbortController();
  usageRequest = request;
  usageLoading.value = true;
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const finish = new Date(start);
  finish.setHours(23, 59, 59, 999);
  try {
    const result = await http<UsageStatistics>({
      method: "POST",
      url: "/api/channel/account/getUsageStatistics",
      signal: request.signal,
      data: { startTime: start.getTime(), finishTime: finish.getTime(), groupBy: "model" },
    });
    if (!request.signal.aborted && isLoggedIn.value) usageStatistics.value = result;
  } catch (error) {
    if (!request.signal.aborted) usageError.value = error instanceof Error ? error.message : translate("加载今日用量失败");
  } finally {
    if (usageRequest === request) usageLoading.value = false;
  }
}

function handleClientApiKeysUpdated(payload: ClientApiKeysPayload) {
  clientApiKeysPayload.value = payload;
}

async function probeClientApiKeys() {
  clientApiKeysRequest?.abort();
  if (props.visible === false || !isLoggedIn.value) return;
  const request = new AbortController();
  clientApiKeysRequest = request;
  try {
    const result = await http<ClientApiKeysPayload>({
      method: "GET",
      url: "/api/channel/account/getClientApiKeys",
      signal: request.signal,
    });
    if (!request.signal.aborted && isLoggedIn.value) {
      clientApiKeysPayload.value = result;
    }
  } catch {
    // 网关未开启或旧版网关未提供此接口时保持隐藏，不干扰账号总览
  }
}

function refreshOverview() {
  void refreshPreview();
  void refreshUsage();
  void probeClientApiKeys();
  void invitationsRef.value?.refresh();
}

function refreshAccount() {
  void refreshAccountSession();
  refreshOverview();
  if (accountTab.value === "models") void catalog.value?.refresh();
  if (accountTab.value === "apiKeys") void apiKeysRef.value?.refresh();
  if (accountTab.value === "taskRecords") void records.value?.refresh();
  if (accountTab.value === "wallet") void walletPanel.value?.refresh();
  if (accountTab.value === "team") void teamPanel.value?.refresh();
}

function handleTeamStateChanged() {
  accountTab.value = "overview";
  refreshAccount();
}

async function startEditNickname() {
  nicknameDraft.value = accountSession.value.username?.trim() || "";
  editingNickname.value = true;
  await nextTick();
  nicknameInput.value?.focus();
  nicknameInput.value?.select();
}

function cancelEditNickname() {
  editingNickname.value = false;
  nicknameDraft.value = "";
}

async function saveNickname() {
  if (nicknameSaving.value) return;
  const nextName = nicknameDraft.value.trim();
  if (nextName.length > 32) {
    ElMessage.warning(translate("昵称长度不能超过 32 个字符"));
    return;
  }
  nicknameSaving.value = true;
  try {
    await updateAccountProfile({ username: nextName });
    editingNickname.value = false;
    ElMessage.success(translate("昵称已更新"));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("更新昵称失败"));
  } finally {
    nicknameSaving.value = false;
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error(translate("读取图片失败")));
    reader.readAsDataURL(file);
  });
}

async function handleAvatarSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || avatarSaving.value) return;
  if (!file.type.startsWith("image/")) {
    ElMessage.warning(translate("请选择图片文件"));
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    ElMessage.warning(translate("头像图片不能超过 5MB"));
    return;
  }
  avatarSaving.value = true;
  try {
    const dataUrl = await readFileAsDataUrl(file);
    if (!dataUrl) throw new Error(translate("读取头像数据失败"));
    await updateAccountProfile({ avatarUrl: dataUrl });
    ElMessage.success(translate("头像已更新"));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("更新头像失败"));
  } finally {
    avatarSaving.value = false;
  }
}

async function submitLogin() {
  if (!loginReady.value || props.visible === false) return;
  const request = new AbortController();
  authRequest = request;
  submitting.value = true;
  try {
    const result = await http<LoginResult>({
      method: "POST",
      url: "/api/channel/user/login",
      signal: request.signal,
      skipAuthGuard: true,
      data: {
        email: loginForm.email.trim(),
        password: loginForm.password,
      },
    });
    if (request.signal.aborted) return;
    if (result?.requires2fa && result.tempToken) {
      pending2faToken.value = result.tempToken;
      totpCode.value = "";
      return;
    }
    await applyLoggedInSession(result?.session ?? result);
    ElMessage.success(translate("登录成功"));
    emit("loggedIn");
  } catch (error) {
    if (!request.signal.aborted) ElMessage.error(error instanceof Error ? error.message : translate("登录失败"));
  } finally {
    if (authRequest === request) submitting.value = false;
  }
}

async function submitTwoFactor() {
  if (!pending2faToken.value || !totpCode.value.trim() || submitting.value) return;
  const request = new AbortController();
  authRequest = request;
  submitting.value = true;
  try {
    const result = await http<LoginResult>({
      method: "POST",
      url: "/api/channel/user/login2fa",
      signal: request.signal,
      skipAuthGuard: true,
      data: {
        tempToken: pending2faToken.value,
        totpCode: totpCode.value.trim(),
      },
    });
    if (request.signal.aborted) return;
    pending2faToken.value = "";
    totpCode.value = "";
    await applyLoggedInSession(result?.session ?? result);
    ElMessage.success(translate("登录成功"));
    emit("loggedIn");
  } catch (error) {
    if (!request.signal.aborted) ElMessage.error(error instanceof Error ? error.message : translate("两步验证失败"));
  } finally {
    if (authRequest === request) submitting.value = false;
  }
}

function cancelTwoFactor() {
  pending2faToken.value = "";
  totpCode.value = "";
}

async function submitRegister() {
  if (!registerReady.value || props.visible === false) return;
  const request = new AbortController();
  authRequest = request;
  submitting.value = true;
  const email = registerForm.email.trim();
  const password = registerForm.password;
  try {
    const result = await http<LoginResult | null>({
      method: "POST",
      url: "/api/channel/user/register",
      signal: request.signal,
      skipAuthGuard: true,
      data: {
        email,
        password,
        verifyCode: registerForm.verifyCode.trim(),
        invitationCode: invitationCodeRequired.value ? (registerForm.invitationCode.trim() || undefined) : undefined,
        affCode: affiliateEnabled.value ? (registerForm.affCode.trim() || undefined) : undefined,
      },
    });
    if (request.signal.aborted) return;
    const session = await applyLoggedInSession(result?.session ?? result ?? undefined);
    if (session.loggedIn) {
      ElMessage.success(translate("注册并登录成功"));
      emit("loggedIn");
      return;
    }
    clearForms();
    loginForm.email = email;
    authTab.value = "login";
    ElMessage.success(translate("注册成功，请登录"));
  } catch (error) {
    if (!request.signal.aborted) ElMessage.error(error instanceof Error ? error.message : translate("注册失败"));
  } finally {
    if (authRequest === request) submitting.value = false;
  }
}

async function logout() {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await logoutAccountSession();
    ElMessage.success(translate("已退出登录"));
    if (router.currentRoute.value.path !== "/hello") {
      await router.replace("/hello");
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("退出登录失败"));
  } finally {
    loggingOut.value = false;
  }
}

function onPasswordReset(email: string) {
  clearForms();
  loginForm.email = email;
  authTab.value = "login";
}

function clearForms() {
  Object.assign(loginForm, { email: "", password: "" });
  Object.assign(registerForm, { email: "", username: "", password: "", confirmPassword: "", verifyCode: "", invitationCode: "", affCode: "" });
  pending2faToken.value = "";
  totpCode.value = "";
}

watch(accountOptions, options => {
  if (!options.some(item => item.value === accountTab.value)) {
    accountTab.value = options[0]?.value ?? "overview";
  }
}, { immediate: true });

watch([() => props.visible, isLoggedIn], ([visible, loggedIn]) => {
  if (visible === false || loggedIn) {
    forgotPasswordVisible.value = false;
    clearForms();
    authTab.value = "login";
  }
  if (visible === false) {
    authRequest?.abort();
    submitting.value = false;
    return;
  }
  if (loggedIn) {
    void refreshAccountSession();
    refreshOverview();
  } else {
    clientApiKeysPayload.value = null;
    void loadPublicSettings();
  }
}, { immediate: true });

function handleOpenAccountSettings(event: Event) {
  const detail = (event as CustomEvent<{ panel?: string }>).detail;
  if (detail?.panel === "account" && isPersonalAccount.value) {
    accountTab.value = "overview";
    void invitationsRef.value?.refresh();
  }
}

onMounted(() => window.addEventListener("wauleflow:open-settings", handleOpenAccountSettings));
onBeforeUnmount(() => {
  window.removeEventListener("wauleflow:open-settings", handleOpenAccountSettings);
  previewRequest?.abort();
  usageRequest?.abort();
  clientApiKeysRequest?.abort();
  publicSettingsRequest?.abort();
  authRequest?.abort();
});
</script>

<style lang="scss" scoped>
.accountPanel {
  display: grid;
  min-width: 0;

  .overview {
    display: grid;
    gap: 16px;
    min-width: 0;

    .profileCard {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 14px;
      padding: 16px 18px;
      border: 1px solid var(--el-border-color-light);
      border-radius: var(--ui-radius-large);
      background: var(--el-fill-color-extra-light);

      .avatarTrigger {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
        border: 0;
        border-radius: 50%;
        background: transparent;
        cursor: pointer;

        .avatarOverlay {
          position: absolute;
          inset: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border-radius: 50%;
          background: rgb(0 0 0 / 46%);
          color: #ffffff;
          opacity: 0;
          transition: opacity 0.16s ease;
        }

        &:hover .avatarOverlay,
        &:focus-visible .avatarOverlay,
        &.busy .avatarOverlay {
          opacity: 1;
        }

        &:disabled {
          cursor: wait;
        }
      }

      .profileInfo {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 4px;

        .profileHeading {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;

          h3 { margin: 0; font-size: 16px; }

          .editNicknameButton {
            padding: 2px 4px;
            color: var(--el-text-color-secondary);
          }
        }

        .nicknameEditor {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px;

          .nicknameInput {
            width: 220px;
            max-width: 100%;
          }
        }

        p {
          margin: 0;
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }
      }

      .profileActions {
        display: flex;
        align-items: center;
        gap: 4px;
      }
    }

    .accountTabs {
      display: grid;
      gap: 16px;
      min-width: 0;

      .tabSwitch {
        justify-self: start;
        max-width: 100%;
        overflow-x: auto;
      }
    }

    .overviewContent {
      display: grid;
      gap: 16px;
      min-width: 0;

      .summaryGrid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 12px;

        .summaryCard {
          display: grid;
          gap: 10px;
          align-content: start;
          padding: 18px;
          border: 1px solid var(--el-border-color-light);
          border-radius: var(--ui-radius-large);
          background: var(--el-fill-color-extra-light);

          .summaryLabel {
            display: flex;
            align-items: center;
            justify-content: space-between;
            color: var(--el-text-color-secondary);
            font-size: 13px;
          }

          strong {
            font-size: 24px;
            font-variant-numeric: tabular-nums;

            &.warningAmount {
              color: var(--el-color-warning);
            }
          }

          .summaryActions {
            display: flex;
            flex-wrap: wrap;
            gap: 8px;

            .el-button + .el-button { margin-left: 0; }
          }
        }
      }

      .teamApplicationCard {
        display: grid;
        gap: 10px;
        padding: 16px 18px;
        border: 1px solid var(--el-border-color-light);
        border-radius: var(--ui-radius-large);
        background: var(--el-fill-color-extra-light);

        .applicationHeader {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;

          .applicationTitle {
            display: flex;
            align-items: center;
            gap: 8px;

            h4 { margin: 0; font-size: 14px; }
          }
        }

        .applicationDesc {
          margin: 0;
          color: var(--el-text-color-secondary);
          font-size: 13px;
          line-height: 1.6;
        }
      }

      .usageCard, .trendCard {
        display: grid;
        gap: 12px;
        padding: 18px;
        border: 1px solid var(--el-border-color-light);
        border-radius: var(--ui-radius-large);
        background: var(--el-fill-color-extra-light);

        h3 { margin: 0; font-size: 15px; }

        .usageMetrics {
          display: flex;
          flex-wrap: wrap;
          gap: 16px 32px;
          margin: 0;

          > div {
            display: grid;
            gap: 4px;
            dt { color: var(--el-text-color-secondary); font-size: 12px; }
            dd { margin: 0; font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
          }
        }

        .chartHeader {
          color: var(--el-text-color-secondary);
          font-size: 12px;
        }
      }
    }
  }

  .authSection {
    display: flex;
    justify-content: center;
    padding: 8px 0;

    .authContent {
      display: grid;
      gap: 20px;
      width: 100%;
      max-width: 400px;

      .authHeader {
        display: grid;
        justify-items: center;
        gap: 10px;
        text-align: center;

        .authLogo {
          display: grid;
          place-items: center;
          width: 48px;
          height: 48px;
          border-radius: var(--ui-radius-large);
          background: var(--el-fill-color-light);

          img {
            width: 30px;
            height: 30px;
            .dark & { filter: invert(1); }
          }
        }

        .authInfo {
          display: grid;
          gap: 4px;
          h3 { margin: 0; font-size: 18px; }
          p { margin: 0; color: var(--el-text-color-secondary); font-size: 13px; }
        }

        .authTabs { width: 100%; }
      }

      .authForm {
        display: grid;
        gap: 12px;

        :deep(.el-form-item) {
          margin-bottom: 0;
        }

        .verificationRow {
          display: grid;
          grid-template-columns: minmax(0, 1fr) 124px;
          gap: 8px;
          width: 100%;
        }

        .authActions {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          margin-top: 4px;
        }

        .submitButton {
          width: 100%;
        }

        .authActions .submitButton {
          width: auto;
          min-width: 110px;
        }
      }
    }
  }
}
</style>
