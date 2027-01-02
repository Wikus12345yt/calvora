import { t, tn } from '../../lib/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { ICS_IMPORT_MAX_BYTES, ICS_IMPORT_MAX_RESOURCES, type CalendarDto } from '@calvora/shared';
import { ApiClientError } from '../../api/client';
import { useIcsImport } from '../../api/queries';
import { errorText, serverText } from '../../lib/errors';
import { calendarLabel } from '../../lib/calendars';

interface IcsImportDialogProps {
  calendars: CalendarDto[];
  sessionId: string;
  onClose: () => void;
}

const statusLabels = {
  ready: 'Ready', duplicate: 'Duplicate', imported: 'Imported',
  failed: 'Rejected', unconfirmed: 'Unconfirmed', skipped: 'Not sent',
} as const;

export function IcsImportDialog({ calendars, sessionId, onClose }: IcsImportDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  const [calendarId, setCalendarId] = useState('');
  const [ics, setIcs] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const { preview, confirm } = useIcsImport(sessionId);
  const destination = calendars.find(calendar => calendar.id === calendarId);
  const unavailable = Boolean(calendarId && !destination);
  const reviewed = destination ? preview.data : undefined;
  const ready = reviewed?.items.filter(item => item.status === 'ready').length ?? 0;
  const result = confirm.data;
  const items = result?.items ?? reviewed?.items;
  const incomplete = result?.items.some(item => item.status !== 'imported' && item.status !== 'duplicate');
  const busy = reading || preview.isPending || confirm.isPending;
  const canPreview = Boolean(destination && ics && !busy && !fileError && !result);
  const error = confirm.error ?? preview.error;
  const message = error instanceof ApiClientError ? errorText(error) : confirm.isError
    ? t('Could not confirm the import. Sync and check the destination before trying again.')
    : preview.isError ? t('Could not load a preview. Check your connection and try again.') : null;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => {
      active.current?.abort();
      modal.close();
    };
  }, []);

  function resetReview() {
    active.current?.abort();
    preview.reset();
    confirm.reset();
  }

  async function selectFile(file: File | undefined) {
    resetReview();
    setIcs('');
    setFileError(null);
    setReading(false);
    if (!file) return;
    if (!file.size || file.size > ICS_IMPORT_MAX_BYTES) {
      setFileError(t('Choose a non-empty .ics file of at most 256 KiB.'));
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setReading(true);
    try {
      const bytes = await file.arrayBuffer();
      if (controller.signal.aborted) return;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!text.trim()) setFileError(t('The selected file is empty.'));
      else setIcs(text);
    } catch {
      if (!controller.signal.aborted) setFileError(t('Cannot read this file. Select a UTF-8 .ics file.'));
    } finally {
      if (!controller.signal.aborted) setReading(false);
    }
  }

  function showPreview() {
    if (!canPreview || !destination) return;
    resetReview();
    const controller = new AbortController();
    active.current = controller;
    preview.mutate({ id: destination.id, ics, signal: controller.signal });
  }

  function submitImport() {
    if (!canPreview || !destination || !reviewed || !ready) return;
    // Confirm only the exact file and destination that the user reviewed.
    confirm.mutate({ id: destination.id, payload: { ics, previewToken: reviewed.previewToken } });
    preview.reset();
  }

  return (
    <dialog ref={dialog} aria-labelledby='ics-import-title'
      onCancel={event => {
        event.preventDefault();
        if (!confirm.isPending) onClose();
      }}
      className='max-h-[92dvh] w-[min(34rem,94vw)] overflow-y-auto rounded-2xl bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/40'>
      <div className='min-w-0 space-y-4 p-4 sm:p-5' aria-busy={busy}>
        <h2 id='ics-import-title' className='text-lg font-semibold'>{t('Import .ics')}</h2>
        {!result && !confirm.isPending && (
          <>
            <div>
              <label htmlFor='ics-destination' className='block text-sm font-medium'>{t('Destination calendar')}</label>
              <select id='ics-destination' value={destination?.id ?? ''} disabled={busy}
                className='mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm'
                onChange={event => { resetReview(); setCalendarId(event.target.value); }}>
                <option value='' disabled>{t('Choose a writable calendar')}</option>
                {calendars.map(calendar => (
                  <option key={calendar.id} value={calendar.id}>
                    {calendarLabel(calendar)}{calendars.some(other => other.id !== calendar.id && other.displayName === calendar.displayName) ? ` — ${calendar.href}` : ''}
                  </option>
                ))}
              </select>
              {destination && !destination.visible && (
                <p className='mt-1 text-xs text-slate-600'>{t('This calendar is hidden in the current view.')}</p>
              )}
            </div>
            <div>
              <label htmlFor='ics-file' className='block text-sm font-medium'>{t('iCalendar file')}</label>
              <input id='ics-file' type='file' accept='.ics,text/calendar' disabled={busy}
                aria-describedby='ics-file-hint' aria-invalid={Boolean(fileError)}
                className='mt-1 block w-full min-w-0 max-w-full truncate rounded-lg border border-slate-300 p-2 text-sm'
                onChange={event => void selectFile(event.target.files?.[0])} />
              <p id='ics-file-hint' className='mt-2 text-xs text-slate-600'>
                {t('UTF-8, up to 256 KiB and {count} events, series or tasks. Preview sends the file to Calvora without writing to CalDAV.', { count: ICS_IMPORT_MAX_RESOURCES })}
              </p>
            </div>
          </>
        )}
        <div role='status' className='text-sm text-slate-700'>
          {reading ? t('Reading file…') : preview.isPending ? t('Checking file…') : confirm.isPending
            ? t('Importing… Keep this window open.') : result
            ? t('{imported} imported · {duplicates} duplicates skipped', {
                imported: result.items.filter(item => item.status === 'imported').length,
                duplicates: result.items.filter(item => item.status === 'duplicate').length,
              })
            : reviewed ? (ready ? t('{count} ready to import. Existing UIDs will be skipped, never overwritten.', { count: ready }) : t('Nothing new to import. All items already exist.'))
            : t('Only import files you trust. Events may contain reminders and private notes.')}
        </div>
        {items && (
          <ul aria-label={result ? t('Import results') : t('Import preview')}
            className='max-h-[34dvh] divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200'>
            {items.map(item => (
              <li key={item.uid} className='p-3 text-sm [overflow-wrap:anywhere]'>
                <div className='flex flex-wrap items-start justify-between gap-2'>
                  <span className='min-w-0 flex-1 font-medium'>{item.summary || t('(Untitled)')}</span>
                  <span className='rounded-md bg-slate-100 px-2 py-1 text-xs font-medium'>{t(statusLabels[item.status])}</span>
                </div>
                <div className='mt-1 flex flex-wrap gap-2 text-xs text-slate-600'>
                  <span>{item.componentType === 'VEVENT' ? t('Event') : t('Task')}</span>
                  {item.overrides > 0 && <span>{tn('overrides', item.overrides)}</span>}
                </div>
                {'message' in item && item.message && <p className='mt-1 text-xs text-slate-700'>{serverText(item.message)}</p>}
              </li>
            ))}
          </ul>
        )}
        {(incomplete || (!result && !confirm.isPending && (unavailable || fileError || message))) && (
          <p role='alert' className='rounded-lg bg-red-50 p-3 text-sm text-red-800 [overflow-wrap:anywhere]'>
            {incomplete ? t('Import stopped. Confirmed items were kept. Sync before retrying.')
              : unavailable ? t('This calendar is no longer writable. Choose another destination.') : fileError || message}
          </p>
        )}
        <div className='flex flex-wrap justify-end gap-2 text-sm font-medium'>
          <button type='button' disabled={confirm.isPending} onClick={onClose}
            className='rounded-lg px-3 py-2 text-slate-700 hover:bg-slate-100 disabled:opacity-50'>
            {result ? t('Done') : t('Cancel')}
          </button>
          {!result && !confirm.isPending && !reviewed && (
            <button type='button' disabled={!canPreview} onClick={showPreview}
              className='rounded-lg bg-brand-600 px-4 py-2 text-white hover:bg-brand-700 disabled:opacity-50'>{t('Preview')}</button>
          )}
          {!result && reviewed && ready > 0 && (
            <button type='button' disabled={!canPreview} onClick={submitImport}
              className='rounded-lg bg-brand-600 px-4 py-2 text-white hover:bg-brand-700 disabled:opacity-50'>
              {tn('import items', ready)}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
