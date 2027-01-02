import { t } from '../../lib/i18n';
import { useMemo } from 'react';
import type { CalendarDto, EventOccurrenceDto } from '@calvora/shared';
import { Repeat } from 'lucide-react';
import { useMonthDrag } from '../../hooks/useMonthDrag';
import type { EventTimes } from '../../lib/dnd';
import { useDisplayPreferences } from '../../lib/preferences';
import {
  formatShortDayLabel,
  formatTimeInTimezone,
  occursOnDay,
  parseDateKey,
  zonedDateTimeToUtcMs,
} from '../../lib/datetime';

const MAX_VISIBLE_PER_DAY = 3;

interface MonthGridViewProps {
  days: string[];
  anchorDateKey: string;
  todayDateKey: string;
  timezone: string;
  occurrences: EventOccurrenceDto[];
  calendarsById: Map<string, CalendarDto>;
  onSelectEvent: (occ: EventOccurrenceDto) => void;
  onChangeEventTime: (event: EventOccurrenceDto, times: EventTimes) => void;
  onSelectDay: (dateKey: string) => void;
  onCreateAtSlot: (startIso: string, endIso: string, isAllDay: boolean) => void;
}

export function MonthGridView({
  days,
  anchorDateKey,
  todayDateKey,
  timezone,
  occurrences,
  calendarsById,
  onSelectEvent,
  onChangeEventTime,
  onSelectDay,
  onCreateAtSlot,
}: MonthGridViewProps) {
  const { timeFormat } = useDisplayPreferences();
  const { dropDateKey, eventHandlers } = useMonthDrag(timezone, onChangeEventTime, onSelectEvent);
  const anchorMonth = parseDateKey(anchorDateKey).month;

  const cells = useMemo(() => {
    return days.map((dateKey) => {
      const parsed = parseDateKey(dateKey);
      const dayEvents = occurrences
        .filter((ev) => occursOnDay(ev, dateKey, timezone))
        .sort((a, b) => {
          if (a.isAllDay !== b.isAllDay) return a.isAllDay ? -1 : 1;
          return a.startUtcMs - b.startUtcMs;
        });
      return {
        dateKey,
        day: parsed.day,
        inMonth: parsed.month === anchorMonth,
        isToday: dateKey === todayDateKey,
        events: dayEvents,
      };
    });
  }, [days, anchorMonth, todayDateKey, timezone, occurrences]);

  const handleCellDoubleClick = (dateKey: string) => {
    const { year, month, day } = parseDateKey(dateKey);
    const startMs = zonedDateTimeToUtcMs(year, month, day, 9, 0, timezone);
    const endMs = startMs + 60 * 60_000;
    onCreateAtSlot(new Date(startMs).toISOString(), new Date(endMs).toISOString(), false);
  };

  return (
    <div className='flex-1 flex flex-col min-h-0 bg-white'>
      <div className='grid grid-cols-7 border-b border-slate-200 bg-slate-50/70 shrink-0'>
        {days.slice(0, 7).map((dateKey) => formatShortDayLabel(dateKey).weekday).map((label) => (
          <div
            key={label}
            className='py-2 px-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 text-center border-r border-slate-100 last:border-r-0'
          >
            {label}
          </div>
        ))}
      </div>

      <div className='flex-1 grid grid-cols-7 min-h-0'
        style={{ gridTemplateRows: `repeat(${cells.length / 7}, minmax(0, 1fr))` }}>
        {cells.map((cell) => {
          const visible = cell.events.slice(0, MAX_VISIBLE_PER_DAY);
          const overflow = cell.events.length - visible.length;
          const cellCls = cell.inMonth
            ? 'border-r border-b border-slate-100 p-0.5 sm:p-1.5 flex flex-col min-h-0 min-w-0 overflow-hidden transition-colors hover:bg-slate-50/60 bg-white'
            : 'border-r border-b border-slate-100 p-0.5 sm:p-1.5 flex flex-col min-h-0 min-w-0 overflow-hidden transition-colors hover:bg-slate-50/60 bg-slate-50/40';
          const dayBtnCls = cell.isToday
            ? 'w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-brand-600 text-white text-[11px] sm:text-xs font-semibold flex items-center justify-center'
            : cell.inMonth
              ? 'w-5 h-5 sm:w-6 sm:h-6 rounded-full text-slate-800 hover:bg-slate-200/70 text-[11px] sm:text-xs font-medium flex items-center justify-center'
              : 'w-5 h-5 sm:w-6 sm:h-6 rounded-full text-slate-400 hover:bg-slate-200/70 text-[11px] sm:text-xs font-medium flex items-center justify-center';

          return (
            <div
              key={cell.dateKey}
              onDoubleClick={() => handleCellDoubleClick(cell.dateKey)}
              data-month-date={cell.dateKey}
              className={cellCls + (dropDateKey === cell.dateKey ? ' ring-2 ring-inset ring-brand-500' : '')}
            >
              <div className='flex items-center justify-between mb-0.5 sm:mb-1'>
                <button
                  type='button'
                  onClick={() => onSelectDay(cell.dateKey)}
                  className={dayBtnCls}
                >
                  {cell.day}
                </button>
              </div>

              <div className='space-y-0.5 flex-1 min-h-0 overflow-hidden'>
                {visible.map((ev) => {
                  const cal = calendarsById.get(ev.calendarId);
                  const color = cal?.color ?? '#2563eb';
                  const pendingCls =
                    ev.syncStatus === 'pending_create' ||
                    ev.syncStatus === 'pending_update' ||
                    ev.syncStatus === 'pending_delete'
                      ? ' opacity-70'
                      : '';

                  const canMove = Boolean(
                    cal?.supportsVevent && !cal.readOnly && ev.etag && ev.syncStatus === 'synced' &&
                    ev.status !== 'CANCELLED' && ev.endUtcMs > ev.startUtcMs &&
                    (!ev.isRecurring || ev.recurrenceId),
                  );
                  const moveCls = canMove ? ' touch-none select-none' : '';
                  const moveHint = canMove ? ` · ${t('Drag to move')}` : '';

                  if (ev.isAllDay) {
                    return (
                      <button
                        key={ev.id}
                        type='button'
                        data-event-id={ev.id}
                        {...eventHandlers(ev, cell.dateKey, canMove)}
                        title={ev.summary + moveHint}
                        style={{ backgroundColor: color }}
                        className={
                          'w-full text-left text-[10px] sm:text-[11px] leading-tight font-medium text-white rounded px-1 sm:px-1.5 py-0.5 truncate block hover:brightness-95' +
                          pendingCls + moveCls
                        }
                      >
                        {ev.summary}
                      </button>
                    );
                  }

                  const startTime = formatTimeInTimezone(ev.startUtcMs, timezone, timeFormat);
                  return (
                    <button
                      key={ev.id}
                      type='button'
                      data-event-id={ev.id}
                      {...eventHandlers(ev, cell.dateKey, canMove)}
                      title={`${startTime} ${ev.summary}${moveHint}`}
                      className={
                        'w-full text-left text-[10px] sm:text-[11px] leading-tight rounded px-0.5 sm:px-1 py-px sm:py-0.5 flex items-center gap-0.5 sm:gap-1 min-w-0 hover:bg-slate-100' +
                        pendingCls + moveCls
                      }
                    >
                      <span
                        className='w-1.5 h-1.5 rounded-full shrink-0'
                        style={{ backgroundColor: color }}
                      />
                      <span className='hidden sm:inline text-[10px] text-slate-500 shrink-0'>
                        {startTime}
                      </span>
                      <span className='text-slate-800 font-medium truncate min-w-0'>
                        {ev.summary}
                      </span>
                      {ev.isRecurring && (
                        <Repeat className='hidden sm:block w-2.5 h-2.5 text-slate-400 shrink-0 ml-auto' />
                      )}
                    </button>
                  );
                })}

                {overflow > 0 && (
                  <button
                    type='button'
                    onClick={() => onSelectDay(cell.dateKey)}
                    className='w-full text-left text-[10px] leading-tight font-medium text-brand-600 hover:underline px-0.5 sm:px-1 truncate'
                  >
                    {t('+{count} more', { count: overflow })}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
