import WebSocket from 'ws';
import type { LiveMeasurement, PowerSample } from '../shared/types.js';

type LiveListener = (measurement: LiveMeasurement) => void;

const MAX_HISTORY = 90;
const USER_AGENT = 'HomeEnergyPanel/1.0.0 com.tibber/1.8.3';

export class TibberPulseManager {
  private ws: WebSocket | null = null;
  private token = '';
  private homeId = '';
  private wsUrl = '';
  private connected = false;
  private messageCount = 0;
  private lastError: string | null = null;
  private latest: LiveMeasurement | null = null;
  private history: PowerSample[] = [];
  private listeners = new Set<LiveListener>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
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
            this.lastError = null;
            this.reconnectAttempt = 0;
            console.log('[TibberPulse] connection_ack received, subscribing to liveMeasurement');
            this.sendSubscribe(ws);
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
