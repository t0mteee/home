export type PriceLevel =
  | 'VERY_CHEAP'
  | 'CHEAP'
  | 'NORMAL'
  | 'EXPENSIVE'
  | 'VERY_EXPENSIVE'
  | 'UNKNOWN';

export interface PricePoint {
  startsAt: string;
  total: number;
  energy: number | null;
  tax: number | null;
  thirdPartyPrice?: number | null;
  currency: string;
  level: PriceLevel;
}

export interface ConsumptionPoint {
  from: string;
  to: string;
  consumption: number | null;
  cost: number | null;
  unitPrice: number | null;
  currency: string;
}

export interface DailyConsumptionPoint {
  from: string;
  to: string;
  consumption: number;
  cost: number;
  production?: number;
  profit?: number;
  unitPrice: number | null;
  currency: string;
}

export interface LiveMeasurement {
  timestamp: string;
  power: number; // W
  powerProduction?: number; // W
  minPower: number | null;
  averagePower: number | null;
  maxPower: number | null;
  accumulatedConsumption: number | null; // kWh today
  accumulatedCost: number | null; // currency today
  accumulatedProduction?: number | null; // kWh exported today
  currency: string;
  currentL1: number | null;
  currentL2: number | null;
  currentL3: number | null;
  voltagePhase1: number | null;
  voltagePhase2: number | null;
  voltagePhase3: number | null;
}

export interface PowerSample {
  timestamp: string;
  power: number;
}

export interface NormalizedDeviceMetric {
  label: string;
  value: string;
  unit?: string;
  tone?: 'neutral' | 'good' | 'warn' | 'alert';
}

export interface ConnectedDevice {
  id: string;
  name: string;
  brand: string;
  model: string;
  category: 'heat_pump' | 'thermostat' | 'charger' | 'vehicle' | 'meter' | 'inverter' | 'other';
  source: 'tibber_data_api' | 'nibe_modbus' | 'demo';
  online: boolean;
  lastUpdated?: string;
  metrics: NormalizedDeviceMetric[];
  // Structured fields for dedicated cards (EV / Charger / Solar)
  batteryPercent?: number | null;
  rangeKm?: number | null;
  chargingStatus?: string | null;
  powerW?: number | null;
  energyTodayKwh?: number | null;
  energyTotalKwh?: number | null;
  rawAttributes?: Record<string, unknown>;
}

export interface NibeTip {
  tone: 'good' | 'warn' | 'alert' | 'neutral';
  title: string;
  detail: string;
}

export interface NibeTelemetry {
  source: 'nibe_modbus' | 'tibber_data_api' | 'demo' | 'unconfigured';
  connected: boolean;
  writable: boolean;
  name: string;
  model: string;
  outdoorTemp: number | null;
  indoorTemp: number | null;
  indoorHumidity: number | null;
  targetTemp: number | null;
  hotWaterTemp: number | null;
  hotWaterChargingTemp: number | null;
  supplyTemp: number | null;
  returnTemp: number | null;
  deltaT: number | null;
  compressorHz: number | null;
  electricalAdditionKw: number | null;
  degreeMinutes: number | null;
  heatingCurve: number | null;
  curveOffset: number | null;
  moreHotWaterHours: number | null;
  operatingMode: string | null;
  lastUpdated: string | null;
  error?: string;
}

export interface SolarForecastHour {
  time: string;
  estimatedKw: number;
  cloudCover: number; // %
  irradianceWm2: number;
  temperatureC: number | null;
}

export interface SolarForecast {
  configured: boolean;
  locationLabel: string;
  kwp: number;
  tilt: number;
  azimuth: number;
  currentCloudCover: number | null;
  currentWeatherTemp: number | null;
  todayEstimatedKwh: number;
  tomorrowEstimatedKwh: number;
  peakTodayKw: number;
  peakTodayTime: string | null;
  hourly: SolarForecastHour[];
  fetchedAt: string | null;
  error?: string;
}

export interface IntegrationStatus {
  mode: 'live' | 'demo';
  tibberGraphqlConfigured: boolean;
  tibberGraphqlConnected: boolean;
  tibberPulseConnected: boolean;
  tibberPulseEnabled: boolean;
  tibberPulseMessages: number;
  tibberPulseLastError?: string | null;
  tibberDataApiConfigured: boolean;
  tibberDataApiConnected: boolean;
  nibeModbusConfigured: boolean;
  nibeModbusConnected: boolean;
  warnings: string[];
}

export interface DashboardSnapshot {
  generatedAt: string;
  home: {
    id: string;
    name: string;
    address: string;
    currency: string;
    mainFuseSize: number;
  };
  status: IntegrationStatus;
  prices: {
    resolution: 'QUARTER_HOURLY' | 'HOURLY';
    current: PricePoint | null;
    today: PricePoint[];
    tomorrow: PricePoint[];
    tomorrowAvailable: boolean;
  };
  consumption: {
    hourly: ConsumptionPoint[];
    daily: DailyConsumptionPoint[];
    monthTotalKwh: number;
    monthTotalCost: number;
    monthAvgUnitPrice: number | null;
    monthProductionKwh: number;
  };
  live: {
    latest: LiveMeasurement | null;
    history: PowerSample[];
  };
  nibe: NibeTelemetry;
  solarForecast: SolarForecast;
  devices: ConnectedDevice[];
}
