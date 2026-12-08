import fs from 'node:fs';
import path from 'node:path';
import type { NibeElpatronEvent, NibeTelemetry } from '../shared/types.js';

interface PersistedHistory {
  activeEvent: {
    startedAt: string;
    lastSeenAt: string;
    maxKw: number;
    estimatedKwh: number;
    mode: string;
  } | null;
  events: NibeElpatronEvent[];
}

const MAX_EVENTS = 25;

export class NibeElpatronTracker {
  private readonly filePath: string;
  private state: PersistedHistory = { activeEvent: null, events: [] };

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'nibe-history.json');
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as PersistedHistory;
        if (parsed && Array.isArray(parsed.events)) {
          this.state = {
            activeEvent: parsed.activeEvent ?? null,
            events: parsed.events.slice(0, MAX_EVENTS),
          };
        }
      }
    } catch {
      this.state = { activeEvent: null, events: [] };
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
    if (!nibe.connected || nibe.electricalAdditionKw == null) return;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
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
        this.save();
      } else {
        const lastMs = Date.parse(this.state.activeEvent.lastSeenAt);
        const dtHours = Math.max(0, Math.min(0.25, (now - lastMs) / 3_600_000));
        this.state.activeEvent.lastSeenAt = nowIso;
        this.state.activeEvent.maxKw = Number(Math.max(this.state.activeEvent.maxKw, kw).toFixed(2));
        this.state.activeEvent.estimatedKwh = Number(
          (this.state.activeEvent.estimatedKwh + kw * dtHours).toFixed(3),
        );
        // Prefer 'Varmvatten' or 'Uppvärmning' if mode changes mid-run
        if (mode === 'Varmvatten' || mode === 'Uppvärmning') {
          this.state.activeEvent.mode = mode;
        }
        this.save();
      }
    } else if (this.state.activeEvent) {
      const startMs = Date.parse(this.state.activeEvent.startedAt);
      const endMs = now;
      const durationMinutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
      const finished: NibeElpatronEvent = {
        startedAt: this.state.activeEvent.startedAt,
        endedAt: nowIso,
        durationMinutes,
        maxKw: this.state.activeEvent.maxKw,
        estimatedKwh: Number(
          Math.max(
            this.state.activeEvent.estimatedKwh,
            (this.state.activeEvent.maxKw * durationMinutes) / 60 * 0.7,
          ).toFixed(2),
        ),
        mode: this.state.activeEvent.mode,
      };
      this.state.events = [finished, ...this.state.events].slice(0, MAX_EVENTS);
      this.state.activeEvent = null;
      this.save();
    }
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
