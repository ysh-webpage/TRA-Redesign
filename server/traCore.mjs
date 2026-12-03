import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATIONS_PATH = path.resolve(__dirname, "../src/data/stations.json");

export const TRA_BASE_URL = "https://www.trc.com.tw/tra-tip-web/ptr";
export const APP_VERSION = "2.2.6-756";
export const CODE_SALT = "eeit8910venom";
export const SUPPORTED_HASH_ALGOS = ["sha256", "md5", "sha1", "sha512"];
export const PRE_DEPARTURE_REMOVE_MS = 3 * 60 * 1000;
export const MAX_QRYSEAT_WINDOW_MINUTES = 479;

function parseClockMinutes(timeStr) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(timeStr || "").trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

function formatClockMinutes(totalMin) {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.floor(totalMin)));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

export function splitTimeRangeIntoChunks(
  startTime = "00:00",
  endTime = "23:59",
  maxWindowMinutes = MAX_QRYSEAT_WINDOW_MINUTES,
) {
  const startMin = parseClockMinutes(startTime);
  const endMin = parseClockMinutes(endTime);
  if (startMin === null || endMin === null || endMin < startMin) {
    return [{ startTime, endTime }];
  }
  const span = Math.max(1, Math.floor(maxWindowMinutes));
  const chunks = [];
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

export function filterAndMergeSeatRows(
  rowLists,
  targetDate,
  startTime = "00:00",
  endTime = "23:59",
  enforceTimeWindow = true,
) {
  const startMin = parseClockMinutes(startTime);
  const endMin = parseClockMinutes(endTime);
  const seen = new Map();

  for (const list of rowLists) {
    if (!Array.isArray(list)) continue;
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const rowStart = String(row.startTime ?? "").trim();
      if (enforceTimeWindow && startMin !== null && endMin !== null && endMin >= startMin && rowStart) {
        const fullMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2})/.exec(rowStart);
        const clockOnly = fullMatch ? fullMatch[2] : rowStart;
        const rowDate = fullMatch ? fullMatch[1] : "";
        const rowMin = parseClockMinutes(clockOnly);
        if (rowMin !== null && (!rowDate || rowDate === targetDate)) {
          if (rowMin < startMin || rowMin > endMin) continue;
        }
      }
      const key = `${String(row.trainNo ?? "").trim()}|${rowStart}|${String(row.arriveTime ?? "").trim()}`;
      if (!seen.has(key)) seen.set(key, row);
    }
  }

  return Array.from(seen.values()).sort((a, b) =>
    String(a.startTime ?? "").localeCompare(String(b.startTime ?? "")),
  );
}

export function parseTaipeiDateTimeMs(dateStr, timeStr = "23:59") {
  const d = parseDateStr(String(dateStr));
  const datePart = formatUtcDate(d);
  const rawTime = String(timeStr || "23:59").trim();
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(rawTime);
  const hh = m ? pad2(Math.min(23, Math.max(0, Number(m[1])))) : "23";
  const mm = m ? pad2(Math.min(59, Math.max(0, Number(m[2])))) : "59";
  const ss = m && m[3] ? pad2(Math.min(59, Math.max(0, Number(m[3])))) : "00";
  return Date.parse(`${datePart}T${hh}:${mm}:${ss}+08:00`);
}

export function parseTrainStartTimeMs(rawStartTime, fallbackDate) {
  const s = String(rawStartTime || "").trim();
  if (!s) return null;
  const full = /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}:\d{2}(?::\d{2})?)/.exec(s);
  if (full) {
    return parseTaipeiDateTimeMs(full[1], full[2]);
  }
  const timeOnly = /^(\d{1,2}:\d{2}(?::\d{2})?)$/.exec(s);
  if (timeOnly && fallbackDate) {
    return parseTaipeiDateTimeMs(fallbackDate, timeOnly[1]);
  }
  return null;
}

export function extractLatestDepartureMsFromQrySeat(rows, targetTrainNos, fallbackDate) {
  if (!Array.isArray(rows) || !Array.isArray(targetTrainNos) || targetTrainNos.length === 0) {
    return null;
  }
  const targetSet = new Set(targetTrainNos.map((s) => String(s).trim()).filter(Boolean));
  if (targetSet.size === 0) return null;
  let maxMs = null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const trn = String(row.trainNo ?? "").trim();
    if (!targetSet.has(trn)) continue;
    const ms = parseTrainStartTimeMs(row.startTime, fallbackDate);
    if (ms !== null && Number.isFinite(ms) && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export function extractLatestDepartureMsFromTimetable(rows, targetTrainNos, fallbackDate) {
  if (!Array.isArray(rows) || !Array.isArray(targetTrainNos) || targetTrainNos.length === 0) {
    return null;
  }
  const targetSet = new Set(targetTrainNos.map((s) => String(s).trim()).filter(Boolean));
  if (targetSet.size === 0) return null;
  let maxMs = null;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const ptrs = Array.isArray(row.ptrTrainResults) ? row.ptrTrainResults : [];
    const trn = String(ptrs[0]?.trainNo ?? row.trainNo ?? "").trim();
    if (!targetSet.has(trn)) continue;
    const ms = parseTrainStartTimeMs(row.tripStartDepTime ?? row.startTime, fallbackDate);
    if (ms !== null && Number.isFinite(ms) && (maxMs === null || ms > maxMs)) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export function resolveTaskDeadlineMs(task) {
  if (
    typeof task?.resolvedDepartureAtMs === "number" &&
    Number.isFinite(task.resolvedDepartureAtMs)
  ) {
    return task.resolvedDepartureAtMs;
  }
  return parseTaipeiDateTimeMs(task.date, task.endTime || "23:59");
}

export function evaluatePreDepartureRemoval(
  task,
  now = new Date(),
  leadMs = PRE_DEPARTURE_REMOVE_MS,
) {
  const departureMs = resolveTaskDeadlineMs(task);
  const cutoffMs = departureMs - leadMs;
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  return {
    expired: Number.isFinite(cutoffMs) && nowMs >= cutoffMs,
    departureMs,
    cutoffMs,
  };
}

const stationsList = JSON.parse(fs.readFileSync(STATIONS_PATH, "utf8"));
const STATION_BY_CODE = new Map(stationsList.map((s) => [s.code, s]));

export function getStationName(code) {
  return STATION_BY_CODE.get(code)?.name_zh ?? code;
}

export function pad2(n) {
  return String(n).padStart(2, "0");
}

function taipeiParts(now = new Date()) {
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
  const map = {};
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

export function formatTaipeiTimestamp(now = new Date()) {
  const p = taipeiParts(now);
  return `${p.year}${pad2(p.month)}${pad2(p.day)}${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

export function todayTaipeiDate(now = new Date()) {
  const p = taipeiParts(now);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function parseDateStr(dateStr) {
  const raw = String(dateStr ?? "").trim().split(" ", 1)[0];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) {
    throw new Error(`日期格式錯誤 '${dateStr}'，請使用 YYYY-MM-DD`);
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const utc = new Date(Date.UTC(y, mo - 1, d));
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== mo - 1 || utc.getUTCDate() !== d) {
    throw new Error(`無效日期 '${dateStr}'`);
  }
  return utc;
}

export function formatUtcDate(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function addDaysUtc(d, days) {
  return new Date(d.getTime() + days * 86_400_000);
}

export function computeCode(timeStr, hashAlgo = "sha256") {
  const algo = String(hashAlgo || "sha256").toLowerCase();
  if (!SUPPORTED_HASH_ALGOS.includes(algo)) {
    throw new Error(`不支援的雜湊演算法 '${hashAlgo}'`);
  }
  return crypto.createHash(algo).update(`${CODE_SALT}${timeStr}`, "utf8").digest("hex").toLowerCase();
}

export function buildHeaders(options = {}) {
  const ts = options.timeStr || formatTaipeiTimestamp();
  const algo = options.hashAlgo || "sha256";
  const headers = {
    "Content-Type": "application/json; charset=UTF-8",
    Accept: "application/json",
    time: ts,
    code: computeCode(ts, algo),
    deviceId: options.deviceId || crypto.randomUUID(),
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

export function discountRatio(rate) {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return null;
  const val = Number(rate);
  if (val <= 0) return null;
  if (val <= 1.0) return val;
  if (val <= 10.0) return val / 10.0;
  if (val <= 100.0) return val / 100.0;
  return null;
}

export function formatDiscountZh(rate) {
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

export function estimateDiscountedPrice(adultPrice, rate) {
  const ratio = discountRatio(rate);
  if (ratio === null || adultPrice === null || adultPrice === undefined || adultPrice <= 0 || ratio >= 1.0) {
    return null;
  }
  return Math.round(adultPrice * ratio);
}

export function extractSaleWindow(commonsResp, now = new Date()) {
  const todayStr = todayTaipeiDate(now);
  const todayUtc = parseDateStr(todayStr);
  const cdata = commonsResp?.data ?? {};
  const minArr = Array.isArray(cdata.bookTktMinDays) ? cdata.bookTktMinDays : [];
  const maxArr = Array.isArray(cdata.bookTktMaxDays) ? cdata.bookTktMaxDays : [];
  const minDays = minArr.length && Number.isFinite(Number(minArr[0])) ? Math.trunc(Number(minArr[0])) : 0;
  const maxDays = maxArr.length && Number.isFinite(Number(maxArr[0])) ? Math.trunc(Number(maxArr[0])) : 28;
  return {
    today: todayStr,
    minDays,
    maxDays,
    minDate: formatUtcDate(addDaysUtc(todayUtc, minDays)),
    maxDate: formatUtcDate(addDaysUtc(todayUtc, maxDays)),
    nonReservedDates: Array.isArray(cdata.nonReservedSeatDates) ? cdata.nonReservedSeatDates.map(String) : [],
  };
}

export function evaluateSaleDate(targetDate, window) {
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

export function findAvailableTrains(seatsResp, options = {}) {
  const rows = seatsResp?.data;
  if (!Array.isArray(rows)) return [];
  const targetSet = new Set((options.trainNos ?? []).map((s) => String(s).trim()).filter(Boolean));
  const allowStand = Boolean(options.allowStand);
  const requireCollege = Boolean(options.requireCollegeStudent);

  const matched = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const trainNo = String(item.trainNo ?? "").trim();
    if (targetSet.size > 0 && !targetSet.has(trainNo)) continue;
    const isHaveSeat = Boolean(item.isHaveSeat);
    const hasStand = Boolean(item.hasStand);
    if (!(isHaveSeat || (allowStand && hasStand))) continue;
    const collegeOk = Boolean(item.collegeStudentTKt);
    if (requireCollege && !collegeOk) continue;

    const price = typeof item.adultTktPrice === "number" ? item.adultTktPrice : null;
    const discountTags = [];
    const earlyRate = typeof item.earlyBirdTktDis === "number" ? item.earlyBirdTktDis : null;
    if (item.earlyBirdTkt || discountRatio(earlyRate) !== null) {
      const t = formatDiscountZh(earlyRate);
      const est = estimateDiscountedPrice(price, earlyRate);
      const fullText = `早鳥${t}${est !== null ? `(約${est}元)` : ""}`;
      discountTags.push({ type: "EARLY_BIRD", fullText, color: "warning", icon: "mdi-weather-sunset-up" });
    }
    const collegeRate = typeof item.collegeStudentTktDis === "number" ? item.collegeStudentTktDis : null;
    if (collegeOk || discountRatio(collegeRate) !== null) {
      const t = formatDiscountZh(collegeRate);
      const est = estimateDiscountedPrice(price, collegeRate);
      const fullText = `大學生${t}${est !== null ? `(約${est}元)` : ""}`;
      discountTags.push({ type: "COLLEGE_STUDENT", fullText, color: "info", icon: "mdi-school" });
    }

    matched.push({
      trainNo,
      startTime: String(item.startTime ?? ""),
      arriveTime: String(item.arriveTime ?? ""),
      adultTktPrice: price,
      halfTktPrice: typeof item.halfTktPrice === "number" ? item.halfTktPrice : null,
      isHaveSeat,
      hasStand,
      collegeStudentTKt: collegeOk,
      discountTags,
      discountSummary: discountTags.map((d) => d.fullText).join(", "),
    });
  }
  return matched;
}

export function buildMatchSignature(matched) {
  return matched.map((m) => `${m.trainNo}:${m.isHaveSeat ? "S" : "W"}`).sort().join(",");
}

export function formatFoundNotification(task, matched) {
  const fromName = getStationName(task.fromStation);
  const toName = getStationName(task.toStation);
  const title = `台鐵有票通知：${fromName} → ${toName} (${task.date})`;
  const lines = matched.slice(0, 4).map((m) => {
    const dep = m.startTime.length >= 16 ? m.startTime.slice(-5) : m.startTime;
    const kind = m.isHaveSeat ? "有對號座" : "可站票";
    const price = m.adultTktPrice !== null ? ` $${m.adultTktPrice}` : "";
    const disc = m.discountSummary ? ` [${m.discountSummary}]` : "";
    return `車次 ${m.trainNo} (${dep}) ${kind}${price}${disc}`;
  });
  if (matched.length > 4) {
    lines.push(`...另有 ${matched.length - 4} 班符合條件`);
  }
  return { title, body: lines.join("\n") };
}

export async function traPost(endpointPath, payload, config = {}) {
  const baseUrl = config.baseUrl || TRA_BASE_URL;
  const fetchImpl = config.fetchImpl || globalThis.fetch;

  if (config.demoMock) {
    return mockTraResponse(endpointPath, payload);
  }

  const url = `${baseUrl.replace(/\/+$/, "")}/${endpointPath.replace(/^\/+/, "")}`;
  const headers = buildHeaders({
    deviceId: config.deviceId,
    lang: config.lang,
    token: config.token,
    recaptchaToken: config.recaptchaToken,
    hashAlgo: config.hashAlgo,
  });

  const resp = await fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  const raw = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} 錯誤 (${endpointPath}): ${raw.slice(0, 300)}`);
  }
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === "object" && parsed.status !== undefined && parsed.status !== null && parsed.status !== 0) {
    throw new Error(`API 錯誤 status=${parsed.status}: ${parsed.message ?? ""}`);
  }
  return parsed;
}

export function mockTraResponse(endpointPath, payload) {
  if (endpointPath === "commons") {
    return {
      status: 0,
      message: "OK (Server Mock)",
      data: {
        bookTktMinDays: [0],
        bookTktMaxDays: [28],
        nonReservedSeatDates: [todayTaipeiDate()],
      },
    };
  }
  if (endpointPath.startsWith("pts131/qryseat/")) {
    const req = Array.isArray(payload) && payload[0] ? payload[0] : {};
    const datePart = String(req.startDateTime ?? todayTaipeiDate()).split(" ")[0];
    return {
      status: 0,
      message: "OK (Server Mock)",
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
      ],
    };
  }
  return { status: 0, message: "OK (Server Mock)", data: [] };
}

export async function executeServerWatchCheck(task, config = {}, now = new Date()) {
  parseDateStr(task.date);
  const trainNos = Array.isArray(task.trainNos) ? task.trainNos.map(String).filter(Boolean) : [];
  let resolvedDepartureAtMs =
    typeof task.resolvedDepartureAtMs === "number" && Number.isFinite(task.resolvedDepartureAtMs)
      ? task.resolvedDepartureAtMs
      : null;

  if (
    trainNos.length > 0 &&
    resolvedDepartureAtMs === null &&
    task.date === todayTaipeiDate(now) &&
    !config.skipTimetableLookup
  ) {
    try {
      const timetableResp = await traPost(
        "pts133/queryByNomalNew",
        {
          tripStartStaCode: task.fromStation,
          tripEndStaCode: task.toStation,
          trnDate: `${task.date} 00:00:00`,
          queryType: "1",
          trainType: 1,
          qryStrategy: "DIRECT_ONLY",
          tripStartTimeBegin: `${task.date} 00:00:00`,
          tripStartTimeEnd: `${task.date} 23:59:59`,
          tripEndTimeBegin: `${task.date} 00:00:00`,
          tripEndTimeEnd: `${task.date} 23:59:59`,
          isQryTrnRealTimeInfo: "Y",
          transWaitTimeMinByMinute: "1",
          transWaitTimeMaxByMinute: "50",
          transferSta: "",
          trnDiscountFilters: [],
        },
        config,
      );
      const foundDepMs = extractLatestDepartureMsFromTimetable(
        timetableResp?.data,
        trainNos,
        task.date,
      );
      if (foundDepMs !== null) {
        resolvedDepartureAtMs = foundDepMs;
        task.resolvedDepartureAtMs = foundDepMs;
      }
    } catch {
      // Non-fatal: continue with seat query and fallback endTime deadline
    }
  }

  const preCheck = evaluatePreDepartureRemoval(
    { ...task, resolvedDepartureAtMs },
    now,
  );
  if (preCheck.expired) {
    return {
      outcome: "expired",
      matched: [],
      signature: "",
      shouldNotify: false,
      saleCheck: null,
      resolvedDepartureAtMs,
      departureMs: preCheck.departureMs,
      message: "距離發車已不足 3 分鐘，已自動移除此盯票任務",
    };
  }

  let saleCheck = null;

  if (!config.skipDateCheck) {
    const commonsResp = await traPost("commons", { version: "2" }, config);
    const window = extractSaleWindow(commonsResp, now);
    saleCheck = evaluateSaleDate(task.date, window);
    if (!saleCheck.canPurchase) {
      if (task.waitUntilOnSale && saleCheck.openSaleDate) {
        return {
          outcome: "waiting_sale",
          matched: [],
          signature: "",
          shouldNotify: false,
          saleCheck,
          resolvedDepartureAtMs,
          message: `待命中（尚未開賣，預計 ${saleCheck.openSaleDate} 開放）`,
        };
      }
      return {
        outcome: "blocked_date",
        matched: [],
        signature: "",
        shouldNotify: false,
        saleCheck,
        resolvedDepartureAtMs,
        message: saleCheck.reason,
      };
    }
  }

  const useTrainNo = trainNos.length > 0;
  const startTime = task.startTime || "00:00";
  const endTime = task.endTime || "23:59";
  const endpoint = useTrainNo ? "pts131/qryseat/trnno" : "pts131/qryseat/time";
  const chunks = splitTimeRangeIntoChunks(startTime, endTime);

  const buildItem = (chunkStart, chunkEnd) => {
    const item = {
      packages: "",
      queryType: useTrainNo ? "trainNo" : "trnClass",
      tktNorOrderCnt: task.ticketCount ?? 1,
      bicycleCnt: task.bicycleCount ?? 0,
      parentChildCnt: 0,
      wheelChairCnt: 0,
      isChgSeat: false,
      favSeat: task.favSeat || "NONE",
      custIdType: "PERSON_ID",
      customerId: "",
      trnClassCodes: [],
      queryByStartTime: true,
      orderEarlyBirdTrn: false,
      trainType: task.trainType || "NORMAL",
      scheduleNo: 1,
      startStaCode: task.fromStation,
      endStaCode: task.toStation,
      startDateTime: `${task.date} ${chunkStart}:00`,
      endDateTime: `${task.date} ${chunkEnd}:59`,
      nonReservedSeat: false,
      trnDirection: "",
      pageIndex: 0,
    };
    if (useTrainNo) {
      item.staStartDate = `${task.date} ${chunkStart}:00`;
      item.trainNos = trainNos;
    }
    return item;
  };

  let rawResp;
  if (chunks.length === 1) {
    const single = await traPost(endpoint, [buildItem(chunks[0].startTime, chunks[0].endTime)], config);
    rawResp = {
      ...single,
      data: filterAndMergeSeatRows([single?.data], task.date, startTime, endTime, true),
    };
  } else {
    const rowLists = [];
    let successCount = 0;
    let firstErr = null;
    for (const chunk of chunks) {
      try {
        const resp = await traPost(endpoint, [buildItem(chunk.startTime, chunk.endTime)], config);
        successCount += 1;
        rowLists.push(resp?.data);
      } catch (err) {
        if (firstErr === null) firstErr = err;
      }
    }
    if (successCount === 0 && firstErr !== null) {
      throw firstErr;
    }
    rawResp = {
      status: 0,
      message: "OK",
      data: filterAndMergeSeatRows(rowLists, task.date, startTime, endTime, true),
    };
  }

  if (useTrainNo && resolvedDepartureAtMs === null) {
    const depMs = extractLatestDepartureMsFromQrySeat(rawResp?.data, trainNos, task.date);
    if (depMs !== null) {
      resolvedDepartureAtMs = depMs;
      task.resolvedDepartureAtMs = depMs;
      const postCheck = evaluatePreDepartureRemoval({ ...task, resolvedDepartureAtMs }, now);
      if (postCheck.expired) {
        return {
          outcome: "expired",
          matched: [],
          signature: "",
          shouldNotify: false,
          saleCheck,
          resolvedDepartureAtMs,
          departureMs: postCheck.departureMs,
          message: "距離發車已不足 3 分鐘，已自動移除此盯票任務",
        };
      }
    }
  }

  const matched = findAvailableTrains(rawResp, {
    trainNos,
    allowStand: task.allowStand,
    requireCollegeStudent: task.requireCollegeStudent,
  });
  const signature = buildMatchSignature(matched);

  if (matched.length === 0) {
    return {
      outcome: "empty",
      matched: [],
      signature: "",
      shouldNotify: false,
      saleCheck,
      resolvedDepartureAtMs,
      message: "目前尚無符合條件之餘票，後台繼續監控中",
    };
  }

  const shouldNotify = signature !== (task.notifiedSignature ?? "");
  return {
    outcome: "found",
    matched,
    signature,
    shouldNotify,
    saleCheck,
    resolvedDepartureAtMs,
    message: `發現 ${matched.length} 班可購車次（${matched.map((m) => m.trainNo).join(", ")}）`,
  };
}
