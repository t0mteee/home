import fs from 'node:fs';
import path from 'node:path';
import type {
  NibeDailyEnergy,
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
}

const MAX_EVENTS = 40;
const MAX_SAMPLES = 720; // ~48h at 4 min or 24h at 2 min
const MAX_HOURLY_SAMPLES = 720; // 30 days * 24h
const MAX_DAILY_ENERGY_DAYS = 90;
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
  };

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

  recordSample(nibe: NibeTelemetry, currentPriceSek: number | null = null) {
    if (!nibe.connected) return;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let dirty = false;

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

    if (dirty) this.save();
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
