import type { PriceLevel, PricePoint } from '../../shared/types';

export type PriceUnitMode = 'sek' | 'ore';

export function formatPrice(
  sekPerKwh: number | null | undefined,
  unit: PriceUnitMode = 'sek',
): string {
  if (sekPerKwh == null || !Number.isFinite(sekPerKwh)) return '—';
  if (unit === 'ore') {
    return `${Math.round(sekPerKwh * 100)} öre`;
  }
  return `${sekPerKwh.toLocaleString('sv-SE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} kr`;
}

export function formatPriceNumber(
  sekPerKwh: number | null | undefined,
  unit: PriceUnitMode = 'sek',
): string {
  if (sekPerKwh == null || !Number.isFinite(sekPerKwh)) return '—';
  if (unit === 'ore') {
    return `${Math.round(sekPerKwh * 100)}`;
  }
  return sekPerKwh.toLocaleString('sv-SE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatPower(watts: number | null | undefined): { value: string; unit: string } {
  if (watts == null || !Number.isFinite(watts)) return { value: '—', unit: 'W' };
  const abs = Math.abs(watts);
  if (abs >= 1000) {
    return {
      value: (watts / 1000).toLocaleString('sv-SE', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
      unit: 'kW',
    };
  }
  return {
    value: Math.round(watts).toLocaleString('sv-SE'),
    unit: 'W',
  };
}

export function formatKwh(kwh: number | null | undefined, decimals = 1): string {
  if (kwh == null || !Number.isFinite(kwh)) return '—';
  return `${kwh.toLocaleString('sv-SE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })} kWh`;
}

export function formatSek(amount: number | null | undefined, decimals = 0): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  return `${amount.toLocaleString('sv-SE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })} kr`;
}

export function formatTemp(temp: number | null | undefined): string {
  if (temp == null || !Number.isFinite(temp)) return '—';
  return `${temp.toLocaleString('sv-SE', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} °C`;
}

export function formatTimeHM(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
}

export function formatWeekdayShort(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('sv-SE', { weekday: 'short' }).replace('.', '');
}

export function formatDateTimeShort(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  return `${day} ${time}`;
}

export function getPriceLevelLabel(level: PriceLevel | undefined): {
  label: string;
  tone: 'good' | 'warn' | 'alert' | 'neutral';
} {
  switch (level) {
    case 'VERY_CHEAP':
      return { label: 'Mycket billigt', tone: 'good' };
    case 'CHEAP':
      return { label: 'Billigt', tone: 'good' };
    case 'NORMAL':
      return { label: 'Normalt', tone: 'warn' };
    case 'EXPENSIVE':
      return { label: 'Dyrt', tone: 'alert' };
    case 'VERY_EXPENSIVE':
      return { label: 'Mycket dyrt', tone: 'alert' };
    default:
      return { label: 'Okänt', tone: 'neutral' };
  }
}

export function getPriceBarColor(level: PriceLevel): string {
  switch (level) {
    case 'VERY_CHEAP':
    case 'CHEAP':
      return 'var(--tone-good)';
    case 'NORMAL':
      return 'var(--tone-warn)';
    case 'EXPENSIVE':
    case 'VERY_EXPENSIVE':
      return 'var(--tone-alert)';
    default:
      return 'var(--accent)';
  }
}

/**
 * Aggregate 15-minute quarter-hourly price points into 60-minute hourly buckets.
 */
export function aggregatePricesToHourly(points: PricePoint[]): PricePoint[] {
  if (!points.length) return [];
  const buckets = new Map<string, PricePoint[]>();

  for (const p of points) {
    const d = new Date(p.startsAt);
    const hourStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), 0, 0, 0);
    const key = hourStart.toISOString();
    const arr = buckets.get(key) ?? [];
    arr.push(p);
    buckets.set(key, arr);
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([startsAt, group]) => {
      const total = group.reduce((s, x) => s + x.total, 0) / group.length;
      const energies = group.map((x) => x.energy).filter((v): v is number => v != null);
      const taxes = group.map((x) => x.tax).filter((v): v is number => v != null);
      const mid = group[Math.floor(group.length / 2)];
      return {
        startsAt,
        total,
        energy: energies.length ? energies.reduce((a, b) => a + b, 0) / energies.length : null,
        tax: taxes.length ? taxes.reduce((a, b) => a + b, 0) / taxes.length : null,
        currency: mid.currency,
        level: mid.level,
      };
    });
}

export interface CheapestWindow {
  startIso: string;
  endIso: string;
  avgPrice: number;
  savingsPercent: number;
  isTomorrow: boolean;
  startIndex: number;
  endIndex: number;
}

/**
 * Finds the cheapest contiguous window of `durationHours` among upcoming slots (starting from now).
 */
export function findCheapestWindow(
  prices: PricePoint[],
  durationHours: number,
  isQuarterHourly: boolean,
  currentPrice: number | null,
): CheapestWindow | null {
  if (!prices.length) return null;
  const slotsPerHour = isQuarterHourly ? 4 : 1;
  const windowSize = durationHours * slotsPerHour;
  const slotMs = isQuarterHourly ? 15 * 60 * 1000 : 60 * 60 * 1000;
  const nowMs = Date.now();

  // Only consider windows whose start hasn't already ended
  const firstCandidate = prices.findIndex((p) => new Date(p.startsAt).getTime() + slotMs > nowMs);
  if (firstCandidate === -1 || firstCandidate + windowSize > prices.length) {
    return null;
  }

  let bestStart = -1;
  let bestAvg = Number.POSITIVE_INFINITY;

  for (let i = firstCandidate; i <= prices.length - windowSize; i++) {
    let sum = 0;
    for (let j = 0; j < windowSize; j++) {
      sum += prices[i + j].total;
    }
    const avg = sum / windowSize;
    if (avg < bestAvg) {
      bestAvg = avg;
      bestStart = i;
    }
  }

  if (bestStart === -1) return null;

  const startIso = prices[bestStart].startsAt;
  const endMs = new Date(prices[bestStart + windowSize - 1].startsAt).getTime() + slotMs;
  const endIso = new Date(endMs).toISOString();

  const todayDate = new Date().getDate();
  const isTomorrow = new Date(startIso).getDate() !== todayDate;
  const ref = currentPrice && currentPrice > 0 ? currentPrice : bestAvg;
  const savingsPercent = ref > 0 ? Math.round(((ref - bestAvg) / ref) * 100) : 0;

  return {
    startIso,
    endIso,
    avgPrice: bestAvg,
    savingsPercent,
    isTomorrow,
    startIndex: bestStart,
    endIndex: bestStart + windowSize - 1,
  };
}
