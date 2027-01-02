import { t } from '../../lib/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Loader2 } from 'lucide-react';
import { ApiClientError, calendarsApi } from '../../api/client';
import { queryKeys } from '../../api/queries';
import { errorText } from '../../lib/errors';

type ExportTarget =
  | { kind: 'calendar'; calendarId: string; displayName: string }
  | { kind: 'event'; calendarId: string; objectId: string; recurring: boolean };

interface IcsExportButtonProps {
  target: ExportTarget;
  disabled?: boolean;
}

export function IcsExportButton({ target, disabled }: IcsExportButtonProps) {
  const client = useQueryClient();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const objectId = target.kind === 'event' ? target.objectId : undefined;
  const label = target.kind === 'calendar'
    ? t('Export {name} as .ics', { name: target.displayName })
    : target.recurring ? t('Export entire series as .ics') : t('Export event as .ics');

  // Session changes unmount the workspace. A late response must not start a download.
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [target.calendarId, objectId]);

  async function download() {
    if (disabled || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError(null);
    setPending(true);
    try {
      const file = await calendarsApi.exportIcs(target.calendarId, objectId, controller.signal);
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      try {
        link.href = url;
        link.download = `calvora-${target.kind}.ics`;
        link.hidden = true;
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        // Let the browser consume the object URL before releasing its private data.
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiClientError && err.status === 401) {
        void client.invalidateQueries({ queryKey: queryKeys.session });
      }
      setError(err instanceof ApiClientError ? errorText(err) : t('Download failed. Please try again.'));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return (
    <>
      <button type='button' aria-label={label} aria-busy={pending}
        title={target.kind === 'event' ? t('{label} (last saved version)', { label }) : label}
        disabled={disabled || pending} onClick={() => void download()}
        className='shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100 disabled:opacity-50'>
        {pending ? <Loader2 aria-hidden='true' className='h-4 w-4 animate-spin' />
          : <Download aria-hidden='true' className='h-4 w-4' />}
      </button>
      {error && (
        <p role='alert' className='order-last mt-1 basis-full rounded-lg bg-red-50 p-2 text-xs text-red-800'>
          {error}
        </p>
      )}
    </>
  );
}
