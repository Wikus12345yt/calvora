import { t } from '../../lib/i18n';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type {
  CalendarDto,
  CreateTodoRequest,
  TodoDto,
  UpdateTodoRequest,
} from '@calvora/shared';
import {
  CalendarClock,
  Check,
  Clock,
  Edit3,
  GripVertical,
  Loader2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { formatDateKey, formatTimeInTimezone, getZonedParts, pad2, parseDateKey, zonedDateTimeToUtcMs } from '../../lib/datetime';
import { useDisplayPreferences } from '../../lib/preferences';
import { serializeDraggedTodo, setActiveDraggedTodo, TODO_DRAG_MIME } from '../../lib/dnd';

interface TodoSidebarProps {
  focusObjectId: string | null;
  onFocusHandled: () => void;
  todos: TodoDto[];
  calendars: CalendarDto[];
  timezone: string;
  isLoading: boolean;
  isCreating: boolean;
  hasTimeGrid: boolean;
  onCreateTodo: (payload: CreateTodoRequest, onSuccess: () => void) => void;
  onUpdateTodo: (uid: string, payload: UpdateTodoRequest, onSuccess?: () => void) => void;
  onDeleteTodo: (params: { uid: string; calendarId: string; etag: string | null }) => void;
  onQuickTimeBlock: (todo: TodoDto) => void;
}

type FilterTab = 'open' | 'completed' | 'all';

const TAB_LABELS = { open: 'Open', completed: 'Completed', all: 'All' } as const;
const EMPTY_LABELS = { open: 'No open tasks.', completed: 'No completed tasks.', all: 'No tasks.' } as const;

function dueFields(todo: TodoDto, timezone: string) {
  if (todo.dueAtUtc === null) return { date: '', time: '' };
  // All-day deadlines are UTC midnights and must not shift with the display timezone.
  const p = getZonedParts(todo.dueAtUtc, todo.dueIsAllDay ? 'UTC' : timezone);
  return {
    date: formatDateKey(p.year, p.month, p.day),
    time: todo.dueIsAllDay ? '' : `${pad2(p.hour)}:${pad2(p.minute)}`,
  };
}

function changedDue(date: string, time: string, todo: TodoDto, timezone: string): Pick<UpdateTodoRequest, 'due' | 'dueIsAllDay'> {
  const original = dueFields(todo, timezone);
  if (date === original.date && (!date || time === original.time)) return {};
  if (!date) return { due: null };
  if (!time) return { due: `${date}T00:00:00.000Z`, dueIsAllDay: true };
  const { year, month, day } = parseDateKey(date);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  const second = time === original.time && todo.dueAtUtc !== null ? getZonedParts(todo.dueAtUtc, timezone).second : 0;
  return {
    due: new Date(zonedDateTimeToUtcMs(year, month, day, hour, minute, timezone, second)).toISOString(),
    dueIsAllDay: false,
  };
}

export function TodoSidebar({
  focusObjectId,
  onFocusHandled,
  todos,
  calendars,
  timezone,
  isLoading,
  isCreating,
  hasTimeGrid,
  onCreateTodo,
  onUpdateTodo,
  onDeleteTodo,
  onQuickTimeBlock,
}: TodoSidebarProps) {
  const todoCalendars = useMemo(
    () => calendars.filter((c) => c.supportsVtodo && !c.readOnly),
    [calendars],
  );
  const calendarsById = useMemo(
    () => new Map(calendars.map((c) => [c.id, c])),
    [calendars],
  );

  const focusedRow = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<FilterTab>('open');
  const [newSummary, setNewSummary] = useState('');
  const [selectedCalId, setSelectedCalId] = useState('');
  const [newEstimate, setNewEstimate] = useState(30);
  const [editingTodo, setEditingTodo] = useState<TodoDto | null>(null);
  const [editSummary, setEditSummary] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueTime, setEditDueTime] = useState('');
  const { timeFormat } = useDisplayPreferences();
  const [editEstimate, setEditEstimate] = useState(30);

  const activeCalendarId = (todoCalendars.find((c) => c.id === selectedCalId) ?? todoCalendars[0])?.id ?? '';

  const filteredTodos = useMemo(() => {
    return todos
      .filter((t) => {
        if (filter === 'open') return t.status !== 'COMPLETED' && t.status !== 'CANCELLED';
        if (filter === 'completed') return t.status === 'COMPLETED';
        return true;
      })
      .sort((a, b) => {
        const aDone = a.status === 'COMPLETED' ? 1 : 0;
        const bDone = b.status === 'COMPLETED' ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        if (a.dueAtUtc && b.dueAtUtc) return a.dueAtUtc - b.dueAtUtc;
        if (a.dueAtUtc) return -1;
        if (b.dueAtUtc) return 1;
        return a.summary.localeCompare(b.summary);
      });
  }, [todos, filter]);

  useEffect(() => {
    if (!focusObjectId || isLoading) return;
    if (!focusedRow.current && filter !== 'all') {
      setFilter('all');
      return;
    }
    // The mobile dialog must be open before focus can move into it.
    const frame = requestAnimationFrame(() => {
      focusedRow.current?.focus({ preventScroll: true });
      focusedRow.current?.scrollIntoView({ block: 'nearest' });
      onFocusHandled();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusObjectId, filter, isLoading, onFocusHandled]);

  const openCount = useMemo(
    () => todos.filter((t) => t.status !== 'COMPLETED' && t.status !== 'CANCELLED').length,
    [todos],
  );

  const handleAdd = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newSummary.trim();
    if (isCreating || !trimmed || !activeCalendarId) return;
    onCreateTodo({
      calendarId: activeCalendarId,
      summary: trimmed,
      status: 'NEEDS-ACTION',
      priority: 0,
      estimatedMinutes: newEstimate,
    }, () => setNewSummary(current => current === newSummary ? '' : current));
  };

  const handleToggleDone = (todo: TodoDto) => {
    const nextDone = todo.status !== 'COMPLETED';
    onUpdateTodo(todo.uid, {
      calendarId: todo.calendarId,
      etag: todo.etag,
      status: nextDone ? 'COMPLETED' : 'NEEDS-ACTION',
      percentComplete: nextDone ? 100 : 0,
    });
  };

  const startEditing = (todo: TodoDto) => {
    setEditingTodo(todo);
    setEditSummary(todo.summary);
    setEditDescription(todo.description ?? '');
    const due = dueFields(todo, timezone);
    setEditDueDate(due.date);
    setEditDueTime(due.time);
    setEditEstimate(todo.estimatedMinutes || 30);
  };

  const saveEdit = (todo: TodoDto) => {
    const trimmed = editSummary.trim();
    if (!trimmed) return;
    onUpdateTodo(todo.uid, {
      calendarId: todo.calendarId,
      etag: todo.etag,
      summary: editSummary === todo.summary ? undefined : trimmed,
      description: editDescription === (todo.description ?? '') ? undefined : editDescription.trim() || null,
      ...changedDue(editDueDate, editDueTime, todo, timezone),
      estimatedMinutes: editEstimate === todo.estimatedMinutes ? undefined : Math.max(5, Math.min(1440, editEstimate)),
    }, () => setEditingTodo(current => current === todo ? null : current));
  };

  return (
    <aside aria-label={t('Task list')} className='w-full xl:w-80 border-l border-slate-200 bg-slate-50/70 flex flex-col flex-1 xl:flex-none min-h-0'>
      <div className='px-4 py-3 border-b border-slate-200 bg-white flex items-center justify-between'>
        <div>
          <h2 className='text-sm font-semibold text-slate-900'>{t('Tasks (VTODO)')}</h2>
          <p className='text-[11px] text-slate-500'>{t('{count} open', { count: openCount })}</p>
        </div>
        <div className='inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]'>
          {(['open', 'completed', 'all'] as const).map((tab) => (
            <button
              key={tab}
              type='button'
              onClick={() => setFilter(tab)}
              className={
                filter === tab
                  ? 'px-2 py-0.5 rounded-md bg-white text-slate-900 font-medium shadow-sm capitalize'
                  : 'px-2 py-0.5 rounded-md text-slate-500 hover:text-slate-800 capitalize'
              }
            >
              {t(TAB_LABELS[tab])}
            </button>
          ))}
        </div>
      </div>

      {todoCalendars.length > 0 ? (
        <form onSubmit={handleAdd} className='p-3 border-b border-slate-200 bg-white space-y-2'>
          <div className='flex gap-1.5'>
            <input
              type='text'
              value={newSummary}
              onChange={(e) => setNewSummary(e.target.value)}
              placeholder={t('Add a task...')}
              className='flex-1 min-w-0 px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
            />
            <button
              type='submit'
              disabled={isCreating || !newSummary.trim()}
              aria-label={t('Add task')}
              className='px-2.5 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center'
            >
              {isCreating ? (
                <Loader2 className='w-3.5 h-3.5 animate-spin' />
              ) : (
                <Plus className='w-4 h-4' />
              )}
            </button>
          </div>
          <div className='flex items-center gap-2 text-xs'>
            {todoCalendars.length > 1 && (
              <select
                aria-label={t('Task calendar')}
                value={activeCalendarId}
                onChange={(e) => setSelectedCalId(e.target.value)}
                className='flex-1 min-w-0 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-[11px] text-slate-700'
              >
                {todoCalendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.displayName}
                  </option>
                ))}
              </select>
            )}
            <label className='inline-flex items-center gap-1 text-[11px] text-slate-500 ml-auto'>
              <Clock className='w-3 h-3' />
              <select
                value={newEstimate}
                onChange={(e) => setNewEstimate(Number(e.target.value))}
                className='px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-[11px] text-slate-700'
              >
                <option value={15}>15m</option>
                <option value={30}>30m</option>
                <option value={45}>45m</option>
                <option value={60}>60m</option>
                <option value={90}>90m</option>
                <option value={120}>2h</option>
              </select>
            </label>
          </div>
        </form>
      ) : (
        <div className='p-3 border-b border-slate-200 bg-amber-50 text-xs text-amber-800'>
          {t('No writable VTODO calendar discovered on this server.')}
        </div>
      )}

      <div className='flex-1 overflow-y-auto p-3 space-y-2'>
        {isLoading && todos.length === 0 ? (
          <div className='py-8 flex items-center justify-center text-xs text-slate-400 gap-2'>
            <Loader2 className='w-4 h-4 animate-spin' />
            {t('Loading tasks...')}
          </div>
        ) : filteredTodos.length === 0 ? (
          <div className='py-8 text-center text-xs text-slate-400'>
            {t(EMPTY_LABELS[filter])}
          </div>
        ) : (
          filteredTodos.map((todo) => {
            const cal = calendarsById.get(todo.calendarId);
            const isDone = todo.status === 'COMPLETED';
            const isReadOnly = Boolean(cal?.readOnly);
            const dueLabel = todo.dueAtUtc === null ? null : dueFields(todo, timezone).date +
              (todo.dueIsAllDay ? '' : ` ${formatTimeInTimezone(todo.dueAtUtc, timezone, timeFormat)}`);
            const isEditing = editingTodo?.id === todo.id;
            const isPending = todo.syncStatus.startsWith('pending_');
            const canSchedule = Boolean(cal) && !isReadOnly && !isDone &&
              todo.status !== 'CANCELLED' && todo.syncStatus === 'synced';
            const draggable = hasTimeGrid && canSchedule;

            if (isEditing) {
              return (
                <div
                  key={todo.id}
                  ref={todo.objectId === focusObjectId ? focusedRow : undefined}
                  tabIndex={-1}
                  className='rounded-xl bg-white border border-brand-300 shadow-sm p-2.5 space-y-2'
                >
                  <input
                    type='text'
                    value={editSummary}
                    onChange={(e) => setEditSummary(e.target.value)}
                    className='w-full px-2 py-1 text-xs font-medium rounded border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
                  />
                  <textarea
                    rows={2}
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    placeholder={t('Notes')}
                    className='w-full px-2 py-1 text-xs rounded border border-slate-300 focus:outline-none focus:ring-2 focus:ring-brand-500'
                  />
                  <div className='grid grid-cols-2 gap-1.5'>
                    <input
                      type='date'
                      aria-label={t('Due date')}
                      value={editDueDate}
                      onChange={(e) => setEditDueDate(e.target.value)}
                      className='min-w-0 px-2 py-1 text-[11px] rounded border border-slate-300'
                    />
                    <input
                      type='time'
                      aria-label={t('Due time')}
                      value={editDueTime}
                      disabled={!editDueDate}
                      onChange={(e) => setEditDueTime(e.target.value)}
                      className='min-w-0 px-2 py-1 text-[11px] rounded border border-slate-300 disabled:opacity-50'
                    />
                    <input
                      type='number'
                      min={5}
                      max={1440}
                      step={5}
                      value={editEstimate}
                      onChange={(e) => setEditEstimate(Number(e.target.value))}
                      className='px-2 py-1 text-[11px] rounded border border-slate-300'
                      title={t('Estimated minutes')}
                    />
                  </div>
                  <div className='flex justify-end gap-1.5'>
                    <button
                      type='button'
                      onClick={() => setEditingTodo(null)}
                      className='px-2 py-1 rounded text-[11px] text-slate-600 hover:bg-slate-100 inline-flex items-center gap-1'
                    >
                      <X className='w-3 h-3' />
                      {t('Cancel')}
                    </button>
                    <button
                      type='button'
                      disabled={isPending}
                      onClick={() => saveEdit(editingTodo)}
                      className='px-2.5 py-1 rounded text-[11px] font-medium bg-brand-600 text-white hover:bg-brand-700'
                    >
                      {t('Save')}
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={todo.id}
                ref={todo.objectId === focusObjectId ? focusedRow : undefined}
                tabIndex={-1}
                role='group'
                aria-label={todo.summary}
                draggable={draggable}
                onDragStart={(e) => {
                  if (!draggable) return e.preventDefault();
                  const { uid, calendarId, summary, estimatedMinutes } = todo;
                  const payload = { uid, calendarId, summary, estimatedMinutes };
                  setActiveDraggedTodo(payload);
                  e.dataTransfer.effectAllowed = 'copy';
                  e.dataTransfer.setData(TODO_DRAG_MIME, serializeDraggedTodo(payload));
                }}
                onDragEnd={() => setActiveDraggedTodo(null)}
                className={
                  'group rounded-xl bg-white border border-slate-200 p-2.5 shadow-sm hover:border-slate-300 focus:ring-2 focus:ring-brand-600 transition-colors' +
                  (draggable ? ' cursor-grab active:cursor-grabbing' : '') +
                  (isPending ? ' opacity-70' : '')
                }
              >
                <div className='flex items-start gap-2'>
                  {draggable && (
                    <span title={t('Drag onto the calendar to schedule this task')}>
                      <GripVertical aria-hidden='true' className='w-3.5 h-4 text-slate-400' />
                    </span>
                  )}
                  <button
                    type='button'
                    disabled={isReadOnly}
                    onClick={() => handleToggleDone(todo)}
                    aria-label={isDone ? t('Mark task incomplete') : t('Mark task complete')}
                    className={
                      'mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ' +
                      (isDone
                        ? 'bg-emerald-500 border-emerald-500 text-white'
                        : 'border-slate-300 hover:border-brand-500')
                    }
                  >
                    {isDone && <Check className='w-3 h-3' strokeWidth={3} />}
                  </button>

                  <div className='flex-1 min-w-0'>
                    <p
                      className={
                        isDone
                          ? 'text-xs font-medium text-slate-400 line-through break-words'
                          : 'text-xs font-medium text-slate-800 break-words'
                      }
                    >
                      {todo.summary}
                    </p>
                    {todo.description && (
                      <p className='mt-0.5 text-[11px] text-slate-500 line-clamp-2'>
                        {todo.description}
                      </p>
                    )}
                    <div className='mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500'>
                      <span
                        className='inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100'
                        title={t('Estimated duration')}
                      >
                        <Clock className='w-2.5 h-2.5' />
                        {todo.estimatedMinutes}m
                      </span>
                      {dueLabel && (
                        <span className='px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200'>
                          {t('Due {date}', { date: dueLabel })}
                        </span>
                      )}
                      {cal && (
                        <span className='inline-flex items-center gap-1 truncate max-w-[110px]'>
                          <span
                            className='w-1.5 h-1.5 rounded-full shrink-0'
                            style={{ backgroundColor: cal.color }}
                          />
                          <span className='truncate'>{cal.displayName}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {!isReadOnly && (
                  <div className='mt-2 pt-1.5 border-t border-slate-100 flex items-center justify-end gap-1 opacity-80 group-hover:opacity-100'>
                    {!isDone && (
                      <button
                        type='button'
                        disabled={!canSchedule}
                        onClick={() => onQuickTimeBlock(todo)}
                        title={t('Schedule on calendar (time-block)')}
                        className='inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-brand-700 bg-brand-50 hover:bg-brand-100'
                      >
                        <CalendarClock className='w-3 h-3' />
                        {t('Time-block')}
                      </button>
                    )}
                    <button
                      type='button'
                      onClick={() => startEditing(todo)}
                      aria-label={t('Edit task')}
                      className='p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                    >
                      <Edit3 className='w-3 h-3' />
                    </button>
                    <button
                      type='button'
                      onClick={() =>
                        onDeleteTodo({
                          uid: todo.uid,
                          calendarId: todo.calendarId,
                          etag: todo.etag,
                        })
                      }
                      aria-label={t('Delete task')}
                      className='p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50'
                    >
                      <Trash2 className='w-3 h-3' />
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
