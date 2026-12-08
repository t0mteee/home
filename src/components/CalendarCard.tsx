import { Droplets, Settings, Wind } from 'lucide-react';
import type {
  CalendarEvent,
  CalendarOverview,
  IntegrationStatus,
  SmhiWeatherDay,
  SmhiWeatherOverview,
  SmhiWeatherSlot,
} from '../../shared/types';
import { formatTimeHM } from '../utils/format';
import {
  WeatherSymbolIcon,
  compassDirection,
  formatShortTemp,
  formatSignedTemp,
} from './weatherUtils';

interface CalendarCardProps {
  calendar?: CalendarOverview;
  weather?: SmhiWeatherOverview;
  status: IntegrationStatus;
  onOpenSettings: () => void;
}

function formatDayHeading(ev: CalendarEvent): string {
  if (ev.isToday) return 'Idag';
  if (ev.isTomorrow) return 'Imorgon';
  const d = new Date(ev.startIso);
  return d
    .toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })
    .replace('.', '');
}

function formatCompactTime(ev: CalendarEvent): string {
  if (ev.allDay) return 'Heldag';
  return formatTimeHM(ev.startIso);
}

function formatFullTooltip(ev: CalendarEvent): string {
  const span = ev.allDay
    ? 'Heldag'
    : ev.endIso
      ? `${formatTimeHM(ev.startIso)}–${formatTimeHM(ev.endIso)}`
      : formatTimeHM(ev.startIso);
  return [span, ev.title, ev.location].filter(Boolean).join(' · ');
}

function UpcomingWeatherDay({
  day,
  slots,
}: {
  day: SmhiWeatherDay;
  slots: SmhiWeatherSlot[];
}) {
  return (
    <div className="cal-wx-day">
      <div className="cal-wx-day-head">
        <span className="cal-wx-day-label">
          <strong>{day.label}</strong>
          <span>{day.weekdayLabel}</span>
        </span>
        <span className="cal-wx-day-meta mono">
          {day.minTempC != null && day.maxTempC != null && (
            <span className="cal-wx-range" title="Min / Max under dygnet">
              <span className="wx-temp-low">{formatShortTemp(day.minTempC)}</span>
              <span className="wx-temp-sep">/</span>
              <span className="wx-temp-high">{formatShortTemp(day.maxTempC)}</span>
            </span>
          )}
          {day.totalPrecipMm > 0 && (
            <span className="cal-wx-precip" title="Total nederbörd under dygnet">
              <Droplets size={10} />
              {day.totalPrecipMm.toFixed(1).replace('.', ',')} mm
            </span>
          )}
        </span>
      </div>

      <div
        className="cal-wx-slots"
        style={{ '--slot-count': slots.length } as React.CSSProperties}
      >
        {slots.map((slot) => {
          const showPrecip =
            (slot.precipMm != null && slot.precipMm > 0) ||
            (slot.precipProbPct != null && slot.precipProbPct >= 30);
          return (
            <div
              key={`${day.date}-${slot.hour}`}
              className={`cal-wx-slot ${slot.isNext ? 'is-next' : ''}`}
              title={`${day.label} ${slot.label}: ${formatSignedTemp(slot.tempC)} · ${slot.symbolText}${
                slot.windMs != null
                  ? ` · Vind ${slot.windMs.toFixed(1).replace('.', ',')} m/s ${compassDirection(
                      slot.windDirDeg,
                    )}`
                  : ''
              }${
                slot.precipMm != null && slot.precipMm > 0
                  ? ` · ${slot.precipMm.toFixed(1).replace('.', ',')} mm`
                  : ''
              }`}
            >
              <span className="cal-wx-time mono">{slot.label}</span>
              <div className="cal-wx-main">
                <WeatherSymbolIcon code={slot.symbolCode} size={16} />
                <strong className="mono">{formatSignedTemp(slot.tempC)}</strong>
              </div>
              <div className="cal-wx-sub mono">
                {slot.windMs != null && (
                  <span>
                    <Wind size={10} />
                    {slot.windMs.toFixed(0)} m/s
                  </span>
                )}
                {showPrecip && (
                  <span className="is-rain">
                    <Droplets size={10} />
                    {slot.precipMm != null && slot.precipMm > 0
                      ? `${slot.precipMm.toFixed(1).replace('.', ',')}mm`
                      : `${slot.precipProbPct}%`}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CalendarCard({ calendar, weather, status, onOpenSettings }: CalendarCardProps) {
  const isLive = status.mode === 'live';
  const showSetup = isLive && !status.calendarConfigured;
  const events = calendar?.events ?? [];

  // Only include upcoming (non-past) SMHI forecast slots for today & tomorrow
  const upcomingWeatherDays: Array<{ day: SmhiWeatherDay; slots: SmhiWeatherSlot[] }> = [];
  if (weather?.connected) {
    for (const day of [weather.today, weather.tomorrow]) {
      if (!day) continue;
      const futureSlots = day.slots.filter((s) => !s.isPast && s.tempC != null);
      if (futureSlots.length > 0) {
        upcomingWeatherDays.push({ day, slots: futureSlots });
      }
    }
  }

  const groups: Array<{ key: string; label: string; isToday: boolean; items: CalendarEvent[] }> = [];
  for (const ev of events.slice(0, 18)) {
    const d = new Date(ev.startIso);
    const key = ev.isToday ? 'today' : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    let grp = groups.find((g) => g.key === key);
    if (!grp) {
      grp = { key, label: formatDayHeading(ev), isToday: ev.isToday, items: [] };
      groups.push(grp);
    }
    grp.items.push(ev);
  }

  return (
    <section className="panel calendar-panel-compact" aria-label="Väderprognos och kalender">
      {upcomingWeatherDays.length > 0 && (
        <div className="cal-weather-section" aria-label="Kommande SMHI-väderprognos">
          {upcomingWeatherDays.map(({ day, slots }) => (
            <UpcomingWeatherDay key={day.date} day={day} slots={slots} />
          ))}
        </div>
      )}

      {showSetup ? (
        <div className="appliances-connect-box">
          <div className="appliances-connect-copy">
            <strong>Koppla er Google Familjekalender (30 sek, ingen inloggning)</strong>
            <p>
              Google Kalender (webben) → Inställningar → familjekalender →{' '}
              <strong>Hemlig adress i iCal-format</strong> (<code>.ics</code>).
            </p>
          </div>
          <div className="appliances-connect-actions">
            <button type="button" className="icon-btn is-primary" onClick={onOpenSettings}>
              <Settings size={14} />
              Lägg in kalenderlänk
            </button>
          </div>
        </div>
      ) : (
        <>
          {calendar?.error && (
            <div className="inline-note warn">
              <span>{calendar.error}</span>
            </div>
          )}

          {groups.length === 0 ? (
            <div className="subtle-hint">Inga kommande händelser de närmaste 21 dagarna.</div>
          ) : (
            <div
              className={`calendar-agenda-grid ${
                upcomingWeatherDays.length > 0 ? 'has-weather-above' : ''
              }`}
            >
              {groups.map((grp) => (
                <div
                  key={grp.key}
                  className={`calendar-day-col ${grp.isToday ? 'is-today' : ''}`}
                >
                  <div className="calendar-day-head">
                    <span className={`calendar-day-badge ${grp.isToday ? 'is-today' : ''}`}>
                      {grp.label}
                    </span>
                  </div>
                  <div className="calendar-events-list">
                    {grp.items.map((ev) => (
                      <div
                        key={ev.id}
                        className={`calendar-event-inline ${ev.isOngoing ? 'is-ongoing' : ''}`}
                        title={formatFullTooltip(ev)}
                      >
                        <span className="calendar-event-time-inline mono">
                          {formatCompactTime(ev)}
                        </span>
                        <span className="calendar-event-title-inline">{ev.title}</span>
                        {ev.isOngoing && <em className="calendar-live-dot">Nu</em>}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
