import { useRef, type HTMLAttributes, type TouchEvent } from 'react';
import { swipeDirection, type SwipeArea, type SwipePoint } from '../lib/swipe';

/** Largest horizontal scroll range between the touched element and the calendar area. */
function scrollArea(target: Element, root: Element): SwipeArea {
  const area = { viewportWidth: window.innerWidth, scrollLeft: 0, scrollRight: 0 };
  for (let el: Element | null = target; el && root.contains(el); el = el.parentElement) {
    const room = el.scrollWidth - el.clientWidth;
    if (room <= 0 || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
    area.scrollLeft = Math.max(area.scrollLeft, el.scrollLeft);
    area.scrollRight = Math.max(area.scrollRight, room - el.scrollLeft);
  }
  return area;
}

/**
 * Touch handlers that change the period on a horizontal swipe. Mouse input sends no touch events.
 * The period changes without animation, so there is no motion to reduce.
 */
export function useSwipeNavigation(onNavigate: (direction: 'prev' | 'next') => void): HTMLAttributes<HTMLElement> {
  const swipe = useRef<{ path: SwipePoint[]; area: SwipeArea } | null>(null);
  const cancel = () => { swipe.current = null; };
  const add = (e: TouchEvent) => {
    const { clientX: x, clientY: y } = e.changedTouches[0]!;
    swipe.current?.path.push({ x, y, time: e.timeStamp });
  };

  return {
    onTouchStart(e) {
      cancel();
      const target = e.target as Element;
      // Draggable events opt out of browser panning with touch-none; a zoomed page is panned by the browser.
      if (e.touches.length !== 1 || !e.currentTarget.contains(target) || (window.visualViewport?.scale ?? 1) > 1.01 ||
        target.closest('.touch-none, dialog, [role=dialog], input, select, textarea')) return;
      swipe.current = { path: [], area: scrollArea(target, e.currentTarget) };
      add(e);
    },
    onTouchMove: add,
    onTouchEnd(e) {
      add(e);
      const done = swipe.current;
      cancel();
      if (!done || window.getSelection()?.isCollapsed === false) return;
      const direction = swipeDirection(done.path, done.area);
      if (direction) onNavigate(direction);
    },
    onTouchCancel: cancel,
  };
}
