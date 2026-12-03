import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  buildPublicUser,
  createPkcePair,
  defaultPermissionsForRole,
  extractClientIp,
  hashPassword,
  normalizeAuthConfig,
  parseCookies,
  sanitizePermissions,
  signSignedToken,
  verifyJwtWithJwks,
  verifyPassword,
  verifySignedToken,
} from "./auth.mjs";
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
        users: Array.isArray(parsed.users) ? parsed.users : [],
        authConfig: normalizeAuthConfig(parsed.authConfig || {}, process.env),
        sessionSecret:
          typeof parsed.sessionSecret === "string" && parsed.sessionSecret.length >= 16
            ? parsed.sessionSecret
            : crypto.randomBytes(32).toString("hex"),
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
    users: [],
    authConfig: normalizeAuthConfig({}, process.env),
    sessionSecret: crypto.randomBytes(32).toString("hex"),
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
  if (options.authConfig && typeof options.authConfig === "object") {
    state.authConfig = normalizeAuthConfig(
      { ...state.authConfig, ...options.authConfig },
      process.env,
    );
  }
  const envAdminPassword = String(options.adminPassword ?? process.env.ADMIN_PASSWORD ?? "").trim();
  let adminPassword = envAdminPassword || String(state.adminPassword || "").trim();
  const disableAdminAuth = Boolean(options.disableAdminAuth);
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY !== "false";
  const logToConsole = options.logToConsole ?? false;
  if (!disableAdminAuth && !adminPassword) {
    adminPassword = crypto.randomBytes(9).toString("base64url");
    state.adminPassword = adminPassword;
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
  }
  const inFlight = new Set();
  const pendingTestTimers = new Set();
  const oidcDiscoveryCache = { issuer: "", expiresAt: 0, doc: null };
  const requestLogContext = new AsyncLocalStorage();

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

  function isHttpsRequest(req) {
    if (trustProxy) {
      const xfProto = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim()
        .toLowerCase();
      if (xfProto === "https") return true;
      if (xfProto === "http") return false;
    }
    return Boolean(req.socket?.encrypted);
  }

  function appendSetCookie(res, cookieStr) {
    const prev = res.getHeader("Set-Cookie");
    if (!prev) {
      res.setHeader("Set-Cookie", [cookieStr]);
    } else if (Array.isArray(prev)) {
      res.setHeader("Set-Cookie", [...prev, cookieStr]);
    } else {
      res.setHeader("Set-Cookie", [String(prev), cookieStr]);
    }
  }

  function setSessionCookie(req, res, user) {
    const token = signSignedToken({ uid: user.id }, state.sessionSecret, 7 * 24 * 3600);
    const secureFlag = isHttpsRequest(req) ? "; Secure" : "";
    appendSetCookie(
      res,
      `tra_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secureFlag}`,
    );
  }

  function clearSessionCookie(req, res) {
    const secureFlag = isHttpsRequest(req) ? "; Secure" : "";
    appendSetCookie(res, `tra_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`);
  }

  function getAuthPublicConfig() {
    const cfg = state.authConfig;
    return {
      accessMode: cfg.accessMode,
      allowLocalLogin: cfg.allowLocalLogin,
      allowSelfRegister: cfg.allowSelfRegister,
      ssoEnabled: Boolean(cfg.oidcEnabled && cfg.issuerUrl && cfg.clientId),
      proxyHeaderEnabled: Boolean(cfg.proxyHeaderEnabled),
      oidcEnabled: Boolean(cfg.oidcEnabled),
      issuerUrl: cfg.issuerUrl,
      clientId: cfg.clientId,
      hasClientSecret: Boolean(cfg.clientSecret),
      redirectUri: cfg.redirectUri,
      scopes: cfg.scopes,
      adminGroup: cfg.adminGroup,
    };
  }

  function upsertAuthentikUser(profile) {
    const sub = String(profile.sub || "").trim();
    const usernameRaw = String(
      profile.preferred_username || profile.username || profile.email || sub,
    ).trim();
    const username = usernameRaw || `authentik-${crypto.randomBytes(4).toString("hex")}`;
    const email = String(profile.email || "").trim();
    const displayName = String(profile.name || profile.preferred_username || username).trim();
    const groups = Array.isArray(profile.groups)
      ? profile.groups.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    const adminGroup = state.authConfig.adminGroup;
    const isAuthentikAdmin = Boolean(adminGroup && groups.includes(adminGroup));

    let user = state.users.find(
      (u) =>
        (u.provider === "authentik" && sub && u.externalSub === sub) ||
        u.username.toLowerCase() === username.toLowerCase(),
    );
    const nowIso = new Date().toISOString();

    if (!user) {
      const role = isAuthentikAdmin ? "admin" : "user";
      user = {
        id: `usr-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
        username,
        displayName,
        email,
        provider: "authentik",
        externalSub: sub || null,
        groups,
        role,
        permissions: defaultPermissionsForRole(role),
        enabled: true,
        passwordHash: null,
        createdAt: nowIso,
        lastLoginAt: nowIso,
      };
      state.users.unshift(user);
    } else {
      user.displayName = displayName || user.displayName;
      if (email) user.email = email;
      if (sub) user.externalSub = sub;
      user.groups = groups;
      if (isAuthentikAdmin && user.role !== "admin") {
        user.role = "admin";
        if (!user.permissions.includes("admin:access")) {
          user.permissions = sanitizePermissions([...user.permissions, "admin:access"], "admin");
        }
      }
      user.lastLoginAt = nowIso;
    }
    saveState();
    return user;
  }

  function resolveSessionUserFromCookie(req) {
    const cookies = parseCookies(req?.headers?.cookie);
    if (cookies.tra_session) {
      const claims = verifySignedToken(cookies.tra_session, state.sessionSecret);
      if (claims?.uid) {
        return state.users.find((u) => u.id === claims.uid) || null;
      }
    }
    return null;
  }

  function resolveRequestUserState(req) {
    const ctx = requestLogContext.getStore();
    const cookieUser = resolveSessionUserFromCookie(req);
    if (cookieUser) {
      if (ctx && ctx.req === req) {
        ctx.user = cookieUser;
        ctx.resolved = true;
      }
      return { user: cookieUser, disabledAccount: cookieUser.enabled === false };
    }

    if (state.authConfig.proxyHeaderEnabled) {
      const proxyUser = String(req.headers["x-authentik-username"] || "").trim();
      const proxyUid = String(req.headers["x-authentik-uid"] || "").trim();
      const proxyEmail = String(req.headers["x-authentik-email"] || "").trim();
      if (proxyUser || proxyUid || proxyEmail) {
        const groupsRaw = String(req.headers["x-authentik-groups"] || "");
        const groups = groupsRaw
          .split(/[|,]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const user = upsertAuthentikUser({
          sub: proxyUid || proxyUser || proxyEmail,
          preferred_username: proxyUser || proxyEmail || proxyUid,
          name: String(req.headers["x-authentik-name"] || proxyUser || proxyEmail),
          email: proxyEmail,
          groups,
        });
        if (ctx && ctx.req === req) {
          ctx.user = user;
          ctx.resolved = true;
        }
        return { user, disabledAccount: user.enabled === false };
      }
    }

    if (ctx && ctx.req === req) {
      ctx.resolved = true;
    }
    return { user: null, disabledAccount: false };
  }

  function userHasPermission(user, perm) {
    if (!user) {
      if (state.authConfig.accessMode === "authenticated_only") return false;
      return perm !== "admin:access";
    }
    if (user.enabled === false) return false;
    return Array.isArray(user.permissions) && user.permissions.includes(perm);
  }

  function requireServiceAccess(req, res, requiredPerm) {
    const { user, disabledAccount } = resolveRequestUserState(req);
    if (disabledAccount || (user && user.enabled === false)) {
      sendJson(res, 403, { error: "此帳號已被管理員停用，請聯繫管理員", accountDisabled: true });
      return { ok: false, user: null };
    }
    if (state.authConfig.accessMode === "authenticated_only" && !user) {
      sendJson(res, 401, {
        error: "系統目前僅限已登入使用者使用，請先登入",
        authRequired: true,
        accessMode: state.authConfig.accessMode,
      });
      return { ok: false, user: null };
    }
    if (requiredPerm && !userHasPermission(user, requiredPerm)) {
      sendJson(res, 403, {
        error: `您的帳號缺少權限：${PERMISSION_LABELS[requiredPerm] || requiredPerm}`,
        missingPermission: requiredPerm,
      });
      return { ok: false, user };
    }
    return { ok: true, user };
  }

  function isAdminAuthorized(req) {
    if (disableAdminAuth) return true;
    const ctx = requestLogContext.getStore();
    const headerPw = String(req.headers["x-admin-password"] || "");
    const authHeader = String(req.headers.authorization || "");
    const bearerPw = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const candidate = headerPw || bearerPw;
    if (candidate && adminPassword) {
      const expectedBuf = Buffer.from(adminPassword, "utf8");
      const candidateBuf = Buffer.from(candidate, "utf8");
      if (expectedBuf.length === candidateBuf.length && crypto.timingSafeEqual(expectedBuf, candidateBuf)) {
        if (ctx && ctx.req === req) {
          ctx.adminByPassword = true;
        }
        return true;
      }
    }
    const { user, disabledAccount } = resolveRequestUserState(req);
    if (
      !disabledAccount &&
      user &&
      user.enabled !== false &&
      user.role === "admin" &&
      userHasPermission(user, "admin:access")
    ) {
      return true;
    }
    return false;
  }

  function getClientId(req, user = null) {
    if (user?.id) {
      return `user:${user.id}`;
    }
    return String(req.headers["x-client-id"] || "").trim();
  }

  function computeRedirectUri(req) {
    if (state.authConfig.redirectUri) return state.authConfig.redirectUri;
    const forwardedHost = trustProxy
      ? String(req.headers["x-forwarded-host"] || "").split(",")[0].trim()
      : "";
    const host = forwardedHost || String(req.headers.host || "127.0.0.1:7241");
    const proto = isHttpsRequest(req) ? "https" : "http";
    return `${proto}://${host}/api/auth/callback`;
  }

  async function resolveOidcDiscovery() {
    const cfg = state.authConfig;
    if (
      cfg.authorizationEndpoint &&
      cfg.tokenEndpoint &&
      (cfg.jwksUri || cfg.userinfoEndpoint)
    ) {
      return {
        authorization_endpoint: cfg.authorizationEndpoint,
        token_endpoint: cfg.tokenEndpoint,
        userinfo_endpoint: cfg.userinfoEndpoint,
        jwks_uri: cfg.jwksUri,
        end_session_endpoint: cfg.endSessionEndpoint,
        issuer: cfg.issuerUrl,
      };
    }

    const issuer = cfg.issuerUrl;
    if (!issuer) throw new Error("尚未設定 Authentik Issuer URL");
    if (oidcDiscoveryCache.doc && oidcDiscoveryCache.issuer === issuer && Date.now() < oidcDiscoveryCache.expiresAt) {
      return oidcDiscoveryCache.doc;
    }

    const discoveryUrl = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
    const resp = await fetchImpl(discoveryUrl, { headers: { Accept: "application/json" } });
    if (!resp.ok) {
      throw new Error(`無法取得 Authentik OIDC 設定 (${resp.status})`);
    }
    const doc = await resp.json();
    const resolved = {
      ...doc,
      authorization_endpoint: cfg.authorizationEndpoint || doc.authorization_endpoint,
      token_endpoint: cfg.tokenEndpoint || doc.token_endpoint,
      userinfo_endpoint: cfg.userinfoEndpoint || doc.userinfo_endpoint,
      jwks_uri: cfg.jwksUri || doc.jwks_uri,
      end_session_endpoint: cfg.endSessionEndpoint || doc.end_session_endpoint,
      issuer: doc.issuer || issuer,
    };
    oidcDiscoveryCache.issuer = issuer;
    oidcDiscoveryCache.doc = resolved;
    oidcDiscoveryCache.expiresAt = Date.now() + 5 * 60 * 1000;
    return resolved;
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

  function resolveTaskOwnerLabel(task) {
    if (!task) return "系統";
    if (task.ownerUsername) return String(task.ownerUsername);
    const ownerId = String(task.ownerId || "").trim();
    if (ownerId.startsWith("user:")) {
      const matched = state.users.find((u) => u.id === ownerId.slice(5));
      if (matched?.username) return matched.username;
    }
    if (ownerId) return ownerId;
    return "訪客";
  }

  function resolveCurrentLogActor(meta = {}) {
    const ctx = requestLogContext.getStore();
    if (ctx && !ctx.resolved && ctx.req) {
      const cookieUser = resolveSessionUserFromCookie(ctx.req);
      if (cookieUser) ctx.user = cookieUser;
      ctx.resolved = true;
    }

    let ip = meta.ip !== undefined ? String(meta.ip) : "";
    if (!ip) {
      ip = meta.req
        ? extractClientIp(meta.req, { trustProxy })
        : ctx?.ip || "system";
    }

    let user = "";
    if (meta.user !== undefined && meta.user !== null && meta.user !== "") {
      user = typeof meta.user === "object"
        ? String(meta.user.username || meta.user.displayName || meta.user.id || "訪客")
        : String(meta.user);
    } else if (ctx) {
      if (ctx.user?.username) {
        user = ctx.user.username;
      } else if (ctx.adminByPassword) {
        user = "管理員(密碼)";
      } else {
        user = "訪客";
      }
    } else {
      user = "系統";
    }

    return { ip, user };
  }

  function resolveTaskLogMeta(task) {
    const ctx = requestLogContext.getStore();
    if (ctx?.req) {
      return resolveCurrentLogActor();
    }
    return {
      ip: task?.createdIp ? `${task.createdIp} (排程)` : "排程",
      user: resolveTaskOwnerLabel(task),
    };
  }

  function addLog(taskId, level, text, meta = {}) {
    const actor = resolveCurrentLogActor(meta);
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: nowClock(),
      taskId,
      level,
      ip: actor.ip,
      user: actor.user,
      text,
    };
    state.logs.unshift(entry);
    if (state.logs.length > 200) {
      state.logs.length = 200;
    }
    if (logToConsole) {
      console.log(
        `[${entry.time}] [${String(entry.level).toUpperCase()}] [${entry.taskId}] [${entry.user}@${entry.ip}] ${entry.text}`,
      );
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
    const taskMeta = resolveTaskLogMeta(task);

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
          taskMeta,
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
        addLog(task.id, "warning", res.message, taskMeta);
      } else if (res.outcome === "blocked_date") {
        task.status = "blocked";
        task.enabled = false;
        task.nextCheckAtMs = null;
        task.lastError = res.message;
        task.matchedTrains = [];
        addLog(task.id, "error", `停止後台盯票：${res.message}`, taskMeta);
      } else if (res.outcome === "empty") {
        task.status = task.enabled ? "watching" : "paused";
        task.matchedTrains = [];
        task.notifiedSignature = "";
        addLog(task.id, "info", res.message, taskMeta);
      } else if (res.outcome === "found") {
        task.status = "found";
        task.matchedTrains = res.matched;
        addLog(task.id, "success", res.message, taskMeta);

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
            taskMeta,
          );
        }

        if (task.stopOnFound) {
          task.enabled = false;
          task.nextCheckAtMs = null;
          addLog(task.id, "info", "已找到有票車次，自動暫停此後台盯票任務", taskMeta);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      task.checkCount += 1;
      task.lastCheckedAt = nowClock();
      task.status = "error";
      task.lastError = msg;
      task.lastMessage = msg;
      addLog(task.id, "error", msg, taskMeta);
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
            resolveTaskLogMeta(task),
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

  const server = http.createServer((req, res) => {
    const reqContext = {
      req,
      ip: extractClientIp(req, { trustProxy }),
      user: null,
      resolved: false,
      adminByPassword: false,
    };
    return requestLogContext.run(reqContext, async () => {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = reqUrl.pathname;
    const method = req.method || "GET";

    try {
      if (pathname === "/api/auth/me" && method === "GET") {
        const { user, disabledAccount } = resolveRequestUserState(req);
        const pubCfg = getAuthPublicConfig();
        sendJson(res, 200, {
          ok: true,
          accessMode: pubCfg.accessMode,
          authenticated: Boolean(user && !disabledAccount),
          accountDisabled: disabledAccount,
          user: disabledAccount ? null : buildPublicUser(user),
          ssoEnabled: pubCfg.ssoEnabled,
          allowLocalLogin: pubCfg.allowLocalLogin,
          allowSelfRegister: pubCfg.allowSelfRegister,
          proxyHeaderEnabled: pubCfg.proxyHeaderEnabled,
          permissionCatalog: PERMISSION_KEYS.map((key) => ({
            key,
            label: PERMISSION_LABELS[key] || key,
          })),
        });
        return;
      }

      if (pathname === "/api/auth/login-local" && method === "POST") {
        if (!state.authConfig.allowLocalLogin) {
          sendJson(res, 403, { error: "管理員已關閉本地帳號密碼登入，請使用 Authentik SSO" });
          return;
        }
        const body = await readJsonBody(req);
        const username = String(body.username || "").trim();
        const password = String(body.password || "");
        const user = state.users.find(
          (u) => u.provider === "local" && u.username.toLowerCase() === username.toLowerCase(),
        );
        if (!user || !verifyPassword(password, user.passwordHash)) {
          addLog("auth", "warning", `本地登入失敗（帳號：${username || "空白"}）`, {
            user: username || "訪客",
          });
          saveState();
          sendJson(res, 401, { error: "帳號或密碼錯誤" });
          return;
        }
        if (user.enabled === false) {
          addLog("auth", "warning", `已停用帳號嘗試登入：${user.username}`, {
            user: user.username,
          });
          saveState();
          sendJson(res, 403, { error: "此帳號已被管理員停用" });
          return;
        }
        user.lastLoginAt = new Date().toISOString();
        const ctx = requestLogContext.getStore();
        if (ctx) {
          ctx.user = user;
          ctx.resolved = true;
        }
        addLog("auth", "info", `使用者登入（本地）：${user.username}`, { user: user.username });
        saveState();
        setSessionCookie(req, res, user);
        sendJson(res, 200, { ok: true, user: buildPublicUser(user) });
        return;
      }

      if (pathname === "/api/auth/register" && method === "POST") {
        if (!state.authConfig.allowLocalLogin || !state.authConfig.allowSelfRegister) {
          sendJson(res, 403, { error: "目前未開放使用者自行註冊，請聯繫管理員建立帳號或使用 SSO" });
          return;
        }
        const body = await readJsonBody(req);
        const username = String(body.username || "").trim();
        const displayName = String(body.displayName || username).trim();
        const email = String(body.email || "").trim();
        const password = String(body.password || "");
        if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
          sendJson(res, 400, { error: "帳號需為 3~32 字元英數字或 _ . -" });
          return;
        }
        if (state.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
          sendJson(res, 409, { error: "此帳號名稱已被使用" });
          return;
        }
        const passwordHash = hashPassword(password);
        const nowIso = new Date().toISOString();
        const user = {
          id: `usr-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          username,
          displayName,
          email,
          provider: "local",
          externalSub: null,
          groups: [],
          role: "user",
          permissions: defaultPermissionsForRole("user"),
          enabled: true,
          passwordHash,
          createdAt: nowIso,
          lastLoginAt: nowIso,
        };
        state.users.unshift(user);
        const ctx = requestLogContext.getStore();
        if (ctx) {
          ctx.user = user;
          ctx.resolved = true;
        }
        addLog("auth", "info", `新使用者註冊：${user.username}`, { user: user.username });
        saveState();
        setSessionCookie(req, res, user);
        sendJson(res, 201, { ok: true, user: buildPublicUser(user) });
        return;
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        const { user } = resolveRequestUserState(req);
        if (user) {
          addLog("auth", "info", `使用者登出：${user.username}`);
          saveState();
        }
        clearSessionCookie(req, res);
        let endSessionUrl = null;
        if (user?.provider === "authentik" && state.authConfig.oidcEnabled) {
          try {
            const doc = await resolveOidcDiscovery();
            if (doc.end_session_endpoint) {
              endSessionUrl = doc.end_session_endpoint;
            }
          } catch {
            // Optional end_session
          }
        }
        sendJson(res, 200, { ok: true, endSessionUrl });
        return;
      }

      if (pathname === "/api/auth/login" && method === "GET") {
        const cfg = state.authConfig;
        if (!cfg.oidcEnabled || !cfg.issuerUrl || !cfg.clientId) {
          sendJson(res, 400, { error: "尚未設定 Authentik OIDC SSO（請先至管理員後台設定）" });
          return;
        }
        const doc = await resolveOidcDiscovery();
        const redirectUri = computeRedirectUri(req);
        const stateToken = crypto.randomBytes(24).toString("base64url");
        const nonce = crypto.randomBytes(24).toString("base64url");
        const pkce = createPkcePair();
        const txCookie = signSignedToken(
          { state: stateToken, nonce, verifier: pkce.verifier, redirectUri },
          state.sessionSecret,
          600,
        );
        const secureFlag = isHttpsRequest(req) ? "; Secure" : "";
        appendSetCookie(
          res,
          `tra_oidc_tx=${encodeURIComponent(txCookie)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secureFlag}`,
        );
        const authUrl = new URL(doc.authorization_endpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", cfg.clientId);
        authUrl.searchParams.set("redirect_uri", redirectUri);
        authUrl.searchParams.set("scope", cfg.scopes || "openid profile email groups");
        authUrl.searchParams.set("state", stateToken);
        authUrl.searchParams.set("nonce", nonce);
        authUrl.searchParams.set("code_challenge", pkce.challenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        res.writeHead(302, { Location: authUrl.toString(), "Cache-Control": "no-store" });
        res.end();
        return;
      }

      if (pathname === "/api/auth/callback" && method === "GET") {
        const redirectError = (msg) => {
          res.writeHead(302, {
            Location: `/?auth_error=${encodeURIComponent(msg)}`,
            "Cache-Control": "no-store",
          });
          res.end();
        };

        const errParam = reqUrl.searchParams.get("error");
        if (errParam) {
          const desc = reqUrl.searchParams.get("error_description") || errParam;
          redirectError(`Authentik 登入失敗: ${desc}`);
          return;
        }

        const code = reqUrl.searchParams.get("code") || "";
        const returnedState = reqUrl.searchParams.get("state") || "";
        const cookies = parseCookies(req.headers.cookie);
        const tx = verifySignedToken(cookies.tra_oidc_tx, state.sessionSecret);
        const secureFlag = isHttpsRequest(req) ? "; Secure" : "";
        appendSetCookie(res, `tra_oidc_tx=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`);

        if (!code || !tx || !tx.state || tx.state !== returnedState) {
          redirectError("OIDC 狀態驗證失敗或授權已過期，請重新登入");
          return;
        }

        try {
          const doc = await resolveOidcDiscovery();
          const cfg = state.authConfig;
          const tokenParams = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: tx.redirectUri || computeRedirectUri(req),
            client_id: cfg.clientId,
            code_verifier: tx.verifier,
          });
          if (cfg.clientSecret) {
            tokenParams.set("client_secret", cfg.clientSecret);
          }

          const tokenResp = await fetchImpl(doc.token_endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
            },
            body: tokenParams.toString(),
          });
          const tokenJson = await tokenResp.json();
          if (!tokenResp.ok || tokenJson.error) {
            throw new Error(tokenJson.error_description || tokenJson.error || `Token exchange failed (${tokenResp.status})`);
          }

          let claims = {};
          if (tokenJson.id_token) {
            if (!doc.jwks_uri) {
              throw new Error("Authentik discovery 未提供 jwks_uri");
            }
            const jwksResp = await fetchImpl(doc.jwks_uri, { headers: { Accept: "application/json" } });
            if (!jwksResp.ok) {
              throw new Error(`無法取得 Authentik JWKS (${jwksResp.status})`);
            }
            const jwks = await jwksResp.json();
            claims = verifyJwtWithJwks(tokenJson.id_token, jwks, {
              issuer: doc.issuer || cfg.issuerUrl,
              clientId: cfg.clientId,
              nonce: tx.nonce,
            });
          }

          let userinfo = {};
          if (tokenJson.access_token && doc.userinfo_endpoint) {
            try {
              const uiResp = await fetchImpl(doc.userinfo_endpoint, {
                headers: {
                  Authorization: `Bearer ${tokenJson.access_token}`,
                  Accept: "application/json",
                },
              });
              if (uiResp.ok) {
                userinfo = await uiResp.json();
              }
            } catch {
              // Fall back to ID Token claims if userinfo call fails
            }
          }

          const mergedProfile = {
            ...claims,
            ...userinfo,
            groups: Array.isArray(userinfo.groups)
              ? userinfo.groups
              : Array.isArray(claims.groups)
                ? claims.groups
                : [],
          };
          if (!mergedProfile.sub) {
            throw new Error("Authentik 回應缺少使用者 sub 識別碼");
          }

          const user = upsertAuthentikUser(mergedProfile);
          const ctx = requestLogContext.getStore();
          if (ctx) {
            ctx.user = user;
            ctx.resolved = true;
          }
          if (user.enabled === false) {
            addLog("auth", "warning", `已停用 Authentik 使用者嘗試登入：${user.username}`, {
              user: user.username,
            });
            saveState();
            redirectError("您的帳號已被管理員停用，無法存取服務");
            return;
          }

          addLog("auth", "success", `Authentik SSO 登入成功：${user.username} (${user.role})`, {
            user: user.username,
          });
          saveState();
          setSessionCookie(req, res, user);
          res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
          res.end();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          addLog("auth", "error", `Authentik SSO 回呼失敗：${msg}`);
          saveState();
          redirectError(msg);
        }
        return;
      }

      if (pathname.startsWith("/api/tra")) {
        const access = requireServiceAccess(req, res, "query:use");
        if (!access.ok) return;
        const subPath = pathname.replace(/^\/api\/tra\/?/, "");
        if (subPath && !subPath.endsWith("commons")) {
          addLog("query", "info", `查詢台鐵 API (${subPath})`, { user: access.user });
        }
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
          accessMode: state.authConfig.accessMode,
          ssoEnabled: Boolean(state.authConfig.oidcEnabled && state.authConfig.issuerUrl && state.authConfig.clientId),
        });
        return;
      }

      if (pathname === "/api/bg/vapid-public-key" && method === "GET") {
        sendJson(res, 200, { publicKey: state.vapidKeys.publicKey });
        return;
      }

      if (pathname === "/api/bg/subscribe" && method === "POST") {
        const access = requireServiceAccess(req, res, "push:subscribe");
        if (!access.ok) return;
        const sub = await readJsonBody(req);
        if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
          sendJson(res, 400, { error: "無效的 PushSubscription 物件" });
          return;
        }
        state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== sub.endpoint);
        state.subscriptions.push(sub);
        addLog("system", "info", `訂閱關頁 Web Push 推播 (${safeEndpointHost(sub.endpoint)})`, {
          user: access.user,
        });
        saveState();
        sendJson(res, 200, { ok: true, subscriptionCount: state.subscriptions.length });
        return;
      }

      if (pathname === "/api/bg/unsubscribe" && method === "POST") {
        const access = requireServiceAccess(req, res, "push:subscribe");
        if (!access.ok) return;
        const { endpoint } = await readJsonBody(req);
        if (endpoint) {
          state.subscriptions = state.subscriptions.filter((s) => s.endpoint !== endpoint);
          addLog("system", "info", `取消關頁 Web Push 推播 (${safeEndpointHost(endpoint)})`, {
            user: access.user,
          });
          saveState();
        }
        sendJson(res, 200, { ok: true, subscriptionCount: state.subscriptions.length });
        return;
      }

      if (pathname === "/api/bg/test-push" && method === "POST") {
        const access = requireServiceAccess(req, res, "push:subscribe");
        if (!access.ok) return;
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
          const actorMeta = resolveCurrentLogActor({ user: access.user });
          addLog("system", "info", `已預約 ${delaySec} 秒後發送關頁測試推播`, actorMeta);
          saveState();
          const t = setTimeout(async () => {
            pendingTestTimers.delete(t);
            try {
              const delivery = await broadcastNotification(payload);
              addLog(
                "system",
                "info",
                `延遲測試推播已送出：成功 ${delivery.pushSent} 台 / 失敗 ${delivery.pushFailed} 台`,
                actorMeta,
              );
            } catch (err) {
              addLog(
                "system",
                "error",
                `延遲測試推播失敗：${err instanceof Error ? err.message : String(err)}`,
                actorMeta,
              );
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
        const access = requireServiceAccess(req, res, "query:use");
        if (!access.ok) return;
        sendJson(res, 200, { settings: state.settings });
        return;
      }

      if (pathname === "/api/bg/settings" && method === "POST") {
        const access = requireServiceAccess(req, res, "watcher:create");
        if (!access.ok) return;
        const incoming = await readJsonBody(req);
        const { minWatchIntervalSec: _ignoredAdminMin, adminPassword: _ignoredAdminPw, ...safeIncoming } = incoming || {};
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
          addLog("admin", "warning", "管理員後台密碼驗證失敗");
          saveState();
          sendJson(res, 401, { ok: false, error: "管理員密碼錯誤", authRequired: true });
          return;
        }
        const ctx = requestLogContext.getStore();
        if (ctx) ctx.adminByPassword = true;
        addLog("admin", "info", "管理員已透過密碼驗證進入後台");
        saveState();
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
          authConfig: getAuthPublicConfig(),
          users: state.users.map(buildPublicUser),
          permissionCatalog: PERMISSION_KEYS.map((key) => ({
            key,
            label: PERMISSION_LABELS[key] || key,
          })),
          tasks: state.tasks,
          logs: state.logs,
          subscriptions: state.subscriptions.map((s, idx) => ({
            index: idx + 1,
            endpointHost: safeEndpointHost(s.endpoint),
          })),
        });
        return;
      }

      if (pathname === "/api/admin/auth-config" && method === "POST") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const body = await readJsonBody(req);
        const current = state.authConfig;
        const nextSecret = body.clearClientSecret
          ? ""
          : typeof body.clientSecret === "string" && body.clientSecret.trim()
            ? body.clientSecret.trim()
            : current.clientSecret;
        state.authConfig = normalizeAuthConfig(
          {
            ...current,
            accessMode: body.accessMode ?? current.accessMode,
            allowLocalLogin:
              body.allowLocalLogin !== undefined ? Boolean(body.allowLocalLogin) : current.allowLocalLogin,
            allowSelfRegister:
              body.allowSelfRegister !== undefined ? Boolean(body.allowSelfRegister) : current.allowSelfRegister,
            oidcEnabled:
              body.oidcEnabled !== undefined ? Boolean(body.oidcEnabled) : current.oidcEnabled,
            issuerUrl: body.issuerUrl !== undefined ? body.issuerUrl : current.issuerUrl,
            clientId: body.clientId !== undefined ? body.clientId : current.clientId,
            clientSecret: nextSecret,
            redirectUri: body.redirectUri !== undefined ? body.redirectUri : current.redirectUri,
            scopes: body.scopes !== undefined ? body.scopes : current.scopes,
            adminGroup: body.adminGroup !== undefined ? body.adminGroup : current.adminGroup,
            proxyHeaderEnabled:
              body.proxyHeaderEnabled !== undefined
                ? Boolean(body.proxyHeaderEnabled)
                : current.proxyHeaderEnabled,
          },
          process.env,
        );
        oidcDiscoveryCache.issuer = "";
        oidcDiscoveryCache.doc = null;
        oidcDiscoveryCache.expiresAt = 0;
        addLog(
          "admin",
          "warning",
          `管理員更新存取控制與 SSO 設定（開放模式：${state.authConfig.accessMode}，Authentik OIDC：${state.authConfig.oidcEnabled ? "啟用" : "停用"}）`,
        );
        saveState();
        sendJson(res, 200, { ok: true, authConfig: getAuthPublicConfig(), logs: state.logs });
        return;
      }

      if (pathname === "/api/admin/users" && method === "POST") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const body = await readJsonBody(req);
        const username = String(body.username || "").trim();
        const displayName = String(body.displayName || username).trim();
        const email = String(body.email || "").trim();
        const password = String(body.password || "");
        const role = body.role === "admin" ? "admin" : "user";
        if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(username)) {
          sendJson(res, 400, { error: "帳號需為 2~32 字元英數字或 _ . -" });
          return;
        }
        if (state.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
          sendJson(res, 409, { error: "此帳號名稱已存在" });
          return;
        }
        const passwordHash = hashPassword(password);
        const nowIso = new Date().toISOString();
        const user = {
          id: `usr-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          username,
          displayName,
          email,
          provider: "local",
          externalSub: null,
          groups: [],
          role,
          permissions: sanitizePermissions(body.permissions, role),
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
          passwordHash,
          createdAt: nowIso,
          lastLoginAt: null,
        };
        state.users.unshift(user);
        addLog("admin", "info", `管理員新增使用者：${user.username} (${user.role})`);
        saveState();
        sendJson(res, 201, {
          ok: true,
          user: buildPublicUser(user),
          users: state.users.map(buildPublicUser),
          logs: state.logs,
        });
        return;
      }

      const adminUserMatch = /^\/api\/admin\/users\/([^/]+)$/.exec(pathname);
      if (adminUserMatch && (method === "PATCH" || method === "POST")) {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const [, id] = adminUserMatch;
        const user = state.users.find((u) => u.id === id);
        if (!user) {
          sendJson(res, 404, { error: "找不到該使用者" });
          return;
        }
        const body = await readJsonBody(req);
        if (typeof body.displayName === "string" && body.displayName.trim()) {
          user.displayName = body.displayName.trim();
        }
        if (typeof body.email === "string") {
          user.email = body.email.trim();
        }
        if (body.role === "admin" || body.role === "user") {
          user.role = body.role;
        }
        if (Array.isArray(body.permissions)) {
          user.permissions = sanitizePermissions(body.permissions, user.role);
        }
        if (typeof body.enabled === "boolean") {
          user.enabled = body.enabled;
        }
        if (typeof body.newPassword === "string" && body.newPassword.length > 0) {
          user.passwordHash = hashPassword(body.newPassword);
        }
        addLog(
          "admin",
          "warning",
          `管理員更新使用者 ${user.username}（角色=${user.role}，狀態=${user.enabled ? "啟用" : "停用"}）`,
        );
        saveState();
        sendJson(res, 200, {
          ok: true,
          user: buildPublicUser(user),
          users: state.users.map(buildPublicUser),
          logs: state.logs,
        });
        return;
      }

      if (adminUserMatch && method === "DELETE") {
        if (!isAdminAuthorized(req)) {
          sendJson(res, 401, { error: "需要管理員密碼驗證", authRequired: true });
          return;
        }
        const [, id] = adminUserMatch;
        const target = state.users.find((u) => u.id === id);
        if (!target) {
          sendJson(res, 404, { error: "找不到該使用者" });
          return;
        }
        state.users = state.users.filter((u) => u.id !== id);
        addLog("admin", "warning", `管理員刪除使用者：${target.username}`);
        saveState();
        sendJson(res, 200, {
          ok: true,
          users: state.users.map(buildPublicUser),
          logs: state.logs,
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
        const access = requireServiceAccess(req, res, "query:use");
        if (!access.ok) return;
        pruneExpiredTasks();
        const clientId = getClientId(req, access.user);
        const { visibleTasks, visibleLogs } = getClientVisibleTasksAndLogs(clientId);
        sendJson(res, 200, {
          tasks: visibleTasks,
          logs: visibleLogs,
          subscriptionCount: state.subscriptions.length,
        });
        return;
      }

      if (pathname === "/api/bg/tasks" && method === "POST") {
        const access = requireServiceAccess(req, res, "watcher:create");
        if (!access.ok) return;
        const clientId = getClientId(req, access.user);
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
        const taskActor = resolveCurrentLogActor({ user: access.user });
        const task = {
          id: `bg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          ownerId: clientId,
          ownerUsername: taskActor.user,
          createdIp: taskActor.ip,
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
        const access = requireServiceAccess(req, res, "watcher:create");
        if (!access.ok) return;
        const clientId = getClientId(req, access.user);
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
        const access = requireServiceAccess(req, res, "watcher:create");
        if (!access.ok) return;
        const clientId = getClientId(req, access.user);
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
  const instance = createBgWatcherServer({
    logToConsole: process.env.LOG_TO_CONSOLE !== "false",
  });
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
