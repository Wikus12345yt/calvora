import { t, tn } from '../../lib/i18n';
import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { CalendarDto, SearchParams, SearchResult } from '@calvora/shared';
import { CalendarDays, CheckSquare, Search, X } from 'lucide-react';
import { searchCalendar } from '../../api/client';
import { queryKeys } from '../../api/queries';
import { formatTimeInTimezone, getTodayDateKey, type TimeFormat } from '../../lib/datetime';
import { useDisplayPreferences } from '../../lib/preferences';
import { parseSearchInput, type SearchFilters } from '../../lib/search';

interface SearchModalProps {
  sessionId: string;
  calendars: CalendarDto[];
  timezone: string;
  onClose: () => void;
  onSelect: (result: SearchResult) => void;
}

const fieldClass = 'mt-1 w-full min-w-0 rounded-lg border border-slate-300 px-2 py-2 text-sm disabled:opacity-60';

function resultDate(result: SearchResult, timezone: string, timeFormat: TimeFormat) {
  if (result.atUtcMs === null) return '';
  const day = getTodayDateKey(result.isAllDay || result.dueIsAllDay ? 'UTC' : timezone, result.atUtcMs);
  return result.isAllDay || result.dueIsAllDay ? day : `${day} · ${formatTimeInTimezone(result.atUtcMs, timezone, timeFormat)}`;
}

export function SearchModal({ sessionId, calendars, timezone, onClose, onSelect }: SearchModalProps) {
  const { timeFormat } = useDisplayPreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const [value, setValue] = useState('');
  const [debounced, setDebounced] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [controls, setControls] = useState<SearchFilters>({});
  const [sort, setSort] = useState<'relevance' | 'date'>('relevance');
  const text = value.trim();
  const { q, filters: typed, invalid } = parseSearchInput(text, calendars);
  // An operator in the text wins over the matching field, which then shows it read-only.
  const filters = { ...controls, ...typed };
  const filterCount = Object.values(filters).filter(Boolean).length;
  const searchable = !invalid.length && (q.length >= 2 || (!q && filterCount > 0));
  const ready = searchable && debounced === text;
  const setFilter = (patch: SearchFilters) => { setControls(current => ({ ...current, ...patch })); setActiveId(null); };

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.focus();
    return () => modal.close();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(text), 200);
    return () => window.clearTimeout(timer);
  }, [text]);

  const params: SearchParams = { q, ...filters, sort };
  const query = useInfiniteQuery({
    queryKey: [...queryKeys.search(sessionId), params],
    queryFn: ({ pageParam, signal }) => searchCalendar({ ...params, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => last.hasMore
      ? pages.reduce((count, page) => count + page.results.length, 0) : undefined,
    enabled: ready,
    gcTime: 0,
    retry: false,
  });
  // A sync between two pages can shift an item onto both.
  const results = ready ? [...new Map(query.data?.pages.flatMap(page => page.results)
    .map(result => [`${result.componentType}:${result.id}`, result])).values()] : [];
  // Sync can reorder or remove matches while the dialog is open.
  const active = Math.max(0, results.findIndex(result => result.id === activeId));
  const selected = results[active];

  useEffect(() => {
    activeOption.current?.scrollIntoView({ block: 'nearest' });
  }, [active, query.data?.pages[0]]); // Loading more must not scroll back to the active option.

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
        <details className='border-b border-slate-200 px-4 py-2 text-xs text-slate-600'>
          <summary className='cursor-pointer py-1 font-medium'>
            {t('Filters and sorting')}{filterCount > 0 && ` (${filterCount})`}
          </summary>
          <div className='grid grid-cols-2 gap-2 py-2'>
            <label>{t('Type')}
              <select value={filters.type ?? ''} disabled={!!typed.type} className={fieldClass}
                onChange={e => setFilter({ type: (e.target.value || undefined) as SearchFilters['type'] })}>
                <option value=''>{t('All')}</option>
                <option value='event'>{t('Events')}</option>
                <option value='task'>{t('Tasks')}</option>
              </select>
            </label>
            <label>{t('Task status')}
              <select value={filters.status ?? ''} disabled={!!typed.status} className={fieldClass}
                onChange={e => setFilter({ status: (e.target.value || undefined) as SearchFilters['status'] })}>
                <option value=''>{t('All')}</option>
                <option value='open'>{t('Open')}</option>
                <option value='overdue'>{t('Overdue')}</option>
                <option value='completed'>{t('Completed')}</option>
              </select>
            </label>
            <label>{t('Calendar')}
              <select value={filters.calendarIds ?? ''} disabled={!!typed.calendarIds} className={fieldClass}
                onChange={e => setFilter({ calendarIds: e.target.value || undefined })}>
                <option value=''>{t('All')}</option>
                {/* calendar: can match several calendars, which no single option describes. */}
                {typed.calendarIds?.includes(',') && <option value={typed.calendarIds}>
                  {calendars.filter(c => typed.calendarIds!.split(',').includes(c.id)).map(c => c.displayName).join(', ')}
                </option>}
                {calendars.map(c => <option key={c.id} value={c.id}>{c.displayName}</option>)}
              </select>
            </label>
            <label>{t('Sort by')}
              <select value={sort} className={fieldClass}
                onChange={e => { setSort(e.target.value as typeof sort); setActiveId(null); }}>
                <option value='relevance'>{t('Relevance')}</option>
                <option value='date'>{t('Date')}</option>
              </select>
            </label>
            <label>{t('From date')}
              <input type='date' value={filters.from ?? ''} disabled={!!typed.from} className={fieldClass}
                onChange={e => setFilter({ from: e.target.value || undefined })} />
            </label>
            <label>{t('To date')}
              <input type='date' value={filters.to ?? ''} className={fieldClass}
                onChange={e => setFilter({ to: e.target.value || undefined })} />
            </label>
          </div>
          <p>{t('You can also type:')} <code className='break-words'>calendar:"…" after:2027-01-31 type:task status:overdue</code></p>
        </details>
        <div role='status' className='px-4 py-2 text-xs text-slate-600'>
          {invalid.length ? t('Check this filter: {filter}', { filter: invalid.join(' ') })
            : !searchable ? t('Type at least two characters.')
            : !ready || query.isPending ? t('Searching…')
            : query.isError ? t('Search failed. Please try again.')
            : !results.length ? t('No matching events or tasks.')
            : query.hasNextPage ? t('Showing {count} results. More are available.', { count: results.length })
            : tn('results', results.length)}
        </div>
        <ul role='listbox' aria-label={t('Search results')} id='search-results' className='min-h-0 overflow-y-auto px-2 pb-2'>
          {results.map((result, index) => {
            const event = result.componentType === 'VEVENT';
            const Icon = event ? CalendarDays : CheckSquare;
            const at = resultDate(result, timezone, timeFormat);
            // A series or a long event can start before the searched range it reaches into.
            const date = at && filters.from && at < filters.from ? t('Starts {date}', { date: at }) : at;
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
        {results.length > 0 && query.hasNextPage && (
          <button type='button' aria-disabled={query.isFetchingNextPage}
            onClick={() => { if (!query.isFetchingNextPage) void query.fetchNextPage(); }}
            className='mx-4 mb-3 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-brand-700 hover:bg-slate-50'>
            {query.isFetchingNextPage ? t('Searching…') : t('Load more')}
          </button>
        )}
        <div className='hidden border-t border-slate-200 px-4 py-2 text-xs text-slate-500 sm:block'>
          {t('↑ ↓ Navigate · Enter Open · Esc Close')}
        </div>
      </div>
    </dialog>
  );
}
