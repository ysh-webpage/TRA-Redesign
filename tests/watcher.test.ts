import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getNotificationPermission,
  requestNotificationPermission,
  sendBrowserNotification,
} from "@/lib/notifications";
import { TraClient } from "@/lib/traClient";
import {
  evaluatePreDepartureRemoval,
  executeWatchCheck,
  findAvailableTrains,
  formatFoundNotification,
  type WatchTaskConfig,
} from "@/lib/watcher";

function baseTask(overrides: Partial<WatchTaskConfig> = {}): WatchTaskConfig {
  return {
    fromStation: "1000",
    toStation: "4400",
    date: "2026-12-10",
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
    ...overrides,
  };
}

describe("ticket watcher matching & prechecks", () => {
  it("filters seats by stand option, trainNos, and college-student flag", () => {
    const resp = {
      status: 0,
      data: [
        {
          trainNo: "123",
          startTime: "2026-12-10 08:00",
          arriveTime: "2026-12-10 12:00",
          adultTktPrice: 800,
          halfTktPrice: 400,
          isHaveSeat: false,
          hasStand: true,
          collegeStudentTKt: true,
          collegeStudentTktDis: 0.75,
        },
        {
          trainNo: "125",
          startTime: "2026-12-10 10:00",
          arriveTime: "2026-12-10 14:00",
          adultTktPrice: 800,
          halfTktPrice: 400,
          isHaveSeat: true,
          hasStand: false,
          collegeStudentTKt: false,
          collegeStudentTktDis: null,
        },
        {
          trainNo: "127",
          startTime: "2026-12-10 12:00",
          arriveTime: "2026-12-10 16:00",
          adultTktPrice: 800,
          halfTktPrice: 400,
          isHaveSeat: true,
          hasStand: false,
          collegeStudentTKt: true,
          collegeStudentTktDis: 0.75,
        },
      ],
    };

    expect(findAvailableTrains(resp).map((m) => m.trainNo)).toEqual(["125", "127"]);
    expect(findAvailableTrains(resp, { allowStand: true }).map((m) => m.trainNo)).toEqual([
      "123",
      "125",
      "127",
    ]);
    expect(
      findAvailableTrains(resp, { requireCollegeStudent: true }).map((m) => m.trainNo),
    ).toEqual(["127"]);
    const [item] = findAvailableTrains(resp, { trainNos: ["127"] });
    expect(item.discountSummary).toBe("大學生75折(約600元)");
  });

  it("checks /commons before qryseat and handles waiting_sale vs blocked_date", async () => {
    const calledUrls: string[] = [];
    const client = new TraClient({
      baseUrl: "https://www.trc.com.tw/tra-tip-web/ptr",
      transport: async (url) => {
        calledUrls.push(url);
        return {
          status: 0,
          data: { bookTktMinDays: [0], bookTktMaxDays: [28], nonReservedSeatDates: [] },
        };
      },
    });
    const now = new Date("2026-12-03T10:00:00+08:00");

    const blocked = await executeWatchCheck(
      client,
      baseTask({ date: "2027-01-10", waitUntilOnSale: false }),
      { now },
    );
    expect(blocked.outcome).toBe("blocked_date");
    expect(calledUrls).toEqual(["https://www.trc.com.tw/tra-tip-web/ptr/commons"]);

    calledUrls.length = 0;
    const waiting = await executeWatchCheck(
      client,
      baseTask({ date: "2027-01-10", waitUntilOnSale: true }),
      { now },
    );
    expect(waiting.outcome).toBe("waiting_sale");
    expect(waiting.message).toContain("2026-12-13");
    expect(calledUrls).toEqual(["https://www.trc.com.tw/tra-tip-web/ptr/commons"]);
  });

  it("deduplicates repeated notifications for unchanged available trains", async () => {
    const client = new TraClient({
      baseUrl: "https://www.trc.com.tw/tra-tip-web/ptr",
      transport: async (url) => {
        if (url.endsWith("/commons")) {
          return {
            status: 0,
            data: { bookTktMinDays: [0], bookTktMaxDays: [28], nonReservedSeatDates: [] },
          };
        }
        return {
          status: 0,
          data: [
            {
              trainNo: "123",
              startTime: "2026-12-10 08:00",
              arriveTime: "2026-12-10 12:00",
              adultTktPrice: 800,
              isHaveSeat: true,
              hasStand: false,
              collegeStudentTKt: true,
              collegeStudentTktDis: 0.75,
            },
          ],
        };
      },
    });
    const now = new Date("2026-12-03T10:00:00+08:00");
    const task = baseTask({ date: "2026-12-10", trainNos: ["123"] });

    const first = await executeWatchCheck(client, task, { now });
    expect(first.outcome).toBe("found");
    expect(first.shouldNotify).toBe(true);

    const notice = formatFoundNotification(task, first.matched);
    expect(notice.title).toContain("臺北 → 高雄");
    expect(notice.body).toContain("車次 123");
    expect(notice.body).toContain("大學生75折(約600元)");

    const second = await executeWatchCheck(
      client,
      { ...task, notifiedSignature: first.signature },
      { now },
    );
    expect(second.outcome).toBe("found");
    expect(second.shouldNotify).toBe(false);
  });

  it("marks tasks expired within 3 minutes before resolved train departure or window end", async () => {
    const endWindowTask = baseTask({
      date: "2026-12-10",
      startTime: "08:00",
      endTime: "10:00",
    });
    expect(
      evaluatePreDepartureRemoval(endWindowTask, new Date("2026-12-10T09:56:59+08:00")).expired,
    ).toBe(false);
    expect(
      evaluatePreDepartureRemoval(endWindowTask, new Date("2026-12-10T09:57:00+08:00")).expired,
    ).toBe(true);

    // Same-day watch with specific trainNo resolves exact train departure via timetable
    const calledUrls: string[] = [];
    const client = new TraClient({
      baseUrl: "https://www.trc.com.tw/tra-tip-web/ptr",
      transport: async (url) => {
        calledUrls.push(url);
        if (url.endsWith("/pts133/queryByNomalNew")) {
          return {
            status: 0,
            data: [
              {
                trainNo: "123",
                tripStartDepTime: "2026-12-10 08:00:00",
                ptrTrainResults: [{ trainNo: "123" }],
              },
            ],
          };
        }
        throw new Error(`Unexpected call to ${url}`);
      },
    });
    const trainRes = await executeWatchCheck(
      client,
      baseTask({
        date: "2026-12-10",
        startTime: "00:00",
        endTime: "23:59",
        trainNos: ["123"],
      }),
      { now: new Date("2026-12-10T07:57:30+08:00") },
    );
    expect(trainRes.outcome).toBe("expired");
    expect(trainRes.resolvedDepartureAtMs).toBe(Date.parse("2026-12-10T08:00:00+08:00"));
    expect(calledUrls.some((u) => u.endsWith("/pts133/queryByNomalNew"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("qryseat"))).toBe(false);
  });
});

describe("browser notifications helper", () => {
  const originalNotification = (globalThis as Record<string, unknown>).Notification;

  afterEach(() => {
    if (originalNotification === undefined) {
      delete (globalThis as Record<string, unknown>).Notification;
    } else {
      (globalThis as Record<string, unknown>).Notification = originalNotification;
    }
  });

  it("requests permission and creates Notification when granted", async () => {
    const ctorCalls: Array<{ title: string; opts: unknown }> = [];
    const MockNotification = vi.fn((title: string, opts: unknown) => {
      ctorCalls.push({ title, opts });
      return { close: vi.fn(), onclick: null };
    }) as unknown as {
      new (t: string, o?: unknown): unknown;
      permission: NotificationPermission;
      requestPermission: () => Promise<NotificationPermission>;
    };
    MockNotification.permission = "default";
    MockNotification.requestPermission = vi.fn(
      async (): Promise<NotificationPermission> => {
        MockNotification.permission = "granted";
        return "granted";
      },
    );
    (globalThis as Record<string, unknown>).Notification = MockNotification;

    expect(getNotificationPermission()).toBe("default");
    expect(sendBrowserNotification("t", { body: "b" })).toBe(false);

    const perm = await requestNotificationPermission();
    expect(perm).toBe("granted");
    expect(sendBrowserNotification("台鐵有票通知", { body: "車次 123" })).toBe(true);
    expect(ctorCalls).toHaveLength(1);
    expect(ctorCalls[0].title).toBe("台鐵有票通知");
  });
});
