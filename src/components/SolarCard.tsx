import { Cloud, Radio, Sun } from 'lucide-react';
import { useMemo } from 'react';
import type {
  ConnectedDevice,
  GrowattLocalStatus,
  LiveMeasurement,
  SolarForecast,
} from '../../shared/types';
import { formatKwh, formatPower } from '../utils/format';

interface SolarCardProps {
  inverters: ConnectedDevice[];
  forecast: SolarForecast;
  latestLive: LiveMeasurement | null;
  monthProductionKwh: number;
  growattLocal?: GrowattLocalStatus;
}

export function SolarCard({
  inverters,
  forecast,
  latestLive,
  monthProductionKwh,
  growattLocal,
}: SolarCardProps) {
  const inverter = inverters[0] ?? null;
  const liveExportW = latestLive?.powerProduction ?? 0;
  const exportedTodayKwh = latestLive?.accumulatedProduction ?? null;
  const inverterPowerW = growattLocal?.connected
    ? (growattLocal.pvPowerW ?? inverter?.powerW ?? null)
    : (inverter?.powerW ?? null);

  const inverterLastSeenMs = inverter?.lastUpdated ? Date.parse(inverter.lastUpdated) : null;
  const inverterStale =
    !growattLocal?.connected &&
    inverter != null &&
    inverterLastSeenMs != null &&
    Number.isFinite(inverterLastSeenMs) &&
    Date.now() - inverterLastSeenMs > 90 * 60_000;
  const inverterLastSeenHM =
    inverter?.lastUpdated && inverterStale
      ? new Date(inverter.lastUpdated).toLocaleTimeString('sv-SE', {
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;

  const displayPower = formatPower(inverterPowerW ?? liveExportW);

  const todayStr = forecast.hourly[0]?.time.slice(0, 10) ?? '';
  const chartHours = useMemo(() => {
    if (!forecast.hourly.length) return [];
    return forecast.hourly;
  }, [forecast.hourly]);

  const maxKw = useMemo(() => {
    const peak = Math.max(...chartHours.map((h) => h.estimatedKw), 0.5);
    return Math.max(peak * 1.15, 1.0);
  }, [chartHours]);

  const vbW = 480;
  const vbH = 88;
  const padT = 10;
  const padB = 18;
  const plotH = vbH - padT - padB;

  const points = chartHours.map((h, i) => {
    const x = chartHours.length > 1 ? (i / (chartHours.length - 1)) * vbW : 0;
    const y = padT + plotH - (h.estimatedKw / maxKw) * plotH;
    return { x, y, h };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = points.length
    ? `${linePath} L ${vbW} ${padT + plotH} L 0 ${padT + plotH} Z`
    : '';

  const midnightIdx = chartHours.findIndex((h) => todayStr && !h.time.startsWith(todayStr));
  const midnightX =
    midnightIdx > 0 && chartHours.length > 1
      ? (midnightIdx / (chartHours.length - 1)) * vbW
      : null;

  const peakTimeLabel = forecast.peakTodayTime ? forecast.peakTodayTime.slice(11, 16) : null;

  return (
    <section className="panel" aria-label="Solceller och solprognos">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">
            Solceller &amp; prognos · {forecast.locationLabel || 'Fjärås'}
          </span>
          <h2 className="panel-heading">
            {inverter ? `${inverter.brand} ${inverter.model || inverter.name}` : 'Solproduktion'}
          </h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {growattLocal?.connected && (
            <span className="tone-tag good">
              <Radio size={12} />
              ShineWiFi lokal
            </span>
          )}
          {inverterStale && (
            <span
              className="tone-tag warn"
              title="Growatt ShineWiFi har inte skickat data på över 90 min — kontrollera WiFi-dongeln."
            >
              Offline {inverterLastSeenHM ? `(sedan ${inverterLastSeenHM})` : ''}
            </span>
          )}
          <span className={`tone-tag ${(inverterPowerW ?? liveExportW) > 50 ? 'good' : 'neutral'}`}>
            {forecast.currentCloudCover != null ? (
              <>
                {forecast.currentCloudCover < 40 ? <Sun size={13} /> : <Cloud size={13} />}
                Molnighet {forecast.currentCloudCover} %
              </>
            ) : (
              inverter?.chargingStatus || 'Viloläge'
            )}
          </span>
        </div>
      </div>

      <div className="nibe-metrics-grid">
        <div className="nibe-metric">
          <span className="nibe-metric-label">
            {inverterPowerW != null ? 'Sol just nu' : 'Export nät (Pulse)'}
          </span>
          <span className={`nibe-metric-val ${(inverterPowerW ?? liveExportW) > 50 ? 'good' : ''}`}>
            {displayPower.value} {displayPower.unit}
          </span>
          {inverterPowerW == null && (
            <span className="nibe-metric-sub">
              {inverterStale ? 'ShineWiFi offline' : 'Ingen live-W från Growatt'}
            </span>
          )}
        </div>

        <div className="nibe-metric">
          <span className="nibe-metric-label">Prognos idag</span>
          <span className="nibe-metric-val">{formatKwh(forecast.todayEstimatedKwh, 1)}</span>
          {peakTimeLabel && forecast.peakTodayKw > 0.05 && (
            <span className="nibe-metric-sub nowrap">
              Topp {forecast.peakTodayKw.toFixed(1).replace('.', ',')} kW · {peakTimeLabel}
            </span>
          )}
        </div>

        <div className="nibe-metric">
          <span className="nibe-metric-label">Prognos imorgon</span>
          <span className="nibe-metric-val">{formatKwh(forecast.tomorrowEstimatedKwh, 1)}</span>
        </div>

        <div className="nibe-metric">
          <span className="nibe-metric-label">
            {(growattLocal?.energyTodayKwh ?? inverter?.energyTodayKwh) != null
              ? 'Producerat idag'
              : 'Sålt denna mån.'}
          </span>
          <span className="nibe-metric-val">
            {(growattLocal?.energyTodayKwh ?? inverter?.energyTodayKwh) != null
              ? formatKwh(growattLocal?.energyTodayKwh ?? inverter?.energyTodayKwh, 1)
              : formatKwh(monthProductionKwh, 1)}
          </span>
          {growattLocal?.inverterTempC != null && (
            <span className="nibe-metric-sub">
              Växelriktare {growattLocal.inverterTempC.toFixed(1).replace('.', ',')} °C
            </span>
          )}
        </div>
      </div>

      {points.length >= 2 ? (
        <div className="solar-chart-wrap" aria-label="Förväntad solproduktion idag och imorgon">
          <svg viewBox={`0 0 ${vbW} ${vbH}`} preserveAspectRatio="none" className="sparkline-svg">
            <defs>
              <linearGradient id="solarAreaFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--tone-warn)" stopOpacity="0.35" />
                <stop offset="100%" stopColor="var(--tone-warn)" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {midnightX != null && (
              <line
                x1={midnightX}
                y1={padT}
                x2={midnightX}
                y2={padT + plotH}
                stroke="var(--border-strong)"
                strokeDasharray="3 3"
              />
            )}
            <path d={areaPath} fill="url(#solarAreaFill)" />
            <path
              d={linePath}
              fill="none"
              stroke="var(--tone-warn)"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            <text x="6" y={vbH - 4} fill="var(--ink-muted)" fontSize="10" fontFamily="var(--font-mono)">
              Idag ({forecast.locationLabel} · {forecast.kwp} kWp)
            </text>
            {midnightX != null && (
              <text
                x={midnightX + 6}
                y={vbH - 4}
                fill="var(--ink-muted)"
                fontSize="10"
                fontFamily="var(--font-mono)"
              >
                Imorgon
              </text>
            )}
          </svg>
        </div>
      ) : (
        <div className="subtle-hint">
          <Sun size={13} />
          <span>{forecast.error || 'Hämtar solprognos från Open-Meteo...'}</span>
        </div>
      )}

      <div className="stat-row">
        <div className="stat-cell">
          <span>Sålt idag (Pulse)</span>
          <strong>{exportedTodayKwh != null ? formatKwh(exportedTodayKwh, 2) : '—'}</strong>
        </div>
        <div className="stat-cell">
          <span>Sålt denna månad</span>
          <strong>{formatKwh(monthProductionKwh, 1)}</strong>
        </div>
        {growattLocal?.energyTotalKwh != null ? (
          <div className="stat-cell">
            <span>Totalt producerat</span>
            <strong>{Math.round(growattLocal.energyTotalKwh).toLocaleString('sv-SE')} kWh</strong>
          </div>
        ) : (
          <div className="stat-cell">
            <span>Anläggning</span>
            <strong>
              {forecast.kwp.toFixed(1).replace('.', ',')} kWp · {forecast.tilt}°
            </strong>
          </div>
        )}
      </div>

      {!growattLocal?.connected && (
        <div className="subtle-hint">
          <span>
            Lokal Grott-proxy lyssnar på <code>192.168.1.100:5279</code> — peka Growatt ShineWiFi
            dit (via <code>server.growatt.com</code> → Datalogger → Set Server IP) för realtids-watt
            (W) även när huset konsumerar mer än solen ger. ShinePhone-appen fortsätter fungera
            precis som vanligt.
          </span>
        </div>
      )}
    </section>
  );
}
