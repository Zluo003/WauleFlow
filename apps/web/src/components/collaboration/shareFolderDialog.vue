<template>
  <el-dialog
    v-model="visible"
    :title="folderPath ? `共享文件夹 · ${folderName}` : '新建共享素材库'"
    width="min(480px, calc(100vw - 32px))"
    alignCenter
    appendToBody
    destroyOnClose
    :closeOnClickModal="!submitting">
    <el-form :id="formId" class="shareFolderForm" labelPosition="top" :disabled="submitting" @submit.prevent="submit">
      <el-alert
        :title="sharingRuleNotice"
        type="info"
        :closable="false"
        showIcon />
      <el-form-item label="共享库名称" required>
        <el-input v-model="form.name" :maxlength="120" placeholder="例如：角色三视图设定库" />
      </el-form-item>
      <el-form-item label="授权对象">
        <el-segmented v-model="form.targetType" :options="targetTypeOptions" block aria-label="授权对象类型" />
      </el-form-item>
      <el-form-item v-if="form.targetType === 'user'" :label="hasTeam ? '当前团队成员邮箱（多个以逗号分隔）' : '对方账号邮箱（多个以逗号分隔）'" required>
        <el-input v-model="form.targetEmails" :placeholder="hasTeam ? '请输入当前团队成员邮箱' : '请输入非团队个人账号邮箱'" />
      </el-form-item>
      <el-form-item label="访问权限">
        <el-segmented v-model="form.permission" :options="permissionOptions" block aria-label="访问权限" />
      </el-form-item>
      <el-alert v-if="errorMessage" :title="errorMessage" type="error" :closable="false" showIcon />
    </el-form>
    <template #footer>
      <el-button :disabled="submitting" @click="visible = false">取消</el-button>
      <el-button type="primary" nativeType="submit" :form="formId" :loading="submitting" :disabled="!ready">确认共享</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from "vue";
import { ElMessage } from "element-plus";
import { translate } from "@wauleflow/i18n/vue";
import http from "@/lib/http";
import { accountSession } from "@/stores/accountSession";
import { refreshSharedGrants, refreshSharedLibraries } from "@/stores/collaboration";

const props = defineProps<{ folderPath?: string; folderName?: string }>();
const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ shared: [] }>();
const formId = useId();
const form = reactive<{ name: string; targetType: "team" | "user"; targetEmails: string; permission: "read" | "write" }>({
  name: "",
  targetType: "user",
  targetEmails: "",
  permission: "read",
});
const submitting = ref(false);
const errorMessage = ref("");

const activeTeam = computed(() => {
  const team = accountSession.value.team;
  return team && team.teamId > 0 && team.status === "active" ? team : null;
});
const hasTeam = computed(() => !!activeTeam.value);
const sharingRuleNotice = computed(() => (hasTeam.value
  ? translate("团队成员仅允许在当前团队内部共享素材，不可共享给外部非团队成员或其他团队。源文件保留在本机，同局域网直传，跨网按需中转。")
  : translate("非团队个人账号之间可互相共享素材，AI 额度各自独立使用个人余额（不可与团队成员互享）。源文件保留在本机，同局域网直传，跨网按需中转。")));
const targetTypeOptions = computed(() => [
  ...(hasTeam.value ? [{ label: translate("整个当前团队"), value: "team" }] : []),
  { label: hasTeam.value ? translate("指定团队成员") : translate("指定个人账号"), value: "user" },
]);
const permissionOptions = [
  { label: "只读浏览与引用", value: "read" },
  { label: "允许协同增改", value: "write" },
];
const parsedEmails = computed(() => form.targetEmails
  .split(/[,，\s]+/)
  .map(item => item.trim())
  .filter(Boolean));
const ready = computed(() => !!form.name.trim() && !submitting.value
  && (form.targetType === "team" ? !!activeTeam.value?.teamId : parsedEmails.value.length > 0));

watch(visible, open => {
  if (!open) return;
  form.name = props.folderName || "";
  form.targetType = hasTeam.value ? "team" : "user";
  form.targetEmails = "";
  form.permission = "read";
  errorMessage.value = "";
});

async function submit() {
  if (!ready.value) return;
  submitting.value = true;
  errorMessage.value = "";
  const isTeamGrant = form.targetType === "team";
  const teamId = activeTeam.value?.teamId;
  const emails = isTeamGrant ? [] : parsedEmails.value;
  const role = form.permission === "write" ? "editor" : "viewer";
  try {
    if (isTeamGrant && !teamId) {
      throw new Error(translate("当前未加入活跃团队，无法按团队授权"));
    }
    if (props.folderPath) {
      await http({
        method: "POST",
        url: "/api/sharedAssets/shareFolder",
        data: {
          assetFolder: props.folderPath,
          name: form.name.trim(),
          granteeType: isTeamGrant ? "team" : "user",
          ...(isTeamGrant ? { teamId } : { targetEmails: emails }),
          role,
        },
      });
    } else {
      const created = await http<{ id?: string; libraryId?: string; library?: { id?: string } }>({
        method: "POST",
        url: "/api/sharedAssets/createLibrary",
        data: {
          name: form.name.trim(),
        },
      });
      const createdLibraryId = created?.id || created?.libraryId || created?.library?.id;
      if (!createdLibraryId) {
        throw new Error(translate("创建共享素材库失败，未返回库标识"));
      }
      if (isTeamGrant) {
        await http({
          method: "POST",
          url: "/api/sharedAssets/createGrant",
          data: {
            libraryId: createdLibraryId,
            granteeType: "team",
            teamId,
            role,
          },
        });
      } else {
        for (const targetEmail of emails) {
          await http({
            method: "POST",
            url: "/api/sharedAssets/createGrant",
            data: {
              libraryId: createdLibraryId,
              granteeType: "user",
              targetEmail,
              role,
            },
          });
        }
      }
    }
    await Promise.all([refreshSharedLibraries(), refreshSharedGrants()]);
    ElMessage.success(translate("共享素材库已创建并发送授权"));
    emit("shared");
    visible.value = false;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : translate("共享失败，请重试");
  } finally {
    submitting.value = false;
  }
}
</script>

<style lang="scss" scoped>
.shareFolderForm {
  display: grid;
  gap: 14px;

  :deep(.el-form-item) {
    margin-bottom: 0;
  }
}
</style>
