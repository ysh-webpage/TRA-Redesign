import { reactive, ref } from "vue";
import type { HashAlgo } from "@/lib/crypto";
import {
  PROXY_BASE_URL,
  TraClient,
  evaluateSaleDate,
  parseDateStr,
  todayTaipeiDate,
  type SaleDateCheckResult,
  type SaleWindow,
  type TransportFn,
} from "@/lib/traClient";
import { STATIONS } from "@/lib/stations";

export interface TraAppSettings {
  baseUrl: string;
  hashAlgo: HashAlgo;
  token: string;
  recaptchaToken: string;
  deviceId: string;
  lang: "zh-TW" | "en-US";
  dryRun: boolean;
  skipDateCheck: boolean;
  demoMock: boolean;
}

const settings = reactive<TraAppSettings>({
  baseUrl: PROXY_BASE_URL,
  hashAlgo: "sha256",
  token: "",
  recaptchaToken: "",
  deviceId:
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : "demo-device-id",
  lang: "zh-TW",
  dryRun: false,
  skipDateCheck: false,
  demoMock: false,
});

const sharedQuery = reactive({
  fromStation: "1000",
  toStation: "4400",
  date: todayTaipeiDate(),
});

const latestSaleWindow = ref<SaleWindow | null>(null);
const latestSaleCheck = ref<SaleDateCheckResult | null>(null);

function createMockTransport(): TransportFn {
  return async (url, _headers, bodyStr) => {
    const body = bodyStr ? JSON.parse(bodyStr) : {};
    if (url.endsWith("/allStation")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: STATIONS.map((s) => ({
          staCode: s.code,
          staName: s.name_zh,
          staEName: s.name_en,
          cityName: s.city_zh,
          cityEName: s.city_en,
        })),
      };
    }
    if (url.endsWith("/commons")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: {
          bookTktMinDays: [0],
          bookTktMaxDays: [28],
          nonReservedSeatDates: [todayTaipeiDate()],
        },
      };
    }
    if (url.endsWith("/defParam")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: {
          MAX_TIME_SCHEDULE_DATE_LIMIT: 45,
          FIT_PRESALE_RANGE: { startDay: 1, endDay: 28 },
          NON_RSV_FIT_PRESALE_RANGE: { startDay: 0, endDay: 28 },
          LAST_BOOKING_TIME: 15,
          APP_LAST_BOOKING_TIME: 15,
        },
      };
    }
    if (url.endsWith("/pts133/queryByNomalNew")) {
      const datePart = String(body.trnDate ?? todayTaipeiDate()).split(" ")[0];
      return {
        status: 0,
        message: "OK (Mock)",
        data: [
          {
            trainNo: "123",
            tripStartDepTime: `${datePart} 08:00:00`,
            tripEndArrTime: `${datePart} 12:12:00`,
            runningTime: "04:12",
            tktPrice: 843,
            childPrice: 422,
            allowBookDate: todayTaipeiDate(),
            trnAlertMsg: "",
            ptrTrainResults: [
              {
                trainNo: "123",
                trnClassCode: 3,
                trainStartStaCode: body.tripStartStaCode ?? "1000",
                trainEndStaCode: body.tripEndStaCode ?? "4400",
                tktPrice: 843,
                ptrDrivingInfo: { lateMins: 0 },
                discountInfoMap: {
                  COLLEGE_STUDENT: { discountRate: 0.75, disPlayName: "大學生75折" },
                  EARLY_BIRD: { discountRate: 0.8, disPlayName: "早鳥8折" },
                },
              },
            ],
          },
          {
            trainNo: "3000",
            tripStartDepTime: `${datePart} 10:00:00`,
            tripEndArrTime: `${datePart} 13:55:00`,
            runningTime: "03:55",
            tktPrice: 843,
            childPrice: 422,
            allowBookDate: todayTaipeiDate(),
            trnAlertMsg: "",
            ptrTrainResults: [
              {
                trainNo: "125",
                trnClassCode: 11,
                trainStartStaCode: body.tripStartStaCode ?? "1000",
                trainEndStaCode: body.tripEndStaCode ?? "4400",
                tktPrice: 843,
                ptrDrivingInfo: { lateMins: 2 },
                discountInfoMap: {
                  COLLEGE_STUDENT: { discountRate: 0.7, disPlayName: "大學生7折" },
                },
              },
            ],
          },
        ],
      };
    }
    if (url.endsWith("/pts134/queryByTrainNo")) {
      const nos: string[] = Array.isArray(body.trainNoList) ? body.trainNoList : ["123"];
      return {
        status: 0,
        message: "OK (Mock)",
        data: nos.map((no) => ({
          trainNo: no,
          trainStartStaCode: "1000",
          trainEndStaCode: "4400",
          trainStatus: "準點行駛",
          tktPrice: 843,
          ptrDrivingInfo: { lateMins: 0 },
          discountInfoMap: {
            COLLEGE_STUDENT: { discountRate: 0.75, disPlayName: "大學生75折" },
          },
          ptrTrainStopResults: [
            { stopOrder: 1, stopStaCode: "1000", arrTimeStr: "--", depTimeStr: "08:00", stopStaComment: "始發站" },
            { stopOrder: 2, stopStaCode: "1020", arrTimeStr: "08:08", depTimeStr: "08:10", stopStaComment: "" },
            { stopOrder: 3, stopStaCode: "3300", arrTimeStr: "10:15", depTimeStr: "10:18", stopStaComment: "" },
            { stopOrder: 4, stopStaCode: "4400", arrTimeStr: "12:12", depTimeStr: "--", stopStaComment: "終點站" },
          ],
        })),
      };
    }
    if (url.includes("/pts131/qryseat/")) {
      const req = Array.isArray(body) && body[0] ? body[0] : {};
      const datePart = String(req.startDateTime ?? todayTaipeiDate()).split(" ")[0];
      return {
        status: 0,
        message: "OK (Mock)",
        data: [
          {
            trainNo: req.trainNos?.[0] ?? "123",
            startTime: `${datePart} 08:00`,
            arriveTime: `${datePart} 12:12`,
            adultTktPrice: 843,
            halfTktPrice: 422,
            isHaveSeat: true,
            hasStand: false,
            earlyBirdTkt: true,
            earlyBirdTktDis: 0.8,
            collegeStudentTKt: true,
            collegeStudentTktDis: 0.75,
          },
          {
            trainNo: req.trainNos?.[1] ?? "125",
            startTime: `${datePart} 10:00`,
            arriveTime: `${datePart} 13:55`,
            adultTktPrice: 843,
            halfTktPrice: 422,
            isHaveSeat: true,
            hasStand: true,
            earlyBirdTkt: false,
            earlyBirdTktDis: null,
            collegeStudentTKt: true,
            collegeStudentTktDis: 0.7,
          },
        ],
      };
    }
    if (url.endsWith("/queryDiscountInfo")) {
      return {
        status: 0,
        message: "OK (Mock)",
        data: {
          collegeStudentTKt: true,
          collegeStudentTktDis: 0.75,
          earlyBirdTkt: true,
          earlyBirdTktDis: 0.85,
        },
      };
    }
    return { status: 0, message: "OK (Mock)", data: [] };
  };
}

export function useTraApp() {
  function createClient(overrideDryRun?: boolean): TraClient {
    const dryRun = overrideDryRun ?? settings.dryRun;
    return new TraClient({
      baseUrl: settings.baseUrl,
      deviceId: settings.deviceId,
      lang: settings.lang,
      token: settings.token,
      recaptchaToken: settings.recaptchaToken,
      hashAlgo: settings.hashAlgo,
      dryRun,
      transport: settings.demoMock ? createMockTransport() : undefined,
    });
  }

  function swapStations() {
    const tmp = sharedQuery.fromStation;
    sharedQuery.fromStation = sharedQuery.toStation;
    sharedQuery.toStation = tmp;
  }

  async function ensureBookableDate(
    client: TraClient,
    targetDate: string,
  ): Promise<SaleDateCheckResult | null> {
    parseDateStr(targetDate);
    if (client.dryRun || settings.skipDateCheck) {
      return null;
    }
    const window = await client.getSaleWindow(false);
    latestSaleWindow.value = window;
    const result = evaluateSaleDate(targetDate, window);
    latestSaleCheck.value = result;
    if (!result.canPurchase) {
      throw new Error(`${result.reason}（若僅想強制查詢，可在右上角設定開啟「略過購票日期檢查」）`);
    }
    return result;
  }

  return {
    settings,
    sharedQuery,
    latestSaleWindow,
    latestSaleCheck,
    createClient,
    swapStations,
    ensureBookableDate,
  };
}
