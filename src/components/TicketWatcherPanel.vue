<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import StationSelect from "@/components/StationSelect.vue";
import { useTraApp, type WatchLogEntry } from "@/composables/useTraApp";
import {
  openTraBookingApp,
  type BookingLaunchResult,
} from "@/lib/appLinks";
import {
  checkBgTaskNow,
  createBgTask,
  deleteBgTask,
  getBgHealth,
  getBgSettings,
  getVapidPublicKey,
  listBgTasks,
  saveBgSettings,
  sendBgTestPush,
  subscribeBgPush,
  toggleBgTask,
  unsubscribeBgPush,
  type BgHealth,
} from "@/lib/bgClient";
import {
  getExistingPushSubscription,
  getNotificationPermission,
  isPushSupported,
  subscribeToWebPush,
  unsubscribeWebPush,
} from "@/lib/notifications";
import { getStationName } from "@/lib/stations";
import type { WatchStatus, WatchTask } from "@/lib/watcher";

const {
  settings,
  sharedQuery,
  watchDraft,
  watchTasks,
  watchLogs,
  notifyPermission,
  soundEnabled,
  nowMs,
  authSession,
  hasPermission,
  addWatchTask,
  toggleWatchTask,
  removeWatchTask,
  runWatchCheckNow,
  enableBrowserNotifications,
  sendTestNotification,
  clearWatchLogs,
} = useTraApp();

const trainNosInput = ref(watchDraft.trainNos.join(" "));
const formError = ref("");
const testHint = ref("");
const appLaunchHint = ref<BookingLaunchResult | null>(null);

// Background Web Push server state
const bgOnline = ref(false);
const bgChecking = ref(false);
const bgHealth = ref<BgHealth | null>(null);
const bgTasks = ref<WatchTask[]>([]);
const bgLogs = ref<WatchLogEntry[]>([]);
const bgSubscribed = ref(false);
const bgActionBusy = ref(false);
const bgHint = ref("");
const bgError = ref("");
const webhookUrl = ref("");
const useBgServer = ref(true);
const canCreateWatcher = computed(() => hasPermission("watcher:create"));
const canSubscribePush = computed(() => hasPermission("push:subscribe"));
const bgTestSendAtMs = ref<number | null>(null);
const bgTestNowMs = ref(Date.now());
let bgTestCountdownTimer: ReturnType<typeof setInterval> | null = null;

function stopBgTestCountdown() {
  if (bgTestCountdownTimer) {
    clearInterval(bgTestCountdownTimer);
    bgTestCountdownTimer = null;
  }
}

function startBgTestCountdown(sendAtMs: number) {
  stopBgTestCountdown();
  bgTestNowMs.value = Date.now();
  bgTestSendAtMs.value = sendAtMs;
  bgTestCountdownTimer = setInterval(() => {
    bgTestNowMs.value = Date.now();
    if (bgTestNowMs.value >= sendAtMs) {
      stopBgTestCountdown();
    }
  }, 1000);
}

const bgTestCountdownSec = computed(() => {
  if (!bgTestSendAtMs.value) return 0;
  return Math.max(0, Math.ceil((bgTestSendAtMs.value - bgTestNowMs.value) / 1000));
});

const bgDisplayHint = computed(() => {
  if (bgTestSendAtMs.value) {
    const rem = bgTestCountdownSec.value;
    if (rem > 0) {
      return `已預約後台推播，將於 ${rem} 秒後發送 — 您現在可以關閉網頁或手機 App 來測試關頁通知！`;
    }
    return "後台已達預定時間並觸發測試推播，請檢查系統通知中心。";
  }
  return bgHint.value;
});

let bgPollTimer: ReturnType<typeof setInterval> | null = null;

watch(
  () => watchDraft.trainNos,
  (nos) => {
    const joined = nos.join(" ");
    if (joined !== trainNosInput.value.trim()) {
      trainNosInput.value = joined;
    }
  },
  { deep: true },
);

watch(trainNosInput, (val) => {
  const parsed = val
    .split(/[\s,、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parsed.join(" ") !== watchDraft.trainNos.join(" ")) {
    watchDraft.trainNos = parsed;
  }
});

const trainTypeItems = [
  { title: "一般車廂 (NORMAL)", value: "NORMAL" },
  { title: "商務車廂 / 騰雲座艙 (BUSINESS_CAR)", value: "BUSINESS_CAR" },
  { title: "兩鐵列車 (BICYCLE_TRAIN)", value: "BICYCLE_TRAIN" },
];

const favSeatItems = [
  { title: "無偏好 (NONE)", value: "NONE" },
  { title: "桌型座位 (TABLE)", value: "TABLE" },
  { title: "靠走道 (AISLE)", value: "AISLE" },
  { title: "靠窗 (WINDOW)", value: "WINDOW" },
];

const permissionMeta = computed(() => {
  switch (notifyPermission.value) {
    case "granted":
      return {
        color: "success",
        icon: "ua:notification3",
        text: "已允許瀏覽器通知（有票時會立即彈出系統提醒）",
      };
    case "denied":
      return {
        color: "error",
        icon: "ua:notification",
        text: "瀏覽器已封鎖此網站通知，請至網址列左側權限設定改為「允許」",
      };
    case "default":
      return {
        color: "warning",
        icon: "ua:notification3",
        text: "尚未授權瀏覽器通知，建議先點選「啟用瀏覽器通知」",
      };
    default:
      return {
        color: "info",
        icon: "ua:info",
        text: "目前環境不支援 Web Notification，有票時仍會以頁內提示與音效提醒",
      };
  }
});

const combinedTasks = computed(() => [
  ...bgTasks.value.map((t) => ({ task: t, isBg: true })),
  ...watchTasks.value.map((t) => ({ task: t, isBg: false })),
]);

const minWatchIntervalSec = computed(() =>
  Math.max(1, Number(bgHealth.value?.minWatchIntervalSec ?? settings.minWatchIntervalSec ?? 5) || 5),
);

const combinedLogs = computed(() => {
  const merged = [
    ...bgLogs.value.map((l) => ({ ...l, source: "後台" })),
    ...watchLogs.value.map((l) => ({ ...l, source: "分頁" })),
  ];
  return merged.slice(0, 60);
});

async function refreshBgStatus() {
  bgChecking.value = true;
  try {
    const health = await getBgHealth();
    bgOnline.value = Boolean(health.ok);
    bgHealth.value = health;
    if (typeof health.minWatchIntervalSec === "number" && health.minWatchIntervalSec >= 1) {
      settings.minWatchIntervalSec = health.minWatchIntervalSec;
      if (watchDraft.intervalSec < health.minWatchIntervalSec) {
        watchDraft.intervalSec = health.minWatchIntervalSec;
      }
    }
    const [tasksResp, settingsResp, existingSub] = await Promise.all([
      listBgTasks(),
      getBgSettings(),
      getExistingPushSubscription(),
    ]);
    bgTasks.value = tasksResp.tasks;
    bgLogs.value = tasksResp.logs;
    bgSubscribed.value = Boolean(existingSub);
    if (typeof settingsResp.settings?.webhookUrl === "string") {
      webhookUrl.value = settingsResp.settings.webhookUrl;
    }
  } catch {
    bgOnline.value = false;
    bgHealth.value = null;
    useBgServer.value = false;
  } finally {
    bgChecking.value = false;
  }
}

onMounted(() => {
  void refreshBgStatus();
  bgPollTimer = setInterval(() => {
    if (bgOnline.value) {
      void listBgTasks()
        .then((resp) => {
          bgTasks.value = resp.tasks;
          bgLogs.value = resp.logs;
        })
        .catch(() => {
          bgOnline.value = false;
        });
    }
  }, 5000);
});

onUnmounted(() => {
  if (bgPollTimer) {
    clearInterval(bgPollTimer);
    bgPollTimer = null;
  }
  stopBgTestCountdown();
});

async function syncBgSettings() {
  await saveBgSettings({
    hashAlgo: settings.hashAlgo,
    token: settings.token,
    recaptchaToken: settings.recaptchaToken,
    deviceId: settings.deviceId,
    lang: settings.lang,
    skipDateCheck: settings.skipDateCheck,
    demoMock: settings.demoMock,
    webhookUrl: webhookUrl.value.trim(),
  });
}

async function handleEnableBgWebPush() {
  bgError.value = "";
  bgHint.value = "";
  bgActionBusy.value = true;
  try {
    if (!bgOnline.value) {
      throw new Error("後台推播伺服器尚未啟動，請先執行 pnpm server（或 pnpm build && pnpm start）");
    }
    const { publicKey } = await getVapidPublicKey();
    const sub = await subscribeToWebPush(publicKey);
    notifyPermission.value = getNotificationPermission();
    const res = await subscribeBgPush(sub);
    bgSubscribed.value = true;
    bgHint.value = `已成功註冊 Service Worker 關頁 Web Push！目前後台共有 ${res.subscriptionCount} 個訂閱裝置。`;
    await refreshBgStatus();
  } catch (err) {
    bgError.value = err instanceof Error ? err.message : String(err);
  } finally {
    bgActionBusy.value = false;
  }
}

async function handleDisableBgWebPush() {
  bgError.value = "";
  bgHint.value = "";
  bgActionBusy.value = true;
  try {
    const endpoint = await unsubscribeWebPush();
    if (endpoint) {
      await unsubscribeBgPush(endpoint);
    }
    bgSubscribed.value = false;
    bgHint.value = "已取消此瀏覽器的關頁後台推播訂閱。";
    await refreshBgStatus();
  } catch (err) {
    bgError.value = err instanceof Error ? err.message : String(err);
  } finally {
    bgActionBusy.value = false;
  }
}

async function handleSendBgTestPush() {
  bgError.value = "";
  bgHint.value = "";
  bgTestSendAtMs.value = null;
  stopBgTestCountdown();
  bgActionBusy.value = true;
  try {
    await syncBgSettings();
    const res = await sendBgTestPush(30);
    if (res.scheduled && res.sendAtMs) {
      startBgTestCountdown(res.sendAtMs);
    } else {
      bgHint.value = `已由後台送出 Web Push：成功 ${res.pushSent ?? 0} 台 / 失敗 ${res.pushFailed ?? 0} 台${res.webhookSent ? "（Webhook 已送出）" : ""}`;
    }
  } catch (err) {
    bgError.value = err instanceof Error ? err.message : String(err);
  } finally {
    bgActionBusy.value = false;
  }
}

async function handleSaveWebhook() {
  bgError.value = "";
  bgHint.value = "";
  try {
    await syncBgSettings();
    bgHint.value = "已同步後台參數與 Webhook 設定。";
  } catch (err) {
    bgError.value = err instanceof Error ? err.message : String(err);
  }
}

function syncFromShared() {
  watchDraft.fromStation = sharedQuery.fromStation;
  watchDraft.toStation = sharedQuery.toStation;
  watchDraft.date = sharedQuery.date;
}

function swapDraftStations() {
  const tmp = watchDraft.fromStation;
  watchDraft.fromStation = watchDraft.toStation;
  watchDraft.toStation = tmp;
}

async function handleRequestPermission() {
  testHint.value = "";
  const perm = await enableBrowserNotifications();
  if (perm === "granted") {
    sendTestNotification();
  }
}

function handleTestNotify() {
  const sent = sendTestNotification();
  testHint.value = sent
    ? "已觸發瀏覽器通知與音效。"
    : "尚未取得瀏覽器通知權限，目前僅顯示頁內／音效提醒。";
}

async function handleStartWatch() {
  formError.value = "";
  try {
    const requestedInterval = Math.floor(Number(watchDraft.intervalSec));
    if (!Number.isFinite(requestedInterval) || requestedInterval < minWatchIntervalSec.value) {
      throw new Error(`檢查間隔不可小於管理員設定的最短限制 (${minWatchIntervalSec.value} 秒)`);
    }
    const trainNos = trainNosInput.value
      .split(/[\s,、]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const cfg = {
      ...watchDraft,
      intervalSec: requestedInterval,
      trainNos,
    };

    if (useBgServer.value && bgOnline.value) {
      await syncBgSettings();
      const created = await createBgTask(cfg);
      await refreshBgStatus();
      if (created.removed) {
        formError.value = "該車次距離發車已不足 3 分鐘，系統已自動移除任務。";
      }
    } else {
      addWatchTask(cfg, true);
    }
  } catch (err) {
    formError.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleRunNow(taskId: string, isBg: boolean) {
  if (isBg) {
    await checkBgTaskNow(taskId);
    await refreshBgStatus();
  } else {
    await runWatchCheckNow(taskId);
  }
}

async function handleToggle(taskId: string, isBg: boolean) {
  if (isBg) {
    await toggleBgTask(taskId);
    await refreshBgStatus();
  } else {
    toggleWatchTask(taskId);
  }
}

async function handleDelete(taskId: string, isBg: boolean) {
  if (isBg) {
    await deleteBgTask(taskId);
    await refreshBgStatus();
  } else {
    removeWatchTask(taskId);
  }
}

function statusChip(status: WatchStatus): { color: string; label: string; icon: string } {
  switch (status) {
    case "found":
      return { color: "success", label: "已找到有票！", icon: "ua:tag" };
    case "watching":
      return { color: "primary", label: "盯票中", icon: "ua:radio" };
    case "waiting_sale":
      return { color: "warning", label: "等待開賣中", icon: "ua:clock" };
    case "blocked":
      return { color: "error", label: "日期不可購買已停止", icon: "ua:calendar" };
    case "error":
      return { color: "error", label: "查詢異常", icon: "ua:alertCircle" };
    case "paused":
      return { color: "default", label: "已暫停", icon: "ua:playPause" };
    default:
      return { color: "default", label: "待命", icon: "ua:loading" };
  }
}

function countdownText(task: WatchTask): string {
  if (!task.enabled || task.nextCheckAtMs === null) return "";
  const sec = Math.max(0, Math.ceil((task.nextCheckAtMs - nowMs.value) / 1000));
  return `${sec} 秒後下次檢查`;
}

async function launchBookingApp(task: WatchTask, trainNo?: string) {
  appLaunchHint.value = await openTraBookingApp({
    date: task.date,
    fromStation: task.fromStation,
    toStation: task.toStation,
    trainNo: trainNo || task.trainNos[0],
    ticketCount: task.ticketCount,
  });
}
</script>

<template>
  <div class="d-flex flex-column ga-4">
    <!-- Closed-Tab Background Web Push Card -->
    <v-card class="pa-4" border>
      <v-alert
        v-if="authSession.authenticated && (!canCreateWatcher || !canSubscribePush)"
        type="warning"
        variant="tonal"
        density="compact"
        class="mb-3"
      >
        目前帳號權限限制：
        <span v-if="!canCreateWatcher">「建立/控制後台盯票 (`watcher:create`)」</span>
        <span v-if="!canCreateWatcher && !canSubscribePush">與</span>
        <span v-if="!canSubscribePush">「訂閱 Web Push 推播 (`push:subscribe`)」</span>
        尚未開啟，請洽管理員調整權限。
      </v-alert>
      <div class="d-flex flex-wrap align-center justify-space-between ga-3 mb-3">
        <div class="d-flex align-center ga-3">
          <v-avatar :color="bgOnline ? 'success' : 'warning'" variant="tonal" size="42">
            <v-icon :icon="bgOnline ? 'ua:server' : 'ua:wifiOff'" />
          </v-avatar>
          <div>
            <div class="d-flex align-center ga-2">
              <span class="text-subtitle-1 font-weight-bold">關掉網頁也能通知：後台常駐盯票 + Web Push</span>
              <v-chip size="x-small" :color="bgOnline ? 'success' : 'warning'" variant="flat">
                {{ bgOnline ? "後台服務連線中" : "後台服務未啟動" }}
              </v-chip>
              <v-chip v-if="bgOnline" size="x-small" :color="bgSubscribed ? 'info' : 'default'" variant="tonal">
                {{ bgSubscribed ? "本機已訂閱關頁推播" : "本機尚未訂閱推播" }}
              </v-chip>
            </div>
            <div class="text-body-2 text-medium-emphasis mt-1">
              關閉分頁後前端 JS 會停止；啟用本機後台服務（<code>pnpm server</code> 或 <code>pnpm start</code>）與 Service Worker (<code>/sw.js</code>) 後，即使關掉網頁分頁仍會自動查票並推送系統通知。
            </div>
          </div>
        </div>

        <div class="d-flex flex-wrap ga-2">
          <v-btn
            size="small"
            variant="text"
            prepend-icon="ua:refresh"
            :loading="bgChecking"
            @click="refreshBgStatus"
          >
            偵測後台
          </v-btn>
          <v-btn
            v-if="bgOnline && !bgSubscribed && isPushSupported()"
            color="primary"
            prepend-icon="ua:notification3"
            :loading="bgActionBusy"
            :disabled="!canSubscribePush"
            @click="handleEnableBgWebPush"
          >
            啟用關頁推播 (Web Push)
          </v-btn>
          <v-btn
            v-if="bgOnline && bgSubscribed"
            color="error"
            variant="tonal"
            prepend-icon="ua:notification"
            :loading="bgActionBusy"
            @click="handleDisableBgWebPush"
          >
            取消訂閱
          </v-btn>
          <v-btn
            v-if="bgOnline"
            color="secondary"
            variant="tonal"
            prepend-icon="ua:send"
            :loading="bgActionBusy"
            @click="handleSendBgTestPush"
          >
            {{ bgTestCountdownSec > 0 ? `測試推播倒數 ${bgTestCountdownSec}s` : "測試關頁推播 (30秒後)" }}
          </v-btn>
        </div>
      </div>

      <v-row dense class="align-center">
        <v-col cols="12" md="9">
          <v-text-field
            v-model="webhookUrl"
            label="選填：Webhook 通知網址（如 Discord / Slack / ntfy，即使整個瀏覽器程式都被完全關閉也能透過手機或通訊軟體收到通知）"
            placeholder="https://discord.com/api/webhooks/..."
            density="compact"
            :disabled="!bgOnline"
          />
        </v-col>
        <v-col cols="12" md="3" class="d-flex justify-end">
          <v-btn
            variant="tonal"
            color="primary"
            block
            :disabled="!bgOnline"
            @click="handleSaveWebhook"
          >
            儲存 Webhook 與連線參數
          </v-btn>
        </v-col>
      </v-row>

      <v-alert v-if="!bgOnline" type="info" variant="tonal" density="compact" class="mt-3 text-body-2">
        若要體驗「關掉網頁分頁也能通知」，請在終端機執行 <code>cd TRA-Redesign &amp;&amp; pnpm server</code>（開發模式）或 <code>pnpm build &amp;&amp; pnpm start</code>（正式版單埠啟動），接著點選「偵測後台」與「啟用關頁推播」。
      </v-alert>
      <v-alert v-if="bgDisplayHint" type="success" variant="tonal" density="compact" class="mt-3" closable @click:close="bgHint = ''; bgTestSendAtMs = null; stopBgTestCountdown()">
        {{ bgDisplayHint }}
      </v-alert>
      <v-alert v-if="bgError" type="error" variant="tonal" density="compact" class="mt-3" closable @click:close="bgError = ''">
        {{ bgError }}
      </v-alert>
    </v-card>

    <!-- In-tab Notification Permission & Audio Banner -->
    <v-card class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-3">
        <div class="d-flex align-center ga-3">
          <v-avatar :color="permissionMeta.color" variant="tonal" size="42">
            <v-icon :icon="permissionMeta.icon" />
          </v-avatar>
          <div>
            <div class="text-subtitle-1 font-weight-bold">瀏覽器有票即時通知設定（分頁內）</div>
            <div class="text-body-2 text-medium-emphasis">{{ permissionMeta.text }}</div>
          </div>
        </div>

        <div class="d-flex flex-wrap align-center ga-2">
          <v-switch
            v-model="soundEnabled"
            color="primary"
            label="有票提示音"
            hide-details
            density="compact"
            class="mr-2"
          />
          <v-btn
            v-if="notifyPermission !== 'granted' && notifyPermission !== 'unsupported'"
            color="primary"
            prepend-icon="ua:notification3"
            @click="handleRequestPermission"
          >
            啟用瀏覽器通知
          </v-btn>
          <v-btn
            variant="tonal"
            color="secondary"
            prepend-icon="ua:notification3"
            @click="handleTestNotify"
          >
            測試分頁通知
          </v-btn>
        </div>
      </div>

      <v-alert
        v-if="testHint"
        type="info"
        variant="tonal"
        density="compact"
        class="mt-3"
        closable
        @click:close="testHint = ''"
      >
        {{ testHint }}
      </v-alert>
    </v-card>

    <!-- Create Watcher Form -->
    <v-card class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-3">
        <div>
          <div class="text-h6 font-weight-bold">新增盯票監控任務</div>
          <div class="text-body-2 text-medium-emphasis">
            每次檢查都會先呼叫 <code>/commons</code> 確認乘車日是否可購買，再查 <code>pts131/qryseat</code>；找到有票立刻推播。
          </div>
        </div>
        <div class="d-flex align-center ga-2">
          <v-switch
            v-model="useBgServer"
            :disabled="!bgOnline"
            color="success"
            label="交給後台持續執行（關頁仍通知）"
            hide-details
            density="compact"
          />
          <v-btn size="small" variant="text" prepend-icon="ua:refresh" @click="syncFromShared">
            帶入共用路線與日期
          </v-btn>
        </div>
      </div>

      <v-row dense class="align-center">
        <v-col cols="12" sm="5">
          <StationSelect v-model="watchDraft.fromStation" label="起站" prepend-icon="ua:mapPin" />
        </v-col>
        <v-col cols="12" sm="2" class="d-flex justify-center">
          <v-btn icon="ua:repeat" variant="tonal" color="secondary" title="對調" @click="swapDraftStations" />
        </v-col>
        <v-col cols="12" sm="5">
          <StationSelect v-model="watchDraft.toStation" label="訖站" prepend-icon="ua:flag" />
        </v-col>
      </v-row>

      <v-row dense class="mt-2 align-center">
        <v-col cols="12" sm="4">
          <v-text-field v-model="watchDraft.date" label="乘車日期" type="date" />
        </v-col>
        <v-col cols="6" sm="4">
          <v-text-field v-model="watchDraft.startTime" label="起始時間" type="time" style="min-width: 140px;" />
        </v-col>
        <v-col cols="6" sm="4">
          <v-text-field v-model="watchDraft.endTime" label="結束時間" type="time" style="min-width: 140px;" />
        </v-col>
      </v-row>

      <v-row dense class="mt-2">
        <v-col cols="12" md="4">
          <v-text-field
            v-model="trainNosInput"
            label="盯票車次（選填，空白分隔如 123 408）"
            prepend-inner-icon="ua:navigation2"
            hint="留白則監控該時段所有有票車次"
          />
        </v-col>
        <v-col cols="6" sm="3" md="2">
          <v-text-field v-model.number="watchDraft.ticketCount" type="number" min="1" max="6" label="需要張數" />
        </v-col>
        <v-col cols="6" sm="3" md="2">
          <v-text-field
            v-model.number="watchDraft.intervalSec"
            type="number"
            :min="minWatchIntervalSec"
            max="3600"
            label="檢查間隔(秒)"
            :hint="`系統最短限制 ${minWatchIntervalSec} 秒`"
            persistent-hint
          />
        </v-col>
        <v-col cols="6" sm="3" md="2">
          <v-select v-model="watchDraft.trainType" :items="trainTypeItems" label="車廂類型" />
        </v-col>
        <v-col cols="6" sm="3" md="2">
          <v-select v-model="watchDraft.favSeat" :items="favSeatItems" label="座位偏好" />
        </v-col>
      </v-row>

      <v-row dense class="mt-2 align-center">
        <v-col cols="12" sm="6" md="2">
          <v-checkbox v-model="watchDraft.allowStand" label="站票也通知" hide-details density="compact" />
        </v-col>
        <v-col cols="12" sm="6" md="3">
          <v-checkbox v-model="watchDraft.requireCollegeStudent" label="僅盯有大學生優惠車次" hide-details density="compact" />
        </v-col>
        <v-col cols="12" sm="6" md="2">
          <v-checkbox v-model="watchDraft.stopOnFound" label="找到票後自動暫停" hide-details density="compact" />
        </v-col>
        <v-col cols="12" sm="6" md="3">
          <v-checkbox v-model="watchDraft.waitUntilOnSale" label="尚未開賣先待命(不打餘票API)" hide-details density="compact" />
        </v-col>
        <v-col cols="12" md="2" class="d-flex flex-column justify-end ga-1">
          <v-btn
            color="primary"
            block
            size="large"
            prepend-icon="ua:radio"
            :disabled="useBgServer && bgOnline && !canCreateWatcher"
            @click="handleStartWatch"
          >
            {{ useBgServer && bgOnline ? "啟動後台盯票" : "開始盯票" }}
          </v-btn>
          <span class="text-caption text-medium-emphasis text-center">發車前 3 分鐘自動移除</span>
        </v-col>
      </v-row>

      <v-alert v-if="formError" type="error" variant="tonal" class="mt-3" closable @click:close="formError = ''">
        {{ formError }}
      </v-alert>
    </v-card>

    <!-- Active / Completed Tasks -->
    <v-alert
      v-if="appLaunchHint"
      type="info"
      variant="tonal"
      density="compact"
      closable
      @click:close="appLaunchHint = null"
    >
      <div class="d-flex flex-wrap align-center justify-space-between ga-2">
        <span>
          {{
            appLaunchHint.platform === "desktop"
              ? "已開啟台鐵個人訂票網頁"
              : "已嘗試喚起「台鐵 e訂通」APP"
          }}
          <template v-if="appLaunchHint.summary">
            （{{ appLaunchHint.summary }}{{ appLaunchHint.copied ? "，已複製到剪貼簿" : "" }}）
          </template>
        </span>
        <div class="d-flex flex-wrap ga-2">
          <v-btn size="x-small" variant="tonal" color="primary" :href="appLaunchHint.schemeUrl">
            喚起 e訂通 APP
          </v-btn>
          <v-btn
            size="x-small"
            variant="text"
            color="primary"
            :href="appLaunchHint.webUrl"
            target="_blank"
            rel="noopener"
          >
            台鐵訂票網頁
          </v-btn>
        </div>
      </div>
    </v-alert>

    <v-card v-if="combinedTasks.length === 0" class="pa-6 text-center text-medium-emphasis">
      <v-icon size="40" class="mb-2">ua:radio</v-icon>
      <div>目前尚未建立盯票任務。您可以在上方新增，或在「剩餘座位」分頁點選「盯票」。</div>
    </v-card>

    <v-card v-for="{ task, isBg } in combinedTasks" :key="task.id" class="pa-4">
      <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-2">
        <div class="d-flex flex-wrap align-center ga-2">
          <v-chip size="small" :color="isBg ? 'success' : 'secondary'" variant="tonal" :prepend-icon="isBg ? 'ua:server' : 'ua:layout'">
            {{ isBg ? "後台關頁持續運行" : "僅此分頁運行" }}
          </v-chip>
          <v-chip :color="statusChip(task.status).color" variant="flat" size="small" :prepend-icon="statusChip(task.status).icon">
            {{ statusChip(task.status).label }}
          </v-chip>
          <span class="text-subtitle-1 font-weight-bold">
            {{ getStationName(task.fromStation) }}({{ task.fromStation }}) → {{ getStationName(task.toStation) }}({{ task.toStation }})
          </span>
          <v-chip size="small" variant="outlined">
            {{ task.date }} {{ task.startTime }}~{{ task.endTime }}
          </v-chip>
          <v-chip size="small" variant="tonal" color="secondary">
            {{ task.trainNos.length ? `車次: ${task.trainNos.join(", ")}` : "全部車次" }} · {{ task.ticketCount }} 張
          </v-chip>
        </div>

        <div class="d-flex flex-wrap align-center ga-2">
          <v-btn
            v-if="task.matchedTrains.length > 0 || task.status === 'found'"
            size="small"
            variant="flat"
            color="success"
            prepend-icon="ua:smartphone"
            @click="launchBookingApp(task, task.matchedTrains[0]?.trainNo)"
          >
            e 訂通訂票
          </v-btn>
          <v-btn
            size="small"
            variant="tonal"
            color="primary"
            prepend-icon="ua:refresh"
            @click="handleRunNow(task.id, isBg)"
          >
            立即檢查
          </v-btn>
          <v-btn
            size="small"
            variant="tonal"
            :color="task.enabled ? 'warning' : 'success'"
            :prepend-icon="task.enabled ? 'ua:playPause' : 'ua:playPause@end'"
            @click="handleToggle(task.id, isBg)"
          >
            {{ task.enabled ? "暫停" : "繼續盯票" }}
          </v-btn>
          <v-btn
            size="small"
            variant="text"
            color="error"
            icon="ua:trash2"
            title="移除任務"
            @click="handleDelete(task.id, isBg)"
          />
        </div>
      </div>

      <div class="d-flex flex-wrap align-center ga-4 text-body-2 text-medium-emphasis mb-2">
        <span>狀態訊息：{{ task.lastMessage }}</span>
        <span>已檢查 {{ task.checkCount }} 次</span>
        <span v-if="task.lastCheckedAt">上次檢查：{{ task.lastCheckedAt }}</span>
        <span v-if="task.enabled" class="text-primary font-weight-medium">{{ countdownText(task) }}</span>
      </div>

      <v-alert v-if="task.lastError" type="error" variant="tonal" density="compact" class="mb-2">
        {{ task.lastError }}
      </v-alert>

      <div v-if="task.matchedTrains.length > 0" class="mt-2">
        <v-table density="compact" class="d-none d-md-block border rounded">
          <thead>
            <tr>
              <th>車次</th>
              <th>出發</th>
              <th>抵達</th>
              <th>全票</th>
              <th>座位狀態</th>
              <th>偏好座位</th>
              <th>優惠 / 大學生折數</th>
              <th>訂票</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in task.matchedTrains" :key="`${task.id}-${m.trainNo}`">
              <td class="font-weight-bold text-primary">{{ m.trainNo }}</td>
              <td>{{ m.startTime }}</td>
              <td>{{ m.arriveTime }}</td>
              <td>{{ m.adultTktPrice !== null ? `$${m.adultTktPrice}` : "-" }}</td>
              <td>
                <v-chip size="x-small" :color="m.isHaveSeat ? 'success' : 'info'" variant="tonal">
                  {{ m.isHaveSeat ? "有對號座" : "可站票" }}
                </v-chip>
              </td>
              <td>
                <v-chip
                  v-if="m.preferredSeat"
                  size="x-small"
                  :color="m.preferredSeat.color"
                  variant="tonal"
                  :prepend-icon="m.preferredSeat.icon"
                >
                  {{ m.preferredSeat.statusText }}
                </v-chip>
                <span v-else class="text-medium-emphasis">-</span>
              </td>
              <td>
                <div class="d-flex flex-wrap ga-1 py-1">
                  <v-chip
                    v-for="tag in m.discountTags"
                    :key="tag.fullText"
                    size="x-small"
                    :color="tag.color"
                    variant="tonal"
                    :prepend-icon="tag.icon"
                  >
                    {{ tag.fullText }}
                  </v-chip>
                  <span v-if="m.discountTags.length === 0" class="text-medium-emphasis">-</span>
                </div>
              </td>
              <td>
                <v-btn
                  size="x-small"
                  color="success"
                  variant="flat"
                  prepend-icon="ua:smartphone"
                  @click="launchBookingApp(task, m.trainNo)"
                >
                  e 訂通訂票
                </v-btn>
              </td>
            </tr>
          </tbody>
        </v-table>

        <div class="d-md-none d-flex flex-column ga-2">
          <v-sheet
            v-for="m in task.matchedTrains"
            :key="`mobile-${task.id}-${m.trainNo}`"
            border
            rounded
            class="pa-3"
          >
            <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-1">
              <span class="font-weight-bold text-primary">車次 {{ m.trainNo }}</span>
              <div class="d-flex flex-wrap ga-1">
                <v-chip size="x-small" :color="m.isHaveSeat ? 'success' : 'info'" variant="tonal">
                  {{ m.isHaveSeat ? "有對號座" : "可站票" }}
                </v-chip>
                <v-chip
                  v-if="m.preferredSeat && m.preferredSeat.hasPreferredSeat !== null"
                  size="x-small"
                  :color="m.preferredSeat.color"
                  variant="tonal"
                  :prepend-icon="m.preferredSeat.icon"
                >
                  {{ m.preferredSeat.statusText }}
                </v-chip>
              </div>
            </div>
            <div class="d-flex flex-wrap align-center justify-space-between ga-2 text-body-2 mb-1">
              <span>{{ m.startTime }} → {{ m.arriveTime }}</span>
              <span>全票 <strong>{{ m.adultTktPrice !== null ? `$${m.adultTktPrice}` : "-" }}</strong></span>
            </div>
            <div v-if="m.discountTags.length > 0" class="d-flex flex-wrap ga-1 mt-1">
              <v-chip
                v-for="tag in m.discountTags"
                :key="tag.fullText"
                size="x-small"
                :color="tag.color"
                variant="tonal"
                :prepend-icon="tag.icon"
              >
                {{ tag.fullText }}
              </v-chip>
            </div>
            <v-btn
              size="small"
              block
              class="mt-2"
              color="success"
              variant="flat"
              prepend-icon="ua:smartphone"
              @click="launchBookingApp(task, m.trainNo)"
            >
              前往台鐵 e 訂通 APP 訂票
            </v-btn>
          </v-sheet>
        </div>
      </div>

      <PayloadInspector v-if="task.lastRawPayload" :payload="task.lastRawPayload" title="最近一次檢查 API Payload / 回應" />
    </v-card>

    <!-- Activity Log -->
    <v-card v-if="combinedLogs.length > 0" class="pa-4">
      <div class="d-flex align-center justify-space-between mb-2">
        <span class="text-subtitle-1 font-weight-bold">盯票檢查日誌</span>
        <v-btn size="x-small" variant="text" @click="clearWatchLogs">清除分頁日誌</v-btn>
      </div>
      <div class="overflow-y-auto" style="max-height: 220px;">
        <div
          v-for="entry in combinedLogs"
          :key="`${entry.source}-${entry.id}`"
          class="text-body-2 py-1 border-b d-flex align-center ga-2"
        >
          <span class="text-caption text-medium-emphasis">{{ entry.time }}</span>
          <v-chip size="x-small" :color="entry.source === '後台' ? 'success' : 'secondary'" variant="outlined">
            {{ entry.source }}
          </v-chip>
          <v-chip size="x-small" :color="entry.level" variant="tonal">
            {{ entry.level }}
          </v-chip>
          <v-chip v-if="entry.user" size="x-small" color="primary" variant="tonal">
            {{ entry.user }}
          </v-chip>
          <v-chip v-if="entry.ip" size="x-small" color="info" variant="outlined">
            {{ entry.ip }}
          </v-chip>
          <span>{{ entry.text }}</span>
        </div>
      </div>
    </v-card>
  </div>
</template>
