import type {
  ConnectedDevice,
  EnergyStrategy,
  EnergyStrategyItem,
  LiveMeasurement,
  NibeTelemetry,
  PricePoint,
  SolarForecast,
  TibberGridRewards,
} from '../shared/types.js';

interface StrategyInput {
  currentPrice: PricePoint | null;
  todayPrices: PricePoint[];
  tomorrowPrices: PricePoint[];
  solarForecast: SolarForecast;
  nibe: NibeTelemetry;
  devices: ConnectedDevice[];
  live: LiveMeasurement | null;
  gridRewards: TibberGridRewards;
}

function fmtHM(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtSek(val: number): string {
  return `${val.toFixed(2).replace('.', ',')} kr`;
}

function findBestWindow(prices: PricePoint[], slots: number): {
  start: PricePoint;
  endIso: string;
  avg: number;
} | null {
  const nowMs = Date.now() - 15 * 60_000;
  const future = prices.filter((p) => Date.parse(p.startsAt) >= nowMs);
  if (future.length < slots) return null;

  let bestIdx = 0;
  let bestAvg = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= future.length - slots; i++) {
    let sum = 0;
    for (let j = 0; j < slots; j++) sum += future[i + j].total;
    const avg = sum / slots;
    if (avg < bestAvg) {
      bestAvg = avg;
      bestIdx = i;
    }
  }
  const start = future[bestIdx];
  const last = future[bestIdx + slots - 1];
  const slotMs =
    future.length > 1
      ? Math.max(15 * 60_000, Date.parse(future[1].startsAt) - Date.parse(future[0].startsAt))
      : 60 * 60_000;
  return {
    start,
    endIso: new Date(Date.parse(last.startsAt) + slotMs).toISOString(),
    avg: bestAvg,
  };
}

export function buildEnergyStrategy(input: StrategyInput): EnergyStrategy {
  const {
    currentPrice,
    todayPrices,
    tomorrowPrices,
    solarForecast,
    nibe,
    devices,
    live,
    gridRewards,
  } = input;

  const allPrices = [...todayPrices, ...tomorrowPrices];
  const isQuarter = todayPrices.length > 30;
  const slotsPerHour = isQuarter ? 4 : 1;

  const items: EnergyStrategyItem[] = [];
  let overallTone: EnergyStrategy['overallTone'] = 'neutral';

  // 1. Price shape analysis
  const todayAvg = todayPrices.length
    ? todayPrices.reduce((s, p) => s + p.total, 0) / todayPrices.length
    : null;
  const maxToday = todayPrices.length
    ? todayPrices.reduce((a, b) => (b.total > a.total ? b : a), todayPrices[0])
    : null;
  const minFuture = findBestWindow(allPrices, slotsPerHour * 2);

  let headline = 'Stabilt elpris — kör hemmet som vanligt';
  let summary = 'Följer spotpris, Fjärås solprognos och NIBE S735-4 i realtid.';

  if (currentPrice) {
    if (currentPrice.level === 'VERY_CHEAP' || currentPrice.level === 'CHEAP') {
      overallTone = 'good';
      headline = `Billigt elpris just nu (${fmtSek(currentPrice.total)}/kWh)`;
      summary = 'Perfekt fönster för varmvatten (kompressor-Lyx), disk/tvätt eller elbilsladdning.';
    } else if (currentPrice.level === 'VERY_EXPENSIVE' || currentPrice.level === 'EXPENSIVE') {
      overallTone = 'warn';
      headline = `Pristopp aktiv (${fmtSek(currentPrice.total)}/kWh)`;
      summary = 'Håll tillbaka tunga laster tills billigare timmar tar vid.';
    } else if (todayAvg != null && maxToday) {
      headline = `Normalpris nu — topp ${fmtSek(maxToday.total)} kl ${fmtHM(maxToday.startsAt)}`;
      summary = `Snittpris idag ${fmtSek(todayAvg)}/kWh${
        solarForecast.todayEstimatedKwh >= 4
          ? ` · Väntad solproduktion ${solarForecast.todayEstimatedKwh.toFixed(1).replace('.', ',')} kWh i ${solarForecast.locationLabel}.`
          : '.'
      }`;
    }
  }

  // 2. NIBE S735-4 strategy item (elpatron guard + compressor-safe HW)
  if (nibe.connected) {
    const elpKw = nibe.electricalAdditionKw ?? 0;
    const margin = nibe.settings?.marginToAdditionDm;

    if (elpKw > 0.05) {
      overallTone = 'alert';
      items.push({
        id: 'nibe-elpatron-active',
        category: 'nibe',
        tone: 'alert',
        title: `NIBE använder elpatron (${elpKw.toFixed(1).replace('.', ',')} kW)`,
        detail:
          'Undvik "Extra varmvatten" just nu. Kontrollera värmekurva och att radiator-/golvvärmetermostater är fullt öppna så kompressorn klarar mer själv.',
        badge: 'Elpatron aktiv',
      });
    } else if (margin != null && margin <= 180) {
      items.push({
        id: 'nibe-margin-low',
        category: 'nibe',
        tone: 'warn',
        title: `NIBE nära elpatron-gräns (${margin} GM marginal)`,
        detail: `Gradminuter ligger på ${Math.round(nibe.degreeMinutes ?? 0)} GM (startgräns ${nibe.settings?.startAdditionDm ?? -700} GM). Undvik att sänka värmekurvan hårt just nu.`,
        badge: 'Elpatron-vakt',
      });
    } else if (
      currentPrice &&
      (currentPrice.level === 'VERY_CHEAP' || currentPrice.level === 'CHEAP') &&
      (nibe.hotWaterTemp ?? 55) < 54
    ) {
      items.push({
        id: 'nibe-hw-cheap',
        category: 'nibe',
        tone: 'good',
        title: 'Ladda varmvatten med kompressorn nu',
        detail:
          'Sätt NIBE varmvattenläge till "Lyx" (reg 56) under lågpriset — då laddar kompressorn utan att tvinga igång elpatronen.',
        badge: 'Kompressor-säker',
      });
    } else {
      items.push({
        id: 'nibe-optimal',
        category: 'nibe',
        tone: 'good',
        title: `NIBE S735-4 går effektivt på kompressor${nibe.deltaT != null ? ` (ΔT ${nibe.deltaT.toFixed(1).replace('.', ',')}°)` : ''}`,
        detail:
          margin != null
            ? `God marginal (${margin} GM) ner till elpatronstart. Varmvatten ${nibe.hotWaterTemp?.toFixed(1).replace('.', ',') ?? '—'} °C.`
            : `Varmvatten ${nibe.hotWaterTemp?.toFixed(1).replace('.', ',') ?? '—'} °C · Elpatron avstängd.`,
        badge: 'Kompressor',
      });
    }
  }

  // 3. Solar forecast & self-consumption (Fjärås Open-Meteo + Growatt)
  const liveExportW = live?.powerProduction ?? 0;
  const peakTime = solarForecast.peakTodayTime ? solarForecast.peakTodayTime.slice(11, 16) : null;
  if (liveExportW >= 800) {
    items.push({
      id: 'solar-export-now',
      category: 'solar',
      tone: 'good',
      title: `Du exporterar ${(liveExportW / 1000).toFixed(1).replace('.', ',')} kW solel just nu`,
      detail:
        'Starta disk-/tvättmaskin eller NIBE varmvatten "Lyx" nu för att använda egen gratis solel istället för att sälja överskott.',
      badge: 'Solöverskott',
    });
  } else if (solarForecast.todayEstimatedKwh >= 5 && peakTime) {
    items.push({
      id: 'solar-today-good',
      category: 'solar',
      tone: 'good',
      title: `Bra soldag i ${solarForecast.locationLabel} (~${solarForecast.todayEstimatedKwh.toFixed(1).replace('.', ',')} kWh)`,
      detail: `Väntad soltopp runt kl ${peakTime} (${solarForecast.peakTodayKw.toFixed(1).replace('.', ',')} kW). Lägg hushållslaster mitt på dagen för max egenanvändning.`,
      badge: `Topp ${peakTime}`,
    });
  } else {
    items.push({
      id: 'solar-tomorrow',
      category: 'solar',
      tone: 'neutral',
      title: `Solprognos ${solarForecast.locationLabel}: ${solarForecast.todayEstimatedKwh.toFixed(1).replace('.', ',')} kWh idag · ${solarForecast.tomorrowEstimatedKwh.toFixed(1).replace('.', ',')} kWh imorgon`,
      detail:
        solarForecast.tomorrowEstimatedKwh > solarForecast.todayEstimatedKwh * 1.35
          ? 'Betydligt klarare väder imorgon — spara gärna tvätt eller dagtidsladdning dit.'
          : 'Molnigare vinter-/väderläge — styr främst efter Tibbers lägsta spotpriser.',
      badge: solarForecast.currentCloudCover != null ? `${solarForecast.currentCloudCover}% moln` : undefined,
    });
  }

  // 4. EV (XPENG G6) + Zaptec Go + Grid Rewards
  const car = devices.find((d) => d.category === 'vehicle');
  const soc = car?.batteryPercent ?? null;
  if (gridRewards.delivering) {
    items.push({
      id: 'grid-rewards-live',
      category: 'ev',
      tone: 'good',
      title: 'Tibber Grid Rewards aktivt nu!',
      detail:
        gridRewards.stateReason ||
        'Zaptec/Tibber balanserar elnätet åt dig och tjänar Grid Rewards automatiskt.',
      badge: 'Grid Rewards',
    });
  } else if (soc != null && soc < 65 && minFuture) {
    items.push({
      id: 'ev-charge-plan',
      category: 'ev',
      tone: 'good',
      title: `${car?.brand || 'Elbil'} ligger på ${soc} % — bäst laddning ${fmtHM(minFuture.start.startsAt)}–${fmtHM(minFuture.endIso)}`,
      detail: `Snittpris ${fmtSek(minFuture.avg)}/kWh i 2h-fönstret. Koppla in Zaptec Go och låt Tibber Smartladdning + Grid Rewards styra.`,
      badge: `${soc} % SoC`,
    });
  } else if (minFuture) {
    items.push({
      id: 'price-window',
      category: 'price',
      tone: 'neutral',
      title: `Billigaste 2h-fönstret: ${fmtHM(minFuture.start.startsAt)}–${fmtHM(minFuture.endIso)}`,
      detail: `Snittpris ${fmtSek(minFuture.avg)}/kWh${
        soc != null ? ` · ${car?.brand || 'Elbil'} är redan laddad (${soc} %).` : '.'
      }`,
      badge: fmtSek(minFuture.avg),
    });
  }

  return {
    headline,
    summary,
    overallTone,
    items: items.slice(0, 3),
    generatedAt: new Date().toISOString(),
  };
}
