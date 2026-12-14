import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ConnectedDevice,
  DashboardSnapshot,
  NibeSettingsOverview,
  NibeTelemetry,
} from '../shared/types.js';
import { clearCalendarCache, fetchFamilyCalendar } from './calendarIcs.js';
import { getSanitizedConfigForUi, loadConfig, saveConfigOverrides } from './config.js';
import { getDemoSnapshot, nextDemoLiveMeasurement } from './demoData.js';
import { fetchGrowattLocal, getGrowattDebug, ingestGrottPush } from './growattLocal.js';
import { HomeConnectClient } from './homeConnect.js';
import { MyUplinkClient } from './myUplink.js';
import { NibeAutopilotManager } from './nibeAutopilot.js';
import { NibeElpatronTracker } from './nibeHistory.js';
import { readNibeModbus, writeNibeControl } from './nibeModbus.js';
import { fetchSmhiWeather } from './smhiWeather.js';
import { calibrateTodayForecast, fetchSolarForecast } from './solarForecast.js';
import { buildEnergyStrategy } from './strategyEngine.js';
import { TibberDataApiClient } from './tibberDataApi.js';
import { clearTibberGraphqlCache, fetchTibberGraphqlOverview } from './tibberGraphql.js';
import { TibberGridRewardsClient } from './tibberGridRewards.js';
import { TibberPulseManager } from './tibberLive.js';

const config = loadConfig();
const app = express();
const pulseManager = new TibberPulseManager(config.dataDir);
const dataApiClient = new TibberDataApiClient(config);
const myUplinkClient = new MyUplinkClient(config);
const homeConnectClient = new HomeConnectClient(config);
const gridRewardsClient = new TibberGridRewardsClient(config);
const elpatronTracker = new NibeElpatronTracker(config.dataDir);
const autopilotManager = new NibeAutopilotManager(config.dataDir);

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

function getModbusConfig() {
  if (!config.nibeModbusHost) return null;
  return {
    host: config.nibeModbusHost,
    port: config.nibeModbusPort,
    unitId: config.nibeModbusUnitId,
    humidityRegister: config.nibeModbusHumidityRegister,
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
          forceRefresh && !pulseManager.isConnected(),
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

  const modbusCfg = getModbusConfig();
  const [
    modbusNibe,
    myUplinkData,
    rawSolarForecast,
    gridRewards,
    growattLocal,
    homeConnect,
    calendar,
    weather,
  ] = await Promise.all([
    modbusCfg ? readNibeModbus(modbusCfg, forceRefresh) : Promise.resolve(null),
    myUplinkClient.isAuthenticated()
      ? myUplinkClient.getTelemetry(forceRefresh).catch((err) => {
          warnings.push(
            `myUplink: ${err instanceof Error ? err.message : 'Kunde inte hämta data'}`,
          );
          return null;
        })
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
    gridRewardsClient.refresh(forceRefresh),
    fetchGrowattLocal(config.growattGrottUrl, config.dataDir, forceRefresh),
    homeConnectClient.getOverview(gqlData?.currentPrice?.total ?? null, forceRefresh),
    fetchFamilyCalendar(config.calendarIcsUrl, forceRefresh),
    fetchSmhiWeather(
      {
        lat: solarOverrides.lat ?? config.solarLat,
        lon: solarOverrides.lon ?? config.solarLon,
        locationLabel: config.solarLocationLabel,
        dataDir: config.dataDir,
      },
      forceRefresh,
    ),
  ]);

  const actualSolarTodayKwh =
    growattLocal.energyTodayKwh ??
    dataApiDevices.find((d) => d.category === 'inverter')?.energyTodayKwh ??
    null;
  const solarForecast = calibrateTodayForecast(rawSolarForecast, actualSolarTodayKwh);

  // Enrich Growatt inverter device with real-time local Grott watts & today's kWh when available
  if (growattLocal.configured && growattLocal.pvPowerW != null) {
    const existingInvIdx = dataApiDevices.findIndex((d) => d.category === 'inverter');
    if (existingInvIdx !== -1) {
      const prev = dataApiDevices[existingInvIdx];
      dataApiDevices = dataApiDevices.map((d, idx) =>
        idx === existingInvIdx
          ? {
              ...prev,
              online: growattLocal.connected || prev.online,
              powerW: growattLocal.pvPowerW,
              energyTodayKwh: growattLocal.energyTodayKwh ?? prev.energyTodayKwh,
              chargingStatus: (growattLocal.pvPowerW ?? 0) > 10 ? 'Producerar' : 'Viloläge',
              lastUpdated: growattLocal.lastUpdated ?? prev.lastUpdated,
            }
          : d,
      );
    } else {
      dataApiDevices = [
        ...dataApiDevices,
        {
          id: 'growatt-local',
          name: 'Growatt MOD 4000TL3-XH',
          brand: 'Growatt',
          model: 'MOD 4000TL3-XH (Lokal Grott)',
          category: 'inverter',
          source: 'tibber_data_api',
          online: growattLocal.connected,
          powerW: growattLocal.pvPowerW,
          energyTodayKwh: growattLocal.energyTodayKwh ?? undefined,
          chargingStatus: (growattLocal.pvPowerW ?? 0) > 10 ? 'Producerar' : 'Viloläge',
          lastUpdated: growattLocal.lastUpdated ?? undefined,
          metrics: [],
        },
      ];
    }
  }

  const nibeModbusConnected = Boolean(modbusNibe?.connected);
  const myUplinkConnected = Boolean(myUplinkData?.connected);
  if (modbusNibe && !modbusNibe.connected && modbusNibe.error) {
    warnings.push(modbusNibe.error);
  }

  // Merge NIBE telemetry: Modbus TCP (real-time + writable) + myUplink v2 (wireless humidity & installer settings) + Tibber Data API fallback
  let nibe: NibeTelemetry;
  if (modbusNibe && modbusNibe.connected) {
    const supply = modbusNibe.supplyTemp ?? myUplinkData?.supplyTemp ?? null;
    const ret = modbusNibe.returnTemp ?? myUplinkData?.returnTemp ?? null;
    const defrostState =
      modbusNibe.defrostState === 'active' || modbusNibe.defrostState === 'passive'
        ? modbusNibe.defrostState
        : (myUplinkData?.defrostState ?? modbusNibe.defrostState ?? null);
    const defrostLabel =
      modbusNibe.defrostLabel ?? myUplinkData?.defrostLabel ?? null;

    // Prefer explicit alarm > defrost > myUplink rich status when 0 Hz > Modbus operating mode
    const mergedOperatingMode = modbusNibe.alarmActive
      ? modbusNibe.operatingMode
      : defrostLabel
        ? defrostLabel
        : modbusNibe.operatingMode ?? myUplinkData?.priorityLabel ?? 'Aktiv';

    const mergedCompressorStatus = modbusNibe.alarmActive
      ? modbusNibe.compressorStatus
      : defrostLabel
        ? defrostLabel
        : (modbusNibe.compressorHz ?? 0) === 0 && myUplinkData?.compressorStatus
          ? myUplinkData.compressorStatus
          : (modbusNibe.compressorStatus ?? myUplinkData?.compressorStatus ?? null);

    nibe = {
      ...modbusNibe,
      source: myUplinkConnected ? 'nibe_hybrid' : 'nibe_modbus',
      model: myUplinkConnected
        ? `Modbus TCP (${config.nibeModbusHost}) + myUplink`
        : modbusNibe.model,
      indoorTemp: modbusNibe.indoorTemp ?? myUplinkData?.indoorTemp ?? dataApiNibe?.indoorTemp ?? null,
      indoorHumidity:
        myUplinkData?.indoorHumidity ?? modbusNibe.indoorHumidity ?? dataApiNibe?.indoorHumidity ?? null,
      roomSensors: myUplinkData?.roomSensors?.length ? myUplinkData.roomSensors : undefined,
      outdoorTemp: modbusNibe.outdoorTemp ?? myUplinkData?.outdoorTemp ?? null,
      hotWaterTemp: modbusNibe.hotWaterTemp ?? myUplinkData?.hotWaterTemp ?? null,
      supplyTemp: supply,
      returnTemp: ret,
      deltaT: supply != null && ret != null ? Number((supply - ret).toFixed(1)) : modbusNibe.deltaT,
      targetTemp: modbusNibe.targetTemp ?? dataApiNibe?.targetTemp ?? null,
      heatingCurve: modbusNibe.heatingCurve ?? myUplinkData?.heatingCurve ?? null,
      curveOffset: modbusNibe.curveOffset ?? myUplinkData?.curveOffset ?? null,
      operatingMode: mergedOperatingMode,
      compressorStatus: mergedCompressorStatus,
      defrostState,
      defrostLabel,
      exhaustAirTemp: modbusNibe.exhaustAirTemp ?? myUplinkData?.exhaustAirTemp ?? null,
      extractAirTemp: modbusNibe.extractAirTemp ?? myUplinkData?.extractAirTemp ?? null,
      airflowM3h: modbusNibe.airflowM3h ?? myUplinkData?.airflowM3h ?? null,
      airflowDiffPressurePa:
        modbusNibe.airflowDiffPressurePa ?? myUplinkData?.airflowDiffPressurePa ?? null,
      fanSpeedPct: modbusNibe.fanSpeedPct ?? myUplinkData?.fanSpeedPct ?? null,
      pumpSpeedPct: modbusNibe.pumpSpeedPct ?? myUplinkData?.pumpSpeedPct ?? null,
    };
  } else if (myUplinkData && myUplinkData.connected) {
    const supply = myUplinkData.supplyTemp;
    const ret = myUplinkData.returnTemp;
    nibe = {
      source: 'myuplink',
      connected: true,
      writable: false,
      name: myUplinkData.productName || 'NIBE S735-4',
      model: 'myUplink API v2',
      outdoorTemp: myUplinkData.outdoorTemp,
      indoorTemp: myUplinkData.indoorTemp ?? dataApiNibe?.indoorTemp ?? null,
      indoorHumidity: myUplinkData.indoorHumidity,
      roomSensors: myUplinkData.roomSensors.length ? myUplinkData.roomSensors : undefined,
      targetTemp: dataApiNibe?.targetTemp ?? null,
      hotWaterTemp: myUplinkData.hotWaterTemp,
      hotWaterChargingTemp: null,
      supplyTemp: supply,
      returnTemp: ret,
      deltaT: supply != null && ret != null ? Number((supply - ret).toFixed(1)) : null,
      compressorHz: myUplinkData.compressorHz,
      electricalAdditionKw: myUplinkData.electricalAdditionKw,
      degreeMinutes: myUplinkData.degreeMinutes,
      heatingCurve: myUplinkData.heatingCurve,
      curveOffset: myUplinkData.curveOffset,
      moreHotWaterHours: null,
      operatingMode: myUplinkData.defrostLabel ?? myUplinkData.priorityLabel ?? 'Aktiv (myUplink)',
      compressorStatus: myUplinkData.compressorStatus,
      defrostState: myUplinkData.defrostState,
      defrostLabel: myUplinkData.defrostLabel,
      exhaustAirTemp: myUplinkData.exhaustAirTemp,
      extractAirTemp: myUplinkData.extractAirTemp,
      airflowM3h: myUplinkData.airflowM3h,
      airflowDiffPressurePa: myUplinkData.airflowDiffPressurePa,
      fanSpeedPct: myUplinkData.fanSpeedPct,
      pumpSpeedPct: myUplinkData.pumpSpeedPct,
      lastUpdated: myUplinkData.lastUpdated,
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

  // NIBE's own energy counters (produced vs used) + duschminuter from myUplink
  if (nibe.connected && myUplinkData?.connected) {
    nibe.hotWaterMinutes = myUplinkData.hotWaterMinutes ?? null;
    nibe.energyCounters = myUplinkData.energyCounters ?? null;
  }

  // Record elpatron & Heating/Hot-Water energy/cost sample for persistent daily history
  elpatronTracker.recordSample(nibe, gqlData?.currentPrice?.total ?? null);
  const elpatronHist = elpatronTracker.getSummary();

  // Build NIBE settings & elpatron overview
  const validModbusStart =
    modbusNibe?.settings?.startAdditionDm != null &&
    modbusNibe.settings.startAdditionDm <= -50 &&
    modbusNibe.settings.startAdditionDm >= -3000
      ? modbusNibe.settings.startAdditionDm
      : null;
  const rawMyUplinkStart = myUplinkData?.startAdditionDm ?? null;
  const validMyUplinkStart =
    rawMyUplinkStart != null && Math.abs(rawMyUplinkStart) >= 50 && Math.abs(rawMyUplinkStart) <= 3000
      ? -Math.abs(Math.round(rawMyUplinkStart))
      : null;
  const validConfigStart =
    config.nibeStartAdditionDm != null &&
    config.nibeStartAdditionDm <= -50 &&
    config.nibeStartAdditionDm >= -3000
      ? config.nibeStartAdditionDm
      : null;
  const startAddDm = validModbusStart ?? validMyUplinkStart ?? validConfigStart ?? -700;
  const startAddSource: NibeSettingsOverview['startAdditionSource'] =
    validModbusStart != null
      ? 'modbus'
      : validMyUplinkStart != null
        ? 'myuplink'
        : validConfigStart != null
          ? 'config'
          : 'default';
  const marginToAdditionDm =
    nibe.degreeMinutes != null && startAddDm < 0
      ? Math.max(0, Math.round(nibe.degreeMinutes - startAddDm))
      : null;

  nibe.settings = {
    startAdditionDm: startAddDm,
    startAdditionSource: startAddSource,
    diffAdditionDm: myUplinkData?.diffAdditionDm ?? 100,
    maxAdditionKw: myUplinkData?.maxAdditionKw ?? 6.5,
    additionBlocked: null,
    hotWaterDemand: modbusNibe?.settings?.hotWaterDemand ?? myUplinkData?.hotWaterDemand ?? null,
    hotWaterDemandLabel:
      modbusNibe?.settings?.hotWaterDemandLabel ?? myUplinkData?.hotWaterDemandLabel ?? null,
    activeAdditionSteps: modbusNibe?.settings?.activeAdditionSteps ?? null,
    additionHoursTotal: myUplinkData?.additionHoursTotal ?? null,
    additionHoursHeating: myUplinkData?.additionHoursHeating ?? null,
    additionHoursHotWater: myUplinkData?.additionHoursHotWater ?? null,
    marginToAdditionDm,
    elpatronMinutesToday: elpatronHist.elpatronMinutesToday,
    elpatronKwhToday: elpatronHist.elpatronKwhToday,
    recentElpatronEvents: elpatronHist.recentElpatronEvents,
  };
  nibe.history = elpatronTracker.getHistory();
  nibe.historyLong = elpatronTracker.getLongHistory();
  nibe.energyBreakdown = elpatronTracker.getEnergyOverview(nibe);
  nibe.diagnostics = elpatronTracker.getDiagnostics();
  nibe.efficiency = elpatronTracker.getEfficiency(nibe);

  // Enrich Growatt inverter device with local ShineWiFi/Grott real-time watts if configured
  const mergedDevices = dataApiDevices.map((d) => {
    if (d.category === 'inverter' && growattLocal.connected) {
      return {
        ...d,
        powerW: growattLocal.pvPowerW ?? d.powerW,
        energyTodayKwh: growattLocal.energyTodayKwh ?? d.energyTodayKwh,
        energyTotalKwh: growattLocal.energyTotalKwh ?? d.energyTotalKwh,
        chargingStatus:
          (growattLocal.pvPowerW ?? 0) > 20 ? 'Producerar (lokal Grott)' : d.chargingStatus,
      };
    }
    return d;
  });

  if (growattLocal.connected && !mergedDevices.some((d) => d.category === 'inverter')) {
    mergedDevices.push({
      id: 'growatt-local',
      name: 'Growatt MOD 4000TL3-XH',
      brand: 'Growatt',
      model: 'ShineWiFi / Grott',
      category: 'inverter',
      source: 'growatt_local',
      online: true,
      lastUpdated: growattLocal.lastUpdated ?? undefined,
      powerW: growattLocal.pvPowerW,
      energyTodayKwh: growattLocal.energyTodayKwh,
      energyTotalKwh: growattLocal.energyTotalKwh,
      chargingStatus: (growattLocal.pvPowerW ?? 0) > 20 ? 'Producerar' : 'Viloläge',
      metrics: [],
    });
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

  const strategy = buildEnergyStrategy({
    currentPrice: gqlData?.currentPrice ?? null,
    todayPrices: gqlData?.todayPrices ?? [],
    tomorrowPrices: gqlData?.tomorrowPrices ?? [],
    solarForecast,
    nibe,
    devices: mergedDevices,
    live: latestLive,
    gridRewards,
  });

  // Merge official Tibber hourly billing with live Tibber Pulse hourly buckets so the chart never lags 2-4h behind!
  const currency = gqlData?.currency ?? 'SEK';
  const mergedHourly = [...(gqlData?.hourlyConsumption ?? [])];
  const hourKeyOf = (iso: string) => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
  };
  const existingKeys = new Set(mergedHourly.map((c) => hourKeyOf(c.from)));

  for (const b of pulseManager.getHourlyBuckets()) {
    const k = hourKeyOf(b.hourStartIso);
    if (!existingKeys.has(k) && (b.boughtKwh > 0 || b.soldKwh > 0 || b.samples > 2)) {
      existingKeys.add(k);
      mergedHourly.push({
        from: b.hourStartIso,
        to: b.hourEndIso,
        consumption: b.boughtKwh,
        cost: null,
        production: b.soldKwh > 0 ? b.soldKwh : null,
        profit: null,
        unitPrice: null,
        currency,
        isLivePulse: true,
      });
    }
  }

  // If there is still an unbilled gap today between last billing hour and current hour, distribute Pulse daily totals cleanly
  // Guard: ONLY use latestLive.accumulated* when the measurement is actually from today and fresh (< 30 min old)!
  const latestTsMs = latestLive?.timestamp ? Date.parse(latestLive.timestamp) : NaN;
  const stockholmDayOf = (ms: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm' }).format(new Date(ms));
  const latestLiveIsTodayAndFresh =
    Number.isFinite(latestTsMs) &&
    Date.now() - latestTsMs < 30 * 60_000 &&
    stockholmDayOf(latestTsMs) === stockholmDayOf(Date.now());

  if (
    latestLive &&
    latestLiveIsTodayAndFresh &&
    (latestLive.accumulatedConsumption != null || latestLive.accumulatedProduction != null)
  ) {
    const now = new Date();
    const todayY = now.getFullYear();
    const todayM = now.getMonth();
    const todayD = now.getDate();
    const currentHour = now.getHours();

    let sumTodayCons = 0;
    let sumTodayProd = 0;
    for (const c of mergedHourly) {
      const d = new Date(c.from);
      if (d.getFullYear() === todayY && d.getMonth() === todayM && d.getDate() === todayD) {
        sumTodayCons += c.consumption ?? 0;
        sumTodayProd += c.production ?? 0;
      }
    }

    const missingHours: number[] = [];
    for (let h = 0; h <= currentHour; h++) {
      const k = `${todayY}-${todayM}-${todayD}-${h}`;
      if (!existingKeys.has(k)) missingHours.push(h);
    }

    if (missingHours.length > 0) {
      const remCons = Math.max(0, (latestLive.accumulatedConsumption ?? 0) - sumTodayCons);
      const remProd = Math.max(0, (latestLive.accumulatedProduction ?? 0) - sumTodayProd);
      const perCons = Number((remCons / missingHours.length).toFixed(3));
      const perProd = Number((remProd / missingHours.length).toFixed(3));

      for (const h of missingHours) {
        const fromDt = new Date(todayY, todayM, todayD, h, 0, 0, 0);
        const toDt = new Date(todayY, todayM, todayD, h + 1, 0, 0, 0);
        mergedHourly.push({
          from: fromDt.toISOString(),
          to: toDt.toISOString(),
          consumption: perCons,
          cost: null,
          production: perProd > 0.005 ? perProd : null,
          profit: null,
          unitPrice: null,
          currency,
          isLivePulse: true,
        });
      }
    }
  }

  mergedHourly.sort((a, b) => Date.parse(a.from) - Date.parse(b.from));

  return {
    generatedAt: new Date().toISOString(),
    home: {
      id: gqlData?.homeId ?? 'home',
      name: gqlData?.homeName ?? 'Katjavägen 3',
      address: gqlData?.address ?? config.solarLocationLabel,
      currency,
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
      tibberAppConfigured: gridRewardsClient.isConfigured(),
      tibberAppConnected: gridRewardsClient.isConnected(),
      nibeModbusConfigured: Boolean(config.nibeModbusHost),
      nibeModbusConnected,
      myUplinkConfigured: myUplinkClient.isConfigured(),
      myUplinkConnected,
      growattLocalConfigured: Boolean(config.growattGrottUrl),
      growattLocalConnected: growattLocal.connected,
      homeConnectConfigured: homeConnectClient.isConfigured(),
      homeConnectConnected: homeConnectClient.isAuthenticated() && homeConnect.connected,
      calendarConfigured: calendar.configured,
      calendarConnected: calendar.connected,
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
      hourly: mergedHourly,
      daily: gqlData?.dailyConsumption ?? [],
      monthly: gqlData?.monthlyEnergy ?? [],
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
    gridRewards,
    strategy,
    autopilot: autopilotManager.getStatus(
      nibe.history ?? [],
      elpatronHist.elpatronMinutesToday,
    ),
    growattLocal,
    homeConnect,
    calendar,
    weather,
    devices: mergedDevices,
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
    tibberAppConfigured: gridRewardsClient.isConfigured(),
    tibberAppConnected: gridRewardsClient.isConnected(),
    tibberPulseConnected: pulseManager.isConnected(),
    tibberPulseMessages: pulseManager.getMessageCount(),
    tibberPulseLastError: pulseManager.getLastError(),
    latestPowerW: pulseManager.getLatest()?.power ?? null,
    nibeModbusConfigured: Boolean(config.nibeModbusHost),
    myUplinkConfigured: myUplinkClient.isConfigured(),
    myUplinkAuthenticated: myUplinkClient.isAuthenticated(),
    growattLocalConfigured: Boolean(config.growattGrottUrl),
    homeConnectConfigured: homeConnectClient.isConfigured(),
    homeConnectAuthenticated: homeConnectClient.isAuthenticated(),
    calendarConfigured: Boolean(config.calendarIcsUrl),
    autopilotEnabled: autopilotManager.getStatus().config.enabled,
  });
});

// In-browser server settings editor (persisted locally to .data/settings.json, mode 0600)
app.get('/api/settings', (_req, res) => {
  res.json(getSanitizedConfigForUi(config));
});

app.post('/api/settings', async (req, res) => {
  try {
    const prevAppEmail = config.tibberAppEmail;
    const prevAppPass = config.tibberAppPassword;
    const prevToken = config.tibberAccessToken;

    const reloaded = saveConfigOverrides(config.dataDir, req.body ?? {});
    // Mutate shared config reference in place so all clients see changes immediately
    Object.assign(config, reloaded);
    clearTibberGraphqlCache();
    clearCalendarCache();

    // If user just added a Tibber token while in demo mode, auto-switch to live mode
    if (!prevToken && config.tibberAccessToken) {
      demoModeForced = false;
    }

    // Reconnect Grid Rewards if app credentials changed
    if (prevAppEmail !== config.tibberAppEmail || prevAppPass !== config.tibberAppPassword) {
      gridRewardsClient.resetAndRefresh().catch(() => {});
    }

    res.json({
      ok: true,
      settings: getSanitizedConfigForUi(config),
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Kunde inte spara inställningar.',
    });
  }
});

// System auto-deploy status & 1-click update trigger
app.get('/api/system/status', (_req, res) => {
  const statusFile = path.join(config.dataDir, 'deploy-status.json');
  try {
    if (fs.existsSync(statusFile)) {
      const parsed = JSON.parse(fs.readFileSync(statusFile, 'utf-8')) as {
        autoDeployActive?: boolean;
        commit?: string;
        updating?: boolean;
        lastStatus?: string;
        lastUpdatedAt?: string | null;
        heartbeatAt?: string;
      };
      const fresh =
        parsed.heartbeatAt && Date.now() - Date.parse(parsed.heartbeatAt) < 15_000;
      res.json({
        autoDeployActive: Boolean(parsed.autoDeployActive && fresh),
        commit: parsed.commit ?? 'okänd',
        updating: Boolean(parsed.updating && fresh),
        lastStatus: parsed.lastStatus ?? '',
        lastUpdatedAt: parsed.lastUpdatedAt ?? null,
      });
      return;
    }
  } catch {
    // ignore
  }
  res.json({
    autoDeployActive: process.env.HOME_ENERGY_SUPERVISOR === '1',
    commit: 'okänd',
    updating: false,
    lastStatus: 'Kör utan auto-uppdatering (starta med npm run start:auto för automatisk synk).',
    lastUpdatedAt: null,
  });
});

app.post('/api/system/update', (_req, res) => {
  const statusFile = path.join(config.dataDir, 'deploy-status.json');
  let hostWatcherFresh = false;
  try {
    if (fs.existsSync(statusFile)) {
      const parsed = JSON.parse(fs.readFileSync(statusFile, 'utf-8')) as {
        autoDeployActive?: boolean;
        heartbeatAt?: string;
      };
      hostWatcherFresh = Boolean(
        parsed.autoDeployActive &&
          parsed.heartbeatAt &&
          Date.now() - Date.parse(parsed.heartbeatAt) < 20_000,
      );
    }
  } catch {
    // ignore
  }

  if (process.env.HOME_ENERGY_SUPERVISOR === '1' || hostWatcherFresh) {
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(path.join(config.dataDir, 'trigger-update'), String(Date.now()), 'utf-8');
      res.json({
        ok: true,
        message: 'Söker och bygger uppdatering nu — sidan laddas om automatiskt när omstarten är klar.',
      });
      return;
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Kunde inte starta uppdatering.',
      });
      return;
    }
  }
  res.status(400).json({
    ok: false,
    error: 'Starta auto-deploy på värddatorn (scripts/docker-autodeploy.sh) så sköts alla uppdateringar automatiskt!',
  });
});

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

app.get('/api/debug/myuplink', async (_req, res) => {
  if (!myUplinkClient.isAuthenticated()) {
    res.json({ authenticated: false, points: [] });
    return;
  }
  try {
    await myUplinkClient.getTelemetry(false);
    res.json({ authenticated: true, points: myUplinkClient.getRawPointsDebug() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fel vid hämtning' });
  }
});

// Real-time local Growatt packet push from bundled Grott proxy container
app.post('/api/growatt/push', (req, res) => {
  try {
    const status = ingestGrottPush(req.body, config.dataDir);
    res.json({ ok: true, pvPowerW: status.pvPowerW, energyTodayKwh: status.energyTodayKwh });
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ogiltigt Grott-paket' });
  }
});

app.get('/api/debug/growatt', (_req, res) => {
  res.json(getGrowattDebug(config.dataDir));
});

app.get('/api/debug/homeconnect', async (_req, res) => {
  if (!homeConnectClient.isAuthenticated()) {
    res.json(homeConnectClient.getRawDebug());
    return;
  }
  try {
    await homeConnectClient.getOverview(null, false);
    res.json(homeConnectClient.getRawDebug());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fel vid hämtning' });
  }
});

app.get('/api/debug/gridrewards', (_req, res) => {
  res.json(gridRewardsClient.getRawDebug());
});

app.get('/api/overview', async (req, res) => {
  const forceRefresh = req.query.refresh === '1';
  const requestedDemo = req.query.demo === '1';
  const useDemo = requestedDemo || demoModeForced;
  const solarOverrides = parseSolarOverrides(req.query);

  if (useDemo) {
    const snap = getDemoSnapshot(config.mainFuseAmps, autopilotManager.getStatus());
    snap.status.tibberGraphqlConfigured = Boolean(config.tibberAccessToken);
    snap.status.tibberDataApiConfigured = dataApiClient.isConfigured();
    snap.status.tibberDataApiConnected = dataApiClient.isAuthenticated();
    snap.status.tibberAppConfigured = gridRewardsClient.isConfigured();
    snap.status.tibberAppConnected = gridRewardsClient.isConnected();
    snap.status.nibeModbusConfigured = Boolean(config.nibeModbusHost);
    snap.status.myUplinkConfigured = myUplinkClient.isConfigured();
    snap.status.myUplinkConnected = myUplinkClient.isAuthenticated();
    snap.status.growattLocalConfigured = Boolean(config.growattGrottUrl);
    snap.status.homeConnectConfigured = homeConnectClient.isConfigured();
    snap.status.homeConnectConnected = homeConnectClient.isAuthenticated();
    snap.status.calendarConfigured = Boolean(config.calendarIcsUrl);
    snap.status.calendarConnected = Boolean(config.calendarIcsUrl);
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

// NIBE S735-4 local Modbus TCP write controls
app.post('/api/nibe/control', async (req, res) => {
  if (demoModeForced) {
    res.json({ ok: true, demo: true });
    return;
  }

  const modbusCfg = getModbusConfig();
  if (!modbusCfg) {
    res.status(400).json({ ok: false, error: 'NIBE_MODBUS_HOST är inte konfigurerad i .env.local.' });
    return;
  }

  const { type, hours, offset, mode, block, percent } = req.body ?? {};

  if (type === 'hot_water' && typeof hours === 'number') {
    const result = await writeNibeControl(modbusCfg, { type: 'hot_water', hours });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  if (type === 'hot_water_demand' && (mode === 0 || mode === 1 || mode === 2 || mode === 4)) {
    const result = await writeNibeControl(modbusCfg, { type: 'hot_water_demand', mode });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  if (type === 'curve_offset' && typeof offset === 'number') {
    const result = await writeNibeControl(modbusCfg, { type: 'curve_offset', offset });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  if (type === 'fan_speed_normal' && typeof percent === 'number') {
    const result = await writeNibeControl(modbusCfg, { type: 'fan_speed_normal', percent });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  if (
    type === 'ventilation_mode' &&
    (mode === 0 || mode === 1 || mode === 2 || mode === 3 || mode === 4)
  ) {
    const result = await writeNibeControl(modbusCfg, { type: 'ventilation_mode', mode });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  if (type === 'block_addition' && typeof block === 'boolean') {
    const result = await writeNibeControl(modbusCfg, { type: 'block_addition', block });
    res.status(result.ok ? 200 : 400).json(result);
    return;
  }

  res.status(400).json({ ok: false, error: 'Ogiltigt styrkommando.' });
});

// Acknowledge one or all persisted NIBE diagnostic alerts
app.post('/api/nibe/alerts/ack', (req, res) => {
  const id = typeof req.body?.id === 'string' && req.body.id.trim() ? req.body.id.trim() : undefined;
  const diagnostics = elpatronTracker.acknowledgeDiagnostics(id);
  res.json({ ok: true, diagnostics });
});

// NIBE S735-4 Safe Autopilot routes (D3)
app.get('/api/nibe/autopilot', (_req, res) => {
  res.json(
    autopilotManager.getStatus(
      elpatronTracker.getHistory(),
      elpatronTracker.getSummary().elpatronMinutesToday,
    ),
  );
});

app.post('/api/nibe/autopilot', async (req, res) => {
  const hist = elpatronTracker.getHistory();
  const elpMins = elpatronTracker.getSummary().elpatronMinutesToday;
  const updated = autopilotManager.updateConfig(req.body ?? {}, hist, elpMins);
  if (updated.config.enabled) {
    try {
      const snap = demoModeForced
        ? getDemoSnapshot(config.mainFuseAmps, updated)
        : await buildLiveSnapshot(false);
      const evaluated = await autopilotManager.evaluate({
        isDemo: demoModeForced,
        modbusCfg: getModbusConfig(),
        nibe: snap.nibe,
        currentPrice: snap.prices.current,
        upcomingPrices: [...snap.prices.today, ...snap.prices.tomorrow],
        live: snap.live.latest,
        history24h: snap.nibe.history ?? [],
        elpatronMinutes24h: snap.nibe.settings?.elpatronMinutesToday ?? 0,
      });
      res.json(evaluated);
      return;
    } catch {
      // return updated config even if immediate eval fails
    }
  }
  res.json(updated);
});

app.post('/api/nibe/autopilot/evaluate', async (_req, res) => {
  try {
    const snap = demoModeForced
      ? getDemoSnapshot(config.mainFuseAmps, autopilotManager.getStatus())
      : await buildLiveSnapshot(false);
    const evaluated = await autopilotManager.evaluate({
      isDemo: demoModeForced,
      modbusCfg: getModbusConfig(),
      nibe: snap.nibe,
      currentPrice: snap.prices.current,
      upcomingPrices: [...snap.prices.today, ...snap.prices.tomorrow],
      live: snap.live.latest,
      history24h: snap.nibe.history ?? [],
      elpatronMinutes24h: snap.nibe.settings?.elpatronMinutesToday ?? 0,
    });
    res.json(evaluated);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Autopilot-fel' });
  }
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

// --- myUplink API v2 OAuth2 Routes (D4) ---

app.get('/api/auth/myuplink/login', (req, res) => {
  try {
    const origin = `${req.protocol}://${req.get('host')}`;
    const url = myUplinkClient.createAuthorizeUrl(origin);
    res.redirect(url);
  } catch (err) {
    res
      .status(400)
      .send(
        err instanceof Error
          ? err.message
          : 'myUplink OAuth2 är inte konfigurerat i .env.local.',
      );
  }
});

app.get('/api/auth/myuplink/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const error = typeof req.query.error === 'string' ? req.query.error : '';

  if (error) {
    res.redirect(`/?myuplink=error&reason=${encodeURIComponent(error)}`);
    return;
  }
  if (!code || !state) {
    res.redirect('/?myuplink=error&reason=missing_code');
    return;
  }

  try {
    await myUplinkClient.handleCallback(code, state);
    res.redirect('/?myuplink=connected');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'callback_failed';
    res.redirect(`/?myuplink=error&reason=${encodeURIComponent(msg)}`);
  }
});

app.post('/api/auth/myuplink/disconnect', (_req, res) => {
  myUplinkClient.disconnect();
  res.json({ ok: true });
});

// --- Siemens / BSH Home Connect OAuth2 Routes ---

app.get('/api/auth/homeconnect/login', (req, res) => {
  try {
    const origin = `${req.protocol}://${req.get('host')}`;
    const url = homeConnectClient.createAuthorizeUrl(origin);
    res.redirect(url);
  } catch (err) {
    res
      .status(400)
      .send(
        err instanceof Error
          ? err.message
          : 'Siemens Home Connect OAuth2 är inte konfigurerat i Inställningar.',
      );
  }
});

app.get('/api/auth/homeconnect/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const error = typeof req.query.error === 'string' ? req.query.error : '';

  if (error) {
    res.redirect(`/?homeconnect=error&reason=${encodeURIComponent(error)}`);
    return;
  }
  if (!code || !state) {
    res.redirect('/?homeconnect=error&reason=missing_code');
    return;
  }

  try {
    await homeConnectClient.handleCallback(code, state);
    res.redirect('/?homeconnect=connected');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'callback_failed';
    res.redirect(`/?homeconnect=error&reason=${encodeURIComponent(msg)}`);
  }
});

app.post('/api/auth/homeconnect/disconnect', (_req, res) => {
  homeConnectClient.disconnect();
  res.json({ ok: true });
});

app.post('/api/auth/homeconnect/exchange', async (req, res) => {
  const raw = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
  if (!raw) {
    res.status(400).json({ ok: false, error: 'Klistra in hela adressen (eller koden) från webbläsaren.' });
    return;
  }

  let code = raw;
  let state = '';
  try {
    if (raw.includes('code=')) {
      const parsed = new URL(raw.startsWith('http') ? raw : `https://dummy.local/?${raw.replace(/^\?/, '')}`);
      code = parsed.searchParams.get('code') ?? '';
      state = parsed.searchParams.get('state') ?? '';
    }
  } catch {
    // fallback: treat raw as bare authorization code
  }

  if (!code) {
    res.status(400).json({ ok: false, error: 'Hittade ingen code=-parameter i länken.' });
    return;
  }

  try {
    await homeConnectClient.handleCallback(code, state);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Kunde inte byta ut koden mot en token.',
    });
  }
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

// Background 2-minute loop: record 24h NIBE history & run Autopilot if enabled
setInterval(async () => {
  if (demoModeForced) return;
  try {
    const snap = await buildLiveSnapshot(false);
    if (autopilotManager.getStatus().config.enabled) {
      await autopilotManager.evaluate({
        isDemo: false,
        modbusCfg: getModbusConfig(),
        nibe: snap.nibe,
        currentPrice: snap.prices.current,
        upcomingPrices: [...snap.prices.today, ...snap.prices.tomorrow],
        live: snap.live.latest,
        history24h: snap.nibe.history ?? [],
        elpatronMinutes24h: snap.nibe.settings?.elpatronMinutesToday ?? 0,
      });
    }
  } catch {
    // non-fatal background loop error
  }
}, 2 * 60_000);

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

  if (gridRewardsClient.isConfigured() && !demoModeForced) {
    gridRewardsClient.refresh(true).catch(() => {});
  }
});
