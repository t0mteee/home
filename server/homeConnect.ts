import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  HomeConnectAppliance,
  HomeConnectOverview,
  HomeConnectRunEvent,
} from '../shared/types.js';
import type { AppConfig } from './config.js';

const HC_BASE = 'https://api.home-connect.com';
const HC_AUTH_URL = `${HC_BASE}/security/oauth/authorize`;
const HC_TOKEN_URL = `${HC_BASE}/security/oauth/token`;
const HC_SCOPE = 'IdentifyAppliance Monitor';

interface HomeConnectTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  scope?: string;
}

interface RawHomeAppliance {
  haId: string;
  name: string;
  brand: string;
  type: string;
  enumber?: string;
  connected: boolean;
}

interface ActiveRunTracker {
  haId: string;
  applianceName: string;
  applianceType: string;
  program: string | null;
  startedAt: string;
  pricePerKwh: number | null;
  estimatedCycleKwh: number | null;
}

interface PersistedHcHistory {
  activeRuns: Record<string, ActiveRunTracker>;
  runs: HomeConnectRunEvent[];
}

const TYPE_LABELS: Record<string, string> = {
  Dishwasher: 'Diskmaskin',
  Washer: 'Tvättmaskin',
  Dryer: 'Torktumlare',
  WasherDryer: 'Tvätt/Tork',
  Oven: 'Ugn',
  Hob: 'Spishäll',
  Hood: 'Köksfläkt',
  CoffeeMaker: 'Kaffemaskin',
  FridgeFreezer: 'Kyl/Frys',
  Refrigerator: 'Kylskåp',
  Freezer: 'Frys',
};

const OPERATION_STATE_LABELS: Record<string, string> = {
  Inactive: 'Avstängd',
  Ready: 'Redo',
  DelayedStart: 'Fördröjd start',
  Run: 'Kör',
  Pause: 'Pausad',
  ActionRequired: 'Åtgärd krävs',
  Finished: 'Klar',
  Error: 'Fel',
  Aborting: 'Avbryter',
};

function translateProgramKey(key: string | null | undefined): string | null {
  if (!key) return null;
  const tail = key.split('.').pop() ?? key;
  const map: Record<string, string> = {
    Eco50: 'Eco 50°',
    Auto1: 'Auto 35–45°',
    Auto2: 'Auto 45–65°',
    Auto3: 'Auto 65–75°',
    Intensiv70: 'Intensiv 70°',
    Normal65: 'Normal 65°',
    Glas40: 'Glas 40°',
    GlassCare: 'Skonsamt glas',
    Quick45: 'Snabb 45°',
    Quick65: 'Snabb 65°',
    Kurz60: 'Snabb 60°',
    PreRinse: 'Avsköljning',
    MachineCare: 'Maskinvård',
    Cotton: 'Bomull',
    EasyCare: 'Syntet / EasyCare',
    Mix: 'Mix',
    DelicatesSilk: 'Fintvätt / Siden',
    Wool: 'Ylle',
    DarkWash: 'Mörk tvätt',
    Outdoor: 'Outdoor',
    ShirtsBlouses: 'Skjortor',
    Quick15: 'Snabb 15 min',
    Super153045: 'Snabb 15/30 min',
    SpinDrain: 'Centrifugering',
    Rinse: 'Sköljning',
    DrumClean: 'Trumrengöring',
    Synthetic: 'Syntet',
    Towels: 'Handdukar',
    Hygiene: 'Hygien',
    HotAir: '4D Varmluft',
    TopBottomHeating: 'Över-/undervärme',
    HotAirEco: 'Varmluft Eco',
    HotAirGrilling: 'Varmluftsgrill',
    PizzaSetting: 'Pizzaläge',
    PreHeating: 'Förvärmning',
    KeepingWarm: 'Varmhållning',
    Defrost: 'Upptining',
    Pyrolysis: 'Pyrolysrengöring',
    PowerLevelMode: 'Spishäll aktiv',
  };
  if (map[tail]) return map[tail];
  return tail.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
}

/**
 * Typical Swedish Siemens appliance energy estimate (kWh per cycle or kW * runtime for oven/hob).
 * Home Connect API does not provide a live watt meter, so we combine program type, EnergyForecast %
 * (when available), and actual runtime for realistic energy & SEK tracking.
 */
function estimateApplianceCycleKwh(
  type: string,
  program: string | null,
  energyForecastPct: number | null,
  durationMinutes?: number,
): number {
  const prog = (program ?? '').toLowerCase();
  const forecastFactor =
    energyForecastPct != null && energyForecastPct > 0
      ? Math.max(0.55, Math.min(1.5, 0.55 + (energyForecastPct / 100) * 0.85))
      : 1.0;

  if (type === 'Dishwasher') {
    const base = /eco/.test(prog)
      ? 0.85
      : /intensiv|70/.test(prog)
        ? 1.45
        : /quick|snabb|45/.test(prog)
          ? 0.8
          : /skölj|rinse/.test(prog)
            ? 0.1
            : 1.1;
    return Number((base * forecastFactor).toFixed(2));
  }
  if (type === 'Washer' || type === 'WasherDryer') {
    const base = /eco|30|40/.test(prog)
      ? 0.65
      : /60|hygien|trum|clean/.test(prog)
        ? 1.25
        : /90/.test(prog)
          ? 1.85
          : /15|snabb|quick/.test(prog)
            ? 0.35
            : 0.8;
    return Number((base * forecastFactor).toFixed(2));
  }
  if (type === 'Dryer') {
    const base = /eco|syntet|easy/.test(prog) ? 1.15 : /handduk|towel/.test(prog) ? 1.75 : 1.45;
    return Number((base * forecastFactor).toFixed(2));
  }
  if (type === 'Oven') {
    const hours = Math.max(0.25, (durationMinutes ?? 40) / 60);
    const avgKw = /pyrolys/.test(prog) ? 2.4 : /grill/.test(prog) ? 1.8 : 1.15;
    return Number((avgKw * hours).toFixed(2));
  }
  if (type === 'Hob') {
    const hours = Math.max(0.15, (durationMinutes ?? 20) / 60);
    return Number((1.65 * hours).toFixed(2));
  }
  if (type === 'Hood') {
    const hours = Math.max(0.15, (durationMinutes ?? 20) / 60);
    return Number((0.08 * hours).toFixed(2));
  }
  return Number((0.5 * forecastFactor).toFixed(2));
}

function getTodayDateStr(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`;
}

export class HomeConnectClient {
  private readonly config: AppConfig;
  private readonly tokenFile: string;
  private readonly historyFile: string;
  private readonly cacheFile: string;
  private cacheSaveTimer: NodeJS.Timeout | null = null;
  private tokens: HomeConnectTokens | null = null;
  private pendingStates = new Map<string, { redirectUri: string; createdAt: number }>();
  private appliancesMap = new Map<string, HomeConnectAppliance>();
  private lastFullSyncAt = 0;
  private rateLimitedUntil = 0;
  private lastError: string | undefined;
  private sseRunning = false;
  private sseAbort: AbortController | null = null;
  private sseReconnectTimer: NodeJS.Timeout | null = null;
  private lastCurrentPriceSek: number | null = null;
  private history: PersistedHcHistory = { activeRuns: {}, runs: [] };
  private rawDebug: unknown = null;

  constructor(config: AppConfig) {
    this.config = config;
    this.tokenFile = path.join(config.dataDir, 'homeconnect-oauth.json');
    this.historyFile = path.join(config.dataDir, 'homeconnect-history.json');
    this.cacheFile = path.join(config.dataDir, 'homeconnect-appliances.json');
    this.loadTokens();
    this.loadHistory();
    if (this.tokens) this.loadApplianceCache();
  }

  isConfigured(): boolean {
    return Boolean(this.config.homeConnectClientId && this.config.homeConnectClientSecret);
  }

  isAuthenticated(): boolean {
    return Boolean(this.tokens?.access_token);
  }

  private loadTokens() {
    try {
      if (fs.existsSync(this.tokenFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.tokenFile, 'utf-8')) as HomeConnectTokens;
        if (parsed?.access_token) {
          this.tokens = parsed;
        }
      }
    } catch {
      this.tokens = null;
    }
  }

  private saveTokens(tokens: HomeConnectTokens) {
    this.tokens = tokens;
    fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true });
    fs.writeFileSync(this.tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
  }

  private loadHistory() {
    try {
      if (!fs.existsSync(this.historyFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.historyFile, 'utf-8')) as Partial<PersistedHcHistory>;
      this.history = {
        activeRuns:
          parsed.activeRuns && typeof parsed.activeRuns === 'object' ? parsed.activeRuns : {},
        runs: Array.isArray(parsed.runs) ? parsed.runs.slice(0, 60) : [],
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

  private loadApplianceCache() {
    try {
      if (!fs.existsSync(this.cacheFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.cacheFile, 'utf-8')) as {
        savedAt?: number;
        appliances?: HomeConnectAppliance[];
      };
      for (const app of parsed.appliances ?? []) {
        if (app?.haId) this.appliancesMap.set(app.haId, app);
      }
    } catch {
      // ignore corrupt cache
    }
  }

  private scheduleCacheSave() {
    if (this.cacheSaveTimer) return;
    this.cacheSaveTimer = setTimeout(() => {
      this.cacheSaveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
        fs.writeFileSync(
          this.cacheFile,
          JSON.stringify(
            { savedAt: Date.now(), appliances: Array.from(this.appliancesMap.values()) },
            null,
            2,
          ),
          'utf-8',
        );
      } catch {
        // ignore
      }
    }, 5_000);
  }

  disconnect() {
    this.tokens = null;
    this.appliancesMap.clear();
    this.lastFullSyncAt = 0;
    this.stopSse();
    try {
      if (fs.existsSync(this.tokenFile)) fs.unlinkSync(this.tokenFile);
      if (fs.existsSync(this.cacheFile)) fs.unlinkSync(this.cacheFile);
    } catch {
      // ignore
    }
  }

  private stopSse() {
    this.sseRunning = false;
    if (this.sseAbort) {
      this.sseAbort.abort();
      this.sseAbort = null;
    }
    if (this.sseReconnectTimer) {
      clearTimeout(this.sseReconnectTimer);
      this.sseReconnectTimer = null;
    }
  }

  createAuthorizeUrl(requestOrigin?: string): string {
    if (!this.isConfigured()) {
      throw new Error(
        'HOME_CONNECT_CLIENT_ID och HOME_CONNECT_CLIENT_SECRET saknas. Lägg in dem i Inställningar.',
      );
    }
    const state = crypto.randomBytes(16).toString('hex');
    const redirectUri =
      this.config.homeConnectRedirectUri ||
      (requestOrigin ? `${requestOrigin}/api/auth/homeconnect/callback` : '');

    this.pendingStates.set(state, { redirectUri, createdAt: Date.now() });
    for (const [k, v] of this.pendingStates.entries()) {
      if (Date.now() - v.createdAt > 15 * 60_000) this.pendingStates.delete(k);
    }

    const url = new URL(HC_AUTH_URL);
    url.searchParams.set('client_id', this.config.homeConnectClientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', HC_SCOPE);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async handleCallback(code: string, state: string): Promise<void> {
    const pending = this.pendingStates.get(state);
    this.pendingStates.delete(state);
    const redirectUri = pending?.redirectUri || this.config.homeConnectRedirectUri;

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: this.config.homeConnectClientId,
      client_secret: this.config.homeConnectClientSecret,
      code,
      redirect_uri: redirectUri,
    });

    const resp = await fetch(HC_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Home Connect token-utbyte misslyckades (${resp.status}): ${txt.slice(0, 180)}`);
    }

    const json = (await resp.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    this.saveTokens({
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      expires_at: Date.now() + (json.expires_in ?? 86400) * 1000,
      scope: json.scope,
    });
    this.lastFullSyncAt = 0;
  }

  private async getValidAccessToken(): Promise<string> {
    if (!this.tokens) throw new Error('Home Connect är inte inloggad');
    if (Date.now() < this.tokens.expires_at - 120_000) {
      return this.tokens.access_token;
    }
    if (!this.tokens.refresh_token) {
      return this.tokens.access_token;
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_secret: this.config.homeConnectClientSecret,
      refresh_token: this.tokens.refresh_token,
    });

    const resp = await fetch(HC_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!resp.ok) {
      throw new Error(`Home Connect refresh misslyckades (${resp.status})`);
    }

    const json = (await resp.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    this.saveTokens({
      access_token: json.access_token,
      refresh_token: json.refresh_token ?? this.tokens.refresh_token,
      expires_at: Date.now() + (json.expires_in ?? 86400) * 1000,
      scope: this.tokens.scope,
    });
    return json.access_token;
  }

  private async apiGet<T>(endpoint: string): Promise<T | null> {
    const token = await this.getValidAccessToken();
    const resp = await fetch(`${HC_BASE}${endpoint}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.bsh.sdk.v1+json',
        'Accept-Language': 'sv-SE',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (resp.status === 429) {
      const retryAfterSec = Number(resp.headers.get('retry-after'));
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(12 * 3600_000, Math.max(15 * 60_000, retryAfterSec * 1000))
        : 30 * 60_000;
      this.rateLimitedUntil = Date.now() + waitMs;
      const resumeAt = new Date(this.rateLimitedUntil).toLocaleTimeString('sv-SE', {
        hour: '2-digit',
        minute: '2-digit',
      });
      throw new Error(
        `Home Connect anropsgräns nådd (HTTP 429) — visar senast kända läge, livehändelser fortsätter. Full synk igen ca ${resumeAt}.`,
      );
    }
    if (resp.status === 404 || resp.status === 409) {
      // 404 = no active program; 409 = appliance offline / asleep
      return null;
    }
    if (!resp.ok) {
      throw new Error(`Home Connect ${endpoint} HTTP ${resp.status}`);
    }
    return (await resp.json()) as T;
  }

  private syncRunTracking(app: HomeConnectAppliance) {
    const running = app.operationState === 'Kör';
    const existing = this.history.activeRuns[app.haId];

    if (running && !existing) {
      this.history.activeRuns[app.haId] = {
        haId: app.haId,
        applianceName: app.name,
        applianceType: app.type,
        program: app.activeProgram,
        startedAt: new Date().toISOString(),
        pricePerKwh: this.lastCurrentPriceSek,
        estimatedCycleKwh: app.estimatedCycleKwh,
      };
      this.saveHistory();
    } else if (running && existing) {
      if (app.activeProgram && !existing.program) {
        existing.program = app.activeProgram;
        existing.estimatedCycleKwh = app.estimatedCycleKwh ?? existing.estimatedCycleKwh;
        this.saveHistory();
      }
    } else if (!running && existing) {
      const durMin = Math.max(
        1,
        Math.round((Date.now() - Date.parse(existing.startedAt)) / 60_000),
      );
      const estKwh =
        existing.applianceType === 'Oven' ||
        existing.applianceType === 'Hob' ||
        existing.applianceType === 'Hood'
          ? estimateApplianceCycleKwh(existing.applianceType, existing.program, null, durMin)
          : (existing.estimatedCycleKwh ??
            estimateApplianceCycleKwh(existing.applianceType, existing.program, null, durMin));
      const estCost =
        existing.pricePerKwh != null
          ? Number((estKwh * existing.pricePerKwh).toFixed(2))
          : null;

      this.history.runs = [
        {
          haId: existing.haId,
          applianceName: existing.applianceName,
          applianceType: existing.applianceType,
          program: existing.program,
          startedAt: existing.startedAt,
          endedAt: new Date().toISOString(),
          durationMinutes: durMin,
          estimatedKwh: estKwh,
          estimatedCostSek: estCost,
        },
        ...this.history.runs,
      ].slice(0, 60);
      delete this.history.activeRuns[app.haId];
      this.saveHistory();
    }
  }

  private computeTodayStats(haId: string): { kwh: number; runs: number } {
    const todayPrefix = getTodayDateStr();
    let kwh = 0;
    let runs = 0;
    for (const r of this.history.runs) {
      if (r.haId === haId && r.startedAt.startsWith(todayPrefix)) {
        kwh += r.estimatedKwh;
        runs += 1;
      }
    }
    const active = this.history.activeRuns[haId];
    if (active && active.startedAt.startsWith(todayPrefix)) {
      const app = this.appliancesMap.get(haId);
      const pct = app?.progressPercent != null ? Math.max(0.1, app.progressPercent / 100) : 0.4;
      const cycleKwh =
        active.estimatedCycleKwh ??
        estimateApplianceCycleKwh(active.applianceType, active.program, null);
      kwh += cycleKwh * pct;
      runs += 1;
    }
    return { kwh: Number(kwh.toFixed(2)), runs };
  }

  private ensureEventStream() {
    if (this.sseRunning || !this.isAuthenticated()) return;
    this.sseRunning = true;
    this.sseAbort = new AbortController();

    const runLoop = async () => {
      try {
        const token = await this.getValidAccessToken();
        const resp = await fetch(`${HC_BASE}/api/homeappliances/events`, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: this.sseAbort?.signal,
        });

        if (!resp.ok || !resp.body) {
          throw new Error(`SSE HTTP ${resp.status}`);
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = '';
        let currentId = '';

        while (this.sseRunning) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('id:')) {
              currentId = line.slice(3).trim();
            } else if (line.startsWith('data:')) {
              const rawData = line.slice(5).trim();
              if (rawData) {
                this.handleSseMessage(currentEvent, currentId, rawData);
              }
            } else if (line === '') {
              currentEvent = '';
              currentId = '';
            }
          }
        }
      } catch {
        // Reconnect gently in 2 minutes
      } finally {
        this.sseRunning = false;
        if (this.isAuthenticated() && !this.sseReconnectTimer) {
          this.sseReconnectTimer = setTimeout(() => {
            this.sseReconnectTimer = null;
            this.ensureEventStream();
          }, 2 * 60_000);
        }
      }
    };

    runLoop().catch(() => {});
  }

  private handleSseMessage(eventType: string, haIdFromHeader: string, rawData: string) {
    try {
      const parsed = JSON.parse(rawData) as {
        haId?: string;
        items?: Array<{ key: string; value: unknown; displayvalue?: string }>;
      };
      const haId = parsed.haId || haIdFromHeader;
      if (!haId) return;
      const app = this.appliancesMap.get(haId);
      if (!app) return;

      if (eventType === 'DISCONNECTED') {
        app.connected = false;
        app.operationState = 'Offline';
        app.isActive = false;
        this.syncRunTracking(app);
        return;
      }
      if (eventType === 'CONNECTED') {
        app.connected = true;
      }

      for (const item of parsed.items ?? []) {
        this.applyKeyVal(app, item.key, item.value, item.displayvalue);
      }
      this.syncRunTracking(app);
    } catch {
      // ignore malformed SSE chunk
    }
  }

  private applyKeyVal(
    app: HomeConnectAppliance,
    key: string,
    value: unknown,
    displayValue?: string,
  ) {
    if (key === 'BSH.Common.Status.OperationState' && typeof value === 'string') {
      const tail = value.split('.').pop() ?? value;
      app.operationState = OPERATION_STATE_LABELS[tail] ?? tail;
      app.isActive = tail === 'Run' || tail === 'DelayedStart' || tail === 'Pause';
      if (!app.isActive) {
        app.remainingSeconds = null;
        app.estimatedEndIso = null;
        if (tail === 'Inactive' || tail === 'Ready') {
          app.progressPercent = null;
          app.activeProgram = null;
        }
      }
    } else if (key === 'BSH.Common.Status.DoorState' && typeof value === 'string') {
      const tail = value.split('.').pop() ?? value;
      app.doorState = tail === 'Open' ? 'Öppen' : tail === 'Closed' ? 'Stängd' : tail === 'Locked' ? 'Låst' : tail;
    } else if (key === 'BSH.Common.Status.RemoteControlStartAllowed') {
      app.remoteStartAllowed = Boolean(value);
    } else if (key === 'BSH.Common.Setting.PowerState' && typeof value === 'string') {
      const tail = value.split('.').pop() ?? value;
      app.powerState = tail === 'On' ? 'På' : tail === 'Off' ? 'Av' : tail === 'Standby' ? 'Standby' : tail;
    } else if (key === 'BSH.Common.Root.ActiveProgram' && typeof value === 'string') {
      app.activeProgram = displayValue || translateProgramKey(value);
    } else if (key === 'BSH.Common.Option.RemainingProgramTime' && typeof value === 'number') {
      app.remainingSeconds = Math.max(0, Math.round(value));
      app.estimatedEndIso =
        app.remainingSeconds > 0
          ? new Date(Date.now() + app.remainingSeconds * 1000).toISOString()
          : null;
    } else if (key === 'BSH.Common.Option.ProgramProgress' && typeof value === 'number') {
      app.progressPercent = Math.max(0, Math.min(100, Math.round(value)));
    } else if (key === 'BSH.Common.Option.EnergyForecast' && typeof value === 'number') {
      app.energyForecastPct = Math.max(0, Math.min(100, Math.round(value)));
    }

    if (app.isActive || app.activeProgram) {
      const estKwh = estimateApplianceCycleKwh(
        app.type,
        app.activeProgram,
        app.energyForecastPct,
        app.remainingSeconds != null ? Math.round(app.remainingSeconds / 60) : undefined,
      );
      app.estimatedCycleKwh = estKwh;
      app.estimatedCycleCostSek =
        this.lastCurrentPriceSek != null
          ? Number((estKwh * this.lastCurrentPriceSek).toFixed(2))
          : null;
    }
  }

  getRawDebug() {
    return {
      configured: this.isConfigured(),
      authenticated: this.isAuthenticated(),
      sseRunning: this.sseRunning,
      lastFullSyncAt: this.lastFullSyncAt ? new Date(this.lastFullSyncAt).toISOString() : null,
      lastError: this.lastError ?? null,
      raw: this.rawDebug,
      appliances: Array.from(this.appliancesMap.values()),
    };
  }

  async getOverview(
    currentPriceSek: number | null,
    forceRefresh = false,
  ): Promise<HomeConnectOverview> {
    this.lastCurrentPriceSek = currentPriceSek;

    if (!this.isConfigured() || !this.isAuthenticated()) {
      return {
        configured: this.isConfigured(),
        connected: false,
        appliances: [],
        activeCount: 0,
        totalEstimatedKwhToday: 0,
        totalEstimatedCostToday: null,
        recentRuns: this.history.runs.slice(0, 8),
        lastUpdated: null,
      };
    }

    const now = Date.now();
    // Home Connect quota: 1000 REST calls/day. With 5 appliances, a full sync costs ~6–8 calls.
    // SSE pushes every status/program/progress change for free, so when the stream is live we only
    // re-sync hourly (~150 calls/day). Without SSE: every 15 min. Manual refresh: at most every 5 min.
    const hasLiveCache = this.sseRunning && this.appliancesMap.size > 0;
    const cacheGap = forceRefresh
      ? 5 * 60_000
      : hasLiveCache
        ? 60 * 60_000
        : 15 * 60_000;
    if (now >= this.rateLimitedUntil && (this.lastFullSyncAt === 0 || now - this.lastFullSyncAt >= cacheGap)) {
      try {
        const listResp = await this.apiGet<{ data?: { homeappliances?: RawHomeAppliance[] } }>(
          '/api/homeappliances',
        );
        const list = listResp?.data?.homeappliances ?? [];
        this.rawDebug = list;

        for (const raw of list) {
          const existing = this.appliancesMap.get(raw.haId);
          const app: HomeConnectAppliance = existing ?? {
            haId: raw.haId,
            name: raw.name || TYPE_LABELS[raw.type] || raw.type,
            brand: raw.brand || 'Siemens',
            type: raw.type,
            typeLabel: TYPE_LABELS[raw.type] || raw.type,
            connected: raw.connected,
            operationState: raw.connected ? 'Avstängd' : 'Offline',
            isActive: false,
            powerState: null,
            doorState: null,
            remoteStartAllowed: false,
            activeProgram: null,
            remainingSeconds: null,
            estimatedEndIso: null,
            progressPercent: null,
            energyForecastPct: null,
            estimatedCycleKwh: null,
            estimatedCycleCostSek: null,
            energyTodayKwh: 0,
            runsToday: 0,
          };
          app.connected = raw.connected;
          app.name = raw.name || app.name;
          if (!raw.connected) {
            app.operationState = 'Offline';
            app.isActive = false;
          }

          if (raw.connected) {
            // Fetch status (1 call per online appliance)
            const statusResp = await this.apiGet<{
              data?: { status?: Array<{ key: string; value: unknown; displayvalue?: string }> };
            }>(`/api/homeappliances/${encodeURIComponent(raw.haId)}/status`);
            for (const s of statusResp?.data?.status ?? []) {
              this.applyKeyVal(app, s.key, s.value, s.displayvalue);
            }

            // Only query active program if appliance is active (saves quota!)
            if (app.isActive) {
              const progResp = await this.apiGet<{
                data?: {
                  key?: string;
                  name?: string;
                  options?: Array<{ key: string; value: unknown; displayvalue?: string }>;
                };
              }>(`/api/homeappliances/${encodeURIComponent(raw.haId)}/programs/active`);
              if (progResp?.data) {
                app.activeProgram =
                  progResp.data.name || translateProgramKey(progResp.data.key) || app.activeProgram;
                for (const opt of progResp.data.options ?? []) {
                  this.applyKeyVal(app, opt.key, opt.value, opt.displayvalue);
                }
              }
            }
          }

          this.appliancesMap.set(raw.haId, app);
          this.syncRunTracking(app);
        }

        this.lastFullSyncAt = now;
        this.lastError = undefined;
        this.ensureEventStream();
      } catch (err) {
        this.lastError =
          err instanceof Error ? err.message : 'Kunde inte hämta data från Siemens Home Connect.';
      }
    } else {
      this.ensureEventStream();
    }

    // Recompute live remaining countdown and today's accumulated energy for every appliance
    const appliances = Array.from(this.appliancesMap.values()).map((a) => {
      const today = this.computeTodayStats(a.haId);
      const remainingSeconds =
        a.estimatedEndIso != null
          ? Math.max(0, Math.round((Date.parse(a.estimatedEndIso) - Date.now()) / 1000))
          : a.remainingSeconds;
      return {
        ...a,
        remainingSeconds,
        energyTodayKwh: today.kwh,
        runsToday: today.runs,
      };
    });

    // Sort active appliances first, then by Swedish name
    appliances.sort((a, b) => {
      if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      return a.typeLabel.localeCompare(b.typeLabel, 'sv');
    });

    const totalEstimatedKwhToday = Number(
      appliances.reduce((sum, a) => sum + a.energyTodayKwh, 0).toFixed(2),
    );

    const todayPrefix = getTodayDateStr();
    const todayFinishedKwh = this.history.runs
      .filter((r) => r.startedAt.startsWith(todayPrefix))
      .reduce((sum, r) => sum + r.estimatedKwh, 0);
    const todayFinishedCost = this.history.runs
      .filter((r) => r.startedAt.startsWith(todayPrefix) && r.estimatedCostSek != null)
      .reduce((sum, r) => sum + (r.estimatedCostSek ?? 0), 0);
    const activeKwhToday = Math.max(0, totalEstimatedKwhToday - todayFinishedKwh);
    const activeCost =
      currentPriceSek != null ? activeKwhToday * currentPriceSek : 0;
    const rawTotalCost =
      todayFinishedCost > 0
        ? todayFinishedCost + activeCost
        : currentPriceSek != null
          ? totalEstimatedKwhToday * currentPriceSek
          : 0;
    const totalEstimatedCostToday =
      totalEstimatedKwhToday > 0 && rawTotalCost > 0
        ? Number(rawTotalCost.toFixed(2))
        : null;

    if (this.appliancesMap.size > 0) this.scheduleCacheSave();

    return {
      configured: true,
      connected: this.appliancesMap.size > 0 || !this.lastError,
      appliances,
      activeCount: appliances.filter((a) => a.isActive).length,
      totalEstimatedKwhToday,
      totalEstimatedCostToday: totalEstimatedKwhToday > 0 ? totalEstimatedCostToday : null,
      recentRuns: this.history.runs.slice(0, 6),
      lastUpdated: this.lastFullSyncAt ? new Date(this.lastFullSyncAt).toISOString() : null,
      error: this.lastError,
    };
  }
}
