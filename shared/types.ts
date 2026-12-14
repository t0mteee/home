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
  production?: number | null;
  profit?: number | null;
  unitPrice: number | null;
  currency: string;
  isLivePulse?: boolean;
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

export interface MonthlyEnergyPoint {
  from: string;
  to: string;
  monthKey: string; // YYYY-MM
  consumptionKwh: number;
  cost: number;
  productionKwh: number;
  profit: number;
  netCost: number;
  avgUnitPrice: number | null;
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
  source: 'tibber_data_api' | 'nibe_modbus' | 'growatt_local' | 'demo';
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

export interface NibeElpatronEvent {
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  maxKw: number;
  estimatedKwh: number;
  mode: string; // e.g. 'Uppvärmning' | 'Varmvatten'
}

export interface NibeSettingsOverview {
  startAdditionDm: number | null;
  startAdditionSource: 'myuplink' | 'modbus' | 'config' | 'default';
  diffAdditionDm: number | null;
  maxAdditionKw: number | null;
  additionBlocked: boolean | null;
  hotWaterDemand: number | null; // 0=Ekonomi, 1=Normal, 2=Lyx, 4=Smart
  hotWaterDemandLabel: string | null;
  activeAdditionSteps: number | null;
  additionHoursTotal: number | null;
  additionHoursHeating: number | null;
  additionHoursHotWater: number | null;
  marginToAdditionDm: number | null; // positive = GM left before elpatron kicks in
  elpatronMinutesToday: number;
  elpatronKwhToday: number;
  recentElpatronEvents: NibeElpatronEvent[];
}

export interface NibeHistorySample {
  t: string;
  compressorHz: number | null;
  electricalAdditionKw: number | null;
  degreeMinutes: number | null;
  indoorTemp: number | null;
  outdoorTemp: number | null;
  hotWaterTemp: number | null;
  supplyTemp: number | null;
  returnTemp: number | null;
  indoorHumidity: number | null;
  mode?: 'heating' | 'hot_water' | 'standby';
  powerW?: number;
}

export interface NibeDailyEnergy {
  date: string; // YYYY-MM-DD (local date)
  heatingKwh: number;
  hotWaterKwh: number;
  standbyKwh: number;
  elpatronKwh: number;
  totalKwh: number;
  heatingCostSek: number;
  hotWaterCostSek: number;
  standbyCostSek: number;
  elpatronCostSek: number;
  totalCostSek: number;
  heatingMinutes: number;
  hotWaterMinutes: number;
}

export interface NibeEnergyOverview {
  today: NibeDailyEnergy;
  last7DaysTotal: {
    heatingKwh: number;
    hotWaterKwh: number;
    standbyKwh: number;
    elpatronKwh: number;
    totalKwh: number;
    heatingCostSek: number;
    hotWaterCostSek: number;
    standbyCostSek: number;
    elpatronCostSek: number;
    totalCostSek: number;
  };
  daily: NibeDailyEnergy[]; // Up to 30 recent days sorted ascending by date
  estimatedPowerW: number;
  trackingSince: string | null;
}

export interface NibeDiagnosticAlert {
  id: string;
  kind: 'high_delta_t' | 'low_delta_t' | 'filter_airflow' | 'elpatron' | 'alarm' | 'high_supply';
  tone: 'warn' | 'alert';
  title: string;
  detail: string;
  firstSeenAt: string;
  lastSeenAt: string;
  peakValue?: string;
  acknowledged: boolean;
}

export interface NibeRoomSensor {
  name: string;
  tempC: number | null;
  humidityPct: number | null;
}

export interface NibeTelemetry {
  source: 'nibe_modbus' | 'myuplink' | 'nibe_hybrid' | 'tibber_data_api' | 'demo' | 'unconfigured';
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
  compressorStatus?: string | null;
  defrostState?: 'off' | 'active' | 'passive' | null;
  defrostLabel?: string | null;
  alarmActive?: boolean | null;
  alarmCode?: number | null;
  exhaustAirTemp?: number | null; // Frånluft (BT20)
  extractAirTemp?: number | null; // Avluft (BT21)
  airflowM3h?: number | null; // Luftflöde (BP16, m³/h)
  airflowRefM3h?: number | null; // Referensluftflöde (m³/h)
  airflowDiffPressurePa?: number | null; // Difftryck luftflöde (BP16/BP15, Pa)
  fanSpeedPct?: number | null; // Fläkt GQ2 (%)
  fanSpeedNormalPct?: number | null; // Inställd normalfläkt (%)
  ventilationMode?: number | null; // 0=Normal, 1..4=Hastighet 1..4
  pumpSpeedPct?: number | null; // Värmebärarpump GP1 (%)
  calculatedSupplyTemp?: number | null; // Beräknad framledning (°C)
  roomSensors?: NibeRoomSensor[];
  settings?: NibeSettingsOverview;
  history?: NibeHistorySample[];
  historyLong?: NibeHistorySample[]; // Hourly averages up to 30 days
  energyBreakdown?: NibeEnergyOverview;
  diagnostics?: NibeDiagnosticAlert[];
  hotWaterMinutes?: number | null; // "Hot water amount" (duschminuter, id 29972)
  energyCounters?: NibeEnergyCounters | null; // Raw NIBE lifetime + last-hour counters (myUplink)
  efficiency?: NibeEfficiency | null; // Produced vs used energy & COP
  lastUpdated: string | null;
  error?: string;
}

export interface NibeEnergyCounters {
  lifetimeProducedKwh: number | null; // 28392 Tot. production
  lifetimeUsedKwh: number | null; // 28393 Tot. consumption
  producedCurrentHourKwh?: number | null; // 25133 + 25134 (0.01 kWh live current hour)
  usedCurrentHourKwh?: number | null; // 25137 + 25138 + 25141 + 25142 (0.01 kWh live current hour)
  producedLastHourKwh: number | null; // 25154 + 25155
  usedLastHourKwh: number | null; // 25158 + 25159 + 25162 + 25163
  additionLastHourKwh: number | null; // 25162 + 25163
  producedPowerKw: number | null; // 24471 calc. power from compressor
  usedPowerKw: number | null; // 22130 instantaneous used power
}

export interface NibeEfficiencyDay {
  date: string;
  producedKwh: number;
  usedKwh: number;
  cop: number | null;
  elpatronKwh: number;
  minDegreeMinutes: number | null;
  avgOutdoorTemp: number | null;
}

export interface NibeEfficiency {
  producedTodayKwh: number | null;
  usedTodayKwh: number | null;
  copToday: number | null;
  weekNumber?: number | null;
  producedWeekKwh?: number | null;
  usedWeekKwh?: number | null;
  copWeek?: number | null;
  monthKey?: string | null;
  producedMonthKwh?: number | null;
  usedMonthKwh?: number | null;
  copMonth?: number | null;
  produced7dKwh: number | null;
  used7dKwh: number | null;
  cop7d: number | null;
  producedLastHourKwh: number | null;
  usedLastHourKwh: number | null;
  copLastHour: number | null;
  producedPowerKw: number | null;
  usedPowerKw: number | null;
  copNow: number | null;
  copLifetime: number | null;
  lifetimeProducedKwh: number | null;
  lifetimeUsedKwh: number | null;
  daily: NibeEfficiencyDay[]; // ascending, up to 14 days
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

export interface GridRewardEvent {
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  reason: string | null;
  /** SEK earned during the event (delta of Tibber's month reward), null if unknown */
  earnedSek?: number | null;
  /** Number of back-to-back Tibber passes merged into this row */
  passes?: number;
}

export interface TibberGridRewards {
  configured: boolean;
  connected: boolean;
  delivering: boolean;
  state: string;
  stateReason: string | null;
  rewardCurrentMonth: number | null;
  rewardAllTime: number | null;
  currency: string;
  flexDevices: string[];
  events: GridRewardEvent[];
  monthlyHistory?: Array<{ monthKey: string; amount: number; currency: string }>;
  lastUpdated: string | null;
  error?: string;
}

export interface EnergyStrategyItem {
  id: string;
  category: 'solar' | 'nibe' | 'ev' | 'price';
  tone: 'good' | 'warn' | 'alert' | 'neutral';
  title: string;
  detail: string;
  badge?: string;
}

export interface EnergyStrategy {
  headline: string;
  summary: string;
  overallTone: 'good' | 'warn' | 'alert' | 'neutral';
  items: EnergyStrategyItem[];
  generatedAt: string;
}

export interface NibeAutopilotConfig {
  enabled: boolean;
  hotWaterBoostEnabled: boolean;
  allowElpatronBoost: boolean;
  peakShavingEnabled: boolean;
  preHeatEnabled: boolean;
  blockElpatronOnPeak: boolean;
  baseCurveOffset: number | null;
  minIndoorTemp: number;
  minDegreeMinutes: number;
  solarExportThresholdW: number;
}

export interface NibeAutopilotLogEntry {
  timestamp: string;
  action: string;
  reason: string;
  tone: 'good' | 'warn' | 'neutral';
}

export interface NibeAutopilotEvaluation {
  verdict: 'Bra balans' | 'Kolla gradminuter' | 'Kolla komfort' | 'Passiv / samlar data';
  verdictTone: 'good' | 'warn' | 'alert' | 'neutral';
  indoorMin24h: number | null;
  indoorMax24h: number | null;
  minDegreeMinutes24h: number | null;
  elpatronMinutes24h: number;
  actionsLast24h: number;
  estimatedSavingsSek7d: number;
  summary: string;
}

export interface NibeAutopilotStatus {
  config: NibeAutopilotConfig;
  activeAction: string;
  lastEvaluatedAt: string | null;
  lastDecisionReason: string;
  evaluation?: NibeAutopilotEvaluation;
  log: NibeAutopilotLogEntry[];
}

export interface GrowattLocalStatus {
  configured: boolean;
  connected: boolean;
  pvPowerW: number | null;
  energyTodayKwh: number | null;
  energyTotalKwh: number | null;
  inverterTempC: number | null;
  lastUpdated: string | null;
  error?: string;
}

export interface HomeConnectRunEvent {
  haId: string;
  applianceName: string;
  applianceType: string;
  program: string | null;
  startedAt: string;
  endedAt: string | null;
  durationMinutes: number;
  estimatedKwh: number;
  estimatedCostSek: number | null;
}

export interface HomeConnectAppliance {
  haId: string;
  name: string;
  brand: string;
  type: string; // Dishwasher, Washer, Dryer, Oven, Hob, Hood, etc.
  typeLabel: string; // Swedish label
  connected: boolean;
  operationState: string; // Kör, Fördröjd start, Klar, Pausad, Redo, Avstängd, Offline
  isActive: boolean;
  powerState: string | null;
  doorState: string | null;
  remoteStartAllowed: boolean;
  activeProgram: string | null;
  remainingSeconds: number | null;
  estimatedEndIso: string | null;
  progressPercent: number | null;
  energyForecastPct: number | null;
  estimatedCycleKwh: number | null;
  estimatedCycleCostSek: number | null;
  energyTodayKwh: number;
  runsToday: number;
}

export interface HomeConnectOverview {
  configured: boolean;
  connected: boolean;
  appliances: HomeConnectAppliance[];
  activeCount: number;
  totalEstimatedKwhToday: number;
  totalEstimatedCostToday: number | null;
  recentRuns: HomeConnectRunEvent[];
  lastUpdated: string | null;
  error?: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  startIso: string;
  endIso: string | null;
  allDay: boolean;
  location?: string | null;
  calendarName?: string | null;
  isToday: boolean;
  isTomorrow: boolean;
  isOngoing: boolean;
}

export interface CalendarOverview {
  configured: boolean;
  connected: boolean;
  calendarTitle?: string | null;
  events: CalendarEvent[];
  todayCount: number;
  lastUpdated: string | null;
  error?: string;
}

export interface SmhiWeatherSlot {
  hour: 8 | 14 | 20;
  label: '08:00' | '14:00' | '20:00';
  time: string | null;
  tempC: number | null;
  windMs: number | null;
  gustMs: number | null;
  windDirDeg: number | null;
  precipMm: number | null;
  precipProbPct: number | null;
  symbolCode: number | null;
  symbolText: string;
  isPast: boolean;
  isNext: boolean;
}

export interface SmhiWeatherDay {
  date: string; // YYYY-MM-DD (Europe/Stockholm)
  label: 'Idag' | 'Imorgon';
  weekdayLabel: string; // e.g. "tis 8 dec"
  minTempC: number | null;
  maxTempC: number | null;
  totalPrecipMm: number;
  maxWindMs: number | null;
  symbolCode: number | null;
  symbolText: string;
  slots: SmhiWeatherSlot[]; // 08:00, 14:00, 20:00
}

export interface SmhiWeatherCurrent {
  time: string;
  tempC: number | null;
  windMs: number | null;
  gustMs: number | null;
  windDirDeg: number | null;
  humidityPct: number | null;
  precipMm: number | null;
  precipProbPct: number | null;
  symbolCode: number | null;
  symbolText: string;
}

export interface SmhiWeatherOverview {
  source: 'smhi_snow1g' | 'demo';
  connected: boolean;
  locationLabel: string;
  lat: number;
  lon: number;
  current: SmhiWeatherCurrent | null;
  today: SmhiWeatherDay | null;
  tomorrow: SmhiWeatherDay | null;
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
  tibberAppConfigured: boolean;
  tibberAppConnected: boolean;
  nibeModbusConfigured: boolean;
  nibeModbusConnected: boolean;
  myUplinkConfigured: boolean;
  myUplinkConnected: boolean;
  growattLocalConfigured: boolean;
  growattLocalConnected: boolean;
  homeConnectConfigured: boolean;
  homeConnectConnected: boolean;
  calendarConfigured: boolean;
  calendarConnected: boolean;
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
    monthly: MonthlyEnergyPoint[];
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
  gridRewards: TibberGridRewards;
  strategy: EnergyStrategy;
  autopilot: NibeAutopilotStatus;
  growattLocal?: GrowattLocalStatus;
  homeConnect?: HomeConnectOverview;
  calendar?: CalendarOverview;
  weather?: SmhiWeatherOverview;
  devices: ConnectedDevice[];
}

export type SecretSource = 'settings' | 'env' | 'none';

export interface UiSettingsPayload {
  // Secret presence & origin indicators (raw secrets are never returned over HTTP)
  hasTibberAccessToken: boolean;
  tibberAccessTokenSource: SecretSource;
  hasTibberClientSecret: boolean;
  tibberClientSecretSource: SecretSource;
  hasTibberAppPassword: boolean;
  tibberAppPasswordSource: SecretSource;
  hasMyUplinkClientSecret: boolean;
  myUplinkClientSecretSource: SecretSource;
  hasHomeConnectClientSecret: boolean;
  homeConnectClientSecretSource: SecretSource;
  hasCalendarIcsUrl: boolean;
  calendarIcsUrlSource: SecretSource;

  // Editable non-secret fields
  tibberHomeId: string;
  tibberClientId: string;
  tibberRedirectUri: string;
  tibberAppEmail: string;
  mainFuseAmps: number;
  nibeModbusHost: string;
  nibeModbusPort: number;
  nibeModbusUnitId: number;
  nibeModbusHumidityRegister: number | null;
  nibeStartAdditionDm: number | null;
  myUplinkClientId: string;
  myUplinkRedirectUri: string;
  homeConnectClientId: string;
  homeConnectRedirectUri: string;
  growattGrottUrl: string;
  solarLat: number;
  solarLon: number;
  solarLocationLabel: string;
  solarKwp: number;
  solarTilt: number;
  solarAzimuth: number;
}

export interface UiSettingsUpdate extends Partial<UiSettingsPayload> {
  // Write-only secret fields (empty string = keep existing; null = clear override)
  tibberAccessToken?: string | null;
  tibberClientSecret?: string | null;
  tibberAppPassword?: string | null;
  myUplinkClientSecret?: string | null;
  homeConnectClientSecret?: string | null;
  calendarIcsUrl?: string | null;
}
