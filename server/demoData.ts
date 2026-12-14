import type {
  ConnectedDevice,
  ConsumptionPoint,
  DailyConsumptionPoint,
  DashboardSnapshot,
  HomeConnectOverview,
  LiveMeasurement,
  NibeAutopilotStatus,
  NibeTelemetry,
  PowerSample,
  PriceLevel,
  PricePoint,
  SolarForecast,
  TibberGridRewards,
} from '../shared/types.js';
import { buildEnergyStrategy } from './strategyEngine.js';

// Realistic Swedish SE3 winter price curve (SEK/kWh incl. energy tax & VAT)
const HOURLY_PROFILE_TODAY = [
  0.54, 0.48, 0.44, 0.42, 0.45, 0.58,
  0.92, 1.48, 1.72, 1.38, 1.12, 0.98,
  0.94, 0.89, 0.96, 1.18, 1.64, 1.92,
  1.84, 1.52, 1.24, 0.96, 0.78, 0.64,
];

const HOURLY_PROFILE_TOMORROW = [
  0.51, 0.43, 0.36, 0.34, 0.38, 0.52,
  0.84, 1.32, 1.58, 1.26, 1.04, 0.91,
  0.86, 0.82, 0.88, 1.09, 1.49, 1.74,
  1.61, 1.34, 1.08, 0.84, 0.67, 0.56,
];

function classifyLevel(price: number, avg: number): PriceLevel {
  const ratio = price / avg;
  if (ratio <= 0.58) return 'VERY_CHEAP';
  if (ratio <= 0.86) return 'CHEAP';
  if (ratio <= 1.14) return 'NORMAL';
  if (ratio <= 1.38) return 'EXPENSIVE';
  return 'VERY_EXPENSIVE';
}

function generateQuarterPrices(baseDate: Date, hourlyProfile: number[]): PricePoint[] {
  const avg = hourlyProfile.reduce((a, b) => a + b, 0) / hourlyProfile.length;
  const points: PricePoint[] = [];

  for (let h = 0; h < 24; h++) {
    const base = hourlyProfile[h];
    const next = hourlyProfile[Math.min(23, h + 1)];
    for (let q = 0; q < 4; q++) {
      const dt = new Date(
        baseDate.getFullYear(),
        baseDate.getMonth(),
        baseDate.getDate(),
        h,
        q * 15,
        0,
        0,
      );
      const blend = base + (next - base) * (q / 4) * 0.45 + Math.sin(h * 1.7 + q) * 0.025;
      const total = Math.max(0.18, Number(blend.toFixed(4)));
      const tax = Number((0.43 + total * 0.2).toFixed(4));
      const energy = Number(Math.max(0.05, total - tax).toFixed(4));
      points.push({
        startsAt: dt.toISOString(),
        total,
        energy,
        tax,
        currency: 'SEK',
        level: classifyLevel(total, avg),
      });
    }
  }
  return points;
}

let demoAccumulatedKwh = 16.84;
let demoAccumulatedCost = 18.92;
let demoPower = 2480;
const demoHistory: PowerSample[] = [];

function initDemoHistory() {
  if (demoHistory.length > 0) return;
  const now = Date.now();
  let p = 2150;
  for (let i = 60; i >= 1; i--) {
    p = Math.max(680, Math.min(5400, p + Math.round((Math.random() - 0.48) * 260)));
    demoHistory.push({
      timestamp: new Date(now - i * 2500).toISOString(),
      power: p,
    });
  }
  demoPower = p;
}

export function nextDemoLiveMeasurement(): LiveMeasurement {
  initDemoHistory();
  const drift = (2550 - demoPower) * 0.08;
  const jitter = (Math.random() - 0.5) * 320;
  demoPower = Math.round(Math.max(720, Math.min(6200, demoPower + drift + jitter)));

  const deltaKwh = (demoPower / 1000) * (2.5 / 3600);
  demoAccumulatedKwh = Number((demoAccumulatedKwh + deltaKwh).toFixed(3));
  demoAccumulatedCost = Number((demoAccumulatedCost + deltaKwh * 1.08).toFixed(2));

  const totalAmps = demoPower / 230;
  const l1 = Number((totalAmps * 0.41).toFixed(1));
  const l2 = Number((totalAmps * 0.33).toFixed(1));
  const l3 = Number((totalAmps * 0.26).toFixed(1));

  const ts = new Date().toISOString();
  demoHistory.push({ timestamp: ts, power: demoPower });
  if (demoHistory.length > 90) demoHistory.shift();

  const powers = demoHistory.map((s) => s.power);
  const minPower = Math.min(...powers, 680);
  const maxPower = Math.max(...powers, 4820);
  const averagePower = Math.round(powers.reduce((a, b) => a + b, 0) / powers.length);

  return {
    timestamp: ts,
    power: demoPower,
    powerProduction: 0,
    minPower,
    averagePower,
    maxPower,
    accumulatedConsumption: demoAccumulatedKwh,
    accumulatedCost: demoAccumulatedCost,
    accumulatedProduction: 0.4,
    currency: 'SEK',
    currentL1: l1,
    currentL2: l2,
    currentL3: l3,
    voltagePhase1: 232,
    voltagePhase2: 230,
    voltagePhase3: 231,
  };
}

export function getDemoSnapshot(
  mainFuseSize: number,
  autopilotStatus: NibeAutopilotStatus,
): DashboardSnapshot {
  initDemoHistory();
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

  const todayPrices = generateQuarterPrices(today, HOURLY_PROFILE_TODAY);
  const tomorrowPrices = generateQuarterPrices(tomorrow, HOURLY_PROFILE_TOMORROW);

  const currentSlotIdx = Math.min(
    todayPrices.length - 1,
    now.getHours() * 4 + Math.floor(now.getMinutes() / 15),
  );
  const currentPrice = todayPrices[currentSlotIdx];

  const hourly: ConsumptionPoint[] = [];
  for (let h = 0; h < now.getHours(); h++) {
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, 0, 0);
    const to = new Date(today.getFullYear(), today.getMonth(), today.getDate(), h + 1, 0, 0);
    const baseKwh =
      h >= 1 && h <= 4
        ? 2.8 + (h % 2) * 0.5
        : h >= 7 && h <= 8
          ? 2.4
          : h >= 17 && h <= 19
            ? 3.1
            : 1.45 + Math.sin(h) * 0.4;
    const kwh = Number(baseKwh.toFixed(2));
    const unitPrice = HOURLY_PROFILE_TODAY[h];
    hourly.push({
      from: from.toISOString(),
      to: to.toISOString(),
      consumption: kwh,
      cost: Number((kwh * unitPrice).toFixed(2)),
      unitPrice,
      currency: 'SEK',
    });
  }

  const daily: DailyConsumptionPoint[] = [];
  const dailyKwhPattern = [42.4, 38.9, 46.1, 35.2, 40.8, 44.6, 39.3];
  for (let i = 7; i >= 1; i--) {
    const dFrom = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, 0, 0, 0);
    const dTo = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i + 1, 0, 0, 0);
    const kwh = dailyKwhPattern[(7 - i) % dailyKwhPattern.length];
    const avgPrice = 0.96 + ((i * 7) % 5) * 0.08;
    daily.push({
      from: dFrom.toISOString(),
      to: dTo.toISOString(),
      consumption: kwh,
      cost: Number((kwh * avgPrice).toFixed(2)),
      unitPrice: Number(avgPrice.toFixed(2)),
      currency: 'SEK',
    });
  }

  const morningStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 6, 42, 0);
  const morningEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 7, 4, 0);
  const yestStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 21, 15, 0);
  const yestEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 21, 31, 0);

  const nibe: NibeTelemetry = {
    source: 'demo',
    connected: true,
    writable: true,
    name: 'NIBE S735-4',
    model: 'Modbus + myUplink (Demo)',
    outdoorTemp: -0.9,
    indoorTemp: 21.3,
    indoorHumidity: 42.0,
    targetTemp: 21.0,
    hotWaterTemp: 52.8,
    hotWaterChargingTemp: 49.6,
    supplyTemp: 31.8,
    returnTemp: 27.8,
    deltaT: 4.0,
    compressorHz: 95.0,
    electricalAdditionKw: 0,
    degreeMinutes: -503,
    heatingCurve: 5,
    curveOffset: 0,
    moreHotWaterHours: 0,
    operatingMode: 'Uppvärmning',
    compressorStatus: 'Kör',
    defrostState: 'off',
    defrostLabel: null,
    alarmActive: false,
    alarmCode: null,
    exhaustAirTemp: 21.1,
    extractAirTemp: -2.4,
    airflowM3h: 168.4,
    airflowRefM3h: 172.0,
    airflowDiffPressurePa: 42.5,
    fanSpeedPct: 58,
    fanSpeedNormalPct: 58,
    ventilationMode: 0,
    pumpSpeedPct: 85,
    calculatedSupplyTemp: 31.5,
    roomSensors: [
      { name: 'Entré', tempC: 21.5, humidityPct: null },
      { name: 'Trådlös', tempC: 20.1, humidityPct: 40 },
    ],
    settings: {
      startAdditionDm: -700,
      startAdditionSource: 'myuplink',
      diffAdditionDm: 100,
      maxAdditionKw: 6.5,
      additionBlocked: false,
      hotWaterDemand: 1,
      hotWaterDemandLabel: 'Normal',
      activeAdditionSteps: 0,
      additionHoursTotal: 14.5,
      additionHoursHeating: 11.2,
      additionHoursHotWater: 3.3,
      marginToAdditionDm: 197,
      elpatronMinutesToday: 22,
      elpatronKwhToday: 0.73,
      recentElpatronEvents: [
        {
          startedAt: morningStart.toISOString(),
          endedAt: morningEnd.toISOString(),
          durationMinutes: 22,
          maxKw: 2.0,
          estimatedKwh: 0.73,
          mode: 'Uppvärmning',
        },
        {
          startedAt: yestStart.toISOString(),
          endedAt: yestEnd.toISOString(),
          durationMinutes: 16,
          maxKw: 3.0,
          estimatedKwh: 0.8,
          mode: 'Varmvatten',
        },
      ],
    },
    hotWaterMinutes: 15,
    energyCounters: {
      lifetimeProducedKwh: 17564,
      lifetimeUsedKwh: 5658,
      producedLastHourKwh: 3.69,
      usedLastHourKwh: 1.25,
      additionLastHourKwh: 0,
      producedPowerKw: 4.26,
      usedPowerKw: 1.38,
    },
    efficiency: {
      producedTodayKwh: 46,
      usedTodayKwh: 15,
      copToday: 3.07,
      weekNumber: 51,
      producedWeekKwh: 218,
      usedWeekKwh: 72,
      copWeek: 3.03,
      monthKey: '2026-12',
      producedMonthKwh: 642,
      usedMonthKwh: 211,
      copMonth: 3.04,
      produced7dKwh: 312,
      used7dKwh: 104,
      cop7d: 3.0,
      producedLastHourKwh: 3.69,
      usedLastHourKwh: 1.25,
      copLastHour: 2.95,
      producedPowerKw: 4.26,
      usedPowerKw: 1.38,
      copNow: 3.09,
      copLifetime: 3.1,
      lifetimeProducedKwh: 17564,
      lifetimeUsedKwh: 5658,
      daily: [],
    },
    lastUpdated: now.toISOString(),
    history: Array.from({ length: 48 }, (_, idx) => {
      const sampleTime = new Date(now.getTime() - (47 - idx) * 30 * 60_000);
      const wave = Math.sin(idx * 0.35);
      const elp = idx >= 12 && idx <= 14 ? 2.0 : 0;
      return {
        t: sampleTime.toISOString(),
        compressorHz: Math.round(72 + wave * 22),
        electricalAdditionKw: elp,
        degreeMinutes: Math.round(-440 + wave * 150 - (elp > 0 ? 180 : 0)),
        indoorTemp: Number((21.2 + wave * 0.3).toFixed(1)),
        outdoorTemp: Number((-1.2 + Math.cos(idx * 0.2) * 1.4).toFixed(1)),
        hotWaterTemp: Number((52.5 + Math.sin(idx * 0.5) * 2.2).toFixed(1)),
        supplyTemp: Number((31.6 + wave * 1.8).toFixed(1)),
        returnTemp: Number((27.7 + wave * 1.4).toFixed(1)),
        indoorHumidity: Number((41.8 + wave * 1.2).toFixed(1)),
      };
    }),
    historyLong: Array.from({ length: 168 }, (_, idx) => {
      const sampleTime = new Date(now.getTime() - (167 - idx) * 3600_000);
      const wave = Math.sin(idx * 0.26);
      const dayWave = Math.cos(idx * 0.09);
      const elp = idx % 48 === 14 ? 2.0 : 0;
      return {
        t: sampleTime.toISOString(),
        compressorHz: Math.round(68 + wave * 20 + dayWave * 10),
        electricalAdditionKw: elp,
        degreeMinutes: Math.round(-410 + wave * 140 - (elp > 0 ? 180 : 0)),
        indoorTemp: Number((21.1 + wave * 0.35).toFixed(1)),
        outdoorTemp: Number((-0.8 + dayWave * 3.2).toFixed(1)),
        hotWaterTemp: Number((52.2 + Math.sin(idx * 0.4) * 2.4).toFixed(1)),
        supplyTemp: Number((31.4 + wave * 2.0).toFixed(1)),
        returnTemp: Number((27.6 + wave * 1.6).toFixed(1)),
        indoorHumidity: Number((41.0 + dayWave * 2.5).toFixed(1)),
      };
    }),
    energyBreakdown: (() => {
      const days = Array.from({ length: 14 }, (_, idx) => {
        const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (13 - idx));
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
          dt.getDate(),
        ).padStart(2, '0')}`;
        const isToday = idx === 13;
        const scale = isToday ? Math.max(0.35, now.getHours() / 24) : 1;
        const heatingKwh = Number(((15.2 + Math.sin(idx * 0.9) * 3.8) * scale).toFixed(2));
        const hotWaterKwh = Number(((3.4 + Math.cos(idx * 1.3) * 1.1) * scale).toFixed(2));
        const standbyKwh = Number((1.1 * scale).toFixed(2));
        const elpatronKwh = idx === 13 || idx === 10 ? Number((0.73 * scale).toFixed(2)) : 0;
        const avgPrice = 0.95 + (idx % 4) * 0.14;
        const heatingCostSek = Number((heatingKwh * avgPrice).toFixed(2));
        const hotWaterCostSek = Number((hotWaterKwh * (avgPrice * 0.85)).toFixed(2));
        const standbyCostSek = Number((standbyKwh * avgPrice).toFixed(2));
        const elpatronCostSek = Number((elpatronKwh * (avgPrice * 1.25)).toFixed(2));
        return {
          date: key,
          heatingKwh,
          hotWaterKwh,
          standbyKwh,
          elpatronKwh,
          totalKwh: Number((heatingKwh + hotWaterKwh + standbyKwh).toFixed(2)),
          heatingCostSek,
          hotWaterCostSek,
          standbyCostSek,
          elpatronCostSek,
          totalCostSek: Number((heatingCostSek + hotWaterCostSek + standbyCostSek).toFixed(2)),
          heatingMinutes: Math.round(780 * scale),
          hotWaterMinutes: Math.round(145 * scale),
        };
      });
      const last7 = days.slice(-7);
      const last7DaysTotal = last7.reduce(
        (acc, d) => ({
          heatingKwh: Number((acc.heatingKwh + d.heatingKwh).toFixed(2)),
          hotWaterKwh: Number((acc.hotWaterKwh + d.hotWaterKwh).toFixed(2)),
          standbyKwh: Number((acc.standbyKwh + d.standbyKwh).toFixed(2)),
          elpatronKwh: Number((acc.elpatronKwh + d.elpatronKwh).toFixed(2)),
          totalKwh: Number((acc.totalKwh + d.totalKwh).toFixed(2)),
          heatingCostSek: Number((acc.heatingCostSek + d.heatingCostSek).toFixed(2)),
          hotWaterCostSek: Number((acc.hotWaterCostSek + d.hotWaterCostSek).toFixed(2)),
          standbyCostSek: Number((acc.standbyCostSek + d.standbyCostSek).toFixed(2)),
          elpatronCostSek: Number((acc.elpatronCostSek + d.elpatronCostSek).toFixed(2)),
          totalCostSek: Number((acc.totalCostSek + d.totalCostSek).toFixed(2)),
        }),
        {
          heatingKwh: 0,
          hotWaterKwh: 0,
          standbyKwh: 0,
          elpatronKwh: 0,
          totalKwh: 0,
          heatingCostSek: 0,
          hotWaterCostSek: 0,
          standbyCostSek: 0,
          elpatronCostSek: 0,
          totalCostSek: 0,
        },
      );
      return {
        today: days[days.length - 1],
        last7DaysTotal,
        daily: days,
        estimatedPowerW: 1345,
        trackingSince: days[0].date,
      };
    })(),
    diagnostics: [
      {
        id: 'demo-elpatron-1',
        kind: 'elpatron',
        tone: 'alert',
        title: 'Elpatron körde (2,0 kW)',
        detail:
          'Tillskottsvärme aktiverades i läge Uppvärmning vid 1,38 kr/kWh (-695 GM). Direktel kostar 3–4× mer per kWh än kompressorn.',
        firstSeenAt: new Date(now.getTime() - 3.5 * 3600_000).toISOString(),
        lastSeenAt: new Date(now.getTime() - 3.2 * 3600_000).toISOString(),
        peakValue: '2,0 kW',
        acknowledged: false,
      },
      {
        id: 'demo-delta-t-1',
        kind: 'high_delta_t',
        tone: 'warn',
        title: 'Hög Delta-T (10,4 °C) under uppvärmning',
        detail:
          'Framledning 38,2 °C / Retur 27,8 °C · GP1-pump 32 % i >10 min utan varmvattenladdning. Kontrollera GP1-pump %, smutsfilter på värmebärarsidan samt termostater/luft i radiatorer.',
        firstSeenAt: new Date(now.getTime() - 26 * 3600_000).toISOString(),
        lastSeenAt: new Date(now.getTime() - 25.6 * 3600_000).toISOString(),
        peakValue: 'ΔT 10,4 °C',
        acknowledged: true,
      },
    ],
  };

  const devices: ConnectedDevice[] = [
    {
      id: 'demo-zaptec',
      name: 'Zaptec Go',
      brand: 'Zaptec',
      model: 'Go',
      category: 'charger',
      source: 'demo',
      online: true,
      lastUpdated: now.toISOString(),
      chargingStatus: 'Ej ansluten',
      powerW: 0,
      metrics: [{ label: 'Status', value: 'Ej ansluten' }],
    },
    {
      id: 'demo-xpeng',
      name: 'XPENG G6',
      brand: 'XPENG',
      model: 'G6',
      category: 'vehicle',
      source: 'demo',
      online: true,
      lastUpdated: now.toISOString(),
      batteryPercent: 96,
      rangeKm: 448,
      chargingStatus: 'Ej ansluten',
      metrics: [
        { label: 'Batteri', value: '96', unit: '%', tone: 'good' },
        { label: 'Räckvidd', value: '448', unit: 'km' },
      ],
    },
    {
      id: 'demo-growatt',
      name: 'Growatt MOD 4000TL3-XH',
      brand: 'Growatt',
      model: 'MOD 4000TL3-XH',
      category: 'inverter',
      source: 'demo',
      online: true,
      lastUpdated: now.toISOString(),
      powerW: 640,
      energyTodayKwh: 2.8,
      chargingStatus: 'Producerar',
      metrics: [
        { label: 'Produktion', value: '640', unit: 'W', tone: 'good' },
        { label: 'Idag', value: '2,8', unit: 'kWh' },
      ],
    },
  ];

  const solarHourly = [];
  for (let dayOffset = 0; dayOffset < 2; dayOffset++) {
    const base = new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayOffset);
    const scale = dayOffset === 0 ? 1.0 : 1.45;
    for (let h = 0; h < 24; h++) {
      const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, 0, 0);
      const sunFactor = h >= 9 && h <= 15 ? Math.sin(((h - 8.5) / 6.5) * Math.PI) : 0;
      const estimatedKw = Number(Math.max(0, sunFactor * 1.15 * scale).toFixed(2));
      solarHourly.push({
        time: `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(
          dt.getDate(),
        ).padStart(2, '0')}T${String(h).padStart(2, '0')}:00`,
        estimatedKw,
        cloudCover: dayOffset === 0 ? 55 : 22,
        irradianceWm2: Math.round(estimatedKw * 320),
        temperatureC: dayOffset === 0 ? -1.0 : -2.5,
      });
    }
  }

  const solarForecast: SolarForecast = {
    configured: true,
    locationLabel: 'Fjärås',
    kwp: 4.0,
    tilt: 30,
    azimuth: 0,
    currentCloudCover: 55,
    currentWeatherTemp: -0.9,
    todayEstimatedKwh: 4.2,
    tomorrowEstimatedKwh: 6.1,
    peakTodayKw: 1.15,
    peakTodayTime: solarHourly[12].time,
    hourly: solarHourly,
    fetchedAt: now.toISOString(),
  };

  const gridRewards: TibberGridRewards = {
    configured: true,
    connected: true,
    delivering: false,
    state: 'Redo för Grid Rewards',
    stateReason: 'Väntar på stödtjänstsignal via Zaptec Go',
    rewardCurrentMonth: 64.5,
    rewardAllTime: 412.8,
    currency: 'SEK',
    flexDevices: ['XPENG G6', 'Zaptec Go'],
    events: [
      {
        startedAt: new Date(today.getTime() - 10 * 3600_000).toISOString(),
        endedAt: new Date(today.getTime() - 9.5 * 3600_000).toISOString(),
        durationMinutes: 30,
        reason: 'Överskott i nätet (belönad laddning)',
      },
    ],
    monthlyHistory: [
      { monthKey: '2026-12', amount: 64.5, currency: 'SEK' },
      { monthKey: '2026-11', amount: 118.0, currency: 'SEK' },
    ],
    lastUpdated: now.toISOString(),
  };

  const latest = nextDemoLiveMeasurement();

  const strategy = buildEnergyStrategy({
    currentPrice,
    todayPrices,
    tomorrowPrices,
    solarForecast,
    nibe,
    devices,
    live: latest,
    gridRewards,
  });

  const homeConnect: HomeConnectOverview = {
    configured: true,
    connected: true,
    activeCount: 1,
    totalEstimatedKwhToday: 1.48,
    totalEstimatedCostToday: 1.56,
    lastUpdated: now.toISOString(),
    appliances: [
      {
        haId: 'demo-siemens-dishwasher',
        name: 'Siemens Diskmaskin',
        brand: 'Siemens',
        type: 'Dishwasher',
        typeLabel: 'Diskmaskin',
        connected: true,
        operationState: 'Kör',
        isActive: true,
        powerState: 'På',
        doorState: 'Stängd',
        remoteStartAllowed: true,
        activeProgram: 'Eco 50°',
        remainingSeconds: 42 * 60,
        estimatedEndIso: new Date(now.getTime() + 42 * 60_000).toISOString(),
        progressPercent: 68,
        energyForecastPct: 45,
        estimatedCycleKwh: 0.85,
        estimatedCycleCostSek: Number((0.85 * currentPrice.total).toFixed(2)),
        energyTodayKwh: 0.58,
        runsToday: 1,
      },
      {
        haId: 'demo-siemens-washer',
        name: 'Siemens Tvättmaskin',
        brand: 'Siemens',
        type: 'Washer',
        typeLabel: 'Tvättmaskin',
        connected: true,
        operationState: 'Klar',
        isActive: false,
        powerState: 'På',
        doorState: 'Stängd',
        remoteStartAllowed: false,
        activeProgram: 'Bomull 40°',
        remainingSeconds: null,
        estimatedEndIso: null,
        progressPercent: 100,
        energyForecastPct: null,
        estimatedCycleKwh: 0.9,
        estimatedCycleCostSek: 0.84,
        energyTodayKwh: 0.9,
        runsToday: 1,
      },
      {
        haId: 'demo-siemens-dryer',
        name: 'Siemens Torktumlare',
        brand: 'Siemens',
        type: 'Dryer',
        typeLabel: 'Torktumlare',
        connected: true,
        operationState: 'Avstängd',
        isActive: false,
        powerState: 'Av',
        doorState: 'Stängd',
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
      },
      {
        haId: 'demo-siemens-oven',
        name: 'Siemens Ugn',
        brand: 'Siemens',
        type: 'Oven',
        typeLabel: 'Ugn',
        connected: true,
        operationState: 'Avstängd',
        isActive: false,
        powerState: 'Av',
        doorState: 'Stängd',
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
      },
      {
        haId: 'demo-siemens-hob',
        name: 'Siemens Spishäll',
        brand: 'Siemens',
        type: 'Hob',
        typeLabel: 'Spishäll',
        connected: true,
        operationState: 'Avstängd',
        isActive: false,
        powerState: 'Av',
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
      },
    ],
    recentRuns: [
      {
        haId: 'demo-siemens-washer',
        applianceName: 'Siemens Tvättmaskin',
        applianceType: 'Washer',
        program: 'Bomull 40°',
        startedAt: new Date(now.getTime() - 3.5 * 3600_000).toISOString(),
        endedAt: new Date(now.getTime() - 1.5 * 3600_000).toISOString(),
        durationMinutes: 120,
        estimatedKwh: 0.9,
        estimatedCostSek: 0.84,
      },
      {
        haId: 'demo-siemens-oven',
        applianceName: 'Siemens Ugn',
        applianceType: 'Oven',
        program: '4D Varmluft',
        startedAt: new Date(today.getTime() - 5 * 3600_000).toISOString(),
        endedAt: new Date(today.getTime() - 4.3 * 3600_000).toISOString(),
        durationMinutes: 42,
        estimatedKwh: 0.81,
        estimatedCostSek: 1.15,
      },
    ],
  };

  const calendar = {
    configured: true,
    connected: true,
    calendarTitle: 'Familjekalender',
    todayCount: 2,
    lastUpdated: now.toISOString(),
    events: [
      {
        id: 'demo-ev-1',
        title: 'Fotbollsträning',
        startIso: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 17, 30).toISOString(),
        endIso: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 18, 45).toISOString(),
        allDay: false,
        location: 'Fjärås IP',
        calendarName: 'Familj',
        isToday: true,
        isTomorrow: false,
        isOngoing: false,
      },
      {
        id: 'demo-ev-2',
        title: 'Middag med mormor & morfar',
        startIso: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 19, 0).toISOString(),
        endIso: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 21, 0).toISOString(),
        allDay: false,
        location: 'Katjavägen 3',
        calendarName: 'Familj',
        isToday: true,
        isTomorrow: false,
        isOngoing: false,
      },
      {
        id: 'demo-ev-3',
        title: 'Tandläkaren',
        startIso: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 10, 15).toISOString(),
        endIso: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1, 11, 0).toISOString(),
        allDay: false,
        location: 'Kungsbacka',
        calendarName: 'Familj',
        isToday: false,
        isTomorrow: true,
        isOngoing: false,
      },
      {
        id: 'demo-ev-4',
        title: 'Utedag skola (ta med matsäck)',
        startIso: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2, 0, 0).toISOString(),
        endIso: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 3, 0, 0).toISOString(),
        allDay: true,
        location: null,
        calendarName: 'Familj',
        isToday: false,
        isTomorrow: false,
        isOngoing: false,
      },
    ],
  };

  return {
    generatedAt: now.toISOString(),
    home: {
      id: 'demo-home',
      name: 'Katjavägen 3',
      address: 'Fjärås (Demoläge)',
      currency: 'SEK',
      mainFuseSize,
    },
    status: {
      mode: 'demo',
      tibberGraphqlConfigured: false,
      tibberGraphqlConnected: false,
      tibberPulseConnected: false,
      tibberPulseEnabled: true,
      tibberPulseMessages: 0,
      tibberPulseLastError: null,
      tibberDataApiConfigured: false,
      tibberDataApiConnected: false,
      tibberAppConfigured: false,
      tibberAppConnected: false,
      nibeModbusConfigured: false,
      nibeModbusConnected: false,
      myUplinkConfigured: false,
      myUplinkConnected: false,
      growattLocalConfigured: false,
      growattLocalConnected: false,
      homeConnectConfigured: false,
      homeConnectConnected: false,
      calendarConfigured: false,
      calendarConnected: false,
      warnings: [
        'Visar demoläge. Kopiera .env.example till .env.local och lägg in dina nycklar för live-data.',
      ],
    },
    prices: {
      resolution: 'QUARTER_HOURLY',
      current: currentPrice,
      today: todayPrices,
      tomorrow: tomorrowPrices,
      tomorrowAvailable: true,
    },
    consumption: {
      hourly,
      daily,
      monthly: [
        { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z', monthKey: '2026-11', consumptionKwh: 1082, cost: 1148, productionKwh: 42, profit: 38, netCost: 1110, avgUnitPrice: 1.06, currency: 'SEK' },
        { from: '2026-10-01T00:00:00Z', to: '2026-11-01T00:00:00Z', monthKey: '2026-10', consumptionKwh: 745, cost: 692, productionKwh: 165, profit: 142, netCost: 550, avgUnitPrice: 0.93, currency: 'SEK' },
        { from: '2026-09-01T00:00:00Z', to: '2026-10-01T00:00:00Z', monthKey: '2026-09', consumptionKwh: 468, cost: 398, productionKwh: 388, profit: 312, netCost: 86, avgUnitPrice: 0.85, currency: 'SEK' },
        { from: '2026-08-01T00:00:00Z', to: '2026-09-01T00:00:00Z', monthKey: '2026-08', consumptionKwh: 384, cost: 294, productionKwh: 512, profit: 368, netCost: -74, avgUnitPrice: 0.77, currency: 'SEK' },
        { from: '2026-07-01T00:00:00Z', to: '2026-08-01T00:00:00Z', monthKey: '2026-07', consumptionKwh: 342, cost: 241, productionKwh: 618, profit: 412, netCost: -171, avgUnitPrice: 0.70, currency: 'SEK' },
        { from: '2026-06-01T00:00:00Z', to: '2026-07-01T00:00:00Z', monthKey: '2026-06', consumptionKwh: 356, cost: 268, productionKwh: 645, profit: 458, netCost: -190, avgUnitPrice: 0.75, currency: 'SEK' },
      ],
      monthTotalKwh: 326.4,
      monthTotalCost: 348.9,
      monthAvgUnitPrice: 1.07,
      monthProductionKwh: 19.4,
    },
    live: {
      latest,
      history: [...demoHistory],
    },
    nibe,
    solarForecast,
    gridRewards,
    strategy,
    autopilot: autopilotStatus,
    homeConnect,
    calendar,
    weather: (() => {
      const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      const tomorrowKey = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
      const fmtDay = (d: Date) =>
        new Intl.DateTimeFormat('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })
          .format(d)
          .replace(/\./g, '');
      const curH = now.getHours();
      const todaySlots = [
        {
          hour: 8 as const,
          label: '08:00' as const,
          time: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 8, 0).toISOString(),
          tempC: -1.4,
          windMs: 3.6,
          gustMs: 6.2,
          windDirDeg: 215,
          precipMm: 0,
          precipProbPct: 10,
          symbolCode: 3,
          symbolText: 'Växlande molnighet',
          isPast: 8 < curH,
          isNext: false,
        },
        {
          hour: 14 as const,
          label: '14:00' as const,
          time: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 14, 0).toISOString(),
          tempC: 2.3,
          windMs: 4.8,
          gustMs: 8.1,
          windDirDeg: 230,
          precipMm: 0.4,
          precipProbPct: 45,
          symbolCode: 8,
          symbolText: 'Lätt regnskur',
          isPast: 14 < curH,
          isNext: false,
        },
        {
          hour: 20 as const,
          label: '20:00' as const,
          time: new Date(today.getFullYear(), today.getMonth(), today.getDate(), 20, 0).toISOString(),
          tempC: 0.6,
          windMs: 3.1,
          gustMs: 5.5,
          windDirDeg: 245,
          precipMm: 0,
          precipProbPct: 15,
          symbolCode: 4,
          symbolText: 'Halvklart',
          isPast: 20 < curH,
          isNext: false,
        },
      ];
      const tomorrowSlots = [
        {
          hour: 8 as const,
          label: '08:00' as const,
          time: new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 8, 0).toISOString(),
          tempC: -2.2,
          windMs: 2.4,
          gustMs: 4.1,
          windDirDeg: 185,
          precipMm: 0,
          precipProbPct: 5,
          symbolCode: 1,
          symbolText: 'Klart',
          isPast: false,
          isNext: false,
        },
        {
          hour: 14 as const,
          label: '14:00' as const,
          time: new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 14, 0).toISOString(),
          tempC: 1.8,
          windMs: 3.2,
          gustMs: 5.8,
          windDirDeg: 195,
          precipMm: 0,
          precipProbPct: 10,
          symbolCode: 2,
          symbolText: 'Nästan klart',
          isPast: false,
          isNext: false,
        },
        {
          hour: 20 as const,
          label: '20:00' as const,
          time: new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 20, 0).toISOString(),
          tempC: -0.9,
          windMs: 4.5,
          gustMs: 7.9,
          windDirDeg: 210,
          precipMm: 1.2,
          precipProbPct: 70,
          symbolCode: 25,
          symbolText: 'Lätt snöfall',
          isPast: false,
          isNext: false,
        },
      ];
      const firstNext = [...todaySlots, ...tomorrowSlots].find((s) => !s.isPast);
      if (firstNext) firstNext.isNext = true;

      return {
        source: 'demo' as const,
        connected: true,
        locationLabel: 'Fjärås',
        lat: 57.4591,
        lon: 12.1751,
        current: {
          time: now.toISOString(),
          tempC: 1.6,
          windMs: 4.2,
          gustMs: 7.4,
          windDirDeg: 225,
          humidityPct: 81,
          precipMm: 0,
          precipProbPct: 20,
          symbolCode: 3,
          symbolText: 'Växlande molnighet',
        },
        today: {
          date: todayKey,
          label: 'Idag' as const,
          weekdayLabel: fmtDay(today),
          minTempC: -1.8,
          maxTempC: 2.6,
          totalPrecipMm: 0.8,
          maxWindMs: 5.1,
          symbolCode: 3,
          symbolText: 'Växlande molnighet',
          slots: todaySlots,
        },
        tomorrow: {
          date: tomorrowKey,
          label: 'Imorgon' as const,
          weekdayLabel: fmtDay(tomorrow),
          minTempC: -2.4,
          maxTempC: 1.9,
          totalPrecipMm: 1.6,
          maxWindMs: 4.9,
          symbolCode: 2,
          symbolText: 'Nästan klart',
          slots: tomorrowSlots,
        },
        fetchedAt: now.toISOString(),
      };
    })(),
    devices,
  };
}
