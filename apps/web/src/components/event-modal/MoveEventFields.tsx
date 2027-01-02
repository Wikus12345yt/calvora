import { useState } from 'react';
import type { CalendarDto } from '@calvora/shared';
import { ApiClientError } from '../../api/client';
import { t } from '../../lib/i18n';
import type { MessageKey } from '../../lib/messages';

const MOVE_ERRORS: Record<string, MessageKey> = {
  MOVE_NOT_SYNCED: 'This event has unsynchronized changes or a conflict. Resolve it before moving.',
  MOVE_MEETING: 'A meeting with participants cannot be moved, because the server could send cancellations or new invitations.',
  MOVE_TARGET_EXISTS: 'The target calendar already contains this event. Nothing was moved.',
  MOVE_TARGET_UNVERIFIED: 'Could not check the target calendar for this event. Nothing was moved.',
  MOVE_TARGET_REFUSED: 'The target calendar did not accept the event. Nothing was moved.',
  MOVE_UNCONFIRMED: 'The copy could not be confirmed. The original was kept, but a copy may also exist in the target calendar.',
  MOVE_SOURCE_CHANGED: 'The event changed on the server. Nothing was moved. Synchronize and try again.',
  MOVE_SOURCE_REFUSED: 'The source calendar did not allow removing the event. Nothing was moved.',
  MOVE_PARTIAL: 'The original could not be removed, so the event may now be in both calendars.',
};

export function moveErrorText(error: unknown): string | null {
  const key = error instanceof ApiClientError ? MOVE_ERRORS[error.code] : undefined;
  return key ? t(key) : null;
}

interface MoveEventFieldsProps {
  targets: CalendarDto[];
  isRecurring: boolean;
  synced: boolean;
  disabled: boolean;
  onMove: (target: CalendarDto) => void;
}

export function MoveEventFields({ targets, isRecurring, synced, disabled, onMove }: MoveEventFieldsProps) {
  const [targetId, setTargetId] = useState('');
  const target = targets.find((c) => c.id === targetId);
  if (targets.length === 0) return null;
  return (
    <div>
      <div className='flex items-end gap-2'>
        <label className='min-w-0 flex-1 text-xs font-medium text-slate-600 space-y-1'>
          <span>{t('Move to another calendar')}</span>
          <select
            aria-label={t('Move to another calendar')}
            disabled={disabled || !synced}
            value={target ? targetId : ''}
            onChange={(e) => setTargetId(e.target.value)}
            className='block w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-brand-500'
          >
            <option value=''>{t('Select a calendar')}</option>
            {targets.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
          </select>
        </label>
        <button
          type='button'
          disabled={disabled || !synced || !target}
          onClick={() => target && onMove(target)}
          className='px-3 py-2 rounded-lg text-xs font-medium border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50'
        >
          {t('Move')}
        </button>
      </div>
      {!synced ? (
        <p className='mt-1 text-[11px] text-slate-500'>{t('Resolve the conflict before moving this event.')}</p>
      ) : isRecurring && (
        <p className='mt-1 text-[11px] text-slate-500'>{t('A series always moves as a whole, including changed occurrences.')}</p>
      )}
    </div>
  );
}
