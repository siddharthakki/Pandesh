import { describe, expect, it } from 'vitest';
import type { SetupReadiness } from '../renderer-v2/src/firstRunModel';
import { AWAKENING, actFor, beatAt, farewell, installElapsed, milestones, motionFor, newlyDone, quarterOf, questOf, openingAct, scanAnnouncement, scanRows, stepSatisfied, tooSlow, troublesFor } from '../renderer-v2/src/firstrun/unboxingModel';
import { createSetupSound, payoffNotes, SIGNATURE } from '../renderer-v2/src/firstrun/signature';

const engine = { id: 'ollama', label: 'Ollama', baseUrl: '', reachable: true, timedOut: false, models: ['a', 'b'], registered: true };
const base = (over: Partial<SetupReadiness> = {}): SetupReadiness => ({
  at: '', verdict: 'not_ready', hardware: { gpu: { vendor: 'nvidia', name: 'RTX 4090', vramMb: 24576 }, ramTotalMb: 32768, ramFreeMb: 16384, diskFreeBytes: 200 * 1024 ** 3, cpuLogicalCores: 16, cpuOnly: false },
  engines: [], usableModels: [], model: { selected: null, usable: false, auto: false }, workspace: { folder: null, exists: false, suggested: '' }, computerControl: { driverFound: true }, voice: { state: 'unknown' }, items: [], ...over });

describe('acts and motion', () => {
  it('a fresh start gets the intro; a profile sent to a broken step does not', () => {
    expect(openingAct('pc')).toBe('awakening'); expect(openingAct('engine')).toBe('magic');
    expect(actFor('pc')).toBe('discovery'); expect(actFor('try')).toBe('magic');
  });
  it('beats follow the clock, and with no effects everything is there at once', () => {
    expect([0, AWAKENING.word, AWAKENING.panda, AWAKENING.speak, AWAKENING.end].map((t) => beatAt(t, 'full'))).toEqual(['dark', 'word', 'panda', 'speak', 'end']);
    expect(beatAt(0, 'still')).toBe('end');
  });
  it('the system\'s reduce-motion wins over a saved choice; weak hardware gets the lighter version', () => {
    expect(motionFor({ reduced: true, saved: 'full', cores: 32 })).toBe('still');
    expect(motionFor({ reduced: false, cores: 4 })).toBe('light'); expect(motionFor({ reduced: false, cores: 16, memoryGb: 4 })).toBe('light');
    expect(motionFor({ reduced: false, cores: 16, memoryGb: 8 })).toBe('full'); expect(motionFor({ reduced: false, cores: 16, saved: 'still' })).toBe('still');
  });
  it('a few hitches are not a slow PC; a slow median is', () => {
    expect(tooSlow([...Array(45).fill(16), ...Array(10).fill(200)])).toBe(false);
    expect(tooSlow(Array(60).fill(45))).toBe(true); expect(tooSlow(Array(10).fill(90))).toBe(false);
  });
});

describe('the scan shows only what the probe returned', () => {
  it('reports the values as given', () => {
    const rows = scanRows(base({ engines: [engine] }));
    expect(rows.map((r) => r.value)).toEqual(['RTX 4090', '32 GB', '16 things at once', '200 GB', 'Ollama', 'None yet']);
    expect(rows[4].detail).toBe('Running, with 2 brains to think with'); expect(rows.slice(0, 5).every((r) => r.tone === 'found')).toBe(true); expect(rows[5].tone).toBe('absent');
  });
  it('unknown, absent and timed out are three different things', () => {
    const hw = base().hardware;
    expect(scanRows(base({ hardware: { ...hw, gpu: { vendor: 'unknown', name: null, vramMb: null }, diskFreeBytes: null } })).filter((r) => r.tone === 'unknown').map((r) => r.id)).toEqual(['gpu', 'disk']);
    expect(scanRows(base({ hardware: { ...hw, gpu: { vendor: 'none', name: null, vramMb: null } } }))[0].tone).toBe('absent');
    expect(scanRows(base({ engines: [{ ...engine, reachable: false, timedOut: true }] }))[4].value).toContain('did not answer in time');
  });
  it('lists the creative tools it can work with, and a program that is here but not open', () => {
    const rows = scanRows(base({ tools: [{ id: 'blender', label: 'Blender', state: 'installed' }, { id: 'comfyui', label: 'ComfyUI', state: 'running' }], installedEngines: [{ id: 'lm-studio', label: 'LM Studio' }] }));
    expect(rows[5]).toMatchObject({ label: 'Creative tools', value: 'Blender, ComfyUI', detail: 'I can work with these', tone: 'found' });
    expect(rows[4]).toMatchObject({ value: 'LM Studio', detail: 'Here, but not open' });
  });
  it('a screen reader gets every row in one sentence', () => { for (const r of scanRows(base())) expect(scanAnnouncement(base())).toContain(r.value); });
});

describe('milestones move only on facts', () => {
  const done = (r: SetupReadiness | null, t: Parameters<typeof milestones>[1] = null) => milestones(r, t).filter((m) => m.done).map((m) => m.id);
  it('needs a connected engine, a usable model, an existing folder and a verified task', () => {
    expect(done(null)).toEqual([]);
    expect(done(base({ engines: [{ ...engine, registered: false }], workspace: { folder: 'X', exists: false, suggested: '' }, model: { selected: 'gone', usable: false, auto: false } }))).toEqual([]);
    expect(done(base({ engines: [engine], workspace: { folder: 'X', exists: true, suggested: '' }, model: { selected: 'a', usable: true, auto: false } }))).toEqual(['engine', 'model', 'workspace']);
    for (const kind of ['running', 'waiting_approval', 'not_verified'] as const) expect(done(base(), { kind, text: '' })).toEqual([]);
    expect(done(base(), { kind: 'verified', text: '' })).toEqual(['first_task']);
  });
  it('what was there at the first look is not celebrated; what completes later is, once', () => {
    const a = milestones(base({ engines: [engine] }), null); const b = milestones(base({ engines: [engine], model: { selected: 'a', usable: true, auto: false } }), null);
    expect(newlyDone(null, a)).toEqual([]); expect(newlyDone(a, b)).toEqual(['model']); expect(newlyDone(b, b)).toEqual([]);
  });
  it('a step without its result is "continue without this"', () => { expect(stepSatisfied('engine', base())).toBe(false); expect(stepSatisfied('engine', base({ engines: [engine] }))).toBe(true); expect(stepSatisfied('workspace', base())).toBe(false); });
});

describe('a spell runs only while something really runs', () => {
  const off = { quick: null, install: null, download: null, task: null }; const dl = { model: 'm', completedBytes: 0, totalBytes: 1, message: null };
  it('names what is running and takes the percentage from the work itself', () => {
    expect(questOf(off)).toBeNull();
    expect(questOf({ ...off, download: { ...dl, state: 'running', percent: 41 } })).toEqual({ id: 'model', percent: 41 });
    for (const state of ['done', 'failed', 'cancelled', 'interrupted'] as const) expect(questOf({ ...off, download: { ...dl, state, percent: 41 } })).toBeNull();
    expect(questOf({ ...off, install: { state: 'running', card: null, cause: null, message: null, startedAt: null, approvedAt: null } })).toEqual({ id: 'engine', percent: null });
    expect(questOf({ ...off, task: { kind: 'waiting_approval', text: '' } })).toBeNull();
    expect([null, 0, 24, 25, 50, 99, 100].map(quarterOf)).toEqual([0, 0, 0, 1, 2, 3, 3]);
  });
});

describe('every trouble has a next step', () => {
  const none = { online: true, probeError: null, install: null, download: null };
  const failed = { state: 'failed' as const, model: 'm', completedBytes: 0, totalBytes: 1, percent: null, message: 'No space.' };
  it('names the failed probe, offline, a failed install and a failed download', () => {
    expect(troublesFor({ ...none, step: 'engine' })).toEqual([]);
    expect(troublesFor({ ...none, step: 'pc', probeError: 'x' })[0].next).toContain('Scan again');
    expect(troublesFor({ ...none, step: 'engine', online: false })[0].next).toContain('reconnect');
    expect(troublesFor({ ...none, step: 'workspace', online: false })).toEqual([]);
    expect(troublesFor({ ...none, step: 'engine', install: { state: 'failed', card: null, cause: 'offline', message: 'Check your connection.', startedAt: null, approvedAt: null } })[0].next).toBe('Check your connection.');
    expect(troublesFor({ ...none, step: 'starter', download: failed })[0].next).toContain('Continue download');
  });
  it('says elapsed time, never a made-up percentage; the farewell names the desktop panda only when he exists', () => {
    expect(installElapsed('2026-12-22T10:00:00Z', Date.parse('2026-12-22T10:01:05Z'))).toBe('1:05');
    expect(farewell({ ready: true, panda: false }).text).not.toContain('desktop'); expect(farewell({ ready: true, panda: true }).text).toContain('desktop');
  });
});

describe('the signature', () => {
  it('each completed step takes the motif one note further, and the last one plays it whole', () => {
    const tune = SIGNATURE.map((n) => n.hz);
    expect([0, 1, 2, 3].map((n) => payoffNotes(n, false).map((x) => x.hz))).toEqual([1, 2, 3, 4].map((n) => tune.slice(0, n)));
    expect(payoffNotes(3, true).map((n) => n.hz)).toEqual(tune);
  });
  it('a PC without a sound device is silent, not broken', () => {
    const s = createSetupSound(false, () => { throw new Error('no device'); });
    expect(() => { s.signature(); s.tick(0); s.begin(); s.hold(true); s.payoff(0, false); s.hold(false); s.trouble(); s.setMuted(true); s.hush(); s.dispose(); }).not.toThrow();
  });
});
