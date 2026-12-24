<template>
  <section class="apiKeysPanel" aria-label="外部 Agent API 密钥" :aria-busy="loading">
    <div class="introCard">
      <div class="introHeader">
        <div class="introTitle">
          <icon-key :size="18" aria-hidden="true" />
          <h3>外部 Agent API 密钥</h3>
          <el-tag v-if="tierLabel" size="small" type="success" effect="light">{{ tierLabel }}</el-tag>
        </div>
        <el-button text :icon="IconRefresh" :loading="loading" @click="refresh">刷新</el-button>
      </div>
      <p class="introDesc">
        可直接配置到 WorkBuddy、Codex、Claude Code、Gemini CLI 等外部 Agent 工具中，配合 WauleFlow MCP 使用大模型能力。
        调用消费直接扣除当前{{ isTeamMember ? "团队分配额度" : isTeamOwner ? "团队总池余额" : "账户余额" }}，并自动沿用当前会员价格等级。
      </p>
    </div>

    <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon>
      <el-button size="small" @click="refresh">重试</el-button>
    </el-alert>

    <div v-else-if="isRechargeLocked" class="lockedCard" aria-label="需要充值解锁">
      <div class="lockedIcon" aria-hidden="true"><icon-lock :size="24" /></div>
      <div class="lockedBody">
        <h4>完成首次充值后自动解锁</h4>
        <p>{{ data?.lockedMessage || "完成首次充值后即可查看并复制 OpenAI / Gemini / Claude 外部 API 密钥。" }}</p>
        <div v-if="rechargeAllowed" class="lockedActions">
          <el-button type="primary" :icon="IconCreditCard" @click="emit('goRecharge')">前往充值</el-button>
        </div>
      </div>
    </div>

    <div v-else-if="!loading && items.length === 0" class="emptyCard">
      <p>当前未开放外部 LLM API 密钥，请联系管理员在网关开启对应分组并配置价格。</p>
    </div>

    <div v-else v-loading="loading" class="keyCardsGrid">
      <article v-for="item in items" :key="item.platform" class="keyCard" :aria-label="`${item.label} API 密钥`">
        <header class="cardHeader">
          <div class="platformHeading">
            <h4>{{ item.label }}</h4>
            <el-tag size="small" type="info" effect="plain">{{ item.groupName }}</el-tag>
          </div>
          <el-button
            size="small"
            text
            type="warning"
            :icon="IconRotateClockwise"
            :loading="resettingPlatform === item.platform"
            :disabled="!!resettingPlatform"
            @click="confirmReset(item)">
            重置密钥
          </el-button>
        </header>

        <div class="fieldGroup">
          <span class="fieldLabel">API 密钥（默认隐藏中间字符，点击右侧按钮复制完整密钥）</span>
          <div class="copyRow">
            <el-input :modelValue="item.maskedKey" dir="ltr" readonly :aria-label="`${item.label} 脱敏密钥`" />
            <el-button type="primary" :icon="IconCopy" @click="copyValue(item.key, `${item.label} API 密钥`, true)">复制密钥</el-button>
          </div>
        </div>

        <div class="fieldGroup">
          <span class="fieldLabel">接口地址（Base URL · 适用于 WorkBuddy / OpenAI 兼容客户端）</span>
          <div class="copyRow">
            <el-input :modelValue="item.baseUrl" dir="ltr" readonly :aria-label="`${item.label} OpenAI 兼容接口地址`" />
            <el-button :icon="IconCopy" @click="copyValue(item.baseUrl, `${item.label} 接口地址`)">复制地址</el-button>
          </div>
        </div>

        <div v-if="item.nativeBaseUrl && item.nativeBaseUrl !== item.baseUrl" class="fieldGroup">
          <span class="fieldLabel">{{ nativeEndpointLabel(item.platform) }}</span>
          <div class="copyRow">
            <el-input :modelValue="item.nativeBaseUrl" dir="ltr" readonly :aria-label="`${item.label} 原生接口地址`" />
            <el-button :icon="IconCopy" @click="copyValue(item.nativeBaseUrl, `${item.label} 原生接口地址`)">复制地址</el-button>
          </div>
        </div>

        <div v-if="item.availableModels.length > 0" class="modelsSection">
          <span class="fieldLabel">可用模型（点击即可复制模型 ID）</span>
          <div class="modelChips">
            <button
              v-for="modelId in item.availableModels"
              :key="modelId"
              type="button"
              class="modelChip"
              :title="`点击复制 ${modelId}`"
              @click="copyValue(modelId, `模型 ${modelId}`)">
              <span>{{ modelId }}</span>
              <icon-copy :size="12" aria-hidden="true" />
            </button>
          </div>
        </div>
      </article>
    </div>

    <el-dialog v-model="manualCopyVisible" :title="`复制 ${manualCopyTitle}`" width="min(620px, calc(100vw - 32px))" alignCenter appendToBody @opened="manualCopyInput?.select()">
      <p class="manualCopyHint">系统剪贴板不可用，请手动复制下方内容。{{ manualCopySensitive ? "密钥等同于您的账户余额凭证，请勿泄露给他人。" : "" }}</p>
      <el-input ref="manualCopyInput" :modelValue="manualCopyText" dir="ltr" readonly :aria-label="manualCopyTitle" />
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ElMessage, ElMessageBox, type InputInstance } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import { IconCopy, IconCreditCard, IconKey, IconLock, IconRefresh, IconRotateClockwise } from "@tabler/icons-vue";
import http from "@/lib/http";
import { writeClipboardText } from "@/lib/clipboard";
import { isTeamMember, isTeamOwner, rechargeAllowed } from "@/stores/accountSession";

export type ClientApiKeyPlatform = "openai" | "gemini" | "claude";

export type ClientApiKeyItem = {
  platform: ClientApiKeyPlatform;
  label: string;
  groupId: number;
  groupName: string;
  key: string;
  maskedKey: string;
  baseUrl: string;
  nativeBaseUrl: string;
  billingTier: string;
  availableModels: string[];
  createdAt?: string;
  lastUsedAt?: string | null;
};

export type ClientApiKeysPayload = {
  enabledCount: number;
  requireRecharged: boolean;
  recharged: boolean;
  lockedReason?: string;
  lockedMessage?: string;
  billingTier: string;
  items: ClientApiKeyItem[];
};

const props = withDefaults(defineProps<{
  visible?: boolean;
  initialData?: ClientApiKeysPayload | null;
}>(), {
  visible: true,
  initialData: null,
});

const emit = defineEmits<{
  "update:loading": [value: boolean];
  updated: [payload: ClientApiKeysPayload];
  goRecharge: [];
}>();

const loading = ref(false);
const errorMessage = ref("");
const data = ref<ClientApiKeysPayload | null>(props.initialData ?? null);
const resettingPlatform = ref<ClientApiKeyPlatform | "">("");
const manualCopyVisible = ref(false);
const manualCopyTitle = ref("");
const manualCopyText = ref("");
const manualCopySensitive = ref(false);
const manualCopyInput = ref<InputInstance>();

let activeRequest: AbortController | undefined;

watch(() => props.initialData, next => {
  if (next) data.value = next;
});

watch(loading, value => emit("update:loading", value));

const items = computed(() => data.value?.items ?? []);
const isRechargeLocked = computed(() => data.value?.lockedReason === "RECHARGE_REQUIRED");
const tierLabel = computed(() => {
  const tier = (data.value?.billingTier || "").toLowerCase();
  if (tier === "svip") return "SVIP 尊享价";
  if (tier === "vip") return "VIP 会员价";
  return "";
});

function nativeEndpointLabel(platform: ClientApiKeyPlatform) {
  if (platform === "gemini") return "Gemini 原生接口地址（适用于 Gemini CLI / Google SDK）";
  if (platform === "claude") return "Anthropic 原生接口地址（适用于 Claude Code）";
  return "原生接口地址";
}

async function copyValue(text: string, title: string, sensitive = false) {
  if (!text) return;
  try {
    await writeClipboardText(text);
    ElMessage.success(`${title}已复制`);
    return;
  } catch {
    // ACT: 剪贴板权限受限时保留只读弹窗供用户手动复制。
  }
  manualCopyTitle.value = title;
  manualCopyText.value = text;
  manualCopySensitive.value = sensitive;
  manualCopyVisible.value = true;
}

async function refresh() {
  activeRequest?.abort();
  const request = new AbortController();
  activeRequest = request;
  loading.value = true;
  errorMessage.value = "";
  try {
    const result = await http<ClientApiKeysPayload>({
      method: "GET",
      url: "/api/channel/account/getClientApiKeys",
      signal: request.signal,
    });
    if (!request.signal.aborted) {
      data.value = result;
      emit("updated", result);
    }
  } catch (error) {
    if (!request.signal.aborted) {
      errorMessage.value = error instanceof Error ? error.message : translate("加载 API 密钥失败");
    }
  } finally {
    if (activeRequest === request) loading.value = false;
  }
}

async function confirmReset(item: ClientApiKeyItem) {
  if (resettingPlatform.value) return;
  try {
    await ElMessageBox.confirm(
      `重置后，当前 ${item.label} 旧密钥将立即失效，已在 WorkBuddy / Codex 等工具中配置的旧密钥需同步替换。是否继续？`,
      `重置 ${item.label} API 密钥`,
      {
        type: "warning",
        confirmButtonText: "确认重置",
        cancelButtonText: "取消",
      },
    );
  } catch {
    return;
  }

  resettingPlatform.value = item.platform;
  try {
    const updatedItem = await http<ClientApiKeyItem>({
      method: "POST",
      url: "/api/channel/account/resetClientApiKey",
      data: { platform: item.platform },
    });
    if (data.value) {
      const nextItems = data.value.items.map(entry => (entry.platform === updatedItem.platform ? updatedItem : entry));
      const nextPayload: ClientApiKeysPayload = { ...data.value, items: nextItems };
      data.value = nextPayload;
      emit("updated", nextPayload);
    }
    ElMessage.success(`${item.label} API 密钥已重置`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : translate("重置 API 密钥失败"));
  } finally {
    resettingPlatform.value = "";
  }
}

watch(() => props.visible, visible => {
  if (visible) void refresh();
}, { immediate: true });

onBeforeUnmount(() => {
  activeRequest?.abort();
});

defineExpose({ refresh });
</script>

<style lang="scss" scoped>
.apiKeysPanel {
  display: grid;
  gap: 16px;
  min-width: 0;

  .introCard {
    display: grid;
    gap: 8px;
    padding: 16px 18px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-fill-color-extra-light);

    .introHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;

      .introTitle {
        display: flex;
        align-items: center;
        gap: 8px;

        h3 {
          margin: 0;
          font-size: 14px;
          font-weight: 600;
          color: var(--el-text-color-primary);
        }
      }
    }

    .introDesc {
      margin: 0;
      font-size: 12px;
      line-height: 1.65;
      color: var(--el-text-color-secondary);
    }
  }

  .lockedCard {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    padding: 20px;
    border: 1px solid var(--el-color-warning-light-5);
    border-radius: var(--ui-radius-large);
    background: var(--el-color-warning-light-9);

    .lockedIcon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 40px;
      height: 40px;
      flex-shrink: 0;
      border-radius: 10px;
      color: var(--el-color-warning);
      background: var(--el-bg-color);
    }

    .lockedBody {
      display: grid;
      gap: 6px;
      min-width: 0;

      h4 {
        margin: 0;
        font-size: 14px;
        font-weight: 600;
        color: var(--el-text-color-primary);
      }

      p {
        margin: 0;
        font-size: 12px;
        line-height: 1.6;
        color: var(--el-text-color-secondary);
      }

      .lockedActions {
        margin-top: 6px;
      }
    }
  }

  .emptyCard {
    padding: 28px 20px;
    border: 1px dashed var(--el-border-color);
    border-radius: var(--ui-radius-large);
    text-align: center;

    p {
      margin: 0;
      font-size: 13px;
      color: var(--el-text-color-secondary);
    }
  }

  .keyCardsGrid {
    display: grid;
    gap: 14px;
    min-width: 0;

    .keyCard {
      display: grid;
      gap: 14px;
      padding: 16px 18px;
      border: 1px solid var(--el-border-color-light);
      border-radius: var(--ui-radius-large);
      background: var(--el-bg-color);
      min-width: 0;

      .cardHeader {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;

        .platformHeading {
          display: flex;
          align-items: center;
          gap: 8px;

          h4 {
            margin: 0;
            font-size: 15px;
            font-weight: 600;
            color: var(--el-text-color-primary);
          }
        }
      }

      .fieldGroup {
        display: grid;
        gap: 6px;
        min-width: 0;

        .fieldLabel {
          font-size: 12px;
          color: var(--el-text-color-secondary);
        }

        .copyRow {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;

          .el-input {
            flex: 1;
            min-width: 0;
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
          }
        }
      }

      .modelsSection {
        display: grid;
        gap: 8px;

        .fieldLabel {
          font-size: 12px;
          color: var(--el-text-color-secondary);
        }

        .modelChips {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;

          .modelChip {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 4px 10px;
            border: 1px solid var(--el-border-color);
            border-radius: 999px;
            background: var(--el-fill-color-light);
            color: var(--el-text-color-regular);
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-size: 11px;
            cursor: pointer;
            transition: border-color 0.15s ease, color 0.15s ease;

            &:hover {
              border-color: var(--el-color-primary);
              color: var(--el-color-primary);
            }
          }
        }
      }
    }
  }
}

.manualCopyHint {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}
</style>
