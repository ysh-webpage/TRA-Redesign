export type FavSeatType = "NONE" | "TABLE" | "AISLE" | "WINDOW";

export const FAV_SEAT_LABELS: Record<FavSeatType, string> = {
  NONE: "無偏好",
  TABLE: "桌型座位",
  AISLE: "靠走道",
  WINDOW: "靠窗",
};

export interface PreferredSeatInfo {
  favSeat: string;
  favSeatLabel: string;
  hasPreferredSeat: boolean | null;
  statusText: string;
  color: "success" | "warning" | "default";
  icon: string;
  isMatchChgSeat: boolean;
}

/** Resolve preferred-seat availability from TRA `qryseat` item fields. */
export function resolvePreferredSeatInfo(
  item: Record<string, unknown>,
  requestedFavSeat?: string,
): PreferredSeatInfo {
  const rawFav = String(item.favSeat ?? requestedFavSeat ?? "NONE")
    .trim()
    .toUpperCase();
  const favSeat = rawFav || "NONE";
  const favSeatLabel = FAV_SEAT_LABELS[favSeat as FavSeatType] ?? favSeat;
  const isHaveSeat = Boolean(item.isHaveSeat);
  const rawMatch =
    typeof item.isMatchPiority === "boolean"
      ? item.isMatchPiority
      : typeof item.isMatchPriority === "boolean"
        ? item.isMatchPriority
        : null;
  const isMatchChgSeat = Boolean(item.isMatchChgSeat);

  if (favSeat === "NONE") {
    if (rawMatch === true) {
      return {
        favSeat,
        favSeatLabel,
        hasPreferredSeat: true,
        statusText: "符合優先座位",
        color: "success",
        icon: "ua:checkCircle",
        isMatchChgSeat,
      };
    }
    return {
      favSeat,
      favSeatLabel,
      hasPreferredSeat: null,
      statusText: "未指定偏好",
      color: "default",
      icon: "ua:minus",
      isMatchChgSeat,
    };
  }

  if (!isHaveSeat) {
    return {
      favSeat,
      favSeatLabel,
      hasPreferredSeat: false,
      statusText: `無${favSeatLabel}`,
      color: "warning",
      icon: "ua:xOctagon",
      isMatchChgSeat,
    };
  }

  if (rawMatch === true) {
    return {
      favSeat,
      favSeatLabel,
      hasPreferredSeat: true,
      statusText: `有${favSeatLabel}`,
      color: "success",
      icon: "ua:checkCircle",
      isMatchChgSeat,
    };
  }

  if (rawMatch === false) {
    return {
      favSeat,
      favSeatLabel,
      hasPreferredSeat: false,
      statusText: `無${favSeatLabel}`,
      color: "warning",
      icon: "ua:alertCircle",
      isMatchChgSeat,
    };
  }

  return {
    favSeat,
    favSeatLabel,
    hasPreferredSeat: null,
    statusText: `${favSeatLabel} (未回傳)`,
    color: "default",
    icon: "ua:help",
    isMatchChgSeat,
  };
}

// Derived from TRA app commons (`trnClass` where `express === true` vs `false`).
export const RESERVED_TRAIN_CLASS_CODES = new Set(["1", "2", "3", "4", "5", "11"]);
export const NON_RESERVED_TRAIN_CLASS_CODES = new Set(["6", "7", "10"]);

export interface ReservedSeatTarget {
  trainNo: string;
  fromStation: string;
  toStation: string;
}

/** Normalize numeric or zero-padded train class codes (e.g. `3`, `"03"` -> `"3"`). */
export function normalizeTrnClassCode(code: unknown): string {
  if (code === null || code === undefined) return "";
  const raw = String(code).trim();
  if (!raw) return "";
  return /^\d+$/.test(raw) ? String(Number(raw)) : raw;
}

/** Determine whether a TRA train segment is a reserved-seat (對號) train. */
export function isReservedTrainSegment(segment: Record<string, unknown>): boolean {
  const code = normalizeTrnClassCode(segment.trnClassCode ?? segment.trainClassCode);
  if (RESERVED_TRAIN_CLASS_CODES.has(code)) {
    return true;
  }
  if (NON_RESERVED_TRAIN_CLASS_CODES.has(code)) {
    return false;
  }

  const name = String(
    segment.trnClassName ?? segment.trainClassName ?? segment.trnClassShortName ?? "",
  ).trim();
  if (/自強|太魯閣|普悠瑪|莒光|復興|新自強|鳴日|觀光/.test(name)) {
    return true;
  }
  if (/區間|普快/.test(name)) {
    return false;
  }

  return false;
}

/**
 * Filter a `queryByNomalNew` trip record against TRA train-type filter:
 * 1 = 全部車種, 2 = 對號列車, 3 = 非對號列車.
 */
export function matchesTimetableTrainType(
  trip: Record<string, unknown>,
  trainTypeFilter: number,
): boolean {
  if (trainTypeFilter !== 2 && trainTypeFilter !== 3) {
    return true;
  }
  const trains = Array.isArray(trip.ptrTrainResults)
    ? (trip.ptrTrainResults as Record<string, unknown>[]).filter(
        (tr) => Boolean(tr) && typeof tr === "object",
      )
    : [];
  const segments = trains.length > 0 ? trains : [trip];
  const hasReserved = segments.some((seg) => isReservedTrainSegment(seg));
  return trainTypeFilter === 2 ? hasReserved : !hasReserved;
}

/** Extract queryable reserved-seat train leg(s) from a `queryByNomalNew` trip record. */
export function extractReservedSeatTargets(
  trip: Record<string, unknown>,
  fallbackFromStation: string,
  fallbackToStation: string,
): ReservedSeatTarget[] {
  const trains = Array.isArray(trip.ptrTrainResults)
    ? (trip.ptrTrainResults as Record<string, unknown>[])
    : [];

  if (trains.length === 0) {
    const trainNo = String(trip.trainNo ?? "").trim();
    if (!trainNo || !isReservedTrainSegment(trip)) {
      return [];
    }
    return [
      {
        trainNo,
        fromStation: fallbackFromStation,
        toStation: fallbackToStation,
      },
    ];
  }

  const isDirect = trains.length === 1;
  const targets: ReservedSeatTarget[] = [];
  for (const tr of trains) {
    if (!tr || typeof tr !== "object" || !isReservedTrainSegment(tr)) continue;
    const trainNo = String(tr.trainNo ?? (isDirect ? trip.trainNo : "") ?? "").trim();
    if (!trainNo) continue;
    const fromStation = isDirect
      ? fallbackFromStation || String(tr.trainStartStaCode ?? "")
      : String(tr.trainStartStaCode ?? fallbackFromStation);
    const toStation = isDirect
      ? fallbackToStation || String(tr.trainEndStaCode ?? "")
      : String(tr.trainEndStaCode ?? fallbackToStation);
    targets.push({ trainNo, fromStation, toStation });
  }
  return targets;
}

