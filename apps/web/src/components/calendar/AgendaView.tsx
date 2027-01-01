import { useMemo } from 'react';
import type { CalendarDto, EventOccurrenceDto } from '@calvora/shared';
import { formatTimeInTimezone, getDayBoundsUtcMs, occursOnDay } from '../../lib/datetime';
import { getLocale, t } from '../../lib/i18n';
import { useDisplayPreferences } from '../../lib/preferences';

interface AgendaViewProps {
  days: string[];
  todayDateKey: string;
  timezone: string;
  occurrences: EventOccurrenceDto[];
  calendarsById: Map<string, CalendarDto>;
  onSelectEvent: (event: EventOccurrenceDto) => void;
}

export function AgendaView({ days, todayDateKey, timezone, occurrences, calendarsById, onSelectEvent }: AgendaViewProps) {
  const { timeFormat } = useDisplayPreferences();
  const groups = useMemo(() => days.map((dateKey) => ({
    dateKey,
    ...getDayBoundsUtcMs(dateKey, timezone),
    events: occurrences
      .filter((event) => occursOnDay(event, dateKey, timezone))
      .sort((a, b) => Number(b.isAllDay) - Number(a.isAllDay) || a.startUtcMs - b.startUtcMs),
  })).filter((group) => group.events.length > 0), [days, occurrences, timezone]);
  const heading = new Intl.DateTimeFormat(getLocale(), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

  if (groups.length === 0) {
    return <p className='p-8 text-center text-sm text-slate-500'>{t('No events in this period.')}</p>;
  }

  return (
    <div className='min-h-0 flex-1 overflow-y-auto pb-4'>
      {groups.map(({ dateKey, startMs, endMs, events }) => (
        <section key={dateKey}>
          <h2 className={'sticky top-0 border-b border-slate-100 bg-white px-4 py-2 text-sm font-semibold ' +
            (dateKey === todayDateKey ? 'text-brand-700' : 'text-slate-700')}>
            {dateKey === todayDateKey && `${t('Today')} · `}{heading.format(new Date(`${dateKey}T12:00:00Z`))}
          </h2>
          <ul>
            {events.map((event) => {
              const calendar = calendarsById.get(event.calendarId);
              // A dash marks the part of an event that lies outside this day.
              const start = event.startUtcMs < startMs ? '–' : formatTimeInTimezone(event.startUtcMs, timezone, timeFormat);
              const end = event.endUtcMs > endMs ? '–' : formatTimeInTimezone(event.endUtcMs, timezone, timeFormat);
              return (
                <li key={event.id}>
                  <button type='button' onClick={() => onSelectEvent(event)}
                    className='flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-slate-50'>
                    <span className='w-16 shrink-0 text-xs text-slate-600'>
                      {event.isAllDay ? t('All day') : <>{start}<br />{end}</>}
                    </span>
                    <span className='h-9 w-1 shrink-0 rounded-full' style={{ backgroundColor: calendar?.color ?? '#2563eb' }} />
                    <span className='min-w-0'>
                      <span className={'block break-words text-sm font-medium text-slate-900' +
                        (event.status === 'CANCELLED' ? ' line-through' : '')}>{event.summary}</span>
                      <span className='block truncate text-xs text-slate-500'>
                        {[event.location, calendar?.displayName].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
