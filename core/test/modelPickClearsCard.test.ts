/** 2027-01-01: a pick on the phone loaded the new model beside the old one on one card; both stood still. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { ModelSelectionService } from '../runtime/modelSelection';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { otherPickLoading } from '../runtime/inference/pickLoading';
import { clearModelAwarenessCache, pandeshModelRefs } from '../runtime/modelAwareness';

const QWEN = 'llama-swap#qwen4';
const GEMMA = 'gemma4:26b';
let dir: string; let db: CoreDatabase; let log: string[];
let resident: Record<string, string[]>;
let during: (() => void) | null;

const adapter = (id: string) => ({
  id,
  resident: async () => resident[id].map((model) => ({ model })),
  unload: async (model: string) => { log.push(`unload ${id} ${model}`); resident[id] = resident[id].filter((m) => m !== model); return { outcome: 'ok', engine: id, model, latencyMs: 1 }; },
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pick-card-')); db = openCoreDatabase(path.join(dir, 'core.db')).db;
  log = []; during = null; resident = { ollama: [], 'llama-swap': ['qwen4'] };
  clearModelAwarenessCache();
  const engines: Record<string, ReturnType<typeof adapter>> = { ollama: adapter('ollama'), 'llama-swap': adapter('llama-swap') };
  setActiveInferenceCoordinator({
    engine: (id: string) => engines[id], engineIds: () => Object.keys(engines),
    load: async (id: string, model: string, opts: { numCtx?: number }) => { log.push(`load ${id} ${model} ${opts?.numCtx ?? '-'}`); during?.(); resident[id].push(model); return { outcome: 'ok', engine: id, model, latencyMs: 1 }; },
  } as never);
});
afterEach(() => { setActiveInferenceCoordinator(undefined); clearModelAwarenessCache(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const service = () => new ModelSelectionService({
  db, choicesCacheMs: 0, check: async () => ({ selectable: true }), hardware: async () => ({ gpu: null, ramTotalMiB: 1, ramFreeMiB: 1 }),
  listChoices: async () => ({ at: 'x', auto: { selectable: true }, engines: [], choices: [], problems: [] }), legacyDefault: () => QWEN,
});

describe('picking another model', () => {
  it('clears the old one first, also when an earlier run of Pandesh loaded it, and asks for the context a chat uses', async () => {
    const svc = service();
    expect(pandeshModelRefs()).toEqual([]); // after a restart Pandesh does not know who loaded Qwen
    expect(await svc.select({ ref: GEMMA, source: 'mobile' })).toMatchObject({ ok: true, verified: 'warmed' });
    expect(log).toEqual(['unload llama-swap qwen4', 'load ollama gemma4:26b 32768']);
    log.length = 0;
    await svc.select({ ref: QWEN, source: 'mobile' });
    expect(log).toEqual(['unload ollama gemma4:26b', 'load llama-swap qwen4 -']);
  });
  it('leaves a model alone that Pandesh was never set to', async () => {
    resident.ollama = ['another-apps-model'];
    await service().select({ ref: GEMMA, source: 'mobile' });
    expect(log).not.toContain('unload ollama another-apps-model');
  });
  it('a restart right after the switch still knows which model was left behind', async () => {
    await service().select({ ref: GEMMA, source: 'mobile' });
    clearModelAwarenessCache();
    service();
    expect(pandeshModelRefs()).toEqual([QWEN]);
  });
  it('a turn on another model can see that the pick is loading, and only until it is loaded', async () => {
    const seen: Array<string | null> = [];
    during = () => { seen.push(otherPickLoading(QWEN), otherPickLoading(GEMMA)); };
    await service().select({ ref: GEMMA, source: 'mobile' });
    expect(seen).toEqual([GEMMA, null]);
    expect(otherPickLoading(QWEN)).toBeNull();
  });
  it('the newer of two picks wins, also when the older one finishes last', async () => {
    let free!: () => void; const held = new Promise<void>((r) => { free = r; });
    const svc = new ModelSelectionService({
      db, choicesCacheMs: 0, check: async () => ({ selectable: true }), hardware: async () => ({ gpu: null, ramTotalMiB: 1, ramFreeMiB: 1 }),
      listChoices: async () => ({ at: 'x', auto: { selectable: true }, engines: [], choices: [], problems: [] }), legacyDefault: () => QWEN,
      warmUp: async (ref) => { if (ref === GEMMA) await held; return { ok: true, ms: 1 }; },
    });
    const older = svc.select({ ref: GEMMA, source: 'mobile' });
    expect(await svc.select({ ref: 'third:8b', source: 'mobile' })).toMatchObject({ ok: true });
    free();
    expect(await older).toMatchObject({ ok: false, code: 'superseded' });
    expect(svc.effectiveRef()).toBe('third:8b');
  });
});
