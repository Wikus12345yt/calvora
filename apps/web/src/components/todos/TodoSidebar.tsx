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
import { formatTimeInTimezone, getZonedParts, parseDateKey, zonedDateTimeToUtcMs } from '../../lib/datetime';
import { useDisplayPreferences } from '../../lib/preferences';
import { reminderDefaults } from '../../lib/reminder-defaults';
import { changedReminders } from '../../lib/reminders';
import type { ReminderNotifications } from '../../hooks/useReminderNotifications';
import { ReminderFields } from '../event-modal/ReminderFields';
import { serializeDraggedTodo, setActiveDraggedTodo, TODO_DRAG_MIME } from '../../lib/dnd';
import {
  canScheduleTask, dueFields, formatCategories, isOpenTask, isOverdue, parseCategories, priorityLabel, selectTasks,
  toggleDonePatch, type TaskFilter, type TaskSort,
} from '../../lib/tasks';

interface TodoSidebarProps {
  draft: ReturnType<typeof useTaskDraft>;
  notifications: ReminderNotifications;
  isUpdating: boolean;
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

const TAB_LABELS = { open: 'Open', overdue: 'Overdue', completed: 'Completed', all: 'All' } as const;
const EMPTY_LABELS = {
  open: 'No open tasks.', overdue: 'No overdue tasks.', completed: 'No completed tasks.', all: 'No tasks.',
} as const;

function dueFromFields(date: string, time: string, timezone: string, second = 0) {
  if (!time) return { due: `${date}T00:00:00.000Z`, dueIsAllDay: true };
  const { year, month, day } = parseDateKey(date);
  const [hour = 0, minute = 0] = time.split(':').map(Number);
  return {
    due: new Date(zonedDateTimeToUtcMs(year, month, day, hour, minute, timezone, second)).toISOString(),
    dueIsAllDay: false,
  };
}

function changedDue(date: string, time: string, todo: TodoDto, timezone: string): Pick<UpdateTodoRequest, 'due' | 'dueIsAllDay'> {
  const original = dueFields(todo, timezone);
  if (date === original.date && (!date || time === original.time)) return {};
  if (!date) return { due: null };
  const second = time === original.time && todo.dueAtUtc !== null ? getZonedParts(todo.dueAtUtc, timezone).second : 0;
  return dueFromFields(date, time, timezone, second);
}

// Owned by the session-keyed workspace, so closing the drawer or resizing keeps drafts.
export function useTaskDraft(timezone: string) {
  const requestId = useRef<string | null>(null);
  const [filter, setFilter] = useState<TaskFilter>('open');
  const [sort, setSort] = useState<TaskSort>('due');
  const [newSummary, setNewSummary] = useState('');
  const [selectedCalId, setSelectedCalId] = useState('');
  const [newEstimate, setNewEstimate] = useState(30);
  const [newDueDate, setNewDueDate] = useState('');
  const [newDueTime, setNewDueTime] = useState('');
  // Null until edited, so an untouched form shows the current defaults.
  const [newReminders, setNewReminders] = useState<number[] | null>(null);
  const [editingTodo, setEditingTodo] = useState<TodoDto | null>(null);
  const [editSummary, setEditSummary] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editDueDate, setEditDueDate] = useState('');
  const [editDueTime, setEditDueTime] = useState('');
  const [editEstimate, setEditEstimate] = useState(30);
  const [editPriority, setEditPriority] = useState(0);
  const [editPercent, setEditPercent] = useState(0);
  const [editCategories, setEditCategories] = useState('');
  const [editReminders, setEditReminders] = useState<number[]>([]);

  const due = editingTodo && dueFields(editingTodo, timezone);
  const dirtyEdit = !!editingTodo && (editSummary !== editingTodo.summary ||
    editDescription !== (editingTodo.description ?? '') || editDueDate !== due?.date ||
    editDueTime !== due?.time || editEstimate !== (editingTodo.estimatedMinutes || 30) ||
    editPriority !== editingTodo.priority || editPercent !== editingTodo.percentComplete ||
    editCategories !== formatCategories(editingTodo.categories) ||
    changedReminders(editingTodo.reminderMinutes, editReminders) !== undefined);
  return { requestId, dirtyEdit, filter, setFilter, sort, setSort, newSummary, setNewSummary,
    selectedCalId, setSelectedCalId, newEstimate, setNewEstimate, newDueDate, setNewDueDate,
    newDueTime, setNewDueTime, newReminders, setNewReminders, editingTodo, setEditingTodo,
    editSummary, setEditSummary, editDescription, setEditDescription, editDueDate, setEditDueDate,
    editDueTime, setEditDueTime, editEstimate, setEditEstimate, editPriority, setEditPriority,
    editPercent, setEditPercent, editCategories, setEditCategories, editReminders, setEditReminders };
}

export function TodoSidebar({
  draft,
  notifications,
  isUpdating,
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
  const { timeFormat } = useDisplayPreferences();
  const { filter, setFilter, sort, setSort, newSummary, setNewSummary,
    selectedCalId, setSelectedCalId, newEstimate, setNewEstimate, newDueDate, setNewDueDate,
    newDueTime, setNewDueTime, newReminders, setNewReminders, editingTodo, setEditingTodo,
    editSummary, setEditSummary, editDescription, setEditDescription, editDueDate, setEditDueDate,
    editDueTime, setEditDueTime, editEstimate, setEditEstimate, editPriority, setEditPriority,
    editPercent, setEditPercent, editCategories, setEditCategories, editReminders, setEditReminders } = draft;
  const defaultReminders = reminderDefaults.use(notifications.accountId).task;
  const remindersToAdd = newReminders ?? defaultReminders;

  const activeCalendarId = (todoCalendars.find((c) => c.id === selectedCalId) ?? todoCalendars[0])?.id ?? '';

  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const filteredTodos = useMemo(
    () => selectTasks(todos, filter, sort, timezone, now), [todos, filter, sort, timezone, now]);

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
    () => todos.filter(isOpenTask).length,
    [todos],
  );

  const handleAdd = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newSummary.trim();
    if (isCreating || !trimmed || !activeCalendarId) return;
    draft.requestId.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    onCreateTodo({
      requestId: draft.requestId.current,
      calendarId: activeCalendarId,
      summary: trimmed,
      status: 'NEEDS-ACTION',
      priority: 0,
      estimatedMinutes: newEstimate,
      ...(newDueDate ? { ...dueFromFields(newDueDate, newDueTime, timezone), reminderMinutes: remindersToAdd } : {}),
    }, () => {
      draft.requestId.current = null;
      setNewSummary(current => current === newSummary ? '' : current);
      setNewDueDate(current => current === newDueDate ? '' : current);
      setNewDueTime(current => current === newDueTime ? '' : current);
      setNewReminders(current => current === newReminders ? null : current);
    });
  };

  const handleToggleDone = (todo: TodoDto) => {
    onUpdateTodo(todo.uid, toggleDonePatch(todo));
  };

  const startEditing = (todo: TodoDto) => {
    if (isUpdating || (draft.dirtyEdit && !window.confirm(t('Discard unsaved changes?')))) return;
    setEditingTodo(todo);
    setEditSummary(todo.summary);
    setEditDescription(todo.description ?? '');
    const due = dueFields(todo, timezone);
    setEditDueDate(due.date);
    setEditDueTime(due.time);
    setEditEstimate(todo.estimatedMinutes || 30);
    setEditPriority(todo.priority);
    setEditPercent(todo.percentComplete);
    setEditCategories(formatCategories(todo.categories));
    setEditReminders(todo.reminderMinutes);
  };

  const saveEdit = (todo: TodoDto) => {
    const trimmed = editSummary.trim();
    if (!trimmed || isUpdating) return;
    onUpdateTodo(todo.uid, {
      calendarId: todo.calendarId,
      etag: todo.etag,
      summary: editSummary === todo.summary ? undefined : trimmed,
      description: editDescription === (todo.description ?? '') ? undefined : editDescription.trim() || null,
      ...changedDue(editDueDate, editDueTime, todo, timezone),
      estimatedMinutes: editEstimate === todo.estimatedMinutes ? undefined : Math.max(5, Math.min(1440, editEstimate)),
      priority: editPriority === todo.priority ? undefined : editPriority,
      percentComplete: editPercent === todo.percentComplete ? undefined
        : Math.round(Math.max(0, Math.min(100, editPercent))),
      categories: editCategories === formatCategories(todo.categories) ? undefined : parseCategories(editCategories),
      reminderMinutes: editDueDate ? changedReminders(todo.reminderMinutes, editReminders) : undefined,
    }, () => setEditingTodo(current => current === todo ? null : current));
  };

  return (
    <aside aria-label={t('Task list')} className='w-full xl:w-80 border-l border-slate-200 bg-slate-50/70 flex flex-col flex-1 xl:flex-none min-h-0'>
      <div className='px-4 py-3 border-b border-slate-200 bg-white space-y-2'>
        <div className='flex items-center justify-between gap-2'>
          <div>
            <h2 className='text-sm font-semibold text-slate-900'>{t('Tasks (VTODO)')}</h2>
            <p className='text-[11px] text-slate-500'>{t('{count} open', { count: openCount })}</p>
          </div>
          <select aria-label={t('Sort tasks')} value={sort} onChange={(e) => setSort(e.target.value as TaskSort)}
            className='min-w-0 px-2 py-1 rounded-md border border-slate-200 text-[11px] text-slate-700'>
            <option value='due'>{t('Due date')}</option>
            <option value='priority'>{t('Priority')}</option>
            <option value='title'>{t('Title')}</option>
          </select>
        </div>
        <div className='flex justify-between rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]'>
          {(['open', 'overdue', 'completed', 'all'] as const).map((tab) => (
            <button
              key={tab}
              type='button'
              aria-pressed={filter === tab}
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
          <div className='grid grid-cols-2 gap-1.5'>
            <input
              type='date'
              max='9999-12-31'
              aria-label={t('Deadline of the new task')}
              title={t('Deadline of the new task')}
              value={newDueDate}
              onChange={(e) => setNewDueDate(e.target.value)}
              className='min-w-0 px-2 py-1 text-[11px] rounded border border-slate-300'
            />
            <input
              type='time'
              aria-label={t('Deadline hour of the new task')}
              title={t('Deadline hour of the new task')}
              value={newDueTime}
              disabled={!newDueDate}
              onChange={(e) => setNewDueTime(e.target.value)}
              className='min-w-0 px-2 py-1 text-[11px] rounded border border-slate-300 disabled:opacity-50'
            />
          </div>
          {newDueDate && (
            <ReminderFields task label={t('Reminders of the new task')} value={remindersToAdd} onChange={setNewReminders} />
          )}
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
            const canSchedule = canScheduleTask(todo, cal);
            const overdue = isOverdue(todo, timezone, now);
            const draggable = hasTimeGrid && canSchedule;

            if (isEditing) {
              return (
                <div
                  key={todo.id}
                  ref={todo.objectId === focusObjectId ? focusedRow : undefined}
                  tabIndex={-1}
                  className='rounded-xl bg-white border border-brand-300 shadow-sm p-2.5 space-y-2'
                >
                  <fieldset disabled={isUpdating} className='min-w-0 space-y-2'>
                  <input
                    autoFocus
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
                    <label className='min-w-0 text-[11px] text-slate-600'>
                      {t('Estimated minutes')}
                      <input
                        type='number'
                        min={5}
                        max={1440}
                        step={5}
                        value={editEstimate}
                        onChange={(e) => setEditEstimate(Number(e.target.value))}
                        className='w-full px-2 py-1 rounded border border-slate-300'
                      />
                    </label>
                    <label className='min-w-0 text-[11px] text-slate-600'>
                      {t('Percent complete')}
                      <input
                        type='number'
                        min={0}
                        max={100}
                        step={5}
                        value={editPercent}
                        onChange={(e) => setEditPercent(Number(e.target.value))}
                        className='w-full px-2 py-1 rounded border border-slate-300'
                      />
                    </label>
                    <label className='col-span-2 min-w-0 text-[11px] text-slate-600'>
                      {t('Priority')}
                      <select
                        value={editPriority}
                        onChange={(e) => setEditPriority(Number(e.target.value))}
                        className='w-full px-2 py-1 rounded border border-slate-300'
                      >
                        {/* Keep a level set by another client, such as 3, selectable. */}
                        {[...new Set([0, 1, 5, 9, editingTodo.priority])].sort((a, b) => a - b).map((level) => (
                          <option key={level} value={level}>
                            {t(priorityLabel(level))}{[0, 1, 5, 9].includes(level) ? '' : ` (${level})`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className='col-span-2 min-w-0 text-[11px] text-slate-600'>
                      {t('Categories, separated by commas')}
                      <input
                        type='text'
                        value={editCategories}
                        onChange={(e) => setEditCategories(e.target.value)}
                        className='w-full px-2 py-1 rounded border border-slate-300'
                      />
                    </label>
                  </div>
                  {editDueDate ? (
                    <ReminderFields task value={editReminders} otherAlarms={editingTodo.otherAlarms}
                      notifications={notifications} onChange={setEditReminders} />
                  ) : editingTodo.dueAtUtc !== null && editingTodo.reminderMinutes.length + editingTodo.otherAlarms > 0 && (
                    <p role='note' className='text-[11px] text-amber-800'>
                      {t('Removing the due date also deletes the alarms set relative to it.')}
                    </p>
                  )}
                  <div className='flex justify-end gap-1.5'>
                    <button
                      type='button'
                      onClick={() => {
                        if (!draft.dirtyEdit || window.confirm(t('Discard unsaved changes?'))) setEditingTodo(null);
                      }}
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
                  </fieldset>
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
                    disabled={isReadOnly || isUpdating}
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
                        <span className={'px-1.5 py-0.5 rounded border ' + (overdue
                          ? 'bg-red-50 text-red-700 border-red-200' : 'bg-amber-50 text-amber-700 border-amber-200')}>
                          {overdue && `${t('Overdue')} · `}{t('Due {date}', { date: dueLabel })}
                        </span>
                      )}
                      {todo.priority > 0 && (
                        <span className='px-1.5 py-0.5 rounded bg-slate-100'>
                          {t('Priority')}: {t(priorityLabel(todo.priority))}
                        </span>
                      )}
                      {todo.percentComplete > 0 && !isDone && (
                        <span className='px-1.5 py-0.5 rounded bg-slate-100'>{todo.percentComplete}%</span>
                      )}
                      {todo.categories.map((name) => (
                        <span key={name} className='max-w-full truncate px-1.5 py-0.5 rounded bg-slate-100'>{name}</span>
                      ))}
                      {isReadOnly && <span className='px-1.5 py-0.5 rounded bg-slate-100'>{t('Read-only')}</span>}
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
