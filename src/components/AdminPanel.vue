<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useTraApp, type WatchLogEntry } from "@/composables/useTraApp";
import {
  adminCheckBgTaskNow,
  adminDeleteBgTask,
  adminToggleBgTask,
  clearAdminLogs,
  createAdminUser,
  deleteAdminUser,
  getAdminOverview,
  updateAdminAuthConfig,
  updateAdminConfig,
  updateAdminUser,
  verifyAdminLogin,
  type AdminOverviewResponse,
  type AuthUser,
  type PermissionItem,
  type PermissionKey,
} from "@/lib/bgClient";
import { getStationName } from "@/lib/stations";
import type { WatchStatus, WatchTask } from "@/lib/watcher";

const emit = defineEmits<{
  (e: "exit-admin"): void;
}>();

const {
  settings,
  watchTasks,
  watchLogs,
  authSession,
  refreshAuthSession,
  toggleWatchTask,
  removeWatchTask,
  runWatchCheckNow,
  clearWatchLogs,
  setMinWatchIntervalSec,
} = useTraApp();

const loading = ref(false);
const savingConfig = ref(false);
const savingAuthConfig = ref(false);
const savingUser = ref(false);
const bgOnline = ref(false);
const authRequired = ref(true);
const authenticated = ref(false);
const adminPasswordInput = ref("");
const adminPassword = ref("");
const authError = ref("");

const adminTab = ref<"overview" | "users" | "auth" | "logs">("overview");
const adminOverview = ref<AdminOverviewResponse | null>(null);
const minIntervalInput = ref<number>(settings.minWatchIntervalSec || 5);
const autoRefresh = ref(true);

const noticeMsg = ref("");
const errorMsg = ref("");

// Auth & SSO configuration form
const authConfigDirty = ref(false);
const accessModeInput = ref<"public" | "authenticated_only">("public");
const allowLocalLoginInput = ref(true);
const allowSelfRegisterInput = ref(false);
const oidcEnabledInput = ref(false);
const proxyHeaderEnabledInput = ref(false);
const issuerUrlInput = ref("");
const clientIdInput = ref("");
const clientSecretInput = ref("");
const clearClientSecretInput = ref(false);
const redirectUriInput = ref("");
const scopesInput = ref("openid profile email groups");
const adminGroupInput = ref("authentik Admins");

// User management state
const userSearchKeyword = ref("");
const userDialogOpen = ref(false);
const userDialogMode = ref<"create" | "edit">("create");
const editingUserId = ref("");
const userFormUsername = ref("");
const userFormDisplayName = ref("");
const userFormEmail = ref("");
const userFormPassword = ref("");
const userFormRole = ref<"user" | "admin">("user");
const userFormEnabled = ref(true);
const userFormPermissions = ref<PermissionKey[]>(["query:use", "watcher:create", "push:subscribe"]);
const userDialogError = ref("");

// Filters
const taskStatusFilter = ref<"all" | "active" | "paused" | "found" | "error">("all");
const logSourceFilter = ref<"all" | "後台" | "分頁">("all");
const logLevelFilter = ref<"all" | "info" | "success" | "warning" | "error">("all");
const logKeyword = ref("");

let pollTimer: ReturnType<typeof setInterval> | null = null;

function statusMeta(status: WatchStatus): { label: string; color: string; icon: string } {
  switch (status) {
    case "watching":
      return { label: "盯票中", color: "primary", icon: "ua:radio" };
    case "waiting_sale":
      return { label: "等待開賣", color: "warning", icon: "ua:loading" };
    case "found":
      return { label: "已找到有票", color: "success", icon: "ua:checkCircle" };
    case "paused":
      return { label: "已暫停", color: "default", icon: "ua:playPause" };
    case "blocked":
      return { label: "日期不符", color: "error", icon: "ua:calendar" };
    case "error":
      return { label: "發生錯誤", color: "error", icon: "ua:alertCircle" };
    default:
      return { label: "待機中", color: "default", icon: "ua:circle" };
  }
}

function formatUptime(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h} 時 ${m} 分`;
  if (m > 0) return `${m} 分 ${rem} 秒`;
  return `${rem} 秒`;
}

const allTasks = computed<Array<{ task: WatchTask; isBg: boolean }>>(() => {
  const bg = (adminOverview.value?.tasks ?? []).map((task) => ({ task, isBg: true }));
  const local = watchTasks.value.map((task) => ({ task, isBg: false }));
  return [...bg, ...local];
});

const filteredTasks = computed(() => {
  return allTasks.value.filter(({ task }) => {
    switch (taskStatusFilter.value) {
      case "active":
        return task.enabled && (task.status === "watching" || task.status === "waiting_sale");
      case "paused":
        return task.status === "paused" || !task.enabled;
      case "found":
        return task.status === "found";
      case "error":
        return task.status === "error" || task.status === "blocked";
      default:
        return true;
    }
  });
});

interface UnifiedLogRow extends WatchLogEntry {
  source: "後台" | "分頁";
}

const allLogs = computed<UnifiedLogRow[]>(() => {
  const bg: UnifiedLogRow[] = (adminOverview.value?.logs ?? []).map((entry) => ({
    ...entry,
    source: "後台",
  }));
  const local: UnifiedLogRow[] = watchLogs.value.map((entry) => ({
    ...entry,
    source: "分頁",
  }));
  return [...bg, ...local];
});

const filteredLogs = computed(() => {
  const kw = logKeyword.value.trim().toLowerCase();
  return allLogs.value.filter((entry) => {
    if (logSourceFilter.value !== "all" && entry.source !== logSourceFilter.value) {
      return false;
    }
    if (logLevelFilter.value !== "all" && entry.level !== logLevelFilter.value) {
      return false;
    }
    if (kw) {
      const hay = `${entry.time} ${entry.taskId} ${entry.level} ${entry.user || ""} ${entry.ip || ""} ${entry.text}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
});

const effectiveMinInterval = computed(() =>
  adminOverview.value?.minWatchIntervalSec ?? settings.minWatchIntervalSec ?? 5,
);

const activeTaskCount = computed(
  () => allTasks.value.filter(({ task }) => task.enabled).length,
);

const permissionCatalog = computed<PermissionItem[]>(() =>
  adminOverview.value?.permissionCatalog?.length
    ? adminOverview.value.permissionCatalog
    : [
        { key: "query:use", label: "使用前台查詢功能" },
        { key: "watcher:create", label: "建立與操作盯票任務" },
        { key: "push:subscribe", label: "訂閱 Web Push 關頁通知" },
        { key: "admin:access", label: "存取管理員控制台" },
      ],
);

const managedUsers = computed<AuthUser[]>(() => adminOverview.value?.users ?? []);

const filteredUsers = computed<AuthUser[]>(() => {
  const kw = userSearchKeyword.value.trim().toLowerCase();
  if (!kw) return managedUsers.value;
  return managedUsers.value.filter((u) => {
    const hay = `${u.username} ${u.displayName} ${u.email} ${u.provider} ${u.role} ${u.groups.join(" ")}`.toLowerCase();
    return hay.includes(kw);
  });
});

const defaultCallbackUrl = computed(() =>
  typeof window !== "undefined" ? `${window.location.origin}/api/auth/callback` : "/api/auth/callback",
);

function syncAuthConfigForm(cfg: AdminOverviewResponse["authConfig"] | undefined) {
  if (!cfg) return;
  accessModeInput.value = cfg.accessMode;
  allowLocalLoginInput.value = cfg.allowLocalLogin;
  allowSelfRegisterInput.value = cfg.allowSelfRegister;
  oidcEnabledInput.value = cfg.oidcEnabled;
  proxyHeaderEnabledInput.value = cfg.proxyHeaderEnabled;
  issuerUrlInput.value = cfg.issuerUrl;
  clientIdInput.value = cfg.clientId;
  clientSecretInput.value = "";
  clearClientSecretInput.value = false;
  redirectUriInput.value = cfg.redirectUri;
  scopesInput.value = cfg.scopes || "openid profile email groups";
  adminGroupInput.value = cfg.adminGroup || "authentik Admins";
  authConfigDirty.value = false;
}

function permissionLabel(key: PermissionKey): string {
  switch (key) {
    case "query:use":
      return "查詢";
    case "watcher:create":
      return "盯票";
    case "push:subscribe":
      return "推播";
    case "admin:access":
      return "管理員";
    default:
      return key;
  }
}

function applyRoleDefaults(role: "user" | "admin") {
  userFormRole.value = role;
  userFormPermissions.value =
    role === "admin"
      ? ["query:use", "watcher:create", "push:subscribe", "admin:access"]
      : ["query:use", "watcher:create", "push:subscribe"];
}

function openCreateUserDialog() {
  userDialogMode.value = "create";
  editingUserId.value = "";
  userFormUsername.value = "";
  userFormDisplayName.value = "";
  userFormEmail.value = "";
  userFormPassword.value = "";
  userFormEnabled.value = true;
  applyRoleDefaults("user");
  userDialogError.value = "";
  userDialogOpen.value = true;
}

function openEditUserDialog(user: AuthUser) {
  userDialogMode.value = "edit";
  editingUserId.value = user.id;
  userFormUsername.value = user.username;
  userFormDisplayName.value = user.displayName;
  userFormEmail.value = user.email;
  userFormPassword.value = "";
  userFormRole.value = user.role;
  userFormEnabled.value = user.enabled;
  userFormPermissions.value = [...user.permissions];
  userDialogError.value = "";
  userDialogOpen.value = true;
}

async function handleSaveUserDialog() {
  userDialogError.value = "";
  errorMsg.value = "";
  noticeMsg.value = "";
  savingUser.value = true;
  try {
    if (userDialogMode.value === "create") {
      await createAdminUser(
        {
          username: userFormUsername.value.trim(),
          displayName: userFormDisplayName.value.trim(),
          email: userFormEmail.value.trim(),
          password: userFormPassword.value,
          role: userFormRole.value,
          permissions: userFormPermissions.value,
          enabled: userFormEnabled.value,
        },
        adminPassword.value,
      );
      noticeMsg.value = `已建立使用者「${userFormUsername.value.trim()}」。`;
    } else {
      await updateAdminUser(
        editingUserId.value,
        {
          displayName: userFormDisplayName.value.trim(),
          email: userFormEmail.value.trim(),
          role: userFormRole.value,
          permissions: userFormPermissions.value,
          enabled: userFormEnabled.value,
          newPassword: userFormPassword.value ? userFormPassword.value : undefined,
        },
        adminPassword.value,
      );
      noticeMsg.value = `已更新使用者「${userFormUsername.value}」權限與設定。`;
    }
    userDialogOpen.value = false;
    await refreshAdmin(true);
    await refreshAuthSession();
  } catch (err) {
    userDialogError.value = err instanceof Error ? err.message : String(err);
  } finally {
    savingUser.value = false;
  }
}

async function handleQuickToggleUserEnabled(user: AuthUser) {
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await updateAdminUser(user.id, { enabled: !user.enabled }, adminPassword.value);
    noticeMsg.value = `已將「${user.username}」${!user.enabled ? "啟用" : "停用"}。`;
    await refreshAdmin(true);
    await refreshAuthSession();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleDeleteUser(user: AuthUser) {
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await deleteAdminUser(user.id, adminPassword.value);
    noticeMsg.value = `已刪除使用者「${user.username}」。`;
    await refreshAdmin(true);
    await refreshAuthSession();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleSaveAuthConfig() {
  errorMsg.value = "";
  noticeMsg.value = "";
  savingAuthConfig.value = true;
  try {
    const res = await updateAdminAuthConfig(
      {
        accessMode: accessModeInput.value,
        allowLocalLogin: allowLocalLoginInput.value,
        allowSelfRegister: allowSelfRegisterInput.value,
        oidcEnabled: oidcEnabledInput.value,
        proxyHeaderEnabled: proxyHeaderEnabledInput.value,
        issuerUrl: issuerUrlInput.value.trim(),
        clientId: clientIdInput.value.trim(),
        ...(clearClientSecretInput.value
          ? { clearClientSecret: true }
          : clientSecretInput.value.trim()
            ? { clientSecret: clientSecretInput.value.trim() }
            : {}),
        redirectUri: redirectUriInput.value.trim(),
        scopes: scopesInput.value.trim(),
        adminGroup: adminGroupInput.value.trim(),
      },
      adminPassword.value,
    );
    syncAuthConfigForm(res.authConfig);
    await refreshAdmin(true);
    await refreshAuthSession();
    noticeMsg.value =
      res.authConfig.accessMode === "authenticated_only"
        ? "已更新驗證設定：目前僅限已登入使用者存取服務。"
        : "已更新驗證設定：目前已開放所有人存取服務。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    savingAuthConfig.value = false;
  }
}

async function refreshAdmin(silent = false) {
  if (!silent) {
    loading.value = true;
    errorMsg.value = "";
  }
  try {
    const overview = await getAdminOverview(adminPassword.value);
    bgOnline.value = true;
    authRequired.value = overview.authRequired;
    authenticated.value = overview.authenticated;
    adminOverview.value = overview;
    settings.minWatchIntervalSec = overview.minWatchIntervalSec;
    if (!savingConfig.value) {
      minIntervalInput.value = overview.minWatchIntervalSec;
    }
    if (!authConfigDirty.value && !savingAuthConfig.value) {
      syncAuthConfigForm(overview.authConfig);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("密碼驗證") || msg.includes("管理員") || msg.includes("驗證")) {
      bgOnline.value = true;
      authRequired.value = true;
      authenticated.value = false;
      adminOverview.value = null;
    } else {
      bgOnline.value = false;
      authenticated.value = false;
      adminOverview.value = null;
      if (!silent) {
        errorMsg.value = "";
      }
    }
  } finally {
    if (!silent) {
      loading.value = false;
    }
  }
}

async function handleAdminLogin() {
  authError.value = "";
  loading.value = true;
  try {
    await verifyAdminLogin(adminPasswordInput.value);
    adminPassword.value = adminPasswordInput.value;
    adminPasswordInput.value = "";
    authenticated.value = true;
    await refreshAdmin();
  } catch (err) {
    authError.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

function handleAdminLogout() {
  adminPassword.value = "";
  adminPasswordInput.value = "";
  authenticated.value = false;
  adminOverview.value = null;
  noticeMsg.value = "";
  errorMsg.value = "";
}

async function handleSaveMinInterval() {
  errorMsg.value = "";
  noticeMsg.value = "";
  savingConfig.value = true;
  try {
    const targetMin = Math.floor(Number(minIntervalInput.value));
    if (!Number.isFinite(targetMin) || targetMin < 1 || targetMin > 3600) {
      throw new Error("最短盯票秒數須介於 1 至 3600 秒之間");
    }
    const localRes = setMinWatchIntervalSec(targetMin);
    if (bgOnline.value) {
      const serverRes = await updateAdminConfig(
        { minWatchIntervalSec: targetMin },
        adminPassword.value,
      );
      await refreshAdmin(true);
      const totalAdjusted = serverRes.adjustedTasks + localRes.adjustedCount;
      noticeMsg.value = `已將最短盯票秒數限制更新為 ${serverRes.minWatchIntervalSec} 秒${totalAdjusted > 0 ? `，並同步上調 ${totalAdjusted} 個現有任務` : ""}。`;
    } else {
      noticeMsg.value = `已在目前瀏覽器套用最短盯票秒數限制：${localRes.minSec} 秒${localRes.adjustedCount > 0 ? `（已調整 ${localRes.adjustedCount} 個分頁任務）` : ""}。`;
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    savingConfig.value = false;
  }
}

async function handleTaskCheck(taskId: string, isBg: boolean) {
  errorMsg.value = "";
  try {
    if (isBg) {
      await adminCheckBgTaskNow(taskId, adminPassword.value);
      await refreshAdmin(true);
    } else {
      await runWatchCheckNow(taskId);
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleTaskToggle(taskId: string, isBg: boolean) {
  errorMsg.value = "";
  try {
    if (isBg) {
      await adminToggleBgTask(taskId, adminPassword.value);
      await refreshAdmin(true);
    } else {
      toggleWatchTask(taskId);
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleTaskDelete(taskId: string, isBg: boolean) {
  errorMsg.value = "";
  try {
    if (isBg) {
      await adminDeleteBgTask(taskId, adminPassword.value);
      await refreshAdmin(true);
    } else {
      removeWatchTask(taskId);
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleClearAllLogs() {
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    clearWatchLogs();
    if (bgOnline.value && authenticated.value) {
      await clearAdminLogs(adminPassword.value);
      await refreshAdmin(true);
    }
    noticeMsg.value = "已清除日誌紀錄。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

onMounted(() => {
  void refreshAdmin();
  pollTimer = setInterval(() => {
    if (autoRefresh.value && bgOnline.value && authenticated.value) {
      void refreshAdmin(true);
    }
  }, 5000);
});

onUnmounted(() => {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});
</script>

<template>
  <div class="d-flex flex-column ga-4">
    <!-- Top Header & Status -->
    <v-card class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-3">
        <div>
          <div class="d-flex flex-wrap align-center ga-2 mb-1">
            <span class="text-h6 font-weight-bold d-inline-flex align-center ga-1">
              <v-icon color="primary" size="small">ua:shield</v-icon>
              管理員控制台
            </span>
            <v-chip
              size="small"
              :color="bgOnline ? 'success' : 'warning'"
              variant="flat"
              :prepend-icon="bgOnline ? 'ua:server' : 'ua:monitor'"
            >
              {{ bgOnline ? "後台伺服器線上" : "僅前端分頁模式（未偵測到 /api/admin）" }}
            </v-chip>
            <v-chip
              v-if="adminOverview?.health"
              size="small"
              color="secondary"
              variant="tonal"
              prepend-icon="ua:clock"
            >
              已運行 {{ formatUptime(adminOverview.health.uptimeSec) }}
            </v-chip>
          </div>
          <div class="text-body-2 text-medium-emphasis">
            管理服務開放對象（公開或僅限登入者）、Authentik SSO、使用者與細項權限、最短盯票秒數限制與系統執行日誌。
          </div>
        </div>

        <div class="d-flex flex-wrap align-center ga-2">
          <v-switch
            v-if="authenticated"
            v-model="autoRefresh"
            color="primary"
            label="5秒自動更新"
            density="compact"
            hide-details
          />
          <v-btn
            variant="tonal"
            color="primary"
            prepend-icon="ua:refresh"
            :loading="loading"
            @click="refreshAdmin(false)"
          >
            重新整理
          </v-btn>
          <v-btn
            v-if="authenticated"
            variant="tonal"
            color="warning"
            prepend-icon="ua:lock"
            @click="handleAdminLogout"
          >
            登出後台
          </v-btn>
          <v-btn
            variant="text"
            @click="emit('exit-admin')"
          >
            返回前台查詢
          </v-btn>
        </div>
      </div>

      <!-- Mandatory Server Admin Password Gate -->
      <v-card v-if="!authenticated" variant="outlined" class="pa-4 mt-4">
        <template v-if="!bgOnline">
          <div class="text-subtitle-1 font-weight-bold mb-1">
            <v-icon class="mr-1" color="warning">ua:wifiOff</v-icon>
            無法連線至後台驗證服務
          </div>
          <div class="text-body-2 text-medium-emphasis">
            管理員登入與控制功能需要後台伺服器運行中（請先執行 <code>pnpm start</code> 或 <code>pnpm server</code>，並由啟動訊息或 <code>ADMIN_PASSWORD</code> 取得密碼）。
          </div>
        </template>
        <template v-else>
          <div class="text-subtitle-1 font-weight-bold mb-2">
            <v-icon class="mr-1" color="warning">ua:lock</v-icon>
            管理員身分驗證
          </div>
          <div class="text-body-2 text-medium-emphasis mb-3">
            請輸入環境變數 <code>ADMIN_PASSWORD</code> 或伺服器啟動時產生的管理員密碼後再進入控制台。
          </div>
          <v-row dense class="align-center">
            <v-col cols="12" sm="8" md="6">
              <v-text-field
                v-model="adminPasswordInput"
                label="輸入管理員密碼"
                type="password"
                prepend-inner-icon="ua:key"
                hide-details
                @keyup.enter="handleAdminLogin"
              />
            </v-col>
            <v-col cols="12" sm="4" md="3">
              <v-btn color="primary" block :loading="loading" @click="handleAdminLogin">
                驗證進入後台
              </v-btn>
            </v-col>
          </v-row>
          <v-alert v-if="authError" type="error" variant="tonal" density="compact" class="mt-3">
            {{ authError }}
          </v-alert>
        </template>
      </v-card>

      <v-alert v-if="noticeMsg" type="success" variant="tonal" density="compact" class="mt-3" closable @click:close="noticeMsg = ''">
        {{ noticeMsg }}
      </v-alert>
      <v-alert v-if="errorMsg" type="error" variant="tonal" density="compact" class="mt-3" closable @click:close="errorMsg = ''">
        {{ errorMsg }}
      </v-alert>
    </v-card>

    <template v-if="authenticated">
    <v-card class="px-2">
      <v-tabs v-model="adminTab" color="primary" show-arrows>
        <v-tab value="overview" prepend-icon="ua:activity">總覽與盯票</v-tab>
        <v-tab value="users" prepend-icon="ua:users">
          使用者與權限 ({{ managedUsers.length }})
        </v-tab>
        <v-tab value="auth" prepend-icon="ua:key">SSO 與開放控制</v-tab>
        <v-tab value="logs" prepend-icon="ua:fileText">系統 Log ({{ allLogs.length }})</v-tab>
      </v-tabs>
    </v-card>

    <template v-if="adminTab === 'overview'">
    <!-- Summary KPI Cards -->
    <v-row dense>
      <v-col cols="6" sm="3">
        <v-card class="pa-4" variant="tonal" color="primary">
          <div class="text-caption">執行中 / 全部盯票任務</div>
          <div class="text-h5 font-weight-bold mt-1">
            {{ activeTaskCount }} / {{ allTasks.length }}
          </div>
        </v-card>
      </v-col>
      <v-col cols="6" sm="3">
        <v-card class="pa-4" variant="tonal" :color="accessModeInput === 'authenticated_only' ? 'warning' : 'success'">
          <div class="text-caption">服務開放模式</div>
          <div class="text-h6 font-weight-bold mt-1">
            {{ adminOverview?.authConfig?.accessMode === "authenticated_only" ? "僅限已登入者" : "公開開放" }}
          </div>
        </v-card>
      </v-col>
      <v-col cols="6" sm="3">
        <v-card class="pa-4" variant="tonal" color="info">
          <div class="text-caption">已註冊使用者 / 訂閱裝置</div>
          <div class="text-h5 font-weight-bold mt-1">
            {{ managedUsers.length }} 人 / {{ adminOverview?.health.subscriptionCount ?? 0 }} 台
          </div>
        </v-card>
      </v-col>
      <v-col cols="6" sm="3">
        <v-card class="pa-4" variant="tonal" color="secondary">
          <div class="text-caption">最短盯票 / 累積日誌</div>
          <div class="text-h6 font-weight-bold mt-1">{{ effectiveMinInterval }} 秒 / {{ allLogs.length }} 筆</div>
        </v-card>
      </v-col>
    </v-row>

    <!-- Policy Configuration: Minimum Watch Interval -->
    <v-card class="pa-4">
      <div class="text-subtitle-1 font-weight-bold mb-1">
        <v-icon class="mr-1" color="warning">ua:settings2</v-icon>
        限制最短盯票秒數
      </div>
      <div class="text-body-2 text-medium-emphasis mb-3">
        設定全域允許的最短檢查間隔（1 ~ 3600 秒）。設定生效後，新增低於此秒數的盯票任務將被拒絕，現有間隔較短的任務也會自動上調至此秒數。
      </div>

      <v-row dense class="align-center">
        <v-col cols="12" sm="5" md="4">
          <v-text-field
            v-model.number="minIntervalInput"
            type="number"
            min="1"
            max="3600"
            label="最短盯票間隔（秒）"
            prepend-inner-icon="ua:activity"
            suffix="秒"
          />
        </v-col>
        <v-col cols="12" sm="7" md="5">
          <div class="d-flex flex-wrap align-center ga-2 mb-3 mb-sm-0">
            <span class="text-caption text-medium-emphasis">快速預設：</span>
            <v-chip
              v-for="sec in [5, 15, 30, 60, 120]"
              :key="sec"
              size="small"
              :color="minIntervalInput === sec ? 'primary' : 'default'"
              :variant="minIntervalInput === sec ? 'flat' : 'tonal'"
              @click="minIntervalInput = sec"
            >
              {{ sec }} 秒
            </v-chip>
          </div>
        </v-col>
        <v-col cols="12" md="3" class="d-flex justify-end">
          <v-btn
            color="warning"
            block
            size="large"
            prepend-icon="ua:save"
            :loading="savingConfig"
            :disabled="authRequired && !authenticated"
            @click="handleSaveMinInterval"
          >
            套用秒數限制
          </v-btn>
        </v-col>
      </v-row>
    </v-card>

    <!-- Existing Watch Tasks Monitor -->
    <v-card class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-3">
        <div class="text-subtitle-1 font-weight-bold">
          <v-icon class="mr-1" color="primary">ua:clipboard</v-icon>
          現有盯票任務（共 {{ filteredTasks.length }} 筆）
        </div>
        <v-btn-toggle v-model="taskStatusFilter" mandatory density="compact" color="primary" variant="outlined">
          <v-btn value="all" size="small">全部</v-btn>
          <v-btn value="active" size="small">運行中</v-btn>
          <v-btn value="found" size="small">已有票</v-btn>
          <v-btn value="paused" size="small">暫停</v-btn>
          <v-btn value="error" size="small">異常</v-btn>
        </v-btn-toggle>
      </div>

      <v-alert v-if="filteredTasks.length === 0" type="info" variant="tonal">
        目前沒有符合篩選條件的盯票任務。
      </v-alert>

      <div v-else>
        <v-table density="compact" class="d-none d-md-block border rounded" hover>
          <thead>
            <tr>
              <th>來源 / ID</th>
              <th>路線與日期</th>
              <th>指定車次</th>
              <th>間隔</th>
              <th>狀態</th>
              <th>次數 / 最後檢查</th>
              <th>最近訊息</th>
              <th>管理操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="{ task, isBg } in filteredTasks" :key="`${isBg ? 'bg' : 'tab'}-${task.id}`">
              <td>
                <div class="d-flex flex-column ga-1 py-1">
                  <v-chip size="x-small" :color="isBg ? 'success' : 'secondary'" variant="tonal" class="align-self-start">
                    {{ isBg ? "後台" : "分頁" }}
                  </v-chip>
                  <code class="text-caption text-medium-emphasis">{{ task.id }}</code>
                </div>
              </td>
              <td>
                <div class="font-weight-medium">
                  {{ getStationName(task.fromStation) }} → {{ getStationName(task.toStation) }}
                </div>
                <div class="text-caption text-medium-emphasis">
                  {{ task.date }} {{ task.startTime }}~{{ task.endTime }} · {{ task.ticketCount }}張
                </div>
              </td>
              <td>{{ task.trainNos.length ? task.trainNos.join(", ") : "不限" }}</td>
              <td class="font-weight-bold">{{ task.intervalSec }}s</td>
              <td>
                <v-chip
                  size="x-small"
                  :color="statusMeta(task.status).color"
                  variant="flat"
                  :prepend-icon="statusMeta(task.status).icon"
                >
                  {{ statusMeta(task.status).label }}
                </v-chip>
              </td>
              <td>
                <div>{{ task.checkCount }} 次</div>
                <div class="text-caption text-medium-emphasis">{{ task.lastCheckedAt || "尚未" }}</div>
              </td>
              <td style="max-width: 240px;">
                <span class="text-caption">{{ task.lastError || task.lastMessage }}</span>
              </td>
              <td>
                <div class="d-flex flex-wrap ga-1 py-1">
                  <v-btn size="x-small" variant="tonal" color="primary" @click="handleTaskCheck(task.id, isBg)">
                    檢查
                  </v-btn>
                  <v-btn
                    size="x-small"
                    variant="tonal"
                    :color="task.enabled ? 'warning' : 'success'"
                    @click="handleTaskToggle(task.id, isBg)"
                  >
                    {{ task.enabled ? "暫停" : "恢復" }}
                  </v-btn>
                  <v-btn size="x-small" variant="tonal" color="error" @click="handleTaskDelete(task.id, isBg)">
                    刪除
                  </v-btn>
                </div>
              </td>
            </tr>
          </tbody>
        </v-table>

        <div class="d-md-none d-flex flex-column ga-3">
          <v-card
            v-for="{ task, isBg } in filteredTasks"
            :key="`mobile-${isBg ? 'bg' : 'tab'}-${task.id}`"
            variant="outlined"
            class="pa-3"
          >
            <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-2">
              <div class="d-flex align-center ga-1">
                <v-chip size="x-small" :color="isBg ? 'success' : 'secondary'" variant="tonal">
                  {{ isBg ? "後台" : "分頁" }}
                </v-chip>
                <v-chip
                  size="x-small"
                  :color="statusMeta(task.status).color"
                  variant="flat"
                  :prepend-icon="statusMeta(task.status).icon"
                >
                  {{ statusMeta(task.status).label }}
                </v-chip>
              </div>
              <span class="text-caption font-weight-bold">間隔 {{ task.intervalSec }}s</span>
            </div>

            <div class="font-weight-bold mb-1">
              {{ getStationName(task.fromStation) }}({{ task.fromStation }}) →
              {{ getStationName(task.toStation) }}({{ task.toStation }})
            </div>
            <div class="text-caption text-medium-emphasis mb-1">
              {{ task.date }} {{ task.startTime }}~{{ task.endTime }} ·
              {{ task.trainNos.length ? `車次 ${task.trainNos.join(", ")}` : "全部車次" }} ·
              {{ task.ticketCount }} 張
            </div>
            <div class="text-caption text-medium-emphasis mb-2">
              ID: <code>{{ task.id }}</code> · 已檢查 {{ task.checkCount }} 次 ({{ task.lastCheckedAt || "尚未" }})
            </div>
            <div class="text-body-2 mb-2">{{ task.lastError || task.lastMessage }}</div>

            <div class="d-flex flex-wrap ga-2">
              <v-btn size="small" variant="tonal" color="primary" @click="handleTaskCheck(task.id, isBg)">
                立即檢查
              </v-btn>
              <v-btn
                size="small"
                variant="tonal"
                :color="task.enabled ? 'warning' : 'success'"
                @click="handleTaskToggle(task.id, isBg)"
              >
                {{ task.enabled ? "暫停" : "恢復" }}
              </v-btn>
              <v-btn size="small" variant="tonal" color="error" @click="handleTaskDelete(task.id, isBg)">
                刪除
              </v-btn>
            </div>
          </v-card>
        </div>
      </div>
    </v-card>
    </template>

    <!-- User & Permission Management -->
    <v-card v-if="adminTab === 'users'" class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-3">
        <div>
          <div class="text-subtitle-1 font-weight-bold d-inline-flex align-center ga-1">
            <v-icon color="primary">ua:users</v-icon>
            使用者與權限管理
          </div>
          <div class="text-body-2 text-medium-emphasis">
            管理透過 Authentik SSO 首次登入自動建立的帳號與本地帳號，可調整角色、單獨停用或細部指派功能權限。
          </div>
        </div>
        <v-btn color="primary" prepend-icon="ua:userPlus" @click="openCreateUserDialog">
          新增本地使用者
        </v-btn>
      </div>

      <v-text-field
        v-model="userSearchKeyword"
        label="搜尋帳號、顯示名稱、Email、群組或來源"
        prepend-inner-icon="ua:searchToX"
        clearable
        hide-details
        class="mb-3"
      />

      <v-alert v-if="filteredUsers.length === 0" type="info" variant="tonal">
        目前尚無符合條件的使用者紀錄（Authentik SSO 使用者於首次登入後會自動出現於此）。
      </v-alert>

      <div v-else>
        <v-table density="compact" class="d-none d-md-block border rounded" hover>
          <thead>
            <tr>
              <th>帳號 / 名稱</th>
              <th>來源 / 群組</th>
              <th>角色</th>
              <th>狀態</th>
              <th>細項權限</th>
              <th>最後登入</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="user in filteredUsers" :key="user.id">
              <td>
                <div class="font-weight-bold">{{ user.displayName || user.username }}</div>
                <div class="text-caption text-medium-emphasis">
                  @{{ user.username }}<span v-if="user.email"> · {{ user.email }}</span>
                </div>
              </td>
              <td>
                <div class="d-flex flex-wrap ga-1 py-1">
                  <v-chip
                    size="x-small"
                    :color="user.provider === 'authentik' ? 'info' : 'secondary'"
                    variant="tonal"
                  >
                    {{ user.provider === "authentik" ? "Authentik SSO" : "本地帳號" }}
                  </v-chip>
                  <v-chip
                    v-for="grp in user.groups.slice(0, 3)"
                    :key="grp"
                    size="x-small"
                    variant="outlined"
                  >
                    {{ grp }}
                  </v-chip>
                </div>
              </td>
              <td>
                <v-chip size="x-small" :color="user.role === 'admin' ? 'warning' : 'default'" variant="flat">
                  {{ user.role === "admin" ? "管理員" : "一般用戶" }}
                </v-chip>
              </td>
              <td>
                <v-chip size="x-small" :color="user.enabled ? 'success' : 'error'" variant="tonal">
                  {{ user.enabled ? "啟用中" : "已停用" }}
                </v-chip>
              </td>
              <td>
                <div class="d-flex flex-wrap ga-1 py-1">
                  <v-chip
                    v-for="perm in user.permissions"
                    :key="perm"
                    size="x-small"
                    color="primary"
                    variant="tonal"
                  >
                    {{ permissionLabel(perm) }}
                  </v-chip>
                </div>
              </td>
              <td class="text-caption text-medium-emphasis">
                {{ user.lastLoginAt || "尚未登入" }}
              </td>
              <td>
                <div class="d-flex flex-wrap ga-1 py-1">
                  <v-btn size="x-small" variant="tonal" color="primary" prepend-icon="ua:edit" @click="openEditUserDialog(user)">
                    權限
                  </v-btn>
                  <v-btn
                    size="x-small"
                    variant="tonal"
                    :color="user.enabled ? 'warning' : 'success'"
                    @click="handleQuickToggleUserEnabled(user)"
                  >
                    {{ user.enabled ? "停用" : "啟用" }}
                  </v-btn>
                  <v-btn size="x-small" variant="tonal" color="error" @click="handleDeleteUser(user)">
                    刪除
                  </v-btn>
                </div>
              </td>
            </tr>
          </tbody>
        </v-table>

        <div class="d-md-none d-flex flex-column ga-3">
          <v-card v-for="user in filteredUsers" :key="`m-${user.id}`" variant="outlined" class="pa-3">
            <div class="d-flex align-center justify-space-between ga-2 mb-1">
              <div class="font-weight-bold">{{ user.displayName || user.username }} (@{{ user.username }})</div>
              <v-chip size="x-small" :color="user.enabled ? 'success' : 'error'" variant="tonal">
                {{ user.enabled ? "啟用" : "停用" }}
              </v-chip>
            </div>
            <div class="d-flex flex-wrap ga-1 mb-2">
              <v-chip size="x-small" :color="user.provider === 'authentik' ? 'info' : 'secondary'" variant="tonal">
                {{ user.provider === "authentik" ? "Authentik SSO" : "本地" }}
              </v-chip>
              <v-chip size="x-small" :color="user.role === 'admin' ? 'warning' : 'default'" variant="flat">
                {{ user.role === "admin" ? "管理員" : "一般用戶" }}
              </v-chip>
              <v-chip v-for="perm in user.permissions" :key="perm" size="x-small" color="primary" variant="tonal">
                {{ permissionLabel(perm) }}
              </v-chip>
            </div>
            <div class="text-caption text-medium-emphasis mb-2">
              最後登入：{{ user.lastLoginAt || "尚未登入" }}
            </div>
            <div class="d-flex flex-wrap ga-2">
              <v-btn size="small" variant="tonal" color="primary" @click="openEditUserDialog(user)">編輯權限</v-btn>
              <v-btn size="small" variant="tonal" :color="user.enabled ? 'warning' : 'success'" @click="handleQuickToggleUserEnabled(user)">
                {{ user.enabled ? "停用" : "啟用" }}
              </v-btn>
              <v-btn size="small" variant="tonal" color="error" @click="handleDeleteUser(user)">刪除</v-btn>
            </div>
          </v-card>
        </div>
      </div>
    </v-card>

    <!-- Access Control & Authentik SSO Settings -->
    <v-card v-if="adminTab === 'auth'" class="pa-4">
      <div class="text-subtitle-1 font-weight-bold mb-1 d-inline-flex align-center ga-1">
        <v-icon color="primary">ua:key</v-icon>
        存取開放模式與 Authentik SSO 設定
      </div>
      <div class="text-body-2 text-medium-emphasis mb-4">
        控制是否開放所有人使用或僅限已登入使用者，並設定 Authentik OAuth2 / OIDC 單一登入（SSO）。
      </div>

      <v-row dense>
        <v-col cols="12" md="6">
          <v-card variant="outlined" class="pa-3 h-100">
            <div class="text-subtitle-2 font-weight-bold mb-2">1. 服務存取控制模式</div>
            <v-radio-group
              v-model="accessModeInput"
              color="primary"
              hide-details
              @update:model-value="authConfigDirty = true"
            >
              <v-radio value="public">
                <template #label>
                  <div>
                    <div class="font-weight-medium">所有人皆可使用服務（公開模式）</div>
                    <div class="text-caption text-medium-emphasis">
                      未登入訪客也能查票與建立盯票；已登入者仍享有專屬身分與權限管理。
                    </div>
                  </div>
                </template>
              </v-radio>
              <v-radio value="authenticated_only" class="mt-2">
                <template #label>
                  <div>
                    <div class="font-weight-medium">僅限已登入使用者（受保護模式）</div>
                    <div class="text-caption text-medium-emphasis">
                      未登入訪客將看到登入閘道（Authentik SSO 或本地帳號），無法存取查詢與盯票 API。
                    </div>
                  </div>
                </template>
              </v-radio>
            </v-radio-group>

            <v-divider class="my-3" />

            <v-switch
              v-model="allowLocalLoginInput"
              color="primary"
              density="compact"
              hide-details
              label="允許使用系統本地帳號密碼登入"
              @update:model-value="authConfigDirty = true"
            />
            <v-switch
              v-model="allowSelfRegisterInput"
              color="primary"
              density="compact"
              hide-details
              label="開放訪客自行註冊本地帳號（否則僅能由管理員建立或 SSO 登入）"
              @update:model-value="authConfigDirty = true"
            />
          </v-card>
        </v-col>

        <v-col cols="12" md="6">
          <v-card variant="outlined" class="pa-3 h-100">
            <div class="text-subtitle-2 font-weight-bold mb-2">2. Authentik OIDC / Forward-Auth 設定</div>
            <v-switch
              v-model="oidcEnabledInput"
              color="primary"
              density="compact"
              hide-details
              label="啟用 Authentik OIDC 登入（Authorization Code + PKCE）"
              @update:model-value="authConfigDirty = true"
            />
            <v-switch
              v-model="proxyHeaderEnabledInput"
              color="info"
              density="compact"
              hide-details
              label="信任 Authentik Forward-Auth Proxy Headers (X-authentik-*)"
              @update:model-value="authConfigDirty = true"
            />

            <v-text-field
              v-model="issuerUrlInput"
              label="Authentik Issuer URL（例如 https://auth.example.com/application/o/tra/）"
              class="mt-3"
              density="compact"
              @update:model-value="authConfigDirty = true"
            />
            <v-text-field
              v-model="clientIdInput"
              label="Client ID"
              density="compact"
              @update:model-value="authConfigDirty = true"
            />
            <v-text-field
              v-model="clientSecretInput"
              :label="adminOverview?.authConfig?.hasClientSecret ? 'Client Secret（已設定，留空代表保留原值）' : 'Client Secret'"
              type="password"
              density="compact"
              @update:model-value="authConfigDirty = true"
            />
            <v-checkbox
              v-if="adminOverview?.authConfig?.hasClientSecret"
              v-model="clearClientSecretInput"
              label="清除現有的 Client Secret（改為純 Public PKCE Client）"
              density="compact"
              hide-details
              @update:model-value="authConfigDirty = true"
            />
            <v-text-field
              v-model="redirectUriInput"
              label="Redirect URI（選填；留空自動使用目前網域 Callback）"
              :hint="`Authentik Redirect URI 請填入：${defaultCallbackUrl}`"
              persistent-hint
              density="compact"
              class="mt-2"
              @update:model-value="authConfigDirty = true"
            />
            <v-row dense class="mt-2">
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="scopesInput"
                  label="OIDC Scopes"
                  density="compact"
                  @update:model-value="authConfigDirty = true"
                />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="adminGroupInput"
                  label="自動授予管理員的 Authentik 群組"
                  density="compact"
                  @update:model-value="authConfigDirty = true"
                />
              </v-col>
            </v-row>
          </v-card>
        </v-col>
      </v-row>

      <div class="d-flex flex-wrap justify-end ga-2 mt-4">
        <v-btn
          variant="text"
          :disabled="!authConfigDirty"
          @click="syncAuthConfigForm(adminOverview?.authConfig)"
        >
          還原未儲存變更
        </v-btn>
        <v-btn
          color="primary"
          size="large"
          prepend-icon="ua:save"
          :loading="savingAuthConfig"
          @click="handleSaveAuthConfig"
        >
          儲存開放控制與 SSO 設定
        </v-btn>
      </div>
    </v-card>

    <!-- System & Watcher Logs Viewer -->
    <v-card v-if="adminTab === 'logs'" class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-3">
        <div class="text-subtitle-1 font-weight-bold">
          <v-icon class="mr-1" color="secondary">ua:fileText</v-icon>
          系統與盯票 Log（顯示 {{ filteredLogs.length }} / {{ allLogs.length }} 筆）
        </div>
        <v-btn
          size="small"
          variant="tonal"
          color="error"
          prepend-icon="ua:trash2"
          :disabled="allLogs.length === 0 || (authRequired && !authenticated)"
          @click="handleClearAllLogs"
        >
          清除 Log
        </v-btn>
      </div>

      <v-row dense class="mb-3">
        <v-col cols="6" sm="3">
          <v-select
            v-model="logSourceFilter"
            :items="[
              { title: '全部來源', value: 'all' },
              { title: '後台伺服器', value: '後台' },
              { title: '瀏覽器分頁', value: '分頁' },
            ]"
            label="來源"
            hide-details
          />
        </v-col>
        <v-col cols="6" sm="3">
          <v-select
            v-model="logLevelFilter"
            :items="[
              { title: '全部等級', value: 'all' },
              { title: 'info', value: 'info' },
              { title: 'success', value: 'success' },
              { title: 'warning', value: 'warning' },
              { title: 'error', value: 'error' },
            ]"
            label="等級"
            hide-details
          />
        </v-col>
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="logKeyword"
            label="搜尋關鍵字（訊息 / 任務 ID / User / IP / 車次）"
            prepend-inner-icon="ua:searchToX"
            clearable
            hide-details
          />
        </v-col>
      </v-row>

      <v-alert v-if="filteredLogs.length === 0" type="info" variant="tonal">
        目前尚無符合條件的 Log 紀錄。
      </v-alert>

      <div v-else class="overflow-y-auto d-flex flex-column ga-2" style="max-height: 360px;">
        <v-sheet
          v-for="entry in filteredLogs"
          :key="`${entry.source}-${entry.id}`"
          border
          rounded
          class="pa-2 px-3"
        >
          <div class="d-flex flex-wrap align-center ga-2 mb-1">
            <span class="text-caption text-medium-emphasis font-weight-medium">{{ entry.time }}</span>
            <v-chip size="x-small" :color="entry.source === '後台' ? 'success' : 'secondary'" variant="outlined">
              {{ entry.source }}
            </v-chip>
            <v-chip size="x-small" :color="entry.level" variant="tonal">
              {{ entry.level }}
            </v-chip>
            <v-chip v-if="entry.user" size="x-small" color="primary" variant="tonal" prepend-icon="ua:user">
              {{ entry.user }}
            </v-chip>
            <v-chip v-if="entry.ip" size="x-small" color="info" variant="outlined" prepend-icon="ua:explore">
              {{ entry.ip }}
            </v-chip>
            <code class="text-caption text-medium-emphasis">{{ entry.taskId }}</code>
          </div>
          <div class="text-body-2">{{ entry.text }}</div>
        </v-sheet>
      </div>
    </v-card>
    </template>

    <!-- Create / Edit User Dialog -->
    <v-dialog v-model="userDialogOpen" max-width="560">
      <v-card class="pa-4">
        <div class="text-h6 font-weight-bold mb-3 d-flex align-center ga-2">
          <v-icon color="primary">{{ userDialogMode === "create" ? "ua:userPlus" : "ua:edit" }}</v-icon>
          <span>{{ userDialogMode === "create" ? "新增本地使用者" : `編輯使用者：${userFormUsername}` }}</span>
        </div>

        <v-row dense>
          <v-col cols="12" sm="6">
            <v-text-field
              v-model="userFormUsername"
              label="帳號名稱"
              :disabled="userDialogMode === 'edit'"
              density="compact"
            />
          </v-col>
          <v-col cols="12" sm="6">
            <v-text-field v-model="userFormDisplayName" label="顯示名稱" density="compact" />
          </v-col>
          <v-col cols="12">
            <v-text-field v-model="userFormEmail" label="Email（選填）" density="compact" />
          </v-col>
          <v-col cols="12">
            <v-text-field
              v-model="userFormPassword"
              :label="userDialogMode === 'create' ? '登入密碼（至少 6 碼）' : '重設本地密碼（選填，留空不變更）'"
              type="password"
              density="compact"
            />
          </v-col>
          <v-col cols="12" sm="6">
            <v-select
              v-model="userFormRole"
              label="角色"
              :items="[
                { title: '一般使用者 (user)', value: 'user' },
                { title: '管理員 (admin)', value: 'admin' },
              ]"
              density="compact"
              @update:model-value="applyRoleDefaults"
            />
          </v-col>
          <v-col cols="12" sm="6" class="d-flex align-center">
            <v-switch v-model="userFormEnabled" color="success" label="啟用帳號" hide-details density="compact" />
          </v-col>
        </v-row>

        <div class="text-subtitle-2 font-weight-bold mt-2 mb-1">細項功能權限</div>
        <div class="d-flex flex-column">
          <v-checkbox
            v-for="item in permissionCatalog"
            :key="item.key"
            v-model="userFormPermissions"
            :value="item.key"
            :label="`${item.label} (${item.key})`"
            density="compact"
            hide-details
          />
        </div>

        <v-alert v-if="userDialogError" type="error" variant="tonal" density="compact" class="mt-3">
          {{ userDialogError }}
        </v-alert>

        <div class="d-flex justify-end ga-2 mt-4">
          <v-btn variant="text" @click="userDialogOpen = false">取消</v-btn>
          <v-btn color="primary" :loading="savingUser" @click="handleSaveUserDialog">儲存</v-btn>
        </div>
      </v-card>
    </v-dialog>
  </div>
</template>
