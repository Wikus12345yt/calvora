import { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { ApiClientError } from '../../api/client';
import type { useUndoDeleteMutation } from '../../api/queries';
import { errorText } from '../../lib/errors';
import { t } from '../../lib/i18n';

const VISIBLE_MS = 10_000;

export interface UndoOffer {
  token: string;
  name: string;
}

interface UndoNoticeProps {
  offer: UndoOffer | null;
  undo: ReturnType<typeof useUndoDeleteMutation>;
  onClose: () => void;
  onRestored: (offer: UndoOffer) => void;
}

/** Stays mounted while empty, because screen readers announce only changes inside an existing live region. */
export function UndoNotice({ offer, undo, onClose, onRestored }: UndoNoticeProps) {
  const [held, setHeld] = useState(false);
  const [failed, setFailed] = useState<{ token: string; text: string; final: boolean } | null>(null);
  const error = failed?.token === offer?.token ? failed : null;

  useEffect(() => setHeld(false), [offer]);
  // Reaching the button must not be a race: the time starts again after focus or the pointer leaves.
  useEffect(() => {
    if (!offer || held || undo.isPending) return;
    const timer = window.setTimeout(onClose, VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [offer, held, undo.isPending, error, onClose]);

  function restore(target: UndoOffer) {
    const { token } = target;
    if (undo.isPending) return;
    setFailed(null);
    undo.mutate(token, {
      onSuccess: () => onRestored(target),
      onError: (err) => setFailed({
        token,
        text: errorText(err),
        // The token survives a server or network failure, so the same button tries again.
        final: err instanceof ApiClientError && err.status < 500,
      }),
    });
  }

  return (
    <div aria-live='polite' className='shrink-0'>
      {offer && (
        <div
          onFocus={() => setHeld(true)}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHeld(false); }}
          onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}
          className={'flex items-center gap-2 border-b px-4 py-1 text-xs ' + (error
            ? 'bg-red-50 border-red-200 text-red-800' : 'bg-brand-50 border-brand-200 text-brand-800')}>
          <span className='min-w-0 flex-1 line-clamp-3 [overflow-wrap:anywhere]'>
            {error ? t('Could not undo: {error}', { error: error.text }) : t('Deleted "{name}".', { name: offer.name })}
          </span>
          {!error?.final && (
            <button type='button' aria-disabled={undo.isPending} onClick={() => restore(offer)}
              className='flex shrink-0 items-center gap-1 rounded-lg px-3 py-2 font-semibold underline hover:bg-black/5'>
              {undo.isPending && <Loader2 aria-hidden='true' className='h-3.5 w-3.5 animate-spin' />}
              {t('Undo')}
            </button>
          )}
          <button type='button' aria-label={t('Dismiss undo')} onClick={onClose}
            className='shrink-0 rounded p-2 hover:bg-black/5'>
            <X className='h-3.5 w-3.5' />
          </button>
        </div>
      )}
    </div>
  );
}
