import type { DailyConsumptionPoint } from '../../shared/types';
import {
  formatKwh,
  formatPrice,
  formatSek,
  formatWeekdayShort,
  type PriceUnitMode,
} from '../utils/format';

interface HistorySummaryCardProps {
  daily: DailyConsumptionPoint[];
  monthTotalKwh: number;
  monthTotalCost: number;
  monthAvgUnitPrice: number | null;
  priceUnit: PriceUnitMode;
}

export function HistorySummaryCard({
  daily,
  monthTotalKwh,
  monthTotalCost,
  monthAvgUnitPrice,
  priceUnit,
}: HistorySummaryCardProps) {
  const last7 = daily.slice(-7);
  const maxDailyKwh = Math.max(...last7.map((d) => d.consumption), 10);
  const weekKwh = last7.reduce((s, d) => s + d.consumption, 0);
  const weekCost = last7.reduce((s, d) => s + d.cost, 0);
  const dailyAvgKwh = last7.length ? weekKwh / last7.length : 0;

  return (
    <section className="panel" aria-label="Förbrukning senaste 7 dagarna och månaden">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Förbrukningshistorik</span>
          <h2 className="panel-heading">Senaste 7 dagarna & månaden</h2>
        </div>
        {dailyAvgKwh > 0 && (
          <span className="tone-tag neutral">Snitt {formatKwh(dailyAvgKwh, 1)} / dag</span>
        )}
      </div>

      {last7.length > 0 ? (
        <div className="daily-bars" style={{ height: 148 }}>
          {last7.map((d) => {
            const hPct = Math.max(8, Math.round((d.consumption / maxDailyKwh) * 100));
            return (
              <div
                className="daily-col"
                key={d.from}
                title={`${formatWeekdayShort(d.from)}: ${formatKwh(d.consumption, 1)} (${formatSek(d.cost, 0)})`}
              >
                <span className="daily-val">{Math.round(d.consumption)}</span>
                <div className="daily-bar-track">
                  <div className="daily-bar-fill" style={{ height: `${hPct}%` }} />
                </div>
                <span className="daily-day">{formatWeekdayShort(d.from)}</span>
                <span className="daily-val">{Math.round(d.cost)} kr</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ fontSize: '0.84rem', color: 'var(--ink-muted)', padding: '24px 0' }}>
          Ingen dagshistorik tillgänglig ännu.
        </div>
      )}

      <div className="stat-row">
        <div className="stat-cell">
          <span>Senaste 7 dagarna</span>
          <strong>
            {formatKwh(weekKwh, 0)} · {formatSek(weekCost, 0)}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Denna månad</span>
          <strong>
            {formatKwh(monthTotalKwh, 0)} · {formatSek(monthTotalCost, 0)}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Snittpris</span>
          <strong>{formatPrice(monthAvgUnitPrice, priceUnit)}/kWh</strong>
        </div>
      </div>
    </section>
  );
}
