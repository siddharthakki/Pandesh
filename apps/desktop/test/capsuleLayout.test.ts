import { describe, expect, it } from 'vitest';
import { covers, freeSpot, tile } from '../src/host/capsuleLayout';

const want = { width: 560, height: 680 };
const min = { width: 420, height: 360 };
const screens = { 'full HD': { x: 0, y: 0, width: 1920, height: 1032 }, wide: { x: -3440, y: 0, width: 3440, height: 1392 }, laptop: { x: 0, y: 0, width: 1366, height: 720 }, small: { x: 0, y: 0, width: 1280, height: 680 } };
const inside = (r: any, a: any) => r.x >= a.x && r.y >= a.y && r.x + r.width <= a.x + a.width && r.y + r.height <= a.y + a.height;

describe('where task windows go', () => {
  it.each(Object.entries(screens))('up to what a %s screen can hold, no window covers another and all are on screen', (_n, area) => {
    const room = Math.floor((area.width - 16) / (min.width + 16)) * Math.max(1, Math.floor((area.height - 16) / (min.height + 16)));
    for (let n = 1; n <= 12; n += 1) {
      const spots = tile(area, n, [], want, min);
      expect(spots).toHaveLength(n);
      for (const s of spots) expect(inside(s, area), `${n} ${JSON.stringify(s)}`).toBe(true);
      if (n <= room) spots.forEach((s, i) => expect(covers(s, spots.filter((_, j) => j !== i)), `${n} windows, #${i}`).toBe(0));
    }
  });

  it('stays clear of a window placed by hand when there is room', () => {
    const area = screens.wide;
    const mine = { x: area.x + 1200, y: 200, width: 900, height: 800 };
    for (const n of [1, 2, 3, 4]) for (const s of tile(area, n, [mine], want, min)) expect(covers(s, [mine])).toBe(0);
  });

  it('finds the free spot beside what is there, and says so when there is none', () => {
    const area = screens['full HD'];
    const taken = [{ x: 1344, y: 16, ...want }];
    const spot = freeSpot(area, taken, want)!;
    expect(covers(spot, taken)).toBe(0);
    expect(inside(spot, area)).toBe(true);
    expect(freeSpot(area, [{ ...area }], want)).toBeNull();
  });
});
