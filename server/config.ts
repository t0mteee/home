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
  mainFuseAmps: number;
  nibeModbusHost: string;
  nibeModbusPort: number;
  nibeModbusUnitId: number;
  nibeModbusHumidityRegister: number | null;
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
  return Number.isInteger(n) && n > 0 ? n : null;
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
      process.env.TIBBER_REDIRECT_URI ?? 'http://localhost:3050/api/auth/tibber/callback'
    ).trim(),
    mainFuseAmps: parseNumber(process.env.HOME_MAIN_FUSE_AMPS, 20),
    nibeModbusHost: (process.env.NIBE_MODBUS_HOST ?? '').trim(),
    nibeModbusPort: parseNumber(process.env.NIBE_MODBUS_PORT, 502),
    nibeModbusUnitId: parseNumber(process.env.NIBE_MODBUS_UNIT_ID, 1),
    nibeModbusHumidityRegister: parseOptionalInt(process.env.NIBE_MODBUS_HUMIDITY_REG),
    // Default coordinates (central Sweden) + 4.0 kWp matching Growatt MOD 4000TL3-XH; override in .env.local
    solarLat: parseNumber(process.env.SOLAR_LAT, 59.33),
    solarLon: parseNumber(process.env.SOLAR_LON, 18.07),
    solarLocationLabel: (process.env.SOLAR_LOCATION_LABEL ?? 'Sverige').trim(),
    solarKwp: parseNumber(process.env.SOLAR_KWP, 4.0),
    solarTilt: parseNumber(process.env.SOLAR_TILT, 30),
    // Open-Meteo azimuth: 0 = South, -90 = East, 90 = West
    solarAzimuth: parseNumber(process.env.SOLAR_AZIMUTH, 0),
  };
}
