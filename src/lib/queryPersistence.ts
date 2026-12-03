import { parseDateStr, todayTaipeiDate } from "@/lib/traClient";
import type { WatchTaskConfig } from "@/lib/watcher";

export const QUERY_STORAGE_KEY = "tra_redesign_last_query_v1";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PersistedSharedQuery {
  fromStation: string;
  toStation: string;
  date: string;
}

export interface PersistedTimetableQuery {
  startTime: string;
  endTime: string;
  dateType: number;
  trainType: number;
  strategy: "DIRECT_ONLY" | "ALL" | "TRANSFER_ONLY";
}

export interface PersistedSeatsQuery {
  startTime: string;
  endTime: string;
  trainNosInput: string;
  ticketCount: number;
  bicycleCount: number;
  parentChildCount: number;
  wheelchairCount: number;
  trainType: "NORMAL" | "BUSINESS_CAR" | "BICYCLE_TRAIN";
  favSeat: "NONE" | "TABLE" | "AISLE" | "WINDOW";
  nonReservedSeat: boolean;
  orderEarlyBird: boolean;
}

export interface PersistedTrainQuery {
  trainNos: string[];
}

export interface PersistedDiscountQuery {
  trainNo: string;
  mile: number;
  seatKindCode: number;
}

export interface PersistedQueryState {
  sharedQuery: PersistedSharedQuery;
  timetable: PersistedTimetableQuery;
  seats: PersistedSeatsQuery;
  watcher: WatchTaskConfig;
  train: PersistedTrainQuery;
  discount: PersistedDiscountQuery;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * Normalize a stored `YYYY-MM-DD` date string.
 * If invalid or earlier than today's Taipei date, clamp it up to today.
 */
export function clampDateToToday(rawDate: unknown, now = new Date()): string {
  const today = todayTaipeiDate(now);
  const str = String(rawDate ?? "").trim();
  if (!str) return today;
  try {
    const parsed = parseDateStr(str);
    const normalized = `${parsed.getUTCFullYear()}-${pad2(parsed.getUTCMonth() + 1)}-${pad2(parsed.getUTCDate())}`;
    return normalized < today ? today : normalized;
  } catch {
    return today;
  }
}

export function createDefaultQueryState(now = new Date()): PersistedQueryState {
  const today = todayTaipeiDate(now);
  return {
    sharedQuery: {
      fromStation: "1000",
      toStation: "4400",
      date: today,
    },
    timetable: {
      startTime: "00:00",
      endTime: "23:59",
      dateType: 0,
      trainType: 0,
      strategy: "DIRECT_ONLY",
    },
    seats: {
      startTime: "00:00",
      endTime: "23:59",
      trainNosInput: "",
      ticketCount: 1,
      bicycleCount: 0,
      parentChildCount: 0,
      wheelchairCount: 0,
      trainType: "NORMAL",
      favSeat: "NONE",
      nonReservedSeat: false,
      orderEarlyBird: false,
    },
    watcher: {
      fromStation: "1000",
      toStation: "4400",
      date: today,
      startTime: "00:00",
      endTime: "23:59",
      trainNos: [],
      ticketCount: 1,
      bicycleCount: 0,
      trainType: "NORMAL",
      favSeat: "NONE",
      allowStand: false,
      requireCollegeStudent: false,
      intervalSec: 30,
      stopOnFound: true,
      waitUntilOnSale: false,
    },
    train: {
      trainNos: ["123"],
    },
    discount: {
      trainNo: "123",
      mile: 400,
      seatKindCode: 0,
    },
  };
}

function asClock(val: unknown, fallback: string): string {
  const s = String(val ?? "").trim();
  return /^\d{2}:\d{2}$/.test(s) ? s : fallback;
}

function asStation(val: unknown, fallback: string): string {
  const s = String(val ?? "").trim();
  return s || fallback;
}

function asInt(val: unknown, fallback: number, min = 0, max = 9999): number {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function asTrainType(
  val: unknown,
  fallback: "NORMAL" | "BUSINESS_CAR" | "BICYCLE_TRAIN",
): "NORMAL" | "BUSINESS_CAR" | "BICYCLE_TRAIN" {
  return val === "NORMAL" || val === "BUSINESS_CAR" || val === "BICYCLE_TRAIN" ? val : fallback;
}

function asFavSeat(
  val: unknown,
  fallback: "NONE" | "TABLE" | "AISLE" | "WINDOW",
): "NONE" | "TABLE" | "AISLE" | "WINDOW" {
  return val === "NONE" || val === "TABLE" || val === "AISLE" || val === "WINDOW" ? val : fallback;
}

function asStrategy(
  val: unknown,
  fallback: "DIRECT_ONLY" | "ALL" | "TRANSFER_ONLY",
): "DIRECT_ONLY" | "ALL" | "TRANSFER_ONLY" {
  return val === "DIRECT_ONLY" || val === "ALL" || val === "TRANSFER_ONLY" ? val : fallback;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/** Load persisted query inputs from storage, clamping past dates up to today. */
export function loadPersistedQueryState(
  storage: StorageLike | null = defaultStorage(),
  now = new Date(),
): PersistedQueryState {
  const defaults = createDefaultQueryState(now);
  if (!storage) return defaults;

  let raw = "";
  try {
    raw = storage.getItem(QUERY_STORAGE_KEY) || "";
  } catch {
    return defaults;
  }
  if (!raw) return defaults;

  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return defaults;

    const sq = (parsed.sharedQuery ?? {}) as Record<string, unknown>;
    const tt = (parsed.timetable ?? {}) as Record<string, unknown>;
    const st = (parsed.seats ?? {}) as Record<string, unknown>;
    const wt = (parsed.watcher ?? {}) as Record<string, unknown>;
    const tr = (parsed.train ?? {}) as Record<string, unknown>;
    const ds = (parsed.discount ?? {}) as Record<string, unknown>;

    const trainList = Array.isArray(tr.trainNos)
      ? tr.trainNos.map(String).map((s) => s.trim()).filter(Boolean)
      : defaults.train.trainNos;

    return {
      sharedQuery: {
        fromStation: asStation(sq.fromStation, defaults.sharedQuery.fromStation),
        toStation: asStation(sq.toStation, defaults.sharedQuery.toStation),
        date: clampDateToToday(sq.date, now),
      },
      timetable: {
        startTime: asClock(tt.startTime, defaults.timetable.startTime),
        endTime: asClock(tt.endTime, defaults.timetable.endTime),
        dateType: tt.dateType === 1 ? 1 : 0,
        trainType: tt.trainType === 1 || tt.trainType === 2 ? tt.trainType : 0,
        strategy: asStrategy(tt.strategy, defaults.timetable.strategy),
      },
      seats: {
        startTime: asClock(st.startTime, defaults.seats.startTime),
        endTime: asClock(st.endTime, defaults.seats.endTime),
        trainNosInput: typeof st.trainNosInput === "string" ? st.trainNosInput : defaults.seats.trainNosInput,
        ticketCount: asInt(st.ticketCount, defaults.seats.ticketCount, 0, 6),
        bicycleCount: asInt(st.bicycleCount, defaults.seats.bicycleCount, 0, 6),
        parentChildCount: asInt(st.parentChildCount, defaults.seats.parentChildCount, 0, 6),
        wheelchairCount: asInt(st.wheelchairCount, defaults.seats.wheelchairCount, 0, 6),
        trainType: asTrainType(st.trainType, defaults.seats.trainType),
        favSeat: asFavSeat(st.favSeat, defaults.seats.favSeat),
        nonReservedSeat: Boolean(st.nonReservedSeat),
        orderEarlyBird: Boolean(st.orderEarlyBird),
      },
      watcher: {
        fromStation: asStation(wt.fromStation, defaults.watcher.fromStation),
        toStation: asStation(wt.toStation, defaults.watcher.toStation),
        date: clampDateToToday(wt.date, now),
        startTime: asClock(wt.startTime, defaults.watcher.startTime),
        endTime: asClock(wt.endTime, defaults.watcher.endTime),
        trainNos: Array.isArray(wt.trainNos)
          ? wt.trainNos.map(String).map((s) => s.trim()).filter(Boolean)
          : defaults.watcher.trainNos,
        ticketCount: asInt(wt.ticketCount, defaults.watcher.ticketCount, 1, 6),
        bicycleCount: asInt(wt.bicycleCount, defaults.watcher.bicycleCount, 0, 6),
        trainType: asTrainType(wt.trainType, defaults.watcher.trainType),
        favSeat: asFavSeat(wt.favSeat, defaults.watcher.favSeat),
        allowStand: Boolean(wt.allowStand),
        requireCollegeStudent: Boolean(wt.requireCollegeStudent),
        intervalSec: asInt(wt.intervalSec, defaults.watcher.intervalSec, 1, 3600),
        stopOnFound: wt.stopOnFound !== undefined ? Boolean(wt.stopOnFound) : defaults.watcher.stopOnFound,
        waitUntilOnSale: Boolean(wt.waitUntilOnSale),
      },
      train: {
        trainNos: trainList.length > 0 ? trainList : defaults.train.trainNos,
      },
      discount: {
        trainNo: asStation(ds.trainNo, defaults.discount.trainNo),
        mile: asInt(ds.mile, defaults.discount.mile, 1, 2000),
        seatKindCode: asInt(ds.seatKindCode, defaults.discount.seatKindCode, 0, 99),
      },
    };
  } catch {
    return defaults;
  }
}

export function savePersistedQueryState(
  state: PersistedQueryState,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(QUERY_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}
