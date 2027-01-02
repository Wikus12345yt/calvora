import { getLanguage, setLanguage, t, type Language } from '../../lib/i18n';
import { Fragment, useEffect, useState } from 'react';
import { CALENDAR_NAME_MAX_LENGTH, CalendarDisplayNameSchema, type CalendarDto } from '@calvora/shared';
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Eye, FolderPlus, Keyboard, Lock, Minus, MoreHorizontal, Pencil, Plus, Trash2, Undo2, Upload } from 'lucide-react';
import type { CalendarNameTarget } from './CalendarNameDialog';
import { IcsExportButton } from './IcsExportButton';
import { InstallApp } from './InstallApp';
import { calendarLimits } from '../../lib/calendars';
import {
  addMonthsToDateKey,
  formatHeaderRangeLabel,
  formatShortDayLabel,
  getMonthGridDateKeys,
  parseDateKey,
  type TimeFormat,
  type WeekStart,
} from '../../lib/datetime';
import {
  assignToGroup,
  calendarSections,
  moveCalendar,
  updateCalendarPreferences,
  updateDisplayPreferences,
  useCalendarPreferences,
  useDisplayPreferences,
  visibilityChanges,
  visibilityToRestore,
  type CalendarGroup,
} from '../../lib/preferences';

interface CalendarSidebarProps {
  accountId: string;
  /** In display order. */
  calendars: CalendarDto[];
  anchorDateKey: string;
  todayDateKey: string;
  onSelectDate: (dateKey: string) => void;
  onToggleCalendar: (calendarId: string, visible: boolean) => void;
  /** Resolves to false when any change failed. */
  onSetVisibility: (changes: Record<string, boolean>) => Promise<boolean>;
  onChangeColor: (calendarId: string, color: string) => void;
  onEditName: (target: CalendarNameTarget) => void;
  onImport: (() => void) | null;
}

const COLOR_SWATCHES = [
  '#2563eb',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#64748b',
];

export function CalendarSidebar({
  accountId,
  calendars,
  anchorDateKey,
  todayDateKey,
  onSelectDate,
  onToggleCalendar,
  onSetVisibility,
  onChangeColor,
  onEditName,
  onImport,
}: CalendarSidebarProps) {
  const { weekStart, timeFormat } = useDisplayPreferences();
  const [miniMonthAnchor, setMiniMonthAnchor] = useState<string>(anchorDateKey);
  const [optionsId, setOptionsId] = useState<string | null>(null);
  const [moved, setMoved] = useState('');
  /** Group being renamed, or calendar that starts a new group. */
  const [naming, setNaming] = useState<string | null>(null);
  const { groups, previousVisibility, eventCalendarId, taskCalendarId } = useCalendarPreferences(accountId);
  const sections = calendarSections(calendars, groups);
  const restore = previousVisibility ? visibilityChanges(calendars, previousVisibility) : {};
  const canRestore = Object.keys(restore).length > 0;
  const defaults = [
    { key: 'eventCalendarId', label: t('New events go to'), selected: eventCalendarId,
      usable: calendars.filter((cal) => cal.supportsVevent && !cal.readOnly) },
    { key: 'taskCalendarId', label: t('New tasks go to'), selected: taskCalendarId,
      usable: calendars.filter((cal) => cal.supportsVtodo && !cal.readOnly) },
  ] as const;

  const move = (cal: CalendarDto, delta: -1 | 1, index: number, count: number, button: HTMLButtonElement) => {
    updateCalendarPreferences(accountId, { order: moveCalendar(calendars, cal.id, delta) });
    setMoved(t('{name}: position {position} of {count}', {
      name: cal.displayName, position: index + 1, count,
    }));
    // Moving the row in the page can drop keyboard focus.
    requestAnimationFrame(() => button.focus());
  };
  // The focused control can disappear or move to another list.
  const focusLater = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());
  const stopNaming = (focusId: string) => {
    setNaming(null);
    focusLater(focusId);
  };
  const changeGroup = (id: string, patch: Partial<CalendarGroup>) => updateCalendarPreferences(accountId, {
    groups: groups.map((group) => (group.id === id ? { ...group, ...patch } : group)),
  });
  const assign = (calendarId: string, groupId: string | null, from = groups) => {
    updateCalendarPreferences(accountId, { groups: assignToGroup(from, calendars, calendarId, groupId) });
    focusLater(`calendar-group-${calendarId}`);
  };
  const showOnly = (id: string) => {
    updateCalendarPreferences(accountId, { previousVisibility: visibilityToRestore(calendars, previousVisibility) });
    void onSetVisibility(visibilityChanges(calendars, Object.fromEntries(calendars.map((cal) => [cal.id, cal.id === id]))));
  };
  const showPrevious = async () => {
    // After a failure the button stays, so the rest can be retried.
    if (await onSetVisibility(restore)) updateCalendarPreferences(accountId, { previousVisibility: null });
  };

  useEffect(() => setMiniMonthAnchor(anchorDateKey), [anchorDateKey]);

  const parsed = parseDateKey(miniMonthAnchor);
  const monthLabel = formatHeaderRangeLabel('month', miniMonthAnchor, 'UTC');
  const gridKeys = getMonthGridDateKeys(miniMonthAnchor, weekStart);

  const calendarRow = (cal: CalendarDto, index: number, count: number) => {
    const limits = calendarLimits(cal);
    const boxStyle = {
      backgroundColor: cal.visible ? cal.color : 'transparent',
      borderColor: cal.color,
    };
    return (
      <li key={cal.id} className='rounded-lg px-1.5 py-1 hover:bg-slate-50'>
        <div className='flex flex-wrap items-center gap-1'>
          <button
            type='button'
            onClick={() => onToggleCalendar(cal.id, !cal.visible)}
            aria-label={t('Toggle {name}', { name: cal.displayName })}
            aria-pressed={cal.visible}
            className='w-4 h-4 rounded flex items-center justify-center border transition-colors shrink-0'
            style={boxStyle}
          >
            {cal.visible && <Check className='w-3 h-3 text-white stroke-[3]' />}
          </button>

          <button
            type='button'
            onClick={() => onToggleCalendar(cal.id, !cal.visible)}
            className='min-w-0 flex-1 text-left text-xs font-medium text-slate-700 truncate'
            title={cal.displayName}
          >
            {cal.displayName}
          </button>

          <IcsExportButton target={{ kind: 'calendar', calendarId: cal.id, displayName: cal.displayName }} />

          {cal.readOnly ? (
            <span title={t('Read-only calendar')}>
              <Lock aria-label={t('Read-only calendar')} className='w-3 h-3 text-slate-500 shrink-0' />
            </span>
          ) : (
            <button type='button' aria-label={t('Rename {name}', { name: cal.displayName })} title={t('Rename calendar')}
              aria-haspopup='dialog' className='shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100'
              onClick={() => { setOptionsId(null); onEditName({ id: cal.id, displayName: cal.displayName }); }}>
              <Pencil aria-hidden='true' className='h-3.5 w-3.5' />
            </button>
          )}

          <button
            type='button'
            aria-label={t('Options for {name}', { name: cal.displayName })}
            title={t('Calendar options')}
            aria-expanded={optionsId === cal.id}
            onClick={() => setOptionsId(optionsId === cal.id ? null : cal.id)}
            className='shrink-0 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100'
          >
            <MoreHorizontal aria-hidden='true' className='h-4 w-4' />
          </button>
        </div>

        {limits && <p className='pl-5 text-[11px] text-slate-500'>{limits}</p>}

        {optionsId === cal.id && (
          <div className='mt-1 space-y-2 pb-1 pl-5'>
            {cal.readOnly && (
              <p className='text-xs text-slate-600'>
                {t('Your account on the CalDAV server can only read this calendar, so its events and tasks cannot be changed here.')}
              </p>
            )}
            <div className='flex flex-wrap items-center gap-1'>
              {([[-1, t('Move {name} up', { name: cal.displayName }), ArrowUp, index === 0],
                [1, t('Move {name} down', { name: cal.displayName }), ArrowDown, index === count - 1],
              ] as const).map(([delta, label, Icon, atEnd]) => (
                // Stays focusable at the end of the list, so moving by keyboard never loses its place.
                <button key={delta} type='button' aria-label={label} title={label} aria-disabled={atEnd}
                  onClick={(e) => { if (!atEnd) move(cal, delta, index + delta, count, e.currentTarget); }}
                  className='rounded-lg p-2 text-slate-600 hover:bg-slate-100 aria-disabled:opacity-40'>
                  <Icon aria-hidden='true' className='h-4 w-4' />
                </button>
              ))}
              <button type='button' aria-label={t('Show only {name}', { name: cal.displayName })}
                onClick={() => showOnly(cal.id)}
                className='inline-flex items-center gap-1 rounded-lg p-2 text-xs text-slate-600 hover:bg-slate-100'>
                <Eye aria-hidden='true' className='h-4 w-4' />
                {t('Show only this')}
              </button>
            </div>
            {naming === cal.id ? (
              <GroupNameForm initial='' onClose={() => stopNaming(`new-group-${cal.id}`)}
                onSave={(name) => {
                  setNaming(null);
                  // randomUUID needs HTTPS, and a person cannot create two groups in one millisecond.
                  const id = Date.now().toString(36);
                  assign(cal.id, id, [...groups, { id, name, collapsed: false, calendarIds: [] }]);
                }} />
            ) : (
              <div className='flex flex-wrap items-center gap-1'>
                {groups.length > 0 && (
                  <label className='flex min-w-0 max-w-full items-center gap-1.5 text-xs text-slate-600'>
                    {t('Group')}
                    <select id={`calendar-group-${cal.id}`} value={groups.find((group) => group.calendarIds.includes(cal.id))?.id ?? ''}
                      onChange={(e) => assign(cal.id, e.target.value || null)}
                      className='h-8 min-w-0 max-w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700'>
                      <option value=''>{t('No group')}</option>
                      {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                    </select>
                  </label>
                )}
                <button id={`new-group-${cal.id}`} type='button' onClick={() => setNaming(cal.id)}
                  className='inline-flex items-center gap-1 rounded-lg p-2 text-xs text-slate-600 hover:bg-slate-100'>
                  <FolderPlus aria-hidden='true' className='h-4 w-4' />
                  {t('New group')}
                </button>
              </div>
            )}
            <div role='group' aria-label={t('Change color')} className='flex flex-wrap gap-1.5'>
            {COLOR_SWATCHES.map((swatch) => {
              const swatchStyle = { backgroundColor: swatch };
              const active = cal.color.toLowerCase() === swatch;
              return (
                <button
                  key={swatch}
                  type='button'
                  aria-label={t('Set color {color}', { color: swatch })}
                  onClick={() => {
                    onChangeColor(cal.id, swatch);
                    setOptionsId(null);
                  }}
                  className={
                    active
                      ? 'w-4 h-4 rounded-full ring-2 ring-offset-1 ring-slate-400'
                      : 'w-4 h-4 rounded-full hover:scale-110 transition-transform'
                  }
                  style={swatchStyle}
                />
              );
            })}
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <aside aria-label={t('Calendar settings')} className='flex min-h-0 w-full flex-1 flex-col overflow-y-auto border-r border-slate-200 bg-white xl:w-60 xl:flex-none'>
      <div className='p-3 border-b border-slate-100'>
        <div className='flex items-center justify-between mb-2'>
          <span className='text-xs font-semibold text-slate-800'>{monthLabel}</span>
          <div className='flex items-center gap-0.5'>
            <button
              type='button'
              onClick={() => setMiniMonthAnchor(addMonthsToDateKey(miniMonthAnchor, -1))}
              aria-label={t('Previous month')}
              className='p-1 rounded hover:bg-slate-100 text-slate-500'
            >
              <ChevronLeft className='w-3.5 h-3.5' />
            </button>
            <button
              type='button'
              onClick={() => setMiniMonthAnchor(addMonthsToDateKey(miniMonthAnchor, 1))}
              aria-label={t('Next month')}
              className='p-1 rounded hover:bg-slate-100 text-slate-500'
            >
              <ChevronRight className='w-3.5 h-3.5' />
            </button>
          </div>
        </div>

        <div className='grid grid-cols-7 gap-0.5 text-center mb-1'>
          {gridKeys.slice(0, 7).map((dk) => (
            <span key={dk} className='text-[10px] font-medium text-slate-400'>
              {formatShortDayLabel(dk).weekday.charAt(0)}
            </span>
          ))}
        </div>

        <div className='grid grid-cols-7 gap-0.5 text-center'>
          {gridKeys.map((dk) => {
            const parts = parseDateKey(dk);
            const inMonth = parts.month === parsed.month;
            const isToday = dk === todayDateKey;
            const isSelected = dk === anchorDateKey;

            let cls =
              'h-6 w-6 mx-auto rounded-full text-[11px] flex items-center justify-center transition-colors ';
            if (isToday) {
              cls += 'bg-brand-600 text-white font-semibold';
            } else if (isSelected) {
              cls += 'bg-brand-100 text-brand-700 font-semibold';
            } else if (inMonth) {
              cls += 'text-slate-700 hover:bg-slate-100';
            } else {
              cls += 'text-slate-300 hover:bg-slate-50';
            }

            return (
              <button
                key={dk}
                type='button'
                aria-label={dk}
                aria-pressed={isSelected}
                aria-current={isToday ? 'date' : undefined}
                onClick={() => {
                  onSelectDate(dk);
                  setMiniMonthAnchor(dk);
                }}
                className={cls}
              >
                {parts.day}
              </button>
            );
          })}
        </div>
      </div>

      <div className='p-3 flex-1'>
        <div className='flex items-center justify-between mb-2'>
          <h3 id='calendars-heading' tabIndex={-1} className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>
            {t('Calendars')}
          </h3>
          <div className='flex items-center gap-2'>
            <span className='text-[11px] text-slate-500'>{calendars.length}</span>
            {onImport && (
              <button type='button' aria-label={t('Import .ics')} title={t('Import .ics')} aria-haspopup='dialog'
                onClick={() => { setOptionsId(null); onImport(); }}
                className='rounded-lg p-2 text-brand-700 hover:bg-brand-50'>
                <Upload aria-hidden='true' className='h-4 w-4' />
              </button>
            )}
            <button type='button' aria-label={t('New calendar')} title={t('New calendar')} aria-haspopup='dialog'
              onClick={() => { setOptionsId(null); onEditName('new'); }}
              className='rounded-lg p-2 text-brand-700 hover:bg-brand-50'>
              <Plus aria-hidden='true' className='h-4 w-4' />
            </button>
          </div>
        </div>

        <p aria-live='polite' className='sr-only'>{moved}</p>
        {canRestore && (
          <button type='button' onClick={() => void showPrevious()}
            className='mb-2 flex w-full items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-medium text-brand-700 hover:bg-brand-50'>
            <Undo2 aria-hidden='true' className='h-3.5 w-3.5' />
            {t('Show previous calendars')}
          </button>
        )}

        {calendars.length === 0 ? (
          <p className='text-xs text-slate-400 py-2'>{t('No calendars discovered yet.')}</p>
        ) : (
          <div className='space-y-3'>
            {sections.map(({ group, calendars: items }) => {
              const list = <ul className='space-y-1'>{items.map((cal, index) => calendarRow(cal, index, items.length))}</ul>;
              if (!groups.length) return <Fragment key=''>{list}</Fragment>;
              const shown = items.filter((cal) => cal.visible).length;
              const allShown = items.length > 0 && shown === items.length;
              return (
                <section key={group?.id ?? ''} aria-label={group?.name ?? t('Other calendars')}>
                  {!group ? (
                    <h4 className='px-1.5 py-1 text-xs font-semibold text-slate-600'>{t('Other calendars')}</h4>
                  ) : naming === group.id ? (
                    <GroupNameForm initial={group.name} onClose={() => stopNaming(`rename-group-${group.id}`)}
                      onSave={(name) => {
                        changeGroup(group.id, { name });
                        stopNaming(`rename-group-${group.id}`);
                      }} />
                  ) : (
                    <div className='flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-slate-50'>
                      <button type='button' aria-label={t('Show or hide group {name}', { name: group.name })}
                        aria-pressed={shown > 0 && !allShown ? 'mixed' : allShown} disabled={items.length === 0}
                        onClick={() => void onSetVisibility(
                          visibilityChanges(calendars, Object.fromEntries(items.map((cal) => [cal.id, !allShown]))))}
                        className={'flex h-4 w-4 shrink-0 items-center justify-center rounded border disabled:opacity-40 ' +
                          (shown ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-400')}>
                        {allShown ? <Check aria-hidden='true' className='h-3 w-3 stroke-[3]' />
                          : shown > 0 && <Minus aria-hidden='true' className='h-3 w-3 stroke-[3]' />}
                      </button>
                      <h4 className='min-w-0 flex-1'>
                        <button type='button' aria-expanded={!group.collapsed} title={group.name}
                          onClick={() => changeGroup(group.id, { collapsed: !group.collapsed })}
                          className='flex w-full items-center gap-1 py-1 text-left text-xs font-semibold text-slate-700'>
                          <ChevronRight aria-hidden='true' className={'h-3.5 w-3.5 shrink-0 ' + (group.collapsed ? '' : 'rotate-90')} />
                          <span className='truncate'>{group.name}</span>
                        </button>
                      </h4>
                      <button id={`rename-group-${group.id}`} type='button' onClick={() => setNaming(group.id)}
                        aria-label={t('Rename group {name}', { name: group.name })} title={t('Rename group {name}', { name: group.name })}
                        className='shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100'>
                        <Pencil aria-hidden='true' className='h-3.5 w-3.5' />
                      </button>
                      <button type='button' aria-label={t('Remove group {name}, keep its calendars', { name: group.name })}
                        title={t('Remove group {name}, keep its calendars', { name: group.name })}
                        onClick={() => {
                          updateCalendarPreferences(accountId, { groups: groups.filter((item) => item.id !== group.id) });
                          focusLater('calendars-heading');
                        }}
                        className='shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100'>
                        <Trash2 aria-hidden='true' className='h-3.5 w-3.5' />
                      </button>
                    </div>
                  )}
                  {!group?.collapsed && (items.length ? list
                    : <p className='px-1.5 text-xs text-slate-500'>{t('No calendars in this group.')}</p>)}
                </section>
              );
            })}
          </div>
        )}
      </div>

      <div className='space-y-2 border-t border-slate-100 p-3'>
        <h3 className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>{t('Default calendars')}</h3>
        {defaults.map(({ key, label, selected, usable }) => (
          <label key={key} className='flex items-center justify-between gap-2 text-xs text-slate-600'>
            {label}
            <select
              value={usable.some((cal) => cal.id === selected) ? selected! : ''}
              onChange={(e) => updateCalendarPreferences(accountId, { [key]: e.target.value || null })}
              className='h-8 min-w-0 max-w-[55%] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700'
            >
              <option value=''>{t('First on the list')}</option>
              {usable.map((cal) => <option key={cal.id} value={cal.id}>{cal.displayName}</option>)}
            </select>
          </label>
        ))}
      </div>

      <div className='space-y-2 border-t border-slate-100 p-3'>
        <h3 className='text-[11px] font-semibold uppercase tracking-wider text-slate-500'>{t('Display in this browser')}</h3>
        <label className='flex items-center justify-between gap-2 text-xs text-slate-600'>
          {t('Language')}
          <select
            value={getLanguage()}
            onChange={(e) => setLanguage(e.target.value as Language)}
            className='h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700'
          >
            <option value='en' lang='en'>English</option>
            <option value='pl' lang='pl'>Polski</option>
          </select>
        </label>
        <label className='flex items-center justify-between gap-2 text-xs text-slate-600'>
          {t('Week starts on')}
          <select
            value={weekStart}
            onChange={(e) => updateDisplayPreferences({ weekStart: Number(e.target.value) as WeekStart })}
            className='h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700'
          >
            <option value={0}>{t('Monday')}</option>
            <option value={5}>{t('Saturday')}</option>
            <option value={6}>{t('Sunday')}</option>
          </select>
        </label>
        <label className='flex items-center justify-between gap-2 text-xs text-slate-600'>
          {t('Time format')}
          <select
            value={timeFormat}
            onChange={(e) => updateDisplayPreferences({ timeFormat: e.target.value as TimeFormat })}
            className='h-8 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700'
          >
            <option value='24h'>{t('24-hour')}</option>
            <option value='12h'>{t('12-hour')}</option>
          </select>
        </label>
      </div>

      <InstallApp />

      <div className='p-3 border-t border-slate-100 bg-slate-50/70'>
        <div className='flex items-center gap-1.5 text-[11px] font-medium text-slate-600 mb-1.5'>
          <Keyboard className='w-3.5 h-3.5 text-slate-400' />
          <span>{t('Shortcuts')}</span>
        </div>
        <div className='grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-slate-500'>
          <div className='flex items-center justify-between'>
            <span>{t('New event')}</span>
            <kbd className='px-1 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono'>
              N
            </kbd>
          </div>
          <div className='flex items-center justify-between'>
            <span>{t('Today')}</span>
            <kbd className='px-1 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono'>
              T
            </kbd>
          </div>
          <div className='flex items-center justify-between'>
            <span>{t('Day / Week')}</span>
            <kbd className='px-1 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono'>
              D / W
            </kbd>
          </div>
          <div className='flex items-center justify-between'>
            <span>{t('Month')}</span>
            <kbd className='px-1 py-0.5 bg-white border border-slate-200 rounded text-[10px] font-mono'>
              M
            </kbd>
          </div>
        </div>
      </div>
    </aside>
  );
}

function GroupNameForm({ initial, onSave, onClose }: { initial: string; onSave: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const parsed = CalendarDisplayNameSchema.safeParse(name);
  return (
    <form className='space-y-1 py-1'
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.success) onSave(parsed.data);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        // Close only this form, not the calendar drawer around it.
        e.preventDefault();
        onClose();
      }}>
      <input autoFocus aria-label={t('Group name')} placeholder={t('Group name')} autoComplete='off' maxLength={CALENDAR_NAME_MAX_LENGTH}
        value={name} onChange={(e) => setName(e.target.value)}
        className='w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs' />
      <div className='flex justify-end gap-1 text-xs font-medium'>
        <button type='button' onClick={onClose} className='rounded-lg px-2 py-1.5 text-slate-700 hover:bg-slate-100'>{t('Cancel')}</button>
        <button type='submit' disabled={!parsed.success}
          className='rounded-lg bg-brand-600 px-2 py-1.5 text-white hover:bg-brand-700 disabled:opacity-50'>{t('Save')}</button>
      </div>
    </form>
  );
}
