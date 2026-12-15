import { computed } from "vue";
import { defineStore } from "pinia";
import { saveSettings, settings } from "@/stores/settings";

export const useHelloStore = defineStore("hello", () => {
  const completed = computed(() => settings.value.helloCompleted === true);

  async function load() {
    if (typeof settings.value.helloCompleted === "boolean") return completed.value;
    let previouslyCompleted = false;
    try {
      // ACT: 兼容读取更名前遗留的引导缓存键。
      const raw = localStorage.getItem("wauleflow.hello") ?? localStorage.getItem("yingflow.hello") ?? localStorage.getItem("toonflow.hello");
      previouslyCompleted = JSON.parse(raw ?? "null")?.completed === true;
    } catch {
      // ACT: 旧缓存不可读时按未完成处理，强制走登录引导页。
    }
    if (previouslyCompleted) await complete();
    return completed.value;
  }

  async function complete() {
    await saveSettings(() => ({ helloCompleted: true }));
  }

  async function reset() {
    await saveSettings(() => ({ helloCompleted: false }));
  }

  return { completed, load, complete, reset };
});
