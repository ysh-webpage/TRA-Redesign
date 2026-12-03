import { describe, expect, it } from "vitest";
import {
  QUERY_STORAGE_KEY,
  clampDateToToday,
  createDefaultQueryState,
  loadPersistedQueryState,
  savePersistedQueryState,
  type StorageLike,
} from "@/lib/queryPersistence";

function memoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("browser query persistence", () => {
  const now = new Date("2026-12-03T10:50:00+08:00");

  it("clamps expired dates to today while preserving today or future dates", () => {
    expect(clampDateToToday("2026-12-01", now)).toBe("2026-12-03");
    expect(clampDateToToday("2026-12-03", now)).toBe("2026-12-03");
    expect(clampDateToToday("2026-12-15", now)).toBe("2026-12-15");
    expect(clampDateToToday("not-a-date", now)).toBe("2026-12-03");
  });

  it("saves and restores entered query fields and bumps past dates to today on reopen", () => {
    const storage = memoryStorage();
    const state = createDefaultQueryState(now);
    state.sharedQuery = {
      fromStation: "1020",
      toStation: "3300",
      date: "2026-11-28", // Past date relative to 2026-12-03
    };
    state.seats = {
      ...state.seats,
      startTime: "09:00",
      endTime: "18:30",
      trainNosInput: "123 408",
      ticketCount: 2,
      favSeat: "WINDOW",
      orderEarlyBird: true,
    };
    state.watcher = {
      ...state.watcher,
      fromStation: "1000",
      toStation: "7000",
      date: "2026-12-10", // Future date stays untouched
      intervalSec: 45,
      favSeat: "AISLE",
      requireCollegeStudent: true,
    };
    state.timetable.strategy = "ALL";
    state.train.trainNos = ["408", "410"];
    state.discount.trainNo = "408";

    savePersistedQueryState(state, storage);
    const restored = loadPersistedQueryState(storage, now);

    expect(restored.sharedQuery).toEqual({
      fromStation: "1020",
      toStation: "3300",
      date: "2026-12-03",
    });
    expect(restored.seats.startTime).toBe("09:00");
    expect(restored.seats.endTime).toBe("18:30");
    expect(restored.seats.trainNosInput).toBe("123 408");
    expect(restored.seats.ticketCount).toBe(2);
    expect(restored.seats.favSeat).toBe("WINDOW");
    expect(restored.seats.orderEarlyBird).toBe(true);
    expect(restored.watcher.date).toBe("2026-12-10");
    expect(restored.watcher.intervalSec).toBe(45);
    expect(restored.watcher.favSeat).toBe("AISLE");
    expect(restored.timetable.strategy).toBe("ALL");
    expect(restored.train.trainNos).toEqual(["408", "410"]);
    expect(restored.discount.trainNo).toBe("408");
  });

  it("falls back cleanly when stored JSON is malformed", () => {
    const storage = memoryStorage({ [QUERY_STORAGE_KEY]: "{broken-json" });
    const restored = loadPersistedQueryState(storage, now);
    expect(restored.sharedQuery.fromStation).toBe("3360");
    expect(restored.sharedQuery.toStation).toBe("4220");
    expect(restored.sharedQuery.date).toBe("2026-12-03");
    expect(restored.timetable.trainType).toBe(1);

    // Migrates legacy timetable trainType=0 -> 1 while keeping 2 (對號) / 3 (非對號)
    const legacyStorage = memoryStorage({
      [QUERY_STORAGE_KEY]: JSON.stringify({ timetable: { trainType: 0 } }),
    });
    expect(loadPersistedQueryState(legacyStorage, now).timetable.trainType).toBe(1);

    const nonResStorage = memoryStorage({
      [QUERY_STORAGE_KEY]: JSON.stringify({ timetable: { trainType: 3 } }),
    });
    expect(loadPersistedQueryState(nonResStorage, now).timetable.trainType).toBe(3);
  });
});
