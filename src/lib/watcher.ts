import { extractSeatDiscountTags, type FormattedDiscountTag } from "@/lib/discounts";
import { resolvePreferredSeatInfo, type PreferredSeatInfo } from "@/lib/seats";
import { getStationName } from "@/lib/stations";
import {
  TraClient,
  parseDateStr,
  type SaleDateCheckResult,
} from "@/lib/traClient";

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
  outcome: "found" | "empty" | "waiting_sale" | "blocked_date" | "dry_run";
  matched: MatchedSeatTrain[];
  signature: string;
  shouldNotify: boolean;
  saleCheck: SaleDateCheckResult | null;
  rawPayload: unknown;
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
    now?: Date;
  } = {},
): Promise<WatchCheckResult> {
  parseDateStr(task.date);

  let saleCheck: SaleDateCheckResult | null = null;
  if (!client.dryRun && !options.skipDateCheck) {
    saleCheck = await client.checkSaleDate(task.date, options.now);
    if (!saleCheck.canPurchase) {
      if (task.waitUntilOnSale && saleCheck.openSaleDate) {
        return {
          outcome: "waiting_sale",
          matched: [],
          signature: "",
          shouldNotify: false,
          saleCheck,
          rawPayload: null,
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
      message: "Dry-Run 預覽完成（未實際查詢餘票）",
    };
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
    message: `發現 ${matched.length} 班可購車次（${matched.map((m) => m.trainNo).join(", ")}）`,
  };
}
