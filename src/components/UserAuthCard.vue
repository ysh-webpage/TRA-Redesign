<script setup lang="ts">
import { ref } from "vue";
import { useTraApp } from "@/composables/useTraApp";
import { loginLocalUser, registerLocalUser } from "@/lib/bgClient";

const props = withDefaults(
  defineProps<{
    blockingNotice?: string;
    showClose?: boolean;
  }>(),
  {
    blockingNotice: "",
    showClose: false,
  },
);

const emit = defineEmits<{
  (e: "logged-in"): void;
  (e: "close"): void;
}>();

const { authSession, refreshAuthSession } = useTraApp();

const mode = ref<"login" | "register">("login");
const username = ref("");
const password = ref("");
const displayName = ref("");
const email = ref("");
const busy = ref(false);
const localError = ref("");

function startAuthentikSso() {
  if (typeof window !== "undefined") {
    window.location.href = "/api/auth/login";
  }
}

async function submitLocalAuth() {
  localError.value = "";
  authSession.authError = "";
  busy.value = true;
  try {
    if (mode.value === "register") {
      await registerLocalUser({
        username: username.value.trim(),
        displayName: displayName.value.trim() || username.value.trim(),
        email: email.value.trim(),
        password: password.value,
      });
    } else {
      await loginLocalUser(username.value.trim(), password.value);
    }
    password.value = "";
    await refreshAuthSession();
    emit("logged-in");
  } catch (err) {
    localError.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <v-card class="pa-5" max-width="480" width="100%">
    <div class="d-flex align-center justify-space-between mb-3">
      <div class="d-flex align-center ga-2">
        <v-icon color="primary">ua:logIn</v-icon>
        <span class="text-h6 font-weight-bold">使用者登入</span>
      </div>
      <v-btn v-if="props.showClose" icon="ua:error" variant="text" size="small" @click="emit('close')" />
    </div>

    <v-alert v-if="props.blockingNotice" type="warning" variant="tonal" density="compact" class="mb-4">
      {{ props.blockingNotice }}
    </v-alert>

    <v-alert
      v-if="authSession.authError"
      type="error"
      variant="tonal"
      density="compact"
      class="mb-4"
      closable
      @click:close="authSession.authError = ''"
    >
      {{ authSession.authError }}
    </v-alert>

    <!-- Authentik SSO Button -->
    <div v-if="authSession.ssoEnabled" class="mb-4">
      <v-btn
        color="primary"
        block
        size="large"
        prepend-icon="ua:shield"
        @click="startAuthentikSso"
      >
        使用 Authentik SSO 登入
      </v-btn>
      <div v-if="authSession.allowLocalLogin" class="d-flex align-center ga-2 my-4">
        <v-divider />
        <span class="text-caption text-medium-emphasis">或使用本地帳號</span>
        <v-divider />
      </div>
    </div>

    <template v-if="authSession.allowLocalLogin">
      <v-tabs v-if="authSession.allowSelfRegister" v-model="mode" density="compact" color="primary" class="mb-3">
        <v-tab value="login">帳號登入</v-tab>
        <v-tab value="register">註冊新帳號</v-tab>
      </v-tabs>

      <v-text-field
        v-model="username"
        label="使用者帳號"
        prepend-inner-icon="ua:user"
        autocomplete="username"
        class="mb-2"
        @keyup.enter="submitLocalAuth"
      />
      <template v-if="mode === 'register' && authSession.allowSelfRegister">
        <v-text-field
          v-model="displayName"
          label="顯示名稱（選填）"
          prepend-inner-icon="ua:users"
          class="mb-2"
        />
        <v-text-field
          v-model="email"
          label="Email（選填）"
          type="email"
          class="mb-2"
        />
      </template>
      <v-text-field
        v-model="password"
        label="密碼"
        type="password"
        prepend-inner-icon="ua:key"
        autocomplete="current-password"
        class="mb-3"
        @keyup.enter="submitLocalAuth"
      />

      <v-alert v-if="localError" type="error" variant="tonal" density="compact" class="mb-3">
        {{ localError }}
      </v-alert>

      <v-btn
        color="secondary"
        variant="flat"
        block
        size="large"
        prepend-icon="ua:logIn"
        :loading="busy"
        @click="submitLocalAuth"
      >
        {{ mode === "register" ? "註冊並登入" : "登入系統" }}
      </v-btn>
    </template>

    <v-alert v-else-if="!authSession.ssoEnabled" type="info" variant="tonal" density="compact">
      目前尚未啟用本地登入或 Authentik SSO，請管理員先至後台完成設定。
    </v-alert>
  </v-card>
</template>
