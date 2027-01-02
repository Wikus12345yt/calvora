export interface SwipePoint {
  x: number;
  y: number;
  /** Milliseconds. */
  time: number;
}

export interface SwipeArea {
  viewportWidth: number;
  /** How far the content under the finger could scroll each way when the touch began. */
  scrollLeft: number;
  scrollRight: number;
}

/** Touches starting here belong to the back and forward gestures of the browser or system. */
const EDGE = 30;
/** Movement needed to tell which way the finger goes. */
const SLOP = 10;
const MIN_DISTANCE = 60;
/** Slower movement is a long press or text selection. */
const MAX_DURATION = 700;

/** Period change for a finished one-finger touch, or null when it was not a clear horizontal swipe. */
export function swipeDirection(path: SwipePoint[], area: SwipeArea): 'prev' | 'next' | null {
  const start = path[0];
  const end = path[path.length - 1];
  if (!start || !end || start.x < EDGE || start.x > area.viewportWidth - EDGE) return null;
  if (end.time - start.time > MAX_DURATION) return null;

  const dx = end.x - start.x;
  const maxDy = Math.max(...path.map((point) => Math.abs(point.y - start.y)));
  if (Math.abs(dx) < MIN_DISTANCE || Math.abs(dx) < 2 * maxDy) return null;

  // Once the page scrolls vertically, drifting sideways must not change the period.
  const first = path.find((point) => Math.hypot(point.x - start.x, point.y - start.y) >= SLOP)!;
  if (Math.abs(first.y - start.y) >= Math.abs(first.x - start.x)) return null;

  // Ignore sub-pixel leftovers at the end of the scroll range.
  if ((dx < 0 ? area.scrollRight : area.scrollLeft) > 1) return null;
  return dx < 0 ? 'next' : 'prev';
}
