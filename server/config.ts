import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import type { SecretSource, UiSettingsPayload, UiSettingsUpdate } from '../shared/types.js';

// Load .env.local first (overrides .env), then .env
dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export interface AppConfig {
  port: number;
  isProduction: boolean;
  dataDir: string;
  tibberAccessToken: string;
  tibberHomeId: string;
  tibberClientId: string;
  tibberClientSecret: string;
  tibberRedirectUri: string;
  tibberAppEmail: string;
  tibberAppPassword: string;
  mainFuseAmps: number;
  nibeModbusHost: string;
  nibeModbusPort: number;
  nibeModbusUnitId: number;
  nibeModbusHumidityRegister: number | null;
  nibeStartAdditionDm: number | null;
  myUplinkClientId: string;
  myUplinkClientSecret: string;
  myUplinkRedirectUri: string;
  homeConnectClientId: string;
  homeConnectClientSecret: string;
  homeConnectRedirectUri: string;
  calendarIcsUrl: string;
  growattGrottUrl: string;
  solarLat: number;
  solarLon: number;
  solarLocationLabel: string;
  solarKwp: number;
  solarTilt: number;
  solarAzimuth: number;
}

type PersistedSettings = Partial<
  Omit<AppConfig, 'port' | 'isProduction' | 'dataDir'>
>;

function parseNumber(val: string | undefined, fallback: number): number {
  if (val == null || val.trim() === '') return fallback;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseOptionalInt(val: string | undefined): number | null {
  if (!val || !val.trim()) return null;
  const n = Number(val);
  return Number.isInteger(n) ? n : null;
}

function cleanSecretInput(raw: string): string {
  // Trim whitespace and accidental surrounding quotes pasted from .env files
  return raw.trim().replace(/^["']|["']$/g, '').trim();
}

function getSettingsFilePath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}

function readPersistedSettings(dataDir: string): PersistedSettings {
  const filePath = getSettingsFilePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as PersistedSettings;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// Only override .env.local if the saved override is actually non-empty
function pickStr(override: unknown, envVal: string): string {
  if (typeof override === 'string' && override.trim().length > 0) {
    return override.trim();
  }
  return envVal;
}

function pickNum(override: unknown, envVal: number): number {
  if (typeof override === 'number' && Number.isFinite(override)) return override;
  return envVal;
}

function pickOptInt(override: unknown, envVal: number | null): number | null {
  if (typeof override === 'number' && Number.isInteger(override)) return override;
  return envVal;
}

export function loadConfig(): AppConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const defaultPort = isProduction ? 3050 : 3001;
  const dataDir = path.resolve(process.cwd(), '.data');
  const saved = readPersistedSettings(dataDir);

  return {
    port: parseNumber(process.env.SERVER_PORT ?? process.env.PORT, defaultPort),
    isProduction,
    dataDir,
    tibberAccessToken: pickStr(
      saved.tibberAccessToken,
      cleanSecretInput(process.env.TIBBER_ACCESS_TOKEN ?? ''),
    ),
    tibberHomeId: pickStr(saved.tibberHomeId, (process.env.TIBBER_HOME_ID ?? '').trim()),
    tibberClientId: pickStr(saved.tibberClientId, (process.env.TIBBER_CLIENT_ID ?? '').trim()),
    tibberClientSecret: pickStr(
      saved.tibberClientSecret,
      cleanSecretInput(process.env.TIBBER_CLIENT_SECRET ?? ''),
    ),
    tibberRedirectUri: pickStr(
      saved.tibberRedirectUri,
      (process.env.TIBBER_REDIRECT_URI ?? 'http://192.168.1.29:3050/api/auth/tibber/callback').trim(),
    ),
    tibberAppEmail: pickStr(saved.tibberAppEmail, (process.env.TIBBER_APP_EMAIL ?? '').trim()),
    tibberAppPassword: pickStr(
      saved.tibberAppPassword,
      cleanSecretInput(process.env.TIBBER_APP_PASSWORD ?? ''),
    ),
    mainFuseAmps: pickNum(saved.mainFuseAmps, parseNumber(process.env.HOME_MAIN_FUSE_AMPS, 20)),
    nibeModbusHost: pickStr(saved.nibeModbusHost, (process.env.NIBE_MODBUS_HOST ?? '').trim()),
    nibeModbusPort: pickNum(saved.nibeModbusPort, parseNumber(process.env.NIBE_MODBUS_PORT, 502)),
    nibeModbusUnitId: pickNum(
      saved.nibeModbusUnitId,
      parseNumber(process.env.NIBE_MODBUS_UNIT_ID, 1),
    ),
    nibeModbusHumidityRegister: pickOptInt(
      saved.nibeModbusHumidityRegister,
      parseOptionalInt(process.env.NIBE_MODBUS_HUMIDITY_REG),
    ),
    nibeStartAdditionDm: pickOptInt(
      saved.nibeStartAdditionDm,
      parseOptionalInt(process.env.NIBE_START_ADDITION_DM),
    ),
    myUplinkClientId: pickStr(saved.myUplinkClientId, (process.env.MYUPLINK_CLIENT_ID ?? '').trim()),
    myUplinkClientSecret: pickStr(
      saved.myUplinkClientSecret,
      cleanSecretInput(process.env.MYUPLINK_CLIENT_SECRET ?? ''),
    ),
    myUplinkRedirectUri: pickStr(
      saved.myUplinkRedirectUri,
      (
        process.env.MYUPLINK_REDIRECT_URI ?? 'http://192.168.1.100:3050/api/auth/myuplink/callback'
      ).trim(),
    ),
    homeConnectClientId: pickStr(
      saved.homeConnectClientId,
      (process.env.HOME_CONNECT_CLIENT_ID ?? '').trim(),
    ),
    homeConnectClientSecret: pickStr(
      saved.homeConnectClientSecret,
      cleanSecretInput(process.env.HOME_CONNECT_CLIENT_SECRET ?? ''),
    ),
    homeConnectRedirectUri: pickStr(
      saved.homeConnectRedirectUri,
      (
        process.env.HOME_CONNECT_REDIRECT_URI ??
        'http://192-168-1-100.nip.io:3050/api/auth/homeconnect/callback'
      ).trim(),
    ),
    calendarIcsUrl: pickStr(
      saved.calendarIcsUrl,
      cleanSecretInput(process.env.CALENDAR_ICS_URL ?? ''),
    ),
    growattGrottUrl: pickStr(
      saved.growattGrottUrl,
      (process.env.GROTT_URL ?? '').trim(),
    ).replace(/\/+$/, ''),
    // Default coordinates: Katjavägen 3, Fjärås (Halland) + 4.0 kWp Growatt MOD 4000TL3-XH
    solarLat: pickNum(saved.solarLat, parseNumber(process.env.SOLAR_LAT, 57.4591)),
    solarLon: pickNum(saved.solarLon, parseNumber(process.env.SOLAR_LON, 12.1751)),
    solarLocationLabel: pickStr(
      saved.solarLocationLabel,
      (process.env.SOLAR_LOCATION_LABEL ?? 'Fjärås').trim(),
    ),
    solarKwp: pickNum(saved.solarKwp, parseNumber(process.env.SOLAR_KWP, 4.0)),
    solarTilt: pickNum(saved.solarTilt, parseNumber(process.env.SOLAR_TILT, 30)),
    solarAzimuth: pickNum(saved.solarAzimuth, parseNumber(process.env.SOLAR_AZIMUTH, 0)),
  };
}

export function saveConfigOverrides(dataDir: string, update: UiSettingsUpdate): AppConfig {
  const existing = readPersistedSettings(dataDir);
  const next: PersistedSettings = { ...existing };

  // Write-only secrets: empty string keeps existing; explicit non-empty updates; null reverts to .env.local
  const secretKeys = [
    'tibberAccessToken',
    'tibberClientSecret',
    'tibberAppPassword',
    'myUplinkClientSecret',
    'homeConnectClientSecret',
    'calendarIcsUrl',
  ] as const;

  for (const key of secretKeys) {
    const val = update[key];
    if (val === null) {
      delete next[key];
    } else if (typeof val === 'string') {
      const cleaned = cleanSecretInput(val);
      if (cleaned.length > 0) {
        next[key] = cleaned;
      }
    }
  }

  // Plain string fields: empty string clears override (so .env.local is never accidentally wiped)
  const stringKeys = [
    'tibberHomeId',
    'tibberClientId',
    'tibberRedirectUri',
    'tibberAppEmail',
    'nibeModbusHost',
    'myUplinkClientId',
    'myUplinkRedirectUri',
    'homeConnectClientId',
    'homeConnectRedirectUri',
    'growattGrottUrl',
    'solarLocationLabel',
  ] as const;

  for (const key of stringKeys) {
    const val = update[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0) {
        next[key] = trimmed;
      } else {
        delete next[key];
      }
    }
  }

  // Numeric fields
  const numKeys = [
    'mainFuseAmps',
    'nibeModbusPort',
    'nibeModbusUnitId',
    'solarLat',
    'solarLon',
    'solarKwp',
    'solarTilt',
    'solarAzimuth',
  ] as const;

  for (const key of numKeys) {
    const val = update[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      next[key] = val;
    }
  }

  // Optional integer fields
  const optIntKeys = ['nibeModbusHumidityRegister', 'nibeStartAdditionDm'] as const;
  for (const key of optIntKeys) {
    const val = update[key];
    if (val === null) {
      delete next[key];
    } else if (typeof val === 'number' && Number.isInteger(val)) {
      next[key] = val;
    }
  }

  const filePath = getSettingsFilePath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), { mode: 0o600 });

  return loadConfig();
}

function getSecretSource(savedVal: unknown, envVal: string | undefined): SecretSource {
  if (typeof savedVal === 'string' && savedVal.trim().length > 0) return 'settings';
  if (envVal && envVal.trim().length > 0) return 'env';
  return 'none';
}

export function getSanitizedConfigForUi(config: AppConfig): UiSettingsPayload {
  const saved = readPersistedSettings(config.dataDir);
  return {
    hasTibberAccessToken: Boolean(config.tibberAccessToken),
    tibberAccessTokenSource: getSecretSource(
      saved.tibberAccessToken,
      process.env.TIBBER_ACCESS_TOKEN,
    ),
    hasTibberClientSecret: Boolean(config.tibberClientSecret),
    tibberClientSecretSource: getSecretSource(
      saved.tibberClientSecret,
      process.env.TIBBER_CLIENT_SECRET,
    ),
    hasTibberAppPassword: Boolean(config.tibberAppPassword),
    tibberAppPasswordSource: getSecretSource(
      saved.tibberAppPassword,
      process.env.TIBBER_APP_PASSWORD,
    ),
    hasMyUplinkClientSecret: Boolean(config.myUplinkClientSecret),
    myUplinkClientSecretSource: getSecretSource(
      saved.myUplinkClientSecret,
      process.env.MYUPLINK_CLIENT_SECRET,
    ),
    hasHomeConnectClientSecret: Boolean(config.homeConnectClientSecret),
    homeConnectClientSecretSource: getSecretSource(
      saved.homeConnectClientSecret,
      process.env.HOME_CONNECT_CLIENT_SECRET,
    ),
    hasCalendarIcsUrl: Boolean(config.calendarIcsUrl),
    calendarIcsUrlSource: getSecretSource(
      saved.calendarIcsUrl,
      process.env.CALENDAR_ICS_URL,
    ),
    tibberHomeId: config.tibberHomeId,
    tibberClientId: config.tibberClientId,
    tibberRedirectUri: config.tibberRedirectUri,
    tibberAppEmail: config.tibberAppEmail,
    mainFuseAmps: config.mainFuseAmps,
    nibeModbusHost: config.nibeModbusHost,
    nibeModbusPort: config.nibeModbusPort,
    nibeModbusUnitId: config.nibeModbusUnitId,
    nibeModbusHumidityRegister: config.nibeModbusHumidityRegister,
    nibeStartAdditionDm: config.nibeStartAdditionDm,
    myUplinkClientId: config.myUplinkClientId,
    myUplinkRedirectUri: config.myUplinkRedirectUri,
    homeConnectClientId: config.homeConnectClientId,
    homeConnectRedirectUri: config.homeConnectRedirectUri,
    growattGrottUrl: config.growattGrottUrl,
    solarLat: config.solarLat,
    solarLon: config.solarLon,
    solarLocationLabel: config.solarLocationLabel,
    solarKwp: config.solarKwp,
    solarTilt: config.solarTilt,
    solarAzimuth: config.solarAzimuth,
  };
}
