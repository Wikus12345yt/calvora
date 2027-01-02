import { useMemo } from 'react';
import type { CalendarDto, EventOccurrenceDto, TodoDto } from '@calvora/shared';
import { CalendarClock } from 'lucide-react';
import { formatTimeInTimezone, getDayBoundsUtcMs, occursOnDay } from '../../lib/datetime';
import { getLocale, t } from '../../lib/i18n';
import { useDisplayPreferences } from '../../lib/preferences';
import { agendaTasks, canScheduleTask, dueFields, isOverdue, priorityLabel } from '../../lib/tasks';

interface AgendaViewProps {
  days: string[];
  todayDateKey: string;
  timezone: string;
  occurrences: EventOccurrenceDto[];
  todos: TodoDto[];
  isUpdatingTodo: boolean;
  isScheduling: boolean;
  calendarsById: Map<string, CalendarDto>;
  onSelectEvent: (event: EventOccurrenceDto) => void;
  onToggleTodo: (todo: TodoDto) => void;
  onScheduleTodo: (todo: TodoDto) => void;
}

const HEADING = 'sticky top-0 border-b border-slate-100 bg-white px-4 py-2 text-sm font-semibold ';

export function AgendaView({
  days, todayDateKey, timezone, occurrences, todos, isUpdatingTodo, isScheduling, calendarsById,
  onSelectEvent, onToggleTodo, onScheduleTodo,
}: AgendaViewProps) {
  const { timeFormat } = useDisplayPreferences();
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const tasks = useMemo(
    () => agendaTasks(todos.filter((todo) => calendarsById.get(todo.calendarId)?.visible), days, timezone, now),
    [todos, calendarsById, days, timezone, now],
  );
  const groups = useMemo(() => days.map((dateKey) => ({
    dateKey,
    ...getDayBoundsUtcMs(dateKey, timezone),
    events: occurrences
      .filter((event) => occursOnDay(event, dateKey, timezone))
      .sort((a, b) => Number(b.isAllDay) - Number(a.isAllDay) || a.startUtcMs - b.startUtcMs),
    tasks: tasks.byDay.get(dateKey) ?? [],
  })).filter((group) => group.events.length + group.tasks.length > 0), [days, occurrences, tasks, timezone]);
  const heading = new Intl.DateTimeFormat(getLocale(), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

  if (groups.length + tasks.overdue.length === 0) {
    return <p className='p-8 text-center text-sm text-slate-500'>{t('No events or tasks in this period.')}</p>;
  }

  const taskRow = (todo: TodoDto, showDate: boolean) => {
    const calendar = calendarsById.get(todo.calendarId);
    const done = todo.status === 'COMPLETED';
    const time = todo.dueIsAllDay ? '' : formatTimeInTimezone(todo.dueAtUtc!, timezone, timeFormat);
    return (
      <li key={todo.objectId} className='flex min-h-14 items-center gap-1 px-4 py-1'>
        <span className='w-16 shrink-0 text-xs text-slate-600'>
          {showDate ? <>{dueFields(todo, timezone).date}<br />{time}</> : time || t('All day')}
        </span>
        <label className='flex h-11 w-11 shrink-0 items-center justify-center'>
          <input type='checkbox' aria-label={t('Completed: {task}', { task: todo.summary })} checked={done}
            disabled={!calendar || calendar.readOnly || isUpdatingTodo || todo.syncStatus.startsWith('pending_')}
            onChange={() => onToggleTodo(todo)} className='h-5 w-5 accent-brand-600' />
        </label>
        <span className='min-w-0 flex-1'>
          <span className={'block break-words text-sm font-medium ' +
            (done ? 'text-slate-500 line-through' : 'text-slate-900')}>{todo.summary}</span>
          <span className='block truncate text-xs text-slate-500'>
            {isOverdue(todo, timezone, now) && <span className='text-red-700'>{t('Overdue')} · </span>}
            {[t('Task'), todo.priority > 0 && `${t('Priority')}: ${t(priorityLabel(todo.priority))}`,
              calendar?.displayName, calendar?.readOnly && t('Read-only')].filter(Boolean).join(' · ')}
          </span>
        </span>
        {canScheduleTask(todo, calendar) && (
          <button type='button' disabled={isScheduling} onClick={() => onScheduleTodo(todo)}
            aria-label={t('Schedule {task}', { task: todo.summary })} title={t('Schedule on calendar (time-block)')}
            className='flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-brand-700 hover:bg-brand-50 disabled:opacity-50'>
            <CalendarClock aria-hidden='true' className='h-5 w-5' />
          </button>
        )}
      </li>
    );
  };

  return (
    <div className='min-h-0 flex-1 overflow-y-auto pb-4'>
      {tasks.overdue.length > 0 && (
        <section>
          <h2 className={HEADING + 'text-red-700'}>{t('Overdue')}</h2>
          <ul>{tasks.overdue.map((todo) => taskRow(todo, true))}</ul>
        </section>
      )}
      {groups.map(({ dateKey, startMs, endMs, events, tasks: dayTasks }) => (
        <section key={dateKey} data-day={dateKey}>
          <h2 className={HEADING + (dateKey === todayDateKey ? 'text-brand-700' : 'text-slate-700')}>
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
                  <button type='button' data-event-id={event.id} onClick={() => onSelectEvent(event)}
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
            {dayTasks.map((todo) => taskRow(todo, false))}
          </ul>
        </section>
      ))}
    </div>
  );
}
