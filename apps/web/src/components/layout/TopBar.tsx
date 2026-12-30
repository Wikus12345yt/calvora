import type { AccountDto, CalendarView } from '@calvora/shared';
import {
  AlertTriangle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  LogOut,
  PanelRight,
  Plus,
  RefreshCw,
} from 'lucide-react';
import {
  formatHeaderRangeLabel,
  formatRelativeSyncTime,
  getTimezoneOptions,
} from '../../lib/datetime';

interface TopBarProps {
  account: AccountDto;
  view: CalendarView;
  anchorDateKey: string;
  timezone: string;
  isSyncing: boolean;
  conflictsCount: number;
  todoPanelOpen: boolean;
  onNavigate: (direction: 'prev' | 'next' | 'today') => void;
  onChangeView: (view: CalendarView) => void;
  onChangeTimezone: (tz: string) => void;
  onSync: () => void;
  onNewEvent: () => void;
  onOpenConflicts: () => void;
  onToggleTodoPanel: () => void;
  onLogout: () => void;
}

const VIEWS: Array<{ id: CalendarView; label: string; shortcut: string }> = [
  { id: 'day', label: 'Day', shortcut: 'D' },
  { id: 'week', label: 'Week', shortcut: 'W' },
  { id: 'month', label: 'Month', shortcut: 'M' },
];

export function TopBar({
  account,
  view,
  anchorDateKey,
  timezone,
  isSyncing,
  conflictsCount,
  todoPanelOpen,
  onNavigate,
  onChangeView,
  onChangeTimezone,
  onSync,
  onNewEvent,
  onOpenConflicts,
  onToggleTodoPanel,
  onLogout,
}: TopBarProps) {
  const rangeLabel = formatHeaderRangeLabel(view, anchorDateKey, timezone);
  const tzOptions = getTimezoneOptions(timezone);
  const syncLabel = isSyncing ? 'Syncing...' : formatRelativeSyncTime(account.lastSyncAt);

  return (
    <header className='h-14 border-b border-slate-200 bg-white px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0'>
      <div className='flex items-center gap-2 sm:gap-3 min-w-0'>
        <div className='flex items-center gap-2 pr-2 border-r border-slate-200'>
          <div className='w-7 h-7 rounded-lg bg-brand-600 text-white flex items-center justify-center'>
            <Calendar className='w-4 h-4' />
          </div>
          <span className='font-semibold text-sm tracking-tight text-slate-900 hidden md:inline'>
            Calvora
          </span>
        </div>

        <button
          type='button'
          onClick={() => onNavigate('today')}
          title='Jump to today (T)'
          className='px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 transition-colors'
        >
          Today
        </button>

        <div className='flex items-center'>
          <button
            type='button'
            onClick={() => onNavigate('prev')}
            aria-label='Previous period'
            className='p-1.5 rounded-md hover:bg-slate-100 text-slate-600'
          >
            <ChevronLeft className='w-4 h-4' />
          </button>
          <button
            type='button'
            onClick={() => onNavigate('next')}
            aria-label='Next period'
            className='p-1.5 rounded-md hover:bg-slate-100 text-slate-600'
          >
            <ChevronRight className='w-4 h-4' />
          </button>
        </div>

        <h2 className='text-sm sm:text-base font-semibold text-slate-900 truncate'>
          {rangeLabel}
        </h2>
      </div>

      <div className='flex items-center gap-1.5 sm:gap-2 shrink-0'>
        {conflictsCount > 0 && (
          <button
            type='button'
            onClick={onOpenConflicts}
            className='inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100 text-xs font-medium'
          >
            <AlertTriangle className='w-3.5 h-3.5' />
            <span>
              {conflictsCount} {conflictsCount === 1 ? 'Conflict' : 'Conflicts'}
            </span>
          </button>
        )}

        <div
          role='group'
          aria-label='Calendar view'
          className='inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5'
        >
          {VIEWS.map((item) => {
            const active = view === item.id;
            const btnClass = active
              ? 'px-2.5 py-1 text-xs font-medium rounded-md transition-colors bg-white text-slate-900 shadow-sm'
              : 'px-2.5 py-1 text-xs font-medium rounded-md transition-colors text-slate-600 hover:text-slate-900';
            return (
              <button
                key={item.id}
                type='button'
                onClick={() => onChangeView(item.id)}
                aria-pressed={active}
                title={item.label + ' view (' + item.shortcut + ')'}
                className={btnClass}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <select
          aria-label='Timezone'
          value={timezone}
          onChange={(e) => onChangeTimezone(e.target.value)}
          className='hidden xl:block max-w-[165px] px-2 py-1.5 text-xs rounded-md border border-slate-200 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500'
        >
          {tzOptions.map((tz) => (
            <option key={tz} value={tz}>
              {tz}
            </option>
          ))}
        </select>

        <button
          type='button'
          onClick={onSync}
          disabled={isSyncing}
          title={'Sync with CalDAV server (' + syncLabel + ')'}
          className='inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 disabled:opacity-60'
        >
          <RefreshCw
            className={isSyncing ? 'w-3.5 h-3.5 animate-spin text-brand-600' : 'w-3.5 h-3.5'}
          />
          <span className='hidden lg:inline'>{syncLabel}</span>
        </button>

        <button
          type='button'
          onClick={onNewEvent}
          title='New event (N)'
          className='inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-brand-600 hover:bg-brand-700 text-white transition-colors'
        >
          <Plus className='w-3.5 h-3.5' />
          <span className='hidden sm:inline'>New</span>
        </button>

        <button
          type='button'
          onClick={onToggleTodoPanel}
          title={todoPanelOpen ? 'Hide tasks sidebar' : 'Show tasks sidebar'}
          className={
            todoPanelOpen
              ? 'p-1.5 rounded-md border transition-colors border-brand-200 bg-brand-50 text-brand-700'
              : 'p-1.5 rounded-md border transition-colors border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }
        >
          <PanelRight className='w-4 h-4' />
        </button>

        <button
          type='button'
          onClick={onLogout}
          title={'Disconnect (' + account.username + ')'}
          className='p-1.5 rounded-md border border-slate-200 bg-white text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors'
        >
          <LogOut className='w-4 h-4' />
        </button>
      </div>
    </header>
  );
}
