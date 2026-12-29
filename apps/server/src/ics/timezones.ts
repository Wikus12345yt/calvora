import ICAL from 'ical.js';

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function isValidIanaTimezone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export interface WallClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function getWallClockInTimezone(utcMs: number, timeZone: string): WallClockParts {
  const tz = isValidIanaTimezone(timeZone) ? timeZone : 'UTC';
  const parts = getZonedFormatter(tz).formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  return {
    year: map['year'] ?? 1970,
    month: map['month'] ?? 1,
    day: map['day'] ?? 1,
    hour: map['hour'] === 24 ? 0 : (map['hour'] ?? 0),
    minute: map['minute'] ?? 0,
    second: map['second'] ?? 0,
  };
}

export function getTimezoneOffsetMs(utcMs: number, timeZone: string): number {
  const wc = getWallClockInTimezone(utcMs, timeZone);
  const asUtc = Date.UTC(wc.year, wc.month - 1, wc.day, wc.hour, wc.minute, wc.second);
  const flooredUtc = Math.floor(utcMs / 1000) * 1000;
  return asUtc - flooredUtc;
}

export function zonedWallClockToUtcMs(parts: WallClockParts, timeZone: string): number {
  const tz = isValidIanaTimezone(timeZone) ? timeZone : 'UTC';
  const guessUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  if (tz === 'UTC') return guessUtc;

  const offset1 = getTimezoneOffsetMs(guessUtc, tz);
  const candidate1 = guessUtc - offset1;
  const offset2 = getTimezoneOffsetMs(candidate1, tz);
  return guessUtc - offset2;
}

export function registerVTimezones(vcalendar: ICAL.Component): Set<string> {
  const registered = new Set<string>();
  const vtimezones = vcalendar.getAllSubcomponents('vtimezone');
  for (const vtz of vtimezones) {
    const tzid = vtz.getFirstPropertyValue('tzid');
    if (typeof tzid === 'string' && tzid.length > 0) {
      registered.add(tzid);
      if (!ICAL.TimezoneService.has(tzid)) {
        try {
          ICAL.TimezoneService.register(new ICAL.Timezone(vtz), tzid);
        } catch {
          // Fallback to Intl IANA offset calculation
        }
      }
    }
  }
  return registered;
}

export function extractPropTimezone(prop: ICAL.Property | null): string | null {
  if (!prop) return null;
  const tzid = prop.getParameter('tzid');
  if (typeof tzid === 'string' && tzid.trim().length > 0) {
    return tzid.trim();
  }
  const val = prop.getFirstValue();
  if (val instanceof ICAL.Time && val.zone) {
    const tz = val.zone.tzid;
    if (tz && tz !== 'floating') {
      return tz === 'Z' ? 'UTC' : tz;
    }
  }
  return null;
}

export function icalTimeToUtcMs(
  time: ICAL.Time,
  explicitTzid?: string | null,
  fallbackTz = 'UTC',
): number {
  if (time.isDate) {
    return Date.UTC(time.year, time.month - 1, time.day, 0, 0, 0, 0);
  }

  const rawTzid = explicitTzid ?? time.zone?.tzid ?? null;
  if (rawTzid === 'Z' || rawTzid === 'UTC' || rawTzid === 'Etc/UTC') {
    return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  }

  if (rawTzid && isValidIanaTimezone(rawTzid)) {
    return zonedWallClockToUtcMs(
      {
        year: time.year,
        month: time.month,
        day: time.day,
        hour: time.hour,
        minute: time.minute,
        second: time.second,
      },
      rawTzid,
    );
  }

  if (rawTzid && ICAL.TimezoneService.has(rawTzid)) {
    const zone = ICAL.TimezoneService.get(rawTzid);
    if (zone) {
      const cloned = time.clone();
      cloned.zone = zone;
      return cloned.toJSDate().getTime();
    }
  }

  if (isValidIanaTimezone(fallbackTz) && fallbackTz !== 'UTC') {
    return zonedWallClockToUtcMs(
      {
        year: time.year,
        month: time.month,
        day: time.day,
        hour: time.hour,
        minute: time.minute,
        second: time.second,
      },
      fallbackTz,
    );
  }

  return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatUtcMsInTimezone(
  utcMs: number,
  timeZone: string,
  isAllDay: boolean,
): string {
  if (isAllDay) {
    const d = new Date(utcMs);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }

  const tz = isValidIanaTimezone(timeZone) ? timeZone : 'UTC';
  if (tz === 'UTC') {
    return new Date(utcMs).toISOString();
  }

  const wc = getWallClockInTimezone(utcMs, tz);
  const offsetMs = getTimezoneOffsetMs(utcMs, tz);
  const sign = offsetMs >= 0 ? '+' : '-';
  const absMin = Math.round(Math.abs(offsetMs) / 60_000);
  const offH = pad2(Math.floor(absMin / 60));
  const offM = pad2(absMin % 60);

  return `${wc.year}-${pad2(wc.month)}-${pad2(wc.day)}T${pad2(wc.hour)}:${pad2(wc.minute)}:${pad2(wc.second)}${sign}${offH}:${offM}`;
}

export function parseIsoToUtcMs(iso: string, fallbackTimezone = 'UTC'): number {
  const dateOnlyMatch = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    return Date.UTC(
      Number(dateOnlyMatch[1]),
      Number(dateOnlyMatch[2]) - 1,
      Number(dateOnlyMatch[3]),
    );
  }

  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso)) {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) throw new Error(`Invalid ISO timestamp: ${iso}`);
    return ms;
  }

  const localMatch = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (localMatch) {
    return zonedWallClockToUtcMs(
      {
        year: Number(localMatch[1]),
        month: Number(localMatch[2]),
        day: Number(localMatch[3]),
        hour: Number(localMatch[4]),
        minute: Number(localMatch[5]),
        second: Number(localMatch[6] ?? '0'),
      },
      fallbackTimezone,
    );
  }

  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new Error(`Invalid ISO timestamp: ${iso}`);
  return ms;
}

export function setIcalDateProperty(
  component: ICAL.Component,
  propName: string,
  utcMs: number,
  options: { isAllDay: boolean; timezone?: string | null },
): void {
  component.removeAllProperties(propName);
  const prop = new ICAL.Property(propName);

  if (options.isAllDay) {
    const d = new Date(utcMs);
    const time = ICAL.Time.fromData({
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      isDate: true,
    });
    prop.setParameter('value', 'DATE');
    prop.setValue(time);
    component.addProperty(prop);
    return;
  }

  const tz =
    options.timezone && options.timezone !== 'UTC' && isValidIanaTimezone(options.timezone)
      ? options.timezone
      : null;

  if (tz) {
    const wc = getWallClockInTimezone(utcMs, tz);
    const time = ICAL.Time.fromData({
      year: wc.year,
      month: wc.month,
      day: wc.day,
      hour: wc.hour,
      minute: wc.minute,
      second: wc.second,
      isDate: false,
    });
    prop.setParameter('tzid', tz);
    prop.setValue(time);
    component.addProperty(prop);
    return;
  }

  const d = new Date(utcMs);
  const time = ICAL.Time.fromJSDate(d, true);
  prop.setValue(time);
  component.addProperty(prop);
}

export function createUtcNowIcalTime(nowMs = Date.now()): ICAL.Time {
  return ICAL.Time.fromJSDate(new Date(nowMs), true);
}

export function formatRecurrenceKey(utcMs: number, isAllDay: boolean): string {
  if (isAllDay) {
    const d = new Date(utcMs);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  }
  return new Date(utcMs).toISOString();
}
