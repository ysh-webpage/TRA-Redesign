import { describe, expect, it } from "vitest";
import {
  buildAndroidIntentUrl,
  buildBookingSummary,
  detectClientPlatform,
  TRA_ANDROID_PACKAGE,
  TRA_APP_SCHEME,
  TRA_WEB_BOOKING_URL,
} from "@/lib/appLinks";
import {
  extractReservedSeatTargets,
  isReservedTrainSegment,
  matchesTimetableTrainType,
  resolvePreferredSeatInfo,
} from "@/lib/seats";

describe("preferred seat resolution", () => {
  it("reports available preferred seat when isMatchPiority is true and seat exists", () => {
    const info = resolvePreferredSeatInfo(
      {
        trainNo: "123",
        isHaveSeat: true,
        favSeat: "WINDOW",
        isMatchPiority: true,
        isMatchChgSeat: false,
      },
      "WINDOW",
    );
    expect(info.hasPreferredSeat).toBe(true);
    expect(info.statusText).toBe("有靠窗");
    expect(info.color).toBe("success");
  });

  it("reports unavailable preferred seat when isMatchPiority is false or no reserved seat", () => {
    const infoFalse = resolvePreferredSeatInfo(
      {
        trainNo: "125",
        isHaveSeat: true,
        favSeat: "AISLE",
        isMatchPiority: false,
      },
      "AISLE",
    );
    expect(infoFalse.hasPreferredSeat).toBe(false);
    expect(infoFalse.statusText).toBe("無靠走道");
    expect(infoFalse.color).toBe("warning");

    const infoNoSeat = resolvePreferredSeatInfo(
      {
        trainNo: "127",
        isHaveSeat: false,
        isMatchPiority: true,
      },
      "TABLE",
    );
    expect(infoNoSeat.hasPreferredSeat).toBe(false);
    expect(infoNoSeat.statusText).toBe("無桌型座位");
  });

  it("handles unspecified NONE preference cleanly", () => {
    const info = resolvePreferredSeatInfo({ isHaveSeat: true, favSeat: "NONE", isMatchPiority: false });
    expect(info.hasPreferredSeat).toBeNull();
    expect(info.statusText).toBe("未指定偏好");
    expect(info.color).toBe("default");
  });
});

describe("reserved-seat train detection for timetable", () => {
  it("identifies express/reserved trnClassCode vs local non-reserved trains", () => {
    expect(isReservedTrainSegment({ trnClassCode: 3 })).toBe(true);
    expect(isReservedTrainSegment({ trnClassCode: "11" })).toBe(true);
    expect(isReservedTrainSegment({ trnClassCode: "01" })).toBe(true);
    expect(isReservedTrainSegment({ trnClassCode: 6 })).toBe(false);
    expect(isReservedTrainSegment({ trnClassCode: "10" })).toBe(false);
  });

  it("extracts direct and multi-leg reserved train targets", () => {
    const directTargets = extractReservedSeatTargets(
      {
        trainNo: "123",
        ptrTrainResults: [{ trainNo: "123", trnClassCode: 3, trainStartStaCode: "1000", trainEndStaCode: "4400" }],
      },
      "1020",
      "3300",
    );
    expect(directTargets).toEqual([
      { trainNo: "123", fromStation: "1020", toStation: "3300" },
    ]);

    const localTargets = extractReservedSeatTargets(
      {
        trainNo: "1138",
        ptrTrainResults: [{ trainNo: "1138", trnClassCode: 6, trainStartStaCode: "1000", trainEndStaCode: "4400" }],
      },
      "1000",
      "4400",
    );
    expect(localTargets).toEqual([]);

    const transferTargets = extractReservedSeatTargets(
      {
        ptrTrainResults: [
          { trainNo: "2124", trnClassCode: 6, trainStartStaCode: "1000", trainEndStaCode: "1080" },
          { trainNo: "125", trnClassCode: 11, trainStartStaCode: "1080", trainEndStaCode: "4400" },
        ],
      },
      "1000",
      "4400",
    );
    expect(transferTargets).toEqual([
      { trainNo: "125", fromStation: "1080", toStation: "4400" },
    ]);
  });

  it("filters timetable trips accurately across all (1), reserved (2), and non-reserved (3)", () => {
    const expressTrip = {
      trainNo: "123",
      ptrTrainResults: [{ trainNo: "123", trnClassCode: 3 }],
    };
    const localTrip = {
      trainNo: "1138",
      ptrTrainResults: [{ trainNo: "1138", trnClassCode: 6 }],
    };
    const mixedTransferTrip = {
      ptrTrainResults: [
        { trainNo: "2124", trnClassCode: 6 },
        { trainNo: "408", trnClassCode: 11 },
      ],
    };

    expect(matchesTimetableTrainType(expressTrip, 1)).toBe(true);
    expect(matchesTimetableTrainType(localTrip, 1)).toBe(true);

    expect(matchesTimetableTrainType(expressTrip, 2)).toBe(true);
    expect(matchesTimetableTrainType(localTrip, 2)).toBe(false);
    expect(matchesTimetableTrainType(mixedTransferTrip, 2)).toBe(true);

    expect(matchesTimetableTrainType(expressTrip, 3)).toBe(false);
    expect(matchesTimetableTrainType(localTrip, 3)).toBe(true);
    expect(matchesTimetableTrainType(mixedTransferTrip, 3)).toBe(false);
  });
});

describe("TRA e-Booking APP launcher helpers", () => {
  it("detects client platforms and builds Android intent + booking summaries", () => {
    expect(
      detectClientPlatform(
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36",
        5,
      ),
    ).toBe("android");
    expect(
      detectClientPlatform(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15",
        5,
      ),
    ).toBe("ios");
    expect(
      detectClientPlatform(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
        5,
      ),
    ).toBe("ios");
    expect(
      detectClientPlatform(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        0,
      ),
    ).toBe("desktop");

    const intentUrl = buildAndroidIntentUrl();
    expect(intentUrl).toContain(`package=${TRA_ANDROID_PACKAGE}`);
    expect(intentUrl).toContain("scheme=ptrapp");
    expect(intentUrl).toContain(encodeURIComponent(TRA_WEB_BOOKING_URL));
    expect(TRA_APP_SCHEME).toBe("ptrapp://");

    const summary = buildBookingSummary({
      date: "2026-12-10",
      fromStation: "1000",
      toStation: "7000",
      trainNo: "408",
      ticketCount: 2,
    });
    expect(summary).toContain("2026-12-10");
    expect(summary).toContain("1000");
    expect(summary).toContain("7000");
    expect(summary).toContain("車次 408");
    expect(summary).toContain("2 張");
  });
});
