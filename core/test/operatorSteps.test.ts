import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { done, failed, onlyLeads, runOperatorSteps, seenOnDisk, sent, type StepResult } from '../runtime/operatorSteps';
import { MemoryStepStore } from '../runtime/toolSteps';

/** Runs named steps; `end` says how each one goes. */
const runner = () => {
  const store = new MemoryStepStore(); const did: string[] = [];
  return { did, go: (steps: string[], end: Record<string, StepResult> = {}, before?: () => Promise<StepResult | null>) => runOperatorSteps({
    store, call: { toolName: 'operate_act', target: 'w1' }, steps, held: {}, before,
    spec: (s) => ({ key: s, label: s, ...(onlyLeads({ action: s }) ? { repeat: 'safe' as const } : {}) }),
    act: async (s) => { did.push(s); return end[s] ?? done(); },
  }) };
};

describe('the one loop for steps', () => {
  it('says first what is done, then what is open and why; the same call again does only the rest', async () => {
    const r = runner(); const first = await r.go(['type', 'save', 'close'], { save: failed('the dialog did not open') });
    expect(first.ok).toBe(false);
    expect(first.text).toMatch(/^PARTLY DONE: 1 of 3 steps\nAlready done:\n1\. type\nFailed:\n2\. save .*\nNot started:\n3\. close\nCause: the dialog did not open/);
    const again = await r.go(['type', 'save', 'close']);
    expect(again.ok).toBe(true); expect(r.did).toEqual(['type', 'save', 'save', 'close']); expect(again.text).toMatch(/^DONE/);
    await r.go(['type', 'save', 'close']); expect(r.did).toHaveLength(7); // it had come to its end: a new wish
  });
  it('what only leads somewhere is done again; a Stop ends it before the next step', async () => {
    const r = runner(); await r.go(['scroll', 'type', 'x'], { x: failed('no') }); await r.go(['scroll', 'type', 'x']);
    expect(r.did).toEqual(['scroll', 'type', 'x', 'scroll', 'x']);
    const s = runner(); const end = await s.go(['a', 'b'], {}, async () => (s.did.length ? { state: 'stopped', note: 'stopped by the user' } : null));
    expect(s.did).toEqual(['a']); expect(end.text).toMatch(/PARTLY DONE[\s\S]*Cause: stopped by the user/);
  });
  it('a step that may have had its effect is not repeated blindly, and one without proof says so', async () => {
    const r = runner(); await r.go(['click', 'b'], { click: { state: 'off', note: 'the window shows something else' } });
    const again = await r.go(['click', 'b']); expect(again.ok).toBe(false); expect(r.did).toEqual(['click']); expect(again.text).toMatch(/Not known whether it happened/);
    const u = await runner().go(['type', 'b'], { type: sent('') });
    expect(u.ok).toBe(true); expect(u.text).toMatch(/^PARTLY DONE: 1 of 2 steps[\s\S]*Not known whether it happened:\n1\. type \(sent, but NOT confirmed/);
    expect((await runner().go(['type', 'save'], { type: sent(''), save: { ...done('saved'), proves: true } })).text).toMatch(/^DONE\n[\s\S]*type \(proven by the saved file\)/);
  });
  it('the disk says whether a file step happened', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-seen-'));
    try {
      fs.mkdirSync(path.join(dir, 'to')); fs.writeFileSync(path.join(dir, 'a.txt'), 'x'); const move = { action: 'move_to', name: 'a.txt', text: 'to' };
      expect(seenOnDisk(move, dir)).toBe('not_happened'); fs.renameSync(path.join(dir, 'a.txt'), path.join(dir, 'to', 'a.txt')); expect(seenOnDisk(move, dir)).toBe('happened');
      expect(seenOnDisk({ action: 'new_folder', text: 'to' }, dir)).toBe('happened'); expect(seenOnDisk({ action: 'zip', name: 'to' }, dir)).toBe('unknown'); expect(seenOnDisk({ action: 'click', name: 'x' }, dir)).toBe('unknown');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
