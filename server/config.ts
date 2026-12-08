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
  peakTargetKw: number;
  nibeModbusHost: string;
  nibeModbusPort: number;
  nibeModbusUnitId: number;
}

function parseNumber(val: string | undefined, fallback: number): number {
  if (!val) return fallback;
  const parsed = Number(val);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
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
    peakTargetKw: parseNumber(process.env.HOME_PEAK_TARGET_KW, 5.0),
    nibeModbusHost: (process.env.NIBE_MODBUS_HOST ?? '').trim(),
    nibeModbusPort: parseNumber(process.env.NIBE_MODBUS_PORT, 502),
    nibeModbusUnitId: parseNumber(process.env.NIBE_MODBUS_UNIT_ID, 1),
  };
}
