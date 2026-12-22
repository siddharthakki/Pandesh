import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PANDA_SIZE, type Rect } from '../src/host/companionLayout';
import { COMPANION_VARIANTS, nextVariant } from '../renderer-v2/src/avatar/companionModel';
import { GAIT_PX_PER_S, LIFE_ACTIVITIES, LIFE_CLIP_SECONDS, LIFE_NEVER, LIFE_REACTIONS, LIFE_RECENT, WAND_CLIPS, activityMs, gaitFor, lifeSpot, pickFresh, planLife, wayPoint } from '../src/host/companionLife';
import { parseCompanionSettings, readCompanionSettings, writeCompanionSettings } from '../src/host/companionStore';
import { lifeClips } from '../renderer-v2/src/avatar/companionModel';

const SCREEN: Rect = { x: 0, y: 0, width: 1920, height: 1032 };
const RIGHT: Rect = { x: 1920, y: 0, width: 1280, height: 984 };
/** A seeded generator, so a failure repeats. */
const seeded = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

describe('desktop panda: life on the whole desktop', () => {
  it('knows all 103 clips (his 97, the 5 of the wand, the flight), and uses more than 70 of them', () => {
    expect(Object.keys(LIFE_CLIP_SECONDS)).toHaveLength(103);
    const used = new Set([...LIFE_ACTIVITIES, ...LIFE_REACTIONS, 'walk', 'run', 'climb', 'idle', 'standing_relax', 'look_around', 'sit', 'fold_arms', 'wait']);
    expect(used.size).toBeGreaterThan(70);
    for (const n of used) expect(LIFE_CLIP_SECONDS[n], n).toBeGreaterThan(0);
    for (const n of [...WAND_CLIPS, 'fly']) expect(LIFE_ACTIVITIES).not.toContain(n);
    for (const n of LIFE_NEVER) { expect(LIFE_ACTIVITIES).not.toContain(n); expect(LIFE_REACTIONS).not.toContain(n); }
  });

  it('goes anywhere on his display, never off it, on either display', () => {
    const r = seeded(7);
    for (const area of [SCREEN, RIGHT]) {
      let at = { x: area.x + 100, y: area.y + 100 };
      let farApart = 0;
      for (let i = 0; i < 400; i += 1) {
        const to = lifeSpot(at, area, r);
        expect(to.x).toBeGreaterThanOrEqual(area.x); expect(to.y).toBeGreaterThanOrEqual(area.y);
        expect(to.x + PANDA_SIZE.width).toBeLessThanOrEqual(area.x + area.width);
        expect(to.y + PANDA_SIZE.height).toBeLessThanOrEqual(area.y + area.height);
        if (Math.hypot(to.x - at.x, to.y - at.y) >= 250) farApart += 1;
        at = to;
      }
      expect(farApart).toBeGreaterThan(380); // real trips across the screen, not a twitch
    }
  });

  it('flies when it is very far, climbs when the way is mostly up, runs when it is far, walks otherwise', () => {
    expect(gaitFor({ x: 500, y: 800 }, { x: 550, y: 200 })).toBe('climb');
    expect(gaitFor({ x: 0, y: 500 }, { x: 700, y: 500 })).toBe('run');
    expect(gaitFor({ x: 0, y: 500 }, { x: 1500, y: 500 })).toBe('fly');
    expect(gaitFor({ x: 0, y: 1000 }, { x: 100, y: 20 })).toBe('fly'); // too far to climb
    expect(gaitFor({ x: 0, y: 500 }, { x: 300, y: 600 })).toBe('walk');
    expect(gaitFor({ x: 500, y: 100 }, { x: 520, y: 600 })).toBe('walk'); // down: no climbing down
    expect(GAIT_PX_PER_S.run).toBeGreaterThan(GAIT_PX_PER_S.walk);
  });

  it('every stretch is: go, an activity, maybe a reaction, a rest; each step bounded', () => {
    const r = seeded(11);
    for (let i = 0; i < 300; i += 1) {
      const steps = planLife({ x: 300, y: 300 }, SCREEN, r, []);
      expect(steps[0]!.kind).toBe('go');
      expect(steps.length === 3 || steps.length === 4).toBe(true);
      for (const s of steps.slice(1)) {
        expect(s.kind).toBe('do');
        if (s.kind === 'do') { expect(s.ms).toBeGreaterThanOrEqual(700); expect(s.ms).toBeLessThanOrEqual(16_000); }
      }
      const act = steps[1]!;
      expect(act.kind === 'do' && LIFE_ACTIVITIES.includes(act.clip)).toBe(true);
    }
  });

  it('works through his whole repertoire before repeating an activity', () => {
    const r = seeded(3);
    let recent: string[] = [];
    const seen = new Set<string>();
    let at = { x: 900, y: 500 };
    for (let i = 0; i < 400; i += 1) {
      for (const s of planLife(at, SCREEN, r, recent)) {
        if (s.kind === 'go') at = s.to;
        else { recent = [...recent, s.clip].slice(-LIFE_RECENT); seen.add(s.clip); }
      }
    }
    for (const n of LIFE_ACTIVITIES) expect(seen.has(n), n).toBe(true);
    for (const n of LIFE_REACTIONS) expect(seen.has(n), n).toBe(true);
    expect(pickFresh(['a', 'b'], ['a'], () => 0)).toBe('b');
    expect(pickFresh(['a', 'b'], ['b', 'a'], () => 0)).toBe('b'); // all recent: the one played longest ago
  });

  it('on foot he goes straight at an even pace; in flight he starts and lands softly, in an arc that stays on the display', () => {
    const a = { x: 100, y: 40 }, b = { x: 1500, y: 700 };
    expect(wayPoint(a, b, 0.5, 'run', 0)).toEqual({ x: 800, y: 370 });
    for (const gait of ['walk', 'fly'] as const) { expect(wayPoint(a, b, 0, gait, 0)).toEqual(a); expect(wayPoint(a, b, 1, gait, 0)).toEqual(b); expect(wayPoint(a, b, 7, gait, 0)).toEqual(b); }
    expect(wayPoint(a, b, 0.1, 'fly', 0).x).toBeLessThan(wayPoint(a, b, 0.1, 'run', 0).x); // gathering speed
    expect(wayPoint(a, b, 0.5, 'fly', 0).y).toBeLessThan(370); // above the straight line
    for (let t = 0; t <= 1; t += 0.02) {
      expect(wayPoint({ x: 0, y: 0 }, { x: 1700, y: 10 }, t, 'fly', 0).y).toBeGreaterThanOrEqual(0); // along the top edge: never above it
      expect(wayPoint({ x: 0, y: 700 }, { x: 1700, y: 792 }, t, 'fly', 0).y).toBeLessThanOrEqual(792);
    }
  });

  it('an activity plays whole loops of its clip, about 6 to 16 seconds', () => {
    expect(activityMs('press-up', () => 0)).toBe(Math.round(3 * 1.96 * 1000)); // 6 s wanted: 3 loops
    expect(activityMs('dance_01', () => 0.5)).toBe(16_000); // a 23 s dance is cut at 16 s
    expect(activityMs('unknown', () => 0)).toBe(6000);
    for (const n of LIFE_ACTIVITIES) expect(activityMs(n, () => 0.999), n).toBeLessThanOrEqual(Math.round(3 * LIFE_CLIP_SECONDS[n]! * 1000));
  });

  it('the page plays the gait while he moves and the activity while Pandesh is idle, and nothing over a real state', () => {
    expect(lifeClips('roaming', 'run', undefined)).toEqual(['run', 'walk']);
    expect(lifeClips('roaming', 'fly', undefined)).toEqual(['fly', 'run', 'walk']); // a model without the flight runs
    expect(lifeClips('roaming', 'walk', 'dig')).toBeNull(); // plain walking: the state's own walk
    expect(lifeClips('idle', undefined, 'dig')).toEqual(['dig', 'idle']);
    expect(lifeClips('thinking', 'run', 'dig')).toBeNull();
    expect(lifeClips('listening', undefined, 'dance_01')).toBeNull();
  });

  it('the switch is kept across a restart; unset means on', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-life-'));
    try {
      expect(readCompanionSettings(dir).life).toBeUndefined();
      writeCompanionSettings(dir, { life: false });
      expect(readCompanionSettings(dir)).toEqual({ life: false });
      expect(parseCompanionSettings({ life: 'yes' })).toEqual({});
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('waiting and thinking', () => {
  it('never repeats one of the last two moves and keeps an uneven pace', () => {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const pool of Object.values(COMPANION_VARIANTS)) {
      const played: string[] = [];
      const gaps = new Set<number>();
      for (let i = 0; i < 200; i += 1) {
        const next = nextVariant(pool!, played, random);
        expect(played.slice(-2)).not.toContain(next.clips[0]);
        expect(next.afterMs).toBeGreaterThanOrEqual(12_000);
        played.push(next.clips[0]!);
        gaps.add(next.afterMs);
      }
      expect(new Set(played).size).toBe(pool!.length);
      expect(gaps.size).toBeGreaterThan(100);
    }
  });
});
