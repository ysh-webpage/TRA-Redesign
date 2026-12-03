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
        icon: "mdi-check-circle-outline",
        isMatchChgSeat,
      };
    }
    return {
      favSeat,
      favSeatLabel,
      hasPreferredSeat: null,
      statusText: "未指定偏好",
      color: "default",
      icon: "mdi-minus",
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
      icon: "mdi-close-circle-outline",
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
      icon: "mdi-check-circle-outline",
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
      icon: "mdi-alert-circle-outline",
      isMatchChgSeat,
    };
  }

  return {
    favSeat,
    favSeatLabel,
    hasPreferredSeat: null,
    statusText: `${favSeatLabel} (未回傳)`,
    color: "default",
    icon: "mdi-help-circle-outline",
    isMatchChgSeat,
  };
}
