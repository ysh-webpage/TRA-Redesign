import { getStationName } from "@/lib/stations";

export const TRA_ANDROID_PACKAGE = "tw.gov.tra.twtraffic";
export const TRA_APP_SCHEME = "ptrapp://";
export const TRA_APP_APPLINK_URL = "https://www.railway.gov.tw/tra-tip-web/tip/applink";
export const TRA_WEB_BOOKING_URL = "https://www.railway.gov.tw/tra-tip-web/tip";
export const TRA_IOS_APP_STORE_URL = "https://apps.apple.com/tw/app/id1459461159";
export const TRA_GOOGLE_PLAY_URL =
  `https://play.google.com/store/apps/details?id=${TRA_ANDROID_PACKAGE}`;

export type ClientPlatform = "android" | "ios" | "desktop";

export interface BookingLaunchContext {
  date?: string;
  fromStation?: string;
  toStation?: string;
  trainNo?: string;
  ticketCount?: number;
}

export interface BookingLaunchResult {
  platform: ClientPlatform;
  launchedVia: "android-intent" | "ios-scheme" | "web-booking";
  summary: string;
  copied: boolean;
  primaryUrl: string;
  schemeUrl: string;
  webUrl: string;
}

/** Detect mobile vs desktop platform to pick the right APP launch mechanism. */
export function detectClientPlatform(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints ?? 0 : 0,
): ClientPlatform {
  const ua = String(userAgent || "");
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua)) return "ios";
  if (/macintosh/i.test(ua) && maxTouchPoints > 1) return "ios";
  return "desktop";
}

/** Build Android Chrome/WebView intent URI targeting tw.gov.tra.twtraffic with fallback. */
export function buildAndroidIntentUrl(fallbackUrl = TRA_WEB_BOOKING_URL): string {
  return `intent://#Intent;scheme=ptrapp;package=${TRA_ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`;
}

/** Build a compact trip booking summary suitable for copying into the clipboard. */
export function buildBookingSummary(ctx: BookingLaunchContext): string {
  const parts: string[] = [];
  if (ctx.date) parts.push(ctx.date);
  if (ctx.fromStation && ctx.toStation) {
    parts.push(
      `${getStationName(ctx.fromStation)}(${ctx.fromStation})→${getStationName(ctx.toStation)}(${ctx.toStation})`,
    );
  }
  if (ctx.trainNo) parts.push(`車次 ${ctx.trainNo}`);
  if (ctx.ticketCount && ctx.ticketCount > 0) parts.push(`${ctx.ticketCount} 張`);
  return parts.join(" · ");
}

/** Launch 台鐵 e訂通 APP (Android Intent / iOS ptrapp:// + fallback / Desktop web booking). */
export async function openTraBookingApp(
  ctx: BookingLaunchContext = {},
): Promise<BookingLaunchResult> {
  const platform = detectClientPlatform();
  const summary = buildBookingSummary(ctx);
  let copied = false;

  if (summary && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(summary);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (typeof window === "undefined") {
    return {
      platform,
      launchedVia:
        platform === "android"
          ? "android-intent"
          : platform === "ios"
            ? "ios-scheme"
            : "web-booking",
      summary,
      copied,
      primaryUrl:
        platform === "android"
          ? buildAndroidIntentUrl()
          : platform === "ios"
            ? TRA_APP_SCHEME
            : TRA_WEB_BOOKING_URL,
      schemeUrl: TRA_APP_SCHEME,
      webUrl: TRA_WEB_BOOKING_URL,
    };
  }

  if (platform === "android") {
    const intentUrl = buildAndroidIntentUrl();
    window.location.href = intentUrl;
    return {
      platform,
      launchedVia: "android-intent",
      summary,
      copied,
      primaryUrl: intentUrl,
      schemeUrl: TRA_APP_SCHEME,
      webUrl: TRA_WEB_BOOKING_URL,
    };
  }

  if (platform === "ios") {
    const onLeave = () => {
      clearTimeout(fallbackTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onLeave);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") onLeave();
    };
    const fallbackTimer = window.setTimeout(() => {
      onLeave();
      window.location.href = TRA_IOS_APP_STORE_URL;
    }, 1500);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onLeave);
    window.location.href = TRA_APP_SCHEME;

    return {
      platform,
      launchedVia: "ios-scheme",
      summary,
      copied,
      primaryUrl: TRA_APP_SCHEME,
      schemeUrl: TRA_APP_SCHEME,
      webUrl: TRA_WEB_BOOKING_URL,
    };
  }

  window.open(TRA_WEB_BOOKING_URL, "_blank", "noopener,noreferrer");
  return {
    platform,
    launchedVia: "web-booking",
    summary,
    copied,
    primaryUrl: TRA_WEB_BOOKING_URL,
    schemeUrl: TRA_APP_SCHEME,
    webUrl: TRA_WEB_BOOKING_URL,
  };
}
