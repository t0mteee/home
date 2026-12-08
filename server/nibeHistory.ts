import fs from 'node:fs';
import path from 'node:path';
import type { NibeElpatronEvent, NibeHistorySample, NibeTelemetry } from '../shared/types.js';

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
}

const MAX_EVENTS = 40;
const MAX_SAMPLES = 720; // ~48h at 4 min or 24h at 2 min
const MAX_HOURLY_SAMPLES = 720; // 30 days * 24h
const MIN_SAMPLE_GAP_MS = 2 * 60_000;

function avgNullable(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Number(((a + b) / 2).toFixed(1));
}

export class NibeElpatronTracker {
  private readonly filePath: string;
  private state: PersistedHistory = {
    activeEvent: null,
    events: [],
    samples: [],
    hourlySamples: [],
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
        };
      }
    } catch {
      this.state = { activeEvent: null, events: [], samples: [], hourlySamples: [] };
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

  recordSample(nibe: NibeTelemetry) {
    if (!nibe.connected) return;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let dirty = false;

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
    };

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
    }

    // 3. Track elpatron activation start/stop events
    if (nibe.electricalAdditionKw != null) {
      const kw = nibe.electricalAdditionKw;
      const isActive = kw > 0.05;
      const mode = nibe.operatingMode || 'Uppvärmning';

      if (isActive) {
        if (!this.state.activeEvent) {
          this.state.activeEvent = {
            startedAt: nowIso,
            lastSeenAt: nowIso,
            maxKw: kw,
            estimatedKwh: 0,
            mode,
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
          if (mode === 'Varmvatten' || mode === 'Uppvärmning') {
            this.state.activeEvent.mode = mode;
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

  getSummary(): {
    elpatronMinutesToday: number;
    elpatronKwhToday: number;
    recentElpatronEvents: NibeElpatronEvent[];
  } {
    const todayPrefix = new Date().toISOString().slice(0, 10);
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
      if (ev.startedAt.startsWith(todayPrefix)) {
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
