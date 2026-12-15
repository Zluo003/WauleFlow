<template>
  <div class="bgArt" aria-hidden="true">
    <canvas ref="emblemCanvas" />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";

const emblemCanvas = ref<HTMLCanvasElement>();
let context: CanvasRenderingContext2D | null = null;
let resizeObserver: ResizeObserver | undefined;
let themeObserver: MutationObserver | undefined;
let reducedMotion: MediaQueryList | undefined;
let animationId = 0;
let lastFrame = 0;
let elapsed = 0;
let width = 0;
let height = 0;
let pixelRatio = 1;
let darkTheme = true;
const pointer = { x: 0.5, y: 0.45, targetX: 0.5, targetY: 0.45 };
const events = new AbortController();

const markPaths = [
  "M 97.36 338.87 A 40.25 40.25 0 0 1 131.44 277.21 L 273.52 277.21 A 15.78 15.78 0 0 1 286.57 301.87 L 270.12 326.08 A 44.20 44.20 0 0 0 270.26 375.99 L 437.28 618.50 A 62.35 62.35 0 0 1 437.63 688.71 L 405.72 736.06 A 35.51 35.51 0 0 1 346.19 735.10 Z",
  "M 373.58 338.87 A 40.25 40.25 0 0 1 407.66 277.21 L 549.74 277.21 A 15.78 15.78 0 0 1 562.80 301.87 L 546.34 326.08 A 44.20 44.20 0 0 0 546.48 375.99 L 713.50 618.50 A 62.35 62.35 0 0 1 713.85 688.71 L 681.94 736.06 A 35.51 35.51 0 0 1 622.41 735.10 Z",
  "M 686.85 329.18 A 33.94 33.94 0 0 1 715.60 277.21 L 900.15 277.21 A 33.94 33.94 0 0 1 928.17 330.29 L 827.88 477.07 A 29.20 29.20 0 0 1 779.03 476.11 Z",
];

function detectDarkTheme() {
  const root = document.documentElement;
  const mode = root.getAttribute("theme-mode") || root.getAttribute("data-theme");
  if (mode === "light") return false;
  if (mode === "dark") return true;
  return root.classList.contains("dark");
}

function drawWauleEmblem(ctx: CanvasRenderingContext2D, centerX: number, centerY: number, scale: number, pulse: number) {
  ctx.save();
  ctx.translate(centerX, centerY);
  ctx.scale(scale, scale);
  ctx.translate(-512, -512);

  // 柔和黑白单色外光晕
  const aura = ctx.createRadialGradient(512, 512, 48, 512, 512, 470);
  if (darkTheme) {
    aura.addColorStop(0, `rgba(255, 255, 255, ${0.14 + pulse * 0.05})`);
    aura.addColorStop(0.55, `rgba(212, 212, 216, ${0.05 + pulse * 0.02})`);
    aura.addColorStop(1, "rgba(9, 10, 13, 0)");
  } else {
    aura.addColorStop(0, `rgba(17, 19, 24, ${0.08 + pulse * 0.03})`);
    aura.addColorStop(0.55, `rgba(17, 19, 24, ${0.03 + pulse * 0.015})`);
    aura.addColorStop(1, "rgba(244, 244, 245, 0)");
  }
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, 1024, 1024);

  // 外圈精密光学定位环
  ctx.save();
  ctx.translate(512, 512);
  ctx.rotate(elapsed * 0.05);
  ctx.strokeStyle = darkTheme ? "rgba(255, 255, 255, 0.14)" : "rgba(17, 19, 24, 0.12)";
  ctx.lineWidth = 2.5;
  ctx.setLineDash([16, 14]);
  ctx.beginPath();
  ctx.arc(0, 0, 445, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();

  // 居中悬浮 WauleFlow 标志（纯黑白质感层次，无蓝色）
  const fillGrad = ctx.createLinearGradient(96, 260, 928, 760);
  if (darkTheme) {
    fillGrad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
    fillGrad.addColorStop(0.55, "rgba(236, 238, 242, 0.94)");
    fillGrad.addColorStop(1, "rgba(204, 208, 216, 0.88)");
  } else {
    fillGrad.addColorStop(0, "rgba(15, 17, 21, 0.96)");
    fillGrad.addColorStop(0.55, "rgba(28, 31, 38, 0.92)");
    fillGrad.addColorStop(1, "rgba(52, 56, 66, 0.86)");
  }
  ctx.fillStyle = fillGrad;
  for (const pathData of markPaths) {
    ctx.fill(new Path2D(pathData));
  }

  ctx.restore();
}

function draw() {
  if (!context || !width || !height) return;
  const ctx = context;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

  // 1. 极简黑白灰基底渐层
  const baseGrad = ctx.createLinearGradient(0, 0, width, height);
  if (darkTheme) {
    baseGrad.addColorStop(0, "#14161b");
    baseGrad.addColorStop(0.5, "#0b0c0f");
    baseGrad.addColorStop(1, "#050608");
  } else {
    baseGrad.addColorStop(0, "#fafafa");
    baseGrad.addColorStop(0.55, "#f3f4f6");
    baseGrad.addColorStop(1, "#e9ebee");
  }
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, width, height);

  const shiftX = (pointer.x - 0.5) * 44;
  const shiftY = (pointer.y - 0.5) * 32;
  const pulse = (Math.sin(elapsed * 1.1) + 1) * 0.5;

  // 2. 极简中性柔光雾层
  const ribbons = [
    { cx: width * 0.28 + Math.sin(elapsed * 0.36) * 60 + shiftX * 0.6, cy: height * 0.26 + Math.cos(elapsed * 0.28) * 42 + shiftY * 0.6, r: Math.max(width, height) * 0.54, color: darkTheme ? "rgba(255, 255, 255, 0.065)" : "rgba(17, 19, 24, 0.045)" },
    { cx: width * 0.74 + Math.cos(elapsed * 0.31) * 56 - shiftX * 0.5, cy: height * 0.34 + Math.sin(elapsed * 0.41) * 44 + shiftY * 0.5, r: Math.max(width, height) * 0.48, color: darkTheme ? "rgba(228, 228, 231, 0.05)" : "rgba(39, 39, 42, 0.035)" },
    { cx: width * 0.52 + Math.sin(elapsed * 0.25 + 1.4) * 70 + shiftX * 0.3, cy: height * 0.78 + Math.cos(elapsed * 0.33) * 36 - shiftY * 0.4, r: Math.max(width, height) * 0.46, color: darkTheme ? "rgba(255, 255, 255, 0.04)" : "rgba(17, 19, 24, 0.03)" },
  ];
  for (const ribbon of ribbons) {
    const grad = ctx.createRadialGradient(ribbon.cx, ribbon.cy, 0, ribbon.cx, ribbon.cy, ribbon.r);
    grad.addColorStop(0, ribbon.color);
    grad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }

  // 3. 极淡中性斜向光带
  ctx.save();
  ctx.translate(width * 0.5 + shiftX * 0.4, height * 0.48 + shiftY * 0.4);
  ctx.rotate(-0.48 + Math.sin(elapsed * 0.18) * 0.03);
  const beamWidth = Math.max(width, height) * 1.4;
  for (let index = -2; index <= 2; index++) {
    const offset = index * 92 + Math.sin(elapsed * 0.5 + index) * 14;
    const beamGrad = ctx.createLinearGradient(-beamWidth / 2, offset, beamWidth / 2, offset);
    const alpha = (0.04 - Math.abs(index) * 0.007) * (darkTheme ? 1 : 0.85);
    const rgb = darkTheme ? "255, 255, 255" : "17, 19, 24";
    beamGrad.addColorStop(0, `rgba(${rgb}, 0)`);
    beamGrad.addColorStop(0.5, `rgba(${rgb}, ${alpha.toFixed(4)})`);
    beamGrad.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = beamGrad;
    ctx.fillRect(-beamWidth / 2, offset - 20, beamWidth, 40);
  }
  ctx.restore();

  // 4. 精密点阵矩阵（单色黑白呼吸波纹）
  const spacing = width < 640 ? 28 : 34;
  const centerX = width * 0.5 + shiftX * 0.5;
  const centerY = height * 0.46 + shiftY * 0.5;
  const maxDist = Math.hypot(width, height) * 0.56;
  const dotRgb = darkTheme ? "244, 244, 245" : "24, 24, 27";
  for (let y = spacing / 2; y < height; y += spacing) {
    for (let x = spacing / 2; x < width; x += spacing) {
      const dist = Math.hypot(x - centerX, y - centerY);
      const wave = (Math.sin(dist * 0.018 - elapsed * 1.45 + x * 0.004) + 1) * 0.5;
      const falloff = Math.max(0.18, 1 - dist / maxDist);
      const alpha = (0.05 + wave * 0.11) * falloff * (darkTheme ? 1 : 0.78);
      const radius = 0.85 + wave * 0.8;
      ctx.fillStyle = `rgba(${dotRgb}, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 5. 居中悬浮 WauleFlow 主徽标
  const emblemSize = Math.min(width * 0.46, height * 0.46, 360);
  drawWauleEmblem(ctx, centerX, centerY, emblemSize / 1024, pulse);
}

function tick(timestamp: number) {
  animationId = 0;
  if (events.signal.aborted || document.hidden || reducedMotion?.matches || !width || !height) return;
  if (!lastFrame || timestamp - lastFrame >= 1000 / 30) {
    elapsed += lastFrame ? Math.min((timestamp - lastFrame) / 1000, 0.07) : 0;
    lastFrame = timestamp;
    pointer.x += (pointer.targetX - pointer.x) * 0.08;
    pointer.y += (pointer.targetY - pointer.y) * 0.08;
    draw();
  }
  animationId = requestAnimationFrame(tick);
}

function syncAnimation() {
  cancelAnimationFrame(animationId);
  animationId = 0;
  lastFrame = 0;
  draw();
  if (width && height && !document.hidden && !reducedMotion?.matches && !events.signal.aborted) {
    animationId = requestAnimationFrame(tick);
  }
}

function resize() {
  const canvas = emblemCanvas.value;
  if (!canvas) return;
  const bounds = canvas.getBoundingClientRect();
  width = bounds.width;
  height = bounds.height;
  pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  syncAnimation();
}

onMounted(() => {
  const canvas = emblemCanvas.value;
  if (!canvas) return;
  context = canvas.getContext("2d");
  if (!context) return;
  darkTheme = detectDarkTheme();
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  themeObserver = new MutationObserver(() => {
    const next = detectDarkTheme();
    if (next === darkTheme) return;
    darkTheme = next;
    draw();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "theme-mode", "data-theme"] });
  window.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || reducedMotion?.matches || !width || !height) return;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    pointer.targetX = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    pointer.targetY = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
  }, { passive: true, signal: events.signal });
  document.addEventListener("visibilitychange", syncAnimation, { signal: events.signal });
  reducedMotion.addEventListener("change", syncAnimation, { signal: events.signal });
  resize();
});

onBeforeUnmount(() => {
  events.abort();
  cancelAnimationFrame(animationId);
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
});
</script>

<style lang="scss" scoped>
.bgArt {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;

  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
}
</style>
