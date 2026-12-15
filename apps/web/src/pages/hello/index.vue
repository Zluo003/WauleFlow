<template>
  <main class="hello">
    <section class="showcasePanel" aria-hidden="true">
      <bg class="showcaseBg" />

      <header class="showcaseTop">
        <div class="brandMark">
          <span class="brandLogo" v-html="logoSvg" />
          <span class="brandName">WauleFlow</span>
        </div>
        <span class="studioPill">
          <i class="pillDot" />
          STUDIO WORKSPACE
        </span>
      </header>

      <div class="showcaseCopy">
        <p class="showcaseEyebrow">CANVAS · 3D PREVIS · MULTIMODAL AGENT</p>
        <h2>从剧本、分镜到成片，<br />在同一张画布里发生。</h2>
        <div class="featureRow">
          <span>可视化节点画布</span>
          <span>3D 白模预演</span>
          <span>统一云端模型</span>
        </div>
      </div>
    </section>

    <section class="authPanel" aria-labelledby="welcomeTitle">
      <header class="authTop">
        <div class="compactBrand">
          <span class="compactLogo" v-html="logoSvg" />
          <span class="compactName">WauleFlow</span>
        </div>
        <div class="pageLanguage">
          <languageSelect popover />
        </div>
      </header>

      <div class="authContainer">
        <div class="authHeading">
          <span class="welcomeBadge">WauleFlow Account</span>
          <h1 id="welcomeTitle">欢迎使用 WauleFlow</h1>
          <p class="description">请登录您的 WauleFlow 账号，登录后即可直接使用统一云端模型、团队协作与多设备同步。</p>
        </div>

        <div class="authCard">
          <accountPanel v-if="!isLoggedIn" class="accountContent" @loggedIn="startWithAccount" />
          <el-button v-else class="startButton" type="primary" :loading="saving" @click="completeSetup">进入工作台</el-button>
        </div>
      </div>

      <footer class="pageFooter">
        <p>© {{ new Date().getFullYear() }} WauleFlow · 保留所有权利。</p>
      </footer>
    </section>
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
  grid-template-columns: minmax(0, 1.12fr) minmax(420px, 0.88fr);
  min-height: 100svh;
  padding: 12px;
  gap: 12px;
  background: var(--el-bg-color-page);
  color: var(--el-text-color-primary);
  font-family: var(--el-font-family);

  .dark & {
    background: #090b0f;
  }

  .showcasePanel {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
    min-width: 0;
    padding: 32px 36px;
    border: 1px solid rgb(15 23 42 / 8%);
    border-radius: 22px;

    .dark & {
      border-color: rgb(255 255 255 / 8%);
    }

    .showcaseBg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }

    .showcaseTop {
      position: relative;
      z-index: 1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;

      .brandMark {
        display: inline-flex;
        align-items: center;
        gap: 11px;
        color: #10141a;

        .dark & { color: #ffffff; }

        .brandLogo {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 34px;
          height: 34px;
          padding: 6px;
          border: 1px solid rgb(15 23 42 / 10%);
          border-radius: 10px;
          background: rgb(255 255 255 / 82%);

          .dark & {
            border-color: rgb(255 255 255 / 12%);
            background: rgb(255 255 255 / 6%);
          }

          :deep(svg) {
            width: 100%;
            height: 100%;

            .dark & { filter: invert(1); }
          }
        }

        .brandName {
          font-size: 18px;
          font-weight: 700;
          letter-spacing: -0.025em;
        }
      }

      .studioPill {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 5px 11px;
        border: 1px solid rgb(15 23 42 / 9%);
        border-radius: 999px;
        background: rgb(255 255 255 / 72%);
        color: rgb(15 23 42 / 64%);
        font-family: ui-monospace, "SF Mono", Menlo, monospace;
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: 0.08em;
        backdrop-filter: blur(8px);

        .dark & {
          border-color: rgb(255 255 255 / 10%);
          background: rgb(255 255 255 / 5%);
          color: rgb(255 255 255 / 66%);
        }

        .pillDot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #15a362;
        }
      }
    }

    .showcaseCopy {
      position: relative;
      z-index: 1;
      max-width: 460px;

      .showcaseEyebrow {
        margin: 0 0 10px;
        color: #15a362;
        font-family: ui-monospace, "SF Mono", Menlo, monospace;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.1em;
      }

      h2 {
        margin: 0 0 18px;
        color: #10141a;
        font-size: clamp(24px, 2.3vw, 31px);
        font-weight: 680;
        line-height: 1.32;
        letter-spacing: -0.025em;

        .dark & { color: #f6f8fa; }
      }

      .featureRow {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;

        span {
          padding: 5px 11px;
          border: 1px solid rgb(15 23 42 / 9%);
          border-radius: 999px;
          background: rgb(255 255 255 / 74%);
          color: rgb(15 23 42 / 72%);
          font-size: 12px;
          font-weight: 500;
          backdrop-filter: blur(8px);

          .dark & {
            border-color: rgb(255 255 255 / 10%);
            background: rgb(255 255 255 / 5%);
            color: rgb(255 255 255 / 72%);
          }
        }
      }
    }
  }

  .authPanel {
    display: grid;
    grid-template-rows: auto 1fr auto;
    min-width: 0;
    padding: 20px clamp(24px, 3.6vw, 52px) 24px;
    border: 1px solid rgb(15 23 42 / 6%);
    border-radius: 22px;
    background: var(--el-bg-color);

    .dark & {
      border-color: rgb(255 255 255 / 6%);
      background: #0e1116;
    }

    .authTop {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 36px;

      .compactBrand {
        display: none;
        align-items: center;
        gap: 9px;

        .compactLogo {
          display: inline-flex;
          width: 24px;
          height: 24px;

          :deep(svg) {
            width: 100%;
            height: 100%;

            .dark & { filter: invert(1); }
          }
        }

        .compactName {
          font-size: 16px;
          font-weight: 700;
          letter-spacing: -0.02em;
        }
      }

      .pageLanguage {
        margin-inline-start: auto;
      }
    }

    .authContainer {
      align-self: center;
      justify-self: center;
      width: 100%;
      max-width: 392px;
      padding: 20px 0;

      .authHeading {
        margin-bottom: 24px;

        .welcomeBadge {
          display: inline-flex;
          align-items: center;
          margin-bottom: 12px;
          padding: 4px 10px;
          border-radius: 999px;
          background: rgb(21 163 98 / 12%);
          color: #15a362;
          font-family: ui-monospace, "SF Mono", Menlo, monospace;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.04em;
        }

        h1 {
          margin: 0 0 8px;
          font-size: clamp(24px, 2.4vw, 30px);
          font-weight: 700;
          line-height: 1.28;
          letter-spacing: -0.025em;
          text-align: left;
        }

        .description {
          margin: 0;
          color: var(--el-text-color-secondary);
          font-size: 13.5px;
          line-height: 1.7;
          text-align: left;
        }
      }

      .authCard {
        padding: 22px;
        border: 1px solid var(--el-border-color-lighter);
        border-radius: 16px;
        background: var(--el-fill-color-blank);
        box-shadow: 0 12px 32px -24px rgb(15 23 42 / 18%);

        .dark & {
          border-color: rgb(255 255 255 / 8%);
          background: #141820;
          box-shadow: 0 20px 44px -26px rgb(0 0 0 / 68%);
        }

        .accountContent {
          padding: 0;

          :deep(.authSection) {
            padding: 0;
          }

          :deep(.authContent) {
            gap: 18px;
          }

          :deep(.authHeader) {
            display: block;

            .authLogo, .authInfo {
              display: none;
            }

            .authTabs {
              width: 100%;
              border-radius: 10px;
            }
          }

          :deep(.authForm) {
            gap: 14px;

            .el-form-item__label {
              margin-bottom: 6px;
              font-size: 13px;
              font-weight: 550;
            }

            .el-input__wrapper {
              min-height: 40px;
              border-radius: 10px;
            }

            .authActions {
              margin-top: 6px;

              .submitButton {
                min-width: 124px;
                min-height: 40px;
                border-radius: 10px;
                font-weight: 600;
              }
            }

            > .submitButton {
              min-height: 42px;
              border-radius: 10px;
              font-weight: 600;
            }
          }
        }

        .startButton {
          width: 100%;
          min-height: 42px;
          border-radius: 10px;
          font-weight: 600;
        }
      }
    }

    .pageFooter {
      color: var(--el-text-color-secondary);
      font-size: 12px;
      text-align: center;

      p {
        margin: 0;
      }
    }
  }

  @media (max-width: 960px) {
    grid-template-columns: 1fr;
    padding: 0;
    gap: 0;

    .showcasePanel {
      display: none;
    }

    .authPanel {
      border: 0;
      border-radius: 0;
      padding: 20px 24px 24px;

      .authTop .compactBrand {
        display: inline-flex;
      }
    }
  }
}
</style>
