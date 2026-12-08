import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { ConnectedDevice, DashboardSnapshot, NibeTelemetry } from '../shared/types.js';
import { loadConfig } from './config.js';
import { getDemoSnapshot, nextDemoLiveMeasurement } from './demoData.js';
import { readNibeModbus, writeNibeControl } from './nibeModbus.js';
import { fetchSolarForecast } from './solarForecast.js';
import { TibberDataApiClient } from './tibberDataApi.js';
import { clearTibberGraphqlCache, fetchTibberGraphqlOverview } from './tibberGraphql.js';
import { TibberPulseManager } from './tibberLive.js';

const config = loadConfig();
const app = express();
const pulseManager = new TibberPulseManager();
const dataApiClient = new TibberDataApiClient(config);

app.use(express.json());

let demoModeForced = !config.tibberAccessToken && !dataApiClient.isAuthenticated();

interface SolarOverrides {
  lat?: number;
  lon?: number;
  kwp?: number;
  tilt?: number;
  azimuth?: number;
}

function parseSolarOverrides(query: express.Request['query']): SolarOverrides {
  const num = (v: unknown): number | undefined => {
    if (typeof v !== 'string' || !v.trim()) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    lat: num(query.lat),
    lon: num(query.lon),
    kwp: num(query.kwp),
    tilt: num(query.tilt),
    azimuth: num(query.azimuth),
  };
}

async function buildLiveSnapshot(
  forceRefresh = false,
  solarOverrides: SolarOverrides = {},
): Promise<DashboardSnapshot> {
  const warnings: string[] = [];
  let gqlData = null;
  let gqlConnected = false;

  if (config.tibberAccessToken) {
    try {
      gqlData = await fetchTibberGraphqlOverview(
        config.tibberAccessToken,
        config.tibberHomeId || undefined,
        forceRefresh,
      );
      gqlConnected = true;

      if (gqlData.realTimeConsumptionEnabled) {
        pulseManager.start(
          config.tibberAccessToken,
          gqlData.homeId,
          gqlData.websocketSubscriptionUrl,
        );
      }
    } catch (err) {
      warnings.push(
        `Tibber GraphQL: ${err instanceof Error ? err.message : 'Kunde inte hämta data'}`,
      );
    }
  } else {
    warnings.push(
      'TIBBER_ACCESS_TOKEN saknas i .env.local (krävs för priser, historik & Tibber Pulse).',
    );
  }

  let dataApiDevices: ConnectedDevice[] = [];
  let dataApiNibe: NibeTelemetry | null = null;
  let dataApiConnected = false;

  if (dataApiClient.isAuthenticated()) {
    try {
      const res = await dataApiClient.getDevicesAndNibe(forceRefresh);
      dataApiDevices = res.devices;
      dataApiNibe = res.nibe;
      dataApiConnected = true;
    } catch (err) {
      warnings.push(
        `Tibber Data API: ${err instanceof Error ? err.message : 'Kunde inte hämta enheter'}`,
      );
    }
  }

  const [modbusNibe, solarForecast] = await Promise.all([
    config.nibeModbusHost
      ? readNibeModbus(
          {
            host: config.nibeModbusHost,
            port: config.nibeModbusPort,
            unitId: config.nibeModbusUnitId,
            humidityRegister: config.nibeModbusHumidityRegister,
          },
          forceRefresh,
        )
      : Promise.resolve(null),
    fetchSolarForecast(
      {
        lat: solarOverrides.lat ?? config.solarLat,
        lon: solarOverrides.lon ?? config.solarLon,
        locationLabel: config.solarLocationLabel,
        kwp: solarOverrides.kwp ?? config.solarKwp,
        tilt: solarOverrides.tilt ?? config.solarTilt,
        azimuth: solarOverrides.azimuth ?? config.solarAzimuth,
      },
      forceRefresh,
    ),
  ]);

  const nibeModbusConnected = Boolean(modbusNibe?.connected);
  if (modbusNibe && !modbusNibe.connected && modbusNibe.error) {
    warnings.push(modbusNibe.error);
  }

  // Prefer local Modbus TCP for deep metrics, enrich with Data API if any field is missing
  let nibe: NibeTelemetry;
  if (modbusNibe && modbusNibe.connected) {
    nibe = {
      ...modbusNibe,
      indoorTemp: modbusNibe.indoorTemp ?? dataApiNibe?.indoorTemp ?? null,
      indoorHumidity: modbusNibe.indoorHumidity ?? dataApiNibe?.indoorHumidity ?? null,
      targetTemp: modbusNibe.targetTemp ?? dataApiNibe?.targetTemp ?? null,
    };
  } else if (dataApiNibe) {
    nibe = dataApiNibe;
  } else if (modbusNibe) {
    nibe = modbusNibe;
  } else {
    nibe = {
      source: 'unconfigured',
      connected: false,
      writable: false,
      name: 'NIBE S735-4',
      model: 'Ej ansluten ännu',
      outdoorTemp: null,
      indoorTemp: null,
      indoorHumidity: null,
      targetTemp: null,
      hotWaterTemp: null,
      hotWaterChargingTemp: null,
      supplyTemp: null,
      returnTemp: null,
      deltaT: null,
      compressorHz: null,
      electricalAdditionKw: null,
      degreeMinutes: null,
      heatingCurve: null,
      curveOffset: null,
      moreHotWaterHours: null,
      operatingMode: null,
      lastUpdated: null,
    };
  }

  const latestLive = pulseManager.getLatest();
  const pulseLastError = pulseManager.getLastError();
  if (gqlConnected && gqlData && !gqlData.realTimeConsumptionEnabled) {
    warnings.push(
      'Tibber rapporterar realTimeConsumptionEnabled=false för valt hem. Kontrollera TIBBER_HOME_ID om du har flera hem.',
    );
  } else if (pulseLastError) {
    warnings.push(pulseLastError);
  }

  return {
    generatedAt: new Date().toISOString(),
    home: {
      id: gqlData?.homeId ?? 'home',
      name: gqlData?.homeName ?? 'Hemma',
      address: gqlData?.address ?? '',
      currency: gqlData?.currency ?? 'SEK',
      mainFuseSize: gqlData?.mainFuseSize ?? config.mainFuseAmps,
    },
    status: {
      mode: 'live',
      tibberGraphqlConfigured: Boolean(config.tibberAccessToken),
      tibberGraphqlConnected: gqlConnected,
      tibberPulseEnabled: gqlData?.realTimeConsumptionEnabled ?? false,
      tibberPulseConnected: pulseManager.isConnected(),
      tibberPulseMessages: pulseManager.getMessageCount(),
      tibberPulseLastError: pulseLastError,
      tibberDataApiConfigured: dataApiClient.isConfigured(),
      tibberDataApiConnected: dataApiConnected,
      nibeModbusConfigured: Boolean(config.nibeModbusHost),
      nibeModbusConnected,
      warnings,
    },
    prices: {
      resolution: gqlData?.resolution ?? 'QUARTER_HOURLY',
      current: gqlData?.currentPrice ?? null,
      today: gqlData?.todayPrices ?? [],
      tomorrow: gqlData?.tomorrowPrices ?? [],
      tomorrowAvailable: (gqlData?.tomorrowPrices?.length ?? 0) > 0,
    },
    consumption: {
      hourly: gqlData?.hourlyConsumption ?? [],
      daily: gqlData?.dailyConsumption ?? [],
      monthTotalKwh: gqlData?.monthTotalKwh ?? 0,
      monthTotalCost: gqlData?.monthTotalCost ?? 0,
      monthAvgUnitPrice: gqlData?.monthAvgUnitPrice ?? null,
      monthProductionKwh: gqlData?.monthProductionKwh ?? 0,
    },
    live: {
      latest: latestLive,
      history: pulseManager.getHistory(),
    },
    nibe,
    solarForecast,
    devices: dataApiDevices,
  };
}

// --- API Routes ---

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: demoModeForced ? 'demo' : 'live',
    tibberGraphqlConfigured: Boolean(config.tibberAccessToken),
    tibberDataApiConfigured: dataApiClient.isConfigured(),
    tibberDataApiAuthenticated: dataApiClient.isAuthenticated(),
    tibberPulseConnected: pulseManager.isConnected(),
    tibberPulseMessages: pulseManager.getMessageCount(),
    tibberPulseLastError: pulseManager.getLastError(),
    latestPowerW: pulseManager.getLatest()?.power ?? null,
    nibeModbusConfigured: Boolean(config.nibeModbusHost),
  });
});

// Sanitized raw Tibber Data API devices payload to inspect vendor-specific fields (Growatt/XPENG/Zaptec)
app.get('/api/debug/devices', async (_req, res) => {
  if (!dataApiClient.isAuthenticated()) {
    res.json({ authenticated: false, devices: [] });
    return;
  }
  try {
    await dataApiClient.getDevicesAndNibe(false);
    res.json({ authenticated: true, devices: dataApiClient.getRawDevicesDebug() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fel vid hämtning' });
  }
});

app.get('/api/overview', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const requestedDemo = req.query.demo === '1';
  const useDemo = requestedDemo || demoModeForced;
  const solarOverrides = parseSolarOverrides(req.query);

  if (useDemo) {
    const snap = getDemoSnapshot(config.mainFuseAmps);
    snap.status.tibberGraphqlConfigured = Boolean(config.tibberAccessToken);
    snap.status.tibberDataApiConfigured = dataApiClient.isConfigured();
    snap.status.tibberDataApiConnected = dataApiClient.isAuthenticated();
    snap.status.nibeModbusConfigured = Boolean(config.nibeModbusHost);
    res.json(snap);
    return;
  }

  try {
    const snapshot = await buildLiveSnapshot(forceRefresh, solarOverrides);
    res.json(snapshot);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Ett fel uppstod vid hämtning av energidata.',
    });
  }
});

// NIBE S735-4 local Modbus TCP write controls (More Hot Water & Curve Offset)
app.post('/api/nibe/control', async (req, res) => {
  if (demoModeForced) {
    res.json({ ok: true, demo: true });
    return;
  }

  if (!config.nibeModbusHost) {
    res.status(400).json({ ok: false, error: 'NIBE_MODBUS_HOST är inte konfigurerad i .env.local.' });
    return;
  }

  const { type, hours, offset } = req.body ?? {};
  const modbusCfg = {
    host: config.nibeModbusHost,
    port: config.nibeModbusPort,
    unitId: config.nibeModbusUnitId,
  };

  if (type === 'hot_water' && typeof hours === 'number') {
    const result = await writeNibeControl(modbusCfg, { type: 'hot_water', hours });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  if (type === 'curve_offset' && typeof offset === 'number') {
    const result = await writeNibeControl(modbusCfg, { type: 'curve_offset', offset });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  res.status(400).json({ ok: false, error: 'Ogiltigt styrkommando.' });
});

app.post('/api/mode', (req, res) => {
  const mode = req.body?.mode;
  if (mode === 'demo') {
    demoModeForced = true;
  } else if (mode === 'live') {
    demoModeForced = false;
    clearTibberGraphqlCache();
  }
  res.json({ mode: demoModeForced ? 'demo' : 'live' });
});

app.get('/api/live/latest', (req, res) => {
  const useDemo = req.query.demo === '1' || demoModeForced;
  if (useDemo) {
    const latest = nextDemoLiveMeasurement();
    res.json({
      connected: true,
      messageCount: 1,
      lastError: null,
      latest,
      history: [],
    });
    return;
  }
  res.json({
    connected: pulseManager.isConnected(),
    messageCount: pulseManager.getMessageCount(),
    lastError: pulseManager.getLastError(),
    latest: pulseManager.getLatest(),
    history: pulseManager.getHistory(),
  });
});

// Server-Sent Events stream for real-time Tibber Pulse (or demo stream)
app.get('/api/live', (req, res) => {
  const useDemo = req.query.demo === '1' || demoModeForced;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (useDemo) {
    sendEvent('measurement', nextDemoLiveMeasurement());
    const timer = setInterval(() => {
      sendEvent('measurement', nextDemoLiveMeasurement());
    }, 2500);

    req.on('close', () => {
      clearInterval(timer);
    });
    return;
  }

  const latest = pulseManager.getLatest();
  if (latest) {
    sendEvent('measurement', latest);
  } else {
    sendEvent('status', { connected: pulseManager.isConnected() });
  }

  const unsubscribe = pulseManager.subscribe((measurement) => {
    sendEvent('measurement', measurement);
  });

  const keepAlive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 20_000);

  req.on('close', () => {
    unsubscribe();
    clearInterval(keepAlive);
  });
});

// --- Tibber Data API OAuth2 Routes ---

app.get('/api/auth/tibber/login', (req, res) => {
  try {
    const origin = `${req.protocol}://${req.get('host')}`;
    const url = dataApiClient.createAuthorizeUrl(origin);
    res.redirect(url);
  } catch (err) {
    res
      .status(400)
      .send(
        err instanceof Error
          ? err.message
          : 'Tibber Data API OAuth är inte konfigurerat i .env.local.',
      );
  }
});

app.get('/api/auth/tibber/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const error = typeof req.query.error === 'string' ? req.query.error : '';

  if (error) {
    res.redirect(`/?oauth=error&reason=${encodeURIComponent(error)}`);
    return;
  }

  if (!code || !state) {
    res.redirect('/?oauth=error&reason=missing_code');
    return;
  }

  try {
    await dataApiClient.handleCallback(code, state);
    if (config.tibberAccessToken || dataApiClient.isAuthenticated()) {
      demoModeForced = false;
    }
    res.redirect('/?oauth=connected');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'callback_failed';
    res.redirect(`/?oauth=error&reason=${encodeURIComponent(msg)}`);
  }
});

app.post('/api/auth/tibber/disconnect', (_req, res) => {
  dataApiClient.disconnect();
  res.json({ ok: true });
});

// Serve production Vite bundle when dist/ exists
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      next();
      return;
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Start server
const host = '0.0.0.0';
app.listen(config.port, host, () => {
  console.log(
    `[HomeEnergy] Server running at http://localhost:${config.port} (mode=${
      demoModeForced ? 'demo' : 'live'
    })`,
  );

  if (config.tibberAccessToken && !demoModeForced) {
    fetchTibberGraphqlOverview(config.tibberAccessToken, config.tibberHomeId || undefined)
      .then((data) => {
        console.log(`[HomeEnergy] Connected to Tibber home: ${data.homeName} (${data.homeId})`);
        if (data.realTimeConsumptionEnabled) {
          pulseManager.start(
            config.tibberAccessToken,
            data.homeId,
            data.websocketSubscriptionUrl,
          );
          console.log('[HomeEnergy] Tibber Pulse live stream started');
        }
      })
      .catch((err) => {
        console.warn('[HomeEnergy] Initial Tibber warm-up failed:', err.message);
      });
  }
});
