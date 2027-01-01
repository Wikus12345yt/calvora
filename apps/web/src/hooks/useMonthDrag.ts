import { useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react';
import type { EventOccurrenceDto } from '@calvora/shared';
import { moveEventByDays, type EventTimes } from '../lib/dnd';

interface MonthDrag {
  pointerId: number;
  x: number;
  y: number;
  event: EventOccurrenceDto;
  dateKey: string;
  moved: boolean;
}

// Pointer capture keeps the original event as the target, so look up the day under the pointer.
function dayAt(x: number, y: number): string | null {
  return document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-month-date]')?.dataset.monthDate ?? null;
}

export function useMonthDrag(
  timezone: string,
  onChangeEventTime: (event: EventOccurrenceDto, times: EventTimes) => void,
  onSelectEvent: (event: EventOccurrenceDto) => void,
) {
  const [dropDateKey, setDropDateKey] = useState<string | null>(null);
  const pointer = useRef<MonthDrag | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    const cancel = () => {
      pointer.current = null;
      setDropDateKey(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('blur', cancel);
      pointer.current = null;
    };
  }, []);

  function eventHandlers(
    event: EventOccurrenceDto,
    dateKey: string,
    movable: boolean,
  ): ButtonHTMLAttributes<HTMLButtonElement> {
    const stop = () => {
      pointer.current = null;
      setDropDateKey(null);
    };
    return {
      onPointerDown(e) {
        if (e.button !== 0 || !e.isPrimary) return;
        suppressClick.current = false;
        if (!movable) return;
        pointer.current = { event, dateKey, pointerId: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove(e) {
        const drag = pointer.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
        drag.moved = true;
        suppressClick.current = true;
        setDropDateKey(dayAt(e.clientX, e.clientY));
      },
      onPointerUp(e) {
        const drag = pointer.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        stop();
        const target = drag.moved ? dayAt(e.clientX, e.clientY) : null;
        if (!target || target === drag.dateKey) return;
        onChangeEventTime(drag.event, moveEventByDays(drag.event, drag.dateKey, target, timezone));
      },
      onLostPointerCapture: stop,
      onPointerCancel: stop,
      onClick(e) {
        if (e.detail === 0 || !suppressClick.current) onSelectEvent(event);
        suppressClick.current = false;
      },
    };
  }

  return { dropDateKey, eventHandlers };
}
