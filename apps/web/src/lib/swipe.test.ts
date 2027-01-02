import { describe, expect, it } from 'vitest';
import { swipeDirection, type SwipeArea } from './swipe';

const area: SwipeArea = { viewportWidth: 360, scrollLeft: 0, scrollRight: 0 };

/** Points are [x, y], 50 ms apart. */
const swipe = (points: Array<[number, number]>, overrides: Partial<SwipeArea> = {}, step = 50) =>
  swipeDirection(points.map(([x, y], i) => ({ x, y, time: i * step })), { ...area, ...overrides });

describe('swipeDirection', () => {
  it('moves forward to the left and back to the right', () => {
    expect(swipe([[250, 300], [200, 303], [150, 308]])).toBe('next');
    expect(swipe([[100, 300], [150, 303], [200, 308]])).toBe('prev');
  });

  it('ignores taps, short, slow and empty touches', () => {
    expect(swipe([])).toBeNull();
    expect(swipe([[200, 300]])).toBeNull();
    expect(swipe([[200, 300], [145, 300]])).toBeNull();
    expect(swipe([[250, 300], [100, 300]], {}, 800)).toBeNull();
  });

  it('ignores vertical scrolling, also when the finger drifts sideways or returns', () => {
    expect(swipe([[200, 300], [190, 400]])).toBeNull();
    expect(swipe([[250, 300], [150, 360]])).toBeNull();
    expect(swipe([[250, 300], [248, 320], [100, 320]])).toBeNull();
    expect(swipe([[250, 300], [200, 380], [150, 300]])).toBeNull();
  });

  it('leaves both screen edges to the browser', () => {
    expect(swipe([[20, 300], [200, 300]])).toBeNull();
    expect(swipe([[345, 300], [150, 300]])).toBeNull();
    expect(swipe([[31, 300], [200, 300]])).toBe('prev');
  });

  it('waits until the content cannot scroll further in that direction', () => {
    const left: Array<[number, number]> = [[250, 300], [100, 300]];
    const right: Array<[number, number]> = [[100, 300], [250, 300]];
    expect(swipe(left, { scrollRight: 200 })).toBeNull();
    expect(swipe(right, { scrollRight: 200 })).toBe('prev');
    expect(swipe(right, { scrollLeft: 200 })).toBeNull();
    expect(swipe(left, { scrollLeft: 200, scrollRight: 0.5 })).toBe('next');
  });
});
