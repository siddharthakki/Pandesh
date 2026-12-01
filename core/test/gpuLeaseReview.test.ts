/**
 * Build 241, lead review of PR #167: one test per finding. Each failed on 279f392 and passes with the fix.
 * Scripted machine (status command + Ollama are fakes), real SQLite. No GPU, no real model.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { InferenceCoordinator, type LeaseMode } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader, type InferenceLabStatus } from '../runtime/inference/inferenceLabStatus';
import { OllamaAdapter, LlamaSwapAdapter, type EngineAdapter, type EngineOpResult } from '../runtime/inference/engineAdapters';
import { decideAcquire } from '../runtime/inference/gpuLeaseDecision';

class Machine {
  external = 6_700;
  resident = new Map<string, number>();
  ctx = new Map<string, number>();
  footprints: Record<string, number> = { 'gemma4:12b': 8_581, 'gemma4:26b-a4b-it-qat': 16_186 };
  statusRuns = 0;
  get used(): number { return this.external + [...this.resident.values()].reduce((a, b) => a + b, 0); }
  status(): InferenceLabStatus {
    return {
      schema: 'inferencelab-status/1', checkedAt: new Date().toISOString(),
      engines: [{ id: 'ollama', url: 'http://127.0.0.1:11434', reachable: true, responseMs: 5 }],
      loadedModels: [...this.resident].map(([id, vramMiB]) => ({ id, engine: 'ollama', vramMiB, context: this.ctx.get(id) ?? 32_768 })),
      gpu: { totalMiB: 24_576, usedMiB: this.used, freeMiB: 24_576 - this.used },
      externalVramMiB: this.external,
      footprints: { entries: Object.entries(this.footprints).map(([model_id, peak]) => ({ model_id, engine: 'ollama', ctx: 32_768, peak_mib_above_baseline: peak })) },
      loopbackOnly: true,
    };
  }
  ollama(): EngineAdapter {
    const op = (model: string): EngineOpResult => ({ outcome: 'ok', engine: 'ollama', model, latencyMs: 1 });
    return {
      id: 'ollama', baseUrl: 'fake',
      listModels: async () => Object.keys(this.footprints),
      resident: async () => [...this.resident].map(([model]) => ({ model, contextLength: this.ctx.get(model) ?? 32_768 })),
      load: async (model, opts) => {
        await new Promise((r) => setTimeout(r, 5)); // a load takes time: other requests interleave
        this.resident.set(model, opts.numCtx && opts.numCtx < 32_768 ? 6_000 : this.footprints[model] ?? 4_000);
        this.ctx.set(model, opts.numCtx ?? 32_768);
        return op(model);
      },
      unload: async (model) => { this.resident.delete(model); this.ctx.delete(model); return op(model); },
      infer: async (model) => ({ ...op(model), text: 'PONG' }),
    };
  }
}

let dir: string;
let db: CoreDatabase;
let m: Machine;
let clock: number;

function coordinator(mode: LeaseMode = 'enforce', cacheMs = 0): InferenceCoordinator {
  const status = new InferenceLabStatusReader({
    script: 'fake.ps1', exists: () => true, now: () => clock, cacheMs,
    run: async () => { m.statusRuns += 1; await new Promise((r) => setTimeout(r, 2)); return { code: 0, stdout: JSON.stringify(m.status()), timedOut: false }; },
  });
  return new InferenceCoordinator({ db, status, engines: { ollama: m.ollama() }, coreBusy: () => false, mode, now: () => clock, sleep: async (ms) => { clock += ms; } });
}
const leaseRows = (): number => db.get<{ n: number }>('SELECT COUNT(*) AS n FROM gpu_leases')!.n;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-review-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  m = new Machine();
  clock = Date.parse('2026-12-01T12:00:00Z');
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('BLOCKER 1: acquire honours the mode', () => {
  it('off (production default): no grant, no lease row, and Core\'s resident model is not evicted', async () => {
    const c = coordinator('off');
    await c.load('ollama', 'gemma4:26b-a4b-it-qat', { numCtx: 32_768 });
    const r = await c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 8_000 });
    expect(r).toMatchObject({ status: 'not_enforced', mode: 'off', lease_id: null });
    expect(leaseRows()).toBe(0);
    expect(m.resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
  });

  it('observe: records what it would do, grants nothing, evicts nothing', async () => {
    const c = coordinator('observe');
    await c.load('ollama', 'gemma4:26b-a4b-it-qat', { numCtx: 32_768 });
    const r = await c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 8_000 });
    expect(r).toMatchObject({ status: 'not_enforced', mode: 'observe', would: 'grant' });
    expect(leaseRows()).toBe(0);
    expect(m.resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
    expect(db.get("SELECT 1 AS x FROM runtime_events WHERE eventType = 'gpu_lease_observed'")).toBeTruthy();
  });
});

describe('SHOULD-FIX 2: observe does not add a status run to every turn', () => {
  it('a model already resident at the requested context is admitted without reading the machine', async () => {
    const c = coordinator('observe');
    await c.load('ollama', 'gemma4:12b', { numCtx: 32_768 });
    m.statusRuns = 0;
    await c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a1' });
    expect(m.statusRuns).toBe(0);
  });

  it('otherwise it uses the cached read (two turns within 2 s: one status run)', async () => {
    const c = coordinator('observe', 2_000);
    m.statusRuns = 0;
    await c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a1' });
    await c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a2' });
    expect(m.statusRuns).toBe(1);
  });
});

describe('SHOULD-FIX 3: a named measured model reserves its measured footprint', () => {
  it('a caller claiming 4,000 MiB for the 26B gets a 16,186 MiB reservation', async () => {
    const r = await coordinator().acquire({ holder: 'h', priority: 'background', expected_peak_vram_mib: 4_000, model_id: 'gemma4:26b-a4b-it-qat', engine: 'ollama', context: 32_768 });
    expect(r).toMatchObject({ status: 'grant', need_mib: 16_186 });
  });
});

describe('SHOULD-FIX 4: decisions are serialized and reserved', () => {
  it('the same holder twice at once gets one lease, not a 500', async () => {
    const c = coordinator();
    const [a, b] = await Promise.all([
      c.acquire({ holder: 'h', priority: 'background', expected_peak_vram_mib: 1_000 }),
      c.acquire({ holder: 'h', priority: 'background', expected_peak_vram_mib: 1_000 }),
    ]);
    expect(a.lease_id).toBeTruthy();
    expect(b.lease_id).toBe(a.lease_id);
  });

  it('two holders cannot both be granted the same gap', async () => {
    const c = coordinator();
    const rs = await Promise.all([
      c.acquire({ holder: 'h1', priority: 'background', expected_peak_vram_mib: 9_000 }),
      c.acquire({ holder: 'h2', priority: 'background', expected_peak_vram_mib: 9_000 }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual(['grant', 'wait']);
  });

  it('Core\'s own admitted load is reserved until its memory is visible', async () => {
    const c = coordinator();
    const admit = await c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a1' });
    expect(admit.kind).toBe('proceed');
    // Before Pi's load lands, an external holder asks for the same gap.
    const r = await c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 9_000 });
    expect(r.status).toBe('wait');
  });
});

describe('SHOULD-FIX 5: only models this Core loaded are Core\'s', () => {
  it('a model another Ollama client loaded (e.g. production Pandesh beside a scratch Core) is never evicted', async () => {
    m.resident.set('gemma4:26b-a4b-it-qat', 16_648); // loaded by someone else
    const r = await coordinator().acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 8_000 });
    expect(r.status).not.toBe('grant');
    expect(m.resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
  });

  it('a model this Core loaded is still its own (and idle, evictable)', async () => {
    const c = coordinator();
    await c.load('ollama', 'gemma4:26b-a4b-it-qat', { numCtx: 32_768 });
    const r = await c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 8_000 });
    expect(r).toMatchObject({ status: 'grant', evicted: [{ model_id: 'gemma4:26b-a4b-it-qat', outcome: 'ok' }] });
  });
});

describe('SHOULD-FIX 6: "already resident" means at this context', () => {
  it('resident at 8K, requested at 32K: a real fit decision, not 0 MiB', () => {
    const d = decideAcquire(
      { totalMiB: 24_576, usedMiB: 12_700, externalMiB: 6_700, statusAgeMs: 0 },
      [{ modelId: 'gemma4:12b', engine: 'ollama', vramMiB: 6_000, contextLength: 8_192, busy: false }],
      [], { holder: 'core:a1', priority: 'interactive', needMiB: 8_581, modelId: 'gemma4:12b', engine: 'ollama', numCtx: 32_768 }, { nowMs: 0 },
    );
    expect(d.needMiB).toBe(8_581);
  });

  it('resident at 32K, requested at 32K: no cost', () => {
    const d = decideAcquire(
      { totalMiB: 24_576, usedMiB: 15_281, externalMiB: 6_700, statusAgeMs: 0 },
      [{ modelId: 'gemma4:12b', engine: 'ollama', vramMiB: 8_581, contextLength: 32_768, busy: false }],
      [], { holder: 'core:a1', priority: 'interactive', needMiB: 8_581, modelId: 'gemma4:12b', engine: 'ollama', numCtx: 32_768 }, { nowMs: 0 },
    );
    expect(d).toMatchObject({ kind: 'grant', needMiB: 0 });
  });
});

describe('NIT: engine URLs must be loopback (no cloud path)', () => {
  it('a non-loopback engine URL is refused', () => {
    expect(() => new OllamaAdapter('http://10.0.0.5:11434')).toThrow(/loopback/);
    expect(() => new LlamaSwapAdapter('https://example.com')).toThrow(/loopback/);
    expect(() => new OllamaAdapter('http://127.0.0.1:11434')).not.toThrow();
  });
});

describe('NIT: release is idempotent', () => {
  it('a second release records no second event', async () => {
    const c = coordinator();
    const g = await c.acquire({ holder: 'h', priority: 'background', expected_peak_vram_mib: 1_000 });
    await Promise.all([c.release({ lease_id: String(g.lease_id), holder: 'h' }), c.release({ lease_id: String(g.lease_id), holder: 'h' })]);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM runtime_events WHERE eventType = 'gpu_lease_released'")!.n).toBe(1);
  });
});
