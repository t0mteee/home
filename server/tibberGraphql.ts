import type {
  ConsumptionPoint,
  DailyConsumptionPoint,
  MonthlyEnergyPoint,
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
  monthlyEnergy: MonthlyEnergyPoint[];
  monthTotalKwh: number;
  monthTotalCost: number;
  monthAvgUnitPrice: number | null;
  monthProductionKwh: number;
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
          hourlyProduction: production(resolution: HOURLY, last: 48) {
            nodes {
              from
              to
              production
              profit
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
          dailyProduction: production(resolution: DAILY, last: 31) {
            nodes {
              from
              to
              production
              profit
            }
          }
          monthlyConsumption: consumption(resolution: MONTHLY, last: 12) {
            nodes {
              from
              to
              consumption
              cost
              unitPrice
              currency
            }
          }
          monthlyProduction: production(resolution: MONTHLY, last: 12) {
            nodes {
              from
              to
              production
              profit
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
    homes.find(
      (h) => h.currentSubscription?.status === 'running' && h.features?.realTimeConsumptionEnabled,
    ) ??
    homes.find((h) => h.features?.realTimeConsumptionEnabled) ??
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

  const rawHourlyProd: any[] = home.hourlyProduction?.nodes ?? [];
  const hourlyProdByFrom = new Map<string, { production: number; profit: number; to: string }>();
  for (const hp of rawHourlyProd) {
    if (hp?.from && hp.production != null) {
      hourlyProdByFrom.set(hp.from, {
        production: Number(hp.production ?? 0),
        profit: Number(hp.profit ?? 0),
        to: hp.to,
      });
    }
  }

  const rawHourly: any[] = home.hourlyConsumption?.nodes ?? [];
  const hourlyMap = new Map<string, ConsumptionPoint>();
  for (const n of rawHourly) {
    if (!n?.from) continue;
    const prod = hourlyProdByFrom.get(n.from);
    hourlyMap.set(n.from, {
      from: n.from,
      to: n.to,
      consumption: n.consumption != null ? Number(n.consumption) : prod ? 0 : null,
      cost: n.cost != null ? Number(n.cost) : null,
      production: prod ? prod.production : null,
      profit: prod ? prod.profit : null,
      unitPrice: n.unitPrice != null ? Number(n.unitPrice) : null,
      currency: n.currency ?? detectedCurrency,
    });
  }
  // Ensure pure-export hours (where consumption node was omitted) still appear in the chart
  for (const [from, prod] of hourlyProdByFrom.entries()) {
    if (!hourlyMap.has(from)) {
      hourlyMap.set(from, {
        from,
        to: prod.to,
        consumption: 0,
        cost: 0,
        production: prod.production,
        profit: prod.profit,
        unitPrice: null,
        currency: detectedCurrency,
      });
    }
  }
  const hourlyConsumption: ConsumptionPoint[] = Array.from(hourlyMap.values()).sort((a, b) =>
    a.from.localeCompare(b.from),
  );

  const rawProd: any[] = home.dailyProduction?.nodes ?? [];
  const prodByDay = new Map<string, { production: number; profit: number }>();
  for (const p of rawProd) {
    if (p?.from && p.production != null) {
      prodByDay.set(p.from.slice(0, 10), {
        production: Number(p.production ?? 0),
        profit: Number(p.profit ?? 0),
      });
    }
  }

  const rawDaily: any[] = home.dailyConsumption?.nodes ?? [];
  const dailyConsumption: DailyConsumptionPoint[] = rawDaily
    .filter((n) => n && n.from && n.consumption != null)
    .map((n) => {
      const p = prodByDay.get(n.from.slice(0, 10));
      return {
        from: n.from,
        to: n.to,
        consumption: Number(n.consumption ?? 0),
        cost: Number(n.cost ?? 0),
        production: p?.production ?? 0,
        profit: p?.profit ?? 0,
        unitPrice: n.unitPrice != null ? Number(n.unitPrice) : null,
        currency: n.currency ?? detectedCurrency,
      };
    });

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();

  const monthDaily = dailyConsumption.filter((d) => {
    const dt = new Date(d.from);
    return dt.getFullYear() === currentYear && dt.getMonth() === currentMonth;
  });

  const monthTotalKwh = monthDaily.reduce((sum, d) => sum + d.consumption, 0);
  const monthTotalCost = monthDaily.reduce((sum, d) => sum + d.cost, 0);
  const monthProductionKwh = monthDaily.reduce((sum, d) => sum + (d.production ?? 0), 0);
  const monthAvgUnitPrice =
    monthTotalKwh > 0 ? Number((monthTotalCost / monthTotalKwh).toFixed(3)) : null;

  const rawMonthlyProd: any[] = home.monthlyProduction?.nodes ?? [];
  const monthlyProdMap = new Map<string, { production: number; profit: number }>();
  for (const mp of rawMonthlyProd) {
    if (mp?.from && mp.production != null) {
      monthlyProdMap.set(mp.from.slice(0, 7), {
        production: Number(mp.production ?? 0),
        profit: Number(mp.profit ?? 0),
      });
    }
  }

  const rawMonthlyCons: any[] = home.monthlyConsumption?.nodes ?? [];
  const monthlyMap = new Map<string, MonthlyEnergyPoint>();
  for (const mc of rawMonthlyCons) {
    if (!mc?.from) continue;
    const key = mc.from.slice(0, 7);
    const consKwh = Number(mc.consumption ?? 0);
    const cost = Number(mc.cost ?? 0);
    const prod = monthlyProdMap.get(key);
    const prodKwh = prod?.production ?? 0;
    const profit = prod?.profit ?? 0;
    monthlyMap.set(key, {
      from: mc.from,
      to: mc.to,
      monthKey: key,
      consumptionKwh: Number(consKwh.toFixed(1)),
      cost: Number(cost.toFixed(2)),
      productionKwh: Number(prodKwh.toFixed(1)),
      profit: Number(profit.toFixed(2)),
      netCost: Number((cost - profit).toFixed(2)),
      avgUnitPrice: consKwh > 0 ? Number((cost / consKwh).toFixed(3)) : null,
      currency: mc.currency ?? detectedCurrency,
    });
  }
  const monthlyEnergy = Array.from(monthlyMap.values()).sort((a, b) =>
    b.monthKey.localeCompare(a.monthKey),
  );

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
    monthlyEnergy,
    monthTotalKwh,
    monthTotalCost,
    monthAvgUnitPrice,
    monthProductionKwh,
  };

  cache = { data: result, fetchedAt: Date.now() };
  return result;
}

export function clearTibberGraphqlCache(): void {
  cache = null;
}
