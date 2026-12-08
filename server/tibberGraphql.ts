import type {
  ConsumptionPoint,
  DailyConsumptionPoint,
  PeakHour,
  PriceLevel,
  PricePoint,
} from '../shared/types.js';

const TIBBER_GQL_ENDPOINT = 'https://api.tibber.com/v1-beta/gql';
const USER_AGENT = 'HomeEnergyPanel/1.0.0';

export interface TibberGraphqlData {
  homeId: string;
  homeName: string;
  address: string;
  currency: string;
  mainFuseSize: number | null;
  realTimeConsumptionEnabled: boolean;
  websocketSubscriptionUrl: string;
  resolution: 'QUARTER_HOURLY' | 'HOURLY';
  currentPrice: PricePoint | null;
  todayPrices: PricePoint[];
  tomorrowPrices: PricePoint[];
  hourlyConsumption: ConsumptionPoint[];
  dailyConsumption: DailyConsumptionPoint[];
  monthTotalKwh: number;
  monthTotalCost: number;
  topPeaks: PeakHour[];
  topPeaksAverageKw: number;
}

interface CacheEntry {
  data: TibberGraphqlData;
  fetchedAt: number;
}

let cache: CacheEntry | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function normalizeLevel(level?: string | null): PriceLevel {
  switch (level) {
    case 'VERY_CHEAP':
    case 'CHEAP':
    case 'NORMAL':
    case 'EXPENSIVE':
    case 'VERY_EXPENSIVE':
      return level;
    default:
      return 'UNKNOWN';
  }
}

function buildOverviewQuery(useQuarterHourly: boolean): string {
  const priceArgs = useQuarterHourly ? '(resolution: QUARTER_HOURLY)' : '';
  return `
    query HomeEnergyOverview {
      viewer {
        websocketSubscriptionUrl
        homes {
          id
          appNickname
          mainFuseSize
          features {
            realTimeConsumptionEnabled
          }
          address {
            address1
            city
          }
          currentSubscription {
            status
            priceInfo${priceArgs} {
              current {
                total
                energy
                tax
                startsAt
                currency
                level
              }
              today {
                total
                energy
                tax
                startsAt
                currency
                level
              }
              tomorrow {
                total
                energy
                tax
                startsAt
                currency
                level
              }
            }
          }
          hourlyConsumption: consumption(resolution: HOURLY, last: 744) {
            nodes {
              from
              to
              consumption
              cost
              unitPrice
              currency
            }
          }
          dailyConsumption: consumption(resolution: DAILY, last: 31) {
            nodes {
              from
              to
              consumption
              cost
              unitPrice
              currency
            }
          }
        }
      }
    }
  `;
}

async function runGraphql(token: string, query: string): Promise<any> {
  const res = await fetch(TIBBER_GQL_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify({ query }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Tibber GraphQL HTTP ${res.status}: ${text.slice(0, 200)}`);
  }

  const json = await res.json();
  if (json.errors?.length && !json.data) {
    throw new Error(json.errors.map((e: { message: string }) => e.message).join('; '));
  }
  return json;
}

function mapPriceNode(node: any, fallbackCurrency: string): PricePoint {
  return {
    startsAt: node.startsAt,
    total: Number(node.total ?? 0),
    energy: node.energy != null ? Number(node.energy) : null,
    tax: node.tax != null ? Number(node.tax) : null,
    currency: node.currency ?? fallbackCurrency,
    level: normalizeLevel(node.level),
  };
}

function findCurrentFromPrices(prices: PricePoint[], resolution: 'QUARTER_HOURLY' | 'HOURLY'): PricePoint | null {
  if (!prices.length) return null;
  const nowMs = Date.now();
  const slotMs = resolution === 'QUARTER_HOURLY' ? 15 * 60 * 1000 : 60 * 60 * 1000;
  for (const p of prices) {
    const startMs = new Date(p.startsAt).getTime();
    if (nowMs >= startMs && nowMs < startMs + slotMs) {
      return p;
    }
  }
  return prices[prices.length - 1] ?? null;
}

export async function fetchTibberGraphqlOverview(
  token: string,
  preferredHomeId?: string,
  forceRefresh = false,
): Promise<TibberGraphqlData> {
  if (!forceRefresh && cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
    // Recompute current price slot against current wall-clock time without hitting API
    const allPrices = [...cache.data.todayPrices, ...cache.data.tomorrowPrices];
    const freshCurrent = findCurrentFromPrices(allPrices, cache.data.resolution);
    return {
      ...cache.data,
      currentPrice: freshCurrent ?? cache.data.currentPrice,
    };
  }

  let resolution: 'QUARTER_HOURLY' | 'HOURLY' = 'QUARTER_HOURLY';
  let json: any;

  try {
    json = await runGraphql(token, buildOverviewQuery(true));
    if (json.errors?.length && !json.data?.viewer?.homes?.length) {
      throw new Error('Fallback to hourly');
    }
  } catch {
    resolution = 'HOURLY';
    json = await runGraphql(token, buildOverviewQuery(false));
  }

  const viewer = json.data?.viewer;
  const homes: any[] = viewer?.homes ?? [];
  if (!homes.length) {
    throw new Error('Inga hem hittades på Tibber-kontot.');
  }

  const home =
    (preferredHomeId ? homes.find((h) => h.id === preferredHomeId) : null) ??
    homes.find((h) => h.currentSubscription?.status === 'running') ??
    homes.find((h) => h.currentSubscription != null) ??
    homes[0];

  const priceInfo = home.currentSubscription?.priceInfo;
  const rawToday: any[] = priceInfo?.today ?? [];
  const rawTomorrow: any[] = priceInfo?.tomorrow ?? [];

  const detectedCurrency =
    priceInfo?.current?.currency ??
    rawToday[0]?.currency ??
    home.hourlyConsumption?.nodes?.find((n: any) => n?.currency)?.currency ??
    'SEK';

  const todayPrices = rawToday.map((p) => mapPriceNode(p, detectedCurrency));
  const tomorrowPrices = rawTomorrow.map((p) => mapPriceNode(p, detectedCurrency));
  const actualResolution: 'QUARTER_HOURLY' | 'HOURLY' =
    todayPrices.length > 30 ? 'QUARTER_HOURLY' : 'HOURLY';

  const currentPrice =
    findCurrentFromPrices([...todayPrices, ...tomorrowPrices], actualResolution) ??
    (priceInfo?.current ? mapPriceNode(priceInfo.current, detectedCurrency) : null);

  const rawHourly: any[] = home.hourlyConsumption?.nodes ?? [];
  const hourlyConsumption: ConsumptionPoint[] = rawHourly
    .filter((n) => n && n.from)
    .map((n) => ({
      from: n.from,
      to: n.to,
      consumption: n.consumption != null ? Number(n.consumption) : null,
      cost: n.cost != null ? Number(n.cost) : null,
      unitPrice: n.unitPrice != null ? Number(n.unitPrice) : null,
      currency: n.currency ?? detectedCurrency,
    }));

  const rawDaily: any[] = home.dailyConsumption?.nodes ?? [];
  const dailyConsumption: DailyConsumptionPoint[] = rawDaily
    .filter((n) => n && n.from && n.consumption != null)
    .map((n) => ({
      from: n.from,
      to: n.to,
      consumption: Number(n.consumption ?? 0),
      cost: Number(n.cost ?? 0),
      unitPrice: n.unitPrice != null ? Number(n.unitPrice) : null,
      currency: n.currency ?? detectedCurrency,
    }));

  // Compute current calendar month totals & top 3 hourly peaks (effekttariff)
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();

  const currentMonthHourly = hourlyConsumption.filter((pt) => {
    const d = new Date(pt.from);
    return (
      d.getFullYear() === currentYear &&
      d.getMonth() === currentMonth &&
      pt.consumption != null &&
      pt.consumption > 0
    );
  });

  // Swedish effekttariff typically averages top 3 hours from distinct days (or top 3 distinct hours)
  // We pick highest peak per day first so one spike day doesn't occupy all 3 slots, with fallback to top 3 hours.
  const bestPerDay = new Map<string, PeakHour>();
  for (const pt of currentMonthHourly) {
    const dayKey = pt.from.slice(0, 10);
    const val = pt.consumption ?? 0;
    const existing = bestPerDay.get(dayKey);
    if (!existing || val > existing.consumption) {
      bestPerDay.set(dayKey, {
        from: pt.from,
        to: pt.to,
        consumption: val,
        cost: pt.cost,
      });
    }
  }

  let topPeaks = Array.from(bestPerDay.values())
    .sort((a, b) => b.consumption - a.consumption)
    .slice(0, 3);

  if (topPeaks.length < 3) {
    topPeaks = currentMonthHourly
      .map((pt) => ({
        from: pt.from,
        to: pt.to,
        consumption: pt.consumption ?? 0,
        cost: pt.cost,
      }))
      .sort((a, b) => b.consumption - a.consumption)
      .slice(0, 3);
  }

  const topPeaksAverageKw = topPeaks.length
    ? topPeaks.reduce((sum, p) => sum + p.consumption, 0) / topPeaks.length
    : 0;

  const monthDaily = dailyConsumption.filter((d) => {
    const dt = new Date(d.from);
    return dt.getFullYear() === currentYear && dt.getMonth() === currentMonth;
  });

  const monthTotalKwh = monthDaily.reduce((sum, d) => sum + d.consumption, 0);
  const monthTotalCost = monthDaily.reduce((sum, d) => sum + d.cost, 0);

  const addressParts = [home.address?.address1, home.address?.city].filter(Boolean);

  const result: TibberGraphqlData = {
    homeId: home.id,
    homeName: home.appNickname || home.address?.address1 || 'Mitt hem',
    address: addressParts.join(', '),
    currency: detectedCurrency,
    mainFuseSize: home.mainFuseSize ? Number(home.mainFuseSize) : null,
    realTimeConsumptionEnabled: Boolean(home.features?.realTimeConsumptionEnabled),
    websocketSubscriptionUrl:
      viewer?.websocketSubscriptionUrl || 'wss://websocket-api.tibber.com/v1-beta/gql/subscriptions',
    resolution: actualResolution,
    currentPrice,
    todayPrices,
    tomorrowPrices,
    hourlyConsumption,
    dailyConsumption,
    monthTotalKwh,
    monthTotalCost,
    topPeaks,
    topPeaksAverageKw,
  };

  cache = { data: result, fetchedAt: Date.now() };
  return result;
}

export function clearTibberGraphqlCache(): void {
  cache = null;
}
