import { describe, expect, it } from "vitest";
import { resolvePreferredSeatInfo } from "@/lib/seats";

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
