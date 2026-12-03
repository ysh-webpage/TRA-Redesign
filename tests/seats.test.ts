import { describe, expect, it } from "vitest";
import {
  extractReservedSeatTargets,
  isReservedTrainSegment,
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
});
