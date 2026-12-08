import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { TibberGridRewards } from '../shared/types.js';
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

export class TibberGridRewardsClient {
  private readonly config: AppConfig;
  private readonly jwtFile: string;
  private jwt: string | null = null;
  private jwtFetchedAt = 0;
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private rateLimitedUntil = 0;
  private lastAttemptAt = 0;
  private latest: TibberGridRewards;

  constructor(config: AppConfig) {
    this.config = config;
    this.jwtFile = path.join(config.dataDir, 'tibber-app-jwt.json');
    this.loadPersistedJwt();
    const configured = this.isConfigured();
    this.latest = {
      configured,
      connected: false,
      delivering: false,
      state: configured ? 'Ansluter…' : 'Ej konfigurerad',
      stateReason: null,
      rewardCurrentMonth: null,
      rewardAllTime: null,
      currency: 'SEK',
      flexDevices: [],
      lastUpdated: null,
    };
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
    return { ...this.latest };
  }

  async resetAndRefresh(): Promise<TibberGridRewards> {
    this.jwt = null;
    this.jwtFetchedAt = 0;
    this.rateLimitedUntil = 0;
    this.lastAttemptAt = 0;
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
      rewardCurrentMonth: null,
      rewardAllTime: null,
      currency: 'SEK',
      flexDevices: [],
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
    // Respect 429 rate-limit cooldown strictly!
    if (now < this.rateLimitedUntil) {
      const minsLeft = Math.max(1, Math.ceil((this.rateLimitedUntil - now) / 60_000));
      return {
        ...this.latest,
        error: `Väntar ut Tibbers hastighetsgräns (provar igen om ~${minsLeft} min).`,
      };
    }

    // Throttle normal refreshes to 15 min (and failed retries to 5 min) so we never trigger 429
    const minGap = this.latest.connected ? 15 * 60_000 : 5 * 60_000;
    if (!force && this.lastAttemptAt > 0 && now - this.lastAttemptAt < minGap) {
      return this.getLatest();
    }
    // Even with force=true (e.g. clicking Refresh), don't hammer app.tibber.com more than once per 60s
    if (force && this.lastAttemptAt > 0 && now - this.lastAttemptAt < 60_000) {
      return this.getLatest();
    }

    this.lastAttemptAt = now;

    try {
      const token = await this.login();

      // Single lightweight GraphQL query for home & EV names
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

      this.latest = {
        ...this.latest,
        configured: true,
        connected: true,
        state:
          this.latest.state === 'Ansluter…' || this.latest.state === 'Kunde inte ansluta'
            ? 'Redo för Grid Rewards'
            : this.latest.state,
        flexDevices: evNames.length ? evNames : this.latest.flexDevices,
        lastUpdated: new Date().toISOString(),
        error: undefined,
      };

      // Live WebSocket pushes Grid Rewards state, reason, rewardCurrentMonth & rewardAllTime without HTTP polling!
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
            this.latest = {
              ...this.latest,
              configured: true,
              connected: true,
              delivering,
              state: translateState(rawState, delivering),
              stateReason: translateReason(rawReason),
              rewardCurrentMonth:
                typeof st.rewardCurrentMonth === 'number'
                  ? Number(st.rewardCurrentMonth.toFixed(2))
                  : this.latest.rewardCurrentMonth,
              rewardAllTime:
                typeof st.rewardAllTime === 'number'
                  ? Number(st.rewardAllTime.toFixed(2))
                  : this.latest.rewardAllTime,
              currency: typeof st.currency === 'string' ? st.currency : this.latest.currency,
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
