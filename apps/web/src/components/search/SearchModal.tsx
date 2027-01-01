import { t, tn } from '../../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SearchResult } from '@calvora/shared';
import { CalendarDays, CheckSquare, Search, X } from 'lucide-react';
import { searchCalendar } from '../../api/client';
import { queryKeys } from '../../api/queries';
import { formatTimeInTimezone, getTodayDateKey, type TimeFormat } from '../../lib/datetime';
import { useDisplayPreferences } from '../../lib/preferences';

interface SearchModalProps {
  sessionId: string;
  timezone: string;
  onClose: () => void;
  onSelect: (result: SearchResult) => void;
}

function resultDate(result: SearchResult, timezone: string, timeFormat: TimeFormat) {
  if (result.atUtcMs === null) return '';
  const day = getTodayDateKey(result.isAllDay ? 'UTC' : timezone, result.atUtcMs);
  return result.isAllDay ? day : `${day} · ${formatTimeInTimezone(result.atUtcMs, timezone, timeFormat)}`;
}

export function SearchModal({ sessionId, timezone, onClose, onSelect }: SearchModalProps) {
  const { timeFormat } = useDisplayPreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const [value, setValue] = useState('');
  const [debounced, setDebounced] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const q = value.trim();
  const ready = q.length >= 2 && debounced === q;

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.focus();
    return () => modal.close();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q), 200);
    return () => window.clearTimeout(timer);
  }, [q]);

  const query = useQuery({
    queryKey: [...queryKeys.search(sessionId), q],
    queryFn: ({ signal }) => searchCalendar(q, signal),
    enabled: ready,
    gcTime: 0,
    retry: false,
  });
  const results = ready ? query.data?.results ?? [] : [];
  // Sync can reorder or remove matches while the dialog is open.
  const active = Math.max(0, results.findIndex(result => result.id === activeId));
  const selected = results[active];

  useEffect(() => {
    activeOption.current?.scrollIntoView({ block: 'nearest' });
  }, [active, query.data]);

  return (
    <dialog ref={dialog} aria-label={t('Search events and tasks')} onCancel={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      className='w-[min(36rem,94vw)] rounded-2xl bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/40'>
      <div className='flex max-h-[80dvh] flex-col'>
        <div className='flex items-center gap-3 border-b border-slate-200 px-4 py-3'>
          <Search aria-hidden='true' className='h-5 w-5 shrink-0 text-slate-500' />
          <input ref={input} role='combobox' aria-label={t('Search events and tasks')}
            aria-controls='search-results' aria-expanded={results.length > 0} aria-autocomplete='list'
            aria-activedescendant={selected ? `search-result-${active}` : undefined}
            autoComplete='off' maxLength={120} value={value}
            placeholder={t('Search events and tasks…')} className='flex-1 rounded px-1 py-2 text-base'
            onChange={e => { setValue(e.target.value); setActiveId(null); }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || !results.length) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const delta = e.key === 'ArrowDown' ? 1 : -1;
                setActiveId(results[(active + delta + results.length) % results.length]!.id);
              } else if (e.key === 'Enter' && selected) {
                e.preventDefault();
                onSelect(selected);
              }
            }} />
          <button type='button' aria-label={t('Close search')} onClick={onClose}
            className='rounded-lg p-2 text-slate-600 hover:bg-slate-100'>
            <X className='h-5 w-5' />
          </button>
        </div>
        <div role='status' className='px-4 py-2 text-xs text-slate-600'>
          {q.length < 2 ? t('Type at least two characters.')
            : !ready || query.isPending ? t('Searching…')
            : query.isError ? t('Search failed. Please try again.')
            : !results.length ? t('No matching events or tasks.')
            : query.data.hasMore ? t('Showing 30 results. Refine your search for more.')
            : tn('results', results.length)}
        </div>
        <ul role='listbox' aria-label={t('Search results')} id='search-results' className='min-h-0 overflow-y-auto px-2 pb-2'>
          {results.map((result, index) => {
            const event = result.componentType === 'VEVENT';
            const Icon = event ? CalendarDays : CheckSquare;
            const date = resultDate(result, timezone, timeFormat);
            return (
              <li key={`${result.componentType}:${result.id}`} id={`search-result-${index}`}
                role='option' aria-selected={active === index} ref={active === index ? activeOption : undefined}
                onMouseDown={e => e.preventDefault()} onClick={() => onSelect(result)}
                className={'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-3 ' +
                  (active === index ? 'bg-brand-50 text-brand-700' : 'hover:bg-slate-100')}>
                <Icon aria-hidden='true' className='h-5 w-5 shrink-0' />
                <div className='min-w-0'>
                  <div className='truncate text-sm font-medium'>{result.summary || t('Untitled')}</div>
                  <div className='truncate text-xs text-slate-600'>
                    {event ? t('Event') : t('Task')} · {result.calendarName}{date && ` · ${date}`}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div className='hidden border-t border-slate-200 px-4 py-2 text-xs text-slate-500 sm:block'>
          {t('↑ ↓ Navigate · Enter Open · Esc Close')}
        </div>
      </div>
    </dialog>
  );
}
