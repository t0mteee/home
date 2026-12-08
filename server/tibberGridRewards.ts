import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { GridRewardEvent, TibberGridRewards } from '../shared/types.js';
import type { AppConfig } from './config.js';

const APP_LOGIN_URL = 'https://app.tibber.com/v1/login.credentials';
const APP_GQL_URL = 'https://app.tibber.com/v4/gql';
const APP_WS_URL = 'wss://app.tibber.com/v4/gql/ws';
const APP_USER_AGENT = 'Tibber/24.12.0 (Android; HomeEnergy)';

const STATE_TRANSLATIONS: Record<string, string> = {
  DELIVERING: 'Levererar stödtjänst',
  ACTIVE: 'Levererar stödtjänst',
  AVAILABLE: 'Redo för Grid Rewards',
  READY: 'Redo för Grid Rewards',
  UNAVAILABLE: 'Ej tillgänglig',
  PAUSED: 'Pausad',
  DISABLED: 'Avstängd',
};

const REASON_TRANSLATIONS: Record<string, string> = {
  excess: 'Överskott i nätet (belönad laddning)',
  shortage: 'Effektbrist i nätet (pausar laddning)',
  EXCESS: 'Överskott i nätet (belönad laddning)',
  SHORTAGE: 'Effektbrist i nätet (pausar laddning)',
};

function translateState(raw: string | null | undefined, delivering: boolean): string {
  if (delivering) return 'Levererar stödtjänst';
  if (!raw) return 'Ansluten';
  return STATE_TRANSLATIONS[raw.toUpperCase()] ?? raw;
}

function translateReason(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return REASON_TRANSLATIONS[raw] ?? REASON_TRANSLATIONS[raw.toLowerCase()] ?? raw;
}

interface PersistedJwt {
  email: string;
  token: string;
  fetchedAt: number;
}

interface PersistedGridRewardsHistory {
  rewardCurrentMonth: number | null;
  rewardAllTime: number | null;
  currency: string;
  activeEvent: { startedAt: string; reason: string | null } | null;
  events: GridRewardEvent[];
  monthlyTotals: Record<string, number>;
}

function getCurrentMonthKey(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export class TibberGridRewardsClient {
  private readonly config: AppConfig;
  private readonly jwtFile: string;
  private readonly historyFile: string;
  private jwt: string | null = null;
  private jwtFetchedAt = 0;
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private rateLimitedUntil = 0;
  private lastAttemptAt = 0;
  private lastRewardQueryAt = 0;
  private history: PersistedGridRewardsHistory = {
    rewardCurrentMonth: null,
    rewardAllTime: null,
    currency: 'SEK',
    activeEvent: null,
    events: [],
    monthlyTotals: {},
  };
  private latest: TibberGridRewards;

  constructor(config: AppConfig) {
    this.config = config;
    this.jwtFile = path.join(config.dataDir, 'tibber-app-jwt.json');
    this.historyFile = path.join(config.dataDir, 'grid-rewards-history.json');
    this.loadPersistedJwt();
    this.loadHistory();
    const configured = this.isConfigured();
    this.latest = {
      configured,
      connected: false,
      delivering: false,
      state: configured ? 'Ansluter…' : 'Ej konfigurerad',
      stateReason: null,
      rewardCurrentMonth: this.history.rewardCurrentMonth,
      rewardAllTime: this.history.rewardAllTime,
      currency: this.history.currency || 'SEK',
      flexDevices: [],
      events: this.getEventsList(),
      monthlyHistory: this.getMonthlyHistory(),
      lastUpdated: null,
    };
  }

  private loadHistory() {
    try {
      if (!fs.existsSync(this.historyFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.historyFile, 'utf-8')) as Partial<PersistedGridRewardsHistory>;
      this.history = {
        rewardCurrentMonth: typeof parsed.rewardCurrentMonth === 'number' ? parsed.rewardCurrentMonth : null,
        rewardAllTime: typeof parsed.rewardAllTime === 'number' ? parsed.rewardAllTime : null,
        currency: typeof parsed.currency === 'string' ? parsed.currency : 'SEK',
        activeEvent: parsed.activeEvent ?? null,
        events: Array.isArray(parsed.events) ? parsed.events.slice(0, 50) : [],
        monthlyTotals:
          parsed.monthlyTotals && typeof parsed.monthlyTotals === 'object'
            ? parsed.monthlyTotals
            : {},
      };
    } catch {
      // ignore
    }
  }

  private saveHistory() {
    try {
      fs.mkdirSync(path.dirname(this.historyFile), { recursive: true });
      fs.writeFileSync(this.historyFile, JSON.stringify(this.history, null, 2), 'utf-8');
    } catch {
      // ignore
    }
  }

  private getMonthlyHistory(): Array<{ monthKey: string; amount: number; currency: string }> {
    const currency = this.history.currency || 'SEK';
    return Object.entries(this.history.monthlyTotals)
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, 12)
      .map(([monthKey, amount]) => ({ monthKey, amount, currency }));
  }

  private recordMonthReward(amount: number) {
    const rounded = Number(amount.toFixed(2));
    this.history.rewardCurrentMonth = rounded;
    this.history.monthlyTotals[getCurrentMonthKey()] = rounded;
  }

  private getEventsList(): GridRewardEvent[] {
    const out: GridRewardEvent[] = [];
    if (this.history.activeEvent) {
      out.push({
        startedAt: this.history.activeEvent.startedAt,
        endedAt: null,
        durationMinutes: Math.max(
          1,
          Math.round((Date.now() - Date.parse(this.history.activeEvent.startedAt)) / 60_000),
        ),
        reason: this.history.activeEvent.reason,
      });
    }
    out.push(...this.history.events);
    return out.slice(0, 12);
  }

  private recordDeliveringState(delivering: boolean, reason: string | null) {
    const nowIso = new Date().toISOString();
    if (delivering && !this.history.activeEvent) {
      this.history.activeEvent = { startedAt: nowIso, reason };
      this.saveHistory();
    } else if (!delivering && this.history.activeEvent) {
      const dur = Math.max(
        1,
        Math.round((Date.now() - Date.parse(this.history.activeEvent.startedAt)) / 60_000),
      );
      this.history.events = [
        {
          startedAt: this.history.activeEvent.startedAt,
          endedAt: nowIso,
          durationMinutes: dur,
          reason: this.history.activeEvent.reason || reason,
        },
        ...this.history.events,
      ].slice(0, 50);
      this.history.activeEvent = null;
      this.saveHistory();
    }
  }

  private loadPersistedJwt() {
    try {
      if (!fs.existsSync(this.jwtFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.jwtFile, 'utf-8')) as PersistedJwt;
      if (
        parsed?.token &&
        parsed.email === this.config.tibberAppEmail &&
        Date.now() - parsed.fetchedAt < 12 * 3600_000
      ) {
        this.jwt = parsed.token;
        this.jwtFetchedAt = parsed.fetchedAt;
      }
    } catch {
      // ignore
    }
  }

  private savePersistedJwt(token: string) {
    this.jwt = token;
    this.jwtFetchedAt = Date.now();
    try {
      fs.mkdirSync(path.dirname(this.jwtFile), { recursive: true });
      fs.writeFileSync(
        this.jwtFile,
        JSON.stringify(
          { email: this.config.tibberAppEmail, token, fetchedAt: this.jwtFetchedAt },
          null,
          2,
        ),
        { mode: 0o600 },
      );
    } catch {
      // ignore
    }
  }

  isConfigured(): boolean {
    return Boolean(this.config.tibberAppEmail && this.config.tibberAppPassword);
  }

  isConnected(): boolean {
    return this.latest.connected;
  }

  getLatest(): TibberGridRewards {
    return {
      ...this.latest,
      events: this.getEventsList(),
      monthlyHistory: this.getMonthlyHistory(),
    };
  }

  async resetAndRefresh(): Promise<TibberGridRewards> {
    this.jwt = null;
    this.jwtFetchedAt = 0;
    this.rateLimitedUntil = 0;
    this.lastAttemptAt = 0;
    this.lastRewardQueryAt = 0;
    try {
      if (fs.existsSync(this.jwtFile)) fs.unlinkSync(this.jwtFile);
    } catch {
      // ignore
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    const configured = this.isConfigured();
    this.latest = {
      configured,
      connected: false,
      delivering: false,
      state: configured ? 'Ansluter…' : 'Ej konfigurerad',
      stateReason: null,
      rewardCurrentMonth: this.history.rewardCurrentMonth,
      rewardAllTime: this.history.rewardAllTime,
      currency: this.history.currency || 'SEK',
      flexDevices: [],
      events: this.getEventsList(),
      monthlyHistory: this.getMonthlyHistory(),
      lastUpdated: null,
    };
    if (!configured) return this.getLatest();
    return this.refresh(true);
  }

  private async login(): Promise<string> {
    if (this.jwt && Date.now() - this.jwtFetchedAt < 6 * 3600_000) {
      return this.jwt;
    }

    const resp = await fetch(APP_LOGIN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': APP_USER_AGENT,
      },
      body: JSON.stringify({
        '@type': 'login',
        email: this.config.tibberAppEmail,
        password: this.config.tibberAppPassword,
      }),
    });

    if (resp.status === 429) {
      this.rateLimitedUntil = Date.now() + 15 * 60_000;
      throw new Error('Tillfällig hastighetsgräns hos Tibber (HTTP 429) — provar automatiskt igen om 15 min.');
    }

    if (!resp.ok) {
      throw new Error(`Tibber App-inloggning misslyckades (HTTP ${resp.status}). Kontrollera e-post & lösenord.`);
    }

    const json = (await resp.json()) as { token?: string };
    if (!json.token) {
      throw new Error('Tibber App-API returnerade ingen token.');
    }

    this.savePersistedJwt(json.token);
    return json.token;
  }

  private async queryAppGql<T>(token: string, query: string, variables?: Record<string, unknown>): Promise<T> {
    const resp = await fetch(APP_GQL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': APP_USER_AGENT,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (resp.status === 429) {
      this.rateLimitedUntil = Date.now() + 15 * 60_000;
      throw new Error('Tillfällig hastighetsgräns hos Tibber (HTTP 429) — provar automatiskt igen om 15 min.');
    }
    if (resp.status === 401) {
      this.jwt = null;
      throw new Error('Tibber App-token utgången (401)');
    }
    if (!resp.ok) {
      throw new Error(`Tibber App GQL HTTP ${resp.status}`);
    }

    const json = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> };
    if (json.errors?.length && !json.data) {
      throw new Error(json.errors[0].message);
    }
    return json.data as T;
  }

  async refresh(force = false): Promise<TibberGridRewards> {
    if (!this.isConfigured()) {
      return this.getLatest();
    }

    const now = Date.now();
    if (now < this.rateLimitedUntil) {
      const minsLeft = Math.max(1, Math.ceil((this.rateLimitedUntil - now) / 60_000));
      return {
        ...this.latest,
        events: this.getEventsList(),
        monthlyHistory: this.getMonthlyHistory(),
        error: `Väntar ut Tibbers hastighetsgräns (provar igen om ~${minsLeft} min).`,
      };
    }

    const minGap = this.latest.connected ? 15 * 60_000 : 5 * 60_000;
    if (!force && this.lastAttemptAt > 0 && now - this.lastAttemptAt < minGap) {
      return this.getLatest();
    }
    if (force && this.lastAttemptAt > 0 && now - this.lastAttemptAt < 60_000) {
      return this.getLatest();
    }

    this.lastAttemptAt = now;

    try {
      const token = await this.login();

      const homeData = await this.queryAppGql<{
        me?: {
          homes?: Array<{
            id: string;
            title?: string;
            electricVehicles?: Array<{ name?: string; shortName?: string }>;
          }>;
        };
      }>(
        token,
        `query {
          me {
            homes {
              id
              title
              electricVehicles { name shortName }
            }
          }
        }`,
      );

      const homes = homeData?.me?.homes ?? [];
      const selected =
        (this.config.tibberHomeId
          ? homes.find((h) => h.id === this.config.tibberHomeId)
          : null) ?? homes[0];

      if (!selected) {
        throw new Error('Hittade inget hem i Tibber App-kontot.');
      }

      const evNames = (selected.electricVehicles ?? [])
        .map((v) => v.shortName || v.name)
        .filter((x): x is string => Boolean(x));

      // Gently attempt once per hour to fetch monthly/total reward summary (non-fatal if Tibber renamed field)
      if (now - this.lastRewardQueryAt > 60 * 60_000) {
        this.lastRewardQueryAt = now;
        try {
          const gr = await this.queryAppGql<{
            me?: {
              home?: {
                gridRewards?: {
                  currentMonthReward?: number;
                  totalReward?: number;
                  currency?: string;
                };
              };
            };
          }>(
            token,
            `query ($homeId: String!) {
              me {
                home(id: $homeId) {
                  gridRewards {
                    currentMonthReward
                    totalReward
                    currency
                  }
                }
              }
            }`,
            { homeId: selected.id },
          );
          const info = gr?.me?.home?.gridRewards;
          if (info) {
            if (typeof info.currentMonthReward === 'number') {
              this.recordMonthReward(info.currentMonthReward);
            }
            if (typeof info.totalReward === 'number') {
              this.history.rewardAllTime = Number(info.totalReward.toFixed(2));
            }
            if (info.currency) this.history.currency = info.currency;
            this.saveHistory();
          }
        } catch {
          // Optional query; WS subscription also delivers rewards
        }
      }

      this.latest = {
        ...this.latest,
        configured: true,
        connected: true,
        state:
          this.latest.state === 'Ansluter…' || this.latest.state === 'Kunde inte ansluta'
            ? 'Redo för Grid Rewards'
            : this.latest.state,
        rewardCurrentMonth: this.history.rewardCurrentMonth,
        rewardAllTime: this.history.rewardAllTime,
        currency: this.history.currency || 'SEK',
        flexDevices: evNames.length ? evNames : this.latest.flexDevices,
        events: this.getEventsList(),
        monthlyHistory: this.getMonthlyHistory(),
        lastUpdated: new Date().toISOString(),
        error: undefined,
      };

      this.ensureWebSocket(token, selected.id);
      return this.getLatest();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kunde inte nå Tibber App-API';
      this.latest = {
        ...this.latest,
        configured: true,
        connected: false,
        state: this.rateLimitedUntil > Date.now() ? 'Pausad (429)' : 'Kunde inte ansluta',
        error: msg,
      };
      return this.getLatest();
    }
  }

  private ensureWebSocket(token: string, homeId: string) {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      const ws = new WebSocket(APP_WS_URL, 'graphql-transport-ws', {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': APP_USER_AGENT,
        },
      });
      this.ws = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'connection_init',
            payload: { token },
          }),
        );
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: string;
            payload?: { data?: { gridRewardStatus?: Record<string, unknown> } };
          };

          if (msg.type === 'connection_ack') {
            ws.send(
              JSON.stringify({
                id: 'grid-rewards-1',
                type: 'subscribe',
                payload: {
                  query: `subscription ($homeId: String!) {
                    gridRewardStatus(homeId: $homeId) {
                      delivering
                      state
                      reason
                      rewardCurrentMonth
                      rewardAllTime
                      currency
                    }
                  }`,
                  variables: { homeId },
                },
              }),
            );
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' }));
          } else if (msg.type === 'next' && msg.payload?.data?.gridRewardStatus) {
            const st = msg.payload.data.gridRewardStatus;
            const delivering = Boolean(st.delivering);
            const rawState = typeof st.state === 'string' ? st.state : null;
            const rawReason = typeof st.reason === 'string' ? st.reason : null;
            const reasonText = translateReason(rawReason);

            this.recordDeliveringState(delivering, reasonText);

            if (typeof st.rewardCurrentMonth === 'number') {
              this.recordMonthReward(st.rewardCurrentMonth);
              this.saveHistory();
            }
            if (typeof st.rewardAllTime === 'number') {
              this.history.rewardAllTime = Number(st.rewardAllTime.toFixed(2));
              this.saveHistory();
            }
            if (typeof st.currency === 'string') {
              this.history.currency = st.currency;
            }

            this.latest = {
              ...this.latest,
              configured: true,
              connected: true,
              delivering,
              state: translateState(rawState, delivering),
              stateReason: reasonText,
              rewardCurrentMonth: this.history.rewardCurrentMonth,
              rewardAllTime: this.history.rewardAllTime,
              currency: this.history.currency || 'SEK',
              events: this.getEventsList(),
              monthlyHistory: this.getMonthlyHistory(),
              lastUpdated: new Date().toISOString(),
              error: undefined,
            };
          }
        } catch {
          // ignore malformed ws frame
        }
      });

      ws.on('close', () => {
        this.ws = null;
        if (this.isConfigured() && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.refresh(false).catch(() => {});
          }, 5 * 60_000);
        }
      });

      ws.on('error', () => {
        // handled on close
      });
    } catch {
      // non-fatal ws init error
    }
  }
}
