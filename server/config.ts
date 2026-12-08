import dotenv from 'dotenv';
import path from 'node:path';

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
  growattGrottUrl: string;
  solarLat: number;
  solarLon: number;
  solarLocationLabel: string;
  solarKwp: number;
  solarTilt: number;
  solarAzimuth: number;
}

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

export function loadConfig(): AppConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const defaultPort = isProduction ? 3050 : 3001;

  return {
    port: parseNumber(process.env.SERVER_PORT ?? process.env.PORT, defaultPort),
    isProduction,
    dataDir: path.resolve(process.cwd(), '.data'),
    tibberAccessToken: (process.env.TIBBER_ACCESS_TOKEN ?? '').trim(),
    tibberHomeId: (process.env.TIBBER_HOME_ID ?? '').trim(),
    tibberClientId: (process.env.TIBBER_CLIENT_ID ?? '').trim(),
    tibberClientSecret: (process.env.TIBBER_CLIENT_SECRET ?? '').trim(),
    tibberRedirectUri: (
      process.env.TIBBER_REDIRECT_URI ?? 'http://192.168.1.29:3050/api/auth/tibber/callback'
    ).trim(),
    tibberAppEmail: (process.env.TIBBER_APP_EMAIL ?? '').trim(),
    tibberAppPassword: (process.env.TIBBER_APP_PASSWORD ?? '').trim(),
    mainFuseAmps: parseNumber(process.env.HOME_MAIN_FUSE_AMPS, 20),
    nibeModbusHost: (process.env.NIBE_MODBUS_HOST ?? '').trim(),
    nibeModbusPort: parseNumber(process.env.NIBE_MODBUS_PORT, 502),
    nibeModbusUnitId: parseNumber(process.env.NIBE_MODBUS_UNIT_ID, 1),
    nibeModbusHumidityRegister: parseOptionalInt(process.env.NIBE_MODBUS_HUMIDITY_REG),
    nibeStartAdditionDm: parseOptionalInt(process.env.NIBE_START_ADDITION_DM),
    myUplinkClientId: (process.env.MYUPLINK_CLIENT_ID ?? '').trim(),
    myUplinkClientSecret: (process.env.MYUPLINK_CLIENT_SECRET ?? '').trim(),
    myUplinkRedirectUri: (
      process.env.MYUPLINK_REDIRECT_URI ?? 'http://192.168.1.29:3050/api/auth/myuplink/callback'
    ).trim(),
    growattGrottUrl: (process.env.GROTT_URL ?? '').trim().replace(/\/+$/, ''),
    // Default coordinates: Katjavägen 3, Fjärås (Halland) + 4.0 kWp Growatt MOD 4000TL3-XH
    solarLat: parseNumber(process.env.SOLAR_LAT, 57.4591),
    solarLon: parseNumber(process.env.SOLAR_LON, 12.1751),
    solarLocationLabel: (process.env.SOLAR_LOCATION_LABEL ?? 'Fjärås').trim(),
    solarKwp: parseNumber(process.env.SOLAR_KWP, 4.0),
    solarTilt: parseNumber(process.env.SOLAR_TILT, 30),
    // Open-Meteo azimuth: 0 = South, -90 = East, 90 = West
    solarAzimuth: parseNumber(process.env.SOLAR_AZIMUTH, 0),
  };
}
