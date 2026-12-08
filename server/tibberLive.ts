import WebSocket from 'ws';
import type { LiveMeasurement, PowerSample } from '../shared/types.js';

type LiveListener = (measurement: LiveMeasurement) => void;

const MAX_HISTORY = 90;
const USER_AGENT = 'HomeEnergyPanel/1.0.0';

export class TibberPulseManager {
  private ws: WebSocket | null = null;
  private token = '';
  private homeId = '';
  private wsUrl = '';
  private connected = false;
  private latest: LiveMeasurement | null = null;
  private history: PowerSample[] = [];
  private listeners = new Set<LiveListener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private stopped = false;

  public start(token: string, homeId: string, wsUrl: string): void {
    if (this.token === token && this.homeId === homeId && this.ws) {
      return;
    }
    this.stop();
    this.stopped = false;
    this.token = token;
    this.homeId = homeId;
    this.wsUrl = wsUrl;
    this.reconnectAttempt = 0;
    this.connect();
  }

  public stop(): void {
    this.stopped = true;
    this.connected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  public isConnected(): boolean {
    return this.connected;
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
      const ws = new WebSocket(this.wsUrl, 'graphql-transport-ws', {
        headers: {
          'User-Agent': USER_AGENT,
        },
      });
      this.ws = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'connection_init',
            payload: { token: this.token },
          }),
        );
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'connection_ack') {
            this.connected = true;
            this.reconnectAttempt = 0;
            this.sendSubscribe(ws);
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', payload: msg.payload }));
          } else if (msg.type === 'next' && msg.payload?.data?.liveMeasurement) {
            this.handleMeasurement(msg.payload.data.liveMeasurement);
          } else if (msg.type === 'error') {
            console.warn('[TibberPulse] Subscription error:', JSON.stringify(msg.payload));
          } else if (msg.type === 'complete') {
            ws.close();
          }
        } catch (err) {
          console.warn('[TibberPulse] Failed to parse message:', err);
        }
      });

      ws.on('close', () => {
        this.connected = false;
        this.ws = null;
        this.scheduleReconnect();
      });

      ws.on('error', (err) => {
        console.warn('[TibberPulse] WebSocket error:', err.message);
        this.connected = false;
      });
    } catch (err) {
      console.warn('[TibberPulse] Failed to create WebSocket:', err);
      this.scheduleReconnect();
    }
  }

  private sendSubscribe(ws: WebSocket): void {
    const query = `
      subscription {
        liveMeasurement(homeId: "${this.homeId}") {
          timestamp
          power
          powerProduction
          minPower
          averagePower
          maxPower
          accumulatedConsumption
          accumulatedCost
          accumulatedProduction
          currency
          currentL1
          currentL2
          currentL3
          voltagePhase1
          voltagePhase2
          voltagePhase3
        }
      }
    `;

    ws.send(
      JSON.stringify({
        id: '1',
        type: 'subscribe',
        payload: { query },
      }),
    );
  }

  private handleMeasurement(raw: any): void {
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
    this.history.push({ timestamp: measurement.timestamp, power: measurement.power });
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    }

    for (const listener of this.listeners) {
      listener(measurement);
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = Math.min(60_000, 5_000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
