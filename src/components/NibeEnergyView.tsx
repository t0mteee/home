import { Droplets, Flame, Gauge, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { NibeDailyEnergy, NibeEfficiency, NibeEnergyOverview } from '../../shared/types';
import { formatKwh, formatSek } from '../utils/format';

interface NibeEnergyViewProps {
  energy?: NibeEnergyOverview;
  efficiency?: NibeEfficiency | null;
}

type EnergyRange = 7 | 14 | 30;
type EnergyMetric = 'kwh' | 'sek';

function formatDayShort(dateStr: string, todayStr: string): string {
  if (dateStr === todayStr) return 'Idag';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt
    .toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric' })
    .replace('.', '');
}

function formatDayFull(dateStr: string, todayStr: string): string {
  if (dateStr === todayStr) return 'Idag';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  return dt
    .toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })
    .replace('.', '');
}

export function NibeEnergyView({ energy, efficiency }: NibeEnergyViewProps) {
  const [range, setRange] = useState<EnergyRange>(7);
  const [metric, setMetric] = useState<EnergyMetric>('kwh');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const todayStr = energy?.today.date ?? '';

  const visibleDays = useMemo<NibeDailyEnergy[]>(() => {
    if (!energy?.daily?.length) return [];
    return energy.daily.slice(-range);
  }, [energy, range]);

  const periodTotals = useMemo(() => {
    return visibleDays.reduce(
      (acc, d) => ({
        heatingKwh: Number((acc.heatingKwh + d.heatingKwh).toFixed(2)),
        hotWaterKwh: Number((acc.hotWaterKwh + d.hotWaterKwh).toFixed(2)),
        standbyKwh: Number((acc.standbyKwh + d.standbyKwh).toFixed(2)),
        elpatronKwh: Number((acc.elpatronKwh + d.elpatronKwh).toFixed(2)),
        totalKwh: Number((acc.totalKwh + d.totalKwh).toFixed(2)),
        heatingCostSek: Number((acc.heatingCostSek + d.heatingCostSek).toFixed(2)),
        hotWaterCostSek: Number((acc.hotWaterCostSek + d.hotWaterCostSek).toFixed(2)),
        standbyCostSek: Number((acc.standbyCostSek + d.standbyCostSek).toFixed(2)),
        elpatronCostSek: Number((acc.elpatronCostSek + d.elpatronCostSek).toFixed(2)),
        totalCostSek: Number((acc.totalCostSek + d.totalCostSek).toFixed(2)),
      }),
      {
        heatingKwh: 0,
        hotWaterKwh: 0,
        standbyKwh: 0,
        elpatronKwh: 0,
        totalKwh: 0,
        heatingCostSek: 0,
        hotWaterCostSek: 0,
        standbyCostSek: 0,
        elpatronCostSek: 0,
        totalCostSek: 0,
      },
    );
  }, [visibleDays]);

  if (!energy || visibleDays.length === 0) {
    return (
      <div className="nibe-chart-empty">
        <strong>Samlar energidata för värme &amp; varmvatten</strong>
        <p>
          Så snart NIBE-pumpen har varit uppkopplad några minuter loggas fördelningen mellan
          uppvärmning, varmvatten och elpatron dag för dag med aktuellt Tibber-pris.
        </p>
      </div>
    );
  }

  const activeDay =
    visibleDays.find((d) => d.date === selectedDate) ?? visibleDays[visibleDays.length - 1];

  const totalBase =
    metric === 'kwh' ? Math.max(0.001, periodTotals.totalKwh) : Math.max(0.001, periodTotals.totalCostSek);
  const heatSharePct = Math.round(
    ((metric === 'kwh' ? periodTotals.heatingKwh : periodTotals.heatingCostSek) / totalBase) * 100,
  );
  const hwSharePct = Math.round(
    ((metric === 'kwh' ? periodTotals.hotWaterKwh : periodTotals.hotWaterCostSek) / totalBase) * 100,
  );
  const standbySharePct = Math.max(0, 100 - heatSharePct - hwSharePct);

  const maxDayVal = Math.max(
    0.5,
    ...visibleDays.map((d) => (metric === 'kwh' ? d.totalKwh : d.totalCostSek)),
  );

  return (
    <div className="nibe-energy-wrap">
      {/* Controls */}
      <div className="nibe-chart-header">
        <div className="segmented" role="group" aria-label="Tidsperiod">
          {([7, 14, 30] as const).map((days) => (
            <button
              key={days}
              type="button"
              className={range === days ? 'active' : ''}
              onClick={() => setRange(days)}
            >
              {days}d
            </button>
          ))}
        </div>

        <div className="segmented" role="group" aria-label="Enhet">
          <button
            type="button"
            className={metric === 'kwh' ? 'active' : ''}
            onClick={() => setMetric('kwh')}
          >
            kWh
          </button>
          <button
            type="button"
            className={metric === 'sek' ? 'active' : ''}
            onClick={() => setMetric('sek')}
          >
            kr
          </button>
        </div>
      </div>

      {/* Period summary cards (Heating vs Hot Water vs Standby/Elpatron) */}
      <div className="nibe-energy-summary-grid">
        <div className="nibe-energy-kpi">
          <span className="nibe-energy-kpi-label">
            <span className="legend-dot" style={{ background: 'var(--accent)' }} />
            Uppvärmning ({visibleDays.length}d)
          </span>
          <strong className="mono">
            {formatKwh(periodTotals.heatingKwh, 1)} · {formatSek(periodTotals.heatingCostSek, 0)}
          </strong>
          <span className="nibe-energy-kpi-sub">
            {heatSharePct}% · Idag {formatKwh(energy.today.heatingKwh, 1)} (
            {formatSek(energy.today.heatingCostSek, 1)})
          </span>
        </div>

        <div className="nibe-energy-kpi">
          <span className="nibe-energy-kpi-label">
            <span className="legend-dot" style={{ background: 'var(--tone-warn)' }} />
            Varmvatten ({visibleDays.length}d)
          </span>
          <strong className="mono">
            {formatKwh(periodTotals.hotWaterKwh, 1)} · {formatSek(periodTotals.hotWaterCostSek, 0)}
          </strong>
          <span className="nibe-energy-kpi-sub">
            {hwSharePct}% · Idag {formatKwh(energy.today.hotWaterKwh, 1)} (
            {formatSek(energy.today.hotWaterCostSek, 1)})
          </span>
        </div>

        <div className="nibe-energy-kpi">
          <span className="nibe-energy-kpi-label">
            <span className="legend-dot" style={{ background: 'var(--border-strong)' }} />
            Totalt NIBE ({visibleDays.length}d)
          </span>
          <strong className="mono">
            {formatKwh(periodTotals.totalKwh, 1)} · {formatSek(periodTotals.totalCostSek, 0)}
          </strong>
          <span className="nibe-energy-kpi-sub">
            {periodTotals.elpatronKwh > 0.05
              ? `Varav elpatron ${formatKwh(periodTotals.elpatronKwh, 1)} (${formatSek(periodTotals.elpatronCostSek, 0)})`
              : `Vila/fläkt ${formatKwh(periodTotals.standbyKwh, 1)} · 0 kWh elpatron`}
          </span>
        </div>
      </div>

      {/* Horizontal proportion bar */}
      <div className="nibe-split-bar-wrap" aria-label="Fördelning värme och varmvatten">
        <div className="nibe-split-bar">
          {heatSharePct > 0 && (
            <div
              className="nibe-split-seg is-heat"
              style={{ width: `${heatSharePct}%` }}
              title={`Uppvärmning ${heatSharePct}%`}
            />
          )}
          {hwSharePct > 0 && (
            <div
              className="nibe-split-seg is-hw"
              style={{ width: `${hwSharePct}%` }}
              title={`Varmvatten ${hwSharePct}%`}
            />
          )}
          {standbySharePct > 0 && (
            <div
              className="nibe-split-seg is-standby"
              style={{ width: `${standbySharePct}%` }}
              title={`Fläkt / vila ${standbySharePct}%`}
            />
          )}
        </div>
        <div className="nibe-chart-legend">
          <span>
            <i className="legend-dot" style={{ background: 'var(--accent)' }} />
            Värme {heatSharePct}%
          </span>
          <span>
            <i className="legend-dot" style={{ background: 'var(--tone-warn)' }} />
            Varmvatten {hwSharePct}%
          </span>
          <span>
            <i className="legend-dot" style={{ background: 'var(--border-strong)' }} />
            Fläkt / vila {standbySharePct}%
          </span>
        </div>
      </div>

      {/* Efficiency / COP summary from NIBE's own counters */}
      {efficiency &&
        (efficiency.copLastHour != null ||
          efficiency.copToday != null ||
          efficiency.copLifetime != null) && (
          <div className="nibe-cop-summary-bar">
            <span className="nibe-cop-summary-title">
              <Gauge size={13} />
              Verkningsgrad (NIBE-räknare)
            </span>
            <div className="nibe-cop-summary-pills">
              {efficiency.copToday != null && (
                <span className="device-pill">
                  Idag: <strong>{efficiency.copToday.toFixed(2).replace('.', ',')}×</strong> (
                  {efficiency.producedTodayKwh} / {efficiency.usedTodayKwh} kWh)
                </span>
              )}
              {efficiency.copLastHour != null && (
                <span className="device-pill">
                  Senaste h: <strong>{efficiency.copLastHour.toFixed(2).replace('.', ',')}×</strong> (
                  {efficiency.producedLastHourKwh?.toFixed(1).replace('.', ',')} /{' '}
                  {efficiency.usedLastHourKwh?.toFixed(1).replace('.', ',')} kWh)
                </span>
              )}
              {efficiency.copWeek != null && (efficiency.usedWeekKwh ?? 0) > (efficiency.usedTodayKwh ?? 0) && (
                <span className="device-pill">
                  v.{efficiency.weekNumber}: <strong>{efficiency.copWeek.toFixed(2).replace('.', ',')}×</strong> (
                  {efficiency.producedWeekKwh} / {efficiency.usedWeekKwh} kWh)
                </span>
              )}
              {efficiency.copMonth != null && (efficiency.usedMonthKwh ?? 0) > (efficiency.usedWeekKwh ?? 0) && (
                <span className="device-pill">
                  Månad: <strong>{efficiency.copMonth.toFixed(2).replace('.', ',')}×</strong> (
                  {efficiency.producedMonthKwh} / {efficiency.usedMonthKwh} kWh)
                </span>
              )}
              {efficiency.copLifetime != null && (
                <span className="device-pill">
                  Totalt: <strong>{efficiency.copLifetime.toFixed(2).replace('.', ',')}×</strong> (
                  {efficiency.lifetimeProducedKwh?.toLocaleString('sv-SE')} /{' '}
                  {efficiency.lifetimeUsedKwh?.toLocaleString('sv-SE')} kWh)
                </span>
              )}
            </div>
          </div>
        )}

      {/* Selected / hovered day readout */}
      {(() => {
        const effDay = efficiency?.daily?.find((d) => d.date === activeDay.date);
        return (
          <div className="nibe-chart-readout">
            <strong>{formatDayFull(activeDay.date, todayStr)}</strong>
            <span className="mono">
              Totalt: {formatKwh(activeDay.totalKwh, 1)} ({formatSek(activeDay.totalCostSek, 1)})
            </span>
            <span className="mono" style={{ color: 'var(--accent)' }}>
              <Flame size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
              Värme: {formatKwh(activeDay.heatingKwh, 1)} ({formatSek(activeDay.heatingCostSek, 1)})
            </span>
            <span className="mono" style={{ color: 'var(--tone-warn)' }}>
              <Droplets size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
              Vatten: {formatKwh(activeDay.hotWaterKwh, 1)} ({formatSek(activeDay.hotWaterCostSek, 1)})
            </span>
            {effDay && effDay.cop != null && (
              <span className="mono" style={{ color: 'var(--tone-good)' }}>
                <Gauge size={11} style={{ verticalAlign: -1, marginRight: 3 }} />
                COP {effDay.cop.toFixed(2).replace('.', ',')}× ({effDay.producedKwh}/{effDay.usedKwh} kWh)
              </span>
            )}
            {activeDay.elpatronKwh > 0.05 && (
              <span className="mono" style={{ color: 'var(--tone-alert)' }}>
                <Zap size={11} style={{ verticalAlign: -1, marginRight: 2 }} />
                Elpatron: {formatKwh(activeDay.elpatronKwh, 1)}
              </span>
            )}
          </div>
        );
      })()}

      {/* Stacked Daily Bars */}
      <div className="nibe-energy-bars" role="img" aria-label="Daglig förbrukning värme och varmvatten">
        {visibleDays.map((day) => {
          const total = metric === 'kwh' ? day.totalKwh : day.totalCostSek;
          const heatVal = metric === 'kwh' ? day.heatingKwh : day.heatingCostSek;
          const hwVal = metric === 'kwh' ? day.hotWaterKwh : day.hotWaterCostSek;
          const standbyVal = metric === 'kwh' ? day.standbyKwh : day.standbyCostSek;

          const totalH = Math.max(4, Math.round((total / maxDayVal) * 100));
          const heatPctOfBar = total > 0 ? (heatVal / total) * 100 : 0;
          const hwPctOfBar = total > 0 ? (hwVal / total) * 100 : 0;
          const standbyPctOfBar = total > 0 ? (standbyVal / total) * 100 : 0;
          const isSelected = activeDay.date === day.date;

          return (
            <button
              key={day.date}
              type="button"
              className={`nibe-energy-col ${isSelected ? 'is-selected' : ''}`}
              onMouseEnter={() => setSelectedDate(day.date)}
              onFocus={() => setSelectedDate(day.date)}
              onClick={() => setSelectedDate(day.date)}
              title={`${formatDayFull(day.date, todayStr)}: Värme ${formatKwh(day.heatingKwh, 1)} · Vatten ${formatKwh(day.hotWaterKwh, 1)} · Totalt ${formatSek(day.totalCostSek, 1)}`}
            >
              <span className="nibe-energy-bar-val mono">
                {metric === 'kwh' ? day.totalKwh.toFixed(0) : Math.round(day.totalCostSek)}
              </span>
              <div className="nibe-energy-bar-track">
                <div className="nibe-energy-bar-stack" style={{ height: `${totalH}%` }}>
                  {standbyPctOfBar > 0 && (
                    <div
                      className="nibe-energy-seg is-standby"
                      style={{ height: `${standbyPctOfBar}%` }}
                    />
                  )}
                  {hwPctOfBar > 0 && (
                    <div className="nibe-energy-seg is-hw" style={{ height: `${hwPctOfBar}%` }} />
                  )}
                  {heatPctOfBar > 0 && (
                    <div
                      className="nibe-energy-seg is-heat"
                      style={{ height: `${heatPctOfBar}%` }}
                    />
                  )}
                </div>
              </div>
              <span className="nibe-energy-day-label">
                {visibleDays.length <= 10
                  ? formatDayShort(day.date, todayStr)
                  : day.date === todayStr
                    ? 'Idag'
                    : day.date.slice(8)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Compact Day-by-Day Table (latest 7 days) */}
      <div className="nibe-energy-table-wrap">
        <div className="nibe-energy-table-row is-head">
          <span>Dag</span>
          <span>Värme</span>
          <span>Varmvatten</span>
          <span>Totalt</span>
        </div>
        {[...visibleDays]
          .reverse()
          .slice(0, 7)
          .map((d) => (
            <div
              key={d.date}
              className={`nibe-energy-table-row ${activeDay.date === d.date ? 'is-selected' : ''}`}
              onClick={() => setSelectedDate(d.date)}
            >
              <span className="nibe-energy-row-day">{formatDayFull(d.date, todayStr)}</span>
              <span className="mono">
                {formatKwh(d.heatingKwh, 1)} · {formatSek(d.heatingCostSek, 0)}
              </span>
              <span className="mono">
                {formatKwh(d.hotWaterKwh, 1)} · {formatSek(d.hotWaterCostSek, 0)}
              </span>
              <strong className="mono">
                {formatKwh(d.totalKwh, 1)} · {formatSek(d.totalCostSek, 0)}
              </strong>
            </div>
          ))}
      </div>

      <div className="appliances-footnote">
        Uppskattad elförbrukning (kWh) &amp; Tibber-kostnad (kr) beräknas var 2:a minut från
        kompressorfrekvens, elpatron och driftläge (Värme / Varmvatten) och sparas lokalt i{' '}
        <code>.data/nibe-history.json</code>.
      </div>
    </div>
  );
}
