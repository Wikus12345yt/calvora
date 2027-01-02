import { t } from '../../lib/i18n';
import type { ReactNode } from 'react';
import type { AccountDto } from '@calvora/shared';
import {
  AlertTriangle, ChevronLeft, ChevronRight, LogOut, PanelLeft, PanelRight, Plus, RefreshCw, Search,
} from 'lucide-react';
import { formatHeaderRangeLabel, formatRelativeSyncTime, getTimezoneOptions, type AppView } from '../../lib/datetime';
import { useDisplayPreferences } from '../../lib/preferences';
import { ThemeToggle } from './ThemeToggle';

interface TopBarProps {
  account: AccountDto;
  view: AppView;
  anchorDateKey: string;
  timezone: string;
  isSyncing: boolean;
  conflictsCount: number;
  todoPanelOpen: boolean;
  reminders: ReactNode;
  onNavigate: (direction: 'prev' | 'next' | 'today') => void;
  onChangeView: (view: AppView) => void;
  onChangeTimezone: (tz: string) => void;
  onSearch: () => void;
  onSync: () => void;
  onNewEvent: () => void;
  onOpenConflicts: () => void;
  onOpenCalendars: () => void;
  onToggleTodoPanel: () => void;
  onLogout: () => void;
}

const VIEWS = [
  { id: 'agenda', label: 'Agenda', shortcut: 'A' },
  { id: 'day', label: 'Day', shortcut: 'D' },
  { id: 'week', label: 'Week', shortcut: 'W' },
  { id: 'month', label: 'Month', shortcut: 'M' },
] as const;

const iconButton = 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100';

export function TopBar({
  account, view, anchorDateKey, timezone, isSyncing, conflictsCount, todoPanelOpen, reminders,
  onNavigate, onChangeView, onChangeTimezone, onSearch, onSync, onNewEvent, onOpenConflicts,
  onOpenCalendars, onToggleTodoPanel, onLogout,
}: TopBarProps) {
  const { weekStart } = useDisplayPreferences();
  const rangeLabel = formatHeaderRangeLabel(view, anchorDateKey, timezone, weekStart);
  const syncLabel = isSyncing ? t('Syncing…') : formatRelativeSyncTime(account.lastSyncAt);
  const taskLabel = todoPanelOpen ? t('Hide tasks sidebar') : t('Show tasks sidebar');

  return (
    <header className='grid grid-cols-[minmax(0,1fr)_auto] items-center gap-y-2 border-b border-slate-200 bg-white px-2 py-2 sm:px-4 xl:flex xl:gap-4 xl:py-3 shrink-0'>
      <div className='flex items-center gap-1 sm:gap-2 xl:pr-4 xl:border-r xl:border-slate-200'>
        <button type='button' aria-label={t('Open calendars')} onClick={onOpenCalendars} className={iconButton + ' max-sm:hidden xl:hidden'}>
          <PanelLeft className='h-[18px] w-[18px]' />
        </button>
        <img src='/assets/calvora.svg' alt='Calvora' width='32' height='32' className='hidden min-[360px]:block h-7 w-7 sm:h-8 sm:w-8' />
        <span aria-hidden='true' className='hidden min-[420px]:inline text-lg font-semibold tracking-tight text-slate-900'>Calvora</span>
      </div>

      <div className='flex items-center justify-end gap-0.5 sm:gap-1 xl:order-last'>
        {conflictsCount > 0 && (
          <button type='button' onClick={onOpenConflicts} aria-label={t('Resolve conflicts ({count})', { count: conflictsCount })}
            className='relative h-9 w-9 flex items-center justify-center rounded-lg bg-amber-50 text-amber-800 hover:bg-amber-100'>
            <AlertTriangle className='h-4 w-4' />
            <span className='absolute -right-0.5 -top-1 rounded-full bg-amber-100 text-[10px] font-semibold px-1'>{conflictsCount}</span>
          </button>
        )}
        <button type='button' aria-label={t('Search events and tasks')} title={t('Search (/ or Ctrl/⌘ K)')}
          aria-haspopup='dialog' aria-keyshortcuts='/ Control+k Meta+k' onClick={onSearch} className={iconButton + ' max-sm:hidden'}>
          <Search className='h-[18px] w-[18px]' />
        </button>
        <button type='button' aria-label={t('Sync calendars')} onClick={onSync} disabled={isSyncing}
          title={t('Sync with CalDAV server ({status})', { status: syncLabel })}
          className='inline-flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-60 sm:px-2'>
          <RefreshCw className={'h-4 w-4 ' + (isSyncing ? 'animate-spin text-brand-600' : '')} />
          <span className='hidden sm:inline'>{syncLabel}</span>
        </button>
        <button type='button' aria-label={t('New event')} title={`${t('New event')} (N)`} onClick={onNewEvent}
          className='inline-flex max-sm:hidden h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg bg-brand-600 text-xs font-semibold text-white shadow-sm hover:bg-brand-700 sm:px-3'>
          <Plus className='h-[18px] w-[18px]' />
          <span className='hidden sm:inline'>{t('New event')}</span>
        </button>
        <button type='button' onClick={onToggleTodoPanel} aria-label={taskLabel} title={taskLabel}
          aria-expanded={todoPanelOpen}
          className={(todoPanelOpen ? 'inline-flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-700' : iconButton) + ' max-sm:hidden'}>
          <PanelRight className='h-[18px] w-[18px]' />
        </button>
        {reminders}
        <ThemeToggle />
        <button type='button' onClick={onLogout} title={`${t('Disconnect')} (${account.username})`}
          aria-label={t('Disconnect')} className={iconButton + ' hover:text-red-600'}>
          <LogOut className='h-[18px] w-[18px]' />
        </button>
      </div>

      <div className='col-span-2 md:col-span-1 flex items-center gap-1 min-w-0 xl:flex-1'>
        <button type='button' onClick={() => onNavigate('today')} title={t('Jump to today (T)')}
          className='h-9 shrink-0 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50'>{t('Today')}</button>
        <div className='flex shrink-0'>
          <button type='button' onClick={() => onNavigate('prev')} aria-label={t('Previous period')} className={iconButton}>
            <ChevronLeft className='h-4 w-4' />
          </button>
          <button type='button' onClick={() => onNavigate('next')} aria-label={t('Next period')} className={iconButton}>
            <ChevronRight className='h-4 w-4' />
          </button>
        </div>
        <h1 aria-live='polite' className='text-sm sm:text-base font-semibold leading-tight tracking-tight text-slate-900'>{rangeLabel}</h1>
      </div>

      <div className='col-span-2 md:col-span-1 flex items-center justify-between gap-2 min-w-0 md:justify-end max-sm:flex-col'>
        <div role='group' aria-label={t('Calendar view')} className='inline-flex shrink-0 max-sm:w-full max-sm:justify-between rounded-lg bg-slate-100 p-1'>
          {VIEWS.map((item) => (
            <button key={item.id} type='button' onClick={() => onChangeView(item.id)}
              aria-pressed={view === item.id} title={`${t(`${item.label} view`)} (${item.shortcut})`}
              className={'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ' +
                (view === item.id ? 'bg-white text-brand-700 shadow-sm' : 'text-slate-600 hover:text-slate-900')}>
              {t(item.label)}
            </button>
          ))}
        </div>
        <select aria-label={t('Timezone')} title={timezone} value={timezone} onChange={(e) => onChangeTimezone(e.target.value)}
          className='h-9 min-w-0 w-full sm:max-w-[165px] lg:max-w-[230px] rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700'>
          {getTimezoneOptions(timezone).map((tz) => <option key={tz} value={tz}>{tz}</option>)}
        </select>
      </div>
    </header>
  );
}
