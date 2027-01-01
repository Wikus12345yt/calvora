import { CalendarDays, ListTodo, Plus, Search } from 'lucide-react';
import { t } from '../../lib/i18n';

interface BottomNavProps {
  onOpenCalendars: () => void;
  onSearch: () => void;
  onNewEvent: () => void;
  onOpenTasks: () => void;
}

const item = 'flex h-14 flex-1 items-center justify-center text-slate-600 active:bg-slate-100';

/** Keeps the main phone actions within reach of the thumb; wider screens use the top bar. */
export function BottomNav({ onOpenCalendars, onSearch, onNewEvent, onOpenTasks }: BottomNavProps) {
  return (
    <nav aria-label={t('Main actions')} className='flex shrink-0 items-center border-t border-slate-200 bg-white sm:hidden'>
      <button type='button' aria-label={t('Open calendars')} onClick={onOpenCalendars} className={item}>
        <CalendarDays className='h-6 w-6' />
      </button>
      <button type='button' aria-label={t('Search events and tasks')} aria-haspopup='dialog' onClick={onSearch} className={item}>
        <Search className='h-6 w-6' />
      </button>
      <button type='button' aria-label={t('Show tasks sidebar')} onClick={onOpenTasks} className={item}>
        <ListTodo className='h-6 w-6' />
      </button>
      <div className='flex flex-1 justify-center'>
        <button type='button' aria-label={t('New event')} onClick={onNewEvent}
          className='flex h-11 w-14 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-sm active:bg-brand-700'>
          <Plus className='h-6 w-6' />
        </button>
      </div>
    </nav>
  );
}
