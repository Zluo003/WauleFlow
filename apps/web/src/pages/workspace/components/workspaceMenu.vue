<template>
  <div ref="menuElement" class="workspaceMenu">
    <el-card shadow="never" :bodyStyle="{ padding: '2px 4px' }">
      <div class="menuContent">
        <el-button class="toolButton" text aria-label="退出项目" title="退出项目" @click="exitVisible = true">
          <icon-logout :size="18" aria-hidden="true" />
        </el-button>
        <el-button class="toolButton" text :aria-label="unreadInboxCount > 0 ? `协作收件箱（${unreadInboxCount} 条未读）` : '协作收件箱'" title="协作收件箱" @click="emit('openInbox')">
          <el-badge isDot :hidden="unreadInboxCount <= 0">
            <icon-inbox :size="18" aria-hidden="true" />
          </el-badge>
        </el-button>
        <collabUsersPopover @openSettings="emit('openCollaboration')" />
        <el-button class="toolButton" text :aria-label="settingsAriaLabel" title="设置" @click="emit('openSettings')">
          <el-badge isDot :hidden="!hasDesktopUpdate && pendingInvitationsCount <= 0">
            <icon-settings :size="18" aria-hidden="true" />
          </el-badge>
        </el-button>
      </div>
    </el-card>
    <el-dialog v-model="exitVisible" title="退出项目" width="360px" alignCenter appendToBody>
      <span>是否退出当前项目并返回首页？</span>
      <template #footer>
        <el-button @click="exitVisible = false">取消</el-button>
        <el-button type="primary" :loading="leaving" @click="exitProject">退出项目</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { IconInbox, IconLogout, IconSettings } from "@tabler/icons-vue";
import { translate } from "@wauleflow/i18n/vue";
import { pendingInvitationsCount } from "@/stores/accountSession";
import { unreadInboxCount } from "@/stores/collaboration";
import { hasDesktopUpdate } from "@/stores/desktopUpdate";
import collabUsersPopover from "@/components/collaboration/collabUsersPopover.vue";

const emit = defineEmits<{ openSettings: []; openInbox: []; openCollaboration: []; resize: [width: number] }>();
const router = useRouter();
const menuElement = ref<HTMLElement>();
const exitVisible = ref(false);
const leaving = ref(false);
let resizeObserver: ResizeObserver | undefined;
let lastWidth = -1;

function syncMenuWidth() {
  const width = Math.ceil(menuElement.value?.getBoundingClientRect().width ?? 0);
  if (width === lastWidth) return;
  lastWidth = width;
  emit("resize", width);
}

onMounted(() => {
  syncMenuWidth();
  if (typeof ResizeObserver !== "undefined" && menuElement.value) {
    resizeObserver = new ResizeObserver(syncMenuWidth);
    resizeObserver.observe(menuElement.value);
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  resizeObserver = undefined;
});

const settingsAriaLabel = computed(() => {
  if (pendingInvitationsCount.value > 0) return translate("设置，有待处理的团队邀请");
  if (hasDesktopUpdate.value) return translate("设置，有新版本可用");
  return translate("设置");
});

async function exitProject() {
  if (leaving.value) return;
  leaving.value = true;
  try {
    await router.push("/home");
  } finally {
    leaving.value = false;
  }
}
</script>

<style scoped lang="scss">
.workspaceMenu {
  .menuContent {
    display: flex;
    align-items: center;
    gap: 2px;

    .toolButton {
      width: 28px;
      height: 28px;
      margin: 0;
      padding: 0;
    }
  }
}
</style>
