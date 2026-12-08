import { useState } from 'react';
import type { DailyConsumptionPoint, MonthlyEnergyPoint } from '../../shared/types';
import {
  formatKwh,
  formatPrice,
  formatSek,
  formatWeekdayShort,
  type PriceUnitMode,
} from '../utils/format';

interface HistorySummaryCardProps {
  daily: DailyConsumptionPoint[];
  monthly: MonthlyEnergyPoint[];
  monthTotalKwh: number;
  monthTotalCost: number;
  monthAvgUnitPrice: number | null;
  priceUnit: PriceUnitMode;
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const d = new Date(y, m - 1, 1);
  return d.toLocaleDateString('sv-SE', { month: 'short', year: 'numeric' });
}

export function HistorySummaryCard({
  daily,
  monthly,
  monthTotalKwh,
  monthTotalCost,
  monthAvgUnitPrice,
  priceUnit,
}: HistorySummaryCardProps) {
  const [view, setView] = useState<'week' | 'months'>('week');

  const last7 = daily.slice(-7);
  const maxDailyKwh = Math.max(...last7.map((d) => d.consumption), 10);
  const weekKwh = last7.reduce((s, d) => s + d.consumption, 0);
  const weekCost = last7.reduce((s, d) => s + d.cost, 0);

  const total12BoughtKwh = monthly.reduce((s, m) => s + m.consumptionKwh, 0);
  const total12SoldKwh = monthly.reduce((s, m) => s + m.productionKwh, 0);
  const total12NetCost = monthly.reduce((s, m) => s + m.netCost, 0);

  return (
    <section className="panel" aria-label="Förbruknings- och månadsöversikt från Tibber">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Tibber historik · Köpt &amp; sålt</span>
          <h2 className="panel-heading">
            {view === 'week' ? 'Senaste 7 dagarna' : `Månadshistorik (${monthly.length} mån)`}
          </h2>
        </div>

        <div className="segmented" role="tablist" aria-label="Historikvy">
          <button
            id="tab-hist-week"
            type="button"
            role="tab"
            aria-selected={view === 'week'}
            className={view === 'week' ? 'active' : ''}
            onClick={() => setView('week')}
          >
            7 dagar
          </button>
          <button
            id="tab-hist-months"
            type="button"
            role="tab"
            aria-selected={view === 'months'}
            className={view === 'months' ? 'active' : ''}
            onClick={() => setView('months')}
          >
            12 månader
          </button>
        </div>
      </div>

      {view === 'week' ? (
        <>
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
        </>
      ) : (
        <>
          {monthly.length > 0 ? (
            <div className="monthly-table-wrap">
              <table className="monthly-table">
                <thead>
                  <tr>
                    <th>Månad</th>
                    <th className="num">Köpt</th>
                    <th className="num">Sålt</th>
                    <th className="num">Snitt</th>
                    <th className="num">Netto</th>
                  </tr>
                </thead>
                <tbody>
                  {monthly.map((m) => (
                    <tr key={m.monthKey}>
                      <td className="month-name">{formatMonthLabel(m.monthKey)}</td>
                      <td className="num mono">
                        {Math.round(m.consumptionKwh)} kWh
                        <span className="cell-sub">{Math.round(m.cost)} kr</span>
                      </td>
                      <td className="num mono">
                        {m.productionKwh > 0 ? (
                          <>
                            <span className="good">{Math.round(m.productionKwh)} kWh</span>
                            <span className="cell-sub good">+{Math.round(m.profit)} kr</span>
                          </>
                        ) : (
                          <span className="cell-sub">—</span>
                        )}
                      </td>
                      <td className="num mono">
                        {m.avgUnitPrice != null ? formatPrice(m.avgUnitPrice, priceUnit) : '—'}
                      </td>
                      <td className={`num mono ${m.netCost < 0 ? 'good' : ''}`}>
                        {m.netCost < 0
                          ? `+${Math.abs(Math.round(m.netCost))} kr`
                          : `${Math.round(m.netCost)} kr`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="subtle-hint" style={{ padding: '20px 0' }}>
              <span>Ingen månadshistorik hittades på Tibber-kontot ännu.</span>
            </div>
          )}

          <div className="stat-row">
            <div className="stat-cell">
              <span>Köpt ({monthly.length} mån)</span>
              <strong>{formatKwh(total12BoughtKwh, 0)}</strong>
            </div>
            <div className="stat-cell">
              <span>Sålt ({monthly.length} mån)</span>
              <strong style={{ color: 'var(--tone-good)' }}>{formatKwh(total12SoldKwh, 0)}</strong>
            </div>
            <div className="stat-cell">
              <span>Elnetto (exkl. nätavg.)</span>
              <strong>{formatSek(total12NetCost, 0)}</strong>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
