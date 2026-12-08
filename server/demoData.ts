import type {
  ConnectedDevice,
  ConsumptionPoint,
  DailyConsumptionPoint,
  DashboardSnapshot,
  LiveMeasurement,
  NibeTelemetry,
  PeakHour,
  PowerSample,
  PriceLevel,
  PricePoint,
} from '../shared/types.js';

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
      // Slight intra-hour ramp to show true 15-minute quarter variations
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
  // Smooth realistic household + NIBE S735-4 inverter load variation
  const drift = (2550 - demoPower) * 0.08;
  const jitter = (Math.random() - 0.5) * 320;
  demoPower = Math.round(Math.max(720, Math.min(6200, demoPower + drift + jitter)));

  const deltaKwh = (demoPower / 1000) * (2.5 / 3600);
  demoAccumulatedKwh = Number((demoAccumulatedKwh + deltaKwh).toFixed(3));
  demoAccumulatedCost = Number((demoAccumulatedCost + deltaKwh * 1.08).toFixed(2));

  // Distribute across 3 phases realistically (slightly uneven like a real Swedish villa)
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
    accumulatedProduction: 0,
    currency: 'SEK',
    currentL1: l1,
    currentL2: l2,
    currentL3: l3,
    voltagePhase1: 232,
    voltagePhase2: 230,
    voltagePhase3: 231,
  };
}

export function getDemoSnapshot(mainFuseSize: number, peakTargetKw: number): DashboardSnapshot {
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

  // Hourly consumption for completed hours today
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

  // Last 7 days consumption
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

  const topPeaks: PeakHour[] = [
    {
      from: new Date(today.getFullYear(), today.getMonth(), Math.max(1, today.getDate() - 3), 18, 0).toISOString(),
      to: new Date(today.getFullYear(), today.getMonth(), Math.max(1, today.getDate() - 3), 19, 0).toISOString(),
      consumption: 4.92,
      cost: 8.65,
    },
    {
      from: new Date(today.getFullYear(), today.getMonth(), Math.max(1, today.getDate() - 1), 17, 0).toISOString(),
      to: new Date(today.getFullYear(), today.getMonth(), Math.max(1, today.getDate() - 1), 18, 0).toISOString(),
      consumption: 4.48,
      cost: 7.42,
    },
    {
      from: new Date(today.getFullYear(), today.getMonth(), Math.max(1, today.getDate() - 5), 8, 0).toISOString(),
      to: new Date(today.getFullYear(), today.getMonth(), Math.max(1, today.getDate() - 5), 9, 0).toISOString(),
      consumption: 4.15,
      cost: 6.18,
    },
  ];
  const topPeaksAverageKw = Number(
    (topPeaks.reduce((s, p) => s + p.consumption, 0) / topPeaks.length).toFixed(2),
  );

  const nibe: NibeTelemetry = {
    source: 'demo',
    connected: true,
    name: 'NIBE S735-4',
    model: 'Frånluftsvärmepump (Demo)',
    outdoorTemp: -2.4,
    indoorTemp: 21.3,
    targetTemp: 21.0,
    hotWaterTemp: 51.8,
    hotWaterChargingTemp: 49.2,
    supplyTemp: 34.6,
    returnTemp: 29.4,
    compressorHz: 54,
    electricalAdditionKw: 0,
    degreeMinutes: -85,
    operatingMode: 'Uppvärmning',
    lastUpdated: now.toISOString(),
  };

  const devices: ConnectedDevice[] = [
    {
      id: 'demo-nibe-s735',
      name: 'NIBE S735-4',
      brand: 'NIBE',
      model: 'S735-4 Frånluft',
      category: 'heat_pump',
      source: 'demo',
      online: true,
      lastUpdated: now.toISOString(),
      metrics: [
        { label: 'Innetemp', value: '21,3', unit: '°C' },
        { label: 'Varmvatten', value: '51,8', unit: '°C', tone: 'good' },
        { label: 'Elpatron', value: 'Av', tone: 'good' },
      ],
    },
    {
      id: 'demo-pulse',
      name: 'Tibber Pulse',
      brand: 'Tibber',
      model: 'Pulse P1',
      category: 'meter',
      source: 'demo',
      online: true,
      lastUpdated: now.toISOString(),
      metrics: [
        { label: 'Effekt', value: `${(demoPower / 1000).toFixed(2)}`, unit: 'kW' },
        { label: 'Signal', value: 'Aktiv', tone: 'good' },
      ],
    },
  ];

  const latest = nextDemoLiveMeasurement();

  return {
    generatedAt: now.toISOString(),
    home: {
      id: 'demo-home',
      name: 'Hemma',
      address: 'Demoläge — lägg in nycklar i .env.local',
      currency: 'SEK',
      mainFuseSize,
      peakTargetKw,
    },
    status: {
      mode: 'demo',
      tibberGraphqlConfigured: false,
      tibberGraphqlConnected: false,
      tibberPulseConnected: false,
      tibberPulseEnabled: true,
      tibberDataApiConfigured: false,
      tibberDataApiConnected: false,
      nibeModbusConfigured: false,
      nibeModbusConnected: false,
      warnings: [
        'Visar demoläge. Kopiera .env.example till .env.local och lägg in dina Tibber-nycklar för live-data.',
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
      monthTotalKwh: 326.4,
      monthTotalCost: 348.9,
      topPeaks,
      topPeaksAverageKw,
    },
    live: {
      latest,
      history: [...demoHistory],
    },
    nibe,
    devices,
  };
}
