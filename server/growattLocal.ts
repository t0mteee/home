import type { GrowattLocalStatus } from '../shared/types.js';

let cached: { data: GrowattLocalStatus; fetchedAt: number } | null = null;
const CACHE_MS = 15_000;

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) {
      return Number(val);
    }
  }
  return null;
}

/**
 * Optional local Growatt ShineWiFi / Grott HTTP reader.
 * If the user runs Grott (https://github.com/johanmeijer/grott) with its HTTP server on 192.168.1.29,
 * set GROTT_URL=http://192.168.1.29:5782 in .env.local to get live local inverter watts without cloud lag.
 */
export async function fetchGrowattLocal(
  grottUrl: string,
  forceRefresh = false,
): Promise<GrowattLocalStatus> {
  if (!grottUrl) {
    return {
      configured: false,
      connected: false,
      pvPowerW: null,
      energyTodayKwh: null,
      energyTotalKwh: null,
      inverterTempC: null,
      lastUpdated: null,
    };
  }

  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_MS) {
    return cached.data;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const resp = await fetch(`${grottUrl}/`, { signal: controller.signal });
    clearTimeout(timer);

    if (!resp.ok) {
      throw new Error(`Grott svarade med HTTP ${resp.status}`);
    }

    const json = (await resp.json()) as Record<string, unknown>;
    const values = (
      typeof json.values === 'object' && json.values !== null
        ? json.values
        : typeof json.data === 'object' && json.data !== null
          ? json.data
          : json
    ) as Record<string, unknown>;

    // Grott standard fields often use 0.1 W / 0.1 kWh scaling (pvpowerin, epvtotal, etoday)
    let pvPowerW = pickNumber(values, ['pvpowerin', 'pvpowerout', 'ppv', 'powerW', 'power']);
    if (pvPowerW != null && pvPowerW > 12_000) {
      pvPowerW = Math.round(pvPowerW / 10);
    }

    let energyTodayKwh = pickNumber(values, ['etoday', 'epvtoday', 'energyTodayKwh']);
    if (energyTodayKwh != null && energyTodayKwh > 150) {
      energyTodayKwh = Number((energyTodayKwh / 10).toFixed(2));
    }

    let energyTotalKwh = pickNumber(values, ['etotal', 'epvtotal', 'energyTotalKwh']);
    if (energyTotalKwh != null && energyTotalKwh > 200_000) {
      energyTotalKwh = Number((energyTotalKwh / 10).toFixed(1));
    }

    let tempC = pickNumber(values, ['temp1', 'temp', 'inverterTempC']);
    if (tempC != null && tempC > 120) {
      tempC = Number((tempC / 10).toFixed(1));
    }

    const data: GrowattLocalStatus = {
      configured: true,
      connected: true,
      pvPowerW: pvPowerW != null ? Math.round(pvPowerW) : null,
      energyTodayKwh,
      energyTotalKwh,
      inverterTempC: tempC,
      lastUpdated: new Date().toISOString(),
    };
    cached = { data, fetchedAt: Date.now() };
    return data;
  } catch (err) {
    const data: GrowattLocalStatus = {
      configured: true,
      connected: false,
      pvPowerW: null,
      energyTodayKwh: null,
      energyTotalKwh: null,
      inverterTempC: null,
      lastUpdated: null,
      error: err instanceof Error ? err.message : 'Kunde inte nå lokal Grott-server',
    };
    cached = { data, fetchedAt: Date.now() };
    return data;
  }
}
