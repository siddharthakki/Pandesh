/** "Set everything up for me", decided in plain functions: what the plan holds, what comes next, when to ask again, what a failure says. */
import { describe, expect, it } from 'vitest';
import type { SetupReadiness, StarterModel, DownloadStatus } from '../renderer-v2/src/firstRunModel';
import type { InstallStatus } from '../renderer-v2/src/firstrun/unboxingModel';
import { CONSENT_LIFE_MS, consentFor, covers, failureOf, needsOf, nextAction, parseConsent, planOf, progressText, type EasyConsent, type EasyWorld, type FailureId } from '../renderer-v2/src/firstrun/easyPlan';

const GB = 1024 ** 3;
const ollama = (reachable: boolean, models: string[] = []) => ({ id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', reachable, timedOut: false, models, registered: true });
const readiness = (o: { up?: boolean; models?: string[]; selected?: string; folder?: string; free?: number | null; engines?: SetupReadiness['engines'] } = {}): SetupReadiness => ({
  at: '', verdict: 'not_ready', hardware: { gpu: { vendor: 'nvidia', name: 'G', vramMb: 12288 }, ramTotalMb: 32768, ramFreeMb: 1, diskFreeBytes: o.free === undefined ? 100 * GB : o.free, cpuLogicalCores: 8, cpuOnly: false },
  engines: o.engines ?? [ollama(Boolean(o.up), o.models)], usableModels: (o.models ?? []).map((m) => ({ ref: m, engine: 'ollama', engineLabel: 'Ollama', model: m })),
  model: { selected: o.selected ?? null, usable: Boolean(o.selected), auto: false }, workspace: { folder: o.folder ?? null, exists: Boolean(o.folder), suggested: 'C:\\u\\Documents\\Pandesh' },
  computerControl: { driverFound: true }, voice: { state: 'unknown' }, items: [] });
const big: StarterModel = { name: 'big:8b', engine: 'ollama', sizeBytes: 5 * GB, note: '' };
const small: StarterModel = { name: 'small:2b', engine: 'ollama', sizeBytes: 1.5 * GB, note: '' };
const card = { id: 'c1', engine: 'ollama', label: 'Ollama', description: '', packageId: 'Ollama.Ollama', source: 'winget', size: 'about 1 GB', command: 'winget install --id Ollama.Ollama' };
const inst = (state: InstallStatus['state'], over: Partial<InstallStatus> = {}): InstallStatus => ({ state, card, cause: null, message: null, startedAt: null, approvedAt: null, ...over });
const dl = (state: DownloadStatus['state'], model = 'big:8b'): DownloadStatus => ({ state, model, completedBytes: GB, totalBytes: 5 * GB, percent: 20, message: null });
const world = (r: SetupReadiness, over: Partial<EasyWorld> = {}): EasyWorld => ({ r, install: inst('proposed'), download: null, starters: [big, small], installedNotOpen: false, online: true, ...over });
const yes = (over: Partial<EasyConsent> = {}): EasyConsent => ({ v: 1, at: 0, cardId: 'c1', model: 'big:8b', connect: null, folder: true, decided: false, downloadStarted: false, attemptId: null, ...over });

describe('what the plan holds', () => {
  it('a fresh PC: the program, the brain, the folder, with sizes; the exact names only in the details', () => {
    const r = readiness(); const n = needsOf(world(r)); const p = planOf(n, card, r);
    expect(p.todo.map((t) => t.text)).toEqual(['Install the free program that runs my brain (Ollama, about 1 GB)', 'Download my brain (5.0 GB, picked for this PC)', 'Make a Pandesh folder in Documents']);
    expect(p.have).toEqual([]);
    expect(p.licence).toContain('licence terms'); expect(p.space).toBe('This needs about 7.9 GB of free space. You have 100.0 GB.');
    expect(p.details).toContainEqual(['Command', card.command]); expect(p.details).toContainEqual(['Model', 'big:8b']);
    expect(JSON.stringify([p.todo, p.have, p.licence, p.space])).not.toMatch(/\b(engine|model|workspace|thread|winget|port)s?\b/i);
  });
  it('a Pandesh folder that is already there is used, and the plan says so', () => {
    const r = readiness({ up: true, models: ['big:8b'] }); r.workspace.suggestedExists = true;
    expect(planOf(needsOf(world(r)), card, r).todo.map((t) => t.text)).toEqual(['Use the Pandesh folder you already have in Documents']);
  });
  it('a PC that has everything: nothing to install or download, all shown as already here', () => {
    const r = readiness({ up: true, models: ['m'], selected: 'm', folder: 'X' }); const p = planOf(needsOf(world(r)), null, r);
    expect(p.todo).toEqual([]); expect(p.licence).toBeNull(); expect(p.space).toBeNull();
    expect(p.have).toEqual(['The program that runs my brain', 'My brain: a good one is already on this PC', 'A folder for my work']);
  });
  it('prefers a brain already here, including one in a program not yet connected', () => {
    expect(needsOf(world(readiness({ up: true, models: ['m'] })))).toMatchObject({ program: false, model: null });
    const other = { id: 'llama-swap-8081', label: 'llama-swap', baseUrl: 'http://127.0.0.1:8081', reachable: true, timedOut: false, models: ['q'], registered: false, kind: 'llama-swap' };
    const n = needsOf(world(readiness({ engines: [ollama(false), other] })));
    expect(n).toMatchObject({ program: false, model: null, connect: { id: 'llama-swap-8081', kind: 'llama-swap' } });
    expect(planOf(n, null, readiness()).todo[0].text).toBe('Use the program already on this PC (llama-swap)');
  });
  it('checks free space before offering: a smaller brain if it fits, otherwise it says so', () => {
    expect(needsOf(world(readiness({ up: true, free: 4 * GB }))).model?.name).toBe('small:2b');
    expect(needsOf(world(readiness({ free: 2 * GB }))).blocked).toBe('no_space');
    expect(needsOf(world(readiness({ free: null }))).model?.name).toBe('big:8b');
    expect(needsOf(world(readiness(), { starters: [] })).blocked).toBe('no_fit');
  });
});

describe('one yes covers exactly the plan', () => {
  const n = needsOf(world(readiness()));
  it('covers the same or less, never something new or different', () => {
    const c = consentFor(n, card, 5);
    expect(c).toMatchObject({ cardId: 'c1', model: 'big:8b', folder: true });
    expect(covers(c, n)).toBe(true);
    expect(covers(c, needsOf(world(readiness({ up: true, models: ['m'], folder: 'X' }))))).toBe(true);
    expect(covers({ ...c, model: 'small:2b' }, n)).toBe(false);
    expect(covers({ ...c, cardId: null }, n)).toBe(false);
    expect(covers({ ...c, folder: false }, n)).toBe(false);
  });
  it('asks again for a different card, a different brain or a gone card', () => {
    expect(nextAction(world(readiness(), { install: inst('proposed', { card: { ...card, id: 'c2' } }) }), yes()).kind).toBe('ask_again');
    expect(nextAction(world(readiness(), { install: inst('idle', { card: null }) }), yes()).kind).toBe('ask_again');
    expect(nextAction(world(readiness({ up: true }), { starters: [small] }), yes()).kind).toBe('ask_again');
  });
  it('a yes is remembered for a day, and junk is ignored', () => {
    expect(parseConsent(JSON.stringify(yes({ at: 1000 })), 2000)?.model).toBe('big:8b');
    expect(parseConsent(JSON.stringify(yes({ at: 1000 })), 1000 + CONSENT_LIFE_MS)).toBeNull();
    for (const bad of [null, 'x', '{}', '{"v":2,"at":1}']) expect(parseConsent(bad, 1)).toBeNull();
  });
});

describe('the next thing to do', () => {
  const next = (r: SetupReadiness, over: Partial<EasyWorld> = {}, c = yes()) => nextAction(world(r, over), c);
  it('walks install, wait, download, choose, folder, note, done', () => {
    expect(next(readiness())).toEqual({ kind: 'decide', cardId: 'c1' });
    expect(next(readiness(), { install: inst('running') })).toEqual({ kind: 'wait', what: 'install' });
    expect(next(readiness(), { install: inst('done') })).toEqual({ kind: 'wait', what: 'program' });
    expect(next(readiness({ up: true }), { install: inst('done') })).toEqual({ kind: 'download', model: 'big:8b' });
    expect(next(readiness({ up: true }), { download: dl('running') })).toEqual({ kind: 'wait', what: 'download' });
    expect(next(readiness({ up: true }), { download: dl('done') }, yes({ downloadStarted: true }))).toEqual({ kind: 'wait', what: 'brain' });
    expect(next(readiness({ up: true, models: ['other', 'big:8b'] }))).toEqual({ kind: 'select', ref: 'big:8b' });
    expect(next(readiness({ up: true, models: ['m'], selected: 'm' }))).toEqual({ kind: 'folder' });
    expect(next(readiness({ up: true, models: ['m'], selected: 'm', folder: 'X' }))).toEqual({ kind: 'first_task' });
    expect(next(readiness({ up: true, models: ['m'], selected: 'm', folder: 'X' }), {}, yes({ attemptId: 'done' }))).toEqual({ kind: 'done' });
  });
  it('never installs or downloads twice, also after a restart', () => {
    expect(next(readiness({ up: true }), { download: dl('running') }, yes({ downloadStarted: true })).kind).toBe('wait');
    // A low disk while the bytes arrive is not a reason to stop or to fetch something else.
    expect(next(readiness({ up: true, free: GB }), { download: dl('running') }).kind).toBe('wait');
    // Core restarted mid-pull: the same pull continues.
    expect(next(readiness({ up: true }), { download: dl('interrupted') }, yes({ downloadStarted: true }))).toEqual({ kind: 'download', model: 'big:8b' });
    expect(next(readiness(), { install: inst('done') }, yes({ decided: true })).kind).toBe('wait');
    // An old failure from before this yes does not block the download.
    expect(next(readiness({ up: true }), { download: dl('failed') }).kind).toBe('download');
  });
  it('each problem gets a plain failure', () => {
    const why = (r: SetupReadiness, over: Partial<EasyWorld>, c = yes()) => { const a = next(r, over, c); return a.kind === 'fail' ? a.failure.id : a.kind; };
    expect(why(readiness(), { online: false })).toBe('offline');
    expect(why(readiness({ up: true }), { online: false })).toBe('offline');
    expect(why(readiness(), { install: inst('failed', { cause: 'permission' }) })).toBe('permission');
    expect(why(readiness(), { install: inst('failed', { cause: 'no_winget' }) })).toBe('no_winget');
    expect(why(readiness(), { install: inst('failed', { cause: 'offline' }) })).toBe('offline');
    expect(why(readiness(), { install: inst('interrupted') })).toBe('install');
    expect(why(readiness({ up: true }), { download: dl('failed') }, yes({ downloadStarted: true }))).toBe('download');
    expect(why(readiness({ up: true, free: GB }), {})).toBe('no_space');
    expect(why(readiness(), { installedNotOpen: true, install: inst('idle', { card: null }) }, yes({ cardId: null }))).toBe('not_open');
  });
  it('every failure is one plain sentence with a button', () => {
    for (const id of ['offline', 'no_space', 'no_fit', 'permission', 'no_winget', 'not_open', 'install', 'download', 'reconnect', 'restart', 'probe', 'approval', 'task', 'other'] as FailureId[]) {
      const f = failureOf(id);
      expect(f.button.length).toBeGreaterThan(3); expect(f.sentence).not.toMatch(/\b(engine|model|workspace|thread|winget|port)s?\b/i);
    }
    expect(failureOf('no_space', null, 7 * GB).sentence).toContain('7.0 GB');
  });
  it('progress shows a percentage only for the download, which reports one', () => {
    expect(progressText({ kind: 'wait', what: 'download' }, dl('running'))).toBe('Downloading my brain: 20% (1.0 GB of 5.0 GB)');
    expect(progressText({ kind: 'wait', what: 'install' }, null)).not.toContain('%');
  });
});
