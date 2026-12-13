import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { GridRewardEvent, TibberGridRewards } from '../shared/types.js';
import type { AppConfig } from './config.js';

const APP_LOGIN_URL = 'https://app.tibber.com/v1/login.credentials';
const APP_GQL_URL = 'https://app.tibber.com/v4/gql';
const APP_WS_URL = 'wss://app.tibber.com/v4/gql/ws';
const APP_USER_AGENT = 'Tibber/24.12.0 (Android; HomeEnergy)';

const GRID_REWARDS_SUBSCRIPTION = `
subscription gridRewardsSubscription($homeId: String!) {
  gridRewardStatus(homeId: $homeId) {
    __typename
    ...gridReward
  }
}
fragment gridRewardState on GridRewardState {
  __typename
  ... on GridRewardAvailable { kind }
  ... on GridRewardUnavailable { reasons }
  ... on GridRewardDelivering { reason }
}
fragment gridRewardVehicle on GridRewardVehicle {
  kind
  vehicleId
  shortName
  make
  imgUrl
  isPluggedIn
  isSmartChargingEnabled
  state { __typename ...gridRewardState }
}
fragment gridRewardBattery on GridRewardBattery {
  kind
  batteryId
  shortName
  make
  imgUrl
  isSmartModeEnabled
  state { __typename ...gridRewardState }
}
fragment gridReward on GridReward {
  homeId
  state { __typename ...gridRewardState }
  rewardCurrency
  rewardCurrentMonth
  rewardAllTime
  flexDevices {
    __typename
    ... on GridRewardVehicle { __typename ...gridRewardVehicle }
    ... on GridRewardBattery { __typename ...gridRewardBattery }
  }
}
`;

interface RawGridRewardState {
  __typename?: string;
  kind?: string | null;
  reason?: string | null;
  reasons?: string[] | null;
}

interface RawFlexDevice {
  __typename?: string;
  shortName?: string | null;
  make?: string | null;
  isPluggedIn?: boolean | null;
  isSmartChargingEnabled?: boolean | null;
  isSmartModeEnabled?: boolean | null;
  state?: RawGridRewardState | null;
}

interface RawGridRewardPayload {
  homeId?: string;
  state?: RawGridRewardState | null;
  rewardCurrency?: string | null;
  rewardCurrentMonth?: number | null;
  rewardAllTime?: number | null;
  flexDevices?: RawFlexDevice[] | null;
}

const REASON_TRANSLATIONS: Record<string, string> = {
  excess: 'Överskott i nätet (belönad laddning)',
  shortage: 'Effektbrist i nätet (pausar laddning)',
  frequency: 'Frekvensbalansering (FCR/FFR)',
  power_grid_balance: 'Balanserar elnätet',
  charging_on_hold: 'Redo — väntar på stödtjänstsignal',
  smart_charging: 'Smartladdning aktiv',
  no_plugged_in_vehicles: 'Ingen elbil inkopplad',
  no_connected_devices: 'Ingen inkopplad enhet',
  smart_charging_disabled: 'Smartladdning är avstängd',
  outside_departure_window: 'Utanför avresetid',
  battery_full: 'Batteriet är fulladdat',
  vehicle_not_at_home: 'Bilen är inte hemma',
  offline: 'Enhet offline',
  no_flex: 'Ingen flex just nu — bilen har inget laddbehov att flytta (t.ex. full eller laddar redan enligt plan)',
  no_flexibility: 'Ingen flex just nu — bilen har inget laddbehov att flytta',
  not_plugged_in: 'Ingen elbil inkopplad',
  vehicle_not_plugged_in: 'Ingen elbil inkopplad',
  charging_complete: 'Laddningen är klar',
  fully_charged: 'Batteriet är fulladdat',
  target_reached: 'Laddmålet är nått',
  no_market: 'Ingen efterfrågan från elnätet just nu',
  low_battery: 'För låg batterinivå för att erbjuda flex',
};

function translateToken(raw: string): string {
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (REASON_TRANSLATIONS[norm]) return REASON_TRANSLATIONS[norm];
  // Convert UPPER_SNAKE_CASE or CamelCase to readable text
  return raw
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
}

function parseGridRewardState(raw: RawGridRewardState | null | undefined): {
  delivering: boolean;
  stateLabel: string;
  reasonText: string | null;
} {
  const typename = raw?.__typename ?? '';
  if (typename === 'GridRewardDelivering') {
    const reasonText = raw?.reason
      ? translateToken(raw.reason)
      : 'Aktiv stödtjänst — balanserar elnätet';
    return {
      delivering: true,
      stateLabel: 'Levererar stödtjänst',
      reasonText,
    };
  }
  if (typename === 'GridRewardAvailable') {
    const reasonText = raw?.kind
      ? translateToken(raw.kind)
      : 'Redo för stödtjänstsignal från Tibber';
    return {
      delivering: false,
      stateLabel: 'Redo för Grid Rewards',
      reasonText,
    };
  }
  if (typename === 'GridRewardUnavailable') {
    const list = Array.isArray(raw?.reasons)
      ? raw.reasons.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const reasonText = list.length > 0 ? list.map(translateToken).join(' · ') : 'Ej tillgänglig just nu';
    return {
      delivering: false,
      stateLabel: 'Ej tillgänglig',
      reasonText,
    };
  }
  return {
    delivering: false,
    stateLabel: typename ? translateToken(typename) : 'Ansluten',
    reasonText: null,
  };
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
  activeEvent: { startedAt: string; reason: string | null; rewardAtStart?: number | null } | null;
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
  private wsHomeId: string | null = null;
  private wsMessages = 0;
  private lastRawPayload: RawGridRewardPayload | null = null;
  private lastWsError: string | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private rateLimitedUntil = 0;
  private lastAttemptAt = 0;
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
    const raw: GridRewardEvent[] = [];
    if (this.history.activeEvent) {
      const startReward = this.history.activeEvent.rewardAtStart;
      const nowReward = this.history.rewardCurrentMonth;
      raw.push({
        startedAt: this.history.activeEvent.startedAt,
        endedAt: null,
        durationMinutes: Math.max(
          1,
          Math.round((Date.now() - Date.parse(this.history.activeEvent.startedAt)) / 60_000),
        ),
        reason: this.history.activeEvent.reason,
        earnedSek:
          startReward != null && nowReward != null && nowReward >= startReward
            ? Number((nowReward - startReward).toFixed(2))
            : null,
      });
    }
    raw.push(...this.history.events);

    // Tibber delivers in ~30 min passes back-to-back; merge passes with <5 min gap into one session
    const merged: GridRewardEvent[] = [];
    for (const ev of raw) {
      const prev = merged[merged.length - 1]; // newer session (list is newest-first)
      const evEnd = ev.endedAt ? Date.parse(ev.endedAt) : Date.now();
      if (
        prev &&
        prev.reason === ev.reason &&
        Date.parse(prev.startedAt) - evEnd <= 5 * 60_000 &&
        Date.parse(prev.startedAt) - evEnd >= -60_000
      ) {
        const prevEnd = prev.endedAt ? Date.parse(prev.endedAt) : Date.now();
        prev.startedAt = ev.startedAt;
        prev.durationMinutes = Math.max(1, Math.round((prevEnd - Date.parse(ev.startedAt)) / 60_000));
        prev.passes = (prev.passes ?? 1) + (ev.passes ?? 1);
        if (prev.earnedSek != null || ev.earnedSek != null) {
          prev.earnedSek = Number(((prev.earnedSek ?? 0) + (ev.earnedSek ?? 0)).toFixed(2));
        }
      } else {
        merged.push({ ...ev, passes: ev.passes ?? 1 });
      }
    }
    return merged.slice(0, 8);
  }

  private recordDeliveringState(delivering: boolean, reason: string | null) {
    const nowIso = new Date().toISOString();
    if (delivering && !this.history.activeEvent) {
      this.history.activeEvent = {
        startedAt: nowIso,
        reason,
        rewardAtStart: this.history.rewardCurrentMonth,
      };
      this.saveHistory();
    } else if (delivering && this.history.activeEvent && reason && !this.history.activeEvent.reason) {
      this.history.activeEvent.reason = reason;
      this.saveHistory();
    } else if (!delivering && this.history.activeEvent) {
      const dur = Math.max(
        1,
        Math.round((Date.now() - Date.parse(this.history.activeEvent.startedAt)) / 60_000),
      );
      const startReward = this.history.activeEvent.rewardAtStart;
      const nowReward = this.history.rewardCurrentMonth;
      this.history.events = [
        {
          startedAt: this.history.activeEvent.startedAt,
          endedAt: nowIso,
          durationMinutes: dur,
          reason: this.history.activeEvent.reason || reason,
          earnedSek:
            startReward != null && nowReward != null && nowReward >= startReward
              ? Number((nowReward - startReward).toFixed(2))
              : null,
        },
        ...this.history.events,
      ].slice(0, 80);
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

  getRawDebug() {
    return {
      configured: this.isConfigured(),
      connected: this.latest.connected,
      wsReadyState: this.ws?.readyState ?? null,
      wsHomeId: this.wsHomeId,
      wsMessages: this.wsMessages,
      lastWsError: this.lastWsError,
      latest: this.getLatest(),
      lastRawPayload: this.lastRawPayload,
    };
  }

  async resetAndRefresh(): Promise<TibberGridRewards> {
    this.jwt = null;
    this.jwtFetchedAt = 0;
    this.rateLimitedUntil = 0;
    this.lastAttemptAt = 0;
    this.reconnectAttempt = 0;
    this.lastWsError = null;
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
        this.ws.removeAllListeners();
        this.ws.terminate();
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

    const wsOpen = this.ws?.readyState === WebSocket.OPEN;
    const minGap = this.latest.connected && wsOpen ? 15 * 60_000 : 2 * 60_000;
    if (!force && this.lastAttemptAt > 0 && now - this.lastAttemptAt < minGap) {
      return this.getLatest();
    }
    if (force && this.lastAttemptAt > 0 && now - this.lastAttemptAt < 20_000) {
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

      this.latest = {
        ...this.latest,
        configured: true,
        connected: true,
        state:
          this.latest.state === 'Ansluter…' || this.latest.state === 'Kunde inte ansluta'
            ? 'Väntar på status…'
            : this.latest.state,
        rewardCurrentMonth: this.history.rewardCurrentMonth,
        rewardAllTime: this.history.rewardAllTime,
        currency: this.history.currency || 'SEK',
        flexDevices: evNames.length ? evNames : this.latest.flexDevices,
        events: this.getEventsList(),
        monthlyHistory: this.getMonthlyHistory(),
        lastUpdated: this.latest.lastUpdated ?? new Date().toISOString(),
        error: this.lastWsError ?? undefined,
      };

      this.ensureWebSocket(token, selected.id, force && !wsOpen);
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

  private ensureWebSocket(token: string, homeId: string, forceRestart = false) {
    if (
      !forceRestart &&
      this.ws &&
      this.wsHomeId === homeId &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.terminate();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.wsHomeId = homeId;

    try {
      console.log(`[TibberGridRewards] Connecting WebSocket for home ${homeId}`);
      const ws = new WebSocket(APP_WS_URL, 'graphql-transport-ws', {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': APP_USER_AGENT,
        },
      });
      this.ws = ws;

      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'connection_init' }));
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: string;
            id?: string;
            payload?: {
              data?: { gridRewardStatus?: RawGridRewardPayload };
              errors?: Array<{ message?: string }>;
            };
          };

          if (msg.type === 'connection_ack') {
            this.reconnectAttempt = 0;
            this.lastWsError = null;
            console.log('[TibberGridRewards] WS connection_ack, subscribing to gridRewardsSubscription');
            ws.send(
              JSON.stringify({
                id: 'grid-rewards-1',
                type: 'subscribe',
                payload: {
                  operationName: 'gridRewardsSubscription',
                  variables: { homeId },
                  query: GRID_REWARDS_SUBSCRIPTION,
                },
              }),
            );
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' }));
          } else if (msg.type === 'error') {
            const detail = JSON.stringify(msg.payload ?? msg).slice(0, 240);
            this.lastWsError = `Grid Rewards WS-fel: ${detail}`;
            console.warn('[TibberGridRewards]', this.lastWsError);
            this.latest = { ...this.latest, error: this.lastWsError };
          } else if (msg.type === 'complete') {
            console.warn('[TibberGridRewards] Subscription completed by server, closing to reconnect');
            ws.close();
          } else if (msg.type === 'next') {
            if (msg.payload?.errors?.length) {
              const errMsg = msg.payload.errors.map((e) => e.message).filter(Boolean).join('; ');
              if (errMsg) {
                this.lastWsError = `Grid Rewards: ${errMsg}`;
                console.warn('[TibberGridRewards] payload errors:', errMsg);
              }
            }

            const st = msg.payload?.data?.gridRewardStatus;
            if (!st) return;

            this.wsMessages += 1;
            this.lastRawPayload = st;
            this.lastWsError = null;

            // Parse top-level state, and also check flexDevices in case a specific vehicle/battery is delivering
            const topState = parseGridRewardState(st.state);
            const devices = Array.isArray(st.flexDevices) ? st.flexDevices : [];
            const deliveringDev = devices.find((d) => d.state?.__typename === 'GridRewardDelivering');
            const delivering = topState.delivering || Boolean(deliveringDev);
            const stateLabel = delivering ? 'Levererar stödtjänst' : topState.stateLabel;
            const reasonText =
              topState.delivering
                ? topState.reasonText
                : deliveringDev
                  ? parseGridRewardState(deliveringDev.state).reasonText
                  : topState.reasonText;

            if (this.wsMessages === 1 || delivering !== this.latest.delivering) {
              console.log(
                `[TibberGridRewards] Status update (#${this.wsMessages}): ${st.state?.__typename ?? 'unknown'} delivering=${delivering} month=${st.rewardCurrentMonth} allTime=${st.rewardAllTime}`,
              );
            }

            this.recordDeliveringState(delivering, reasonText);

            if (typeof st.rewardCurrentMonth === 'number') {
              this.recordMonthReward(st.rewardCurrentMonth);
              this.saveHistory();
            }
            if (typeof st.rewardAllTime === 'number') {
              this.history.rewardAllTime = Number(st.rewardAllTime.toFixed(2));
              this.saveHistory();
            }
            if (typeof st.rewardCurrency === 'string' && st.rewardCurrency) {
              this.history.currency = st.rewardCurrency;
            }

            const flexNames = devices
              .map((d) => {
                const label = d.shortName || d.make || null;
                if (!label) return null;
                if (d.state?.__typename === 'GridRewardDelivering') return `${label} (aktiv)`;
                if (d.isPluggedIn) return `${label} (inkopplad)`;
                return label;
              })
              .filter((x): x is string => Boolean(x));

            this.latest = {
              ...this.latest,
              configured: true,
              connected: true,
              delivering,
              state: stateLabel,
              stateReason: reasonText,
              rewardCurrentMonth: this.history.rewardCurrentMonth,
              rewardAllTime: this.history.rewardAllTime,
              currency: this.history.currency || 'SEK',
              flexDevices: flexNames.length ? flexNames : this.latest.flexDevices,
              events: this.getEventsList(),
              monthlyHistory: this.getMonthlyHistory(),
              lastUpdated: new Date().toISOString(),
              error: undefined,
            };
          }
        } catch (err) {
          console.warn('[TibberGridRewards] Failed to parse WS message:', err);
        }
      });

      ws.on('close', (code) => {
        console.warn(`[TibberGridRewards] WS closed (code=${code})`);
        if (this.ws === ws) this.ws = null;
        if (this.isConfigured() && !this.reconnectTimer) {
          const delay = Math.min(300_000, 15_000 * Math.pow(2, this.reconnectAttempt));
          this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.refresh(true).catch(() => {});
          }, delay);
        }
      });

      ws.on('error', (err) => {
        this.lastWsError = `Grid Rewards WS-anslutningsfel: ${err.message}`;
        console.warn('[TibberGridRewards] WS error:', err.message);
      });
    } catch (err) {
      this.lastWsError = `Grid Rewards kunde inte ansluta WS: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}
