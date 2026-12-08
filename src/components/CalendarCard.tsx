import { Calendar, Settings } from 'lucide-react';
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

export function CalendarCard({ calendar, status, onOpenSettings }: CalendarCardProps) {
  const isLive = status.mode === 'live';
  const showSetup = isLive && !status.calendarConfigured;
  const events = calendar?.events ?? [];
  const todayCount = calendar?.todayCount ?? 0;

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
    <section className="panel calendar-panel-compact" aria-label="Familjekalender">
      <div className="panel-header">
        <span className="panel-title">
          <Calendar size={13} />
          {calendar?.calendarTitle || 'Familjekalender'}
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
            <div className="subtle-hint">Inga kommande händelser de närmaste 14 dagarna.</div>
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
