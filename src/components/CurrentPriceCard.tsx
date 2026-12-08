import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react';
import type { PricePoint } from '../../shared/types';
import {
  formatPrice,
  formatPriceNumber,
  formatTimeHM,
  getPriceLevelLabel,
  type PriceUnitMode,
} from '../utils/format';

interface CurrentPriceCardProps {
  current: PricePoint | null;
  todayPrices: PricePoint[];
  tomorrowPrices: PricePoint[];
  priceUnit: PriceUnitMode;
}

export function CurrentPriceCard({
  current,
  todayPrices,
  tomorrowPrices,
  priceUnit,
}: CurrentPriceCardProps) {
  const allPrices = [...todayPrices, ...tomorrowPrices];
  const levelInfo = getPriceLevelLabel(current?.level);

  const todayValues = todayPrices.map((p) => p.total);
  const minToday = todayValues.length ? Math.min(...todayValues) : null;
  const maxToday = todayValues.length ? Math.max(...todayValues) : null;
  const avgToday = todayValues.length
    ? todayValues.reduce((a, b) => a + b, 0) / todayValues.length
    : null;

  // Find next price point
  let nextPrice: PricePoint | null = null;
  if (current) {
    const idx = allPrices.findIndex((p) => p.startsAt === current.startsAt);
    if (idx !== -1 && idx + 1 < allPrices.length) {
      nextPrice = allPrices[idx + 1];
    }
  }

  const delta =
    current && nextPrice ? Number((nextPrice.total - current.total).toFixed(4)) : null;

  const markerPct =
    current && minToday != null && maxToday != null && maxToday > minToday
      ? Math.max(0, Math.min(100, ((current.total - minToday) / (maxToday - minToday)) * 100))
      : 50;

  return (
    <section className="panel" aria-label="Aktuellt elpris">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Spotpris inkl. moms & skatt</span>
          <h2 className="panel-heading">Elpris just nu</h2>
        </div>
        <span className={`tone-tag ${levelInfo.tone}`}>{levelInfo.label}</span>
      </div>

      <div className="big-reading">
        <span className="big-value" id="current-price-value">
          {formatPriceNumber(current?.total, priceUnit)}
        </span>
        <span className="big-unit">{priceUnit === 'ore' ? 'öre/kWh' : 'kr/kWh'}</span>
      </div>

      <div className="delta-line">
        {delta != null && nextPrice ? (
          <>
            {delta > 0.02 ? (
              <ArrowUpRight size={16} color="var(--tone-alert)" />
            ) : delta < -0.02 ? (
              <ArrowDownRight size={16} color="var(--tone-good)" />
            ) : (
              <ArrowRight size={16} color="var(--ink-muted)" />
            )}
            <span>
              Nästa ({formatTimeHM(nextPrice.startsAt)}):{' '}
              <strong className="mono">{formatPrice(nextPrice.total, priceUnit)}</strong>
            </span>
          </>
        ) : (
          <span>Uppdateras löpande från Tibber</span>
        )}
      </div>

      <div className="range-gauge" aria-label="Dagens prisspann">
        <div className="range-bar">
          <div className="range-marker" style={{ left: `${markerPct}%` }} />
        </div>
        <div className="range-labels">
          <span>Lägst {formatPrice(minToday, priceUnit)}</span>
          <span>Snitt {formatPrice(avgToday, priceUnit)}</span>
          <span>Högst {formatPrice(maxToday, priceUnit)}</span>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-cell">
          <span>Elpris (spot)</span>
          <strong>{formatPrice(current?.energy, priceUnit)}</strong>
        </div>
        <div className="stat-cell">
          <span>Skatt & moms</span>
          <strong>{formatPrice(current?.tax, priceUnit)}</strong>
        </div>
        <div className="stat-cell">
          <span>Imorgon</span>
          <strong>{tomorrowPrices.length > 0 ? 'Publicerat' : 'Kl. ~13:00'}</strong>
        </div>
      </div>
    </section>
  );
}
