import { describe, expect, it } from "vitest";
import { computeCode, md5Hex } from "@/lib/crypto";
import { extractDiscountMapTags, extractSeatDiscountTags } from "@/lib/discounts";
import { resolveStation, searchStations } from "@/lib/stations";
import {
  TraClient,
  buildHeaders,
  evaluateSaleDate,
  extractSaleWindow,
  formatDiscountZh,
} from "@/lib/traClient";

describe("stations catalog", () => {
  it("resolves code and Taiwanese name variants", () => {
    expect(resolveStation("1000").name_zh).toBe("臺北");
    expect(resolveStation("台北").code).toBe("1000");
    expect(resolveStation("台北站").code).toBe("1000");
    expect(resolveStation("Taipei").code).toBe("1000");
    expect(resolveStation("高雄").code).toBe("4400");
  });

  it("searches stations and throws on unknown input", () => {
    const codes = new Set(searchStations("花蓮").map((s) => s.code));
    expect(codes.has("7000")).toBe(true);
    expect(() => resolveStation("不存在車站")).toThrow();
  });
});

describe("crypto and headers", () => {
  it("computes exact sha256 and md5 code digests", async () => {
    const ts = "20261203020000";
    // Reference digests of "eeit8910venom20261203020000"
    const expectedSha256 = "97d8fcf9f2b6580cba28e31c75dc9cf5e29b91b1e4537f227db84edac3e94aba";
    const expectedMd5 = "0fcab0ecb0301283d7152c332bb09cbb";

    expect(md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(await computeCode(ts, "sha256")).toBe(expectedSha256);
    expect(await computeCode(ts, "md5")).toBe(expectedMd5);

    const headers = await buildHeaders({
      timeStr: ts,
      deviceId: "dev-123",
      token: "jwt-abc",
      hashAlgo: "sha256",
    });
    expect(headers.time).toBe(ts);
    expect(headers.code).toBe(expectedSha256);
    expect(headers.deviceId).toBe("dev-123");
    expect(headers.token).toBe("jwt-abc");
    expect(headers.version).toBe("2.2.6-756");
    expect(headers.lang).toBe("zh-TW");
  });
});

describe("TraClient endpoints and sale date rules", () => {
  it("builds timetable, trainNo, seats, and discount payloads identically to tra_query", async () => {
    const requests: Array<{ url: string; body: any }> = [];
    const client = new TraClient({
      baseUrl: "https://www.trc.com.tw/tra-tip-web/ptr",
      deviceId: "dev-1",
      transport: async (url, _headers, bodyStr) => {
        requests.push({ url, body: JSON.parse(bodyStr) });
        return { status: 0, message: "OK", data: [] };
      },
    });

    await client.queryTimetable({
      startStation: "1000",
      endStation: "4400",
      date: "2026-12-10",
      startTime: "08:00",
      endTime: "18:00",
    });
    expect(requests[0].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts133/queryByNomalNew");
    expect(requests[0].body.tripStartTimeBegin).toBe("2026-12-10 08:00:00");

    await client.queryByTrainNo("2026-12-10", ["123"]);
    expect(requests[1].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts134/queryByTrainNo");
    expect(requests[1].body.trnDate).toBe("2026-12-10 00:00:00");
    expect(requests[1].body.trainNoList).toEqual(["123"]);

    await client.querySeats({
      startStation: "1000",
      endStation: "7000",
      date: "2026-12-10",
      ticketCount: 2,
    });
    expect(requests[2].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts131/qryseat/time");
    expect(requests[2].body[0].queryType).toBe("trnClass");

    await client.querySeats({
      startStation: "1000",
      endStation: "7000",
      date: "2026-12-10",
      trainNos: ["408", "410"],
      ticketCount: 2,
    });
    expect(requests[3].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts131/qryseat/trnno");
    expect(requests[3].body[0].queryType).toBe("trainNo");
    expect(requests[3].body[0].staStartDate).toBe("2026-12-10 00:00:00");

    await client.queryDiscountInfo({
      trainNo: "123",
      date: "2026-12-10",
      startStation: "1000",
      endStation: "4400",
    });
    expect(requests[4].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/queryDiscountInfo");
    expect(requests[4].body.mile).toBe(400);
    expect(requests[4].body.seatKindCode).toBe(0);
    expect(requests[4].body.trnDate).toBe("2026-12-10 00:00:00");
  });

  it("extracts sale window and checks purchasable dates", () => {
    const now = new Date("2026-12-03T10:00:00+08:00");
    const win = extractSaleWindow(
      {
        status: 0,
        data: {
          bookTktMinDays: [0],
          bookTktMaxDays: [28],
          nonReservedSeatDates: ["2026-12-25"],
        },
      },
      {
        status: 0,
        data: {
          MAX_TIME_SCHEDULE_DATE_LIMIT: 45,
          FIT_PRESALE_RANGE: { startDay: 1, endDay: 28 },
          APP_LAST_BOOKING_TIME: 15,
        },
      },
      now,
    );

    expect(win.today).toBe("2026-12-03");
    expect(win.minDate).toBe("2026-12-03");
    expect(win.maxDate).toBe("2026-12-31");
    expect(win.scheduleMaxDate).toBe("2027-01-17");

    expect(evaluateSaleDate("2026-12-31", win).canPurchase).toBe(true);
    expect(evaluateSaleDate("2026-12-02", win).canPurchase).toBe(false);

    const tooLate = evaluateSaleDate("2027-01-10", win);
    expect(tooLate.canPurchase).toBe(false);
    expect(tooLate.openSaleDate).toBe("2026-12-13");
  });

  it("formats discount multipliers and seat/timetable badges", () => {
    expect(formatDiscountZh(0.7)).toBe("7折");
    expect(formatDiscountZh(0.75)).toBe("75折");
    expect(formatDiscountZh(0.85)).toBe("85折");
    expect(formatDiscountZh(0.5)).toBe("5折");
    expect(formatDiscountZh(1.0)).toBe("原價");

    const seatTags = extractSeatDiscountTags({
      adultTktPrice: 800,
      earlyBirdTkt: true,
      earlyBirdTktDis: 0.8,
      collegeStudentTKt: true,
      collegeStudentTktDis: 0.75,
    });
    expect(seatTags.map((t) => t.fullText)).toEqual(["早鳥8折(約640元)", "大學生75折(約600元)"]);

    const mapTags = extractDiscountMapTags(
      {
        COLLEGE_STUDENT: { discountRate: 0.7 },
      },
      400,
    );
    expect(mapTags.map((t) => t.fullText)).toEqual(["大學生7折(約280元)"]);
  });
});
