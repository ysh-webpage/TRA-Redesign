import { computed, reactive, ref, watch } from "vue";
import {
  getAuthMe,
  logoutUser,
  type AuthUser,
  type PermissionKey,
} from "@/lib/bgClient";
import type { HashAlgo } from "@/lib/crypto";
import {
  getNotificationPermission,
  playChime,
  requestNotificationPermission,
  sendBrowserNotification,
  type BrowserNotificationPermission,
} from "@/lib/notifications";
import {
  loadPersistedQueryState,
  savePersistedQueryState,
} from "@/lib/queryPersistence";
import {
  PROXY_BASE_URL,
  TraClient,
  evaluateSaleDate,
  parseDateStr,
  todayTaipeiDate,
  type SaleDateCheckResult,
  type SaleWindow,
  type TransportFn,
} from "@/lib/traClient";
import { STATIONS } from "@/lib/stations";
import {
  evaluatePreDepartureRemoval,
  executeWatchCheck,
  formatFoundNotification,
  type WatchTask,
  type WatchTaskConfig,
} from "@/lib/watcher";

export interface WatchLogEntry {
  id: string;
  time: string;
  taskId: string;
  level: "info" | "success" | "warning" | "error";
  text: string;
  ip?: string;
  user?: string;
}

const DEFAULT_TITLE = "TRA Redesign — 台鐵訂票與時刻查詢 (Vuetify)";

export interface TraAppSettings {
  baseUrl: string;
  hashAlgo: HashAlgo;
  token: string;
  recaptchaToken: string;
  deviceId: string;
  lang: "zh-TW" | "en-US";
  dryRun: boolean;
  skipDateCheck: boolean;
  demoMock: boolean;
  minWatchIntervalSec: number;
}

const settings = reactive<TraAppSettings>({
  baseUrl: PROXY_BASE_URL,
  hashAlgo: "sha256",
  token: "",
  recaptchaToken: "",
  deviceId:
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : "demo-device-id",
  lang: "zh-TW",
  dryRun: false,
  skipDateCheck: false,
  demoMock: false,
  minWatchIntervalSec: 5,
});

function sanitizeMinWatchIntervalSec(val: unknown): number {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 1) return 5;
  return Math.min(3600, n);
}

const persistedQueries = loadPersistedQueryState();

const sharedQuery = reactive({
  ...persistedQueries.sharedQuery,
});

const timetableDraft = reactive({
  ...persistedQueries.timetable,
});

const seatsDraft = reactive({
  ...persistedQueries.seats,
});

const trainDraft = reactive({
  trainNos: [...persistedQueries.train.trainNos],
});

const discountDraft = reactive({
  ...persistedQueries.discount,
});

const latestSaleWindow = ref<SaleWindow | null>(null);
const latestSaleCheck = ref<SaleDateCheckResult | null>(null);

const authSession = reactive({
  loaded: false,
  backendAvailable: false,
  accessMode: "public" as "public" | "authenticated_only",
  authenticated: false,
  accountDisabled: false,
  user: null as AuthUser | null,
  ssoEnabled: false,
  allowLocalLogin: true,
  allowSelfRegister: false,
  proxyHeaderEnabled: false,
  authError: "",
});

if (typeof window !== "undefined") {
  try {
    const url = new URL(window.location.href);
    const errParam = url.searchParams.get("auth_error");
    if (errParam) {
      authSession.authError = errParam;
      url.searchParams.delete("auth_error");
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    }
  } catch {
    // ignore URL parse error
  }
}

async function refreshAuthSession(): Promise<void> {
  try {
    const info = await getAuthMe();
    authSession.loaded = true;
    authSession.backendAvailable = true;
    authSession.accessMode = info.accessMode;
    authSession.authenticated = Boolean(info.authenticated && info.user);
    authSession.accountDisabled = Boolean(info.accountDisabled);
    authSession.user = info.user ?? null;
    authSession.ssoEnabled = Boolean(info.ssoEnabled);
    authSession.allowLocalLogin = Boolean(info.allowLocalLogin);
    authSession.allowSelfRegister = Boolean(info.allowSelfRegister);
    authSession.proxyHeaderEnabled = Boolean(info.proxyHeaderEnabled);
    if (info.accountDisabled && !authSession.authError) {
      authSession.authError = "您的帳號已被管理員停用，請聯繫管理員。";
    }
  } catch {
    authSession.loaded = true;
    authSession.backendAvailable = false;
  }
}

async function signOutUser(): Promise<void> {
  try {
    await logoutUser();
  } catch {
    // ignore offline logout
  }
  authSession.authenticated = false;
  authSession.user = null;
  await refreshAuthSession();
}

function hasPermission(perm: PermissionKey): boolean {
  if (!authSession.authenticated || !authSession.user) {
    if (authSession.accessMode === "authenticated_only") return false;
    return perm !== "admin:access";
  }
  if (!authSession.user.enabled) return false;
  return authSession.user.permissions.includes(perm);
}

function createMockTransport(): TransportFn {
  return async (url, _headers, bodyStr) => {
    const body = bodyStr ? JSON.parse(bodyStr) : {};
    if (url.endsWith("/allStation")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: STATIONS.map((s) => ({
          staCode: s.code,
          staName: s.name_zh,
          staEName: s.name_en,
          cityName: s.city_zh,
          cityEName: s.city_en,
        })),
      };
    }
    if (url.endsWith("/commons")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: {
          bookTktMinDays: [0],
          bookTktMaxDays: [28],
          nonReservedSeatDates: [todayTaipeiDate()],
        },
      };
    }
    if (url.endsWith("/defParam")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: {
          MAX_TIME_SCHEDULE_DATE_LIMIT: 45,
          FIT_PRESALE_RANGE: { startDay: 1, endDay: 28 },
          NON_RSV_FIT_PRESALE_RANGE: { startDay: 0, endDay: 28 },
          LAST_BOOKING_TIME: 15,
          APP_LAST_BOOKING_TIME: 15,
        },
      };
    }
    if (url.endsWith("/pts133/queryByNomalNew")) {
      const datePart = String(body.trnDate ?? body.tripStartTimeBegin ?? todayTaipeiDate()).split(" ")[0];
      const trainTypeFilter = Number(body.trainType ?? 0);
      const mockTrips = [
        {
          trainNo: "123",
          tripStartDepTime: `${datePart} 08:00:00`,
          tripEndArrTime: `${datePart} 12:12:00`,
          runningTime: "04:12",
          tktPrice: 843,
          childPrice: 422,
          allowBookDate: todayTaipeiDate(),
          trnAlertMsg: "",
          ptrTrainResults: [
            {
              trainNo: "123",
              trnClassCode: 3,
              trainStartStaCode: body.tripStartStaCode ?? "1000",
              trainEndStaCode: body.tripEndStaCode ?? "4400",
              tktPrice: 843,
              ptrDrivingInfo: { lateMins: 0 },
              discountInfoMap: {
                COLLEGE_STUDENT: { discountRate: 0.75, disPlayName: "大學生75折" },
                EARLY_BIRD: { discountRate: 0.8, disPlayName: "早鳥8折" },
              },
            },
          ],
        },
        {
          trainNo: "125",
          tripStartDepTime: `${datePart} 10:00:00`,
          tripEndArrTime: `${datePart} 13:55:00`,
          runningTime: "03:55",
          tktPrice: 843,
          childPrice: 422,
          allowBookDate: todayTaipeiDate(),
          trnAlertMsg: "",
          ptrTrainResults: [
            {
              trainNo: "125",
              trnClassCode: 11,
              trainStartStaCode: body.tripStartStaCode ?? "1000",
              trainEndStaCode: body.tripEndStaCode ?? "4400",
              tktPrice: 843,
              ptrDrivingInfo: { lateMins: 2 },
              discountInfoMap: {
                COLLEGE_STUDENT: { discountRate: 0.7, disPlayName: "大學生7折" },
              },
            },
          ],
        },
        {
          trainNo: "1138",
          tripStartDepTime: `${datePart} 11:15:00`,
          tripEndArrTime: `${datePart} 16:40:00`,
          runningTime: "05:25",
          tktPrice: 542,
          childPrice: 271,
          allowBookDate: "",
          trnAlertMsg: "",
          ptrTrainResults: [
            {
              trainNo: "1138",
              trnClassCode: 6,
              trainStartStaCode: body.tripStartStaCode ?? "1000",
              trainEndStaCode: body.tripEndStaCode ?? "4400",
              tktPrice: 542,
              ptrDrivingInfo: { lateMins: 0 },
              discountInfoMap: {},
            },
          ],
        },
      ];
      const filteredTrips =
        trainTypeFilter === 1
          ? mockTrips.filter((t) => t.ptrTrainResults[0].trnClassCode !== 6)
          : trainTypeFilter === 2
            ? mockTrips.filter((t) => t.ptrTrainResults[0].trnClassCode === 6)
            : mockTrips;
      return {
        status: 0,
        message: "OK (Mock)",
        data: filteredTrips,
      };
    }
    if (url.endsWith("/pts134/queryByTrainNo")) {
      const nos: string[] = Array.isArray(body.trainNoList) ? body.trainNoList : ["123"];
      return {
        status: 0,
        message: "OK (Mock)",
        data: nos.map((no) => ({
          trainNo: no,
          trainStartStaCode: "1000",
          trainEndStaCode: "4400",
          trainStatus: "準點行駛",
          tktPrice: 843,
          ptrDrivingInfo: { lateMins: 0 },
          discountInfoMap: {
            COLLEGE_STUDENT: { discountRate: 0.75, disPlayName: "大學生75折" },
          },
          ptrTrainStopResults: [
            { stopOrder: 1, stopStaCode: "1000", arrTimeStr: "--", depTimeStr: "08:00", stopStaComment: "始發站" },
            { stopOrder: 2, stopStaCode: "1020", arrTimeStr: "08:08", depTimeStr: "08:10", stopStaComment: "" },
            { stopOrder: 3, stopStaCode: "3300", arrTimeStr: "10:15", depTimeStr: "10:18", stopStaComment: "" },
            { stopOrder: 4, stopStaCode: "4400", arrTimeStr: "12:12", depTimeStr: "--", stopStaComment: "終點站" },
          ],
        })),
      };
    }
    if (url.includes("/pts131/qryseat/")) {
      const req = Array.isArray(body) && body[0] ? body[0] : {};
      const datePart = String(req.startDateTime ?? todayTaipeiDate()).split(" ")[0];
      const startClock = String(req.startDateTime ?? "").slice(-8, -3) || "00:00";
      const endClock = String(req.endDateTime ?? "").slice(-8, -3) || "23:59";
      const reqFav = String(req.favSeat ?? "NONE").toUpperCase();
      const mockSeats = [
        {
          trainNo: req.trainNos?.[0] ?? "123",
          depClock: "06:30",
          startTime: `${datePart} 06:30`,
          arriveTime: `${datePart} 10:42`,
          adultTktPrice: 843,
          halfTktPrice: 422,
          isHaveSeat: true,
          hasStand: false,
          favSeat: reqFav,
          isMatchPiority: reqFav !== "NONE",
          isMatchChgSeat: false,
          earlyBirdTkt: true,
          earlyBirdTktDis: 0.8,
          collegeStudentTKt: true,
          collegeStudentTktDis: 0.75,
        },
        {
          trainNo: req.trainNos?.[1] ?? "125",
          depClock: "10:00",
          startTime: `${datePart} 10:00`,
          arriveTime: `${datePart} 13:55`,
          adultTktPrice: 843,
          halfTktPrice: 422,
          isHaveSeat: true,
          hasStand: true,
          favSeat: reqFav,
          isMatchPiority: false,
          isMatchChgSeat: false,
          earlyBirdTkt: false,
          earlyBirdTktDis: null,
          collegeStudentTKt: true,
          collegeStudentTktDis: 0.7,
        },
        {
          trainNo: req.trainNos?.[2] ?? "145",
          depClock: "18:30",
          startTime: `${datePart} 18:30`,
          arriveTime: `${datePart} 22:40`,
          adultTktPrice: 843,
          halfTktPrice: 422,
          isHaveSeat: true,
          hasStand: false,
          favSeat: reqFav,
          isMatchPiority: reqFav !== "NONE",
          isMatchChgSeat: false,
          earlyBirdTkt: true,
          earlyBirdTktDis: 0.9,
          collegeStudentTKt: false,
          collegeStudentTktDis: null,
        },
      ].filter((row) => row.depClock >= startClock && row.depClock <= endClock);
      return {
        status: 0,
        message: "OK (Mock)",
        data: mockSeats.map(({ depClock: _dep, ...rest }) => rest),
      };
    }
    if (url.endsWith("/queryDiscountInfo")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: {
          collegeStudentTKt: true,
          collegeStudentTktDis: 0.75,
          earlyBirdTkt: true,
          earlyBirdTktDis: 0.85,
        },
      };
    }
    return { status: 0, message: "OK (Mock)", data: [] };
  };
}

export function useTraApp() {
  function createClient(overrideDryRun?: boolean): TraClient {
    const dryRun = overrideDryRun ?? settings.dryRun;
    return new TraClient({
      baseUrl: settings.baseUrl,
      deviceId: settings.deviceId,
      lang: settings.lang,
      token: settings.token,
      recaptchaToken: settings.recaptchaToken,
      hashAlgo: settings.hashAlgo,
      dryRun,
      transport: settings.demoMock ? createMockTransport() : undefined,
    });
  }

  function swapStations() {
    const tmp = sharedQuery.fromStation;
    sharedQuery.fromStation = sharedQuery.toStation;
    sharedQuery.toStation = tmp;
  }

  async function ensureBookableDate(
    client: TraClient,
    targetDate: string,
  ): Promise<SaleDateCheckResult | null> {
    parseDateStr(targetDate);
    if (client.dryRun || settings.skipDateCheck) {
      return null;
    }
    const window = await client.getSaleWindow(false);
    latestSaleWindow.value = window;
    const result = evaluateSaleDate(targetDate, window);
    latestSaleCheck.value = result;
    if (!result.canPurchase) {
      throw new Error(`${result.reason}（若僅想強制查詢，可在右上角設定開啟「略過購票日期檢查」）`);
    }
    return result;
  }

  return {
    settings,
    authSession,
    refreshAuthSession,
    signOutUser,
    hasPermission,
    sharedQuery,
    timetableDraft,
    seatsDraft,
    trainDraft,
    discountDraft,
    latestSaleWindow,
    latestSaleCheck,
    createClient,
    swapStations,
    ensureBookableDate,
    watchTasks,
    watchLogs,
    watchDraft,
    seatsPrefill,
    prefillSeatsFromTimetable,
    consumeSeatsPrefill,
    notifyPermission,
    soundEnabled,
    bannerAlert,
    nowMs,
    activeWatchCount,
    foundWatchCount,
    prefillWatcherFromSeats,
    addWatchTask,
    toggleWatchTask,
    removeWatchTask,
    runWatchCheckNow,
    enableBrowserNotifications,
    sendTestNotification,
    clearFoundBadge,
    clearWatchLogs,
    setMinWatchIntervalSec,
    appendWatchLog,
  };
}

const watchTasks = ref<WatchTask[]>([]);
const watchLogs = ref<WatchLogEntry[]>([]);
const notifyPermission = ref<BrowserNotificationPermission>(getNotificationPermission());
const soundEnabled = ref(true);
const nowMs = ref(Date.now());
const inFlightIds = new Set<string>();
let tickerStarted = false;

const bannerAlert = reactive({
  show: false,
  title: "",
  body: "",
});

const watchDraft = reactive<WatchTaskConfig>({
  ...persistedQueries.watcher,
  trainNos: [...persistedQueries.watcher.trainNos],
});

watch(
  [sharedQuery, timetableDraft, seatsDraft, watchDraft, trainDraft, discountDraft],
  () => {
    savePersistedQueryState({
      sharedQuery: { ...sharedQuery },
      timetable: { ...timetableDraft },
      seats: { ...seatsDraft },
      watcher: {
        ...watchDraft,
        trainNos: [...watchDraft.trainNos],
      },
      train: {
        trainNos: [...trainDraft.trainNos],
      },
      discount: { ...discountDraft },
    });
  },
  { deep: true },
);

export interface SeatsPrefillDraft {
  fromStation: string;
  toStation: string;
  date: string;
  startTime: string;
  endTime: string;
  trainNos: string[];
  nonce: number;
}

const seatsPrefill = ref<SeatsPrefillDraft | null>(null);

const activeWatchCount = computed(
  () => watchTasks.value.filter((t) => t.enabled).length,
);
const foundWatchCount = computed(
  () => watchTasks.value.filter((t) => t.status === "found").length,
);

function nowTimeClock(): string {
  return new Date().toLocaleTimeString("zh-TW", {
    timeZone: "Asia/Taipei",
    hour12: false,
  });
}

function appendWatchLog(
  taskId: string,
  level: WatchLogEntry["level"],
  text: string,
) {
  watchLogs.value.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    time: nowTimeClock(),
    taskId,
    level,
    user: authSession.user?.username || "訪客",
    ip: "瀏覽器",
    text,
  });
  if (watchLogs.value.length > 60) {
    watchLogs.value.length = 60;
  }
}

function updateDocumentTitle(alertTitle?: string) {
  if (typeof document === "undefined") return;
  if (alertTitle) {
    document.title = `【有票！】${alertTitle}`;
    return;
  }
  const found = watchTasks.value.filter((t) => t.status === "found");
  if (found.length > 0) {
    document.title = `(${found.length}筆有票) ${DEFAULT_TITLE}`;
  } else {
    document.title = DEFAULT_TITLE;
  }
}

function clearFoundBadge() {
  bannerAlert.show = false;
  updateDocumentTitle();
}

function clearWatchLogs() {
  watchLogs.value = [];
}

function prefillWatcherFromSeats(partial: Partial<WatchTaskConfig>) {
  Object.assign(watchDraft, {
    ...partial,
    trainNos: [...(partial.trainNos ?? [])],
  });
}

function prefillSeatsFromTimetable(params: {
  fromStation: string;
  toStation: string;
  date: string;
  trainNos: string[];
  startTime?: string;
  endTime?: string;
}) {
  if (params.fromStation) sharedQuery.fromStation = params.fromStation;
  if (params.toStation) sharedQuery.toStation = params.toStation;
  if (params.date) sharedQuery.date = params.date;
  seatsPrefill.value = {
    fromStation: sharedQuery.fromStation,
    toStation: sharedQuery.toStation,
    date: sharedQuery.date,
    startTime: params.startTime ?? "00:00",
    endTime: params.endTime ?? "23:59",
    trainNos: [...params.trainNos],
    nonce: Date.now() + Math.random(),
  };
}

function consumeSeatsPrefill(): SeatsPrefillDraft | null {
  const draft = seatsPrefill.value;
  if (!draft) return null;
  seatsPrefill.value = null;
  return draft;
}

function pruneExpiredLocalTasks(now = new Date()): number {
  const remaining: WatchTask[] = [];
  let removedCount = 0;
  for (const task of watchTasks.value) {
    if (inFlightIds.has(task.id)) {
      remaining.push(task);
      continue;
    }
    try {
      if (evaluatePreDepartureRemoval(task, now).expired) {
        removedCount += 1;
        appendWatchLog(
          task.id,
          "warning",
          `發車前 3 分鐘自動移除任務 (${task.fromStation}→${task.toStation} ${task.date})`,
        );
        continue;
      }
    } catch {
      // ignore invalid date
    }
    remaining.push(task);
  }
  if (removedCount > 0) {
    watchTasks.value = remaining;
    updateDocumentTitle();
  }
  return removedCount;
}

function ensureTickerRunning() {
  if (tickerStarted || typeof globalThis.setInterval !== "function") {
    return;
  }
  tickerStarted = true;
  globalThis.setInterval(() => {
    pruneExpiredLocalTasks();
    const current = Date.now();
    nowMs.value = current;
    for (const task of watchTasks.value) {
      if (!task.enabled || inFlightIds.has(task.id)) continue;
      if (task.nextCheckAtMs !== null && current >= task.nextCheckAtMs) {
        void runWatchCheckNow(task.id);
      }
    }
  }, 1000);
}

async function enableBrowserNotifications(): Promise<BrowserNotificationPermission> {
  const perm = await requestNotificationPermission();
  notifyPermission.value = perm;
  return perm;
}

function sendTestNotification(): boolean {
  notifyPermission.value = getNotificationPermission();
  const ok = sendBrowserNotification("TRA Redesign 測試通知", {
    body: "瀏覽器通知已啟用！當台鐵釋出車票時，會立即透過系統通知提醒您。",
    tag: "tra-redesign-test",
  });
  if (soundEnabled.value) {
    playChime();
  }
  if (ok) {
    bannerAlert.title = "測試通知已發送";
    bannerAlert.body = "若桌面或通知中心跳出提醒，代表背景盯票通知已可正常運作。";
    bannerAlert.show = true;
  }
  return ok;
}

async function runWatchCheckNow(taskId: string): Promise<void> {
  const task = watchTasks.value.find((t) => t.id === taskId);
  if (!task || inFlightIds.has(taskId)) return;

  inFlightIds.add(taskId);
  task.lastError = "";

  const client = new TraClient({
    baseUrl: settings.baseUrl,
    deviceId: settings.deviceId,
    lang: settings.lang,
    token: settings.token,
    recaptchaToken: settings.recaptchaToken,
    hashAlgo: settings.hashAlgo,
    dryRun: settings.dryRun,
    transport: settings.demoMock ? createMockTransport() : undefined,
  });

  let removedAsExpired = false;
  try {
    const res = await executeWatchCheck(client, task, {
      skipDateCheck: settings.skipDateCheck,
    });
    if (typeof res.resolvedDepartureAtMs === "number") {
      task.resolvedDepartureAtMs = res.resolvedDepartureAtMs;
    }
    if (res.outcome === "expired") {
      removedAsExpired = true;
      watchTasks.value = watchTasks.value.filter((t) => t.id !== task.id);
      appendWatchLog(
        task.id,
        "warning",
        `發車前 3 分鐘自動移除任務 (${task.fromStation}→${task.toStation} ${task.date})`,
      );
      updateDocumentTitle();
      return;
    }
    task.checkCount += 1;
    task.lastCheckedAt = nowTimeClock();
    task.lastRawPayload = res.rawPayload;
    task.lastMessage = res.message;
    if (res.saleCheck) {
      latestSaleWindow.value = res.saleCheck.window;
      latestSaleCheck.value = res.saleCheck;
    }

    if (res.outcome === "waiting_sale") {
      task.status = "waiting_sale";
      task.matchedTrains = [];
      task.notifiedSignature = "";
      appendWatchLog(task.id, "warning", res.message);
    } else if (res.outcome === "blocked_date") {
      task.status = "blocked";
      task.enabled = false;
      task.nextCheckAtMs = null;
      task.lastError = res.message;
      task.matchedTrains = [];
      appendWatchLog(task.id, "error", `停止盯票：${res.message}`);
      return;
    } else if (res.outcome === "dry_run") {
      task.status = task.enabled ? "watching" : "paused";
      appendWatchLog(task.id, "info", res.message);
    } else if (res.outcome === "empty") {
      task.status = task.enabled ? "watching" : "paused";
      task.matchedTrains = [];
      task.notifiedSignature = "";
      appendWatchLog(task.id, "info", res.message);
    } else if (res.outcome === "found") {
      task.status = "found";
      task.matchedTrains = res.matched;
      appendWatchLog(task.id, "success", res.message);

      if (res.shouldNotify) {
        task.notifiedSignature = res.signature;
        const notice = formatFoundNotification(task, res.matched);
        notifyPermission.value = getNotificationPermission();
        sendBrowserNotification(notice.title, {
          body: notice.body,
          tag: `tra-watch-${task.id}`,
          onClick: () => clearFoundBadge(),
        });
        if (soundEnabled.value) {
          playChime();
        }
        bannerAlert.title = notice.title;
        bannerAlert.body = notice.body;
        bannerAlert.show = true;
        updateDocumentTitle(notice.title);
      }

      if (task.stopOnFound) {
        task.enabled = false;
        task.nextCheckAtMs = null;
        appendWatchLog(task.id, "info", "已找到有票車次，依設定自動暫停此盯票任務");
        return;
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    task.checkCount += 1;
    task.lastCheckedAt = nowTimeClock();
    task.status = "error";
    task.lastError = msg;
    task.lastMessage = msg;
    appendWatchLog(task.id, "error", msg);
  } finally {
    inFlightIds.delete(taskId);
    if (!removedAsExpired && task.enabled) {
      const minSec = sanitizeMinWatchIntervalSec(settings.minWatchIntervalSec);
      const sec = Math.max(minSec, Number(task.intervalSec) || 30);
      task.intervalSec = sec;
      task.nextCheckAtMs = Date.now() + sec * 1000;
    }
  }
}

function setMinWatchIntervalSec(newMin: number): { minSec: number; adjustedCount: number } {
  const parsed = Math.floor(Number(newMin));
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 3600) {
    throw new Error("最短盯票秒數須介於 1 至 3600 秒之間");
  }
  settings.minWatchIntervalSec = parsed;
  if (watchDraft.intervalSec < parsed) {
    watchDraft.intervalSec = parsed;
  }
  let adjustedCount = 0;
  const now = Date.now();
  for (const task of watchTasks.value) {
    if (task.intervalSec < parsed) {
      task.intervalSec = parsed;
      adjustedCount += 1;
      if (task.enabled && task.nextCheckAtMs !== null) {
        task.nextCheckAtMs = Math.max(task.nextCheckAtMs, now + parsed * 1000);
      }
    }
  }
  appendWatchLog(
    "admin",
    "warning",
    `管理員調整最短盯票秒數為 ${parsed} 秒${adjustedCount > 0 ? `（已調整 ${adjustedCount} 個分頁任務）` : ""}`,
  );
  return { minSec: parsed, adjustedCount };
}

function addWatchTask(
  config: Partial<WatchTaskConfig> = {},
  runImmediately = true,
): WatchTask {
  const minSec = sanitizeMinWatchIntervalSec(settings.minWatchIntervalSec);
  const rawInterval = config.intervalSec ?? watchDraft.intervalSec;
  const parsedInterval = Math.floor(Number(rawInterval));
  if (rawInterval !== undefined && (!Number.isFinite(parsedInterval) || parsedInterval < minSec)) {
    throw new Error(`檢查間隔不可小於管理員設定的最短限制 (${minSec} 秒)`);
  }
  const merged: WatchTaskConfig = {
    fromStation: config.fromStation ?? watchDraft.fromStation,
    toStation: config.toStation ?? watchDraft.toStation,
    date: config.date ?? watchDraft.date,
    startTime: config.startTime ?? watchDraft.startTime,
    endTime: config.endTime ?? watchDraft.endTime,
    trainNos: [...(config.trainNos ?? watchDraft.trainNos)],
    ticketCount: Math.max(1, Number(config.ticketCount ?? watchDraft.ticketCount) || 1),
    bicycleCount: Math.max(0, Number(config.bicycleCount ?? watchDraft.bicycleCount) || 0),
    trainType: config.trainType ?? watchDraft.trainType,
    favSeat: config.favSeat ?? watchDraft.favSeat,
    allowStand: config.allowStand ?? watchDraft.allowStand,
    requireCollegeStudent: config.requireCollegeStudent ?? watchDraft.requireCollegeStudent,
    intervalSec: Math.min(3600, Math.max(minSec, Number.isFinite(parsedInterval) ? parsedInterval : Math.max(30, minSec))),
    stopOnFound: config.stopOnFound ?? watchDraft.stopOnFound,
    waitUntilOnSale: config.waitUntilOnSale ?? watchDraft.waitUntilOnSale,
  };

  parseDateStr(merged.date);
  if (!merged.fromStation || !merged.toStation) {
    throw new Error("請選擇起站與訖站");
  }
  if (evaluatePreDepartureRemoval(merged, new Date()).expired) {
    throw new Error("距離發車或監控結束時間已不足 3 分鐘，無法建立盯票任務");
  }

  const task: WatchTask = {
    ...merged,
    id: `watch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    enabled: true,
    status: "watching",
    checkCount: 0,
    lastCheckedAt: null,
    nextCheckAtMs: Date.now() + merged.intervalSec * 1000,
    lastMessage: "已建立盯票任務，準備檢查...",
    lastError: "",
    matchedTrains: [],
    notifiedSignature: "",
    lastRawPayload: null,
  };

  watchTasks.value.unshift(task);
  ensureTickerRunning();
  appendWatchLog(task.id, "info", `開始盯票：${task.date} (${task.startTime}~${task.endTime})`);

  if (runImmediately) {
    void runWatchCheckNow(task.id);
  }
  return task;
}

function toggleWatchTask(taskId: string) {
  const task = watchTasks.value.find((t) => t.id === taskId);
  if (!task) return;
  if (task.enabled) {
    task.enabled = false;
    task.nextCheckAtMs = null;
    if (task.status !== "found") {
      task.status = "paused";
    }
    appendWatchLog(task.id, "info", "已暫停盯票");
  } else {
    if (evaluatePreDepartureRemoval(task, new Date()).expired) {
      watchTasks.value = watchTasks.value.filter((t) => t.id !== task.id);
      appendWatchLog(
        task.id,
        "warning",
        `發車前 3 分鐘自動移除任務 (${task.fromStation}→${task.toStation} ${task.date})`,
      );
      updateDocumentTitle();
      return;
    }
    task.enabled = true;
    task.status = "watching";
    task.notifiedSignature = "";
    const minSec = sanitizeMinWatchIntervalSec(settings.minWatchIntervalSec);
    task.intervalSec = Math.max(minSec, Number(task.intervalSec) || 30);
    task.nextCheckAtMs = Date.now() + task.intervalSec * 1000;
    ensureTickerRunning();
    appendWatchLog(task.id, "info", "已恢復盯票");
    void runWatchCheckNow(task.id);
  }
}

function removeWatchTask(taskId: string) {
  watchTasks.value = watchTasks.value.filter((t) => t.id !== taskId);
  updateDocumentTitle();
}
