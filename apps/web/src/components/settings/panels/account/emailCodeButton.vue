<template>
  <el-popover
    v-if="useTencentCaptcha"
    :visible="popupVisible"
    trigger="click"
    placement="top"
    :width="300"
    :popperStyle="{ padding: 0 }"
    @update:visible="value => value ? handleClick() : closeCaptcha()">
    <div ref="codeBoxRef" class="captchaContainer" @keydown.esc="closeCaptcha" />
    <template #reference>
      <el-button
        class="emailCodeButton"
        :disabled="buttonDisabled"
        :loading="loading || sending"
        @keydown.esc="closeCaptcha">
        {{ buttonText }}
      </el-button>
    </template>
  </el-popover>
  <template v-else>
    <el-button
      class="emailCodeButton"
      :disabled="buttonDisabled"
      :loading="loading || sending"
      @click="handleClick">
      {{ buttonText }}
    </el-button>
    <el-dialog
      v-model="bridgeVisible"
      title="安全验证"
      width="min(420px, calc(100vw - 32px))"
      alignCenter
      appendToBody
      destroyOnClose
      @closed="closeBridge">
      <div class="captchaBridgeBody">
        <div v-if="useAliyunCaptcha" ref="aliyunBoxRef" class="aliyunCaptchaBox" />
        <iframe
          v-else-if="bridgeFrameUrl"
          class="captchaBridgeFrame"
          :src="bridgeFrameUrl"
          title="安全验证"
          sandbox="allow-scripts allow-same-origin allow-forms" />
      </div>
    </el-dialog>
  </template>
</template>

<script lang="ts">
type TencentResult = { ret: number; ticket?: string; randstr?: string };
type TencentInstance = { show(): void; destroy(): void };
type TencentConstructor = new (
  element: HTMLElement,
  appId: string,
  callback: (result: TencentResult) => void,
  options: { needFeedBack: boolean; type: string; sdkOpts: { width: number; height: number } },
) => TencentInstance;

let tencentLoading: Promise<TencentConstructor> | undefined;

function loadTencentCaptcha() {
  const captchaWindow = window as Window & { TencentCaptcha?: TencentConstructor };
  if (captchaWindow.TencentCaptcha) return Promise.resolve(captchaWindow.TencentCaptcha);
  if (tencentLoading) return tencentLoading;
  tencentLoading = new Promise<TencentConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = window.setTimeout(() => finish(), 20000);
    function finish() {
      window.clearTimeout(timeout);
      script.onload = null;
      script.onerror = null;
      if (captchaWindow.TencentCaptcha) resolve(captchaWindow.TencentCaptcha);
      else {
        script.remove();
        tencentLoading = undefined;
        reject(new Error("人机验证码加载失败，请重试"));
      }
    }
    script.src = "https://turing.captcha.qcloud.com/TCaptcha.js";
    script.async = true;
    script.onload = finish;
    script.onerror = finish;
    document.head.append(script);
  });
  return tencentLoading;
}

type AliyunCaptchaInit = (options: {
  SceneId: string;
  prefix: string;
  mode: "embed" | "popup";
  element: HTMLElement;
  captchaVerifyCallback: (param: string) => Promise<{ captchaResult: boolean; bizResult?: boolean }>;
  onBizResultCallback?: () => void;
}) => void;

let aliyunLoading: Promise<AliyunCaptchaInit> | undefined;

function loadAliyunCaptcha() {
  const captchaWindow = window as Window & { initAliyunCaptcha?: AliyunCaptchaInit };
  if (captchaWindow.initAliyunCaptcha) return Promise.resolve(captchaWindow.initAliyunCaptcha);
  if (aliyunLoading) return aliyunLoading;
  aliyunLoading = new Promise<AliyunCaptchaInit>((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = window.setTimeout(() => finish(), 20000);
    function finish() {
      window.clearTimeout(timeout);
      script.onload = null;
      script.onerror = null;
      if (captchaWindow.initAliyunCaptcha) resolve(captchaWindow.initAliyunCaptcha);
      else {
        script.remove();
        aliyunLoading = undefined;
        reject(new Error("人机验证码加载失败，请重试"));
      }
    }
    script.src = "https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js";
    script.async = true;
    script.onload = finish;
    script.onerror = finish;
    document.head.append(script);
  });
  return aliyunLoading;
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { t, translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import type { PublicAuthSettings } from "@/stores/accountSession";

const props = withDefaults(defineProps<{
  email: string;
  scene?: "register" | "reset_password";
  publicSettings?: PublicAuthSettings;
  disabled?: boolean;
  visible?: boolean;
}>(), { scene: "register" });

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const codeBoxRef = ref<HTMLElement>();
const aliyunBoxRef = ref<HTMLElement>();
const popupVisible = ref(false);
const bridgeVisible = ref(false);
const loading = ref(false);
const sending = ref(false);
const retryAt = ref(0);
const now = ref(Date.now());
const countdown = computed(() => Math.max(0, Math.ceil((retryAt.value - now.value) / 1000)));
const validEmail = computed(() => emailPattern.test(props.email.trim()));
const buttonDisabled = computed(() => props.disabled || props.visible === false || !validEmail.value || countdown.value > 0 || sending.value);
const buttonText = computed(() => countdown.value > 0 ? t`${countdown.value}s 后重试` : translate("获取验证码"));

const useTencentCaptcha = computed(() => props.publicSettings?.tencentCaptchaEnabled === true && !!props.publicSettings.tencentCaptchaAppId?.trim());
const useAliyunCaptcha = computed(() => props.publicSettings?.aliyunCaptchaEnabled === true
  && !!props.publicSettings.aliyunCaptchaPrefix?.trim() && !!props.publicSettings.aliyunCaptchaSceneId?.trim());
const bridgeFrameUrl = computed(() => {
  if (useTencentCaptcha.value || useAliyunCaptcha.value) return "";
  if (props.publicSettings?.turnstileEnabled && props.publicSettings.apiBaseUrl?.trim()) {
    const base = props.publicSettings.apiBaseUrl.trim().replace(/\/+$/, "");
    return `${base}/app/captcha`;
  }
  return "";
});

const storageKey = "wauleflowEmailCodeRetry";
let tencentCaptcha: TencentInstance | undefined;
let controller: AbortController | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

function updateCountdown() {
  now.value = Date.now();
  if (countdown.value === 0 && timer) {
    clearInterval(timer);
    timer = undefined;
  }
  if (countdown.value > 0 && !timer) timer = setInterval(updateCountdown, 1000);
}

function closeCaptcha() {
  controller?.abort();
  controller = undefined;
  const current = tencentCaptcha;
  tencentCaptcha = undefined;
  current?.destroy();
  popupVisible.value = false;
  loading.value = false;
  sending.value = false;
}

function closeBridge() {
  bridgeVisible.value = false;
  loading.value = false;
  if (aliyunBoxRef.value) aliyunBoxRef.value.innerHTML = "";
}

async function sendEmailCode(extraPayload?: Record<string, unknown>, activeSignal?: AbortSignal) {
  const email = props.email.trim();
  const request = activeSignal ? undefined : new AbortController();
  if (request) controller = request;
  const signal = activeSignal ?? request!.signal;
  sending.value = true;
  try {
    const result = await http<{ retryAt?: number; countdown?: number } | number | null>({
      method: "POST",
      url: "/api/channel/user/sendEmailCode",
      signal,
      data: {
        email,
        scene: props.scene,
        ...(extraPayload ?? {}),
      },
    });
    if (signal.aborted) return false;
    const nextRetryAt = typeof result === "number" && result > Date.now()
      ? result
      : typeof result === "object" && result && typeof result.retryAt === "number" && result.retryAt > Date.now()
        ? result.retryAt
        : Date.now() + ((typeof result === "object" && result && typeof result.countdown === "number" ? result.countdown : 60) * 1000);
    retryAt.value = nextRetryAt;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ email, scene: props.scene, retryAt: nextRetryAt }));
    } catch { /* ACT: 浏览器禁用存储时仅保留当前页面倒计时。 */ }
    updateCountdown();
    ElMessage.success(translate("验证码已发送至邮箱，请注意查收"));
    return true;
  } catch (error) {
    if (!signal.aborted) ElMessage.error(error instanceof Error ? error.message : translate("发送邮箱验证码失败"));
    return false;
  } finally {
    if (!activeSignal && controller === request) controller = undefined;
    sending.value = false;
  }
}

async function openTencentCaptcha() {
  const appId = props.publicSettings?.tencentCaptchaAppId?.trim();
  if (!appId) return;
  const email = props.email.trim();
  const scene = props.scene;
  const request = new AbortController();
  controller = request;
  loading.value = true;
  popupVisible.value = true;
  try {
    const captchaConstructor = await loadTencentCaptcha();
    await nextTick();
    if (request.signal.aborted || !codeBoxRef.value) return;
    let submitted = false;
    tencentCaptcha = new captchaConstructor(codeBoxRef.value, appId, async result => {
      if (submitted || request.signal.aborted || props.email.trim() !== email || props.scene !== scene) return;
      if (result.ret !== 0) return closeCaptcha();
      if (!result.ticket || !result.randstr) {
        closeCaptcha();
        ElMessage.error(translate("人机验证失败，请重试"));
        return;
      }
      submitted = true;
      await sendEmailCode({ tencentCaptchaTicket: result.ticket, tencentCaptchaRandstr: result.randstr }, request.signal);
      if (controller === request) closeCaptcha();
    }, { needFeedBack: false, type: "embed", sdkOpts: { width: 100, height: 100 } });
    tencentCaptcha.show();
  } catch (error) {
    if (!request.signal.aborted) {
      closeCaptcha();
      ElMessage.error(error instanceof Error ? error.message : translate("人机验证码加载失败，请重试"));
    }
  } finally {
    if (controller === request) loading.value = false;
  }
}

async function openAliyunCaptcha() {
  const prefix = props.publicSettings?.aliyunCaptchaPrefix?.trim();
  const sceneId = props.publicSettings?.aliyunCaptchaSceneId?.trim();
  if (!prefix || !sceneId) return;
  loading.value = true;
  bridgeVisible.value = true;
  try {
    const initAliyun = await loadAliyunCaptcha();
    await nextTick();
    if (!aliyunBoxRef.value) return;
    aliyunBoxRef.value.innerHTML = "";
    initAliyun({
      SceneId: sceneId,
      prefix,
      mode: "embed",
      element: aliyunBoxRef.value,
      captchaVerifyCallback: async (captchaVerifyParam: string) => {
        const ok = await sendEmailCode({ turnstileToken: captchaVerifyParam });
        if (ok) closeBridge();
        return { captchaResult: ok, bizResult: ok };
      },
    });
  } catch (error) {
    closeBridge();
    ElMessage.error(error instanceof Error ? error.message : translate("人机验证码加载失败，请重试"));
  } finally {
    loading.value = false;
  }
}

function handleBridgeMessage(event: MessageEvent) {
  if (!bridgeVisible.value || !bridgeFrameUrl.value) return;
  try {
    const expectedOrigin = new URL(bridgeFrameUrl.value, window.location.origin).origin;
    if (event.origin !== expectedOrigin) return;
  } catch {
    return;
  }
  const payload = event.data as { type?: string; token?: string; ticket?: string; randstr?: string } | null;
  if (!payload || payload.type !== "newyingzo:captcha") return;
  closeBridge();
  void sendEmailCode({
    ...(payload.token ? { turnstileToken: payload.token } : {}),
    ...(payload.ticket && payload.randstr ? { tencentCaptchaTicket: payload.ticket, tencentCaptchaRandstr: payload.randstr } : {}),
  });
}

function handleClick() {
  if (buttonDisabled.value || loading.value || sending.value) return;
  if (useTencentCaptcha.value) {
    if (!popupVisible.value) void openTencentCaptcha();
    return;
  }
  if (useAliyunCaptcha.value) {
    void openAliyunCaptcha();
    return;
  }
  if (bridgeFrameUrl.value) {
    bridgeVisible.value = true;
    return;
  }
  void sendEmailCode();
}

watch([() => props.email.trim(), () => props.scene], ([email, scene]) => {
  closeCaptcha();
  closeBridge();
  retryAt.value = 0;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (saved?.email === email && saved?.scene === scene && typeof saved.retryAt === "number" && Number.isFinite(saved.retryAt)) {
      retryAt.value = saved.retryAt;
    }
  } catch { /* 无可恢复倒计时 */ }
  updateCountdown();
}, { immediate: true });

watch(() => props.visible, visible => {
  if (visible === false) {
    closeCaptcha();
    closeBridge();
  }
});

window.addEventListener("message", handleBridgeMessage);
onBeforeUnmount(() => {
  closeCaptcha();
  closeBridge();
  clearInterval(timer);
  window.removeEventListener("message", handleBridgeMessage);
});
</script>

<style lang="scss" scoped>
.emailCodeButton {
  width: 100%;
  margin: 0;
}

.captchaContainer {
  min-width: 300px;
  min-height: 220px;
}

.captchaBridgeBody {
  display: flex;
  justify-content: center;
  min-height: 240px;

  .aliyunCaptchaBox {
    width: 100%;
  }

  .captchaBridgeFrame {
    width: 100%;
    height: 320px;
    border: 0;
    border-radius: var(--ui-radius);
  }
}
</style>
