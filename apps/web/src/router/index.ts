import { createRouter, createWebHashHistory } from "vue-router";
import { isLoggedIn, loadAccountSession } from "@/stores/accountSession";

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      redirect: "/hello",
    },
    {
      path: "/hello",
      beforeEnter: async () => {
        await loadAccountSession();
        return isLoggedIn.value ? { path: "/home", replace: true } : true;
      },
      component: () => import("@/pages/hello/index.vue"),
    },
    {
      path: "/home",
      beforeEnter: async () => {
        await loadAccountSession();
        return isLoggedIn.value ? true : { path: "/hello", replace: true };
      },
      component: () => import("@/pages/home/index.vue"),
    },
    {
      path: "/canvas",
      redirect: "/workspace",
    },
    {
      path: "/workspace",
      beforeEnter: async () => {
        await loadAccountSession();
        return isLoggedIn.value ? true : { path: "/hello", replace: true };
      },
      component: () => import("@/pages/workspace/index.vue"),
    },
  ],
});

export default router;
