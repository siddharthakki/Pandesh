import { describe, expect, it } from 'vitest';
import { CAPSULE_3D_FPS, CAPSULE_3D_IDLE_FPS, CAPSULE_3D_MOVE_FPS, FRESH_SIGNATURE, MAX_SIGNATURES, MAX_3D_CAPSULES, LEASE_TTL_MS, capsule3dFps, capsuleClipPlan, claimSlot, justCompleted, parseLeases, releaseSlot, roleAvatarId, signatureFor, signaturePlayed, signatureWait, type SignatureState } from '../renderer-v2/src/capsule/capsulePanda3dModel';
import { capsuleRole } from '../renderer-v2/src/capsule/capsuleModel';
import { COMPANION_CLIPS } from '../renderer-v2/src/avatar/companionModel';

describe('role to panda', () => {
  it('every role panda capsuleRole can return has a 3D id; unknown numbers have none', () => {
    const roles = [
      capsuleRole({ panel: 'observer' }), capsuleRole({ panel: 'spells' }), capsuleRole({ appId: 'x' }), capsuleRole({ title: 'plan the family week' }),
      capsuleRole({ tools: ['write_file'] }), capsuleRole({ tools: ['gmail_search'] }), capsuleRole({ tools: ['image_generate'] }), capsuleRole({ title: 'hello' }),
    ];
    for (const r of roles) expect(roleAvatarId(r.panda)).toBe(r.panda);
    expect(roleAvatarId('99')).toBeNull();
    expect(roleAvatarId('')).toBeNull();
  });
});

describe('3D slot cap', () => {
  it('grants up to the cap, refuses the next, and a holder keeps its slot', () => {
    let t = {} as Record<string, number>;
    const ids = Array.from({ length: MAX_3D_CAPSULES + 2 }, (_, i) => `w${i}`);
    const granted: boolean[] = [];
    for (const id of ids) { const r = claimSlot(t, id, 1000); t = r.leases as Record<string, number>; granted.push(r.granted); }
    expect(granted.filter(Boolean)).toHaveLength(MAX_3D_CAPSULES);
    expect(granted.slice(MAX_3D_CAPSULES).every((g) => !g)).toBe(true);
    expect(claimSlot(t, 'w0', 2000).granted).toBe(true);
    expect(claimSlot(t, 'w0', 2000).leases['w0']).toBe(2000);
  });
  it('a dead lease frees its slot, and release frees it at once', () => {
    let t: Record<string, number> = {};
    for (let i = 0; i < MAX_3D_CAPSULES; i++) t = claimSlot(t, `w${i}`, 0).leases as Record<string, number>;
    expect(claimSlot(t, 'late', 1000).granted).toBe(false);
    expect(claimSlot(t, 'late', LEASE_TTL_MS + 1).granted).toBe(true);
    expect(claimSlot(releaseSlot(t, 'w1'), 'late', 1000).granted).toBe(true);
  });
  it('a holder whose own lease expired must compete again', () => {
    let t: Record<string, number> = {};
    t = claimSlot(t, 'a', 0).leases as Record<string, number>;
    for (let i = 1; i < MAX_3D_CAPSULES; i++) t = claimSlot(t, `w${i}`, LEASE_TTL_MS).leases as Record<string, number>;
    expect(claimSlot(t, 'a', LEASE_TTL_MS + 1).granted).toBe(true);
  });
  it('malformed storage is an empty table', () => {
    expect(parseLeases(null)).toEqual({});
    expect(parseLeases('not json')).toEqual({});
    expect(parseLeases('[1]')).toEqual({});
    expect(parseLeases('{"a":1,"b":"x"}')).toEqual({ a: 1 });
  });
});

describe('state to clip and fps', () => {
  it('reuses the companion clip names per state', () => {
    expect(capsuleClipPlan('working').loop).toBe(COMPANION_CLIPS.working);
    expect(capsuleClipPlan('needs').loop).toBe(COMPANION_CLIPS.waiting);
    expect(capsuleClipPlan('idle').loop).toBe(COMPANION_CLIPS.idle);
  });
  it('cheers once, only for a run that just ended well', () => {
    expect(capsuleClipPlan('done', true).once).toBe(COMPANION_CLIPS.celebrating);
    expect(capsuleClipPlan('done', false).once).toBeNull();
    expect(justCompleted('working', 'done')).toBe(true);
    expect(justCompleted(null, 'done')).toBe(false);
    expect(justCompleted('failed', 'done')).toBe(false);
  });
  it('never shows a success animation on failure or stop', () => {
    for (const k of ['failed', 'stopped'] as const) {
      const p = capsuleClipPlan(k, true);
      expect(p.once).toBeNull();
      expect(p.loop).not.toBe(COMPANION_CLIPS.celebrating);
      expect(p.loop.some((c) => COMPANION_CLIPS.celebrating.includes(c))).toBe(false);
    }
  });
  describe('the specialist\'s own move', () => {
    /** Steps through a task the way the capsule does; returns when he moved. */
    const run = (minutes: number, random: () => number, visible: (t: number) => boolean, kindAt: (t: number) => 'working' | 'needs' = () => 'working') => {
      let s: SignatureState = FRESH_SIGNATURE; const at: number[] = [];
      for (let t = 0; t <= minutes * 60_000; t += 500) {
        s = signatureFor(s, kindAt(t));
        if (visible(t) && kindAt(t) === 'working' && signatureWait(s, t) === 0) { at.push(t); s = signaturePlayed(s, t, random); }
      }
      return at;
    };
    it('comes at the start, then at most twice more with growing gaps, however long the task', () => {
      for (const r of [0, 0.5, 0.999]) for (const minutes of [10, 180]) {
        const at = run(minutes, () => r, () => true);
        expect(at).toHaveLength(MAX_SIGNATURES); expect(at.length).toBeLessThanOrEqual(3);
        expect(at[0]).toBe(0); expect(at[2]! - at[1]!).toBeGreaterThan(2 * (at[1]! - at[0]!));
      }
      expect(run(10, () => 0, () => true)).not.toEqual(run(10, () => 0.9, () => true)); // the gaps vary
    });
    it('hiding and showing the window, or waiting for the owner, does not start the count over', () => {
      expect(run(10, () => 0.5, (t) => Math.floor(t / 5_000) % 2 === 0).length).toBeLessThanOrEqual(3);
      expect(run(10, () => 0.5, () => true, (t) => (Math.floor(t / 5_000) % 2 ? 'needs' : 'working')).length).toBeLessThanOrEqual(3);
      expect(run(10, () => 0.5, (t) => t >= 400_000)[0]).toBe(400_000); // first seen late: the first move is then
    });
    it('the next task starts fresh', () => {
      const used = signaturePlayed(signaturePlayed(signaturePlayed(FRESH_SIGNATURE, 0), 0), 0);
      expect(signatureWait(used, 1e12)).toBeNull();
      for (const k of ['done', 'failed', 'stopped', 'idle'] as const) expect(signatureWait(signatureFor(used, k), 5)).toBe(0);
    });
  });
  it('caps fps and stops drawing when hidden or offscreen', () => {
    expect(capsule3dFps({ hidden: true, offscreen: false, kind: 'working' })).toBe(0);
    expect(capsule3dFps({ hidden: false, offscreen: true, kind: 'working' })).toBe(0);
    expect(capsule3dFps({ hidden: false, offscreen: false, kind: 'working' })).toBe(CAPSULE_3D_FPS);
    expect(capsule3dFps({ hidden: false, offscreen: false, kind: 'idle' })).toBe(CAPSULE_3D_IDLE_FPS);
    expect(capsule3dFps({ hidden: false, offscreen: false, kind: 'working', moving: true })).toBe(CAPSULE_3D_MOVE_FPS);
    expect(capsule3dFps({ hidden: true, offscreen: false, kind: 'working', moving: true })).toBe(0); // unseen: nothing, ever
    expect(CAPSULE_3D_FPS).toBeLessThanOrEqual(20);
  });
});
