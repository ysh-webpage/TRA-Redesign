<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useTheme } from "vuetify";
import AdminPanel from "@/components/AdminPanel.vue";
import DiscountPanel from "@/components/DiscountPanel.vue";
import PwaInstallDialog from "@/components/PwaInstallDialog.vue";
import SaleDatesPanel from "@/components/SaleDatesPanel.vue";
import SeatsPanel from "@/components/SeatsPanel.vue";
import StationsPanel from "@/components/StationsPanel.vue";
import TicketWatcherPanel from "@/components/TicketWatcherPanel.vue";
import TimetablePanel from "@/components/TimetablePanel.vue";
import TrainNoPanel from "@/components/TrainNoPanel.vue";
import UserAuthCard from "@/components/UserAuthCard.vue";
import { useTraApp } from "@/composables/useTraApp";
import { SUPPORTED_HASH_ALGOS } from "@/lib/crypto";
import { getStationName } from "@/lib/stations";
import { DIRECT_BASE_URL, PROXY_BASE_URL } from "@/lib/traClient";

const theme = useTheme();
const {
  settings,
  authSession,
  refreshAuthSession,
  signOutUser,
  sharedQuery,
  latestSaleWindow,
  activeWatchCount,
  foundWatchCount,
  bannerAlert,
  clearFoundBadge,
} = useTraApp();

const activeTab = ref<
  "timetable" | "seats" | "watcher" | "train" | "discount" | "sale-dates" | "stations"
>("timetable");
const settingsDrawer = ref(false);
const pwaDialog = ref(false);
const loginDialog = ref(false);

function detectAdminRoute(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.pathname === "/admin" || window.location.hash === "#admin";
}

const isAdminRoute = ref(detectAdminRoute());

function syncAdminRoute() {
  isAdminRoute.value = detectAdminRoute();
}

function exitAdminRoute() {
  if (typeof window !== "undefined") {
    if (window.location.pathname === "/admin") {
      window.history.pushState({}, "", "/");
    } else if (window.location.hash === "#admin") {
      window.location.hash = "";
    }
  }
  isAdminRoute.value = false;
}

onMounted(() => {
  window.addEventListener("popstate", syncAdminRoute);
  window.addEventListener("hashchange", syncAdminRoute);
  void refreshAuthSession();
});

function openAdminRoute() {
  if (typeof window !== "undefined") {
    window.history.pushState({}, "", "/admin");
  }
  isAdminRoute.value = true;
}

function goHome() {
  exitAdminRoute();
  activeTab.value = "timetable";
  settingsDrawer.value = false;
  pwaDialog.value = false;
  loginDialog.value = false;
  if (typeof window !== "undefined") {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

const serviceBlockedByLogin = computed(
  () =>
    !isAdminRoute.value &&
    authSession.backendAvailable &&
    authSession.accessMode === "authenticated_only" &&
    !authSession.authenticated,
);

onUnmounted(() => {
  window.removeEventListener("popstate", syncAdminRoute);
  window.removeEventListener("hashchange", syncAdminRoute);
});

const baseUrlPresets = [
  { title: "Vite Proxy (/api/tra → trc.com.tw，建議瀏覽器使用)", value: PROXY_BASE_URL },
  { title: "官方直連 (https://www.trc.com.tw/tra-tip-web/ptr)", value: DIRECT_BASE_URL },
];

const isDark = computed(() => theme.global.current.value.dark);

function toggleTheme() {
  theme.global.name.value = isDark.value ? "traLight" : "traDark";
}
</script>

<template>
  <v-app>
    <v-app-bar color="primary" elevation="2">
      <v-app-bar-title class="font-weight-bold">
        <a
          href="/"
          class="d-inline-flex align-center ga-2 text-decoration-none text-white"
          title="回到首頁"
          @click.prevent="goHome"
        >
          <v-icon>mdi-train-car</v-icon>
          <span>TRA Redesign</span>
          <v-chip size="x-small" color="white" variant="outlined" class="d-none d-sm-inline-flex">
            Vuetify 3 · e訂通復刻版
          </v-chip>
        </a>
      </v-app-bar-title>

      <template #append>
        <div class="d-flex align-center ga-1 mr-2">
          <v-chip
            v-if="settings.dryRun"
            size="small"
            color="warning"
            variant="flat"
            prepend-icon="ua:visibility"
          >
            Dry-Run
          </v-chip>
          <v-chip
            v-if="settings.demoMock"
            size="small"
            color="info"
            variant="flat"
            prepend-icon="ua:box"
          >
            離線模擬資料
          </v-chip>
          <v-chip
            v-if="settings.skipDateCheck"
            size="small"
            color="error"
            variant="flat"
            prepend-icon="ua:calendar"
          >
            略過日期檢查
          </v-chip>

          <v-btn
            icon="ua:smartphone"
            title="安裝為手機 / 桌面 App (PWA)"
            @click="pwaDialog = true"
          />
          <v-btn
            :icon="isDark ? 'ua:sun' : 'ua:moon'"
            :title="isDark ? '切換淺色主題' : '切換深色主題'"
            @click="toggleTheme"
          />
          <v-btn
            v-if="authSession.authenticated && authSession.user"
            variant="tonal"
            color="white"
            size="small"
            class="mr-1"
            prepend-icon="ua:user"
            @click="authSession.user.role === 'admin' ? openAdminRoute() : undefined"
          >
            {{ authSession.user.displayName }}
          </v-btn>
          <v-btn
            v-if="authSession.authenticated"
            icon="ua:logOut"
            title="登出"
            @click="signOutUser"
          />
          <v-btn
            v-else-if="authSession.backendAvailable && (authSession.ssoEnabled || authSession.allowLocalLogin)"
            prepend-icon="ua:logIn"
            variant="tonal"
            color="white"
            @click="loginDialog = true"
          >
            登入
          </v-btn>

          <v-btn
            prepend-icon="ua:settings"
            variant="tonal"
            color="white"
            @click="settingsDrawer = !settingsDrawer"
          >
            連線與參數
          </v-btn>
        </div>
      </template>

      <template v-if="!isAdminRoute && !serviceBlockedByLogin" #extension>
        <v-tabs v-model="activeTab" show-arrows bg-color="primary">
          <v-tab value="timetable" prepend-icon="ua:clock">班次時刻與優惠</v-tab>
          <v-tab value="seats" prepend-icon="ua:grid">剩餘座位</v-tab>
          <v-tab value="watcher" prepend-icon="ua:radio">
            盯票通知
            <v-badge
              v-if="foundWatchCount > 0 || activeWatchCount > 0"
              :content="foundWatchCount > 0 ? foundWatchCount : activeWatchCount"
              :color="foundWatchCount > 0 ? 'success' : 'warning'"
              inline
              class="ml-1"
            />
          </v-tab>
          <v-tab value="train" prepend-icon="ua:explore">車次動態</v-tab>
          <v-tab value="discount" prepend-icon="ua:percent">大學生折數</v-tab>
          <v-tab value="sale-dates" prepend-icon="ua:calendar">售票日期</v-tab>
          <v-tab value="stations" prepend-icon="ua:mapPin">車站代碼</v-tab>
        </v-tabs>
      </template>
    </v-app-bar>

    <v-navigation-drawer v-model="settingsDrawer" location="right" temporary width="380">
      <div class="pa-4">
        <div class="d-flex align-center justify-space-between mb-3">
          <span class="text-h6 font-weight-bold">API 連線與 CLI 對應參數</span>
          <v-btn icon="ua:error" variant="text" size="small" @click="settingsDrawer = false" />
        </div>

        <v-divider class="mb-4" />

        <v-combobox
          v-model="settings.baseUrl"
          :items="baseUrlPresets"
          item-title="title"
          item-value="value"
          :return-object="false"
          label="API Base URL"
          class="mb-3"
        />

        <v-select
          v-model="settings.hashAlgo"
          :items="[...SUPPORTED_HASH_ALGOS]"
          label="code Header 雜湊演算法 (--hash-algo)"
          class="mb-3"
        />

        <v-select
          v-model="settings.lang"
          :items="['zh-TW', 'en-US']"
          label="語系 (--lang)"
          class="mb-3"
        />

        <v-text-field
          v-model="settings.deviceId"
          label="裝置識別碼 UUID (--device-id)"
          class="mb-3"
        />

        <v-text-field
          v-model="settings.token"
          label="會員 JWT Token (--token)"
          type="password"
          class="mb-3"
        />

        <v-text-field
          v-model="settings.recaptchaToken"
          label="reCAPTCHA Token (--recaptcha-token)"
          class="mb-4"
        />

        <v-divider class="mb-3" />

        <v-switch
          v-model="settings.dryRun"
          color="warning"
          label="Dry-Run 模式（僅顯示 Payload，不送出請求）"
          hide-details
          class="mb-2"
        />
        <v-switch
          v-model="settings.skipDateCheck"
          color="error"
          label="略過執行前 /commons 購票日期檢查"
          hide-details
          class="mb-2"
        />
        <v-switch
          v-model="settings.demoMock"
          color="info"
          label="離線模擬預覽（不連線外部伺服器，回傳範例資料）"
          hide-details
        />

        <v-alert type="info" variant="tonal" density="compact" class="mt-4 text-caption">
          瀏覽器預設透過 Vite 開發代理 <code>/api/tra</code> 轉送至 <code>https://www.trc.com.tw/tra-tip-web/ptr</code> 以避免 CORS 限制；若要純離線體驗 UI 流程，可開啟「離線模擬預覽」。
        </v-alert>
      </div>
    </v-navigation-drawer>

    <v-main>
      <v-container max-width="1240" class="py-6">
        <template v-if="isAdminRoute">
          <AdminPanel @exit-admin="exitAdminRoute" />
        </template>

        <template v-else-if="serviceBlockedByLogin">
          <div class="d-flex justify-center py-8">
            <UserAuthCard
              blocking-notice="管理員已將本服務設為「僅限已登入使用者存取」，請先登入後再使用查詢與盯票功能。"
            />
          </div>
        </template>

        <template v-else>
          <v-card variant="tonal" color="primary" class="px-4 py-2 mb-4 d-flex flex-wrap align-center justify-space-between ga-2">
            <div class="d-flex flex-wrap align-center ga-2 text-body-2">
              <v-icon size="small">ua:map</v-icon>
              <span class="font-weight-bold">
                {{ getStationName(sharedQuery.fromStation) }}({{ sharedQuery.fromStation }}) →
                {{ getStationName(sharedQuery.toStation) }}({{ sharedQuery.toStation }})
              </span>
              <span>· 乘車日 {{ sharedQuery.date }}</span>
            </div>
            <div v-if="latestSaleWindow" class="text-caption">
              已同步開放購票區間：<strong>{{ latestSaleWindow.minDate }} ～ {{ latestSaleWindow.maxDate }}</strong>
            </div>
            <div v-else class="text-caption text-medium-emphasis">
              查詢前會先呼叫 <code>/commons</code> 檢查是否已開放購買（或可於「售票日期」分頁檢視）
            </div>
          </v-card>

          <v-window v-model="activeTab">
            <v-window-item value="timetable">
              <TimetablePanel @open-seats="activeTab = 'seats'" />
            </v-window-item>
            <v-window-item value="seats">
              <SeatsPanel @open-watcher="activeTab = 'watcher'" />
            </v-window-item>
            <v-window-item value="watcher">
              <TicketWatcherPanel />
            </v-window-item>
            <v-window-item value="train">
              <TrainNoPanel />
            </v-window-item>
            <v-window-item value="discount">
              <DiscountPanel />
            </v-window-item>
            <v-window-item value="sale-dates">
              <SaleDatesPanel />
            </v-window-item>
            <v-window-item value="stations">
              <StationsPanel @navigate-query="activeTab = 'timetable'" />
            </v-window-item>
          </v-window>
        </template>
      </v-container>
    </v-main>

    <v-snackbar
      v-model="bannerAlert.show"
      color="success"
      location="top right"
      timeout="12000"
      multi-line
    >
      <div class="font-weight-bold mb-1">{{ bannerAlert.title }}</div>
      <div class="text-body-2" style="white-space: pre-line;">{{ bannerAlert.body }}</div>
      <template #actions>
        <v-btn variant="text" color="white" @click="activeTab = 'watcher'; clearFoundBadge()">
          查看
        </v-btn>
        <v-btn variant="text" color="white" @click="clearFoundBadge">
          關閉
        </v-btn>
      </template>
    </v-snackbar>

    <PwaInstallDialog v-model="pwaDialog" />

    <v-dialog v-model="loginDialog" max-width="480">
      <UserAuthCard show-close @logged-in="loginDialog = false" @close="loginDialog = false" />
    </v-dialog>
  </v-app>
</template>
