import { t } from '../../lib/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import { CALENDAR_NAME_MAX_LENGTH, CalendarDisplayNameSchema, type CalendarDto } from '@calvora/shared';
import { useSaveCalendarNameMutation } from '../../api/queries';
import { errorText } from '../../lib/errors';

export type CalendarNameTarget = 'new' | Pick<CalendarDto, 'id' | 'displayName'>;

interface CalendarNameDialogProps {
  target: CalendarNameTarget;
  calendars: CalendarDto[];
  sessionId: string;
  onClose: () => void;
}

export function CalendarNameDialog({ target, calendars, sessionId, onClose }: CalendarNameDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const creating = target === 'new';
  const [name, setName] = useState(creating ? '' : target.displayName);
  const save = useSaveCalendarNameMutation(sessionId);
  const parsed = CalendarDisplayNameSchema.safeParse(name);
  const current = creating ? undefined : calendars.find(cal => cal.id === target.id);
  // Refreshes can change permissions, but must never replace a draft or retarget it.
  const unavailable = !creating && (!current || current.readOnly);
  const canSubmit = !save.isPending && !unavailable && parsed.success && parsed.data !== current?.displayName;
  const invalid = name.length > 0 && !parsed.success;

  // Close while the dialog is still in the DOM so native focus restoration works.
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.focus();
    input.current?.select();
    return () => modal.close();
  }, []);

  return (
    <dialog ref={dialog} aria-labelledby='calendar-name-title'
      onCancel={event => {
        event.preventDefault();
        if (!save.isPending) onClose();
      }}
      className='w-[min(24rem,94vw)] rounded-2xl bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/40'>
      <form className='space-y-4 p-5' aria-busy={save.isPending} onSubmit={event => {
        event.preventDefault();
        if (!canSubmit || !parsed.success) return;
        save.mutate({ id: creating ? null : target.id, displayName: parsed.data }, { onSuccess: onClose });
      }}>
        <h2 id='calendar-name-title' className='text-lg font-semibold'>
          {creating ? t('New calendar') : t('Rename calendar')}
        </h2>
        <div>
          <label htmlFor='calendar-name' className='block text-sm font-medium'>{t('Calendar name')}</label>
          <input ref={input} id='calendar-name' required autoComplete='off' maxLength={CALENDAR_NAME_MAX_LENGTH}
            value={name} disabled={save.isPending} aria-invalid={invalid} aria-describedby='calendar-name-hint'
            className='mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm'
            onChange={event => {
              setName(event.target.value);
              if (save.isError) save.reset();
            }} />
          <p id='calendar-name-hint' className='mt-2 text-xs text-slate-600' aria-live='polite'>
            {invalid ? t('Enter a valid calendar name.') : creating
              ? t('Creates a calendar for events and tasks on your CalDAV server.')
              : t('Changes the name on your CalDAV server. Events and tasks stay in place.')}
          </p>
        </div>
        {(unavailable || save.isError) && (
          <p role='alert' className='rounded-lg bg-red-50 p-3 text-sm text-red-800'>
            {unavailable ? t('This calendar is no longer available for editing.') : errorText(save.error)}
          </p>
        )}
        <div className='flex justify-end gap-2 text-sm font-medium'>
          <button type='button' disabled={save.isPending} onClick={onClose}
            className='rounded-lg px-3 py-2 text-slate-700 hover:bg-slate-100'>{t('Cancel')}</button>
          <button type='submit' disabled={!canSubmit}
            className='rounded-lg bg-brand-600 px-4 py-2 text-white hover:bg-brand-700 disabled:opacity-50'>
            {save.isPending ? t('Saving…') : creating ? t('Create calendar') : t('Save name')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
