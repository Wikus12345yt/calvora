import { useEffect } from 'react';
import type { AppView } from '../lib/datetime';

export interface KeyboardShortcutsOptions {
  enabled: boolean;
  onSearch: () => void;
  onNewEvent: () => void;
  onToday: () => void;
  onSwitchView: (view: AppView) => void;
  onPrevious?: () => void;
  onNext?: () => void;
  /** Return true when there was something to copy or paste; otherwise the browser handles the keys. */
  onCopy?: () => boolean;
  onPaste?: () => boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function useKeyboardShortcuts(options: KeyboardShortcutsOptions): void {
  const { enabled, onSearch, onNewEvent, onToday, onSwitchView, onPrevious, onNext, onCopy, onPaste } = options;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || isEditableTarget(event.target)) return;
      const key = event.key.toLowerCase();
      const modifier = event.metaKey || event.ctrlKey;
      if (!event.shiftKey && (modifier ? key === 'k' : key === '/')) {
        event.preventDefault();
        if (!event.repeat) onSearch();
        return;
      }
      if (modifier) {
        const action = event.shiftKey ? undefined : key === 'c' ? onCopy : key === 'v' ? onPaste : undefined;
        // Selected text belongs to the browser's own clipboard.
        if (action && !event.repeat && (window.getSelection()?.isCollapsed ?? true) && action()) event.preventDefault();
        return;
      }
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
        case 'a':
          event.preventDefault();
          onSwitchView('agenda');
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
  }, [enabled, onSearch, onNewEvent, onToday, onSwitchView, onPrevious, onNext, onCopy, onPaste]);
}
