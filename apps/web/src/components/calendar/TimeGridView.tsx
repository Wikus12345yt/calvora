import { t, useLanguage } from '../../lib/i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CalendarDto, EventOccurrenceDto } from '@calvora/shared';
import { CheckSquare, Repeat } from 'lucide-react';
import { useTimeGridDrag } from '../../hooks/useTimeGridDrag';
import { HOUR_HEIGHT, type ComputedTimeRange, type DraggedTodoPayload } from '../../lib/dnd';
import { useDisplayPreferences } from '../../lib/preferences';
import {
  formatHourLabel,
  formatShortDayLabel,
  formatTimeInTimezone,
  getDayBoundsUtcMs,
  getZonedParts,
  layoutDayEvents,
  occursOnDay,
  parseDateKey,
  zonedDateTimeToUtcMs,
} from '../../lib/datetime';

const HOURS = Array.from({ length: 24 }, (_, i) => i);

interface TimeGridViewProps {
  days: string[];
  todayDateKey: string;
  timezone: string;
  occurrences: EventOccurrenceDto[];
  calendarsById: Map<string, CalendarDto>;
  onSelectEvent: (occ: EventOccurrenceDto) => void;
  onChangeEventTime: (event: EventOccurrenceDto, range: ComputedTimeRange) => void;
  onDropTodo: (todo: DraggedTodoPayload, range: ComputedTimeRange) => void;
  onCreateAtSlot: (startIso: string, endIso: string, isAllDay: boolean) => void;
}

export function TimeGridView({
  days,
  todayDateKey,
  timezone,
  occurrences,
  calendarsById,
  onSelectEvent,
  onChangeEventTime,
  onDropTodo,
  onCreateAtSlot,
}: TimeGridViewProps) {
  const { timeFormat } = useDisplayPreferences();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { preview, eventHandlers, columnHandlers } = useTimeGridDrag(
    timezone, onChangeEventTime, onDropTodo, onSelectEvent,
  );

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 7.5 * HOUR_HEIGHT;
    }
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || days.length <= 1 || el.scrollWidth <= el.clientWidth) return;
    const col = el.querySelector<HTMLElement>(`[data-grid-date="${todayDateKey}"]`);
    el.scrollLeft = col ? Math.max(0, col.offsetLeft - 72) : 0;
  }, [days, todayDateKey]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const language = useLanguage();
  const dayColumns = useMemo(() => {
    return days.map((dateKey) => {
      const bounds = getDayBoundsUtcMs(dateKey, timezone);
      const dayAllDay = occurrences.filter(
        (ev) => ev.isAllDay && occursOnDay(ev, dateKey, timezone),
      );
      const dayTimed = occurrences.filter(
        (ev) => !ev.isAllDay && occursOnDay(ev, dateKey, timezone),
      );
      const positioned = layoutDayEvents(dayTimed, bounds.startMs, bounds.endMs, timezone);
      return {
        dateKey,
        label: formatShortDayLabel(dateKey),
        isToday: dateKey === todayDateKey,
        bounds,
        allDay: dayAllDay,
        positioned,
      };
    });
  }, [language, days, occurrences, timezone, todayDateKey]);

  const hasAnyAllDay = dayColumns.some((col) => col.allDay.length > 0);
  const nowParts = getZonedParts(nowMs, timezone);
  const nowMinutes = nowParts.hour * 60 + nowParts.minute;
  const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT;

  const handleSlotClick = (dateKey: string, hour: number) => {
    const { year, month, day } = parseDateKey(dateKey);
    const startMs = zonedDateTimeToUtcMs(year, month, day, hour, 0, timezone);
    const endMs = startMs + 60 * 60_000;
    onCreateAtSlot(new Date(startMs).toISOString(), new Date(endMs).toISOString(), false);
  };

  const handleAllDayClick = (dateKey: string) => {
    const bounds = getDayBoundsUtcMs(dateKey, timezone);
    onCreateAtSlot(
      new Date(bounds.startMs).toISOString(),
      new Date(bounds.endMs).toISOString(),
      true,
    );
  };

  const gridColsStyle = {
    gridTemplateColumns:
      days.length > 1
        ? '56px repeat(' + days.length + ', minmax(0, 1fr))'
        : '56px minmax(0, 1fr)',
  };

  return (
    <div className='flex-1 flex flex-col min-h-0 min-w-0 bg-white'>
      <div ref={scrollRef} data-time-grid className='flex-1 overflow-auto relative min-h-0 min-w-0'>
        <div className={days.length > 1 ? 'min-w-[840px] lg:min-w-[672px]' : 'w-full'}>
          <div className='sticky top-0 z-30 bg-white'>
            <div className='grid border-b border-slate-200 bg-white' style={gridColsStyle}>
              <div className='sticky left-0 z-40 bg-white border-r border-slate-200 px-1.5 py-2 flex items-end justify-end'>
                <span className='text-[10px] font-medium text-slate-400 uppercase'>{t('Time')}</span>
              </div>
              {dayColumns.map((col) => {
                const badgeCls = col.isToday
                  ? 'mt-0.5 w-7 h-7 rounded-full bg-brand-600 text-white text-sm font-semibold flex items-center justify-center'
                  : 'mt-0.5 w-7 h-7 rounded-full text-slate-800 text-sm font-semibold flex items-center justify-center';
                return (
                  <div
                    key={col.dateKey}
                    className='border-r border-slate-100 last:border-r-0 py-2 px-1 flex flex-col items-center'
                  >
                    <span
                      className={
                        col.isToday
                          ? 'text-[11px] font-semibold uppercase tracking-wide text-brand-600'
                          : 'text-[11px] font-medium uppercase tracking-wide text-slate-500'
                      }
                    >
                      {col.label.weekday}
                    </span>
                    <span className={badgeCls}>{col.label.day}</span>
                  </div>
                );
              })}
            </div>

            {hasAnyAllDay && (
              <div
                className='grid border-b border-slate-200 bg-slate-50/95'
                style={gridColsStyle}
              >
                <div className='sticky left-0 z-40 bg-slate-50 border-r border-slate-200 px-1.5 py-1.5 text-[10px] text-slate-400 text-right'>
                  {t('All-day')}
                </div>
                {dayColumns.map((col) => (
                  <div
                    key={col.dateKey}
                    data-day={col.dateKey}
                    onClick={() => handleAllDayClick(col.dateKey)}
                    className='border-r border-slate-100 last:border-r-0 p-1 space-y-1 min-h-[28px] cursor-pointer hover:bg-slate-100/50'
                  >
                    {col.allDay.map((ev) => {
                      const cal = calendarsById.get(ev.calendarId);
                      const color = cal?.color ?? '#2563eb';
                      return (
                        <button
                          key={ev.id}
                          type='button'
                          data-event-id={ev.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEvent(ev);
                          }}
                          className='w-full text-left text-[11px] font-medium text-white rounded px-1.5 py-0.5 truncate hover:brightness-95'
                          style={{ backgroundColor: color }}
                        >
                          {ev.summary}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className='grid relative' style={{ ...gridColsStyle, height: 24 * HOUR_HEIGHT }}>
            <div className='sticky left-0 z-20 border-r border-slate-200 bg-white select-none'>
              {HOURS.map((hour) => (
                <div
                  key={hour}
                  style={{ height: HOUR_HEIGHT }}
                  className='relative pr-2 text-right'
                >
                  {hour > 0 && (
                    <span className='text-[10px] font-medium text-slate-400 -top-2 relative'>
                      {formatHourLabel(hour, timeFormat)}
                    </span>
                  )}
                </div>
              ))}
            </div>

            {dayColumns.map((col) => (
              <div
                key={col.dateKey}
              data-grid-date={col.dateKey}
              {...columnHandlers(col.dateKey)}
              className={
                col.isToday
                  ? 'relative border-r border-slate-100 last:border-r-0 bg-brand-50/15'
                  : 'relative border-r border-slate-100 last:border-r-0'
              }
            >
              {HOURS.map((hour) => (
                <div
                  key={hour}
                  onClick={() => handleSlotClick(col.dateKey, hour)}
                  style={{ height: HOUR_HEIGHT }}
                  className='border-b border-slate-100 hover:bg-brand-50/30 cursor-pointer transition-colors'
                />
              ))}

              {col.isToday && (
                <div
                  className='absolute left-0 right-0 z-10 pointer-events-none flex items-center'
                  style={{ top: nowTopPx }}
                >
                  <div className='w-2 h-2 rounded-full bg-rose-500 -ml-1' />
                  <div className='flex-1 h-[2px] bg-rose-500' />
                </div>
              )}

              {preview?.dateKey === col.dateKey && (
                <div
                  role='status'
                  className='absolute inset-x-0.5 z-40 pointer-events-none rounded-md border-2 border-dashed border-brand-600 bg-brand-100/95 px-1 text-[11px] font-semibold text-brand-900 shadow-md'
                  style={{
                    top: preview.range.startMinutes * HOUR_HEIGHT / 60,
                    height: Math.max(22, (preview.range.endMinutes - preview.range.startMinutes) * HOUR_HEIGHT / 60),
                  }}
                >
                  {formatTimeInTimezone(preview.range.startUtcMs, timezone, timeFormat)}
                  {' – '}
                  {formatTimeInTimezone(preview.range.endUtcMs, timezone, timeFormat)}
                </div>
              )}

              {col.positioned.map((pos) => {
                const ev = pos.item;
                const cal = calendarsById.get(ev.calendarId);
                const color = cal?.color ?? '#2563eb';
                const topPx = (pos.startMin / 60) * HOUR_HEIGHT;
                const heightPx = Math.max(
                  22,
                  ((pos.endMin - pos.startMin) / 60) * HOUR_HEIGHT - 2,
                );
                const widthPct = 100 / pos.totalColumns;
                const leftPct = pos.column * widthPct;
                const isPending =
                  ev.syncStatus === 'pending_create' ||
                  ev.syncStatus === 'pending_update' ||
                  ev.syncStatus === 'pending_delete';
                const isConflict = ev.syncStatus === 'conflict';
                const canMove = Boolean(
                  cal?.supportsVevent && !cal.readOnly && ev.etag && ev.syncStatus === 'synced' &&
                  ev.status !== 'CANCELLED' && ev.startUtcMs >= col.bounds.startMs &&
                  ev.endUtcMs > ev.startUtcMs && (!ev.isRecurring || ev.recurrenceId),
                );
                const canResize = canMove && ev.endUtcMs <= col.bounds.endMs;
                const timeRange =
                  formatTimeInTimezone(ev.startUtcMs, timezone, timeFormat) +
                  ' - ' +
                  formatTimeInTimezone(ev.endUtcMs, timezone, timeFormat);

                return (
                  <button
                    key={ev.id}
                    type='button'
                    {...eventHandlers(ev, col.dateKey, pos.startMin, canMove)}
                    data-event-id={ev.id}
                    data-sync-status={ev.syncStatus}
                    title={`${ev.summary} · ${timeRange}${canMove ? ` · ${t('Drag to move')}` : ''}`}
                    style={{
                      top: topPx + 1,
                      height: heightPx,
                      left: 'calc(' + leftPct + '% + 2px)',
                      width: 'calc(' + widthPct + '% - 4px)',
                      backgroundColor: color + '1a',
                      borderLeftColor: isConflict ? '#d97706' : color,
                    }}
                    className={
                      'absolute z-10 text-left rounded-md border-l-[3px] px-1.5 py-0.5 overflow-hidden transition-shadow hover:shadow-md hover:z-20 ' +
                      (canMove ? 'touch-none select-none cursor-grab active:cursor-grabbing ' : '') +
                      (isPending ? 'opacity-75 ring-1 ring-inset ring-brand-300' : '')
                    }
                  >
                    <div className='flex items-center gap-1 min-w-0'>
                      {ev.linkedTodoUid && (
                        <CheckSquare className='w-3 h-3 shrink-0' style={{ color }} />
                      )}
                      <span className='text-[11px] font-semibold text-slate-900 truncate'>
                        {ev.summary}
                      </span>
                      {ev.isRecurring && (
                        <Repeat className='w-2.5 h-2.5 text-slate-500 shrink-0 ml-auto' />
                      )}
                    </div>
                    {heightPx >= 34 && (
                      <div className='text-[10px] text-slate-600 truncate'>
                        {timeRange}
                        {ev.location ? ' · ' + ev.location : ''}
                      </div>
                    )}
                    {canResize && (
                      <span
                        data-resize='end'
                        aria-hidden='true'
                        title={t('Drag to resize')}
                        className='absolute bottom-0 inset-x-0 h-2 flex items-end justify-center cursor-ns-resize touch-none'
                      >
                        <span className='w-6 h-0.5 mb-0.5 rounded-full bg-slate-500/60' />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
          </div>
        </div>
      </div>
    </div>
  );
}
