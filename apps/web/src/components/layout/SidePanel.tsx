import { t } from '../../lib/i18n';
import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { X } from 'lucide-react';

// Keep both rails docked only when the seven-day grid has room between them.
const desktop = window.matchMedia('(min-width: 1280px)');
function subscribe(notify: () => void) {
  desktop.addEventListener('change', notify);
  return () => desktop.removeEventListener('change', notify);
}

export function useDockedPanels() {
  return useSyncExternalStore(subscribe, () => desktop.matches);
}

interface SidePanelProps {
  title: 'Calendars' | 'Tasks';
  docked: boolean;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}

export function SidePanel({ title, docked, open, onClose, children }: SidePanelProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  // The dialog must still be attached when close() restores focus to the opener.
  useLayoutEffect(() => {
    const panel = dialog.current;
    if (!panel || !open || docked) return;
    const opener = document.activeElement;
    panel.showModal();
    return () => {
      panel.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, docked]);

  if (!open) return null;
  if (docked) return <>{children}</>;

  // Native modality traps focus, makes the calendar inert and restores focus on close.
  return (
    <dialog
      ref={dialog}
      aria-label={t(title)}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={'m-0 h-dvh max-h-none w-80 max-w-[94vw] bg-white p-0 text-slate-900 shadow-xl backdrop:bg-black/40 ' +
        (title === 'Tasks' ? 'ml-auto' : 'mr-auto')}
    >
      <div className='flex h-full flex-col'>
        <div className='flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-2'>
          <h2 className='font-semibold'>{t(title)}</h2>
          <button type='button' aria-label={t(title === 'Tasks' ? 'Close tasks' : 'Close calendars')} onClick={onClose}
            className='rounded-lg p-2 text-slate-600 hover:bg-slate-100'>
            <X className='h-5 w-5' />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
