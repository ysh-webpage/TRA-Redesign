export type BrowserNotificationPermission =
  | "granted"
  | "denied"
  | "default"
  | "unsupported";

export function isNotificationSupported(): boolean {
  return typeof globalThis !== "undefined" && "Notification" in globalThis;
}

export function getNotificationPermission(): BrowserNotificationPermission {
  if (!isNotificationSupported()) {
    return "unsupported";
  }
  return globalThis.Notification.permission;
}

export async function requestNotificationPermission(): Promise<BrowserNotificationPermission> {
  if (!isNotificationSupported()) {
    return "unsupported";
  }
  try {
    return await globalThis.Notification.requestPermission();
  } catch {
    return getNotificationPermission();
  }
}

export interface BrowserNotifyOptions {
  body: string;
  tag?: string;
  requireInteraction?: boolean;
  onClick?: () => void;
}

export function sendBrowserNotification(
  title: string,
  options: BrowserNotifyOptions,
): boolean {
  if (!isNotificationSupported()) {
    return false;
  }
  if (globalThis.Notification.permission !== "granted") {
    return false;
  }
  try {
    const notice = new globalThis.Notification(title, {
      body: options.body,
      tag: options.tag,
      requireInteraction: options.requireInteraction ?? true,
    });
    notice.onclick = () => {
      if (typeof globalThis.focus === "function") {
        globalThis.focus();
      }
      options.onClick?.();
      notice.close();
    };
    return true;
  } catch {
    return false;
  }
}

export function playChime(): boolean {
  if (typeof globalThis === "undefined") {
    return false;
  }
  const AudioCtx =
    (globalThis as Record<string, unknown>).AudioContext ??
    (globalThis as Record<string, unknown>).webkitAudioContext;
  if (typeof AudioCtx !== "function") {
    return false;
  }
  try {
    const ctx = new (AudioCtx as new () => AudioContext)();
    const now = ctx.currentTime;
    const notes = [587.33, 880.0];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.15, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.26);
    });
    return true;
  } catch {
    return false;
  }
}

export function isPushSupported(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in globalThis
  );
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replaceAll("-", "+").replaceAll("_", "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

export async function registerPushServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null;
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return reg;
}

export async function getExistingPushSubscription(): Promise<PushSubscriptionJSON | null> {
  if (!isPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (!reg) return null;
    const sub = await reg.pushManager.getSubscription();
    return sub ? sub.toJSON() : null;
  } catch {
    return null;
  }
}

export async function subscribeToWebPush(
  vapidPublicKey: string,
): Promise<PushSubscriptionJSON> {
  const perm = await requestNotificationPermission();
  if (perm !== "granted") {
    throw new Error("未取得瀏覽器通知權限，無法啟用關頁後台推播");
  }
  const reg = await registerPushServiceWorker();
  if (!reg) {
    throw new Error("此瀏覽器環境不支援 Service Worker 或 Web Push");
  }
  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    return existing.toJSON();
  }
  const appServerKey = urlBase64ToUint8Array(vapidPublicKey);
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: appServerKey.buffer as ArrayBuffer,
  });
  return sub.toJSON();
}

export async function unsubscribeWebPush(): Promise<string | null> {
  if (!isPushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return null;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  return endpoint;
}
