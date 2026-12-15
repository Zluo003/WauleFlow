<template>
  <main class="hello">
    <div class="pageLanguage"><languageSelect popover /></div>
    <section class="welcomePanel" aria-labelledby="welcomeTitle">
      <div class="welcomeContent">
        <h1 id="welcomeTitle">欢迎使用 WauleFlow</h1>
        <p class="description">请登录您的 WauleFlow 账号，登录后即可直接使用统一云端模型、团队协作与多设备同步。</p>
        <accountPanel v-if="!isLoggedIn" class="accountContent" @loggedIn="startWithAccount" />
        <el-button v-else class="startButton" type="primary" :loading="saving" @click="completeSetup">进入工作台</el-button>
      </div>

      <footer class="pageFooter">
        <p>© {{ new Date().getFullYear() }} WauleFlow · 保留所有权利。</p>
      </footer>
    </section>
    <div class="artPanel" aria-hidden="true">
      <bg class="artBg" />
      <div class="artBrand">
        <span class="artLogo" v-html="logoSvg" />
        <span class="artName">WauleFlow</span>
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
import { defineAsyncComponent, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { isLoggedIn } from "@/stores/accountSession";
import { useHelloStore } from "@/stores/hello";
import logoSvg from "@wauleflow/assets/logo.svg?raw";
import bg from "./bg.vue";
import languageSelect from "@/components/languageSelect.vue";

const accountPanel = defineAsyncComponent(() => import("@/components/settings/panels/account/index.vue"));
const saving = ref(false);
const router = useRouter();
const hello = useHelloStore();

function startWithAccount() {
  void completeSetup();
}

async function completeSetup() {
  if (saving.value || !isLoggedIn.value) return;
  saving.value = true;
  try {
    await hello.complete();
    await router.replace("/home");
  } catch {
    ElMessage.error("保存引导状态失败，请重试");
  } finally {
    saving.value = false;
  }
}
</script>

<style lang="scss" scoped>
.hello {
  display: grid;
  grid-template-columns: 1fr 1fr;
  min-height: 100svh;
  padding: 8px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font-family: var(--el-font-family);

  .pageLanguage {
    position: fixed;
    top: 16px;
    inset-inline-end: calc(50% + 8px);
    z-index: 2;
    max-width: calc(50% - 24px);
  }

  .welcomePanel {
    display: grid;
    grid-template-rows: 1fr auto;
    gap: 32px;
    min-width: 0;
    min-height: 544px;
    padding: 48px clamp(24px, 4.4vw, 64px);

    .welcomeContent {
      grid-row: 1;
      align-self: center;
      justify-self: center;
      width: 100%;
      max-width: 420px;

      h1 {
        margin: 0 0 12px;
        font-size: clamp(28px, 3vw, 36px);
        font-weight: 650;
        line-height: 1.35;
        letter-spacing: -0.6px;
        text-align: center;
      }

      .description {
        margin: 0 0 24px;
        color: var(--el-text-color-secondary);
        font-size: 14px;
        line-height: 1.8;
        text-align: center;
      }

      .accountContent {
        padding: 0;

        :deep(.authHeader) {
          display: block;

          .authLogo, .authInfo {
            display: none;
          }

          .authTabs {
            width: 100%;
          }
        }
      }

      .startButton {
        width: 100%;
        min-height: 42px;
      }
    }

    .pageFooter {
      grid-row: 2;
      align-self: end;
      color: var(--el-text-color-secondary);
      font-size: 12px;
      text-align: center;

      p {
        margin: 0;
      }
    }
  }

  .artPanel {
    position: relative;
    overflow: hidden;
    border-radius: calc(var(--ui-radius-large) * 1.5);
    background: #f3f4f6;

    .dark & { background: #0a0b0e; }

    .artBg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }

    .artBrand {
      position: absolute;
      inset-inline-start: 36px;
      bottom: 36px;
      z-index: 1;
      display: flex;
      align-items: center;
      gap: 12px;
      color: #0f1115;

      .dark & { color: #ffffff; }

      .artLogo {
        display: inline-flex;
        width: 34px;
        height: 34px;

        :deep(svg) {
          width: 100%;
          height: 100%;

          .dark & { filter: invert(1); }
        }
      }

      .artName {
        font-size: 24px;
        font-weight: 650;
        letter-spacing: -0.4px;
      }
    }
  }

  @media (max-width: 900px) {
    grid-template-columns: 1fr;

    .pageLanguage {
      inset-inline-end: 16px;
      max-width: calc(100% - 32px);
    }

    .artPanel {
      display: none;
    }
  }
}
</style>
