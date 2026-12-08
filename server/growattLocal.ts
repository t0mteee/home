import fs from 'node:fs';
import path from 'node:path';
import type { GrowattLocalStatus } from '../shared/types.js';

let cachedPoll: { data: GrowattLocalStatus; fetchedAt: number } | null = null;
const POLL_CACHE_MS = 15_000;

interface PersistedPushState {
  status: GrowattLocalStatus;
  rawValues: Record<string, unknown>;
  device: string | null;
  receivedAtMs: number;
}

let pushedState: PersistedPushState | null = null;
let loadedFromDisk = false;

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

function getPushFilePath(dataDir: string): string {
  return path.join(dataDir, 'growatt-local.json');
}

function ensureLoaded(dataDir: string) {
  if (loadedFromDisk) return;
  loadedFromDisk = true;
  try {
    const file = getPushFilePath(dataDir);
    if (!fs.existsSync(file)) return;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as PersistedPushState;
    if (parsed?.status && typeof parsed.receivedAtMs === 'number') {
      pushedState = parsed;
    }
  } catch {
    // ignore corrupt file
  }
}

/**
 * Ingest a live decrypted Growatt packet pushed by Grott's grottext_home.py extension.
 * Grott sends raw MOD-XH / TL-X register integers in `values` (0.1 W, 0.1 kWh, 0.1 °C).
 */
export function ingestGrottPush(payload: unknown, dataDir: string): GrowattLocalStatus {
  ensureLoaded(dataDir);

  const root = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const isBuffered = String(root.buffered ?? '').toLowerCase() === 'yes';
  const device = typeof root.device === 'string' ? root.device : null;
  const values = (
    root.values && typeof root.values === 'object'
      ? root.values
      : root.data && typeof root.data === 'object'
        ? root.data
        : root
  ) as Record<string, unknown>;

  // Grott MOD-XH (T06NNNNXMOD) and standard Growatt records scale power/energy/temp by 10
  const rawPowerOut = pickNumber(values, ['pvpowerout', 'pvpowerin', 'ppv', 'pac']);
  const rawPv1 = pickNumber(values, ['pv1watt']);
  const rawPv2 = pickNumber(values, ['pv2watt']);
  const rawPowerCombined =
    rawPowerOut != null
      ? rawPowerOut
      : rawPv1 != null || rawPv2 != null
        ? (rawPv1 ?? 0) + (rawPv2 ?? 0)
        : null;

  const pvPowerW =
    rawPowerCombined != null ? Math.max(0, Math.round(rawPowerCombined / 10)) : null;

  const rawToday = pickNumber(values, ['pvenergytoday', 'eactoday', 'epvtoday', 'etoday']);
  const energyTodayKwh = rawToday != null ? Number((rawToday / 10).toFixed(2)) : null;

  const rawTotal = pickNumber(values, ['pvenergytotal', 'eactotal', 'epvtotal', 'etotal']);
  const energyTotalKwh = rawTotal != null ? Number((rawTotal / 10).toFixed(1)) : null;

  const rawTemp = pickNumber(values, ['pvtemperature', 'temp1', 'pvimptemperature']);
  const inverterTempC = rawTemp != null ? Number((rawTemp / 10).toFixed(1)) : null;

  const nowIso = new Date().toISOString();
  const prev = pushedState?.status;

  // For buffered catch-up records, keep current live power if we already have fresher live power
  const nextStatus: GrowattLocalStatus = {
    configured: true,
    connected: true,
    pvPowerW: isBuffered && prev?.pvPowerW != null ? prev.pvPowerW : (pvPowerW ?? prev?.pvPowerW ?? 0),
    energyTodayKwh: energyTodayKwh ?? prev?.energyTodayKwh ?? null,
    energyTotalKwh: energyTotalKwh ?? prev?.energyTotalKwh ?? null,
    inverterTempC: inverterTempC ?? prev?.inverterTempC ?? null,
    lastUpdated: nowIso,
  };

  pushedState = {
    status: nextStatus,
    rawValues: values,
    device,
    receivedAtMs: Date.now(),
  };

  try {
    const file = getPushFilePath(dataDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(pushedState, null, 2), 'utf-8');
  } catch {
    // non-fatal
  }

  return nextStatus;
}

export function getGrowattDebug(dataDir: string) {
  ensureLoaded(dataDir);
  return {
    pushActive: Boolean(pushedState),
    device: pushedState?.device ?? null,
    lastReceivedAt: pushedState ? new Date(pushedState.receivedAtMs).toISOString() : null,
    status: pushedState?.status ?? null,
    rawValues: pushedState?.rawValues ?? null,
  };
}

/**
 * Local Growatt ShineWiFi / Grott reader.
 * Prefers real-time packets pushed by our bundled Grott container (POST /api/growatt/push),
 * and also supports optional HTTP polling if GROTT_URL is configured.
 */
export async function fetchGrowattLocal(
  grottUrl: string,
  dataDir: string,
  forceRefresh = false,
): Promise<GrowattLocalStatus> {
  ensureLoaded(dataDir);

  if (pushedState) {
    const ageMs = Date.now() - pushedState.receivedAtMs;
    const isFresh = ageMs < 20 * 60_000;
    const isSameDay =
      new Date(pushedState.receivedAtMs).toDateString() === new Date().toDateString();

    return {
      ...pushedState.status,
      configured: true,
      connected: isFresh,
      // If inverter has been quiet >20 min (e.g. night/sleep), report 0 W live instead of stale daytime watts
      pvPowerW: isFresh ? pushedState.status.pvPowerW : 0,
      energyTodayKwh: isSameDay ? pushedState.status.energyTodayKwh : 0,
    };
  }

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

  if (!forceRefresh && cachedPoll && Date.now() - cachedPoll.fetchedAt < POLL_CACHE_MS) {
    return cachedPoll.data;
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

    const rawPower = pickNumber(values, ['pvpowerout', 'pvpowerin', 'ppv', 'powerW', 'power']);
    const pvPowerW = rawPower != null ? Math.round(rawPower / 10) : null;

    const rawToday = pickNumber(values, ['pvenergytoday', 'eactoday', 'etoday', 'epvtoday']);
    const energyTodayKwh = rawToday != null ? Number((rawToday / 10).toFixed(2)) : null;

    const rawTotal = pickNumber(values, ['pvenergytotal', 'eactotal', 'etotal', 'epvtotal']);
    const energyTotalKwh = rawTotal != null ? Number((rawTotal / 10).toFixed(1)) : null;

    const rawTemp = pickNumber(values, ['pvtemperature', 'temp1', 'temp']);
    const tempC = rawTemp != null ? Number((rawTemp / 10).toFixed(1)) : null;

    const data: GrowattLocalStatus = {
      configured: true,
      connected: true,
      pvPowerW,
      energyTodayKwh,
      energyTotalKwh,
      inverterTempC: tempC,
      lastUpdated: new Date().toISOString(),
    };
    cachedPoll = { data, fetchedAt: Date.now() };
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
    cachedPoll = { data, fetchedAt: Date.now() };
    return data;
  }
}
