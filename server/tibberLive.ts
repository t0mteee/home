import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { LiveMeasurement, PowerSample } from '../shared/types.js';

type LiveListener = (measurement: LiveMeasurement) => void;

const MAX_HISTORY = 90;
const USER_AGENT = 'HomeEnergyPanel/1.0.0 com.tibber/1.8.3';

export interface PulseHourlyBucket {
  hourStartIso: string; // Top-of-hour ISO (UTC)
  hourEndIso: string;
  boughtKwh: number;
  soldKwh: number;
  startAccCons: number | null;
  endAccCons: number | null;
  startAccProd: number | null;
  endAccProd: number | null;
  samples: number;
}

export class TibberPulseManager {
  private ws: WebSocket | null = null;
  private token = '';
  private homeId = '';
  private wsUrl = '';
  private connected = false;
  private connectedAt = 0;
  private lastMessageAt = 0;
  private messageCount = 0;
  private lastError: string | null = null;
  private latest: LiveMeasurement | null = null;
  private history: PowerSample[] = [];
  private listeners = new Set<LiveListener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;

  // Hourly accumulator persisted to .data/pulse-hourly.json so chart never lags 2-3h behind live!
  private readonly hourlyFile: string | null;
  private hourlyBuckets = new Map<string, PulseHourlyBucket>();
  private lastSampleMs = 0;
  private lastPersistMs = 0;

  constructor(dataDir?: string) {
    this.hourlyFile = dataDir ? path.join(dataDir, 'pulse-hourly.json') : null;
    this.loadHourlyBuckets();
  }

  private loadHourlyBuckets() {
    if (!this.hourlyFile) return;
    try {
      if (!fs.existsSync(this.hourlyFile)) return;
      const arr = JSON.parse(fs.readFileSync(this.hourlyFile, 'utf-8')) as PulseHourlyBucket[];
      if (!Array.isArray(arr)) return;
      const cutoff = Date.now() - 48 * 3600_000;
      for (const b of arr) {
        if (b?.hourStartIso && Date.parse(b.hourStartIso) >= cutoff) {
          this.hourlyBuckets.set(b.hourStartIso, b);
        }
      }
    } catch {
      // ignore
    }
  }

  private saveHourlyBuckets(force = false) {
    if (!this.hourlyFile) return;
    const now = Date.now();
    if (!force && now - this.lastPersistMs < 30_000) return;
    this.lastPersistMs = now;
    try {
      const cutoff = now - 48 * 3600_000;
      const list = Array.from(this.hourlyBuckets.values())
        .filter((b) => Date.parse(b.hourStartIso) >= cutoff)
        .sort((a, b) => a.hourStartIso.localeCompare(b.hourStartIso));
      fs.mkdirSync(path.dirname(this.hourlyFile), { recursive: true });
      fs.writeFileSync(this.hourlyFile, JSON.stringify(list, null, 2), 'utf-8');
    } catch {
      // non-fatal
    }
  }

  private recordHourlyPulse(m: LiveMeasurement) {
    const tsMs = Date.parse(m.timestamp) || Date.now();
    const dtHours =
      this.lastSampleMs > 0
        ? Math.max(0, Math.min(0.02, (tsMs - this.lastSampleMs) / 3_600_000))
        : 0;
    this.lastSampleMs = tsMs;

    const d = new Date(tsMs);
    d.setMinutes(0, 0, 0);
    const hourStartIso = d.toISOString();
    const hourEndIso = new Date(d.getTime() + 3600_000).toISOString();

    let bucket = this.hourlyBuckets.get(hourStartIso);
    if (!bucket) {
      bucket = {
        hourStartIso,
        hourEndIso,
        boughtKwh: 0,
        soldKwh: 0,
        startAccCons: m.accumulatedConsumption,
        endAccCons: m.accumulatedConsumption,
        startAccProd: m.accumulatedProduction ?? null,
        endAccProd: m.accumulatedProduction ?? null,
        samples: 0,
      };
      this.hourlyBuckets.set(hourStartIso, bucket);
    }

    bucket.samples += 1;

    // Prefer exact delta of Tibber's daily accumulated meters when available within the hour
    if (m.accumulatedConsumption != null) {
      if (bucket.startAccCons == null || m.accumulatedConsumption < bucket.startAccCons) {
        bucket.startAccCons = m.accumulatedConsumption;
      }
      bucket.endAccCons = m.accumulatedConsumption;
      const diff = bucket.endAccCons - bucket.startAccCons;
      if (diff >= 0 && diff < 25) {
        bucket.boughtKwh = Number(Math.max(bucket.boughtKwh, diff).toFixed(3));
      }
    } else if (dtHours > 0 && m.power > 0) {
      bucket.boughtKwh = Number((bucket.boughtKwh + (m.power / 1000) * dtHours).toFixed(3));
    }

    if (m.accumulatedProduction != null) {
      if (bucket.startAccProd == null || m.accumulatedProduction < bucket.startAccProd) {
        bucket.startAccProd = m.accumulatedProduction;
      }
      bucket.endAccProd = m.accumulatedProduction;
      const diff = bucket.endAccProd - bucket.startAccProd;
      if (diff >= 0 && diff < 25) {
        bucket.soldKwh = Number(Math.max(bucket.soldKwh, diff).toFixed(3));
      }
    } else if (dtHours > 0 && (m.powerProduction ?? 0) > 0) {
      bucket.soldKwh = Number(
        (bucket.soldKwh + ((m.powerProduction ?? 0) / 1000) * dtHours).toFixed(3),
      );
    }

    this.saveHourlyBuckets(false);
  }

  public getHourlyBuckets(): PulseHourlyBucket[] {
    return Array.from(this.hourlyBuckets.values()).sort((a, b) =>
      a.hourStartIso.localeCompare(b.hourStartIso),
    );
  }

  public start(token: string, homeId: string, wsUrl: string, forceReconnect = false): void {
    const isHealthy =
      this.token === token &&
      this.homeId === homeId &&
      this.wsUrl === wsUrl &&
      this.ws != null &&
      this.ws.readyState === WebSocket.OPEN &&
      this.isConnected();

    if (isHealthy && !forceReconnect) {
      return;
    }
    this.stop();
    this.stopped = false;
    this.token = token;
    this.homeId = homeId;
    this.wsUrl = wsUrl;
    this.reconnectAttempt = 0;
    this.lastError = null;
    this.connect();
  }

  public stop(): void {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  public isConnected(): boolean {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const now = Date.now();
    // Require a fresh liveMeasurement within 90s (or within 60s of initial connect)
    if (this.lastMessageAt > 0) {
      return now - this.lastMessageAt < 90_000;
    }
    return now - this.connectedAt < 60_000;
  }

  public getMessageCount(): number {
    return this.messageCount;
  }

  public getLastError(): string | null {
    return this.lastError;
  }

  public getLatest(): LiveMeasurement | null {
    return this.latest;
  }

  public getHistory(): PowerSample[] {
    return [...this.history];
  }

  public subscribe(listener: LiveListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private connect(): void {
    if (this.stopped || !this.token || !this.homeId || !this.wsUrl) return;

    try {
      console.log(`[TibberPulse] Connecting to ${this.wsUrl} for home ${this.homeId}`);
      const ws = new WebSocket(this.wsUrl, 'graphql-transport-ws', {
        headers: {
          'User-Agent': USER_AGENT,
          Authorization: `Bearer ${this.token}`,
        },
      });
      this.ws = ws;

      ws.on('open', () => {
        console.log('[TibberPulse] Socket open, sending connection_init');
        ws.send(
          JSON.stringify({
            type: 'connection_init',
            payload: { token: this.token },
          }),
        );

        this.ackTimer = setTimeout(() => {
          if (!this.connected) {
            this.lastError = 'Ingen connection_ack från Tibber WebSocket inom 12s';
            console.warn('[TibberPulse]', this.lastError);
            ws.close();
          }
        }, 12_000);
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'connection_ack') {
            if (this.ackTimer) {
              clearTimeout(this.ackTimer);
              this.ackTimer = null;
            }
            this.connected = true;
            this.connectedAt = Date.now();
            this.lastError = null;
            this.reconnectAttempt = 0;
            console.log('[TibberPulse] connection_ack received, subscribing to liveMeasurement');
            this.sendSubscribe(ws);
            this.startWatchdog(ws);
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', payload: msg.payload }));
          } else if (
            (msg.type === 'next' || msg.type === 'data') &&
            msg.payload?.data?.liveMeasurement
          ) {
            this.handleMeasurement(msg.payload.data.liveMeasurement);
          } else if (msg.type === 'error' || msg.type === 'connection_error') {
            const detail = JSON.stringify(msg.payload ?? msg).slice(0, 220);
            this.lastError = `Tibber WS fel: ${detail}`;
            console.warn('[TibberPulse]', this.lastError);
          } else if (msg.type === 'complete') {
            console.warn('[TibberPulse] Server completed subscription, reconnecting');
            ws.close();
          }
        } catch (err) {
          console.warn('[TibberPulse] Failed to parse message:', err);
        }
      });

      ws.on('close', (code, reasonBuf) => {
        const reason = reasonBuf?.toString() || '';
        if (this.ackTimer) {
          clearTimeout(this.ackTimer);
          this.ackTimer = null;
        }
        if (this.watchdogTimer) {
          clearInterval(this.watchdogTimer);
          this.watchdogTimer = null;
        }
        if (code !== 1000 && !this.lastError) {
          this.lastError = `Tibber Pulse frånkopplad (kod ${code}${reason ? `: ${reason}` : ''})`;
        }
        console.warn(`[TibberPulse] Closed (code=${code}${reason ? `, reason=${reason}` : ''})`);
        this.connected = false;
        this.ws = null;
        this.scheduleReconnect();
      });

      ws.on('error', (err) => {
        this.lastError = `Tibber Pulse anslutningsfel: ${err.message}`;
        console.warn('[TibberPulse] WebSocket error:', err.message);
        this.connected = false;
      });
    } catch (err) {
      this.lastError = `Tibber Pulse kunde inte startas: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[TibberPulse] Failed to create WebSocket:', err);
      this.scheduleReconnect();
    }
  }

  private startWatchdog(ws: WebSocket): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.watchdogTimer = setInterval(() => {
      if (this.stopped || this.ws !== ws) {
        if (this.watchdogTimer) {
          clearInterval(this.watchdogTimer);
          this.watchdogTimer = null;
        }
        return;
      }

      const now = Date.now();
      const refTime = this.lastMessageAt > this.connectedAt ? this.lastMessageAt : this.connectedAt;
      const silentMs = now - refTime;

      if (silentMs >= 90_000) {
        this.lastError = 'Tibber Pulse tystnade (>90s utan mätvärde) — återansluter...';
        console.warn('[TibberPulse] Stale stream detected (>90s silent), terminating & reconnecting');
        this.connected = false;
        if (this.watchdogTimer) {
          clearInterval(this.watchdogTimer);
          this.watchdogTimer = null;
        }
        try {
          ws.removeAllListeners();
          ws.terminate();
        } catch {
          // ignore
        }
        this.ws = null;
        this.scheduleReconnect();
      } else if (silentMs >= 45_000 && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'ping' }));
          ws.ping();
        } catch {
          // ignore; next watchdog tick will terminate if still silent
        }
      }
    }, 15_000);
  }

  private sendSubscribe(ws: WebSocket): void {
    const query =
      'subscription ($homeId: ID!) { liveMeasurement(homeId: $homeId) { timestamp power powerProduction minPower averagePower maxPower accumulatedConsumption accumulatedCost accumulatedProduction currency currentL1 currentL2 currentL3 voltagePhase1 voltagePhase2 voltagePhase3 } }';

    ws.send(
      JSON.stringify({
        id: '1',
        type: 'subscribe',
        payload: {
          query,
          variables: { homeId: this.homeId },
          extensions: {},
        },
      }),
    );
  }

  private handleMeasurement(raw: any): void {
    this.messageCount += 1;
    this.lastMessageAt = Date.now();
    this.lastError = null;
    if (this.messageCount === 1) {
      console.log(`[TibberPulse] First live measurement received: ${raw.power} W`);
    }

    const measurement: LiveMeasurement = {
      timestamp: raw.timestamp ?? new Date().toISOString(),
      power: Number(raw.power ?? 0),
      powerProduction: raw.powerProduction != null ? Number(raw.powerProduction) : 0,
      minPower: raw.minPower != null ? Number(raw.minPower) : null,
      averagePower: raw.averagePower != null ? Number(raw.averagePower) : null,
      maxPower: raw.maxPower != null ? Number(raw.maxPower) : null,
      accumulatedConsumption:
        raw.accumulatedConsumption != null ? Number(raw.accumulatedConsumption) : null,
      accumulatedCost: raw.accumulatedCost != null ? Number(raw.accumulatedCost) : null,
      accumulatedProduction:
        raw.accumulatedProduction != null ? Number(raw.accumulatedProduction) : null,
      currency: raw.currency ?? 'SEK',
      currentL1: raw.currentL1 != null ? Number(raw.currentL1) : null,
      currentL2: raw.currentL2 != null ? Number(raw.currentL2) : null,
      currentL3: raw.currentL3 != null ? Number(raw.currentL3) : null,
      voltagePhase1: raw.voltagePhase1 != null ? Number(raw.voltagePhase1) : null,
      voltagePhase2: raw.voltagePhase2 != null ? Number(raw.voltagePhase2) : null,
      voltagePhase3: raw.voltagePhase3 != null ? Number(raw.voltagePhase3) : null,
    };

    this.latest = measurement;
    const netPower = Math.round(measurement.power - (measurement.powerProduction ?? 0));
    this.history.push({ timestamp: measurement.timestamp, power: netPower });
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    }

    this.recordHourlyPulse(measurement);

    for (const listener of this.listeners) {
      listener(measurement);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(60_000, 5_000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
