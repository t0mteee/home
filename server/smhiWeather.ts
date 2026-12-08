import fs from 'node:fs';
import path from 'node:path';
import type {
  SmhiWeatherCurrent,
  SmhiWeatherDay,
  SmhiWeatherOverview,
  SmhiWeatherSlot,
} from '../shared/types.js';

export interface SmhiWeatherParams {
  lat: number;
  lon: number;
  locationLabel: string;
  dataDir: string;
}

interface ParsedHourPoint {
  time: string; // ISO UTC
  date: string; // YYYY-MM-DD in Europe/Stockholm
  hour: number; // 0..23 in Europe/Stockholm
  tempC: number | null;
  windMs: number | null;
  gustMs: number | null;
  windDirDeg: number | null;
  humidityPct: number | null;
  precipMm: number | null;
  precipProbPct: number | null;
  symbolCode: number | null;
}

interface PersistedDayHours {
  key: string; // lat,lon
  byDate: Record<string, Record<string, ParsedHourPoint>>; // date -> hourStr -> point
}

interface CacheEntry {
  key: string;
  data: SmhiWeatherOverview;
  fetchedAt: number;
}

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const STALE_FALLBACK_MAX_MS = 6 * 60 * 60 * 1000;
const STOCKHOLM_TZ = 'Europe/Stockholm';

let memoryCache: CacheEntry | null = null;

const WSYMB2_LABELS: Record<number, string> = {
  1: 'Klart',
  2: 'Nästan klart',
  3: 'Växlande molnighet',
  4: 'Halvklart',
  5: 'Molnigt',
  6: 'Mulet',
  7: 'Dimma',
  8: 'Lätt regnskur',
  9: 'Regnskur',
  10: 'Kraftig regnskur',
  11: 'Åskväder',
  12: 'Lätt snöblandad skur',
  13: 'Snöblandad skur',
  14: 'Kraftig snöblandad skur',
  15: 'Lätt snöby',
  16: 'Snöby',
  17: 'Kraftig snöby',
  18: 'Lätt regn',
  19: 'Regn',
  20: 'Kraftigt regn',
  21: 'Åska',
  22: 'Lätt snöblandat regn',
  23: 'Snöblandat regn',
  24: 'Kraftigt snöblandat regn',
  25: 'Lätt snöfall',
  26: 'Snöfall',
  27: 'Kraftigt snöfall',
};

export function smhiSymbolText(code: number | null): string {
  if (code == null) return '—';
  return WSYMB2_LABELS[Math.round(code)] ?? 'Växlande';
}

function cleanNum(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  if (val >= 9990 || val <= -9990) return null; // SMHI missingValue = 9999
  return val;
}

function stockholmParts(date: Date): { dateKey: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: STOCKHOLM_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  return { dateKey: `${y}-${m}-${d}`, hour, minute };
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return stockholmParts(dt).dateKey;
}

function formatSwedishWeekday(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: STOCKHOLM_TZ,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(dt)
    .replace(/\./g, '');
}

function loadPersistedHours(dataDir: string, coordKey: string): Record<string, Record<string, ParsedHourPoint>> {
  const filePath = path.join(dataDir, 'weather-cache.json');
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<PersistedDayHours>;
    if (parsed.key !== coordKey || !parsed.byDate || typeof parsed.byDate !== 'object') {
      return {};
    }
    return parsed.byDate;
  } catch {
    return {};
  }
}

function savePersistedHours(
  dataDir: string,
  coordKey: string,
  byDate: Record<string, Record<string, ParsedHourPoint>>,
  keepDates: Set<string>,
) {
  const filePath = path.join(dataDir, 'weather-cache.json');
  const pruned: Record<string, Record<string, ParsedHourPoint>> = {};
  for (const d of Object.keys(byDate)) {
    if (keepDates.has(d)) pruned[d] = byDate[d];
  }
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const payload: PersistedDayHours = { key: coordKey, byDate: pruned };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');
  } catch {
    // non-fatal cache error
  }
}

function findPointForHour(
  dayMap: Record<string, ParsedHourPoint> | undefined,
  targetHour: number,
): ParsedHourPoint | null {
  if (!dayMap) return null;
  if (dayMap[String(targetHour)]) return dayMap[String(targetHour)];
  // Fallback to closest point within +-1 hour (in case SMHI uses 3h steps further out)
  const plus1 = dayMap[String(targetHour + 1)];
  const minus1 = dayMap[String(targetHour - 1)];
  return plus1 ?? minus1 ?? null;
}

function buildDaySummary(
  dateKey: string,
  label: 'Idag' | 'Imorgon',
  dayMap: Record<string, ParsedHourPoint> | undefined,
  isToday: boolean,
  nowHour: number,
): SmhiWeatherDay {
  const points = dayMap ? Object.values(dayMap).sort((a, b) => a.hour - b.hour) : [];
  let minTempC: number | null = null;
  let maxTempC: number | null = null;
  let maxWindMs: number | null = null;
  let totalPrecip = 0;

  for (const p of points) {
    if (p.tempC != null) {
      minTempC = minTempC == null ? p.tempC : Math.min(minTempC, p.tempC);
      maxTempC = maxTempC == null ? p.tempC : Math.max(maxTempC, p.tempC);
    }
    if (p.windMs != null) {
      maxWindMs = maxWindMs == null ? p.windMs : Math.max(maxWindMs, p.windMs);
    }
    if (p.precipMm != null && p.precipMm > 0) {
      totalPrecip += p.precipMm;
    }
  }

  // Representative day symbol: prefer 14:00, then closest daytime hour (10-16), then any available hour
  const repPoint =
    findPointForHour(dayMap, 14) ??
    points.find((p) => p.hour >= 10 && p.hour <= 16 && p.symbolCode != null) ??
    points.find((p) => p.symbolCode != null) ??
    null;

  const targetHours: Array<8 | 14 | 20> = [8, 14, 20];
  const slots: SmhiWeatherSlot[] = targetHours.map((h) => {
    const pt = findPointForHour(dayMap, h);
    const slotLabel = `${String(h).padStart(2, '0')}:00` as '08:00' | '14:00' | '20:00';
    return {
      hour: h,
      label: slotLabel,
      time: pt?.time ?? null,
      tempC: pt?.tempC != null ? Number(pt.tempC.toFixed(1)) : null,
      windMs: pt?.windMs != null ? Number(pt.windMs.toFixed(1)) : null,
      gustMs: pt?.gustMs != null ? Number(pt.gustMs.toFixed(1)) : null,
      windDirDeg: pt?.windDirDeg != null ? Math.round(pt.windDirDeg) : null,
      precipMm: pt?.precipMm != null ? Number(pt.precipMm.toFixed(1)) : null,
      precipProbPct: pt?.precipProbPct != null ? Math.round(pt.precipProbPct) : null,
      symbolCode: pt?.symbolCode ?? null,
      symbolText: smhiSymbolText(pt?.symbolCode ?? null),
      isPast: isToday && h < nowHour,
      isNext: false,
    };
  });

  return {
    date: dateKey,
    label,
    weekdayLabel: formatSwedishWeekday(dateKey),
    minTempC: minTempC != null ? Number(minTempC.toFixed(1)) : null,
    maxTempC: maxTempC != null ? Number(maxTempC.toFixed(1)) : null,
    totalPrecipMm: Number(totalPrecip.toFixed(1)),
    maxWindMs: maxWindMs != null ? Number(maxWindMs.toFixed(1)) : null,
    symbolCode: repPoint?.symbolCode ?? null,
    symbolText: smhiSymbolText(repPoint?.symbolCode ?? null),
    slots,
  };
}

export async function fetchSmhiWeather(
  params: SmhiWeatherParams,
  forceRefresh = false,
): Promise<SmhiWeatherOverview> {
  const lonStr = params.lon.toFixed(4);
  const latStr = params.lat.toFixed(4);
  const coordKey = `${latStr},${lonStr}`;

  if (
    !forceRefresh &&
    memoryCache &&
    memoryCache.key === coordKey &&
    Date.now() - memoryCache.fetchedAt < CACHE_TTL_MS
  ) {
    return memoryCache.data;
  }

  const url =
    `https://opendata-download-metfcst.smhi.se/api/category/snow1g/version/1/geotype/point` +
    `/lon/${lonStr}/lat/${latStr}/data.json` +
    `?timeseries=60&parameters=air_temperature,wind_speed,wind_speed_of_gust,wind_from_direction,relative_humidity,precipitation_amount_mean,probability_of_precipitation,symbol_code`;

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'HomeEnergyPanel/1.0.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      throw new Error(`SMHI HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      timeSeries?: Array<{
        time?: string;
        data?: {
          air_temperature?: number;
          wind_speed?: number;
          wind_speed_of_gust?: number;
          wind_from_direction?: number;
          relative_humidity?: number;
          precipitation_amount_mean?: number;
          probability_of_precipitation?: number;
          symbol_code?: number;
        };
      }>;
    };

    const rawSeries = Array.isArray(json.timeSeries) ? json.timeSeries : [];
    if (rawSeries.length === 0) {
      throw new Error('SMHI returnerade tom tidsserie');
    }

    const now = new Date();
    const nowStockholm = stockholmParts(now);
    const todayKey = nowStockholm.dateKey;
    const tomorrowKey = addDaysToDateKey(todayKey, 1);

    // Load previously cached hours for today so 08:00 / 14:00 stay visible later in the day
    const byDate = loadPersistedHours(params.dataDir, coordKey);

    const freshPoints: ParsedHourPoint[] = [];
    for (const item of rawSeries) {
      if (!item.time || !item.data) continue;
      const dt = new Date(item.time);
      if (Number.isNaN(dt.getTime())) continue;
      const sp = stockholmParts(dt);
      const rawPrecip = cleanNum(item.data.precipitation_amount_mean);
      const rawProb = cleanNum(item.data.probability_of_precipitation);
      const rawSym = cleanNum(item.data.symbol_code);

      const pt: ParsedHourPoint = {
        time: item.time,
        date: sp.dateKey,
        hour: sp.hour,
        tempC: cleanNum(item.data.air_temperature),
        windMs: cleanNum(item.data.wind_speed),
        gustMs: cleanNum(item.data.wind_speed_of_gust),
        windDirDeg: cleanNum(item.data.wind_from_direction),
        humidityPct: cleanNum(item.data.relative_humidity),
        precipMm: rawPrecip != null && rawPrecip >= 0 ? rawPrecip : null,
        precipProbPct: rawProb != null && rawProb >= 0 ? rawProb : null,
        symbolCode: rawSym != null && rawSym >= 1 && rawSym <= 27 ? Math.round(rawSym) : null,
      };
      freshPoints.push(pt);

      if (pt.date === todayKey || pt.date === tomorrowKey) {
        if (!byDate[pt.date]) byDate[pt.date] = {};
        byDate[pt.date][String(pt.hour)] = pt;
      }
    }

    savePersistedHours(params.dataDir, coordKey, byDate, new Set([todayKey, tomorrowKey]));

    // Pick closest point to now for current weather
    const nowMs = now.getTime();
    let closest = freshPoints[0];
    let bestDiff = Math.abs(Date.parse(closest.time) - nowMs);
    for (const p of freshPoints) {
      const diff = Math.abs(Date.parse(p.time) - nowMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        closest = p;
      }
    }

    const current: SmhiWeatherCurrent = {
      time: closest.time,
      tempC: closest.tempC != null ? Number(closest.tempC.toFixed(1)) : null,
      windMs: closest.windMs != null ? Number(closest.windMs.toFixed(1)) : null,
      gustMs: closest.gustMs != null ? Number(closest.gustMs.toFixed(1)) : null,
      windDirDeg: closest.windDirDeg != null ? Math.round(closest.windDirDeg) : null,
      humidityPct: closest.humidityPct != null ? Math.round(closest.humidityPct) : null,
      precipMm: closest.precipMm != null ? Number(closest.precipMm.toFixed(1)) : null,
      precipProbPct: closest.precipProbPct != null ? Math.round(closest.precipProbPct) : null,
      symbolCode: closest.symbolCode,
      symbolText: smhiSymbolText(closest.symbolCode),
    };

    const today = buildDaySummary(todayKey, 'Idag', byDate[todayKey], true, nowStockholm.hour);
    const tomorrow = buildDaySummary(
      tomorrowKey,
      'Imorgon',
      byDate[tomorrowKey],
      false,
      nowStockholm.hour,
    );

    // Highlight the next upcoming slot across today + tomorrow
    const allSlots = [...today.slots, ...tomorrow.slots];
    const nextSlot = allSlots.find((s) => !s.isPast && s.tempC != null);
    if (nextSlot) nextSlot.isNext = true;

    const overview: SmhiWeatherOverview = {
      source: 'smhi_snow1g',
      connected: true,
      locationLabel: params.locationLabel,
      lat: params.lat,
      lon: params.lon,
      current,
      today,
      tomorrow,
      fetchedAt: now.toISOString(),
    };

    memoryCache = { key: coordKey, data: overview, fetchedAt: Date.now() };
    return overview;
  } catch (err) {
    if (
      memoryCache &&
      memoryCache.key === coordKey &&
      Date.now() - memoryCache.fetchedAt < STALE_FALLBACK_MAX_MS
    ) {
      return memoryCache.data;
    }

    return {
      source: 'smhi_snow1g',
      connected: false,
      locationLabel: params.locationLabel,
      lat: params.lat,
      lon: params.lon,
      current: null,
      today: null,
      tomorrow: null,
      fetchedAt: null,
      error: err instanceof Error ? err.message : 'Kunde inte hämta SMHI-prognos',
    };
  }
}
