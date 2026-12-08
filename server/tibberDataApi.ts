import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ConnectedDevice, NibeTelemetry, NormalizedDeviceMetric } from '../shared/types.js';
import type { AppConfig } from './config.js';

const AUTHORIZE_URL = 'https://thewall.tibber.com/connect/authorize';
const TOKEN_URL = 'https://thewall.tibber.com/connect/token';
const DATA_API_BASE = 'https://data-api.tibber.com';
const USER_AGENT = 'HomeEnergyPanel/1.0.0';

const DEFAULT_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'data-api-user-read',
  'data-api-homes-read',
  'data-api-thermostats-read',
  'data-api-chargers-read',
  'data-api-vehicles-read',
  'data-api-energy-systems-read',
  'data-api-inverters-read',
  'data-api-meters-read',
  'data-api-prices-read',
].join(' ');

interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope?: string;
}

interface PendingAuth {
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

interface DevicesCache {
  devices: ConnectedDevice[];
  rawDevices: unknown[];
  nibe: NibeTelemetry | null;
  fetchedAt: number;
}

export class TibberDataApiClient {
  private config: AppConfig;
  private tokenFile: string;
  private tokens: StoredTokens | null = null;
  private pendingStates = new Map<string, PendingAuth>();
  private devicesCache: DevicesCache | null = null;
  private refreshPromise: Promise<StoredTokens> | null = null;

  constructor(config: AppConfig) {
    this.config = config;
    this.tokenFile = path.join(config.dataDir, 'tibber-oauth.json');
    this.loadStoredTokens();
  }

  public isConfigured(): boolean {
    return Boolean(this.config.tibberClientId && this.config.tibberClientSecret);
  }

  public isAuthenticated(): boolean {
    return Boolean(this.tokens?.accessToken || this.tokens?.refreshToken);
  }

  public createAuthorizeUrl(requestOrigin?: string): string {
    if (!this.isConfigured()) {
      throw new Error('TIBBER_CLIENT_ID och TIBBER_CLIENT_SECRET saknas i .env.local');
    }

    const state = crypto.randomBytes(24).toString('base64url');
    const codeVerifier = crypto.randomBytes(48).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const redirectUri = this.resolveRedirectUri(requestOrigin);

    this.pendingStates.set(state, {
      codeVerifier,
      redirectUri,
      createdAt: Date.now(),
    });
    this.pruneOldStates();

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.config.tibberClientId,
      redirect_uri: redirectUri,
      scope: DEFAULT_SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    return `${AUTHORIZE_URL}?${params.toString()}`;
  }

  public async handleCallback(code: string, state: string): Promise<void> {
    const pending = this.pendingStates.get(state);
    if (!pending) {
      throw new Error('Ogiltig eller utgången OAuth-state. Försök logga in igen.');
    }
    this.pendingStates.delete(state);

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      client_id: this.config.tibberClientId,
      client_secret: this.config.tibberClientSecret,
      code_verifier: pending.codeVerifier,
    });

    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`OAuth token-utbyte misslyckades (${res.status}): ${text.slice(0, 200)}`);
    }

    const payload = (await res.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    this.saveTokens({
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
      expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
      scope: payload.scope,
    });
    this.devicesCache = null;
  }

  public disconnect(): void {
    this.tokens = null;
    this.devicesCache = null;
    try {
      if (fs.existsSync(this.tokenFile)) {
        fs.unlinkSync(this.tokenFile);
      }
    } catch {
      // ignore
    }
  }

  public getRawDevicesDebug(): unknown[] {
    return this.devicesCache?.rawDevices ?? [];
  }

  public async getDevicesAndNibe(
    forceRefresh = false,
  ): Promise<{ devices: ConnectedDevice[]; nibe: NibeTelemetry | null }> {
    if (!this.isAuthenticated()) {
      return { devices: [], nibe: null };
    }

    if (!forceRefresh && this.devicesCache && Date.now() - this.devicesCache.fetchedAt < 60_000) {
      return { devices: this.devicesCache.devices, nibe: this.devicesCache.nibe };
    }

    const homesPayload = await this.apiGet('/v1/homes');
    const homes: any[] = Array.isArray(homesPayload)
      ? homesPayload
      : homesPayload?.homes ?? homesPayload?.data ?? [];

    const allDevices: ConnectedDevice[] = [];
    const rawDevices: unknown[] = [];
    let nibe: NibeTelemetry | null = null;

    for (const home of homes) {
      const homeId = home.id ?? home.homeId;
      if (!homeId) continue;

      const listPayload = await this.apiGet(`/v1/homes/${encodeURIComponent(homeId)}/devices`);
      const list: any[] = Array.isArray(listPayload)
        ? listPayload
        : listPayload?.devices ?? listPayload?.data ?? [];

      for (const item of list) {
        let detailed = item;
        if (item.id) {
          try {
            detailed = await this.apiGet(
              `/v1/homes/${encodeURIComponent(homeId)}/devices/${encodeURIComponent(item.id)}`,
            );
          } catch {
            detailed = item;
          }
        }

        // For solar inverters, also try fetching today's device history if supported
        let historyTodayKwh: number | null = null;
        const normalized = normalizeDataApiDevice(detailed);
        const histResolutions: string[] = Array.isArray(detailed?.supportedHistory)
          ? detailed.supportedHistory
          : Array.isArray(detailed?.supportedHistory?.resolutions)
            ? detailed.supportedHistory.resolutions
            : [];
        if (
          normalized.category === 'inverter' &&
          normalized.energyTodayKwh == null &&
          histResolutions.length > 0 &&
          item.id
        ) {
          try {
            const startOfDay = new Date();
            startOfDay.setHours(0, 0, 0, 0);
            const resolution = histResolutions.includes('hour') ? 'hour' : histResolutions[0];
            const hist = await this.apiGet(
              `/v1/homes/${encodeURIComponent(homeId)}/devices/${encodeURIComponent(
                item.id,
              )}/history?resolution=${encodeURIComponent(resolution)}&since=${encodeURIComponent(
                startOfDay.toISOString(),
              )}`,
            );
            const pts: any[] = hist?.data ?? hist?.history ?? [];
            let sumWh = 0;
            let found = false;
            for (const pt of pts) {
              const metrics = pt?.metrics ?? pt?.values ?? pt ?? {};
              for (const [k, v] of Object.entries(metrics)) {
                const num =
                  typeof v === 'number'
                    ? v
                    : typeof v === 'object' && v !== null && typeof (v as any).value === 'number'
                      ? (v as any).value
                      : null;
                if (num != null && /prod|energy|yield|solar|gen/i.test(k)) {
                  const unit =
                    typeof v === 'object' && v !== null && typeof (v as any).unit === 'string'
                      ? String((v as any).unit).toLowerCase()
                      : '';
                  sumWh += unit === 'kwh' ? num * 1000 : num;
                  found = true;
                }
              }
            }
            if (found) {
              // Tibber inverter history reports Wh (e.g. energyFlow.hour.solar.produced)
              historyTodayKwh = Number((sumWh / 1000).toFixed(2));
              normalized.energyTodayKwh = historyTodayKwh;
            }
          } catch {
            // Optional enrichment — ignore history errors
          }
        }

        rawDevices.push(detailed);
        allDevices.push(normalized);

        if (!nibe && isNibeOrHeatPump(detailed, normalized)) {
          nibe = extractNibeFromDataApi(detailed, normalized);
        }
      }
    }

    this.devicesCache = { devices: allDevices, rawDevices, nibe, fetchedAt: Date.now() };
    return { devices: allDevices, nibe };
  }

  private async apiGet(endpointPath: string, retried = false): Promise<any> {
    const token = await this.getValidAccessToken();
    const res = await fetch(`${DATA_API_BASE}${endpointPath}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
    });

    if (res.status === 401 && !retried && this.tokens?.refreshToken) {
      await this.refreshAccessToken();
      return this.apiGet(endpointPath, true);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Tibber Data API ${endpointPath} (${res.status}): ${text.slice(0, 200)}`);
    }

    return res.json();
  }

  private async getValidAccessToken(): Promise<string> {
    if (!this.tokens) {
      throw new Error('Ej inloggad i Tibber Data API');
    }
    if (Date.now() < this.tokens.expiresAt - 120_000 && this.tokens.accessToken) {
      return this.tokens.accessToken;
    }
    const refreshed = await this.refreshAccessToken();
    return refreshed.accessToken;
  }

  private async refreshAccessToken(): Promise<StoredTokens> {
    if (this.refreshPromise) return this.refreshPromise;

    this.refreshPromise = (async () => {
      if (!this.tokens?.refreshToken) {
        throw new Error('Refresh token saknas — logga in på nytt i Tibber Data API.');
      }

      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: this.tokens.refreshToken,
        client_id: this.config.tibberClientId,
        client_secret: this.config.tibberClientSecret,
      });

      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
        },
        body,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        if (res.status === 400 || res.status === 401) {
          this.disconnect();
        }
        throw new Error(`Token-förnyelse misslyckades (${res.status}): ${text.slice(0, 200)}`);
      }

      const payload = (await res.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
      };

      const next: StoredTokens = {
        accessToken: payload.access_token,
        refreshToken: payload.refresh_token ?? this.tokens.refreshToken,
        expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000,
        scope: payload.scope ?? this.tokens.scope,
      };
      this.saveTokens(next);
      return next;
    })();

    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private resolveRedirectUri(requestOrigin?: string): string {
    if (this.config.tibberRedirectUri) {
      return this.config.tibberRedirectUri;
    }
    if (requestOrigin) {
      return `${requestOrigin.replace(/\/$/, '')}/api/auth/tibber/callback`;
    }
    return 'http://localhost:3050/api/auth/tibber/callback';
  }

  private loadStoredTokens(): void {
    try {
      if (!fs.existsSync(this.tokenFile)) return;
      const raw = fs.readFileSync(this.tokenFile, 'utf8');
      const parsed = JSON.parse(raw) as StoredTokens;
      if (parsed?.accessToken || parsed?.refreshToken) {
        this.tokens = parsed;
      }
    } catch {
      this.tokens = null;
    }
  }

  private saveTokens(tokens: StoredTokens): void {
    this.tokens = tokens;
    try {
      fs.mkdirSync(this.config.dataDir, { recursive: true });
      fs.writeFileSync(this.tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
    } catch (err) {
      console.warn('[TibberDataAPI] Could not persist tokens:', err);
    }
  }

  private pruneOldStates(): void {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [k, v] of this.pendingStates.entries()) {
      if (v.createdAt < cutoff) this.pendingStates.delete(k);
    }
  }
}

interface FlatEntry {
  value: unknown;
  unit?: string;
}

function flattenDeviceFields(raw: any): Record<string, FlatEntry> {
  const result: Record<string, FlatEntry> = {};

  const ingestObject = (obj: any, prefix = '') => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (!item || typeof item !== 'object') continue;
        const key = item.id ?? item.name ?? item.key ?? item.displayName;
        if (key) {
          const val = item.value ?? item.state ?? item.currentValue;
          if (val !== undefined) {
            result[prefix ? `${prefix}.${key}` : String(key)] = {
              value: val,
              unit: item.unit,
            };
          }
        }
      }
      return;
    }

    for (const [k, v] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${k}` : k;
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        const rec = v as Record<string, unknown>;
        if ('value' in rec && (typeof rec.value !== 'object' || rec.value === null)) {
          result[fullKey] = {
            value: rec.value,
            unit: typeof rec.unit === 'string' ? rec.unit : undefined,
          };
        } else {
          ingestObject(rec, fullKey);
        }
      } else if (v !== undefined) {
        result[fullKey] = { value: v };
      }
    }
  };

  ingestObject(raw?.attributes);
  ingestObject(raw?.capabilities);
  ingestObject(raw?.telemetry);

  return result;
}

function findEntryNumeric(
  attrs: Record<string, FlatEntry>,
  patterns: RegExp[],
): { value: number; unit?: string } | null {
  for (const [key, entry] of Object.entries(attrs)) {
    if (patterns.some((p) => p.test(key))) {
      const v = entry.value;
      if (typeof v === 'number' && Number.isFinite(v)) {
        return { value: v, unit: entry.unit };
      }
      if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) {
        return { value: Number(v), unit: entry.unit };
      }
    }
  }
  return null;
}

function findEntryString(attrs: Record<string, FlatEntry>, patterns: RegExp[]): string | null {
  for (const [key, entry] of Object.entries(attrs)) {
    if (patterns.some((p) => p.test(key))) {
      if (typeof entry.value === 'string' && entry.value.trim()) {
        return entry.value.trim();
      }
    }
  }
  return null;
}

export function translateDeviceStatus(rawStatus: string | null): string | null {
  if (!rawStatus) return null;
  const s = rawStatus.toLowerCase();
  if (s === 'disconnected' || s === 'unplugged') return 'Ej ansluten';
  if (s === 'connected' || s === 'plugged_in') return 'Ansluten';
  if (s === 'charging') return 'Laddar';
  if (s === 'complete' || s === 'completed' || s === 'charged') return 'Fulladdad';
  if (s === 'idle' || s === 'standby') return 'Viloläge';
  if (s === 'paused' || s === 'waiting') return 'Pausad';
  if (s === 'producing' || s === 'generating') return 'Producerar';
  if (s === 'online') return 'Online';
  if (s === 'offline') return 'Offline';
  return rawStatus;
}

function detectCategory(raw: any): ConnectedDevice['category'] {
  const text = `${raw?.category ?? ''} ${raw?.type ?? ''} ${raw?.info?.brand ?? ''} ${raw?.info?.model ?? ''} ${raw?.info?.name ?? ''}`.toLowerCase();
  if (text.includes('nibe') || text.includes('heat') || text.includes('pump')) return 'heat_pump';
  if (text.includes('thermostat')) return 'thermostat';
  if (
    text.includes('charger') ||
    text.includes('evse') ||
    text.includes('easee') ||
    text.includes('zaptec') ||
    text.includes('wallbox')
  ) {
    return 'charger';
  }
  if (
    text.includes('vehicle') ||
    text.includes('car') ||
    text.includes('xpeng') ||
    text.includes('tesla') ||
    text.includes('volvo') ||
    text.includes('polestar')
  ) {
    return 'vehicle';
  }
  if (
    text.includes('inverter') ||
    text.includes('growatt') ||
    text.includes('solar') ||
    text.includes('huawei') ||
    text.includes('fronius') ||
    text.includes('sma') ||
    text.includes('ferroamp')
  ) {
    return 'inverter';
  }
  if (text.includes('pulse') || text.includes('watty') || text.includes('meter')) return 'meter';
  return 'other';
}

function normalizePowerToWatts(entry: { value: number; unit?: string } | null): number | null {
  if (!entry) return null;
  if (entry.unit?.toLowerCase() === 'kw') {
    return Math.round(entry.value * 1000);
  }
  return Math.round(entry.value);
}

function normalizeEnergyToKwh(entry: { value: number; unit?: string } | null): number | null {
  if (!entry) return null;
  if (entry.unit?.toLowerCase() === 'wh') {
    return Number((entry.value / 1000).toFixed(2));
  }
  return Number(entry.value.toFixed(2));
}

function normalizeDataApiDevice(raw: any): ConnectedDevice {
  const info = raw?.info ?? {};
  const attrs = flattenDeviceFields(raw);
  const category = detectCategory(raw);
  const metrics: NormalizedDeviceMetric[] = [];

  const battery = findEntryNumeric(attrs, [/battery|soc|stateOfCharge|chargeLevel/i]);
  const range = findEntryNumeric(attrs, [/range|distance/i]);
  const rangeKmNorm =
    range !== null
      ? range.value > 2000
        ? Math.round(range.value / 1000)
        : Math.round(range.value)
      : null;
  const powerEntry = findEntryNumeric(attrs, [
    /production.*power|solar.*power|power.*flow|current.*power|charging.*power|power$|watt/i,
  ]);
  const energyTodayEntry = findEntryNumeric(attrs, [
    /today|daily.*prod|produced.*today|energy.*today|yield.*today/i,
  ]);
  const energyTotalEntry = findEntryNumeric(attrs, [
    /total.*prod|lifetime|total.*energy|total.*yield/i,
  ]);
  const rawStatus = findEntryString(attrs, [
    /charging.*status|connector.*status|plug.*status|status|mode|state/i,
  ]);
  const chargingStatus = translateDeviceStatus(rawStatus);

  const powerW = normalizePowerToWatts(powerEntry);
  const energyTodayKwh = normalizeEnergyToKwh(energyTodayEntry);
  const energyTotalKwh = normalizeEnergyToKwh(energyTotalEntry);

  if (battery !== null) {
    metrics.push({
      label: 'Batteri',
      value: Math.round(battery.value).toString(),
      unit: '%',
      tone: battery.value >= 60 ? 'good' : battery.value <= 20 ? 'warn' : 'neutral',
    });
  }
  if (rangeKmNorm !== null) {
    metrics.push({ label: 'Räckvidd', value: rangeKmNorm.toString(), unit: 'km' });
  }
  if (powerW !== null) {
    metrics.push({
      label: category === 'inverter' ? 'Produktion' : 'Effekt',
      value: Math.abs(powerW) >= 1000 ? (powerW / 1000).toFixed(2) : Math.round(powerW).toString(),
      unit: Math.abs(powerW) >= 1000 ? 'kW' : 'W',
      tone: powerW > 0 ? 'good' : 'neutral',
    });
  }
  if (energyTodayKwh !== null) {
    metrics.push({ label: 'Idag', value: energyTodayKwh.toFixed(1), unit: 'kWh' });
  }
  if (chargingStatus) {
    metrics.push({
      label: 'Status',
      value: chargingStatus,
      tone: chargingStatus === 'Laddar' || chargingStatus === 'Producerar' ? 'good' : 'neutral',
    });
  }

  // Convert flattened map to plain object for debugging/inspection
  const plainRaw: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(attrs)) {
    plainRaw[k] = v.unit ? `${v.value} ${v.unit}` : v.value;
  }

  return {
    id: String(raw?.id ?? crypto.randomUUID()),
    name: String(info.name ?? raw?.name ?? info.model ?? 'Kopplad enhet'),
    brand: String(info.brand ?? raw?.brand ?? 'Tibber'),
    model: String(info.model ?? raw?.model ?? ''),
    category,
    source: 'tibber_data_api',
    online: raw?.online !== false && attrs.connectivity?.value !== 'offline',
    lastUpdated: raw?.lastSeen ?? raw?.updatedAt ?? new Date().toISOString(),
    metrics,
    batteryPercent: battery ? Math.round(battery.value) : null,
    rangeKm: rangeKmNorm,
    chargingStatus,
    powerW,
    energyTodayKwh,
    energyTotalKwh,
    rawAttributes: plainRaw,
  };
}

function isNibeOrHeatPump(raw: any, normalized: ConnectedDevice): boolean {
  const hay = `${normalized.brand} ${normalized.model} ${normalized.name} ${raw?.category ?? ''}`.toLowerCase();
  return hay.includes('nibe') || normalized.category === 'heat_pump' || normalized.category === 'thermostat';
}

function extractNibeFromDataApi(raw: any, normalized: ConnectedDevice): NibeTelemetry {
  const attrs = flattenDeviceFields(raw);
  const supply = findEntryNumeric(attrs, [/supply|bt2/i])?.value ?? null;
  const ret = findEntryNumeric(attrs, [/return|bt3/i])?.value ?? null;
  return {
    source: 'tibber_data_api',
    connected: normalized.online,
    writable: false,
    name: normalized.name || 'NIBE S735-4',
    model: normalized.model || 'S735-4 (via Tibber)',
    outdoorTemp: findEntryNumeric(attrs, [/outdoor|outside|bt1/i])?.value ?? null,
    indoorTemp: findEntryNumeric(attrs, [/indoor|room|current.*temp|bt50|temperature$/i])?.value ?? null,
    indoorHumidity: findEntryNumeric(attrs, [/humid/i])?.value ?? null,
    targetTemp: findEntryNumeric(attrs, [/target.*temp|setpoint/i])?.value ?? null,
    hotWaterTemp: findEntryNumeric(attrs, [/water.*temp|dhw|bt7/i])?.value ?? null,
    hotWaterChargingTemp: findEntryNumeric(attrs, [/water.*charg|bt6/i])?.value ?? null,
    supplyTemp: supply,
    returnTemp: ret,
    deltaT: supply != null && ret != null ? Number((supply - ret).toFixed(1)) : null,
    compressorHz: findEntryNumeric(attrs, [/compressor|freq/i])?.value ?? null,
    electricalAdditionKw: findEntryNumeric(attrs, [/add.*heat|elpatron|electric.*add/i])?.value ?? null,
    degreeMinutes: findEntryNumeric(attrs, [/degree.*min/i])?.value ?? null,
    heatingCurve: null,
    curveOffset: null,
    moreHotWaterHours: null,
    operatingMode: translateDeviceStatus(findEntryString(attrs, [/mode|status|priority|state/i])) ?? 'Ansluten via Tibber',
    lastUpdated: normalized.lastUpdated ?? new Date().toISOString(),
  };
}
