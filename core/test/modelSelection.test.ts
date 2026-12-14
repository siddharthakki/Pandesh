/** The model selection service with fakes: choices, verdicts and warm-up are fakes; the database is real. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { ModelSelectionService, type WarmUpResult } from '../runtime/modelSelection';
import type { ModelChoiceEntry, ModelChoices } from '../runtime/modelChoices';
import { modelQueryTokens } from '../shared/modelQueryTokens';

const QWEN4 = 'llama-swap#strata-qwen4-35b-a3b-iq3xxs';
const QWEN3 = 'qwen3:8b';
const GEMMA = 'gemma4:26b-a4b-it-qat';

function choices(extra: ModelChoiceEntry[] = [], list: string[] = [QWEN4, QWEN3, GEMMA]): ModelChoices {
  const all: Record<string, ModelChoiceEntry> = {
    [QWEN4]: { ref: QWEN4, engine: 'llama-swap', model: 'strata-qwen4-35b-a3b-iq3xxs', selectable: true, loaded: residentQwen4, canSee: true },
    [QWEN3]: { ref: QWEN3, engine: 'ollama', model: QWEN3, selectable: true, loaded: false },
    [GEMMA]: { ref: GEMMA, engine: 'ollama', model: GEMMA, selectable: true, loaded: false },
  };
  return {
    at: 'x', auto: { selectable: true },
    engines: [
      { id: 'ollama', label: 'Ollama', kind: 'ollama', baseUrl: '', reachable: true, modelCount: 2, loaded: [] },
      { id: 'llama-swap', label: 'Strata', kind: 'llama-swap', baseUrl: '', reachable: true, modelCount: 1, loaded: [] },
    ],
    choices: [...list.map((r) => all[r]), ...extra], problems: [],
  };
}

let dir: string; let db: CoreDatabase;
let list: string[]; let warm: WarmUpResult; let warmCalls: string[]; let verdictFor: Record<string, { selectable: boolean; code?: string; reason?: string }>;
let events: string[];
let residentQwen4 = false;
let hardware: { gpu: { name: string; totalVramMb: number; freeVramMb: number } | null; ramTotalMiB: number; ramFreeMiB: number };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'model-selection-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  hardware = { gpu: { name: 'RTX 3090', totalVramMb: 24_576, freeVramMb: 4_000 }, ramTotalMiB: 65_536, ramFreeMiB: 30_000 };
  residentQwen4 = false; list = [QWEN4, QWEN3, GEMMA]; warm = { ok: true, ms: 5 }; warmCalls = []; verdictFor = {}; events = [];
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function service(opts: { legacy?: string | null; now?: () => number } = {}): ModelSelectionService {
  return new ModelSelectionService({
    db, listChoices: async () => choices([], list), check: async (ref) => verdictFor[ref] ?? { selectable: true },
    warmUp: async (ref) => { warmCalls.push(ref); return warm; },
    hardware: async () => hardware, legacyDefault: () => opts.legacy ?? null, publish: (e) => events.push(e.eventType), now: opts.now, choicesCacheMs: 0,
  });
}
const rows = (): number => db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM model_selection) + (SELECT COUNT(*) FROM model_selection_history) + (SELECT COUNT(*) FROM runtime_events) AS n')!.n;

describe('resolve across all engines', () => {
  it('"qwen" is ambiguous (Qwen4 on Strata and qwen3 on Ollama), never shortest-wins', async () => {
    const r = await service().resolve('qwen');
    expect(r.kind).toBe('ambiguous');
    expect(r.matches.map((m) => m.ref).sort()).toEqual([QWEN3, QWEN4].sort());
    expect(r.matches[0].ref).toBe(QWEN4); // loaded first: an order for the question, not a pick
  });
  it('"qwen four", "strata qwen" and "qwen 4" mean Qwen4', async () => {
    for (const said of ['qwen four', 'strata qwen', 'qwen 4', 'llama swap qwen four', 'qwen4']) {
      const r = await service().resolve(said);
      expect(r.kind === 'exact' && r.pick.ref, said).toBe(QWEN4);
    }
  });
  it('a single Gemma is exact, "gemma on ollama" narrows by engine, unknown is none', async () => {
    expect((await service().resolve('gemma')) ).toMatchObject({ kind: 'exact', pick: { ref: GEMMA } });
    expect(await service().resolve('gemma on ollama')).toMatchObject({ kind: 'exact', pick: { ref: GEMMA } });
    expect(await service().resolve('mistral')).toMatchObject({ kind: 'none' });
    expect(await service().resolve('')).toMatchObject({ kind: 'none' });
  });
  it('the same name on two engines is ambiguous until an engine is named', async () => {
    const svc = new ModelSelectionService({ db, choicesCacheMs: 0, listChoices: async () => choices([{ ref: 'llama-swap#gemma4-26b', engine: 'llama-swap', model: 'gemma4-26b', selectable: true }]) });
    expect((await svc.resolve('gemma')).kind).toBe('ambiguous');
    expect((await svc.resolve('gemma on strata'))).toMatchObject({ kind: 'exact', pick: { ref: 'llama-swap#gemma4-26b' } });
  });
  it('a model Core refuses is not offered, and the reason comes back', async () => {
    const svc = new ModelSelectionService({ db, choicesCacheMs: 0, listChoices: async () => choices([{ ref: 'nomic-embed-text', engine: 'ollama', model: 'nomic-embed-text', selectable: false, reason: 'embedding model' }]) });
    expect(await svc.resolve('nomic embed')).toMatchObject({ kind: 'none', unavailable: [{ ref: 'nomic-embed-text', reason: 'embedding model' }] });
  });
  it('number words are shared tokens', () => { expect(modelQueryTokens('gemma twelve b')).toEqual(['gemma', '12b']); });
});

describe('select, verify, restore', () => {
  it('a failed warm-up keeps the previous model and says why', async () => {
    const svc = service();
    await svc.select({ ref: GEMMA, source: 'header' });
    warm = { ok: false, code: 'load_timeout', reason: 'Qwen4 did not answer in time', ms: 9 };
    const r = await svc.select({ ref: QWEN4, source: 'voice' });
    expect(r).toMatchObject({ ok: false, code: 'load_timeout', reason: 'Qwen4 did not answer in time' });
    expect((await svc.status()).selected).toBe(GEMMA);
    expect(events).toContain('model.failed');
  });
  it('a refused verdict writes nothing; a ready switch emits changed, loading and ready', async () => {
    const svc = service();
    verdictFor[QWEN3] = { selectable: false, code: 'embedding_only', reason: 'cannot chat' };
    expect(await svc.select({ ref: QWEN3, source: 'tray' })).toMatchObject({ ok: false, code: 'embedding_only' });
    expect(db.get('SELECT 1 FROM model_selection')).toBeUndefined();
    const ok = await svc.select({ ref: QWEN4, source: 'voice' });
    expect(ok).toMatchObject({ ok: true, phase: 'ready', verified: 'warmed', appliesTo: 'now', changed: true });
    expect(events).toEqual(expect.arrayContaining(['model.loading', 'model.selection.changed', 'model.ready']));
  });
  it('REVIEW 2026-12-14: a model only listed (no warm-up answered) is selected, never announced as ready/loaded', async () => {
    const svc = new ModelSelectionService({
      db, listChoices: async () => choices([], list), check: async () => ({ selectable: true }),
      warmUp: async () => undefined, hardware: async () => hardware, legacyDefault: () => null, publish: (e) => events.push(e.eventType), choicesCacheMs: 0,
    });
    const r = await svc.select({ ref: GEMMA, source: 'voice' });
    expect(r).toMatchObject({ ok: true, verified: 'listed', changed: true });
    expect(events).toContain('model.selection.changed');
    expect(events).not.toContain('model.ready');
    const s = await svc.status();
    expect(s.selected).toBe(GEMMA);
    expect(s.loaded).not.toContain(GEMMA);
  });
  it('ACCEPTANCE b324: a model its engine already reports loaded is selected without a warm-up (resident), and is ready', async () => {
    residentQwen4 = true;
    const svc = service();
    const r = await svc.select({ ref: QWEN4, source: 'voice' });
    expect(r).toMatchObject({ ok: true, verified: 'resident', changed: true });
    expect(warmCalls).toEqual([]);
    expect(events).toContain('model.ready');
  });
  it('precedence: task > conversation > default > Auto', async () => {
    const svc = service();
    expect((await svc.status()).selected).toBe('auto');
    await svc.select({ ref: GEMMA, source: 'api' });
    await svc.select({ ref: QWEN3, scope: 'conversation', conversationId: 'c1', source: 'api' });
    await svc.select({ ref: QWEN4, scope: 'task', taskId: 't1', source: 'api' });
    expect((await svc.status()).selected).toBe(GEMMA);
    expect((await svc.status({ conversationId: 'c1' })).selected).toBe(QWEN3);
    expect((await svc.status({ conversationId: 'c1', taskId: 't1' })).selected).toBe(QWEN4);
    expect((await svc.status({ conversationId: 'other' })).selected).toBe(GEMMA);
    expect(svc.effectiveRef({ conversationId: 'c1' })).toBe(QWEN3);
  });
  it('restorePrevious goes back through the same verification and keeps the model on failure', async () => {
    const svc = service();
    await svc.select({ ref: GEMMA, source: 'api' });
    await svc.select({ ref: QWEN4, source: 'api' });
    expect((await svc.status()).previous).toBe(GEMMA);
    warm = { ok: false, code: 'oom', reason: 'out of memory', ms: 1 };
    expect(await svc.restorePrevious({ source: 'voice' })).toMatchObject({ ok: false, code: 'oom' });
    expect((await svc.status()).selected).toBe(QWEN4);
    warm = { ok: true, ms: 1 };
    expect(await svc.restorePrevious({ source: 'voice' })).toMatchObject({ ok: true });
    expect((await svc.status()).selected).toBe(GEMMA);
    expect((await service().restorePrevious({ source: 'voice', scope: 'conversation', conversationId: 'none' }))).toMatchObject({ ok: false, code: 'no_previous' });
  });
  it('the same selection again writes nothing, warms nothing, announces nothing', async () => {
    const svc = service();
    await svc.select({ ref: QWEN4, source: 'api' });
    const before = rows(); const warmed = warmCalls.length;
    for (let i = 0; i < 20; i++) expect(await svc.select({ ref: QWEN4, source: 'voice' })).toMatchObject({ ok: true, changed: false });
    expect(rows()).toBe(before); expect(warmCalls.length).toBe(warmed);
  });
});

describe('a running attempt is never changed', () => {
  const live = (status = 'running') => {
    db.run("INSERT INTO conversations (id, createdAt, updatedAt, mode, title) VALUES ('c1', ?, ?, 'baat_kar', 't')", [new Date().toISOString(), new Date().toISOString()]);
    db.run(`INSERT INTO requests (id, createdAt, clientId, currentMessage, requestedMode, resolvedMode, routeReason, correlationId, conversationId) VALUES ('r1', ?, 'c', 'm', 'baat_kar', 'baat_kar', 'x', 'k', 'c1')`, [new Date().toISOString()]);
    db.run('INSERT INTO attempts (id, requestId, kind, status, createdAt, updatedAt, revision) VALUES (?, ?, ?, ?, ?, ?, 1)', ['a1', 'r1', 'initial', status, new Date().toISOString(), new Date().toISOString()]);
  };
  it('default select during a run is stored for the next turn, with no warm-up under the running model', async () => {
    live();
    const svc = service();
    const r = await svc.select({ ref: QWEN4, source: 'voice' });
    expect(r).toMatchObject({ ok: true, phase: 'stored', appliesTo: 'next_turn', verified: 'deferred' });
    expect(warmCalls).toEqual([]);
    expect(svc.effectiveRef()).toBe(QWEN4);
  });
  it('task-scope select on a running task is refused with a reason', async () => {
    live();
    const r = await service().select({ ref: QWEN4, scope: 'task', taskId: 'a1', source: 'api' });
    expect(r).toMatchObject({ ok: false, code: 'task_running' });
    expect(db.get('SELECT 1 FROM model_selection')).toBeUndefined();
  });
  it('a finished attempt does not hold the selection back', async () => {
    live('completed');
    expect(await service().select({ ref: QWEN4, source: 'voice' })).toMatchObject({ ok: true, appliesTo: 'now' });
  });
});

describe('one-time import and idle reads', () => {
  it('selected-model.json is imported once as the default when empty, never again', async () => {
    const first = service({ legacy: GEMMA });
    expect(first.effectiveRef()).toBe(GEMMA);
    await first.select({ ref: QWEN4, source: 'api' });
    expect(service({ legacy: QWEN3 }).effectiveRef()).toBe(QWEN4); // meta says imported: the file is ignored
  });
  it('the host\'s Auto marker and a cloud pick are not imported as models', () => {
    expect(service({ legacy: '__auto__' }).effectiveRef()).toBeNull();
    db.run("DELETE FROM model_selection_meta"); db.run('DELETE FROM model_selection');
    expect(service({ legacy: 'openrouter::x' }).effectiveRef()).toBeNull();
  });
  it('200 idle status reads write nothing', async () => {
    const svc = service({ legacy: GEMMA });
    const before = rows();
    for (let i = 0; i < 200; i++) await svc.status({ conversationId: 'c1' });
    expect(rows()).toBe(before);
  });
});

describe('phase 2: status facts, load estimate, restart', () => {
  it('status carries engine, vision, context and GPU/RAM; context is marked configured unless the engine said', async () => {
    const svc = service();
    await svc.select({ ref: QWEN4, source: 'api' });
    const s = await svc.status();
    expect(s).toMatchObject({ selected: QWEN4, engine: 'llama-swap', engineLabel: 'Strata', vision: true, effectiveContext: 32_768, contextIsConfigured: true,
      gpu: { name: 'RTX 3090', totalMiB: 24_576, freeMiB: 4_000, usedMiB: 20_576 }, ram: { totalMiB: 65_536, freeMiB: 30_000 } });
    const measured = new ModelSelectionService({ db, choicesCacheMs: 0, listChoices: async () => choices(), hardware: async () => hardware, contextOf: () => ({ effective: 65_536, note: 'differs' }) });
    expect(await measured.status()).toMatchObject({ effectiveContext: 65_536, contextNote: 'differs' });
    expect((await measured.status()).contextIsConfigured).toBeUndefined();
  });
  it('a CPU-only PC reports no GPU without an error, and an unreadable probe just omits the figures', async () => {
    hardware = { gpu: null, ramTotalMiB: 16_384, ramFreeMiB: 9_000 };
    const s = await service().status();
    expect(s.gpu).toBeNull();
    expect(s.ram).toEqual({ totalMiB: 16_384, freeMiB: 9_000 });
    const broken = new ModelSelectionService({ db, choicesCacheMs: 0, listChoices: async () => choices(), hardware: async () => { throw new Error('probe failed'); } });
    const b = await broken.status();
    expect(b.gpu).toBeUndefined();
  });
  it('a measured load time is kept (only real loads) and offered to the next resolve', async () => {
    const svc = service();
    warm = { ok: true, ms: 400 };
    await svc.select({ ref: GEMMA, source: 'api' });
    expect(svc.loadEstimate(GEMMA)).toBeUndefined(); // a quick answer is not a load
    warm = { ok: true, ms: 24_800 };
    await svc.select({ ref: QWEN4, source: 'api' });
    expect(svc.loadEstimate(QWEN4)).toBe(24_800);
    const r = await svc.resolve('qwen four');
    expect(r.kind === 'exact' && r.pick.loadEstimateMs).toBe(24_800);
    expect((await svc.status()).loadEstimateMs).toBe(24_800);
  });
  it('the selection survives a Core restart (a new service over the same database)', async () => {
    await service().select({ ref: QWEN4, source: 'voice' });
    await service().select({ ref: GEMMA, scope: 'conversation', conversationId: 'c1', source: 'voice' });
    const after = service();
    expect(after.effectiveRef()).toBe(QWEN4);
    expect(after.effectiveRef({ conversationId: 'c1' })).toBe(GEMMA);
    expect((await after.status()).selected).toBe(QWEN4);
  });
});
