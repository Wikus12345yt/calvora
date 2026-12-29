import { useEffect } from 'react';
import type { CalendarView } from '@calvora/shared';

export interface KeyboardShortcutsOptions {
  enabled: boolean;
  onNewEvent: () => void;
  onToday: () => void;
  onSwitchView: (view: CalendarView) => void;
  onPrevious?: () => void;
  onNext?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function useKeyboardShortcuts(options: KeyboardShortcutsOptions): void {
  const { enabled, onNewEvent, onToday, onSwitchView, onPrevious, onNext } = options;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      const key = event.key.toLowerCase();
      switch (key) {
        case 'n':
          event.preventDefault();
          onNewEvent();
          break;
        case 't':
          event.preventDefault();
          onToday();
          break;
        case 'd':
          event.preventDefault();
          onSwitchView('day');
          break;
        case 'w':
          event.preventDefault();
          onSwitchView('week');
          break;
        case 'm':
          event.preventDefault();
          onSwitchView('month');
          break;
        case 'j':
          if (onNext) {
            event.preventDefault();
            onNext();
          }
          break;
        case 'k':
          if (onPrevious) {
            event.preventDefault();
            onPrevious();
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, onNewEvent, onToday, onSwitchView, onPrevious, onNext]);
}
