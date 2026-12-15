<template>
  <div class="bgStage" aria-hidden="true">
    <div class="ambientGlow glowPrimary" />
    <div class="ambientGlow glowSecondary" />
    <div class="dotGrid" />
    <div class="viewfinderFrame">
      <span class="corner topLeft" />
      <span class="corner topRight" />
      <span class="corner bottomLeft" />
      <span class="corner bottomRight" />
    </div>

    <div class="canvasPreview" :style="parallaxStyle">
      <svg class="flowLinks" viewBox="0 0 640 440" fill="none" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="flowLineA" x1="168" y1="118" x2="332" y2="208" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="currentColor" stop-opacity="0.22" />
            <stop offset="50%" stop-color="#15a362" stop-opacity="0.72" />
            <stop offset="100%" stop-color="currentColor" stop-opacity="0.28" />
          </linearGradient>
          <linearGradient id="flowLineB" x1="342" y1="266" x2="226" y2="338" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="currentColor" stop-opacity="0.28" />
            <stop offset="50%" stop-color="#15a362" stop-opacity="0.78" />
            <stop offset="100%" stop-color="currentColor" stop-opacity="0.22" />
          </linearGradient>
        </defs>

        <path class="baseCurve" d="M 224 114 C 282 114, 276 196, 336 196" stroke="url(#flowLineA)" stroke-width="1.6" />
        <path class="pulseCurve pulseA" d="M 224 114 C 282 114, 276 196, 336 196" stroke="#15a362" stroke-width="2" stroke-linecap="round" />

        <path class="baseCurve" d="M 336 250 C 282 250, 292 332, 240 332" stroke="url(#flowLineB)" stroke-width="1.6" />
        <path class="pulseCurve pulseB" d="M 336 250 C 282 250, 292 332, 240 332" stroke="#15a362" stroke-width="2" stroke-linecap="round" />
      </svg>

      <article class="flowNode nodeScript">
        <header class="nodeHead">
          <span class="nodeTag">01 · SCRIPT</span>
          <span class="nodeMeta">SC.04</span>
        </header>
        <div class="nodeBody">
          <div class="scriptLine strong" />
          <div class="scriptLine medium" />
          <div class="scriptLine short" />
          <div class="scriptChips">
            <span>24mm</span>
            <span>夜戏</span>
            <span>跟拍</span>
          </div>
        </div>
        <span class="nodePort portRight" />
      </article>

      <article class="flowNode nodeDirector">
        <header class="nodeHead">
          <span class="nodeTag accent">02 · WAULEDIRECTOR</span>
          <span class="liveBadge"><i />3D PREVIS</span>
        </header>
        <div class="directorViewport">
          <svg viewBox="0 0 240 130" fill="none">
            <g class="gridLines" stroke="currentColor" stroke-opacity="0.16" stroke-width="0.9">
              <line x1="12" y1="108" x2="228" y2="108" />
              <line x1="32" y1="88" x2="208" y2="88" />
              <line x1="54" y1="70" x2="186" y2="70" />
              <line x1="74" y1="54" x2="166" y2="54" />
              <line x1="120" y1="42" x2="22" y2="118" />
              <line x1="120" y1="42" x2="74" y2="118" />
              <line x1="120" y1="42" x2="120" y2="118" />
              <line x1="120" y1="42" x2="166" y2="118" />
              <line x1="120" y1="42" x2="218" y2="118" />
            </g>
            <path d="M 52 92 L 122 58 L 154 76 L 96 108 Z" fill="#15a362" fill-opacity="0.14" stroke="#15a362" stroke-opacity="0.55" stroke-width="1" />
            <circle cx="136" cy="70" r="6" fill="currentColor" fill-opacity="0.82" />
            <path d="M 136 78 L 136 96" stroke="currentColor" stroke-opacity="0.72" stroke-width="2.2" stroke-linecap="round" />
            <circle cx="170" cy="80" r="4.8" fill="#15a362" />
            <path d="M 170 86 L 170 100" stroke="#15a362" stroke-width="2" stroke-linecap="round" />
            <rect x="40" y="85" width="16" height="11" rx="2.5" stroke="#15a362" stroke-width="1.3" fill="#15a362" fill-opacity="0.18" />
            <path d="M 56 88 L 63 85 L 63 96 L 56 93 Z" fill="#15a362" fill-opacity="0.65" />
          </svg>
          <div class="viewportHud">
            <span>CAM A · f/2.8</span>
            <span>24 FPS</span>
          </div>
        </div>
        <span class="nodePort portLeft" />
        <span class="nodePort portBottomLeft" />
      </article>

      <article class="flowNode nodeRender">
        <header class="nodeHead">
          <span class="nodeTag">03 · CINEMA RENDER</span>
          <span class="nodeMeta">15.0s · HD</span>
        </header>
        <div class="renderFrames">
          <div class="frameThumb frameA" />
          <div class="frameThumb frameB" />
          <div class="frameThumb frameC" />
        </div>
        <div class="timelineBar">
          <div class="timelineFill" />
        </div>
        <span class="nodePort portTopRight" />
      </article>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";

const offsetX = ref(0);
const offsetY = ref(0);
const events = new AbortController();

const parallaxStyle = computed(() => ({
  transform: `translate3d(${offsetX.value.toFixed(1)}px, ${offsetY.value.toFixed(1)}px, 0)`,
}));

onMounted(() => {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (reducedMotion.matches) return;
  window.addEventListener("pointermove", event => {
    if (event.pointerType === "touch") return;
    const nx = event.clientX / Math.max(window.innerWidth, 1) - 0.5;
    const ny = event.clientY / Math.max(window.innerHeight, 1) - 0.5;
    offsetX.value = nx * -14;
    offsetY.value = ny * -10;
  }, { passive: true, signal: events.signal });
});

onBeforeUnmount(() => {
  events.abort();
});
</script>

<style lang="scss" scoped>
.bgStage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  color: #14181f;
  background:
    radial-gradient(circle at 22% 18%, rgb(21 163 98 / 11%), transparent 46%),
    radial-gradient(circle at 82% 78%, rgb(20 24 31 / 5%), transparent 50%),
    linear-gradient(155deg, #f8faf9 0%, #f1f4f6 52%, #e9eef1 100%);

  .dark & {
    color: #f3f5f8;
    background:
      radial-gradient(circle at 20% 18%, rgb(21 163 98 / 16%), transparent 44%),
      radial-gradient(circle at 82% 80%, rgb(148 163 184 / 9%), transparent 48%),
      linear-gradient(160deg, #101419 0%, #0b0e12 52%, #080a0d 100%);
  }

  .ambientGlow {
    position: absolute;
    border-radius: 50%;
    filter: blur(72px);
    opacity: 0.7;

    &.glowPrimary {
      top: -120px;
      left: -80px;
      width: 420px;
      height: 420px;
      background: rgb(21 163 98 / 16%);

      .dark & { background: rgb(21 163 98 / 20%); }
    }

    &.glowSecondary {
      right: -110px;
      bottom: -140px;
      width: 460px;
      height: 460px;
      background: rgb(15 23 42 / 7%);

      .dark & { background: rgb(255 255 255 / 6%); }
    }
  }

  .dotGrid {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgb(15 23 42 / 14%) 1px, transparent 1px);
    background-size: 24px 24px;
    mask-image: radial-gradient(circle at 50% 48%, #000000 32%, transparent 86%);

    .dark & {
      background-image: radial-gradient(rgb(255 255 255 / 12%) 1px, transparent 1px);
    }
  }

  .viewfinderFrame {
    position: absolute;
    inset: 24px;

    .corner {
      position: absolute;
      width: 14px;
      height: 14px;
      border-color: rgb(15 23 42 / 16%);
      border-style: solid;
      border-width: 0;

      .dark & { border-color: rgb(255 255 255 / 14%); }

      &.topLeft { top: 0; left: 0; border-top-width: 1.5px; border-left-width: 1.5px; }
      &.topRight { top: 0; right: 0; border-top-width: 1.5px; border-right-width: 1.5px; }
      &.bottomLeft { bottom: 0; left: 0; border-bottom-width: 1.5px; border-left-width: 1.5px; }
      &.bottomRight { bottom: 0; right: 0; border-bottom-width: 1.5px; border-right-width: 1.5px; }
    }
  }

  .canvasPreview {
    position: absolute;
    top: 46%;
    left: 50%;
    width: min(640px, 92%);
    aspect-ratio: 640 / 440;
    margin-top: -220px;
    margin-left: min(-320px, -46%);
    transition: transform 0.25s cubic-bezier(0.22, 1, 0.36, 1);

    .flowLinks {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;

      .pulseCurve {
        stroke-dasharray: 28 190;
        animation: flowDash 4.4s linear infinite;

        &.pulseB {
          animation-delay: -2.1s;
        }
      }
    }

    .flowNode {
      position: absolute;
      border: 1px solid rgb(15 23 42 / 10%);
      border-radius: 16px;
      background: rgb(255 255 255 / 84%);
      box-shadow: 0 18px 40px -24px rgb(15 23 42 / 22%), 0 1px 0 rgb(255 255 255 / 80%) inset;
      backdrop-filter: blur(14px);

      .dark & {
        border-color: rgb(255 255 255 / 10%);
        background: rgb(18 22 29 / 84%);
        box-shadow: 0 24px 48px -22px rgb(0 0 0 / 70%), 0 1px 0 rgb(255 255 255 / 6%) inset;
      }

      .nodeHead {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 10px;

        .nodeTag {
          font-family: ui-monospace, "SF Mono", Menlo, monospace;
          font-size: 10px;
          font-weight: 600;
          letter-spacing: 0.08em;
          color: rgb(15 23 42 / 54%);

          .dark & { color: rgb(255 255 255 / 54%); }

          &.accent {
            color: #15a362;
          }
        }

        .nodeMeta {
          font-family: ui-monospace, "SF Mono", Menlo, monospace;
          font-size: 10px;
          color: rgb(15 23 42 / 42%);

          .dark & { color: rgb(255 255 255 / 42%); }
        }

        .liveBadge {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 2px 7px;
          border-radius: 999px;
          background: rgb(21 163 98 / 12%);
          color: #15a362;
          font-family: ui-monospace, "SF Mono", Menlo, monospace;
          font-size: 9.5px;
          font-weight: 600;
          letter-spacing: 0.05em;

          i {
            width: 5px;
            height: 5px;
            border-radius: 50%;
            background: #15a362;
            animation: livePulse 2.4s ease-in-out infinite;
          }
        }
      }

      .nodePort {
        position: absolute;
        width: 9px;
        height: 9px;
        border: 2px solid #15a362;
        border-radius: 50%;
        background: #ffffff;

        .dark & { background: #101419; }

        &.portRight { top: 50%; right: -5px; transform: translateY(-50%); }
        &.portLeft { top: 44%; left: -5px; transform: translateY(-50%); }
        &.portBottomLeft { bottom: 20%; left: -5px; }
        &.portTopRight { top: 46%; right: -5px; }
      }

      &.nodeScript {
        top: 12%;
        left: 5%;
        width: 32%;
        padding: 13px 14px;

        .nodeBody {
          display: grid;
          gap: 7px;

          .scriptLine {
            height: 6px;
            border-radius: 999px;
            background: rgb(15 23 42 / 10%);

            .dark & { background: rgb(255 255 255 / 11%); }
            &.strong { width: 88%; background: rgb(15 23 42 / 20%); .dark & { background: rgb(255 255 255 / 24%); } }
            &.medium { width: 72%; }
            &.short { width: 54%; }
          }

          .scriptChips {
            display: flex;
            flex-wrap: wrap;
            gap: 5px;
            margin-top: 4px;

            span {
              padding: 2px 7px;
              border-radius: 6px;
              background: rgb(15 23 42 / 5%);
              color: rgb(15 23 42 / 64%);
              font-size: 10px;
              font-weight: 500;

              .dark & {
                background: rgb(255 255 255 / 6%);
                color: rgb(255 255 255 / 68%);
              }
            }
          }
        }
      }

      &.nodeDirector {
        top: 25%;
        right: 4%;
        width: 44%;
        padding: 13px 14px 12px;

        .directorViewport {
          position: relative;
          overflow: hidden;
          border: 1px solid rgb(15 23 42 / 8%);
          border-radius: 10px;
          background: linear-gradient(180deg, rgb(15 23 42 / 4%) 0%, rgb(15 23 42 / 8%) 100%);

          .dark & {
            border-color: rgb(255 255 255 / 8%);
            background: linear-gradient(180deg, rgb(255 255 255 / 3%) 0%, rgb(0 0 0 / 34%) 100%);
          }

          svg {
            display: block;
            width: 100%;
            height: auto;
          }

          .viewportHud {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 6px 9px;
            border-top: 1px solid rgb(15 23 42 / 6%);
            font-family: ui-monospace, "SF Mono", Menlo, monospace;
            font-size: 9.5px;
            color: rgb(15 23 42 / 50%);

            .dark & {
              border-top-color: rgb(255 255 255 / 7%);
              color: rgb(255 255 255 / 50%);
            }
          }
        }
      }

      &.nodeRender {
        bottom: 8%;
        left: 9%;
        width: 38%;
        padding: 13px 14px;

        .renderFrames {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 6px;
          margin-bottom: 10px;

          .frameThumb {
            aspect-ratio: 16 / 10;
            border-radius: 6px;
            border: 1px solid rgb(15 23 42 / 8%);

            .dark & { border-color: rgb(255 255 255 / 8%); }

            &.frameA { background: linear-gradient(135deg, rgb(21 163 98 / 26%), rgb(15 23 42 / 14%)); }
            &.frameB { background: linear-gradient(135deg, rgb(21 163 98 / 38%), rgb(14 116 144 / 22%)); }
            &.frameC { background: linear-gradient(135deg, rgb(15 23 42 / 16%), rgb(21 163 98 / 28%)); }
          }
        }

        .timelineBar {
          height: 5px;
          overflow: hidden;
          border-radius: 999px;
          background: rgb(15 23 42 / 8%);

          .dark & { background: rgb(255 255 255 / 10%); }

          .timelineFill {
            width: 68%;
            height: 100%;
            border-radius: inherit;
            background: linear-gradient(90deg, #15a362 0%, #34d399 100%);
          }
        }
      }
    }
  }
}

@keyframes flowDash {
  from { stroke-dashoffset: 218; }
  to { stroke-dashoffset: 0; }
}

@keyframes livePulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}

@media (prefers-reduced-motion: reduce) {
  .bgStage .canvasPreview .flowLinks .pulseCurve,
  .bgStage .canvasPreview .flowNode .nodeHead .liveBadge i {
    animation: none;
  }
}
</style>
