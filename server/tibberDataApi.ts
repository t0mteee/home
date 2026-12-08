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
  expiresAt: number; // epoch ms
  scope?: string;
}

interface PendingAuth {
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
}

interface DevicesCache {
  devices: ConnectedDevice[];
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
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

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

        const normalized = normalizeDataApiDevice(detailed);
        allDevices.push(normalized);

        if (!nibe && isNibeOrHeatPump(detailed, normalized)) {
          nibe = extractNibeFromDataApi(detailed, normalized);
        }
      }
    }

    this.devicesCache = { devices: allDevices, nibe, fetchedAt: Date.now() };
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
    return 'http://localhost:3000/api/auth/tibber/callback';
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

function flattenAttributes(raw: any): Record<string, any> {
  const result: Record<string, any> = {};
  const attrs = raw?.attributes;

  if (Array.isArray(attrs)) {
    for (const entry of attrs) {
      if (!entry) continue;
      const key = entry.id ?? entry.name ?? entry.key;
      if (key) result[String(key)] = entry.value ?? entry.state ?? entry;
    }
  } else if (attrs && typeof attrs === 'object') {
    Object.assign(result, attrs);
  }

  if (Array.isArray(raw?.capabilities)) {
    for (const cap of raw.capabilities) {
      if (!cap) continue;
      const key = cap.id ?? cap.name;
      if (key && cap.value !== undefined) result[String(key)] = cap.value;
    }
  }

  return result;
}

function findNumeric(attrs: Record<string, any>, patterns: RegExp[]): number | null {
  for (const [key, value] of Object.entries(attrs)) {
    if (patterns.some((p) => p.test(key))) {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'object' && value !== null && typeof value.value === 'number') {
        return value.value;
      }
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
        return Number(value);
      }
    }
  }
  return null;
}

function findString(attrs: Record<string, any>, patterns: RegExp[]): string | null {
  for (const [key, value] of Object.entries(attrs)) {
    if (patterns.some((p) => p.test(key))) {
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'object' && value !== null && typeof value.value === 'string') {
        return value.value.trim();
      }
    }
  }
  return null;
}

function detectCategory(raw: any): ConnectedDevice['category'] {
  const text = `${raw?.category ?? ''} ${raw?.type ?? ''} ${raw?.info?.brand ?? ''} ${raw?.info?.model ?? ''} ${raw?.info?.name ?? ''}`.toLowerCase();
  if (text.includes('nibe') || text.includes('heat') || text.includes('pump')) return 'heat_pump';
  if (text.includes('thermostat')) return 'thermostat';
  if (text.includes('charger') || text.includes('evse') || text.includes('easee') || text.includes('zaptec')) return 'charger';
  if (text.includes('vehicle') || text.includes('car') || text.includes('tesla') || text.includes('volvo') || text.includes('polestar')) return 'vehicle';
  if (text.includes('pulse') || text.includes('watty') || text.includes('meter')) return 'meter';
  if (text.includes('inverter') || text.includes('solar') || text.includes('battery')) return 'inverter';
  return 'other';
}

function normalizeDataApiDevice(raw: any): ConnectedDevice {
  const info = raw?.info ?? {};
  const attrs = flattenAttributes(raw);
  const category = detectCategory(raw);
  const metrics: NormalizedDeviceMetric[] = [];

  const indoorTemp = findNumeric(attrs, [/indoor|room|current.*temp|temperature$/i]);
  const targetTemp = findNumeric(attrs, [/target.*temp|setpoint/i]);
  const outdoorTemp = findNumeric(attrs, [/outdoor|outside|ambient/i]);
  const hotWater = findNumeric(attrs, [/water.*temp|dhw|bt7/i]);
  const battery = findNumeric(attrs, [/battery|soc|charge.*level|stateOfCharge/i]);
  const power = findNumeric(attrs, [/power|watt/i]);
  const status = findString(attrs, [/status|mode|state|charging/i]);

  if (indoorTemp !== null) {
    metrics.push({ label: 'Innetemp', value: indoorTemp.toFixed(1), unit: '°C' });
  }
  if (targetTemp !== null) {
    metrics.push({ label: 'Måltemp', value: targetTemp.toFixed(1), unit: '°C' });
  }
  if (outdoorTemp !== null) {
    metrics.push({ label: 'Utetemp', value: outdoorTemp.toFixed(1), unit: '°C' });
  }
  if (hotWater !== null) {
    metrics.push({ label: 'Varmvatten', value: hotWater.toFixed(1), unit: '°C' });
  }
  if (battery !== null) {
    metrics.push({
      label: 'Batteri',
      value: Math.round(battery).toString(),
      unit: '%',
      tone: battery >= 60 ? 'good' : battery <= 20 ? 'warn' : 'neutral',
    });
  }
  if (power !== null) {
    metrics.push({
      label: 'Effekt',
      value: power >= 1000 ? (power / 1000).toFixed(2) : Math.round(power).toString(),
      unit: power >= 1000 ? 'kW' : 'W',
    });
  }
  if (status) {
    metrics.push({ label: 'Status', value: status });
  }

  return {
    id: String(raw?.id ?? crypto.randomUUID()),
    name: String(info.name ?? raw?.name ?? info.model ?? 'Kopplad enhet'),
    brand: String(info.brand ?? raw?.brand ?? 'Tibber'),
    model: String(info.model ?? raw?.model ?? ''),
    category,
    source: 'tibber_data_api',
    online: raw?.online !== false && attrs.connectivity !== 'offline',
    lastUpdated: raw?.lastSeen ?? raw?.updatedAt ?? new Date().toISOString(),
    metrics,
    rawAttributes: attrs,
  };
}

function isNibeOrHeatPump(raw: any, normalized: ConnectedDevice): boolean {
  const hay = `${normalized.brand} ${normalized.model} ${normalized.name} ${raw?.category ?? ''}`.toLowerCase();
  return hay.includes('nibe') || normalized.category === 'heat_pump' || normalized.category === 'thermostat';
}

function extractNibeFromDataApi(raw: any, normalized: ConnectedDevice): NibeTelemetry {
  const attrs = normalized.rawAttributes ?? {};
  return {
    source: 'tibber_data_api',
    connected: normalized.online,
    name: normalized.name || 'NIBE S735-4',
    model: normalized.model || 'S735-4 (via Tibber)',
    outdoorTemp: findNumeric(attrs, [/outdoor|outside|bt1/i]),
    indoorTemp: findNumeric(attrs, [/indoor|room|current.*temp|bt50|temperature$/i]),
    targetTemp: findNumeric(attrs, [/target.*temp|setpoint/i]),
    hotWaterTemp: findNumeric(attrs, [/water.*temp|dhw|bt7/i]),
    hotWaterChargingTemp: findNumeric(attrs, [/water.*charg|bt6/i]),
    supplyTemp: findNumeric(attrs, [/supply|bt2/i]),
    returnTemp: findNumeric(attrs, [/return|bt3/i]),
    compressorHz: findNumeric(attrs, [/compressor|freq/i]),
    electricalAdditionKw: findNumeric(attrs, [/add.*heat|elpatron|electric.*add/i]),
    degreeMinutes: findNumeric(attrs, [/degree.*min/i]),
    operatingMode: findString(attrs, [/mode|status|priority|state/i]) ?? 'Ansluten via Tibber',
    lastUpdated: normalized.lastUpdated ?? new Date().toISOString(),
  };
}
