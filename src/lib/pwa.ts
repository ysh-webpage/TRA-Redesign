export const PWA_DISMISS_STORAGE_KEY = "tra_pwa_install_dismissed_at";
export const DEFAULT_DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export function isIosDevice(userAgent: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return true;
  }
  // iPadOS Safari reports Macintosh with touch points > 1
  return /Macintosh/i.test(userAgent) && maxTouchPoints > 1;
}

export function isAndroidDevice(userAgent: string): boolean {
  return /Android/i.test(userAgent);
}

export function isMobileDevice(
  userAgent: string,
  maxTouchPoints = 0,
  viewportWidth?: number,
): boolean {
  if (isIosDevice(userAgent, maxTouchPoints) || isAndroidDevice(userAgent)) {
    return true;
  }
  if (/Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(userAgent)) {
    return true;
  }
  if (typeof viewportWidth === "number" && viewportWidth <= 768 && maxTouchPoints > 0) {
    return true;
  }
  return false;
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const matchStandalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = Boolean(
    (navigator as unknown as { standalone?: boolean })?.standalone,
  );
  return matchStandalone || iosStandalone;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function isPwaPromptDismissed(
  storage: StorageLike | null | undefined,
  nowMs = Date.now(),
  ttlMs = DEFAULT_DISMISS_TTL_MS,
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(PWA_DISMISS_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return nowMs - ts < ttlMs;
  } catch {
    return false;
  }
}

export function recordPwaPromptDismissed(
  storage: StorageLike | null | undefined,
  nowMs = Date.now(),
): void {
  if (!storage) return;
  try {
    storage.setItem(PWA_DISMISS_STORAGE_KEY, String(nowMs));
  } catch {
    // Ignore storage quota/security errors
  }
}

export function shouldAutoShowPwaDialog(params: {
  userAgent: string;
  maxTouchPoints?: number;
  viewportWidth?: number;
  standalone: boolean;
  dismissed: boolean;
}): boolean {
  if (params.standalone || params.dismissed) {
    return false;
  }
  return isMobileDevice(
    params.userAgent,
    params.maxTouchPoints ?? 0,
    params.viewportWidth,
  );
}
