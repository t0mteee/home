import type { DailyConsumptionPoint, PeakHour } from '../../shared/types';
import {
  formatDateTimeShort,
  formatKwh,
  formatSek,
  formatWeekdayShort,
} from '../utils/format';

interface PeakPowerCardProps {
  topPeaks: PeakHour[];
  topPeaksAverageKw: number;
  peakTargetKw: number;
  daily: DailyConsumptionPoint[];
  monthTotalKwh: number;
  monthTotalCost: number;
}

export function PeakPowerCard({
  topPeaks,
  topPeaksAverageKw,
  peakTargetKw,
  daily,
  monthTotalKwh,
  monthTotalCost,
}: PeakPowerCardProps) {
  const peakRatio = peakTargetKw > 0 ? topPeaksAverageKw / peakTargetKw : 0;
  const peakTone = peakRatio >= 1 ? 'alert' : peakRatio >= 0.85 ? 'warn' : 'good';

  const last7 = daily.slice(-7);
  const maxDailyKwh = Math.max(...last7.map((d) => d.consumption), 10);

  return (
    <section className="panel" aria-label="Effekttoppar och månadsöversikt">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Effekttariff-vakt (denna månad)</span>
          <h2 className="panel-heading">Topp 3 timmar & 7 dagar</h2>
        </div>
        <span className={`tone-tag ${peakTone}`}>
          Snitt {topPeaksAverageKw.toFixed(2).replace('.', ',')} / {peakTargetKw.toFixed(1).replace('.', ',')} kW
        </span>
      </div>

      {topPeaks.length > 0 ? (
        <div className="peak-list">
          {topPeaks.map((pk, idx) => {
            const pct = Math.min(100, (pk.consumption / Math.max(peakTargetKw * 1.2, pk.consumption)) * 100);
            const barTone =
              pk.consumption >= peakTargetKw
                ? 'alert'
                : pk.consumption >= peakTargetKw * 0.85
                  ? 'warn'
                  : 'good';

            return (
              <div className="peak-item" key={pk.from}>
                <div className="peak-item-top">
                  <span className="peak-item-date">
                    #{idx + 1} · {formatDateTimeShort(pk.from)}
                  </span>
                  <span className="peak-item-kw">
                    {pk.consumption.toFixed(2).replace('.', ',')} kW
                  </span>
                </div>
                <div className="meter-track">
                  <div className={`meter-fill ${barTone}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div style={{ fontSize: '0.84rem', color: 'var(--ink-muted)' }}>
          Inga avslutade timtoppar registrerade denna månad ännu.
        </div>
      )}

      {last7.length > 0 && (
        <div>
          <div className="panel-eyebrow" style={{ marginBottom: 4 }}>
            Senaste {last7.length} dagarna (kWh)
          </div>
          <div className="daily-bars">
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
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="stat-row">
        <div className="stat-cell">
          <span>Månadens förbrukning</span>
          <strong>{formatKwh(monthTotalKwh, 0)}</strong>
        </div>
        <div className="stat-cell">
          <span>Månadens elkostnad</span>
          <strong>{formatSek(monthTotalCost, 0)}</strong>
        </div>
      </div>
    </section>
  );
}
