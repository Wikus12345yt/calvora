import {
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type DragEvent,
  type HTMLAttributes,
} from 'react';
import type { EventOccurrenceDto } from '@calvora/shared';
import {
  computeDroppedTodoRange,
  computeMovedEventRange,
  computeResizedEventRange,
  getActiveDraggedTodo,
  HOUR_HEIGHT,
  parseDraggedTodo,
  setActiveDraggedTodo,
  TODO_DRAG_MIME,
  yToSnappedMinutes,
  type ComputedTimeRange,
  type DraggedTodoPayload,
} from '../lib/dnd';

interface Preview {
  dateKey: string;
  range: ComputedTimeRange;
}

interface PointerDrag {
  pointerId: number;
  x: number;
  y: number;
  offsetY: number;
  event: EventOccurrenceDto;
  dateKey: string;
  startMinutes: number;
  resize: boolean;
  moved: boolean;
}

function pointerPreview(drag: PointerDrag, x: number, y: number, timezone: string): Preview | null {
  // Pointer capture keeps the original event as the target even when crossing days.
  const column = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-grid-date]');
  const dateKey = column?.dataset.gridDate;
  if (!column || !dateKey || (drag.resize && dateKey !== drag.dateKey)) return null;

  const relativeY = y - column.getBoundingClientRect().top - drag.offsetY;
  const range = drag.resize
    ? computeResizedEventRange({
        startUtcMs: drag.event.startUtcMs,
        startMinutesOnDay: drag.startMinutes,
        dateKey,
        targetEndMinutes: relativeY * 60 / HOUR_HEIGHT,
        timezone,
      })
    : computeMovedEventRange({
        originalStartMs: drag.event.startUtcMs,
        originalEndMs: drag.event.endUtcMs,
        targetDateKey: dateKey,
        targetStartMinutes: yToSnappedMinutes(relativeY),
        timezone,
      });
  return { dateKey, range };
}

function taskRange(e: DragEvent<HTMLDivElement>, dateKey: string, todo: DraggedTodoPayload, timezone: string) {
  return computeDroppedTodoRange({
    targetDateKey: dateKey,
    targetStartMinutes: yToSnappedMinutes(e.clientY - e.currentTarget.getBoundingClientRect().top),
    estimatedMinutes: todo.estimatedMinutes,
    timezone,
  });
}

export function useTimeGridDrag(
  timezone: string,
  onChangeEventTime: (event: EventOccurrenceDto, range: ComputedTimeRange) => void,
  onDropTodo: (todo: DraggedTodoPayload, range: ComputedTimeRange) => void,
  onSelectEvent: (event: EventOccurrenceDto) => void,
) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const pointer = useRef<PointerDrag | null>(null);
  const suppressClick = useRef(false);

  useEffect(() => {
    const cancel = () => {
      if (pointer.current?.moved) suppressClick.current = true;
      pointer.current = null;
      setActiveDraggedTodo(null);
      setPreview(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel();
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('dragend', cancel);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('dragend', cancel);
      window.removeEventListener('blur', cancel);
      pointer.current = null;
      setActiveDraggedTodo(null);
    };
  }, []);

  function eventHandlers(
    event: EventOccurrenceDto,
    dateKey: string,
    startMinutes: number,
    editable: boolean,
  ): ButtonHTMLAttributes<HTMLButtonElement> {
    return {
      onPointerDown(e) {
        if (e.button !== 0 || !e.isPrimary) return;
        suppressClick.current = false;
        if (!editable) return;
        const resize = e.target instanceof Element && Boolean(e.target.closest('[data-resize]'));
        const rect = e.currentTarget.getBoundingClientRect();
        pointer.current = {
          event, dateKey, startMinutes, resize,
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          offsetY: e.clientY - (resize ? rect.bottom + 1 : rect.top - 1),
          moved: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerMove(e) {
        const drag = pointer.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
        drag.moved = true;
        suppressClick.current = true;
        const next = pointerPreview(drag, e.clientX, e.clientY, timezone);
        setPreview((prev) => prev?.dateKey === next?.dateKey &&
          prev?.range.startUtcMs === next?.range.startUtcMs &&
          prev?.range.endUtcMs === next?.range.endUtcMs ? prev : next);
      },
      onPointerUp(e) {
        const drag = pointer.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        pointer.current = null;
        setPreview(null);
        if (!drag.moved) return;
        const result = pointerPreview(drag, e.clientX, e.clientY, timezone);
        if (!result) return;
        const { range } = result;
        if (range.startUtcMs === drag.event.startUtcMs && range.endUtcMs === drag.event.endUtcMs) return;
        onChangeEventTime(drag.event, range);
      },
      onLostPointerCapture(e) {
        if (pointer.current?.pointerId !== e.pointerId) return;
        pointer.current = null;
        setPreview(null);
      },
      onPointerCancel() {
        pointer.current = null;
        setPreview(null);
      },
      onClick(e) {
        e.stopPropagation();
        if (e.detail === 0 || !suppressClick.current) onSelectEvent(event);
        suppressClick.current = false;
      },
    };
  }

  function columnHandlers(dateKey: string): HTMLAttributes<HTMLDivElement> {
    return {
      onDragOver(e) {
        const todo = getActiveDraggedTodo();
        if (!todo || !e.dataTransfer.types.includes(TODO_DRAG_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        const range = taskRange(e, dateKey, todo, timezone);
        setPreview((prev) => prev?.dateKey === dateKey && prev.range.startUtcMs === range.startUtcMs
          ? prev : { dateKey, range });
      },
      onDragLeave(e) {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        setPreview((prev) => prev?.dateKey === dateKey ? null : prev);
      },
      onDrop(e) {
        const todo = getActiveDraggedTodo();
        if (!todo || !e.dataTransfer.types.includes(TODO_DRAG_MIME)) return;
        e.preventDefault();
        setPreview(null);
        setActiveDraggedTodo(null);
        const parsed = parseDraggedTodo(e.dataTransfer);
        if (!parsed || parsed.uid !== todo.uid || parsed.calendarId !== todo.calendarId) return;
        onDropTodo(todo, taskRange(e, dateKey, todo, timezone));
      },
    };
  }

  return { preview, eventHandlers, columnHandlers };
}
