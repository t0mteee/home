import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  Sun,
  Wind,
} from 'lucide-react';
import type { SmhiWeatherDay, SmhiWeatherOverview, SmhiWeatherSlot } from '../../shared/types';

interface WeatherCardProps {
  weather?: SmhiWeatherOverview;
}

function compassDirection(deg: number | null): string {
  if (deg == null || !Number.isFinite(deg)) return '';
  const dirs = ['N', 'NO', 'O', 'SO', 'S', 'SV', 'V', 'NV'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function formatSignedTemp(tempC: number | null): string {
  if (tempC == null || !Number.isFinite(tempC)) return '—';
  const rounded = Number(tempC.toFixed(1));
  const absStr = Math.abs(rounded).toFixed(1).replace('.', ',');
  if (rounded < 0) return `−${absStr}°`;
  return `${absStr}°`;
}

function formatShortTemp(tempC: number | null): string {
  if (tempC == null || !Number.isFinite(tempC)) return '—';
  const rounded = Math.round(tempC);
  if (rounded < 0) return `−${Math.abs(rounded)}°`;
  return `${rounded}°`;
}

function WeatherSymbolIcon({
  code,
  size = 18,
}: {
  code: number | null;
  size?: number;
}) {
  if (code == null) {
    return <Cloud size={size} className="wx-icon is-cloud" />;
  }
  if (code === 1 || code === 2) {
    return <Sun size={size} className="wx-icon is-sun" />;
  }
  if (code === 3 || code === 4) {
    return <CloudSun size={size} className="wx-icon is-partly" />;
  }
  if (code === 5 || code === 6) {
    return <Cloud size={size} className="wx-icon is-cloud" />;
  }
  if (code === 7) {
    return <CloudFog size={size} className="wx-icon is-cloud" />;
  }
  if (code === 11 || code === 21) {
    return <CloudLightning size={size} className="wx-icon is-storm" />;
  }
  if ((code >= 12 && code <= 17) || (code >= 22 && code <= 27)) {
    return <CloudSnow size={size} className="wx-icon is-snow" />;
  }
  return <CloudRain size={size} className="wx-icon is-rain" />;
}

function shortConditionLabel(text: string): string {
  return text
    .replace(/^Växlande molnighet$/i, 'Växlande')
    .replace(/^Lätt snöblandat regn$/i, 'Lätt snöbland.')
    .replace(/^Kraftigt snöblandat regn$/i, 'Snöblandat')
    .replace(/^Snöblandad skur$/i, 'Snöbl. skur')
    .replace(/^Lätt snöblandad skur$/i, 'Snöbl. skur')
    .replace(/^Kraftig snöblandad skur$/i, 'Snöbl. skur');
}

function WeatherSlotCell({ slot }: { slot: SmhiWeatherSlot }) {
  const hasData = slot.tempC != null;
  const showPrecip =
    hasData &&
    ((slot.precipMm != null && slot.precipMm > 0) ||
      (slot.precipProbPct != null && slot.precipProbPct >= 25));

  return (
    <div
      className={`wx-slot ${slot.isPast ? 'is-past' : ''} ${slot.isNext ? 'is-next' : ''} ${
        !hasData ? 'is-empty' : ''
      }`}
      title={
        hasData
          ? `${slot.label}: ${formatSignedTemp(slot.tempC)} · ${slot.symbolText}${
              slot.windMs != null
                ? ` · Vind ${slot.windMs.toFixed(1).replace('.', ',')} m/s${
                    slot.gustMs != null ? ` (byar ${slot.gustMs.toFixed(0)} m/s)` : ''
                  } ${compassDirection(slot.windDirDeg)}`
                : ''
            }`
          : `${slot.label}: Passerad tidpunkt`
      }
    >
      <div className="wx-slot-time">
        <span className="mono">{slot.label}</span>
        {slot.isNext && <span className="wx-next-dot" aria-label="Nästa prognos" />}
      </div>

      {hasData ? (
        <>
          <div className="wx-slot-main">
            <WeatherSymbolIcon code={slot.symbolCode} size={20} />
            <strong className="wx-slot-temp mono">{formatSignedTemp(slot.tempC)}</strong>
          </div>
          <span className="wx-slot-desc">{shortConditionLabel(slot.symbolText)}</span>
          <div className="wx-slot-meta mono">
            {slot.windMs != null && (
              <span className="wx-meta-chip">
                <Wind size={11} />
                {slot.windMs.toFixed(0)} m/s
              </span>
            )}
            {showPrecip && (
              <span className="wx-meta-chip is-rain">
                <Droplets size={11} />
                {slot.precipMm != null && slot.precipMm > 0
                  ? `${slot.precipMm.toFixed(1).replace('.', ',')} mm`
                  : `${slot.precipProbPct}%`}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="wx-slot-passed">Passerad</div>
      )}
    </div>
  );
}

function WeatherDayBlock({ day }: { day: SmhiWeatherDay }) {
  return (
    <div className="wx-day-card">
      <div className="wx-day-header">
        <div className="wx-day-title">
          <WeatherSymbolIcon code={day.symbolCode} size={18} />
          <div>
            <strong>{day.label}</strong>
            <span className="wx-day-date">{day.weekdayLabel}</span>
          </div>
        </div>

        <div className="wx-day-summary mono">
          {day.minTempC != null && day.maxTempC != null && (
            <span className="wx-day-range" title="Min / Max temperatur under dygnet">
              <span className="wx-temp-low">{formatShortTemp(day.minTempC)}</span>
              <span className="wx-temp-sep">/</span>
              <span className="wx-temp-high">{formatShortTemp(day.maxTempC)}</span>
            </span>
          )}
          {day.totalPrecipMm > 0 && (
            <span className="wx-day-precip" title="Beräknad total nederbörd under dygnet">
              <Droplets size={11} />
              {day.totalPrecipMm.toFixed(1).replace('.', ',')} mm
            </span>
          )}
        </div>
      </div>

      <div className="wx-slots-row">
        {day.slots.map((slot) => (
          <WeatherSlotCell key={`${day.date}-${slot.hour}`} slot={slot} />
        ))}
      </div>
    </div>
  );
}

export function WeatherCard({ weather }: WeatherCardProps) {
  const current = weather?.current ?? null;
  const windDir = compassDirection(current?.windDirDeg ?? null);

  return (
    <section className="panel wx-panel" aria-label="SMHI väderprognos">
      <div className="panel-header wx-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">
            SMHI · {weather?.locationLabel || 'Fjärås'}
          </span>
          <h2 className="panel-heading">Väder idag &amp; imorgon</h2>
        </div>

        {weather?.connected && current ? (
          <div className="wx-now-badge" title={`Just nu: ${current.symbolText}`}>
            <WeatherSymbolIcon code={current.symbolCode} size={18} />
            <div className="wx-now-text">
              <strong className="mono">{formatSignedTemp(current.tempC)}</strong>
              <span className="wx-now-sub">
                {shortConditionLabel(current.symbolText)}
                {current.windMs != null
                  ? ` · ${current.windMs.toFixed(1).replace('.', ',')} m/s${windDir ? ` ${windDir}` : ''}`
                  : ''}
              </span>
            </div>
          </div>
        ) : (
          <span className="tone-tag neutral">Ej ansluten</span>
        )}
      </div>

      {!weather || !weather.connected || (!weather.today && !weather.tomorrow) ? (
        <div className="wx-empty-state">
          <Cloud size={18} />
          <span>{weather?.error || 'Hämtar punktprognos från SMHI…'}</span>
        </div>
      ) : (
        <div className="wx-days-grid">
          {weather.today && <WeatherDayBlock day={weather.today} />}
          {weather.tomorrow && <WeatherDayBlock day={weather.tomorrow} />}
        </div>
      )}
    </section>
  );
}
