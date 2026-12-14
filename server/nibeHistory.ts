import fs from 'node:fs';
import path from 'node:path';
import type {
  NibeDailyEnergy,
  NibeDiagnosticAlert,
  NibeEfficiency,
  NibeEfficiencyDay,
  NibeElpatronEvent,
  NibeEnergyOverview,
  NibeHistorySample,
  NibeTelemetry,
} from '../shared/types.js';

interface PersistedHistory {
  activeEvent: {
    startedAt: string;
    lastSeenAt: string;
    maxKw: number;
    estimatedKwh: number;
    mode: string;
  } | null;
  events: NibeElpatronEvent[];
  samples: NibeHistorySample[]; // High-res last 48h (every 2-5 min)
  hourlySamples: NibeHistorySample[]; // Hourly rollups up to 30 days (720 points)
  dailyEnergy: Record<string, NibeDailyEnergy>; // Up to 90 days of heating/hot-water/standby kWh & SEK
  lastEnergySampleAt: number | null;
  trackingSince: string | null;
  diagnostics: NibeDiagnosticAlert[];
  energyCounterDays: Record<
    string,
    { p0: number; c0: number; p1: number; c1: number; accP?: number; accC?: number; seeded?: boolean }
  >;
  lastCurHour?: { p: number; c: number; date: string } | null;
}

const MAX_EVENTS = 40;
const MAX_SAMPLES = 720; // ~48h at 4 min or 24h at 2 min
const MAX_HOURLY_SAMPLES = 720; // 30 days * 24h
const MAX_DAILY_ENERGY_DAYS = 90;
const MAX_DIAGNOSTICS = 20;
const MIN_SAMPLE_GAP_MS = 2 * 60_000;

function localDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

function emptyDailyEnergy(date: string): NibeDailyEnergy {
  return {
    date,
    heatingKwh: 0,
    hotWaterKwh: 0,
    standbyKwh: 0,
    elpatronKwh: 0,
    totalKwh: 0,
    heatingCostSek: 0,
    hotWaterCostSek: 0,
    standbyCostSek: 0,
    elpatronCostSek: 0,
    totalCostSek: 0,
    heatingMinutes: 0,
    hotWaterMinutes: 0,
  };
}

function r3(v: number): number {
  return Number(v.toFixed(3));
}

function r2(v: number): number {
  return Number(v.toFixed(2));
}

function avgNullable(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Number(((a + b) / 2).toFixed(1));
}

/**
 * Estimate live NIBE S735-4 electrical input power (W) from verified Modbus telemetry:
 * standby/fan/circulation pump (~80 W) + inverter compressor (110 + Hz * 13 W) + exact elpatron kW.
 */
export function estimateNibeElectricalPowerW(nibe: {
  connected?: boolean;
  compressorHz: number | null;
  electricalAdditionKw: number | null;
}): number {
  if (nibe.connected === false) return 0;
  const elpatronW = Math.max(0, (nibe.electricalAdditionKw ?? 0) * 1000);
  const hz = nibe.compressorHz ?? 0;
  const compW = hz > 5 ? 110 + hz * 13.0 : 80;
  return Math.round(compW + elpatronW);
}

function classifyOperatingMode(nibe: NibeTelemetry): 'heating' | 'hot_water' | 'standby' {
  const modeStr = `${nibe.operatingMode ?? ''} ${nibe.compressorStatus ?? ''}`.toLowerCase();
  if (/varmvatten|hot\s*water/.test(modeStr)) return 'hot_water';
  if (/avfrost|defrost|viloläge|paus|vänt|block/.test(modeStr)) {
    // During active defrost or standby with 0 Hz compressor, classify as standby unless elpatron is running
    if ((nibe.electricalAdditionKw ?? 0) > 0.05) return 'heating';
    if ((nibe.compressorHz ?? 0) <= 5) return 'standby';
  }
  if (/uppvärmning|värme|heating/.test(modeStr)) return 'heating';
  if ((nibe.compressorHz ?? 0) > 5 || (nibe.electricalAdditionKw ?? 0) > 0.05) return 'heating';
  return 'standby';
}

export class NibeElpatronTracker {
  private readonly filePath: string;
  private state: PersistedHistory = {
    activeEvent: null,
    events: [],
    samples: [],
    hourlySamples: [],
    dailyEnergy: {},
    lastEnergySampleAt: null,
    trackingSince: null,
    diagnostics: [],
    energyCounterDays: {},
  };
  // In-memory timers to avoid false alarms from transient hot-water/defrost transitions
  private lastHotWaterOrDefrostAt = 0;
  private highDeltaTSince: number | null = null;
  private lowDeltaTSince: number | null = null;
  private lowAirflowSince: number | null = null;
  private highSupplySince: number | null = null;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'nibe-history.json');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedHistory>;
        this.state = {
          activeEvent: parsed?.activeEvent ?? null,
          events: Array.isArray(parsed?.events) ? parsed.events.slice(0, MAX_EVENTS) : [],
          samples: Array.isArray(parsed?.samples) ? parsed.samples.slice(-MAX_SAMPLES) : [],
          hourlySamples: Array.isArray(parsed?.hourlySamples)
            ? parsed.hourlySamples.slice(-MAX_HOURLY_SAMPLES)
            : [],
          dailyEnergy:
            parsed?.dailyEnergy && typeof parsed.dailyEnergy === 'object'
              ? parsed.dailyEnergy
              : {},
          lastEnergySampleAt:
            typeof parsed?.lastEnergySampleAt === 'number' ? parsed.lastEnergySampleAt : null,
          trackingSince: typeof parsed?.trackingSince === 'string' ? parsed.trackingSince : null,
          diagnostics: Array.isArray(parsed?.diagnostics)
            ? parsed.diagnostics.slice(0, MAX_DIAGNOSTICS)
            : [],
          energyCounterDays:
            parsed?.energyCounterDays && typeof parsed.energyCounterDays === 'object'
              ? parsed.energyCounterDays
              : {},
          lastCurHour: parsed?.lastCurHour ?? null,
        };

        // One-time smart backfill from existing hourlySamples if dailyEnergy is empty
        if (
          Object.keys(this.state.dailyEnergy).length === 0 &&
          this.state.hourlySamples.length > 0
        ) {
          this.backfillDailyEnergyFromHourly();
        }
      }
    } catch {
      this.state = {
        activeEvent: null,
        events: [],
        samples: [],
        hourlySamples: [],
        dailyEnergy: {},
        lastEnergySampleAt: null,
        trackingSince: null,
        diagnostics: [],
        energyCounterDays: {},
      };
    }
  }

  private backfillDailyEnergyFromHourly() {
    const fallbackPriceSek = 1.05;
    let prevHwTemp: number | null = null;
    for (const s of this.state.hourlySamples) {
      const ms = Date.parse(s.t);
      if (!Number.isFinite(ms)) continue;
      const key = localDateKey(ms);
      if (!this.state.dailyEnergy[key]) {
        this.state.dailyEnergy[key] = emptyDailyEnergy(key);
      }
      const bucket = this.state.dailyEnergy[key];
      const powerW = estimateNibeElectricalPowerW({
        compressorHz: s.compressorHz,
        electricalAdditionKw: s.electricalAdditionKw,
      });
      const kwh = powerW / 1000; // 1 hour bucket
      const elpKwh = Math.max(0, s.electricalAdditionKw ?? 0);
      const hwJump =
        s.hotWaterTemp != null && prevHwTemp != null && s.hotWaterTemp - prevHwTemp >= 1.5;
      prevHwTemp = s.hotWaterTemp ?? prevHwTemp;

      const mode: 'heating' | 'hot_water' | 'standby' =
        s.mode ??
        (hwJump && (s.compressorHz ?? 0) > 10
          ? 'hot_water'
          : (s.compressorHz ?? 0) > 5 || elpKwh > 0.05
            ? 'heating'
            : 'standby');

      if (mode === 'hot_water') {
        // An hourly bucket where HW jumped typically had ~25 min HW charging and ~35 min heating
        const hwShare = s.mode === 'hot_water' ? 1 : 0.45;
        const hwKwh = kwh * hwShare;
        const heatKwh = kwh * (1 - hwShare);
        bucket.hotWaterKwh = r3(bucket.hotWaterKwh + hwKwh);
        bucket.hotWaterCostSek = r2(bucket.hotWaterCostSek + hwKwh * fallbackPriceSek);
        bucket.hotWaterMinutes += Math.round(60 * hwShare);
        bucket.heatingKwh = r3(bucket.heatingKwh + heatKwh);
        bucket.heatingCostSek = r2(bucket.heatingCostSek + heatKwh * fallbackPriceSek);
        bucket.heatingMinutes += Math.round(60 * (1 - hwShare));
      } else if (mode === 'heating') {
        bucket.heatingKwh = r3(bucket.heatingKwh + kwh);
        bucket.heatingCostSek = r2(bucket.heatingCostSek + kwh * fallbackPriceSek);
        bucket.heatingMinutes += 60;
      } else {
        bucket.standbyKwh = r3(bucket.standbyKwh + kwh);
        bucket.standbyCostSek = r2(bucket.standbyCostSek + kwh * fallbackPriceSek);
      }

      if (elpKwh > 0.05) {
        bucket.elpatronKwh = r3(bucket.elpatronKwh + elpKwh);
        bucket.elpatronCostSek = r2(bucket.elpatronCostSek + elpKwh * fallbackPriceSek);
      }

      bucket.totalKwh = r3(bucket.heatingKwh + bucket.hotWaterKwh + bucket.standbyKwh);
      bucket.totalCostSek = r2(
        bucket.heatingCostSek + bucket.hotWaterCostSek + bucket.standbyCostSek,
      );
    }

    const dates = Object.keys(this.state.dailyEnergy).sort();
    if (dates.length > 0 && !this.state.trackingSince) {
      this.state.trackingSince = dates[0];
    }
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf-8');
    } catch {
      // non-fatal persistence failure
    }
  }

  /**
   * Track NIBE's produced & used energy per local day combining:
   * - 0.01 kWh live current-hour accumulators (25133-25142) for smooth real-time updates
   * - Lifetime integer counters (28392/28393) as floor so downtime is never missed
   */
  private recordCounters(nibe: NibeTelemetry): boolean {
    const c = nibe.energyCounters;
    if (!c) return false;
    const P = c.lifetimeProducedKwh;
    const C = c.lifetimeUsedKwh;
    const curP = c.producedCurrentHourKwh ?? null;
    const curC = c.usedCurrentHourKwh ?? null;
    if (P == null && C == null && curP == null && curC == null) return false;

    const nowDate = new Date();
    const now = nowDate.getTime();
    const key = localDateKey(now);
    const days = this.state.energyCounterDays;
    let dirty = false;

    let d = days[key];
    if (!d) {
      const yesterdayKey = localDateKey(now - 24 * 3600_000);
      const prev = days[yesterdayKey];
      const baseP = P ?? 0;
      const baseC = C ?? 0;
      d =
        prev && P != null && C != null && P >= prev.p1 && C >= prev.c1
          ? { p0: prev.p1, c0: prev.c1, p1: P, c1: C, accP: 0, accC: 0 }
          : { p0: baseP, c0: baseC, p1: baseP, c1: baseC, accP: 0, accC: 0 };
      days[key] = d;
      const sorted = Object.keys(days).sort();
      for (const k of sorted.slice(0, Math.max(0, sorted.length - MAX_DAILY_ENERGY_DAYS))) {
        delete days[k];
      }
      dirty = true;
    }

    if (P != null && C != null && P >= d.p1 && C >= d.c1 && (P !== d.p1 || C !== d.c1)) {
      d.p1 = P;
      d.c1 = C;
      dirty = true;
    }

    if (curP != null && curC != null) {
      if (d.accP == null) d.accP = Math.max(0, d.p1 - d.p0);
      if (d.accC == null) d.accC = Math.max(0, d.c1 - d.c0);

      const last = this.state.lastCurHour;
      if (!d.seeded && d.accC < 0.2) {
        // First time tracking today (e.g. mid-day deploy): seed with NIBE's own current-hour + past-hour energy log
        const seedLastP = nowDate.getHours() >= 1 ? (c.producedLastHourKwh ?? 0) : 0;
        const seedLastC = nowDate.getHours() >= 1 ? (c.usedLastHourKwh ?? 0) : 0;
        d.accP = r2(Math.max(d.accP, curP + seedLastP));
        d.accC = r2(Math.max(d.accC, curC + seedLastC));
        d.seeded = true;
        dirty = true;
      } else if (last) {
        let deltaP = 0;
        let deltaC = 0;
        if (last.date === key && curP >= last.p && curC >= last.c) {
          deltaP = curP - last.p;
          deltaC = curC - last.c;
        } else if (last.date !== key || curP < last.p || curC < last.c) {
          // Top-of-hour or midnight reset of NIBE's current-hour accumulator
          deltaP = curP;
          deltaC = curC;
        }
        if (deltaP > 0.001 || deltaC > 0.001) {
          d.accP = r2(d.accP + deltaP);
          d.accC = r2(d.accC + deltaC);
          dirty = true;
        }
      }

      if (!last || last.p !== curP || last.c !== curC || last.date !== key) {
        this.state.lastCurHour = { p: curP, c: curC, date: key };
        dirty = true;
      }
    }

    return dirty;
  }

  recordSample(nibe: NibeTelemetry, currentPriceSek: number | null = null) {
    if (!nibe.connected) return;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let dirty = this.recordCounters(nibe);

    const mode = classifyOperatingMode(nibe);
    const powerW = estimateNibeElectricalPowerW(nibe);

    const sample: NibeHistorySample = {
      t: nowIso,
      compressorHz: nibe.compressorHz,
      electricalAdditionKw: nibe.electricalAdditionKw,
      degreeMinutes: nibe.degreeMinutes,
      indoorTemp: nibe.indoorTemp,
      outdoorTemp: nibe.outdoorTemp,
      hotWaterTemp: nibe.hotWaterTemp,
      supplyTemp: nibe.supplyTemp,
      returnTemp: nibe.returnTemp,
      indoorHumidity: nibe.indoorHumidity,
      mode,
      powerW,
    };

    // 0. Integrate real-time electrical kWh & Tibber SEK cost into daily Heating / Hot Water / Standby buckets
    const prevEnergyAt = this.state.lastEnergySampleAt;
    if (prevEnergyAt != null && now > prevEnergyAt) {
      const dtMs = now - prevEnergyAt;
      // Ignore tiny <15s bursts and cap long gaps at 15 min so restarts never fabricate energy
      if (dtMs >= 15_000) {
        const dtHours = Math.min(0.25, dtMs / 3_600_000);
        const dtMins = Math.min(15, dtMs / 60_000);
        const dateKey = localDateKey(now);
        if (!this.state.dailyEnergy[dateKey]) {
          this.state.dailyEnergy[dateKey] = emptyDailyEnergy(dateKey);
        }
        if (!this.state.trackingSince) {
          this.state.trackingSince = dateKey;
        }
        const bucket = this.state.dailyEnergy[dateKey];
        const kwh = (powerW / 1000) * dtHours;
        const price = currentPriceSek != null && Number.isFinite(currentPriceSek) ? currentPriceSek : 1.0;
        const cost = kwh * price;
        const elpKw = Math.max(0, nibe.electricalAdditionKw ?? 0);
        const elpKwh = elpKw > 0.05 ? elpKw * dtHours : 0;

        if (mode === 'hot_water') {
          bucket.hotWaterKwh = r3(bucket.hotWaterKwh + kwh);
          bucket.hotWaterCostSek = r2(bucket.hotWaterCostSek + cost);
          bucket.hotWaterMinutes = Number((bucket.hotWaterMinutes + dtMins).toFixed(1));
        } else if (mode === 'heating') {
          bucket.heatingKwh = r3(bucket.heatingKwh + kwh);
          bucket.heatingCostSek = r2(bucket.heatingCostSek + cost);
          bucket.heatingMinutes = Number((bucket.heatingMinutes + dtMins).toFixed(1));
        } else {
          bucket.standbyKwh = r3(bucket.standbyKwh + kwh);
          bucket.standbyCostSek = r2(bucket.standbyCostSek + cost);
        }

        if (elpKwh > 0) {
          bucket.elpatronKwh = r3(bucket.elpatronKwh + elpKwh);
          bucket.elpatronCostSek = r2(bucket.elpatronCostSek + elpKwh * price);
        }

        bucket.totalKwh = r3(bucket.heatingKwh + bucket.hotWaterKwh + bucket.standbyKwh);
        bucket.totalCostSek = r2(
          bucket.heatingCostSek + bucket.hotWaterCostSek + bucket.standbyCostSek,
        );

        // Prune older than 90 days
        const allKeys = Object.keys(this.state.dailyEnergy).sort();
        if (allKeys.length > MAX_DAILY_ENERGY_DAYS) {
          for (const oldKey of allKeys.slice(0, allKeys.length - MAX_DAILY_ENERGY_DAYS)) {
            delete this.state.dailyEnergy[oldKey];
          }
        }

        this.state.lastEnergySampleAt = now;
        dirty = true;
      }
    } else {
      this.state.lastEnergySampleAt = now;
      if (!this.state.trackingSince) {
        this.state.trackingSince = localDateKey(now);
      }
      dirty = true;
    }

    // 1. High-res 48h samples (min 2 min apart)
    const lastSample = this.state.samples[this.state.samples.length - 1];
    const lastSampleMs = lastSample ? Date.parse(lastSample.t) : 0;
    if (!lastSample || now - lastSampleMs >= MIN_SAMPLE_GAP_MS) {
      this.state.samples.push(sample);
      const cutoff48h = now - 48 * 3600_000;
      this.state.samples = this.state.samples
        .filter((s) => Date.parse(s.t) >= cutoff48h)
        .slice(-MAX_SAMPLES);
      dirty = true;
    }

    // 2. Hourly rollup for 7d / 30d charts
    const hourDt = new Date(now);
    hourDt.setMinutes(0, 0, 0);
    const hourIso = hourDt.toISOString();
    const lastHourly = this.state.hourlySamples[this.state.hourlySamples.length - 1];
    if (!lastHourly || lastHourly.t !== hourIso) {
      this.state.hourlySamples.push({ ...sample, t: hourIso });
      const cutoff30d = now - 30 * 24 * 3600_000;
      this.state.hourlySamples = this.state.hourlySamples
        .filter((s) => Date.parse(s.t) >= cutoff30d)
        .slice(-MAX_HOURLY_SAMPLES);
      dirty = true;
    } else if (dirty) {
      // Smoothly update current hour's average + keep max elpatron kW & min degree minutes
      lastHourly.compressorHz = avgNullable(lastHourly.compressorHz, sample.compressorHz);
      lastHourly.electricalAdditionKw =
        lastHourly.electricalAdditionKw != null && sample.electricalAdditionKw != null
          ? Math.max(lastHourly.electricalAdditionKw, sample.electricalAdditionKw)
          : (sample.electricalAdditionKw ?? lastHourly.electricalAdditionKw);
      lastHourly.degreeMinutes =
        lastHourly.degreeMinutes != null && sample.degreeMinutes != null
          ? Math.min(lastHourly.degreeMinutes, sample.degreeMinutes)
          : (sample.degreeMinutes ?? lastHourly.degreeMinutes);
      lastHourly.indoorTemp = avgNullable(lastHourly.indoorTemp, sample.indoorTemp);
      lastHourly.outdoorTemp = avgNullable(lastHourly.outdoorTemp, sample.outdoorTemp);
      lastHourly.hotWaterTemp = avgNullable(lastHourly.hotWaterTemp, sample.hotWaterTemp);
      lastHourly.supplyTemp = avgNullable(lastHourly.supplyTemp, sample.supplyTemp);
      lastHourly.returnTemp = avgNullable(lastHourly.returnTemp, sample.returnTemp);
      lastHourly.indoorHumidity = avgNullable(lastHourly.indoorHumidity, sample.indoorHumidity);
      if (mode === 'hot_water') lastHourly.mode = 'hot_water';
    }

    // 3. Track elpatron activation start/stop events
    let elpatronStartedNow = false;
    if (nibe.electricalAdditionKw != null) {
      const kw = nibe.electricalAdditionKw;
      const isActive = kw > 0.05;
      const modeLabel = nibe.operatingMode || 'Uppvärmning';

      if (isActive) {
        if (!this.state.activeEvent) {
          this.state.activeEvent = {
            startedAt: nowIso,
            lastSeenAt: nowIso,
            maxKw: kw,
            estimatedKwh: 0,
            mode: modeLabel,
          };
          elpatronStartedNow = true;
          dirty = true;
        } else {
          const lastMs = Date.parse(this.state.activeEvent.lastSeenAt);
          const dtHours = Math.max(0, Math.min(0.25, (now - lastMs) / 3_600_000));
          this.state.activeEvent.lastSeenAt = nowIso;
          this.state.activeEvent.maxKw = Number(Math.max(this.state.activeEvent.maxKw, kw).toFixed(2));
          this.state.activeEvent.estimatedKwh = Number(
            (this.state.activeEvent.estimatedKwh + kw * dtHours).toFixed(3),
          );
          if (modeLabel === 'Varmvatten' || modeLabel === 'Uppvärmning') {
            this.state.activeEvent.mode = modeLabel;
          }
          dirty = true;
        }
      } else if (this.state.activeEvent) {
        const startMs = Date.parse(this.state.activeEvent.startedAt);
        const durationMinutes = Math.max(1, Math.round((now - startMs) / 60_000));
        const finished: NibeElpatronEvent = {
          startedAt: this.state.activeEvent.startedAt,
          endedAt: nowIso,
          durationMinutes,
          maxKw: this.state.activeEvent.maxKw,
          estimatedKwh: Number(
            Math.max(
              this.state.activeEvent.estimatedKwh,
              ((this.state.activeEvent.maxKw * durationMinutes) / 60) * 0.7,
            ).toFixed(2),
          ),
          mode: this.state.activeEvent.mode,
        };
        this.state.events = [finished, ...this.state.events].slice(0, MAX_EVENTS);
        this.state.activeEvent = null;
        dirty = true;
      }
    }

    // 4. Evaluate sustained diagnostics (saved until user acknowledges)
    if (this.evaluateDiagnostics(nibe, mode, currentPriceSek, elpatronStartedNow, now, nowIso)) {
      dirty = true;
    }

    if (dirty) this.save();
  }

  private upsertDiagnostic(
    kind: NibeDiagnosticAlert['kind'],
    tone: NibeDiagnosticAlert['tone'],
    title: string,
    detail: string,
    now: number,
    nowIso: string,
    peakValue?: string,
    numericValue?: number,
  ): boolean {
    const COOLDOWN_MS = 6 * 3600_000;
    const existing = this.state.diagnostics.find(
      (a) => a.kind === kind && now - Date.parse(a.lastSeenAt) < COOLDOWN_MS,
    );

    if (existing) {
      // If user already acknowledged within the 6h window, don't immediately re-popup
      if (existing.acknowledged) return false;
      existing.lastSeenAt = nowIso;
      existing.tone = tone;
      const existingNum = existing.peakValue
        ? Number.parseFloat(existing.peakValue.replace(',', '.').replace(/[^0-9.-]/g, ''))
        : Number.NaN;
      const shouldUpdatePeak =
        peakValue != null &&
        (numericValue == null ||
          !Number.isFinite(existingNum) ||
          (kind === 'low_delta_t' || kind === 'filter_airflow'
            ? numericValue <= existingNum
            : numericValue >= existingNum));
      if (shouldUpdatePeak) {
        existing.peakValue = peakValue;
        existing.title = title;
        existing.detail = detail;
      }
      return true;
    }

    const alert: NibeDiagnosticAlert = {
      id: `${kind}-${now}`,
      kind,
      tone,
      title,
      detail,
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      peakValue,
      acknowledged: false,
    };
    this.state.diagnostics = [alert, ...this.state.diagnostics].slice(0, MAX_DIAGNOSTICS);
    return true;
  }

  private evaluateDiagnostics(
    nibe: NibeTelemetry,
    mode: 'heating' | 'hot_water' | 'standby',
    currentPriceSek: number | null,
    elpatronStartedNow: boolean,
    now: number,
    nowIso: string,
  ): boolean {
    let changed = false;

    const modeStr = `${nibe.operatingMode ?? ''} ${nibe.compressorStatus ?? ''}`;
    const isDefrost =
      nibe.defrostState === 'active' ||
      nibe.defrostState === 'passive' ||
      /avfrost|defrost/i.test(modeStr);

    if (mode === 'hot_water' || isDefrost) {
      this.lastHotWaterOrDefrostAt = now;
    }

    const steadyHeating =
      mode === 'heating' &&
      !isDefrost &&
      now - this.lastHotWaterOrDefrostAt >= 10 * 60_000;

    const fmt1 = (v: number) => v.toFixed(1).replace('.', ',');

    // A) Sustained High Delta-T (> 9.5 °C for >= 10 min during steady heating, NOT hot water/defrost)
    if (
      steadyHeating &&
      (nibe.compressorHz ?? 0) >= 35 &&
      nibe.deltaT != null &&
      nibe.deltaT > 9.5
    ) {
      if (this.highDeltaTSince == null) this.highDeltaTSince = now;
      if (now - this.highDeltaTSince >= 10 * 60_000) {
        const dtStr = fmt1(nibe.deltaT);
        const supStr = nibe.supplyTemp != null ? `${fmt1(nibe.supplyTemp)} °C` : '—';
        const retStr = nibe.returnTemp != null ? `${fmt1(nibe.returnTemp)} °C` : '—';
        const pumpPart =
          nibe.pumpSpeedPct != null ? ` · GP1-pump ${Math.round(nibe.pumpSpeedPct)} %` : '';
        if (
          this.upsertDiagnostic(
            'high_delta_t',
            'warn',
            `Hög Delta-T (${dtStr} °C) under uppvärmning`,
            `Framledning ${supStr} / Retur ${retStr}${pumpPart} i >10 min utan varmvattenladdning. Om termostaterna redan är fullt öppna — kontrollera: 1) Cirkulationspump GP1 %, 2) smutsfilter på värmebärarsidan, 3) luft i radiatorer uppe eller strypt golvvärmefördelare.`,
            now,
            nowIso,
            `ΔT ${dtStr} °C`,
            nibe.deltaT,
          )
        ) {
          changed = true;
        }
      }
    } else {
      this.highDeltaTSince = null;
    }

    // B) Sustained Low Delta-T (< 2.5 °C at high compressor output >= 50 Hz for >= 15 min)
    if (
      steadyHeating &&
      (nibe.compressorHz ?? 0) >= 50 &&
      nibe.deltaT != null &&
      nibe.deltaT < 2.5
    ) {
      if (this.lowDeltaTSince == null) this.lowDeltaTSince = now;
      if (now - this.lowDeltaTSince >= 15 * 60_000) {
        const dtStr = fmt1(nibe.deltaT);
        const supStr = nibe.supplyTemp != null ? `${fmt1(nibe.supplyTemp)} °C` : '—';
        const retStr = nibe.returnTemp != null ? `${fmt1(nibe.returnTemp)} °C` : '—';
        const pumpPart =
          nibe.pumpSpeedPct != null ? ` (GP1-pump ${Math.round(nibe.pumpSpeedPct)} %)` : '';
        if (
          this.upsertDiagnostic(
            'low_delta_t',
            'warn',
            `Låg Delta-T (${dtStr} °C) vid hög effekt`,
            `Framledning ${supStr} / Retur ${retStr} vid ${Math.round(nibe.compressorHz ?? 0)} Hz${pumpPart}. Kan tyda på onödigt hög pumphastighet eller kortslutning via bypassventil.`,
            now,
            nowIso,
            `ΔT ${dtStr} °C`,
            nibe.deltaT,
          )
        ) {
          changed = true;
        }
      }
    } else {
      this.lowDeltaTSince = null;
    }

    // C) Sustained Low Exhaust Airflow (< 85% of reference for >= 20 min) -> Exhaust filter reminder
    if (
      !isDefrost &&
      nibe.airflowM3h != null &&
      nibe.airflowRefM3h != null &&
      nibe.airflowRefM3h > 50 &&
      nibe.airflowM3h < nibe.airflowRefM3h * 0.85
    ) {
      if (this.lowAirflowSince == null) this.lowAirflowSince = now;
      if (now - this.lowAirflowSince >= 20 * 60_000) {
        const flow = Math.round(nibe.airflowM3h);
        const ref = Math.round(nibe.airflowRefM3h);
        const pct = Math.round((flow / ref) * 100);
        if (
          this.upsertDiagnostic(
            'filter_airflow',
            'warn',
            `Lågt frånluftsflöde (${pct} % av ref) — kolla filter`,
            `Luftflödet (BP16) låg på ${flow} m³/h mot referens ${ref} m³/h i >20 min. Rengör eller byt frånluftsfiltret i NIBE S735 så kompressorn får full luftmängd.`,
            now,
            nowIso,
            `${flow} / ${ref} m³/h`,
            flow,
          )
        ) {
          changed = true;
        }
      }
    } else {
      this.lowAirflowSince = null;
    }

    // D) Sustained High Supply Temperature (>= 48 °C during steady heating for >= 15 min)
    if (steadyHeating && nibe.supplyTemp != null && nibe.supplyTemp >= 48) {
      if (this.highSupplySince == null) this.highSupplySince = now;
      if (now - this.highSupplySince >= 15 * 60_000) {
        const supStr = fmt1(nibe.supplyTemp);
        const outPart =
          nibe.outdoorTemp != null ? ` vid ${fmt1(nibe.outdoorTemp)} °C ute` : '';
        if (
          this.upsertDiagnostic(
            'high_supply',
            'warn',
            `Hög framledning (${supStr} °C)`,
            `Framledningen låg på ${supStr} °C${outPart} under jämn uppvärmning. Hög framledning sänker värmepumpens COP — kontrollera värmekurvan (${nibe.heatingCurve ?? '—'}) och flödet.`,
            now,
            nowIso,
            `${supStr} °C`,
            nibe.supplyTemp,
          )
        ) {
          changed = true;
        }
      }
    } else {
      this.highSupplySince = null;
    }

    // E) Active NIBE Alarm (immediate)
    if (nibe.alarmActive) {
      const codeStr = nibe.alarmCode != null ? `Kod ${nibe.alarmCode}` : 'Aktivt larm';
      if (
        this.upsertDiagnostic(
          'alarm',
          'alert',
          `NIBE-larm aktivt${nibe.alarmCode != null ? ` (kod ${nibe.alarmCode})` : ''}`,
          'Värmepumpen rapporterade ett aktivt larm. Kontrollera NIBE-displayen eller myUplink för detaljer och återställning.',
          now,
          nowIso,
          codeStr,
        )
      ) {
        changed = true;
      }
    }

    // F) Elpatron activation (immediate on start, updates peak kW while active)
    if (
      (elpatronStartedNow || (nibe.electricalAdditionKw != null && nibe.electricalAdditionKw > 0.05)) &&
      nibe.electricalAdditionKw != null &&
      nibe.electricalAdditionKw > 0.05
    ) {
      const kwStr = fmt1(nibe.electricalAdditionKw);
      const pricePart =
        currentPriceSek != null ? ` vid ${currentPriceSek.toFixed(2).replace('.', ',')} kr/kWh` : '';
      const dmPart =
        nibe.degreeMinutes != null ? ` (${Math.round(nibe.degreeMinutes)} GM)` : '';
      if (
        this.upsertDiagnostic(
          'elpatron',
          'alert',
          `Elpatron körde (${kwStr} kW)`,
          `Tillskottsvärme aktiverades i läge ${nibe.operatingMode || 'Uppvärmning'}${pricePart}${dmPart}. Direktel kostar 3–4× mer per kWh än kompressorn.`,
          now,
          nowIso,
          `${kwStr} kW`,
          nibe.electricalAdditionKw,
        )
      ) {
        changed = true;
      }
    }

    return changed;
  }

  getDiagnostics(): NibeDiagnosticAlert[] {
    return this.state.diagnostics.map((a) => ({ ...a }));
  }

  acknowledgeDiagnostics(id?: string): NibeDiagnosticAlert[] {
    let changed = false;
    for (const alert of this.state.diagnostics) {
      if (!alert.acknowledged && (!id || alert.id === id)) {
        alert.acknowledged = true;
        changed = true;
      }
    }
    if (changed) this.save();
    return this.getDiagnostics();
  }

  getHistory(): NibeHistorySample[] {
    return [...this.state.samples];
  }

  getLongHistory(): NibeHistorySample[] {
    return [...this.state.hourlySamples];
  }

  getEnergyOverview(nibe: NibeTelemetry): NibeEnergyOverview {
    const todayKey = localDateKey(Date.now());
    const today = this.state.dailyEnergy[todayKey]
      ? { ...this.state.dailyEnergy[todayKey] }
      : emptyDailyEnergy(todayKey);

    const allDaily = Object.values(this.state.dailyEnergy)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-30);

    if (!allDaily.some((d) => d.date === todayKey)) {
      allDaily.push(today);
    }

    const last7 = allDaily.slice(-7);
    const last7DaysTotal = last7.reduce(
      (acc, d) => ({
        heatingKwh: r2(acc.heatingKwh + d.heatingKwh),
        hotWaterKwh: r2(acc.hotWaterKwh + d.hotWaterKwh),
        standbyKwh: r2(acc.standbyKwh + d.standbyKwh),
        elpatronKwh: r2(acc.elpatronKwh + d.elpatronKwh),
        totalKwh: r2(acc.totalKwh + d.totalKwh),
        heatingCostSek: r2(acc.heatingCostSek + d.heatingCostSek),
        hotWaterCostSek: r2(acc.hotWaterCostSek + d.hotWaterCostSek),
        standbyCostSek: r2(acc.standbyCostSek + d.standbyCostSek),
        elpatronCostSek: r2(acc.elpatronCostSek + d.elpatronCostSek),
        totalCostSek: r2(acc.totalCostSek + d.totalCostSek),
      }),
      {
        heatingKwh: 0,
        hotWaterKwh: 0,
        standbyKwh: 0,
        elpatronKwh: 0,
        totalKwh: 0,
        heatingCostSek: 0,
        hotWaterCostSek: 0,
        standbyCostSek: 0,
        elpatronCostSek: 0,
        totalCostSek: 0,
      },
    );

    return {
      today,
      last7DaysTotal,
      daily: allDaily,
      estimatedPowerW: estimateNibeElectricalPowerW(nibe),
      trackingSince: this.state.trackingSince,
    };
  }

  getEfficiency(nibe: NibeTelemetry): NibeEfficiency | null {
    const c = nibe.energyCounters ?? null;
    const days = this.state.energyCounterDays;
    const keys = Object.keys(days).sort();
    if (!c && keys.length === 0) return null;

    const cop = (p: number | null | undefined, u: number | null | undefined, minUsed = 0.5) =>
      p != null && u != null && u >= minUsed && p > 0 ? Number((p / u).toFixed(2)) : null;

    const dayProd = (d: { p0: number; p1: number; accP?: number }) =>
      r2(Math.max(d.accP ?? 0, Math.max(0, d.p1 - d.p0)));
    const dayUsed = (d: { c0: number; c1: number; accC?: number }) =>
      r2(Math.max(d.accC ?? 0, Math.max(0, d.c1 - d.c0)));

    const now = new Date();
    const todayKey = localDateKey(now.getTime());
    const today = days[todayKey];
    const producedToday = today ? dayProd(today) : null;
    const usedToday = today ? dayUsed(today) : null;

    // Current ISO week (Monday..today)
    const dayOfWeek = (now.getDay() + 6) % 7; // 0 = Monday .. 6 = Sunday
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dayOfWeek);
    const mondayKey = localDateKey(monday.getTime());
    // ISO week number (Thursday rule)
    const thu = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 3);
    const jan1 = new Date(thu.getFullYear(), 0, 1);
    const weekNumber = Math.ceil(((thu.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);

    const weekDays = keys.filter((k) => k >= mondayKey).map((k) => days[k]);
    const producedWeek = weekDays.length
      ? r2(weekDays.reduce((s, d) => s + dayProd(d), 0))
      : null;
    const usedWeek = weekDays.length
      ? r2(weekDays.reduce((s, d) => s + dayUsed(d), 0))
      : null;

    // Current calendar month (YYYY-MM)
    const monthKey = todayKey.slice(0, 7);
    const monthDays = keys.filter((k) => k.startsWith(monthKey)).map((k) => days[k]);
    const producedMonth = monthDays.length
      ? r2(monthDays.reduce((s, d) => s + dayProd(d), 0))
      : null;
    const usedMonth = monthDays.length
      ? r2(monthDays.reduce((s, d) => s + dayUsed(d), 0))
      : null;

    const last7 = keys.slice(-7).map((k) => days[k]);
    const produced7d = last7.length
      ? r2(last7.reduce((s, d) => s + dayProd(d), 0))
      : null;
    const used7d = last7.length
      ? r2(last7.reduce((s, d) => s + dayUsed(d), 0))
      : null;

    // Per-day context from hourly samples (min GM, avg outdoor)
    const dayCtx = new Map<string, { minDm: number | null; outSum: number; outN: number }>();
    for (const s of this.state.hourlySamples) {
      const ms = Date.parse(s.t);
      if (!Number.isFinite(ms)) continue;
      const k = localDateKey(ms);
      const ctx = dayCtx.get(k) ?? { minDm: null, outSum: 0, outN: 0 };
      if (s.degreeMinutes != null) {
        ctx.minDm = ctx.minDm == null ? s.degreeMinutes : Math.min(ctx.minDm, s.degreeMinutes);
      }
      if (s.outdoorTemp != null) {
        ctx.outSum += s.outdoorTemp;
        ctx.outN += 1;
      }
      dayCtx.set(k, ctx);
    }

    const daily: NibeEfficiencyDay[] = keys.slice(-14).map((k) => {
      const d = days[k];
      const producedKwh = dayProd(d);
      const usedKwh = dayUsed(d);
      const ctx = dayCtx.get(k);
      return {
        date: k,
        producedKwh,
        usedKwh,
        cop: cop(producedKwh, usedKwh, 0.2),
        elpatronKwh: r2(this.state.dailyEnergy[k]?.elpatronKwh ?? 0),
        minDegreeMinutes: ctx?.minDm != null ? Math.round(ctx.minDm) : null,
        avgOutdoorTemp: ctx && ctx.outN > 0 ? Number((ctx.outSum / ctx.outN).toFixed(1)) : null,
      };
    });

    return {
      producedTodayKwh: producedToday,
      usedTodayKwh: usedToday,
      copToday: cop(producedToday, usedToday, 0.2),
      weekNumber,
      producedWeekKwh: producedWeek,
      usedWeekKwh: usedWeek,
      copWeek: cop(producedWeek, usedWeek, 0.2),
      monthKey,
      producedMonthKwh: producedMonth,
      usedMonthKwh: usedMonth,
      copMonth: cop(producedMonth, usedMonth, 0.2),
      produced7dKwh: produced7d,
      used7dKwh: used7d,
      cop7d: cop(produced7d, used7d, 0.2),
      producedLastHourKwh: c?.producedLastHourKwh ?? null,
      usedLastHourKwh: c?.usedLastHourKwh ?? null,
      copLastHour: cop(c?.producedLastHourKwh, c?.usedLastHourKwh, 0.1),
      producedPowerKw: c?.producedPowerKw ?? null,
      usedPowerKw: c?.usedPowerKw ?? null,
      copNow: cop(c?.producedPowerKw, c?.usedPowerKw, 0.2),
      copLifetime: cop(c?.lifetimeProducedKwh, c?.lifetimeUsedKwh, 10),
      lifetimeProducedKwh: c?.lifetimeProducedKwh ?? null,
      lifetimeUsedKwh: c?.lifetimeUsedKwh ?? null,
      daily,
    };
  }

  getSummary(): {
    elpatronMinutesToday: number;
    elpatronKwhToday: number;
    recentElpatronEvents: NibeElpatronEvent[];
  } {
    const todayPrefix = localDateKey(Date.now());
    const list: NibeElpatronEvent[] = [];

    if (this.state.activeEvent) {
      const durationMinutes = Math.max(
        1,
        Math.round((Date.now() - Date.parse(this.state.activeEvent.startedAt)) / 60_000),
      );
      list.push({
        startedAt: this.state.activeEvent.startedAt,
        endedAt: null,
        durationMinutes,
        maxKw: this.state.activeEvent.maxKw,
        estimatedKwh: Number(this.state.activeEvent.estimatedKwh.toFixed(2)),
        mode: this.state.activeEvent.mode,
      });
    }

    list.push(...this.state.events);

    let minsToday = 0;
    let kwhToday = 0;
    for (const ev of list) {
      if (localDateKey(Date.parse(ev.startedAt)) === todayPrefix) {
        minsToday += ev.durationMinutes;
        kwhToday += ev.estimatedKwh;
      }
    }

    return {
      elpatronMinutesToday: minsToday,
      elpatronKwhToday: Number(kwhToday.toFixed(2)),
      recentElpatronEvents: list.slice(0, 8),
    };
  }
}
