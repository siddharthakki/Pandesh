import { describe, expect, it } from 'vitest';
import { SUCCESS_CLIPS, WAND_CLIP_SECONDS, settledOutcome, wandCueMs, wandOutcomeCue, wandPlan } from '../renderer-v2/src/avatar/companionModel';
import { LIFE_CLIP_SECONDS, WAND_CLIPS } from '../src/host/companionLife';
import { createWand } from '../src/host/wandCapture';

const OLD = ['idle', 'walk', 'cast_a_spell', 'fold_arms', 'wait', 'cheer', 'frustrated_01', 'look_around'];
const NEW = [...OLD, 'wand_raise', 'wand_cast', 'wand_return', 'wand_fail'];

describe('Magic Wand animation mapping', () => {
  it('wand model: raise, then cast and put away, and a fizzle on failure', () => {
    expect(wandPlan('wand_start', NEW)).toEqual(['wand_raise']);
    expect(wandPlan('wand', NEW)).toEqual(['wand_cast', 'wand_return']);
    expect(wandPlan('wand_start', [...NEW, 'wand_hold'])).toEqual(['wand_raise', 'wand_hold']); // kept up until the capture is done
    expect(wandPlan('wand_fail', NEW)).toEqual(['wand_fail']);
  });
  it('an older model falls back to the single cast, and nothing for the raise', () => {
    expect(wandPlan('wand_start', OLD)).toEqual([]);
    expect(wandPlan('wand', OLD)).toEqual(['cast_a_spell']);
  });
  it('a cue with nothing to play gives the full frame rate back at once; one with clips always ends', () => {
    expect(wandCueMs(wandPlan('wand_start', OLD))).toBe(0); // no wand clips: wand, then wand_start within 4 s
    expect(wandCueMs(wandPlan('wand', OLD))).toBe(4000);
    expect(wandCueMs(['wand_cast', 'wand_return', 'wand_fail'])).toBe(1400 + 1200 + 2100 + 500);
  });
  it('a failure never plays a success clip, with or without the wand clips', () => {
    for (const have of [NEW, OLD, ['idle', 'cheer', 'cast_a_spell'], ['idle', 'wait']]) {
      for (const c of wandPlan('wand_fail', have)) expect(SUCCESS_CLIPS.has(c), c).toBe(false);
    }
    expect(wandPlan('wand_fail', ['idle', 'cheer', 'cast_a_spell'])).toEqual([]);
  });
  it('a wand task that fails or is cancelled gets the fizzle; a completed one does not; no wand, no cue', () => {
    expect(wandOutcomeCue(true, 'failed')).toBe('wand_fail');
    expect(wandOutcomeCue(true, 'cancelled')).toBe('wand_fail');
    expect(wandOutcomeCue(true, 'completed')).toBeNull();
    expect(wandOutcomeCue(true, null)).toBeNull();
    expect(wandOutcomeCue(false, 'failed')).toBeNull();
  });
  it('only a newly settled turn counts, never the first view', () => {
    expect(settledOutcome(null, { attemptId: 'a', outcome: 'failed' })).toBeNull();
    expect(settledOutcome({ attemptId: 'a', outcome: 'failed' }, { attemptId: 'a', outcome: 'failed' })).toBeNull();
    expect(settledOutcome({ attemptId: 'a', outcome: 'completed' }, { attemptId: 'b', outcome: 'failed' })).toBe('failed');
  });
  it('the host and the page agree on the clips and their durations', () => {
    for (const [n, s] of Object.entries(WAND_CLIP_SECONDS)) { expect(LIFE_CLIP_SECONDS[n]).toBe(s); expect(WAND_CLIPS.has(n)).toBe(true); }
    expect(WAND_CLIPS.size).toBe(5);
  });
  it('the host raises on a press, casts on success, and fizzles when nothing is captured; never both', async () => {
    const run = async (ok: boolean) => {
      const ev: string[] = [];
      const w = createWand({
        capture: async () => (ok ? { ok: true, refs: [{ kind: 'text', text: 'x' } as never], foreground: null } : { ok: false, refs: [], foreground: null, reason: 'none' }),
        openCapsule: async () => 'c1', cast: () => ev.push('cast'), begin: () => ev.push('begin'), fail: () => ev.push('fail'),
        notice: () => undefined, log: () => undefined,
      });
      await w.trigger();
      return ev;
    };
    expect(await run(true)).toEqual(['begin', 'cast']);
    expect(await run(false)).toEqual(['begin', 'fail']);
  });
});

describe('avatar library prefers the -wand companion model', () => {
  it('companion purpose picks Pandesh-21-H35-companion-wand.glb over the plain one; the Stage never picks either', async () => {
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const { readAvatar } = await import('../src/host/avatarLibrary');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wandlib-'));
    try {
      fs.writeFileSync(path.join(dir, 'Pandesh-21-H35-companion.glb'), Buffer.from('plain'));
      expect(Buffer.from((await readAvatar('21', dir, 'companion'))!).toString()).toBe('plain');
      fs.writeFileSync(path.join(dir, 'Pandesh-21-H35-companion-wand.glb'), Buffer.from('wand!'));
      expect(Buffer.from((await readAvatar('21', dir, 'companion'))!).toString()).toBe('wand!');
      expect(await readAvatar('21', dir, 'stage')).toBeNull();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
