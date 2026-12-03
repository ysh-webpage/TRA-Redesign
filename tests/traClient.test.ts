import { describe, expect, it } from "vitest";
import { computeCode, md5Hex } from "@/lib/crypto";
import { extractDiscountMapTags, extractSeatDiscountTags } from "@/lib/discounts";
import { resolveStation, searchStations } from "@/lib/stations";
import {
  TraApiError,
  TraClient,
  buildHeaders,
  evaluateSaleDate,
  extractSaleWindow,
  formatDiscountZh,
  splitTimeRangeIntoChunks,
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
    expect(requests[0].body.queryType).toBe("1");
    expect(requests[0].body.trainType).toBe(1);

    await client.queryByTrainNo("2026-12-10", ["123"]);
    expect(requests[1].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts134/queryByTrainNo");
    expect(requests[1].body.trnDate).toBe("2026-12-10 00:00:00");
    expect(requests[1].body.trainNoList).toEqual(["123"]);

    await client.querySeats({
      startStation: "1000",
      endStation: "7000",
      date: "2026-12-10",
      startTime: "08:00",
      endTime: "12:00",
      ticketCount: 2,
    });
    expect(requests[2].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts131/qryseat/time");
    expect(requests[2].body[0].queryType).toBe("trnClass");

    await client.querySeats({
      startStation: "1000",
      endStation: "7000",
      date: "2026-12-10",
      startTime: "08:00",
      endTime: "12:00",
      trainNos: ["408", "410"],
      ticketCount: 2,
    });
    expect(requests[3].url).toBe("https://www.trc.com.tw/tra-tip-web/ptr/pts131/qryseat/trnno");
    expect(requests[3].body[0].queryType).toBe("trainNo");
    expect(requests[3].body[0].staStartDate).toBe("2026-12-10 08:00:00");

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

  it("splits >8h seat queries into contiguous windows, dedupes results, and enforces endTime", async () => {
    expect(splitTimeRangeIntoChunks("08:00", "12:00")).toEqual([
      { startTime: "08:00", endTime: "12:00" },
    ]);
    expect(splitTimeRangeIntoChunks("00:00", "23:59")).toEqual([
      { startTime: "00:00", endTime: "07:59" },
      { startTime: "08:00", endTime: "15:59" },
      { startTime: "16:00", endTime: "23:59" },
    ]);

    const chunkCalls: Array<{ start: string; end: string }> = [];
    const client = new TraClient({
      baseUrl: "https://www.trc.com.tw/tra-tip-web/ptr",
      transport: async (_url, _headers, bodyStr) => {
        const item = JSON.parse(bodyStr)[0];
        chunkCalls.push({
          start: item.startDateTime.slice(-8, -3),
          end: item.endDateTime.slice(-8, -3),
        });
        if (item.startDateTime.endsWith(" 00:00:00")) {
          // Simulate TRA returning status != 0 when a chunk has no trains
          throw new TraApiError("查無車次", 1);
        }
        if (item.startDateTime.endsWith(" 08:00:00")) {
          return {
            status: 0,
            data: [
              { trainNo: "123", startTime: "2026-12-10 09:00", arriveTime: "2026-12-10 13:00" },
              { trainNo: "125", startTime: "2026-12-10 15:30", arriveTime: "2026-12-10 19:30" },
            ],
          };
        }
        return {
          status: 0,
          data: [
            // Duplicate train plus one past endTime (20:30 > 18:00)
            { trainNo: "125", startTime: "2026-12-10 15:30", arriveTime: "2026-12-10 19:30" },
            { trainNo: "145", startTime: "2026-12-10 17:30", arriveTime: "2026-12-10 21:30" },
            { trainNo: "155", startTime: "2026-12-10 20:30", arriveTime: "2026-12-10 23:50" },
          ],
        };
      },
    });

    const resp = await client.querySeats({
      startStation: "1000",
      endStation: "4400",
      date: "2026-12-10",
      startTime: "00:00",
      endTime: "18:00",
    });

    expect(chunkCalls).toEqual([
      { start: "00:00", end: "07:59" },
      { start: "08:00", end: "15:59" },
      { start: "16:00", end: "18:00" },
    ]);
    expect((resp.data as Array<{ trainNo: string }>).map((r) => r.trainNo)).toEqual([
      "123",
      "125",
      "145",
    ]);

    // Single chunk <= 8h also trims trains exceeding endTime if TRA ignores endDateTime
    const narrowResp = await client.querySeats({
      startStation: "1000",
      endStation: "4400",
      date: "2026-12-10",
      startTime: "08:00",
      endTime: "10:00",
    });
    expect((narrowResp.data as Array<{ trainNo: string }>).map((r) => r.trainNo)).toEqual(["123"]);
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
