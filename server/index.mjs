import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TRA_BASE_URL,
  evaluatePreDepartureRemoval,
  executeServerWatchCheck,
  formatFoundNotification,
  parseDateStr,
} from "./traCore.mjs";
import { generateVapidKeys, sendWebPush } from "./webPush.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

function nowClock() {
  return new Date().toLocaleTimeString("zh-TW", {
    timeZone: "Asia/Taipei",
    hour12: false,
  });
}

function sanitizeMinIntervalSec(val, fallback = 5) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(3600, n);
}

function loadOrCreateState(stateFile) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  if (fs.existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      const settings = {
        hashAlgo: "sha256",
        token: "",
        recaptchaToken: "",
        deviceId: crypto.randomUUID(),
        lang: "zh-TW",
        skipDateCheck: false,
        demoMock: false,
        webhookUrl: "",
        minWatchIntervalSec: 5,
        ...(parsed.settings || {}),
      };
      settings.minWatchIntervalSec = sanitizeMinIntervalSec(settings.minWatchIntervalSec, 5);
      return {
        vapidKeys: parsed.vapidKeys?.publicKey ? parsed.vapidKeys : generateVapidKeys(),
        subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
        logs: Array.isArray(parsed.logs) ? parsed.logs : [],
        adminPassword: typeof parsed.adminPassword === "string" ? parsed.adminPassword : "",
        settings,
      };
    } catch {
      // Fall through to clean state if corrupted
    }
  }
  const initial = {
    vapidKeys: generateVapidKeys(),
    subscriptions: [],
    tasks: [],
    logs: [],
    adminPassword: "",
    settings: {
      hashAlgo: "sha256",
      token: "",
      recaptchaToken: "",
      deviceId: crypto.randomUUID(),
      lang: "zh-TW",
      skipDateCheck: false,
      demoMock: false,
      webhookUrl: "",
      minWatchIntervalSec: 5,
    },
  };
  fs.writeFileSync(stateFile, JSON.stringify(initial, null, 2), "utf8");
  return initial;
}

export function createBgWatcherServer(options = {}) {
  const stateFile = options.stateFile || path.join(PROJECT_ROOT, "data", "watcher-state.json");
  const distDir = options.distDir || path.join(PROJECT_ROOT, "dist");
  const publicDir = options.publicDir || path.join(PROJECT_ROOT, "public");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const pushSubject = options.subject || "mailto:admin@tra-redesign.local";
  const startedAt = Date.now();

  const state = loadOrCreateState(stateFile);
  const envAdminPassword = String(options.adminPassword ?? process.env.ADMIN_PASSWORD ?? "").trim();
  let adminPassword = envAdminPassword || String(state.adminPassword || "").trim();
  const disableAdminAuth = Boolean(options.disableAdminAuth);
  if (!disableAdminAuth && !adminPassword) {
    adminPassword = crypto.randomBytes(9).toString("base64url");
    state.adminPassword = adminPassword;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
  }
  const inFlight = new Set();
  const pendingTestTimers = new Set();

  function getMinWatchIntervalSec() {
    return sanitizeMinIntervalSec(state.settings.minWatchIntervalSec, 5);
  }

  function clampIntervalSec(raw) {
    const minSec = getMinWatchIntervalSec();
    const parsed = Math.floor(Number(raw));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return Math.max(30, minSec);
    }
    return Math.min(3600, Math.max(minSec, parsed));
  }

  function isAdminAuthorized(req) {
    if (disableAdminAuth) return true;
    if (!adminPassword) return false;
    const headerPw = String(req.headers["x-admin-password"] || "");
    const authHeader = String(req.headers.authorization || "");
    const bearerPw = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const candidate = headerPw || bearerPw;
    if (!candidate) return false;
    const expectedBuf = Buffer.from(adminPassword, "utf8");
    const candidateBuf = Buffer.from(candidate, "utf8");
    if (expectedBuf.length !== candidateBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, candidateBuf);
  }

  function getClientId(req) {
    return String(req.headers["x-client-id"] || "").trim();
  }

  function canClientAccessTask(task, clientId) {
    const owner = String(task?.ownerId || "").trim();
    if (!owner) {
      return !clientId;
    }
    return Boolean(clientId && owner === clientId);
  }

  function getClientVisibleTasksAndLogs(clientId) {
    const visibleTasks = state.tasks.filter((t) => canClientAccessTask(t, clientId));
    const visibleTaskIds = new Set(visibleTasks.map((t) => t.id));
    const visibleLogs = state.logs.filter((l) => visibleTaskIds.has(l.taskId));
    return { visibleTasks, visibleLogs };
  }

  function safeEndpointHost(endpoint) {
    try {
      return new URL(String(endpoint)).host;
    } catch {
      return "unknown";
    }
  }

  function saveState() {
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
  }

  function addLog(taskId, level, text) {
    state.logs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: nowClock(),
      taskId,
      level,
      text,
    });
    if (state.logs.length > 200) {
      state.logs.length = 200;
    }
  }

  async function broadcastNotification(payload) {
    let pushSent = 0;
    let pushFailed = 0;
    const stillValid = [];

    for (const sub of state.subscriptions) {
      try {
        const res = await sendWebPush(sub, payload, state.vapidKeys, {
          subject: pushSubject,
          fetchImpl,
        });
        if (res.ok) {
          pushSent += 1;
          stillValid.push(sub);
        } else if (res.gone) {
          pushFailed += 1;
        } else {
          pushFailed += 1;
          stillValid.push(sub);
        }
      } catch {
        pushFailed += 1;
        stillValid.push(sub);
      }
    }
    state.subscriptions = stillValid;

    let webhookSent = false;
    const webhookUrl = String(state.settings.webhookUrl || "").trim();
    if (webhookUrl) {
      try {
        const fullText = `**${payload.title}**\n${payload.body}`;
        const whResp = await fetchImpl(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: payload.title,
            body: payload.body,
            content: fullText,
            text: fullText,
          }),
        });
        webhookSent = whResp.ok;
      } catch {
        webhookSent = false;
      }
    }

    saveState();
    return { pushSent, pushFailed, webhookSent };
  }

  async function runTaskCheck(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task || inFlight.has(taskId)) return task || null;

    inFlight.add(taskId);
    task.lastError = "";
    let removedAsExpired = false;

    try {
      const res = await executeServerWatchCheck(task, {
        ...state.settings,
        fetchImpl,
      });
      if (typeof res.resolvedDepartureAtMs === "number") {
        task.resolvedDepartureAtMs = res.resolvedDepartureAtMs;
      }

      if (res.outcome === "expired") {
        removedAsExpired = true;
        state.tasks = state.tasks.filter((t) => t.id !== task.id);
        addLog(
          task.id,
          "warning",
          `發車前 3 分鐘自動移除後台任務 (${task.fromStation}→${task.toStation} ${task.date})`,
        );
        return {
          ...task,
          enabled: false,
          status: "expired",
          lastMessage: res.message,
          removed: true,
        };
      }

      task.checkCount += 1;
      task.lastCheckedAt = nowClock();
      task.lastMessage = res.message;

      if (res.outcome === "waiting_sale") {
        task.status = "waiting_sale";
        task.matchedTrains = [];
        task.notifiedSignature = "";
        addLog(task.id, "warning", res.message);
      } else if (res.outcome === "blocked_date") {
        task.status = "blocked";
        task.enabled = false;
        task.nextCheckAtMs = null;
        task.lastError = res.message;
        task.matchedTrains = [];
        addLog(task.id, "error", `停止後台盯票：${res.message}`);
      } else if (res.outcome === "empty") {
        task.status = task.enabled ? "watching" : "paused";
        task.matchedTrains = [];
        task.notifiedSignature = "";
        addLog(task.id, "info", res.message);
      } else if (res.outcome === "found") {
        task.status = "found";
        task.matchedTrains = res.matched;
        addLog(task.id, "success", res.message);

        if (res.shouldNotify) {
          task.notifiedSignature = res.signature;
          const notice = formatFoundNotification(task, res.matched);
          const delivery = await broadcastNotification({
            title: notice.title,
            body: notice.body,
            tag: `tra-bg-${task.id}`,
            url: "/",
          });
          addLog(
            task.id,
            "success",
            `已發送後台通知（Web Push 成功 ${delivery.pushSent} 台${delivery.webhookSent ? "、Webhook 成功" : ""}）`,
          );
        }

        if (task.stopOnFound) {
          task.enabled = false;
          task.nextCheckAtMs = null;
          addLog(task.id, "info", "已找到有票車次，自動暫停此後台盯票任務");
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      task.checkCount += 1;
      task.lastCheckedAt = nowClock();
      task.status = "error";
      task.lastError = msg;
      task.lastMessage = msg;
      addLog(task.id, "error", msg);
    } finally {
      inFlight.delete(taskId);
      if (!removedAsExpired && task.enabled) {
        const sec = clampIntervalSec(task.intervalSec);
        task.intervalSec = sec;
        task.nextCheckAtMs = Date.now() + sec * 1000;
      }
      saveState();
    }
    return task;
  }

  function pruneExpiredTasks(now = new Date()) {
    const remaining = [];
    let removedCount = 0;
    for (const task of state.tasks) {
      if (inFlight.has(task.id)) {
        remaining.push(task);
        continue;
      }
      try {
        if (evaluatePreDepartureRemoval(task, now).expired) {
          removedCount += 1;
          addLog(
            task.id,
            "warning",
            `發車前 3 分鐘自動移除後台任務 (${task.fromStation}→${task.toStation} ${task.date})`,
          );
          continue;
        }
      } catch {
        // Keep task if date parsing somehow fails unexpectedly
      }
      remaining.push(task);
    }
    if (removedCount > 0) {
      state.tasks = remaining;
      saveState();
    }
    return removedCount;
  }

  let timer = null;
  if (!options.disableTicker) {
    timer = setInterval(() => {
      pruneExpiredTasks();
      const now = Date.now();
      for (const task of state.tasks) {
        if (!task.enabled || inFlight.has(task.id)) continue;
        if (task.nextCheckAtMs !== null && now >= task.nextCheckAtMs) {
          void runTaskCheck(task.id);
        }
      }
    }, 1000);
    timer.unref?.();
  }

  async function handleTraProxy(req, res, pathname) {
    const subPath = pathname.replace(/^\/api\/tra\/?/, "");
    const targetUrl = `${TRA_BASE_URL}/${subPath}`;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);

    const forwardHeaders = {};
    for (const key of ["content-type", "accept", "time", "code", "deviceid", "lang", "recaptchatoken", "version", "model", "token"]) {
      if (req.headers[key]) forwardHeaders[key] = String(req.headers[key]);
    }
    try {
      const upstream = await fetchImpl(targetUrl, {
        method: req.method || "POST",
        headers: forwardHeaders,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      });
      const respBuf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      });
      res.end(respBuf);
    } catch (err) {
      sendJson(res, 502, { status: -1, message: `代理連線台鐵失敗: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  function staticCacheControl(filePath) {
    const baseName = path.basename(filePath);
    const ext = path.extname(filePath);
    if (ext === ".html" || baseName === "sw.js" || ext === ".webmanifest") {
      return "no-store, no-cache, must-revalidate";
    }
    if (filePath.includes(`${path.sep}assets${path.sep}`)) {
      return "public, max-age=31536000, immutable";
    }
    return "no-cache";
  }

  function tryServeStatic(res, pathname) {
    const cleanRel = decodeURIComponent(pathname).replace(/^\/+/, "");
    if (cleanRel.includes("..")) {
      res.writeHead(403);
      res.end("Forbidden");
      return true;
    }

    const candidates = [];
    if (cleanRel) {
      candidates.push(path.join(distDir, cleanRel));
      candidates.push(path.join(publicDir, cleanRel));
    } else {
      candidates.push(path.join(distDir, "index.html"));
    }

    for (const fp of candidates) {
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp);
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Cache-Control": staticCacheControl(fp),
        });
        fs.createReadStream(fp).pipe(res);
        return true;
      }
    }

    // SPA history fallback if dist/index.html exists
    const fallback = path.join(distDir, "index.html");
    if (!pathname.startsWith("/api/") && fs.existsSync(fallback)) {
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[".html"],
        "Cache-Control": "no-store, no-cache, must-revalidate",
      });
      fs.createReadStream(fallback).pipe(res);
      return true;
    }
    return false;
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = reqUrl.pathname;
    const method = req.method || "GET";

    try {
      if (pathname.startsWith("/api/tra")) {
        await handleTraProxy(req, res, pathname);
        return;
      }

      if (pathname === "/api/bg/health" && method === "GET") {
        pruneExpiredTasks();
        sendJson(res, 200, {
          ok: true,
          activeTasks: state.tasks.filter((t) => t.enabled).length,
          totalTasks: state.tasks.length,
          subscriptionCount: state.subscriptions.length,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
          demoMock: Boolean(state.settings.demoMock),
          minWatchIntervalSec: getMinWatchIntervalSec(),
        });
        return;
      }

      if (pathname === "/api/bg/vapid-public-key" && method === "GET") {
        sendJson(res, 200, { publicKey: state.vapidKeys.publicKey });
        return;
      }

      if (pathname === "/api/bg/subscribe" && method === "POST") {
        const sub = await readJsonBody(req);
        if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
          sendJson(res, 400, { error: "無效的 PushSubscription 物件" });
          return;
        }
        state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
        state.subscriptions.push(sub);
        saveState();
        sendJson(res, 200, { ok: true, subscriptionCount: state.subscriptions.length });
        return;
      }

      if (pathname === "/api/bg/unsubscribe" && method === "POST") {
        const { endpoint } = await readJsonBody(req);
        if (endpoint) {
          state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== endpoint);
          saveState();
        }
        sendJson(res, 200, { ok: true, subscriptionCount: state.subscriptions.length });
        return;
      }

      if (pathname === "/api/bg/test-push" && method === "POST") {
        const body = await readJsonBody(req);
        const rawDelay = Number(body.delaySec ?? 0);
        const delaySec = Number.isFinite(rawDelay) && rawDelay > 0 ? Math.min(300, rawDelay) : 0;
        const payload = {
          title: body.title || "TRA Redesign 後台測試推播",
          body: body.body || "即使網頁已關閉，只要看到這則系統通知，代表背景 Web Push 已可正常送達！",
          tag: "tra-bg-test",
          url: "/",
        };

        if (delaySec > 0) {
          const delayMs = Math.round(delaySec * 1000);
          const sendAtMs = Date.now() + delayMs;
          addLog("system", "info", `已預約 ${delaySec} 秒後發送關頁測試推播`);
          saveState();
          const t = setTimeout(async () => {
            pendingTestTimers.delete(t);
            try {
              const delivery = await broadcastNotification(payload);
              addLog("system", "info", `延遲測試推播已送出：成功 ${delivery.pushSent} 台 / 失敗 ${delivery.pushFailed} 台`);
            } catch (err) {
              addLog("system", "error", `延遲測試推播失敗：${err instanceof Error ? err.message : String(err)}`);
            }
            saveState();
          }, delayMs);
          t.unref?.();
          pendingTestTimers.add(t);
          sendJson(res, 200, {
            ok: true,
            scheduled: true,
            delaySec,
            sendAtMs,
            subscriptionCount: state.subscriptions.length,
          });
          return;
        }

        const delivery = await broadcastNotification(payload);
        addLog("system", "info", `發送測試推播：成功 ${delivery.pushSent} 台 / 失敗 ${delivery.pushFailed} 台`);
        saveState();
        sendJson(res, 200, { ok: true, scheduled: false, ...delivery, subscriptionCount: state.subscriptions.length });
        return;
      }

      if (pathname === "/api/bg/settings" && method === "GET") {
        sendJson(res, 200, { settings: state.settings });
        return;
      }

      if (pathname === "/api/bg/settings" && method === "POST") {
        const incoming = await readJsonBody(req);
        const { minWatchIntervalSec: _ignoredAdminMin, ...safeIncoming } = incoming || {};
        state.settings = {
          ...state.settings,
          ...safeIncoming,
        };
        saveState();
        sendJson(res, 200, { ok: true, settings: state.settings });
        return;
      }

      if (pathname === "/api/admin/login" && method === "POST") {
        const body = await readJsonBody(req);
        if (disableAdminAuth) {
          sendJson(res, 200, { ok: true, authRequired: false, authenticated: true });
          return;
        }
        const pw = String(body.password || "");
        const expectedBuf = Buffer.from(adminPassword, "utf8");
        const candidateBuf = Buffer.from(pw, "utf8");
        const matched =
          Boolean(pw) &&
          expectedBuf.length === candidateBuf.length &&
          crypto.timingSafeEqual(expectedBuf, candidateBuf);
        if (!matched) {
          sendJson(res, 401, { ok: false, error: "管理員密碼錯誤", authRequired: true });
          return;
        }
        sendJson(res, 200, { ok: true, authRequired: true, authenticated: true });
        return;
      }

      if (pathname === "/api/admin/overview" && method === "GET") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, {
            error: "需要管理員密碼驗證",
            authRequired: true,
            authenticated: false,
          });
          return;
        }
        pruneExpiredTasks();
        const minSec = getMinWatchIntervalSec();
        sendJson(res, 200, {
          ok: true,
          authRequired: !disableAdminAuth,
          authenticated: true,
          minWatchIntervalSec: minSec,
          health: {
            ok: true,
            activeTasks: state.tasks.filter((t) => t.enabled).length,
            totalTasks: state.tasks.length,
            subscriptionCount: state.subscriptions.length,
            uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
            demoMock: Boolean(state.settings.demoMock),
            minWatchIntervalSec: minSec,
          },
          settings: {
            minWatchIntervalSec: minSec,
            demoMock: Boolean(state.settings.demoMock),
            skipDateCheck: Boolean(state.settings.skipDateCheck),
            webhookUrl: String(state.settings.webhookUrl || ""),
            hashAlgo: String(state.settings.hashAlgo || "sha256"),
            lang: String(state.settings.lang || "zh-TW"),
          },
          tasks: state.tasks,
          logs: state.logs,
          subscriptions: state.subscriptions.map((s, idx) => ({
            index: idx + 1,
            endpointHost: safeEndpointHost(s.endpoint),
          })),
        });
        return;
      }

      if (pathname === "/api/admin/config" && method === "POST") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const body = await readJsonBody(req);
        const requestedMin = Number(body.minWatchIntervalSec);
        if (!Number.isFinite(requestedMin) || requestedMin < 1 || requestedMin > 3600) {
          sendJson(res, 400, { error: "最短盯票秒數須介於 1 至 3600 秒之間" });
          return;
        }
        const newMin = Math.floor(requestedMin);
        state.settings.minWatchIntervalSec = newMin;

        let adjustedTasks = 0;
        const now = Date.now();
        for (const task of state.tasks) {
          if (Number(task.intervalSec) < newMin) {
            task.intervalSec = newMin;
            adjustedTasks += 1;
            if (task.enabled && task.nextCheckAtMs !== null) {
              task.nextCheckAtMs = Math.max(task.nextCheckAtMs, now + newMin * 1000);
            }
          }
        }
        addLog(
          "admin",
          "warning",
          `管理員設定最短盯票秒數為 ${newMin} 秒${adjustedTasks > 0 ? `（已同步上調 ${adjustedTasks} 個現有任務間隔）` : ""}`,
        );
        saveState();
        sendJson(res, 200, {
          ok: true,
          minWatchIntervalSec: newMin,
          adjustedTasks,
          tasks: state.tasks,
          logs: state.logs,
        });
        return;
      }

      if (pathname === "/api/admin/logs/clear" && method === "POST") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        state.logs = [];
        addLog("admin", "info", "管理員已清空後台日誌");
        saveState();
        sendJson(res, 200, { ok: true, logs: state.logs });
        return;
      }

      const adminTaskActionMatch = /^\/api\/admin\/tasks\/([^/]+)\/(toggle|check)$/.exec(pathname);
      if (adminTaskActionMatch && method === "POST") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const [, id, action] = adminTaskActionMatch;
        const task = state.tasks.find((t) => t.id === id);
        if (!task) {
          sendJson(res, 404, { error: "找不到該盯票任務" });
          return;
        }
        if (action === "toggle") {
          task.enabled = !task.enabled;
          if (task.enabled) {
            if (evaluatePreDepartureRemoval(task, new Date()).expired) {
              state.tasks = state.tasks.filter((t) => t.id !== task.id);
              addLog(
                task.id,
                "warning",
                `發車前 3 分鐘自動移除後台任務 (${task.fromStation}→${task.toStation} ${task.date})`,
              );
              saveState();
              sendJson(res, 200, { task: { ...task, enabled: false, status: "expired" }, removed: true, logs: state.logs });
              return;
            }
            task.status = "watching";
            task.notifiedSignature = "";
            task.intervalSec = clampIntervalSec(task.intervalSec);
            task.nextCheckAtMs = Date.now() + task.intervalSec * 1000;
            addLog(task.id, "info", "管理員恢復後台盯票");
            saveState();
            const checked = await runTaskCheck(task.id);
            const removed = !state.tasks.some((t) => t.id === task.id);
            sendJson(res, 200, { task: checked, removed, logs: state.logs });
            return;
          }
          task.nextCheckAtMs = null;
          if (task.status !== "found") task.status = "paused";
          addLog(task.id, "info", "管理員暫停後台盯票");
          saveState();
          sendJson(res, 200, { task, removed: false, logs: state.logs });
          return;
        }
        if (action === "check") {
          const checked = await runTaskCheck(task.id);
          const removed = !state.tasks.some((t) => t.id === task.id);
          sendJson(res, 200, { task: checked, removed, logs: state.logs });
          return;
        }
      }

      const adminTaskDeleteMatch = /^\/api\/admin\/tasks\/([^/]+)$/.exec(pathname);
      if (adminTaskDeleteMatch && method === "DELETE") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const [, id] = adminTaskDeleteMatch;
        const target = state.tasks.find((t) => t.id === id);
        if (!target) {
          sendJson(res, 404, { error: "找不到該盯票任務" });
          return;
        }
        state.tasks = state.tasks.filter((t) => t.id !== id);
        addLog(id, "warning", `管理員已刪除後台盯票任務 (${target.fromStation}→${target.toStation} ${target.date})`);
        saveState();
        sendJson(res, 200, { ok: true, logs: state.logs });
        return;
      }

      if (pathname === "/api/bg/tasks" && method === "GET") {
        pruneExpiredTasks();
        const clientId = getClientId(req);
        const { visibleTasks, visibleLogs } = getClientVisibleTasksAndLogs(clientId);
        sendJson(res, 200, {
          tasks: visibleTasks,
          logs: visibleLogs,
          subscriptionCount: state.subscriptions.length,
        });
        return;
      }

      if (pathname === "/api/bg/tasks" && method === "POST") {
        const clientId = getClientId(req);
        const body = await readJsonBody(req);
        parseDateStr(body.date);
        if (!body.fromStation || !body.toStation) {
          sendJson(res, 400, { error: "請提供起站與訖站代碼" });
          return;
        }
        const minSec = getMinWatchIntervalSec();
        const hasRequestedInterval =
          body.intervalSec !== undefined && body.intervalSec !== null && body.intervalSec !== "";
        const requestedInterval = Number(body.intervalSec);
        if (
          hasRequestedInterval &&
          (!Number.isFinite(requestedInterval) || requestedInterval < minSec)
        ) {
          addLog(
            "admin",
            "warning",
            `拒絕建立過短間隔任務（請求 ${String(body.intervalSec)} 秒 < 最短限制 ${minSec} 秒）`,
          );
          saveState();
          sendJson(res, 400, {
            error: `檢查間隔不可小於管理員設定的最短限制 (${minSec} 秒)`,
            minWatchIntervalSec: minSec,
          });
          return;
        }
        const intervalSec = clampIntervalSec(hasRequestedInterval ? requestedInterval : Math.max(30, minSec));
        const task = {
          id: `bg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          ownerId: clientId,
          fromStation: String(body.fromStation),
          toStation: String(body.toStation),
          date: String(body.date),
          startTime: String(body.startTime || "00:00"),
          endTime: String(body.endTime || "23:59"),
          trainNos: Array.isArray(body.trainNos) ? body.trainNos.map(String).filter(Boolean) : [],
          ticketCount: Math.max(1, Number(body.ticketCount) || 1),
          bicycleCount: Math.max(0, Number(body.bicycleCount) || 0),
          trainType: String(body.trainType || "NORMAL"),
          favSeat: String(body.favSeat || "NONE"),
          allowStand: Boolean(body.allowStand),
          requireCollegeStudent: Boolean(body.requireCollegeStudent),
          intervalSec,
          stopOnFound: body.stopOnFound !== undefined ? Boolean(body.stopOnFound) : true,
          waitUntilOnSale: Boolean(body.waitUntilOnSale),
          resolvedDepartureAtMs:
            typeof body.resolvedDepartureAtMs === "number" && Number.isFinite(body.resolvedDepartureAtMs)
              ? body.resolvedDepartureAtMs
              : null,
          enabled: true,
          status: "watching",
          checkCount: 0,
          lastCheckedAt: null,
          nextCheckAtMs: Date.now() + intervalSec * 1000,
          lastMessage: "已建立後台盯票任務...",
          lastError: "",
          matchedTrains: [],
          notifiedSignature: "",
        };
        if (evaluatePreDepartureRemoval(task, new Date()).expired) {
          sendJson(res, 400, {
            error: "距離發車或監控結束時間已不足 3 分鐘，無法建立盯票任務",
          });
          return;
        }
        state.tasks.unshift(task);
        addLog(task.id, "info", `建立後台盯票：${task.date} (${task.startTime}~${task.endTime})`);
        saveState();
        let checkedTask = task;
        if (body.runImmediately !== false) {
          checkedTask = await runTaskCheck(task.id);
        }
        const removed = !state.tasks.some((t) => t.id === task.id);
        const { visibleLogs } = getClientVisibleTasksAndLogs(clientId);
        sendJson(res, 201, { task: checkedTask, removed, logs: visibleLogs });
        return;
      }

      const taskActionMatch = /^\/api\/bg\/tasks\/([^/]+)\/(toggle|check)$/.exec(pathname);
      if (taskActionMatch && method === "POST") {
        const clientId = getClientId(req);
        const [, id, action] = taskActionMatch;
        const task = state.tasks.find((t) => t.id === id);
        if (!task || !canClientAccessTask(task, clientId)) {
          sendJson(res, 404, { error: "找不到該盯票任務" });
          return;
        }
        if (action === "toggle") {
          task.enabled = !task.enabled;
          if (task.enabled) {
            if (evaluatePreDepartureRemoval(task, new Date()).expired) {
              state.tasks = state.tasks.filter((t) => t.id !== task.id);
              addLog(
                task.id,
                "warning",
                `發車前 3 分鐘自動移除後台任務 (${task.fromStation}→${task.toStation} ${task.date})`,
              );
              saveState();
              const { visibleLogs } = getClientVisibleTasksAndLogs(clientId);
              sendJson(res, 200, { task: { ...task, enabled: false, status: "expired" }, removed: true, logs: visibleLogs });
              return;
            }
            task.status = "watching";
            task.notifiedSignature = "";
            task.intervalSec = clampIntervalSec(task.intervalSec);
            task.nextCheckAtMs = Date.now() + task.intervalSec * 1000;
            addLog(task.id, "info", "恢復後台盯票");
            saveState();
            const checked = await runTaskCheck(task.id);
            const removed = !state.tasks.some((t) => t.id === task.id);
            const { visibleLogs } = getClientVisibleTasksAndLogs(clientId);
            sendJson(res, 200, { task: checked, removed, logs: visibleLogs });
            return;
          } else {
            task.nextCheckAtMs = null;
            if (task.status !== "found") task.status = "paused";
            addLog(task.id, "info", "暫停後台盯票");
            saveState();
          }
          const { visibleLogs } = getClientVisibleTasksAndLogs(clientId);
          sendJson(res, 200, { task, removed: false, logs: visibleLogs });
          return;
        }
        if (action === "check") {
          const checked = await runTaskCheck(task.id);
          const removed = !state.tasks.some((t) => t.id === task.id);
          const { visibleLogs } = getClientVisibleTasksAndLogs(clientId);
          sendJson(res, 200, { task: checked, removed, logs: visibleLogs });
          return;
        }
      }

      const taskDeleteMatch = /^\/api\/bg\/tasks\/([^/]+)$/.exec(pathname);
      if (taskDeleteMatch && method === "DELETE") {
        const clientId = getClientId(req);
        const [, id] = taskDeleteMatch;
        const target = state.tasks.find((t) => t.id === id);
        if (!target || !canClientAccessTask(target, clientId)) {
          sendJson(res, 404, { error: "找不到該盯票任務" });
          return;
        }
        state.tasks = state.tasks.filter((t) => t.id !== id);
        addLog(id, "warning", `已刪除後台盯票任務 (${target.fromStation}→${target.toStation} ${target.date})`);
        saveState();
        const { visibleLogs } = getClientVisibleTasksAndLogs(clientId);
        sendJson(res, 200, { ok: true, logs: visibleLogs });
        return;
      }

      if (tryServeStatic(res, pathname)) {
        return;
      }

      sendJson(res, 404, { error: "Not Found" });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  return {
    server,
    state,
    adminPassword,
    runTaskCheck,
    pruneExpiredTasks,
    broadcastNotification,
    close: () => {
      if (timer) clearInterval(timer);
      for (const t of pendingTestTimers) clearTimeout(t);
      pendingTestTimers.clear();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const port = Number(process.env.PORT) || 7241;
  const host = process.env.HOST || "127.0.0.1";
  const instance = createBgWatcherServer();
  instance.server.listen(port, host, () => {
    console.log(`TRA-Redesign 後台盯票與推播伺服器已啟動: http://${host}:${port}`);
    console.log(`管理員後台網址: http://${host}:${port}/admin`);
    if (process.env.ADMIN_PASSWORD) {
      console.log("管理員後台密碼：使用環境變數 ADMIN_PASSWORD");
    } else {
      console.log(`管理員後台密碼（自動產生）：${instance.adminPassword}`);
    }
  });
}
