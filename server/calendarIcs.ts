import type { CalendarEvent, CalendarOverview } from '../shared/types.js';

interface ParsedVEvent {
  uid: string;
  summary: string;
  location: string | null;
  status: string | null;
  startMs: number;
  endMs: number | null;
  allDay: boolean;
  rrule: string | null;
  exdates: Set<number>;
  hasRecurrenceId: boolean;
}

const CACHE_TTL_MS = 10 * 60_000;
let cached: { urlKey: string; fetchedAt: number; data: CalendarOverview } | null = null;

export function clearCalendarCache() {
  cached = null;
}

function unescapeIcsText(raw: string): string {
  return raw
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseIcsDate(
  val: string,
  params: string,
): { ms: number; allDay: boolean } | null {
  const clean = val.trim();
  const isDateOnly = /VALUE=DATE\b/i.test(params) || /^\d{8}$/.test(clean);

  if (isDateOnly) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(clean);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
    return { ms: d.getTime(), allDay: true };
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(clean);
  if (!m) return null;
  const [, y, mo, da, h, mi, s, z] = m;
  if (z === 'Z') {
    const ms = Date.UTC(
      Number(y),
      Number(mo) - 1,
      Number(da),
      Number(h),
      Number(mi),
      Number(s),
    );
    return { ms, allDay: false };
  }

  // Local / TZID wall-clock time (Sweden server runs Europe/Stockholm)
  const d = new Date(
    Number(y),
    Number(mo) - 1,
    Number(da),
    Number(h),
    Number(mi),
    Number(s),
  );
  return { ms: d.getTime(), allDay: false };
}

const DAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

function sameLocalDay(aMs: number, bDate: Date): boolean {
  const a = new Date(aMs);
  return (
    a.getFullYear() === bDate.getFullYear() &&
    a.getMonth() === bDate.getMonth() &&
    a.getDate() === bDate.getDate()
  );
}

function expandEventInstances(
  ev: ParsedVEvent,
  windowStartMs: number,
  windowEndMs: number,
): Array<{ startMs: number; endMs: number | null }> {
  const durationMs =
    ev.endMs != null && ev.endMs > ev.startMs
      ? ev.endMs - ev.startMs
      : ev.allDay
        ? 24 * 3600_000
        : 3600_000;

  if (!ev.rrule) {
    const effectiveEnd = ev.startMs + durationMs;
    if (effectiveEnd >= windowStartMs && ev.startMs <= windowEndMs) {
      return [{ startMs: ev.startMs, endMs: ev.endMs }];
    }
    return [];
  }

  const parts: Record<string, string> = {};
  for (const kv of ev.rrule.split(';')) {
    const [k, v] = kv.split('=');
    if (k && v) parts[k.toUpperCase()] = v.toUpperCase();
  }

  const freq = parts.FREQ;
  const interval = Math.max(1, Number(parts.INTERVAL) || 1);
  const countLimit = parts.COUNT ? Math.max(1, Number(parts.COUNT)) : 1000;
  let untilMs = windowEndMs;
  if (parts.UNTIL) {
    const parsedUntil = parseIcsDate(parts.UNTIL, '');
    if (parsedUntil) untilMs = Math.min(untilMs, parsedUntil.ms + 24 * 3600_000);
  }
  if (untilMs < windowStartMs) return [];

  const byDays = parts.BYDAY
    ? parts.BYDAY.split(',')
        .map((token) => DAY_MAP[token.slice(-2)])
        .filter((d): d is number => d !== undefined)
    : null;

  const out: Array<{ startMs: number; endMs: number | null }> = [];
  const startDate = new Date(ev.startMs);
  const startH = startDate.getHours();
  const startM = startDate.getMinutes();
  const startS = startDate.getSeconds();

  const isExcluded = (ms: number) => {
    if (ev.exdates.has(ms)) return true;
    const dKey = new Date(ms);
    for (const ex of ev.exdates) {
      if (sameLocalDay(ex, dKey) && Math.abs(ex - ms) < 12 * 3600_000) return true;
    }
    return false;
  };

  if (freq === 'DAILY') {
    const stepMs = interval * 24 * 3600_000;
    let idx = 0;
    if (ev.startMs < windowStartMs - durationMs) {
      idx = Math.floor((windowStartMs - durationMs - ev.startMs) / stepMs);
    }
    for (; idx < countLimit; idx++) {
      const curStart = ev.startMs + idx * stepMs;
      if (curStart > untilMs) break;
      if (curStart + durationMs >= windowStartMs && !isExcluded(curStart)) {
        out.push({ startMs: curStart, endMs: ev.endMs != null ? curStart + durationMs : null });
      }
      if (out.length >= 20) break;
    }
  } else if (freq === 'WEEKLY') {
    const targetDays = byDays && byDays.length > 0 ? byDays : [startDate.getDay()];
    // Walk day-by-day within the window + 1 day padding
    const walkStart = new Date(Math.max(ev.startMs, windowStartMs - durationMs));
    walkStart.setHours(startH, startM, startS, 0);
    const baseSunday = new Date(startDate);
    baseSunday.setHours(0, 0, 0, 0);
    baseSunday.setDate(baseSunday.getDate() - baseSunday.getDay());

    let seenCount = 0;
    for (let d = 0; d < 28; d++) {
      const cand = new Date(walkStart);
      cand.setDate(walkStart.getDate() + d);
      const candMs = cand.getTime();
      if (candMs < ev.startMs || candMs > untilMs) continue;
      if (!targetDays.includes(cand.getDay())) continue;

      const candSunday = new Date(cand);
      candSunday.setHours(0, 0, 0, 0);
      candSunday.setDate(candSunday.getDate() - candSunday.getDay());
      const weekDiff = Math.round((candSunday.getTime() - baseSunday.getTime()) / (7 * 24 * 3600_000));
      if (weekDiff < 0 || weekDiff % interval !== 0) continue;

      // Approximate count check when COUNT is specified
      if (parts.COUNT) {
        const approxOcc = Math.floor(weekDiff / interval) * targetDays.length + 1;
        if (approxOcc > countLimit) break;
      }

      if (candMs + durationMs >= windowStartMs && !isExcluded(candMs)) {
        out.push({ startMs: candMs, endMs: ev.endMs != null ? candMs + durationMs : null });
        seenCount++;
        if (seenCount >= 20) break;
      }
    }
  } else if (freq === 'MONTHLY' || freq === 'YEARLY') {
    const startYear = startDate.getFullYear();
    const startMonth = startDate.getMonth();
    const startDay = startDate.getDate();
    const winStartDate = new Date(windowStartMs);
    const totalMonthsStart = startYear * 12 + startMonth;
    const totalMonthsWin = winStartDate.getFullYear() * 12 + winStartDate.getMonth();
    const stepMonths = freq === 'YEARLY' ? 12 * interval : interval;

    let stepIdx = Math.max(0, Math.floor((totalMonthsWin - totalMonthsStart) / stepMonths) - 1);
    for (let guard = 0; guard < 12 && stepIdx < countLimit; guard++, stepIdx++) {
      const mTotal = totalMonthsStart + stepIdx * stepMonths;
      const y = Math.floor(mTotal / 12);
      const mo = mTotal % 12;
      const cand = new Date(y, mo, startDay, startH, startM, startS, 0);
      if (cand.getMonth() !== mo) continue; // skip invalid day like Feb 30
      const candMs = cand.getTime();
      if (candMs > untilMs) break;
      if (candMs >= ev.startMs && candMs + durationMs >= windowStartMs && !isExcluded(candMs)) {
        out.push({ startMs: candMs, endMs: ev.endMs != null ? candMs + durationMs : null });
      }
    }
  }

  return out;
}

function parseIcsFeed(
  rawText: string,
  fallbackName: string | null,
): { calendarTitle: string | null; events: ParsedVEvent[] } {
  // Unfold RFC 5545 folded lines
  const unfolded = rawText.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  let calendarTitle: string | null = fallbackName;
  const events: ParsedVEvent[] = [];
  let inEvent = false;
  let cur: Partial<ParsedVEvent> & { exdates?: Set<number> } = {};

  for (const line of lines) {
    if (!inEvent && line.startsWith('X-WR-CALNAME:')) {
      const name = unescapeIcsText(line.slice('X-WR-CALNAME:'.length));
      if (name && !fallbackName) calendarTitle = name;
      continue;
    }
    if (line === 'BEGIN:VEVENT') {
      inEvent = true;
      cur = { exdates: new Set<number>() };
      continue;
    }
    if (line === 'END:VEVENT') {
      inEvent = false;
      if (
        cur.summary &&
        cur.startMs != null &&
        cur.status?.toUpperCase() !== 'CANCELLED'
      ) {
        events.push({
          uid: cur.uid || `${cur.startMs}-${cur.summary}`,
          summary: cur.summary,
          location: cur.location ?? null,
          status: cur.status ?? null,
          startMs: cur.startMs,
          endMs: cur.endMs ?? null,
          allDay: Boolean(cur.allDay),
          rrule: cur.rrule ?? null,
          exdates: cur.exdates ?? new Set<number>(),
          hasRecurrenceId: Boolean(cur.hasRecurrenceId),
        });
      }
      cur = {};
      continue;
    }
    if (!inEvent) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const keyPart = line.slice(0, colonIdx);
    const val = line.slice(colonIdx + 1);
    const semiIdx = keyPart.indexOf(';');
    const prop = (semiIdx === -1 ? keyPart : keyPart.slice(0, semiIdx)).toUpperCase();
    const params = semiIdx === -1 ? '' : keyPart.slice(semiIdx + 1);

    if (prop === 'UID') {
      cur.uid = val.trim();
    } else if (prop === 'SUMMARY') {
      cur.summary = unescapeIcsText(val);
    } else if (prop === 'LOCATION') {
      cur.location = unescapeIcsText(val) || null;
    } else if (prop === 'STATUS') {
      cur.status = val.trim();
    } else if (prop === 'DTSTART') {
      const parsed = parseIcsDate(val, params);
      if (parsed) {
        cur.startMs = parsed.ms;
        cur.allDay = parsed.allDay;
      }
    } else if (prop === 'DTEND') {
      const parsed = parseIcsDate(val, params);
      if (parsed) cur.endMs = parsed.ms;
    } else if (prop === 'RRULE') {
      cur.rrule = val.trim();
    } else if (prop === 'RECURRENCE-ID') {
      cur.hasRecurrenceId = true;
    } else if (prop === 'EXDATE') {
      for (const token of val.split(',')) {
        const parsed = parseIcsDate(token, params);
        if (parsed) cur.exdates?.add(parsed.ms);
      }
    }
  }

  return { calendarTitle, events };
}

export async function fetchFamilyCalendar(
  rawUrlConfig: string,
  forceRefresh = false,
): Promise<CalendarOverview> {
  const entries = rawUrlConfig
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((entry) => {
      const pipe = entry.indexOf('|');
      if (pipe > 0 && entry.slice(pipe + 1).trim().startsWith('http')) {
        return { label: entry.slice(0, pipe).trim(), url: entry.slice(pipe + 1).trim() };
      }
      return { label: null as string | null, url: entry };
    })
    .filter((e) => /^https?:\/\//i.test(e.url));

  if (entries.length === 0) {
    return {
      configured: false,
      connected: false,
      events: [],
      todayCount: 0,
      lastUpdated: null,
    };
  }

  const urlKey = entries.map((e) => `${e.label ?? ''}|${e.url}`).join('\n');
  if (!forceRefresh && cached && cached.urlKey === urlKey && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const startOfTomorrow = new Date(startOfToday);
  startOfTomorrow.setDate(startOfToday.getDate() + 1);
  const windowEnd = new Date(startOfToday);
  windowEnd.setDate(startOfToday.getDate() + 21);

  const windowStartMs = now.getTime();
  const todayStartMs = startOfToday.getTime();
  const windowEndMs = windowEnd.getTime();

  const collected: CalendarEvent[] = [];
  let primaryTitle: string | null = null;
  let lastErr: string | undefined;
  let anySucceeded = false;

  for (const entry of entries) {
    try {
      const resp = await fetch(entry.url, {
        headers: { 'User-Agent': 'HomeEnergyDashboard/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) {
        throw new Error(`Kalender-URL svarade med HTTP ${resp.status}`);
      }
      const text = await resp.text();
      if (!text.includes('BEGIN:VCALENDAR')) {
        throw new Error('Länken returnerade inte en giltig iCal (.ics)-fil.');
      }
      anySucceeded = true;
      const parsed = parseIcsFeed(text, entry.label);
      if (!primaryTitle && parsed.calendarTitle) {
        primaryTitle = parsed.calendarTitle;
      }

      for (const ev of parsed.events) {
        // Keep all-day events for today even after midnight
        const queryStart = ev.allDay ? todayStartMs : windowStartMs;
        const instances = expandEventInstances(ev, queryStart, windowEndMs);
        for (const inst of instances) {
          // For all-day events, Google sets DTEND to midnight next day
          if (ev.allDay && inst.endMs != null && inst.endMs <= todayStartMs) continue;
          const isToday =
            sameLocalDay(inst.startMs, startOfToday) ||
            (inst.startMs < todayStartMs && (inst.endMs ?? inst.startMs) > todayStartMs);
          const isTomorrow = sameLocalDay(inst.startMs, startOfTomorrow);
          const isOngoing =
            !ev.allDay &&
            inst.startMs <= windowStartMs &&
            (inst.endMs ?? inst.startMs + 3600_000) > windowStartMs;

          collected.push({
            id: `${ev.uid}-${inst.startMs}`,
            title: ev.summary,
            startIso: new Date(inst.startMs).toISOString(),
            endIso: inst.endMs != null ? new Date(inst.endMs).toISOString() : null,
            allDay: ev.allDay,
            location: ev.location,
            calendarName: entry.label ?? parsed.calendarTitle,
            isToday,
            isTomorrow,
            isOngoing,
          });
        }
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : 'Kunde inte läsa familjekalendern.';
    }
  }

  // Deduplicate modified recurring instances + sort chronologically (all-day first within same day)
  const dedup = new Map<string, CalendarEvent>();
  for (const ev of collected) {
    const key = `${ev.title}|${ev.startIso}`;
    if (!dedup.has(key)) dedup.set(key, ev);
  }

  const events = Array.from(dedup.values())
    .sort((a, b) => Date.parse(a.startIso) - Date.parse(b.startIso))
    .slice(0, 24);

  const result: CalendarOverview = {
    configured: true,
    connected: anySucceeded,
    calendarTitle: primaryTitle || 'Familjekalender',
    events,
    todayCount: events.filter((e) => e.isToday).length,
    lastUpdated: anySucceeded ? new Date().toISOString() : null,
    error: anySucceeded ? undefined : lastErr,
  };

  cached = { urlKey, fetchedAt: Date.now(), data: result };
  return result;
}
