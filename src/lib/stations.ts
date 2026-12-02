import rawStations from "@/data/stations.json";

export interface Station {
  code: string;
  name_zh: string;
  name_en: string;
  city_zh: string;
  city_en: string;
  level: string;
  bike: boolean;
  limited: boolean;
}

export const STATIONS: readonly Station[] = rawStations as Station[];

const STATION_BY_CODE = new Map<string, Station>(
  STATIONS.map((s) => [s.code, s]),
);

export function normalizeStationText(text: string): string {
  let cleaned = text.trim().replaceAll("台", "臺");
  if (cleaned.endsWith("站") && cleaned.length > 1) {
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned.toLowerCase();
}

export function getStationName(code: string): string {
  return STATION_BY_CODE.get(code)?.name_zh ?? code;
}

export function resolveStation(query: string): Station {
  const q = query.trim();
  if (!q) {
    throw new Error("車站名稱或代碼不可為空");
  }

  const byCode = STATION_BY_CODE.get(q);
  if (byCode) {
    return byCode;
  }

  const nq = normalizeStationText(q);
  const exact = STATIONS.filter(
    (s) => normalizeStationText(s.name_zh) === nq || s.name_en.toLowerCase() === nq,
  );
  if (exact.length === 1) {
    return exact[0];
  }

  const partial = STATIONS.filter(
    (s) =>
      normalizeStationText(s.name_zh).includes(nq) ||
      s.name_en.toLowerCase().includes(nq),
  );
  if (partial.length === 1) {
    return partial[0];
  }
  if (partial.length > 1) {
    const candidates = partial
      .slice(0, 6)
      .map((s) => `${s.name_zh}(${s.code})`)
      .join(", ");
    throw new Error(`車站查詢 '${query}' 符合多個結果: ${candidates}`);
  }

  throw new Error(`找不到車站: '${query}'`);
}

export function searchStations(keyword = ""): Station[] {
  const kw = keyword.trim();
  if (!kw) {
    return [...STATIONS];
  }
  const nk = normalizeStationText(kw);
  const matches = STATIONS.filter(
    (s) =>
      s.code.includes(kw) ||
      normalizeStationText(s.name_zh).includes(nk) ||
      s.name_en.toLowerCase().includes(nk) ||
      normalizeStationText(s.city_zh).includes(nk) ||
      s.city_en.toLowerCase().includes(nk),
  );
  matches.sort((a, b) => {
    const aExact =
      a.code === kw ||
      normalizeStationText(a.name_zh) === nk ||
      a.name_en.toLowerCase() === nk;
    const bExact =
      b.code === kw ||
      normalizeStationText(b.name_zh) === nk ||
      b.name_en.toLowerCase() === nk;
    if (aExact !== bExact) return aExact ? -1 : 1;
    return a.code.localeCompare(b.code);
  });
  return matches;
}
