import { extractSeatDiscountTags, type FormattedDiscountTag } from "@/lib/discounts";
import { resolvePreferredSeatInfo, type PreferredSeatInfo } from "@/lib/seats";
import { getStationName } from "@/lib/stations";
import {
  TraClient,
  parseDateStr,
  todayTaipeiDate,
  type SaleDateCheckResult,
} from "@/lib/traClient";

export const PRE_DEPARTURE_REMOVE_MS = 3 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function normalizedDatePart(dateStr: string): string {
  const d = parseDateStr(dateStr);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function parseTaipeiDateTimeMs(dateStr: string, timeStr = "23:59"): number {
  const datePart = normalizedDatePart(dateStr);
  const rawTime = String(timeStr || "23:59").trim();
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(rawTime);
  const hh = m ? pad2(Math.min(23, Math.max(0, Number(m[1])))) : "23";
  const mm = m ? pad2(Math.min(59, Math.max(0, Number(m[2])))) : "59";
  const ss = m && m[3] ? pad2(Math.min(59, Math.max(0, Number(m[3])))) : "00";
  return Date.parse(`${datePart}T${hh}:${mm}:${ss}+08:00`);
}

export function parseTrainStartTimeMs(rawStartTime: unknown, fallbackDate?: string): number | null {
  const s = String(rawStartTime ?? "").trim();
  if (!s) return null;
  const full = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2})?)/.exec(s);
  if (full) {
    return parseTaipeiDateTimeMs(full[1], full[2]);
  }
  const timeOnly = /^(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(s);
  if (timeOnly && fallbackDate) {
    return parseTaipeiDateTimeMs(fallbackDate, timeOnly[1]);
  }
  return null;
}

export function extractLatestDepartureMsFromQrySeat(
  rows: unknown,
  targetTrainNos: string[],
  fallbackDate?: string,
): number | null {
  if (!Array.isArray(rows) || targetTrainNos.length === 0) return null;
  const targetSet = new Set(targetTrainNos.map((s) => s.trim()).filter(Boolean));
  if (targetSet.size === 0) return null;
  let maxMs: number | null = null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const trn = String(rec.trainNo ?? "").trim();
    if (!targetSet.has(trn)) continue;
    const ms = parseTrainStartTimeMs(rec.startTime, fallbackDate);
    if (ms !== null && Number.isFinite(ms) && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export function extractLatestDepartureMsFromTimetable(
  rows: unknown,
  targetTrainNos: string[],
  fallbackDate?: string,
): number | null {
  if (!Array.isArray(rows) || targetTrainNos.length === 0) return null;
  const targetSet = new Set(targetTrainNos.map((s) => s.trim()).filter(Boolean));
  if (targetSet.size === 0) return null;
  let maxMs: number | null = null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const ptrs = Array.isArray(rec.ptrTrainResults)
      ? (rec.ptrTrainResults as Record<string, unknown>[])
      : [];
    const trn = String(ptrs[0]?.trainNo ?? rec.trainNo ?? "").trim();
    if (!targetSet.has(trn)) continue;
    const ms = parseTrainStartTimeMs(rec.tripStartDepTime ?? rec.startTime, fallbackDate);
    if (ms !== null && Number.isFinite(ms) && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export function resolveTaskDeadlineMs(
  task: Pick<WatchTaskConfig, "date" | "endTime" | "resolvedDepartureAtMs">,
): number {
  if (
    typeof task.resolvedDepartureAtMs === "number" &&
    Number.isFinite(task.resolvedDepartureAtMs)
  ) {
    return task.resolvedDepartureAtMs;
  }
  return parseTaipeiDateTimeMs(task.date, task.endTime || "23:59");
}

export function evaluatePreDepartureRemoval(
  task: Pick<WatchTaskConfig, "date" | "endTime" | "resolvedDepartureAtMs">,
  now: Date | number = new Date(),
  leadMs = PRE_DEPARTURE_REMOVE_MS,
): { expired: boolean; departureMs: number; cutoffMs: number } {
  const departureMs = resolveTaskDeadlineMs(task);
  const cutoffMs = departureMs - leadMs;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  return {
    expired: Number.isFinite(cutoffMs) && nowMs >= cutoffMs,
    departureMs,
    cutoffMs,
  };
}

export type WatchStatus =
  | "idle"
  | "watching"
  | "waiting_sale"
  | "found"
  | "paused"
  | "blocked"
  | "error";

export interface WatchTaskConfig {
  fromStation: string;
  toStation: string;
  date: string;
  startTime: string;
  endTime: string;
  trainNos: string[];
  ticketCount: number;
  bicycleCount: number;
  trainType: "NORMAL" | "BUSINESS_CAR" | "BICYCLE_TRAIN";
  favSeat: "NONE" | "TABLE" | "AISLE" | "WINDOW";
  allowStand: boolean;
  requireCollegeStudent: boolean;
  intervalSec: number;
  stopOnFound: boolean;
  waitUntilOnSale: boolean;
  resolvedDepartureAtMs?: number | null;
}

export interface MatchedSeatTrain {
  trainNo: string;
  startTime: string;
  arriveTime: string;
  adultTktPrice: number | null;
  halfTktPrice: number | null;
  isHaveSeat: boolean;
  hasStand: boolean;
  preferredSeat: PreferredSeatInfo;
  collegeStudentTKt: boolean;
  discountTags: FormattedDiscountTag[];
  discountSummary: string;
}

export interface WatchTask extends WatchTaskConfig {
  id: string;
  enabled: boolean;
  status: WatchStatus;
  checkCount: number;
  lastCheckedAt: string | null;
  nextCheckAtMs: number | null;
  lastMessage: string;
  lastError: string;
  matchedTrains: MatchedSeatTrain[];
  notifiedSignature: string;
  lastRawPayload: unknown;
}

export interface WatchCheckResult {
  outcome: "found" | "empty" | "waiting_sale" | "blocked_date" | "dry_run" | "expired";
  matched: MatchedSeatTrain[];
  signature: string;
  shouldNotify: boolean;
  saleCheck: SaleDateCheckResult | null;
  rawPayload: unknown;
  resolvedDepartureAtMs?: number | null;
  message: string;
}

export function findAvailableTrains(
  seatsResp: Record<string, unknown>,
  options: {
    trainNos?: string[];
    allowStand?: boolean;
    requireCollegeStudent?: boolean;
    favSeat?: string;
  } = {},
): MatchedSeatTrain[] {
  const rows = seatsResp?.data;
  if (!Array.isArray(rows)) return [];

  const targetSet = new Set(
    (options.trainNos ?? []).map((s) => s.trim()).filter(Boolean),
  );
  const allowStand = options.allowStand ?? false;
  const requireCollege = options.requireCollegeStudent ?? false;

  const matched: MatchedSeatTrain[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const trainNo = String(item.trainNo ?? "").trim();
    if (targetSet.size > 0 && !targetSet.has(trainNo)) {
      continue;
    }

    const isHaveSeat = Boolean(item.isHaveSeat);
    const hasStand = Boolean(item.hasStand);
    if (!(isHaveSeat || (allowStand && hasStand))) {
      continue;
    }

    const collegeOk = Boolean(item.collegeStudentTKt);
    if (requireCollege && !collegeOk) {
      continue;
    }

    const tags = extractSeatDiscountTags(item);
    matched.push({
      trainNo,
      startTime: String(item.startTime ?? ""),
      arriveTime: String(item.arriveTime ?? ""),
      adultTktPrice: typeof item.adultTktPrice === "number" ? item.adultTktPrice : null,
      halfTktPrice: typeof item.halfTktPrice === "number" ? item.halfTktPrice : null,
      isHaveSeat,
      hasStand,
      preferredSeat: resolvePreferredSeatInfo(item, options.favSeat),
      collegeStudentTKt: collegeOk,
      discountTags: tags,
      discountSummary: tags.map((t) => t.fullText).join(", "),
    });
  }
  return matched;
}

export function buildMatchSignature(matched: MatchedSeatTrain[]): string {
  return matched
    .map((m) => `${m.trainNo}:${m.isHaveSeat ? "S" : "W"}`)
    .sort()
    .join(",");
}

export function formatFoundNotification(
  task: Pick<WatchTaskConfig, "fromStation" | "toStation" | "date">,
  matched: MatchedSeatTrain[],
): { title: string; body: string } {
  const fromName = getStationName(task.fromStation);
  const toName = getStationName(task.toStation);
  const title = `台鐵有票通知：${fromName} → ${toName} (${task.date})`;

  const lines = matched.slice(0, 4).map((m) => {
    const dep = m.startTime.length >= 16 ? m.startTime.slice(-5) : m.startTime;
    const kind = m.isHaveSeat ? "有對號座" : "可站票";
    const price = m.adultTktPrice !== null ? ` $${m.adultTktPrice}` : "";
    const disc = m.discountSummary ? ` [${m.discountSummary}]` : "";
    return `車次 ${m.trainNo} (${dep}) ${kind}${price}${disc}`;
  });
  if (matched.length > 4) {
    lines.push(`...另有 ${matched.length - 4} 班符合條件`);
  }

  return {
    title,
    body: lines.join("\n"),
  };
}

export async function executeWatchCheck(
  client: TraClient,
  task: WatchTaskConfig & { notifiedSignature?: string },
  options: {
    skipDateCheck?: boolean;
    skipTimetableLookup?: boolean;
    now?: Date;
  } = {},
): Promise<WatchCheckResult> {
  const now = options.now ?? new Date();
  parseDateStr(task.date);

  let resolvedDepartureAtMs =
    typeof task.resolvedDepartureAtMs === "number" && Number.isFinite(task.resolvedDepartureAtMs)
      ? task.resolvedDepartureAtMs
      : null;

  if (
    task.trainNos.length > 0 &&
    resolvedDepartureAtMs === null &&
    !client.dryRun &&
    !options.skipTimetableLookup &&
    task.date === todayTaipeiDate(now)
  ) {
    try {
      const timetableResp = await client.queryTimetable({
        startStation: task.fromStation,
        endStation: task.toStation,
        date: task.date,
        startTime: "00:00",
        endTime: "23:59",
      });
      const depMs = extractLatestDepartureMsFromTimetable(
        timetableResp?.data,
        task.trainNos,
        task.date,
      );
      if (depMs !== null) {
        resolvedDepartureAtMs = depMs;
      }
    } catch {
      // Non-fatal fallback
    }
  }

  const preCheck = evaluatePreDepartureRemoval({ ...task, resolvedDepartureAtMs }, now);
  if (preCheck.expired) {
    return {
      outcome: "expired",
      matched: [],
      signature: "",
      shouldNotify: false,
      saleCheck: null,
      rawPayload: null,
      resolvedDepartureAtMs,
      message: "距離發車已不足 3 分鐘，已自動移除此盯票任務",
    };
  }

  let saleCheck: SaleDateCheckResult | null = null;
  if (!client.dryRun && !options.skipDateCheck) {
    saleCheck = await client.checkSaleDate(task.date, now);
    if (!saleCheck.canPurchase) {
      if (task.waitUntilOnSale && saleCheck.openSaleDate) {
        return {
          outcome: "waiting_sale",
          matched: [],
          signature: "",
          shouldNotify: false,
          saleCheck,
          rawPayload: null,
          resolvedDepartureAtMs,
          message: `待命中（尚未開賣，預計 ${saleCheck.openSaleDate} 開放）`,
        };
      }
      return {
        outcome: "blocked_date",
        matched: [],
        signature: "",
        shouldNotify: false,
        saleCheck,
        rawPayload: null,
        resolvedDepartureAtMs,
        message: saleCheck.reason,
      };
    }
  }

  const rawResp = await client.querySeats({
    startStation: task.fromStation,
    endStation: task.toStation,
    date: task.date,
    startTime: task.startTime,
    endTime: task.endTime,
    trainNos: task.trainNos,
    ticketCount: task.ticketCount,
    bicycleCount: task.bicycleCount,
    trainType: task.trainType,
    favSeat: task.favSeat,
  });

  if (rawResp.dry_run) {
    return {
      outcome: "dry_run",
      matched: [],
      signature: "",
      shouldNotify: false,
      saleCheck,
      rawPayload: rawResp,
      resolvedDepartureAtMs,
      message: "Dry-Run 預覽完成（未實際查詢餘票）",
    };
  }

  if (task.trainNos.length > 0 && resolvedDepartureAtMs === null) {
    const depMs = extractLatestDepartureMsFromQrySeat(rawResp?.data, task.trainNos, task.date);
    if (depMs !== null) {
      resolvedDepartureAtMs = depMs;
      const postCheck = evaluatePreDepartureRemoval({ ...task, resolvedDepartureAtMs }, now);
      if (postCheck.expired) {
        return {
          outcome: "expired",
          matched: [],
          signature: "",
          shouldNotify: false,
          saleCheck,
          rawPayload: rawResp,
          resolvedDepartureAtMs,
          message: "距離發車已不足 3 分鐘，已自動移除此盯票任務",
        };
      }
    }
  }

  const matched = findAvailableTrains(rawResp, {
    trainNos: task.trainNos,
    allowStand: task.allowStand,
    requireCollegeStudent: task.requireCollegeStudent,
    favSeat: task.favSeat,
  });
  const signature = buildMatchSignature(matched);

  if (matched.length === 0) {
    return {
      outcome: "empty",
      matched: [],
      signature: "",
      shouldNotify: false,
      saleCheck,
      rawPayload: rawResp,
      resolvedDepartureAtMs,
      message: "目前尚無符合條件之餘票，繼續監控中",
    };
  }

  const shouldNotify = signature !== (task.notifiedSignature ?? "");
  return {
    outcome: "found",
    matched,
    signature,
    shouldNotify,
    saleCheck,
    rawPayload: rawResp,
    resolvedDepartureAtMs,
    message: `發現 ${matched.length} 班可購車次（${matched.map((m) => m.trainNo).join(", ")}）`,
  };
}
