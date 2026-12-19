/**
 * Idle reclamation and the gpuCoordination summary (C1): fakes only; no GPU, llama-swap, Ollama or nvidia-smi is touched.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { InferenceCoordinator, RECLAIM_MAX_FAILURES, resolveIdleReclaimMs } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader, type InferenceLabStatus } from '../runtime/inference/inferenceLabStatus';
import type { EngineAdapter, EngineOpResult } from '../runtime/inference/engineAdapters';

const MIN = 60_000;
let dir: string;
let db: CoreDatabase;
let clock: number;
let busy: boolean;
let resident: Map<string, number>; // model -> MiB
let unloads: string[];
let failUnload: boolean;
let external: number;

function status(): InferenceLabStatus {
  const used = external + [...resident.values()].reduce((a, b) => a + b, 0);
  return {
    schema: 'inferencelab-status/1', checkedAt: new Date().toISOString(),
    engines: [{ id: 'ollama', url: 'http://127.0.0.1:1', reachable: true, responseMs: 1 }],
    loadedModels: [...resident].map(([id, vramMiB]) => ({ id, engine: 'ollama', vramMiB, context: 32_768 })),
    gpu: { totalMiB: 24_576, usedMiB: used, freeMiB: 24_576 - used },
    externalVramMiB: external,
    footprints: { entries: [] },
    loopbackOnly: true,
  } as InferenceLabStatus;
}
function engine(): EngineAdapter {
  const op = (model: string, outcome: EngineOpResult['outcome'] = 'ok'): EngineOpResult => ({ outcome, engine: 'ollama', model, latencyMs: 1 });
  return {
    id: 'ollama', baseUrl: 'fake',
    listModels: async () => [...resident.keys()],
    resident: async () => [...resident].map(([model]) => ({ model, contextLength: 32_768 })),
    load: async (model) => { resident.set(model, 8_000); return op(model); },
    unload: async (model) => { unloads.push(model); if (failUnload) return op(model, 'unload_unverified'); resident.delete(model); return op(model); },
  } as unknown as EngineAdapter;
}
function coordinator(mode: 'off' | 'observe' | 'enforce'): InferenceCoordinator {
  const reader = new InferenceLabStatusReader({
    script: 'fake.ps1', exists: () => true, now: () => clock, cacheMs: 0,
    run: async () => ({ code: 0, stdout: JSON.stringify(status()), timedOut: false }),
  });
  return new InferenceCoordinator({ db, status: reader, engines: { ollama: engine() }, coreBusy: () => busy, mode, now: () => clock, sleep: async (ms) => { clock += ms; } });
}
const events = (): number => db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE eventType LIKE 'gpu_idle_reclaim%'")!.n;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-idle-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  clock = Date.parse('2026-12-19T10:00:00Z');
  busy = false; resident = new Map(); unloads = []; failUnload = false; external = 6_000;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('resolveIdleReclaimMs', () => {
  it('is off unless a positive number of minutes is set', () => {
    expect(resolveIdleReclaimMs(undefined)).toBe(0);
    expect(resolveIdleReclaimMs('0')).toBe(0);
    expect(resolveIdleReclaimMs('abc')).toBe(0);
    expect(resolveIdleReclaimMs('15')).toBe(15 * MIN);
  });
});

describe('reclaimIdle', () => {
  it("unloads only the model this Core loaded, never another client's", async () => {
    resident.set('someone-elses:7b', 5_000);
    const c = coordinator('enforce');
    await c.load('ollama', 'pandesh-model', { numCtx: 32_768 });
    clock += 20 * MIN;
    const r = await c.reclaimIdle(15 * MIN);
    expect(r.reclaimed).toEqual(['ollama:pandesh-model']);
    expect(unloads).toEqual(['pandesh-model']);
    expect(resident.has('someone-elses:7b')).toBe(true);
  });

  it('does nothing before the idle time, while Pandesh is busy, or in mode off; using the model restarts the clock', async () => {
    const c = coordinator('enforce');
    await c.load('ollama', 'pandesh-model', { numCtx: 32_768 });
    clock += 10 * MIN;
    expect((await c.reclaimIdle(15 * MIN)).reclaimed).toEqual([]);
    clock += 10 * MIN; busy = true;
    expect((await c.reclaimIdle(15 * MIN)).reclaimed).toEqual([]);
    busy = false;
    await c.admitLoad({ model: 'pandesh-model', engine: 'ollama', numCtx: 32_768, attemptId: 'turn-1' }); // a turn uses it
    expect((await c.reclaimIdle(15 * MIN)).reclaimed).toEqual([]);
    expect(unloads).toEqual([]);
    const off = coordinator('off');
    expect((await off.reclaimIdle(1)).reclaimed).toEqual([]);
  });

  it('observe records once and unloads nothing; repeated ticks write nothing more', async () => {
    const c = coordinator('observe');
    await c.load('ollama', 'pandesh-model', { numCtx: 32_768 });
    clock += 30 * MIN;
    expect((await c.reclaimIdle(15 * MIN)).observed).toEqual(['ollama:pandesh-model']);
    const after = events();
    for (let i = 0; i < 200; i += 1) await c.reclaimIdle(15 * MIN);
    expect(events()).toBe(after);
    expect(unloads).toEqual([]);
  });

  it('stops after repeated failures instead of retrying forever', async () => {
    failUnload = true;
    const c = coordinator('enforce');
    await c.load('ollama', 'pandesh-model', { numCtx: 32_768 });
    clock += 30 * MIN;
    for (let i = 0; i < 20; i += 1) await c.reclaimIdle(15 * MIN);
    expect(unloads.length).toBe(RECLAIM_MAX_FAILURES);
  });

  it('a model that already left the engine is forgotten without an unload', async () => {
    const c = coordinator('enforce');
    await c.load('ollama', 'pandesh-model', { numCtx: 32_768 });
    resident.delete('pandesh-model');
    clock += 30 * MIN;
    expect((await c.reclaimIdle(15 * MIN)).reclaimed).toEqual([]);
    expect(unloads).toEqual([]);
    expect((c.coordinationSummary({}).owned_models as unknown[]).length).toBe(0);
  });
});

describe('coordinationSummary', () => {
  it('reports modes, flags and ownership from cached state only', async () => {
    const c = coordinator('observe');
    expect(c.coordinationSummary({})).toMatchObject({ lease_mode: 'observe', gateway_mode: 'off', gateway_url: null, idle_reclaim_min: 0, active_leases: 0, owned_models: [] });
    expect(c.coordinationSummary({ PANDESH_GATEWAY_MODE: 'on', PANDESH_GPU_IDLE_RECLAIM_MIN: '10' })).toMatchObject({ gateway_mode: 'on', gateway_url: 'http://127.0.0.1:18090', idle_reclaim_min: 10 });
  });
});
