import { getLocale, t, tn } from '../../lib/i18n';
import { useLayoutEffect, useRef } from 'react';
import type { ConflictDto, ConflictField, ConflictVersion, ResolveConflictRequest } from '@calvora/shared';
import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import { formatTimeInTimezone, type TimeFormat } from '../../lib/datetime';
import { useDisplayPreferences } from '../../lib/preferences';

export type ConflictResolution = ResolveConflictRequest['resolution'];

interface ConflictModalProps {
  isOpen: boolean;
  conflicts: ConflictDto[];
  timezone: string;
  resolvingObjectId: string | null;
  errorMessage: string | null;
  onClose: () => void;
  onRetry: () => void;
  onResolve: (objectId: string, resolution: ConflictResolution) => void;
}

const TASK_STATUS = {
  'NEEDS-ACTION': 'Not started',
  'IN-PROCESS': 'In progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
} as const;

function formatDate(utcMs: number | null, isAllDay: boolean, timezone: string, timeFormat: TimeFormat) {
  if (utcMs === null) return null;
  const zone = isAllDay ? 'UTC' : timezone;
  const date = new Intl.DateTimeFormat(getLocale(), {
    timeZone: zone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
  }).format(utcMs);
  return isAllDay ? date : `${date}, ${formatTimeInTimezone(utcMs, zone, timeFormat)}`;
}

export function ConflictModal(props: ConflictModalProps) {
  return props.isOpen ? <ConflictDialog {...props} /> : null;
}

function ConflictDialog({
  conflicts,
  timezone,
  resolvingObjectId,
  errorMessage,
  onClose,
  onRetry,
  onResolve,
}: ConflictModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby='conflicts-title'
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className='w-[min(48rem,94vw)] max-w-none rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/50'
    >
      <div className='flex max-h-[85vh] flex-col'>
        <div className='px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-amber-50/70'>
          <div className='flex items-center gap-2 text-amber-900'>
            <AlertTriangle aria-hidden='true' className='w-4 h-4 text-amber-600' />
            <h2 id='conflicts-title' className='text-sm font-semibold'>{t('Sync Conflicts ({count})', { count: conflicts.length })}</h2>
          </div>
          <button
            type='button'
            onClick={onClose}
            aria-label={t('Close conflicts modal')}
            className='p-2 rounded-lg text-slate-500 hover:text-slate-700 hover:bg-white/80'
          >
            <X aria-hidden='true' className='w-4 h-4' />
          </button>
        </div>

        <div className='p-4 sm:p-5 overflow-y-auto space-y-4'>
          {errorMessage && (
            <div role='alert' className='rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700'>
              {errorMessage}
            </div>
          )}

          {conflicts.length === 0 ? (
            <div className='py-10 flex flex-col items-center justify-center text-slate-500 gap-2'>
              <CheckCircle2 aria-hidden='true' className='w-8 h-8 text-emerald-500' />
              <p className='text-sm font-medium text-slate-700'>{t('All conflicts resolved')}</p>
            </div>
          ) : (
            <>
              <p className='text-xs text-slate-600'>
                {t('These items changed on the CalDAV server before your change was saved. Choose what to keep.')}
              </p>
              {conflicts.map((conflict) => (
                <ConflictCard
                  key={conflict.objectId}
                  conflict={conflict}
                  timezone={timezone}
                  isBusy={resolvingObjectId === conflict.objectId}
                  disabled={resolvingObjectId !== null}
                  onRetry={onRetry}
                  onResolve={(resolution) => onResolve(conflict.objectId, resolution)}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

interface ConflictCardProps {
  conflict: ConflictDto;
  timezone: string;
  isBusy: boolean;
  disabled: boolean;
  onRetry: () => void;
  onResolve: (resolution: ConflictResolution) => void;
}

function ConflictCard({ conflict, timezone, isBusy, disabled, onRetry, onResolve }: ConflictCardProps) {
  const title = conflict.localSummary || conflict.remoteSummary || conflict.uid;
  const state = conflict.remoteState ?? (conflict.remoteIcs ? 'present' : 'unknown');
  const differences = conflict.differences ?? [];
  const series = conflict.local?.isSeries || conflict.remote?.isSeries;
  const secondary = 'inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-medium text-slate-700';
  const spinner = isBusy && <Loader2 aria-hidden='true' className='w-3.5 h-3.5 animate-spin' />;

  return (
    <section
      aria-label={title}
      aria-busy={isBusy}
      className='rounded-xl border border-slate-200 bg-slate-50/60 p-3 sm:p-4 space-y-3'
    >
      <div className='flex items-center gap-2 min-w-0'>
        <span className='shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 text-slate-700'>
          {conflict.componentType === 'VTODO' ? t('Task') : t('Event')}
        </span>
        <h3 className='text-sm font-semibold text-slate-900 truncate'>{title}</h3>
      </div>

      <div className='grid grid-cols-1 md:grid-cols-2 gap-3 text-xs'>
        <VersionPanel heading={t('Your Local Version')} version={conflict.local} ics={conflict.localIcs}
          conflict={conflict} timezone={timezone} className='border-blue-200' headingClassName='text-blue-900' />
        {state === 'present' ? (
          <VersionPanel heading={t('Remote Server Version')} version={conflict.remote} ics={conflict.remoteIcs}
            conflict={conflict} timezone={timezone} className='border-amber-200' headingClassName='text-amber-900' />
        ) : (
          <div role='group' aria-label={t('Remote Server Version')} className='rounded-lg border border-amber-200 bg-white p-3 space-y-2'>
            <h4 className='font-semibold text-amber-900'>{t('Remote Server Version')}</h4>
            {state === 'deleted' ? (
              <>
                <p className='font-semibold text-slate-900'>{t('Deleted on the server')}</p>
                <p className='text-slate-600'>
                  {t('Keep your version to create it on the server again, or accept the deletion to remove it here too.')}
                </p>
              </>
            ) : (
              <>
                <p className='text-slate-700'>{t('The server version could not be loaded. It may have been changed or deleted.')}</p>
                <button type='button' onClick={onRetry} disabled={disabled} className={secondary}>{t('Check again')}</button>
              </>
            )}
          </div>
        )}
      </div>

      {state === 'present' && conflict.hiddenDifferences && (
        <p className='rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900'>
          {series
            ? t('The versions also differ in something not shown above, such as individual occurrences, repetition or reminders. Compare the .ics sources.')
            : t('The versions also differ in something not shown above, such as reminders or timezone. Compare the .ics sources.')}
        </p>
      )}
      {state === 'present' && !conflict.hiddenDifferences && differences.length === 0 && (
        <p className='text-xs text-slate-600'>{t('Both versions have the same content.')}</p>
      )}

      <div className='flex flex-col sm:flex-row sm:flex-wrap sm:justify-end gap-2 pt-1'>
        <button type='button' disabled={disabled || state === 'unknown'} onClick={() => onResolve('keep_remote')} className={secondary}>
          {spinner}
          {state === 'deleted' ? t('Accept Deletion (Delete Local Copy)') : t('Keep Remote (Discard Local)')}
        </button>
        {state === 'present' && (
          <button type='button' disabled={disabled} onClick={() => onResolve('keep_both')} className={secondary}
            title={t('Keeps the server version and saves yours as a separate copy.')}>
            {spinner}
            {t('Keep Both (Save Mine as a Copy)')}
          </button>
        )}
        <button
          type='button'
          disabled={disabled || state === 'unknown'}
          onClick={() => onResolve('keep_local')}
          className='inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-xs font-medium text-white'
        >
          {spinner}
          {state === 'deleted' ? t('Keep Local (Create Again on Server)') : t('Keep Local (Overwrite Server)')}
        </button>
      </div>
    </section>
  );
}

interface VersionPanelProps {
  heading: string;
  version: ConflictVersion | null | undefined;
  ics: string | null;
  conflict: ConflictDto;
  timezone: string;
  className: string;
  headingClassName: string;
}

function VersionPanel({ heading, version, ics, conflict, timezone, className, headingClassName }: VersionPanelProps) {
  const { timeFormat } = useDisplayPreferences();
  const rows: Array<[ConflictField, string, string | null]> = [];
  if (version) {
    rows.push(['summary', t('Title'), version.summary || t('(No title)')]);
    if (conflict.componentType === 'VEVENT') {
      const end = version.isAllDay && version.startAtUtc !== null && version.endAtUtc !== null
        // All-day ends are exclusive. Show the last day instead.
        ? Math.max(version.startAtUtc, version.endAtUtc - 1) : version.endAtUtc;
      rows.push(
        ['start', t('Starts'), formatDate(version.startAtUtc, version.isAllDay, timezone, timeFormat)],
        ['end', t('Ends'), formatDate(end, version.isAllDay, timezone, timeFormat)],
      );
    } else {
      const status = version.status && t(TASK_STATUS[version.status]);
      rows.push(
        ['due', t('Due date'), formatDate(version.dueAtUtc, version.dueIsAllDay, timezone, timeFormat)],
        ['status', t('Status'), status && version.percentComplete ? `${status} (${version.percentComplete}%)` : status],
      );
    }
    rows.push(['location', t('Location'), version.location], ['description', t('Description'), version.description]);
    if (conflict.local?.isSeries || conflict.remote?.isSeries) {
      rows.push(['series', t('Recurring series'),
        version.isSeries ? tn('series exceptions', version.exceptionCount) : t('Does not repeat')]);
    }
  }

  return (
    <div role='group' aria-label={heading} className={`min-w-0 rounded-lg border bg-white p-3 space-y-2 ${className}`}>
      <h4 className={`font-semibold ${headingClassName}`}>{heading}</h4>
      {version ? (
        <dl className='space-y-1.5'>
          {rows.map(([field, label, value]) => {
            const differs = conflict.differences?.includes(field);
            return (
              <div key={field} className={differs ? 'rounded border-l-2 border-amber-500 bg-amber-50 px-2 py-1' : 'px-2'}>
                <dt className='text-[11px] text-slate-500'>
                  {label}
                  {differs && <strong className='ml-1.5 text-amber-900'>{t('(different)')}</strong>}
                </dt>
                <dd className='whitespace-pre-wrap break-words text-slate-800'>{value || '—'}</dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <p className='text-slate-700'>{t('This version cannot be read. Check its .ics source.')}</p>
      )}
      {ics && (
        <details className='text-[11px] text-slate-500'>
          <summary className='cursor-pointer py-1 hover:text-slate-700'>{t('Inspect raw .ics')}</summary>
          <pre tabIndex={0} className='mt-1.5 p-2 rounded bg-gray-950 text-gray-100 text-[10px] overflow-auto max-h-40'>
            {ics}
          </pre>
        </details>
      )}
    </div>
  );
}
