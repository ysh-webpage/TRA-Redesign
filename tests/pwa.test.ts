import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISMISS_TTL_MS,
  isAndroidDevice,
  isIosDevice,
  isMobileDevice,
  isPwaPromptDismissed,
  recordPwaPromptDismissed,
  shouldAutoShowPwaDialog,
  type StorageLike,
} from "@/lib/pwa";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("PWA mobile detection & prompt suppression", () => {
  const iphoneUa =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
  const ipadUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
  const androidUa =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
  const desktopUa =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

  it("identifies iOS, iPadOS, Android, and desktop user agents", () => {
    expect(isIosDevice(iphoneUa, 5)).toBe(true);
    expect(isIosDevice(ipadUa, 5)).toBe(true);
    expect(isIosDevice(desktopUa, 0)).toBe(false);

    expect(isAndroidDevice(androidUa)).toBe(true);
    expect(isAndroidDevice(iphoneUa)).toBe(false);

    expect(isMobileDevice(iphoneUa, 5, 390)).toBe(true);
    expect(isMobileDevice(androidUa, 5, 412)).toBe(true);
    expect(isMobileDevice(desktopUa, 0, 1440)).toBe(false);
  });

  it("tracks 7-day dismissal window in storage", () => {
    const store = createMemoryStorage();
    const t0 = 1_700_000_000_000;
    expect(isPwaPromptDismissed(store, t0)).toBe(false);

    recordPwaPromptDismissed(store, t0);
    expect(isPwaPromptDismissed(store, t0 + 1000)).toBe(true);
    expect(isPwaPromptDismissed(store, t0 + DEFAULT_DISMISS_TTL_MS - 1)).toBe(true);
    expect(isPwaPromptDismissed(store, t0 + DEFAULT_DISMISS_TTL_MS + 1)).toBe(false);
  });

  it("decides when to auto-open PWA install dialog", () => {
    expect(
      shouldAutoShowPwaDialog({
        userAgent: androidUa,
        maxTouchPoints: 5,
        viewportWidth: 412,
        standalone: false,
        dismissed: false,
      }),
    ).toBe(true);

    expect(
      shouldAutoShowPwaDialog({
        userAgent: iphoneUa,
        maxTouchPoints: 5,
        viewportWidth: 390,
        standalone: true,
        dismissed: false,
      }),
    ).toBe(false);

    expect(
      shouldAutoShowPwaDialog({
        userAgent: androidUa,
        maxTouchPoints: 5,
        viewportWidth: 412,
        standalone: false,
        dismissed: true,
      }),
    ).toBe(false);

    expect(
      shouldAutoShowPwaDialog({
        userAgent: desktopUa,
        maxTouchPoints: 0,
        viewportWidth: 1440,
        standalone: false,
        dismissed: false,
      }),
    ).toBe(false);
  });
});
