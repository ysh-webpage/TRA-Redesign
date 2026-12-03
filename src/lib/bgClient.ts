import type { WatchLogEntry } from "@/composables/useTraApp";
import type { WatchTask, WatchTaskConfig } from "@/lib/watcher";

export interface BgHealth {
  ok: boolean;
  activeTasks: number;
  totalTasks: number;
  subscriptionCount: number;
  uptimeSec: number;
  demoMock: boolean;
  minWatchIntervalSec?: number;
}

export interface AdminSubscriptionSummary {
  index: number;
  endpointHost: string;
}

export interface AdminOverviewResponse {
  ok: boolean;
  authRequired: boolean;
  authenticated: boolean;
  minWatchIntervalSec: number;
  health: BgHealth;
  settings: {
    minWatchIntervalSec: number;
    demoMock: boolean;
    skipDateCheck: boolean;
    webhookUrl: string;
    hashAlgo: string;
    lang: string;
  };
  tasks: WatchTask[];
  logs: WatchLogEntry[];
  subscriptions: AdminSubscriptionSummary[];
}

export interface AdminConfigUpdateResponse {
  ok: boolean;
  minWatchIntervalSec: number;
  adjustedTasks: number;
  tasks: WatchTask[];
  logs: WatchLogEntry[];
}

export interface BgTasksResponse {
  tasks: WatchTask[];
  logs: WatchLogEntry[];
  subscriptionCount: number;
}

async function bgJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    throw new Error(`後台服務回應非合法 JSON (HTTP ${resp.status})`);
  }
  if (!resp.ok) {
    throw new Error(String(parsed.error || parsed.message || `HTTP ${resp.status}`));
  }
  return parsed as T;
}

export function getBgHealth(): Promise<BgHealth> {
  return bgJson<BgHealth>("/api/bg/health");
}

export function getVapidPublicKey(): Promise<{ publicKey: string }> {
  return bgJson<{ publicKey: string }>("/api/bg/vapid-public-key");
}

export function subscribeBgPush(subscription: PushSubscriptionJSON): Promise<{ ok: boolean; subscriptionCount: number }> {
  return bgJson("/api/bg/subscribe", {
    method: "POST",
    body: JSON.stringify(subscription),
  });
}

export function unsubscribeBgPush(endpoint: string): Promise<{ ok: boolean; subscriptionCount: number }> {
  return bgJson("/api/bg/unsubscribe", {
    method: "POST",
    body: JSON.stringify({ endpoint }),
  });
}

export function sendBgTestPush(delaySec = 30): Promise<{
  ok: boolean;
  scheduled?: boolean;
  delaySec?: number;
  sendAtMs?: number;
  pushSent?: number;
  pushFailed?: number;
  webhookSent?: boolean;
}> {
  return bgJson("/api/bg/test-push", {
    method: "POST",
    body: JSON.stringify({ delaySec }),
  });
}

export function saveBgSettings(settings: Record<string, unknown>): Promise<{ ok: boolean; settings: Record<string, unknown> }> {
  return bgJson("/api/bg/settings", {
    method: "POST",
    body: JSON.stringify(settings),
  });
}

export function getBgSettings(): Promise<{ settings: Record<string, unknown> }> {
  return bgJson("/api/bg/settings");
}

const CLIENT_ID_STORAGE_KEY = "tra_redesign_client_id_v1";
let memoryClientId = "";

function getBgClientId(): string {
  if (memoryClientId) return memoryClientId;
  if (typeof localStorage !== "undefined") {
    try {
      const existing = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
      if (existing) {
        memoryClientId = existing;
        return memoryClientId;
      }
    } catch {
      // ignore storage errors
    }
  }
  memoryClientId =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(CLIENT_ID_STORAGE_KEY, memoryClientId);
    } catch {
      // ignore storage errors
    }
  }
  return memoryClientId;
}

function bgClientHeaders(): Record<string, string> {
  return { "x-client-id": getBgClientId() };
}

export function listBgTasks(): Promise<BgTasksResponse> {
  return bgJson<BgTasksResponse>("/api/bg/tasks", {
    headers: bgClientHeaders(),
  });
}

export function createBgTask(
  config: WatchTaskConfig,
): Promise<{ task: WatchTask; removed?: boolean; logs: WatchLogEntry[] }> {
  return bgJson("/api/bg/tasks", {
    method: "POST",
    headers: bgClientHeaders(),
    body: JSON.stringify(config),
  });
}

export function toggleBgTask(id: string): Promise<{ task: WatchTask; logs: WatchLogEntry[] }> {
  return bgJson(`/api/bg/tasks/${encodeURIComponent(id)}/toggle`, {
    method: "POST",
    headers: bgClientHeaders(),
    body: JSON.stringify({}),
  });
}

export function checkBgTaskNow(id: string): Promise<{ task: WatchTask; logs: WatchLogEntry[] }> {
  return bgJson(`/api/bg/tasks/${encodeURIComponent(id)}/check`, {
    method: "POST",
    headers: bgClientHeaders(),
    body: JSON.stringify({}),
  });
}

export function deleteBgTask(id: string): Promise<{ ok: boolean }> {
  return bgJson(`/api/bg/tasks/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: bgClientHeaders(),
  });
}

function adminHeaders(adminPassword?: string): Record<string, string> {
  const pw = (adminPassword ?? "").trim();
  return pw ? { "x-admin-password": pw } : {};
}

export function verifyAdminLogin(
  password: string,
): Promise<{ ok: boolean; authRequired: boolean; authenticated: boolean }> {
  return bgJson("/api/admin/login", {
    method: "POST",
    body: JSON.stringify({ password }),
  });
}

export function getAdminOverview(adminPassword?: string): Promise<AdminOverviewResponse> {
  return bgJson<AdminOverviewResponse>("/api/admin/overview", {
    headers: adminHeaders(adminPassword),
  });
}

export function updateAdminConfig(
  payload: { minWatchIntervalSec: number },
  adminPassword?: string,
): Promise<AdminConfigUpdateResponse> {
  return bgJson<AdminConfigUpdateResponse>("/api/admin/config", {
    method: "POST",
    headers: adminHeaders(adminPassword),
    body: JSON.stringify(payload),
  });
}

export function clearAdminLogs(
  adminPassword?: string,
): Promise<{ ok: boolean; logs: WatchLogEntry[] }> {
  return bgJson("/api/admin/logs/clear", {
    method: "POST",
    headers: adminHeaders(adminPassword),
    body: JSON.stringify({}),
  });
}

export function adminToggleBgTask(
  id: string,
  adminPassword?: string,
): Promise<{ task: WatchTask; removed?: boolean; logs: WatchLogEntry[] }> {
  return bgJson(`/api/admin/tasks/${encodeURIComponent(id)}/toggle`, {
    method: "POST",
    headers: adminHeaders(adminPassword),
    body: JSON.stringify({}),
  });
}

export function adminCheckBgTaskNow(
  id: string,
  adminPassword?: string,
): Promise<{ task: WatchTask; removed?: boolean; logs: WatchLogEntry[] }> {
  return bgJson(`/api/admin/tasks/${encodeURIComponent(id)}/check`, {
    method: "POST",
    headers: adminHeaders(adminPassword),
    body: JSON.stringify({}),
  });
}

export function adminDeleteBgTask(
  id: string,
  adminPassword?: string,
): Promise<{ ok: boolean; logs: WatchLogEntry[] }> {
  return bgJson(`/api/admin/tasks/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: adminHeaders(adminPassword),
  });
}
