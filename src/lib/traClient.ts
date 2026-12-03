import { computeCode, type HashAlgo } from "@/lib/crypto";

export const DIRECT_BASE_URL = "https://www.trc.com.tw/tra-tip-web/ptr";
export const PROXY_BASE_URL = "/api/tra";
export const APP_VERSION = "2.2.6-756";

export type TransportFn = (
  url: string,
  headers: Record<string, string>,
  body: string,
) => Promise<Record<string, unknown>>;

export class TraApiError extends Error {
  status: number | null;
  payload: unknown;

  constructor(message: string, status: number | null = null, payload: unknown = null) {
    super(message);
    this.name = "TraApiError";
    this.status = status;
    this.payload = payload;
  }
}

export interface SaleWindow {
  today: string;
  minDays: number;
  maxDays: number;
  minDate: string;
  maxDate: string;
  nonReservedDates: string[];
  scheduleMaxDays: number | null;
  scheduleMaxDate: string | null;
  fitPresaleRange: { startDay?: number; endDay?: number } | null;
  nonRsvFitPresaleRange: { startDay?: number; endDay?: number } | null;
  lastBookingTime: number | null;
  appLastBookingTime: number | null;
}

export interface SaleDateCheckResult {
  targetDate: string;
  canPurchase: boolean;
  reason: string;
  openSaleDate: string | null;
  window: SaleWindow;
}

export interface DryRunEnvelope {
  dry_run: true;
  method: "POST";
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function taipeiParts(now = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(now)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

// TRA `pts131/qryseat/*` only returns up to 8 hours per request.
export const MAX_QRYSEAT_WINDOW_MINUTES = 479;

function parseClockMinutes(timeStr: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(timeStr.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

function formatClockMinutes(totalMin: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(totalMin)));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

/** Split `[startTime, endTime]` into contiguous chunks of at most ~8 hours. */
export function splitTimeRangeIntoChunks(
  startTime = "00:00",
  endTime = "23:59",
  maxWindowMinutes = MAX_QRYSEAT_WINDOW_MINUTES,
): Array<{ startTime: string; endTime: string }> {
  const startMin = parseClockMinutes(startTime);
  const endMin = parseClockMinutes(endTime);
  if (startMin === null || endMin === null || endMin < startMin) {
    return [{ startTime, endTime }];
  }
  const span = Math.max(1, Math.floor(maxWindowMinutes));
  const chunks: Array<{ startTime: string; endTime: string }> = [];
  let cursor = startMin;
  while (cursor <= endMin) {
    const chunkEnd = Math.min(endMin, cursor + span);
    chunks.push({
      startTime: formatClockMinutes(cursor),
      endTime: formatClockMinutes(chunkEnd),
    });
    if (chunkEnd >= endMin) break;
    cursor = chunkEnd + 1;
  }
  return chunks;
}

/** Merge seat rows across time chunks, deduplicate trains, and enforce `[startTime, endTime]`. */
export function filterAndMergeSeatRows(
  rowLists: unknown[],
  targetDate: string,
  startTime = "00:00",
  endTime = "23:59",
  enforceTimeWindow = true,
): Record<string, unknown>[] {
  const startMin = parseClockMinutes(startTime);
  const endMin = parseClockMinutes(endTime);
  const seen = new Map<string, Record<string, unknown>>();

  for (const list of rowLists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const rowStart = String(row.startTime ?? "").trim();

      if (enforceTimeWindow && startMin !== null && endMin !== null && endMin >= startMin && rowStart) {
        const fullMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/.exec(rowStart);
        const clockOnly = fullMatch ? fullMatch[2] : rowStart;
        const rowDate = fullMatch ? fullMatch[1] : "";
        const rowMin = parseClockMinutes(clockOnly);
        if (rowMin !== null && (!rowDate || rowDate === targetDate)) {
          if (rowMin < startMin || rowMin > endMin) {
            continue;
          }
        }
      }

      const key = `${String(row.trainNo ?? "").trim()}|${rowStart}|${String(row.arriveTime ?? "").trim()}`;
      if (!seen.has(key)) {
        seen.set(key, row);
      }
    }
  }

  return Array.from(seen.values()).sort((a, b) =>
    String(a.startTime ?? "").localeCompare(String(b.startTime ?? "")),
  );
}

export function formatTaipeiTimestamp(now = new Date()): string {
  const p = taipeiParts(now);
  return `${p.year}${pad2(p.month)}${pad2(p.day)}${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

export function todayTaipeiDate(now = new Date()): string {
  const p = taipeiParts(now);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function parseDateStr(dateStr: string): Date {
  const raw = dateStr.trim().split(" ", 1)[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) {
    throw new Error(`日期格式錯誤 '${dateStr}'，請使用 YYYY-MM-DD`);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = new Date(Date.UTC(y, mo - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() !== mo - 1 ||
    utc.getUTCDate() !== d
  ) {
    throw new Error(`無效日期 '${dateStr}'`);
  }
  return utc;
}

export function formatUtcDate(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function addDaysUtc(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

export function discountRatio(rate: number | null | undefined): number | null {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return null;
  const val = Number(rate);
  if (val <= 0) return null;
  if (val <= 1.0) return val;
  if (val <= 10.0) return val / 10.0;
  if (val <= 100.0) return val / 100.0;
  return null;
}

export function formatDiscountZh(rate: number | null | undefined): string {
  const ratio = discountRatio(rate);
  if (ratio === null) return "";
  if (Math.abs(ratio - 1.0) < 1e-6) return "原價";
  const pct = Math.round(ratio * 1000000) / 10000;
  const rounded = Math.round(pct);
  if (Math.abs(pct - rounded) < 1e-6) {
    return rounded % 10 === 0 ? `${Math.trunc(rounded / 10)}折` : `${rounded}折`;
  }
  return `${(ratio * 10).toFixed(2).replace(/\.?0+$/, "")}折`;
}

export function estimateDiscountedPrice(
  adultPrice: number | null | undefined,
  rate: number | null | undefined,
): number | null {
  const ratio = discountRatio(rate);
  if (
    ratio === null ||
    adultPrice === null ||
    adultPrice === undefined ||
    adultPrice <= 0 ||
    ratio >= 1.0
  ) {
    return null;
  }
  return Math.round(adultPrice * ratio);
}

function firstInt(values: unknown, fallback: number): number {
  if (Array.isArray(values) && values.length > 0) {
    const parsed = Number(values[0]);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
  }
  return fallback;
}

export function extractSaleWindow(
  commonsResp: Record<string, unknown>,
  defParamResp?: Record<string, unknown> | null,
  now = new Date(),
): SaleWindow {
  const todayStr = todayTaipeiDate(now);
  const todayUtc = parseDateStr(todayStr);

  const cdata = (commonsResp?.data ?? {}) as Record<string, unknown>;
  const minDays = firstInt(cdata.bookTktMinDays, 0);
  const maxDays = firstInt(cdata.bookTktMaxDays, 28);
  const minDate = formatUtcDate(addDaysUtc(todayUtc, minDays));
  const maxDate = formatUtcDate(addDaysUtc(todayUtc, maxDays));
  const nonReservedDates = Array.isArray(cdata.nonReservedSeatDates)
    ? cdata.nonReservedSeatDates.map(String)
    : [];

  const ddata = ((defParamResp?.data ?? {}) as Record<string, unknown>) || {};
  const schedRaw = ddata.MAX_TIME_SCHEDULE_DATE_LIMIT;
  const scheduleMaxDays =
    schedRaw !== null && schedRaw !== undefined && Number.isFinite(Number(schedRaw))
      ? Math.trunc(Number(schedRaw))
      : null;
  const scheduleMaxDate =
    scheduleMaxDays !== null ? formatUtcDate(addDaysUtc(todayUtc, scheduleMaxDays)) : null;

  const lastBookingRaw = ddata.LAST_BOOKING_TIME;
  const appLastBookingRaw = ddata.APP_LAST_BOOKING_TIME;

  return {
    today: todayStr,
    minDays,
    maxDays,
    minDate,
    maxDate,
    nonReservedDates,
    scheduleMaxDays,
    scheduleMaxDate,
    fitPresaleRange:
      ddata.FIT_PRESALE_RANGE && typeof ddata.FIT_PRESALE_RANGE === "object"
        ? (ddata.FIT_PRESALE_RANGE as { startDay?: number; endDay?: number })
        : null,
    nonRsvFitPresaleRange:
      ddata.NON_RSV_FIT_PRESALE_RANGE && typeof ddata.NON_RSV_FIT_PRESALE_RANGE === "object"
        ? (ddata.NON_RSV_FIT_PRESALE_RANGE as { startDay?: number; endDay?: number })
        : null,
    lastBookingTime:
      lastBookingRaw !== null && lastBookingRaw !== undefined ? Number(lastBookingRaw) : null,
    appLastBookingTime:
      appLastBookingRaw !== null && appLastBookingRaw !== undefined
        ? Number(appLastBookingRaw)
        : null,
  };
}

export function evaluateSaleDate(targetDate: string, window: SaleWindow): SaleDateCheckResult {
  const targetD = parseDateStr(targetDate);
  const minD = parseDateStr(window.minDate);
  const maxD = parseDateStr(window.maxDate);
  const targetNorm = formatUtcDate(targetD);

  if (targetD.getTime() < minD.getTime()) {
    return {
      targetDate: targetNorm,
      canPurchase: false,
      reason: `日期 ${targetNorm} 早於目前最早可購買日 ${window.minDate}（已過期或不可購買）`,
      openSaleDate: null,
      window,
    };
  }
  if (targetD.getTime() > maxD.getTime()) {
    const openStr = formatUtcDate(addDaysUtc(targetD, -window.maxDays));
    return {
      targetDate: targetNorm,
      canPurchase: false,
      reason: `日期 ${targetNorm} 尚未開放購買（目前可購票區間：${window.minDate} ～ ${window.maxDate}，預計 ${openStr} 起開放）`,
      openSaleDate: openStr,
      window,
    };
  }
  return {
    targetDate: targetNorm,
    canPurchase: true,
    reason: `日期 ${targetNorm} 已開放購買（可購票區間：${window.minDate} ～ ${window.maxDate}）`,
    openSaleDate: null,
    window,
  };
}

function randomUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000000";
}

export async function buildHeaders(options: {
  timeStr?: string;
  deviceId?: string;
  lang?: "zh-TW" | "en-US";
  token?: string;
  recaptchaToken?: string;
  model?: string;
  hashAlgo?: HashAlgo | string;
} = {}): Promise<Record<string, string>> {
  const ts = options.timeStr || formatTaipeiTimestamp();
  const code = await computeCode(ts, options.hashAlgo || "sha256");
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=UTF-8",
    Accept: "application/json",
    time: ts,
    code,
    deviceId: options.deviceId || randomUuid(),
    lang: (options.lang ?? "zh-TW").startsWith("zh") ? "zh-TW" : "en-US",
    recaptchaToken: options.recaptchaToken ?? "",
    version: APP_VERSION,
    model: options.model ?? "Google_Pixel 8",
  };
  if (options.token) {
    headers.token = options.token;
  }
  return headers;
}

export async function defaultFetchTransport(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<Record<string, unknown>> {
  let resp: Response;
  try {
    resp = await fetch(url, { method: "POST", headers, body });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new TraApiError(`網路連線失敗 (${url}): ${reason}`);
  }
  const raw = await resp.text();
  if (!resp.ok) {
    throw new TraApiError(`HTTP ${resp.status} 錯誤 (${url}): ${raw.slice(0, 300)}`, resp.status, raw);
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new TraApiError(`回應非合法 JSON (${url}): ${raw.slice(0, 200)}`, null, raw);
  }
  if (parsed && typeof parsed === "object" && parsed.status !== undefined && parsed.status !== null && parsed.status !== 0) {
    throw new TraApiError(
      `API 錯誤 status=${String(parsed.status)}: ${String(parsed.message ?? "")}`,
      Number(parsed.status),
      parsed,
    );
  }
  return parsed;
}

export interface TraClientConfig {
  baseUrl?: string;
  deviceId?: string;
  lang?: "zh-TW" | "en-US";
  token?: string;
  recaptchaToken?: string;
  model?: string;
  hashAlgo?: HashAlgo;
  dryRun?: boolean;
  transport?: TransportFn;
}

export interface TimetableParams {
  startStation: string;
  endStation: string;
  date: string;
  startTime?: string;
  endTime?: string;
  dateType?: number;
  trainType?: number;
  strategy?: "DIRECT_ONLY" | "ALL" | "TRANSFER_ONLY";
  realTime?: boolean;
}

export interface SeatsParams {
  startStation: string;
  endStation: string;
  date: string;
  startTime?: string;
  endTime?: string;
  trainNos?: string[];
  ticketCount?: number;
  bicycleCount?: number;
  parentChildCount?: number;
  wheelchairCount?: number;
  trainType?: "NORMAL" | "BUSINESS_CAR" | "BICYCLE_TRAIN";
  favSeat?: "NONE" | "TABLE" | "AISLE" | "WINDOW";
  trnClassCodes?: string[];
  nonReservedSeat?: boolean;
  chgSeat?: boolean;
  orderEarlyBird?: boolean;
  queryByStartTime?: boolean;
  customerId?: string;
  custIdType?: string;
  pageIndex?: number;
}

export interface DiscountParams {
  trainNo: string;
  date: string;
  startStation: string;
  endStation: string;
  mile?: number;
  seatKindCode?: number;
}

export class TraClient {
  baseUrl: string;
  deviceId: string;
  lang: "zh-TW" | "en-US";
  token: string;
  recaptchaToken: string;
  model: string;
  hashAlgo: HashAlgo;
  dryRun: boolean;
  transport?: TransportFn;

  constructor(config: TraClientConfig = {}) {
    this.baseUrl = config.baseUrl ?? PROXY_BASE_URL;
    this.deviceId = config.deviceId || randomUuid();
    this.lang = config.lang ?? "zh-TW";
    this.token = config.token ?? "";
    this.recaptchaToken = config.recaptchaToken ?? "";
    this.model = config.model ?? "Google_Pixel 8";
    this.hashAlgo = config.hashAlgo ?? "sha256";
    this.dryRun = config.dryRun ?? false;
    this.transport = config.transport;
  }

  async post(path: string, payload: unknown): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
    const headers = await buildHeaders({
      deviceId: this.deviceId,
      lang: this.lang,
      token: this.token,
      recaptchaToken: this.recaptchaToken,
      model: this.model,
      hashAlgo: this.hashAlgo,
    });
    if (this.dryRun) {
      return {
        dry_run: true,
        method: "POST",
        url,
        headers,
        body: payload,
      };
    }
    const body = JSON.stringify(payload);
    const fn = this.transport ?? defaultFetchTransport;
    return fn(url, headers, body);
  }

  allStations(): Promise<Record<string, unknown>> {
    return this.post("allStation", {});
  }

  commons(version = "2"): Promise<Record<string, unknown>> {
    return this.post("commons", { version });
  }

  defParam(): Promise<Record<string, unknown>> {
    return this.post("defParam", {});
  }

  async getSaleWindow(includeDefParam = true, now = new Date()): Promise<SaleWindow> {
    const commonsResp = await this.commons();
    const defParamResp = includeDefParam ? await this.defParam() : null;
    return extractSaleWindow(commonsResp, defParamResp, now);
  }

  async checkSaleDate(dateStr: string, now = new Date()): Promise<SaleDateCheckResult> {
    const window = await this.getSaleWindow(false, now);
    return evaluateSaleDate(dateStr, window);
  }

  queryTimetable(params: TimetableParams): Promise<Record<string, unknown>> {
    const strategy = params.strategy ?? "DIRECT_ONLY";
    const startTime = params.startTime ?? "00:00";
    const endTime = params.endTime ?? "23:59";
    const payload = {
      tripStartStaCode: params.startStation,
      tripEndStaCode: params.endStation,
      trnDate: `${params.date} 00:00:00`,
      trnDateValue: `${params.date}T00:00:00.000Z`,
      trnDateType: params.dateType ?? 0,
      queryType: "1",
      trainType: params.trainType ?? 1,
      qryStrategy: strategy,
      tripStartTimeBegin: `${params.date} ${startTime}:00`,
      tripStartTimeEnd: `${params.date} ${endTime}:59`,
      tripEndTimeBegin: `${params.date} ${startTime}:00`,
      tripEndTimeEnd: `${params.date} ${endTime}:59`,
      isQryTrnRealTimeInfo: params.realTime ?? true ? "Y" : "N",
      transWaitTimeMinByMinute: "1",
      transWaitTimeMaxByMinute: "50",
      transferSta: "",
      trnDiscountFilters: [],
    };
    return this.post("pts133/queryByNomalNew", payload);
  }

  queryByTrainNo(date: string, trainNos: string[]): Promise<Record<string, unknown>> {
    const trnDate = date.includes(" ") ? date : `${date} 00:00:00`;
    return this.post("pts134/queryByTrainNo", {
      trnDate,
      trainNoList: trainNos,
    });
  }

  async querySeats(params: SeatsParams): Promise<Record<string, unknown>> {
    const trainNos = params.trainNos?.filter(Boolean) ?? [];
    const useTrainNo = trainNos.length > 0;
    const startTime = params.startTime ?? "00:00";
    const endTime = params.endTime ?? "23:59";
    const queryByStartTime = params.queryByStartTime ?? true;
    const endpoint = useTrainNo ? "pts131/qryseat/trnno" : "pts131/qryseat/time";
    const chunks = splitTimeRangeIntoChunks(startTime, endTime);

    const buildItem = (chunkStart: string, chunkEnd: string): Record<string, unknown> => {
      const item: Record<string, unknown> = {
        packages: "",
        queryType: useTrainNo ? "trainNo" : "trnClass",
        tktNorOrderCnt: params.ticketCount ?? 1,
        bicycleCnt: params.bicycleCount ?? 0,
        parentChildCnt: params.parentChildCount ?? 0,
        wheelChairCnt: params.wheelchairCount ?? 0,
        isChgSeat: params.chgSeat ?? false,
        favSeat: params.favSeat ?? "NONE",
        custIdType: params.custIdType ?? "PERSON_ID",
        customerId: params.customerId ?? "",
        trnClassCodes: params.trnClassCodes ?? [],
        queryByStartTime,
        orderEarlyBirdTrn: params.orderEarlyBird ?? false,
        trainType: params.trainType ?? "NORMAL",
        scheduleNo: 1,
        startStaCode: params.startStation,
        endStaCode: params.endStation,
        startDateTime: `${params.date} ${chunkStart}:00`,
        endDateTime: `${params.date} ${chunkEnd}:59`,
        nonReservedSeat: params.nonReservedSeat ?? false,
        trnDirection: "",
        pageIndex: params.pageIndex ?? 0,
      };
      if (useTrainNo) {
        item.staStartDate = `${params.date} ${chunkStart}:00`;
        item.trainNos = trainNos;
      }
      return item;
    };

    if (this.dryRun) {
      const firstResp = await this.post(endpoint, [buildItem(chunks[0].startTime, chunks[0].endTime)]);
      return chunks.length > 1 ? { ...firstResp, chunks } : firstResp;
    }

    if (chunks.length === 1) {
      const resp = await this.post(endpoint, [buildItem(chunks[0].startTime, chunks[0].endTime)]);
      return {
        ...resp,
        data: filterAndMergeSeatRows([resp.data], params.date, startTime, endTime, queryByStartTime),
      };
    }

    const rowLists: unknown[] = [];
    const chunkSummaries: Array<{
      startTime: string;
      endTime: string;
      ok: boolean;
      count: number;
      error?: string;
    }> = [];
    let successCount = 0;
    let firstError: unknown = null;
    let lastStatus: unknown = 0;
    let lastMessage: unknown = "OK";

    for (const chunk of chunks) {
      try {
        const resp = await this.post(endpoint, [buildItem(chunk.startTime, chunk.endTime)]);
        successCount += 1;
        lastStatus = resp.status ?? 0;
        lastMessage = resp.message ?? "OK";
        const rows = Array.isArray(resp.data) ? resp.data : [];
        rowLists.push(rows);
        chunkSummaries.push({
          startTime: chunk.startTime,
          endTime: chunk.endTime,
          ok: true,
          count: rows.length,
        });
      } catch (err) {
        if (firstError === null) firstError = err;
        chunkSummaries.push({
          startTime: chunk.startTime,
          endTime: chunk.endTime,
          ok: false,
          count: 0,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (successCount === 0 && firstError !== null) {
      throw firstError;
    }

    return {
      status: lastStatus,
      message: lastMessage,
      data: filterAndMergeSeatRows(rowLists, params.date, startTime, endTime, queryByStartTime),
      chunks: chunkSummaries,
    };
  }

  queryDiscountInfo(params: DiscountParams): Promise<Record<string, unknown>> {
    const trnDate = params.date.includes(" ") ? params.date : `${params.date} 00:00:00`;
    return this.post("queryDiscountInfo", {
      trnNo: params.trainNo,
      trnDate,
      mile: params.mile ?? 400,
      startStaCode: params.startStation,
      endStaCode: params.endStation,
      seatKindCode: params.seatKindCode ?? 0,
    });
  }
}
