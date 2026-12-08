import WebSocket from 'ws';
import type { TibberGridRewards } from '../shared/types.js';
import type { AppConfig } from './config.js';

const APP_LOGIN_URL = 'https://app.tibber.com/v1/login.credentials';
const APP_GQL_URL = 'https://app.tibber.com/v4/gql';
const APP_WS_URL = 'wss://app.tibber.com/v4/gql/ws';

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

export class TibberGridRewardsClient {
  private readonly config: AppConfig;
  private jwt: string | null = null;
  private jwtFetchedAt = 0;
  private appHomeId: string | null = null;
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private latest: TibberGridRewards;

  constructor(config: AppConfig) {
    this.config = config;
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
    if (this.jwt && Date.now() - this.jwtFetchedAt < 45 * 60_000) {
      return this.jwt;
    }

    const resp = await fetch(APP_LOGIN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'HomeEnergyDashboard/1.0',
      },
      body: JSON.stringify({
        '@type': 'login',
        email: this.config.tibberAppEmail,
        password: this.config.tibberAppPassword,
      }),
    });

    if (!resp.ok) {
      throw new Error(`Tibber App-inloggning misslyckades (HTTP ${resp.status}). Kontrollera TIBBER_APP_EMAIL/PASSWORD.`);
    }

    const json = (await resp.json()) as { token?: string };
    if (!json.token) {
      throw new Error('Tibber App-API returnerade ingen token.');
    }

    this.jwt = json.token;
    this.jwtFetchedAt = Date.now();
    return json.token;
  }

  private async queryAppGql<T>(token: string, query: string, variables?: Record<string, unknown>): Promise<T> {
    const resp = await fetch(APP_GQL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'HomeEnergyDashboard/1.0',
      },
      body: JSON.stringify({ query, variables }),
    });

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

    if (
      !force &&
      this.latest.connected &&
      this.latest.lastUpdated &&
      Date.now() - Date.parse(this.latest.lastUpdated) < 90_000
    ) {
      return this.getLatest();
    }

    try {
      const token = await this.login();

      // Fetch home id & flex devices (vehicles/chargers)
      const homeData = await this.queryAppGql<{
        me?: {
          homes?: Array<{
            id: string;
            title?: string;
            electricVehicles?: Array<{ name?: string; shortName?: string }>;
            chargers?: Array<{ name?: string; title?: string }>;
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

      this.appHomeId = selected.id;
      const evNames = (selected.electricVehicles ?? [])
        .map((v) => v.shortName || v.name)
        .filter((x): x is string => Boolean(x));

      // Try querying Grid Rewards summary (schema varies slightly over time; fail softly if field renamed)
      let rewardMonth: number | null = this.latest.rewardCurrentMonth;
      let rewardTotal: number | null = this.latest.rewardAllTime;
      let currency = this.latest.currency || 'SEK';

      try {
        const grSummary = await this.queryAppGql<{
          me?: {
            home?: {
              gridRewards?: {
                totalReward?: number;
                currentMonthReward?: number;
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
                  totalReward
                  currentMonthReward
                  currency
                }
              }
            }
          }`,
          { homeId: selected.id },
        );
        const gr = grSummary?.me?.home?.gridRewards;
        if (gr) {
          if (typeof gr.currentMonthReward === 'number') rewardMonth = gr.currentMonthReward;
          if (typeof gr.totalReward === 'number') rewardTotal = gr.totalReward;
          if (gr.currency) currency = gr.currency;
        }
      } catch {
        // Optional query; WebSocket subscription below provides live status & earnings
      }

      this.latest = {
        ...this.latest,
        configured: true,
        connected: true,
        state: this.latest.state === 'Ansluter…' ? 'Redo för Grid Rewards' : this.latest.state,
        rewardCurrentMonth: rewardMonth,
        rewardAllTime: rewardTotal,
        currency,
        flexDevices: evNames.length ? evNames : this.latest.flexDevices,
        lastUpdated: new Date().toISOString(),
        error: undefined,
      };

      // Start live WebSocket subscription for gridRewardStatus(homeId) if not already running
      this.ensureWebSocket(token, selected.id);
      return this.getLatest();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kunde inte nå Tibber App-API';
      this.latest = {
        ...this.latest,
        configured: true,
        connected: false,
        state: 'Kunde inte ansluta',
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
          'User-Agent': 'HomeEnergyDashboard/1.0',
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
            this.refresh(true).catch(() => {});
          }, 90_000);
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
