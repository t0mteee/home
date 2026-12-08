import { Calendar, Clock, MapPin, Settings } from 'lucide-react';
import type { CalendarEvent, CalendarOverview, IntegrationStatus } from '../../shared/types';
import { formatTimeHM } from '../utils/format';

interface CalendarCardProps {
  calendar?: CalendarOverview;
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

function formatEventTimeSpan(ev: CalendarEvent): string {
  if (ev.allDay) return 'Heldag';
  const start = formatTimeHM(ev.startIso);
  if (ev.endIso) {
    const end = formatTimeHM(ev.endIso);
    if (end !== start) return `${start}–${end}`;
  }
  return start;
}

export function CalendarCard({ calendar, status, onOpenSettings }: CalendarCardProps) {
  const isLive = status.mode === 'live';
  const showSetup = isLive && !status.calendarConfigured;
  const events = calendar?.events ?? [];
  const todayCount = calendar?.todayCount ?? 0;

  // Group events by local date day-key cleanly
  const groups: Array<{ key: string; label: string; isToday: boolean; items: CalendarEvent[] }> = [];
  for (const ev of events.slice(0, 10)) {
    const d = new Date(ev.startIso);
    const key = ev.isToday
      ? 'today'
      : `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    let grp = groups.find((g) => g.key === key);
    if (!grp) {
      grp = { key, label: formatDayHeading(ev), isToday: ev.isToday, items: [] };
      groups.push(grp);
    }
    grp.items.push(ev);
  }

  return (
    <section className="panel" aria-label="Familjekalender">
      <div className="panel-header">
        <span className="panel-title">
          <Calendar size={14} />
          {calendar?.calendarTitle || 'Familjekalender'} · Kommande 14 dagar
        </span>

        <div className="appliances-header-badges">
          {!showSetup && calendar?.connected && (
            <span className={`tone-tag ${todayCount > 0 ? 'good' : 'neutral'}`}>
              {todayCount > 0 ? `${todayCount} idag` : 'Lugnt idag'}
            </span>
          )}
          {showSetup && <span className="tone-tag neutral">Ej kopplad</span>}
        </div>
      </div>

      {showSetup ? (
        <div className="appliances-connect-box">
          <div className="appliances-connect-copy">
            <strong>Koppla er Google Familjekalender (30 sek, ingen inloggning)</strong>
            <p>
              Öppna Google Kalender på webben → Inställningar → välj er familjekalender → kopiera{' '}
              <strong>Hemlig adress i iCal-format</strong> (<code>.ics</code>) och klistra in i
              Inställningar.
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
            <div className="subtle-hint">
              Inga kommande händelser hittades i kalendern de närmaste 14 dagarna.
            </div>
          ) : (
            <div className="calendar-agenda-grid">
              {groups.map((grp) => (
                <div
                  key={grp.key}
                  className={`calendar-day-col ${grp.isToday ? 'is-today' : ''}`}
                >
                  <div className="calendar-day-head">
                    <span className={`calendar-day-badge ${grp.isToday ? 'is-today' : ''}`}>
                      {grp.label}
                    </span>
                    <span className="calendar-day-count">{grp.items.length}</span>
                  </div>
                  <div className="calendar-events-list">
                    {grp.items.map((ev) => (
                      <div
                        key={ev.id}
                        className={`calendar-event-item ${ev.isOngoing ? 'is-ongoing' : ''}`}
                      >
                        <div className="calendar-event-time mono">
                          <Clock size={11} />
                          <span>{formatEventTimeSpan(ev)}</span>
                          {ev.isOngoing && <em className="calendar-live-dot">Nu</em>}
                        </div>
                        <strong className="calendar-event-title">{ev.title}</strong>
                        {ev.location && (
                          <span className="calendar-event-loc">
                            <MapPin size={10} />
                            {ev.location}
                          </span>
                        )}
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
