/**
 * Core as GPU lease authority (InferenceLab GPU Lease Protocol v1.1) with a scripted machine: the status command and
 * the engines are fakes, the database is real. No model is loaded and nothing touches the GPU.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader, type InferenceLabStatus, type StatusMemory } from '../runtime/inference/inferenceLabStatus';
import type { EngineAdapter, EngineOpResult } from '../runtime/inference/engineAdapters';

/** A tiny simulated machine: an Ollama with resident models, external VRAM, and a status command reading it. */
class Machine {
  external = 6_700;
  resident = new Map<string, number>();
  footprints: Record<string, number> = { 'gemma4:12b': 8_581, 'gemma4:26b-a4b-it-qat': 16_186 };
  statusRuns = 0;
  failLoad = new Set<string>();
  /** When set, footprints carry this KV type and the status echoes it as the server's (D1 exact provenance). */
  exactKv: string | undefined;
  /** System memory block; undefined = the status command does not report it (yet). */
  memory: StatusMemory | undefined;
  /** Measured RAM/commit peaks per model (InferenceLab footprints `peak_ram_mib`). */
  ramPeaks: Record<string, number> = {};
  get used(): number { return this.external + [...this.resident.values()].reduce((a, b) => a + b, 0); }
  status(): InferenceLabStatus {
    return {
      schema: 'inferencelab-status/1', checkedAt: new Date().toISOString(),
      engines: [{ id: 'ollama', url: 'http://127.0.0.1:11434', reachable: true, responseMs: 5 }],
      loadedModels: [...this.resident].map(([id, vramMiB]) => ({ id, engine: 'ollama', vramMiB, context: 32_768 })),
      gpu: { totalMiB: 24_576, usedMiB: this.used, freeMiB: 24_576 - this.used },
      externalVramMiB: this.external,
      footprints: { entries: Object.entries(this.footprints).map(([model_id, peak]) => ({ model_id, engine: 'ollama', ctx: 32_768, peak_mib_above_baseline: peak, ...(this.exactKv ? { kv_type: this.exactKv } : {}), ...(this.ramPeaks[model_id] != null ? { peak_ram_mib: this.ramPeaks[model_id] } : {}) })) },
      ...(this.memory ? { memory: this.memory } : {}),
      ...(this.exactKv ? { ollamaKvCacheType: this.exactKv } : {}),
      loopbackOnly: true,
    };
  }
  ollama(): EngineAdapter {
    const op = (model: string, outcome: EngineOpResult['outcome'] = 'ok'): EngineOpResult => ({ outcome, engine: 'ollama', model, latencyMs: 1 });
    return {
      id: 'ollama', baseUrl: 'fake',
      listModels: async () => Object.keys(this.footprints),
      resident: async () => [...this.resident].map(([model]) => ({ model, contextLength: 32_768 })),
      load: async (model) => {
        if (this.failLoad.has(model)) return op(model, 'model_not_found');
        this.resident.set(model, this.footprints[model] ?? 4_000);
        return op(model);
      },
      unload: async (model) => { this.resident.delete(model); return op(model); },
      infer: async (model) => ({ ...op(model), text: 'PONG', outputTokens: 2 }),
    };
  }
}

let dir: string;
let db: CoreDatabase;
let m: Machine;
let clock: number;
let busy: boolean;

function coordinator(mode: 'off' | 'observe' | 'enforce' = 'enforce', database: CoreDatabase = db): InferenceCoordinator {
  const status = new InferenceLabStatusReader({
    script: 'fake.ps1', exists: () => true, now: () => clock, cacheMs: 0,
    run: async () => { m.statusRuns += 1; return { code: 0, stdout: JSON.stringify(m.status()), timedOut: false }; },
  });
  return new InferenceCoordinator({ db: database, status, engines: { ollama: m.ollama() }, coreBusy: () => busy, mode, now: () => clock, sleep: async (ms) => { clock += ms; } });
}

const rowCount = (): number => db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM gpu_leases) + (SELECT COUNT(*) FROM runtime_events) AS n')!.n;
const leaseChanges = (): string => JSON.stringify(db.all('SELECT * FROM gpu_leases ORDER BY id'));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-lease-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  m = new Machine();
  clock = Date.parse('2026-12-01T10:00:00Z');
  busy = false;
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('lease lifecycle', () => {
  it('grant → renew → release, with the freed memory verified', async () => {
    const c = coordinator();
    const g = await c.acquire({ holder: 'inferencelab-llamacpp', purpose: 'test', priority: 'background', expected_peak_vram_mib: 4_000, max_duration_s: 600 });
    expect(g).toMatchObject({ status: 'grant' });
    m.external += 4_000; // the holder loads its model (memory InferenceLab, not Ollama, holds)
    expect(c.renew({ lease_id: String(g.lease_id), holder: 'inferencelab-llamacpp' })).toMatchObject({ status: 'ok' });
    const releasing = c.release({ lease_id: String(g.lease_id), holder: 'inferencelab-llamacpp' });
    m.external -= 4_000; // the holder unloads
    expect(await releasing).toMatchObject({ status: 'released', verified_free: true });
    expect(await c.release({ lease_id: String(g.lease_id), holder: 'inferencelab-llamacpp' })).toMatchObject({ status: 'already_released' });
  });

  it('a retried acquire from the same holder returns the same lease (one active lease per holder)', async () => {
    const c = coordinator();
    const a = await c.acquire({ holder: 'h', priority: 'background', expected_peak_vram_mib: 1_000 });
    const b = await c.acquire({ holder: 'h', priority: 'background', expected_peak_vram_mib: 1_000 });
    expect(b.lease_id).toBe(a.lease_id);
  });

  it('refuses a 19 GB request beside ~6.7 GB of other applications, and unloads nothing', async () => {
    m.resident.set('gemma4:26b-a4b-it-qat', 16_648);
    const c = coordinator();
    const r = await c.acquire({ holder: 'inferencelab-ninfer', priority: 'background', expected_peak_vram_mib: 19_000 });
    expect(r).toMatchObject({ status: 'refuse' });
    expect(m.resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
  });

  it('makes room by unloading Pandesh\'s idle model only, verified', async () => {
    const c = coordinator();
    await c.load('ollama', 'gemma4:26b-a4b-it-qat', { numCtx: 32_768 }); // this Core's own model
    const r = await c.acquire({ holder: 'inferencelab-llamacpp', priority: 'background', expected_peak_vram_mib: 8_000 });
    expect(r).toMatchObject({ status: 'grant', evicted: [{ model_id: 'gemma4:26b-a4b-it-qat', outcome: 'ok' }] });
  });

  it('waits while a Pandesh turn is using its model', async () => {
    const c = coordinator();
    await c.load('ollama', 'gemma4:26b-a4b-it-qat', { numCtx: 32_768 });
    busy = true;
    const r = await c.acquire({ holder: 'inferencelab-llamacpp', priority: 'background', expected_peak_vram_mib: 8_000 });
    expect(r).toMatchObject({ status: 'wait' });
    expect(m.resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
  });
});

describe('cooperative preemption', () => {
  it('a Pandesh turn that needs the GPU asks the background holder to release; the holder sees it on renew', async () => {
    // (When the holder does release in time, admission proceeds: covered live by qualification leg (b).)
    const c = coordinator();
    // The holder names its model, so Core can confirm the load (engine reports it resident) and knows it is temporary.
    const g = await c.acquire({ holder: 'inferencelab-bench', priority: 'background', expected_peak_vram_mib: 16_186, model_id: 'gemma4:26b-a4b-it-qat', engine: 'ollama', context: 32_768 });
    m.resident.set('gemma4:26b-a4b-it-qat', 16_186); // the holder loaded it
    // The holder never releases: after the bounded wait the turn is refused with a reason; nothing is killed.
    const admit = await c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'att_1' });
    expect(admit).toMatchObject({ kind: 'refuse', outcome: 'lease_wait' });
    expect(c.renew({ lease_id: String(g.lease_id), holder: 'inferencelab-bench' })).toMatchObject({ status: 'release_requested' });
    expect(db.get<{ status: string }>('SELECT status FROM gpu_leases WHERE id = ?', [g.lease_id])!.status).toBe('active');
  });
});

describe('background tick is idempotent and bounded (CLAUDE.md routine rule)', () => {
  it('expires a holder that stopped renewing once, then writes nothing on 500 more ticks and across a reopen', async () => {
    const c = coordinator();
    await c.acquire({ holder: 'gone', priority: 'background', expected_peak_vram_mib: 1_000, max_duration_s: 60 });
    clock += 60_000 + 61_000;
    expect(c.sweep()).toEqual({ expired: 1, overdueReported: 0 });
    const before = rowCount();
    const snapshot = leaseChanges();
    for (let i = 0; i < 500; i++) c.sweep();
    expect(rowCount()).toBe(before);
    db.close();
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    const reopened = coordinator('enforce', db);
    for (let i = 0; i < 500; i++) reopened.sweep();
    expect(rowCount()).toBe(before);
    expect(leaseChanges()).toBe(snapshot);
  });

  it('reports a holder that ignores a release request exactly once, and never ends its lease for it', async () => {
    const c = coordinator();
    const g = await c.acquire({ holder: 'stubborn', priority: 'background', expected_peak_vram_mib: 1_000, max_duration_s: 3_600 });
    c.requestRelease(String(g.lease_id), 'test');
    clock += 61_000;
    c.renew({ lease_id: String(g.lease_id), holder: 'stubborn' });
    expect(c.sweep()).toEqual({ expired: 0, overdueReported: 1 });
    for (let i = 0; i < 100; i++) expect(c.sweep()).toEqual({ expired: 0, overdueReported: 0 });
    expect(db.get<{ status: string }>('SELECT status FROM gpu_leases WHERE id = ?', [g.lease_id])!.status).toBe('active');
  });
});

describe('Core\'s own loads', () => {
  it('mode off: proceeds without reading the machine (turn path unchanged)', async () => {
    const r = await coordinator('off').admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a' });
    expect(r).toEqual({ kind: 'proceed', waitedMs: 0 });
    expect(m.statusRuns).toBe(0);
  });

  it('mode observe: records what it would do and never blocks', async () => {
    m.external = 20_000;
    const r = await coordinator('observe').admitLoad({ model: 'gemma4:26b-a4b-it-qat', engine: 'ollama', numCtx: 32_768, attemptId: 'a' });
    expect(r.kind).toBe('proceed');
    expect(db.get('SELECT 1 AS x FROM runtime_events WHERE eventType = ?', ['gpu_admission_observed'])).toBeTruthy();
  });

  it('switch: a failed load restores the previous model (recovery)', async () => {
    m.resident.set('gemma4:26b-a4b-it-qat', 16_186);
    m.failLoad.add('missing:model');
    const c = coordinator();
    const r = await c.switchModel({ engine: 'ollama', model: 'gemma4:26b-a4b-it-qat', vramMiB: 16_186 }, { engine: 'ollama', model: 'missing:model' });
    expect(r.unload?.outcome).toBe('ok');
    expect(r.load.outcome).toBe('model_not_found');
    expect(r.recovery?.outcome).toBe('ok');
    expect(m.resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
  });

  it('a load under a lease the caller holds is covered by it, and does not count against itself', async () => {
    const c = coordinator();
    const g = await c.acquire({ holder: 'qualification', priority: 'background', expected_peak_vram_mib: 10_000 });
    // Without the lease id, the fresh reservation (not visible yet) leaves too little room for the same load.
    m.external = 12_000;
    const covered = await c.load('ollama', 'gemma4:12b', { numCtx: 32_768, leaseId: String(g.lease_id) });
    expect(covered.outcome).toBe('ok');
    expect(db.get('SELECT 1 AS x FROM runtime_events WHERE eventType = ?', ['gpu_admission_under_lease'])).toBeTruthy();
  });

  it('an unmeasured model is assumed to need 8 GB, not nothing', async () => {
    m.external = 17_000; // 24,576 - 17,000 - 1,536 = 6,040 MiB free < 8,192
    const r = await coordinator().load('ollama', 'never-measured:7b', { numCtx: 32_768 });
    expect(r.outcome).toBe('refused_no_lease');
  });

  it('switch: success leaves only the new model resident', async () => {
    m.resident.set('gemma4:26b-a4b-it-qat', 16_186);
    const r = await coordinator().switchModel({ engine: 'ollama', model: 'gemma4:26b-a4b-it-qat', vramMiB: 16_186 }, { engine: 'ollama', model: 'gemma4:12b' });
    expect(r.load.outcome).toBe('ok');
    expect([...m.resident.keys()]).toEqual(['gemma4:12b']);
  });
});

describe('D1 in admission', () => {
  it('loads the primary 26B beside 7.27 GB of other applications when its footprint is exact (1,024), refuses an unmeasured-ctx external request (1,536)', async () => {
    m.external = 7_270;
    m.exactKv = 'q8_0';
    const c = coordinator();
    const load = await c.load('ollama', 'gemma4:26b-a4b-it-qat', { numCtx: 32_768 });
    expect(load.outcome).toBe('ok');
    expect(db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE eventType = 'gpu_admission_granted' ORDER BY sequence DESC LIMIT 1")!.metadata).toContain('"safety_mib":1024');
    await c.unloadVerified('ollama', 'gemma4:26b-a4b-it-qat', 16_186);
    const ext = await c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 16_186 });
    expect(ext.status).toBe('refuse');
  });
});

describe('system memory in admission (RAM, commit, page file)', () => {
  const incident: StatusMemory = { totalRamMiB: 65_200, availableRamMiB: 9_000, commitLimitMiB: 158_003, commitUsedMiB: 127_385, pageFileAllocatedMiB: 94_720, pageFileUsedMiB: 94_720 };

  it('an InferenceLab holder declaring a large RAM peak is refused on commit headroom, with VRAM to spare', async () => {
    m.memory = incident;
    const r = await coordinator().acquire({ holder: 'inferencelab-cpu', priority: 'background', expected_peak_vram_mib: 0, expected_peak_ram_mib: 40_000 });
    expect(r.status).toBe('refuse');
    expect(String(r.reason)).toMatch(/not enough system memory/);
    expect(db.all('SELECT * FROM gpu_leases')).toHaveLength(0);
  });

  it('a Pandesh load uses the measured RAM peak: refused under the incident, admitted with room', async () => {
    m.ramPeaks['gemma4:12b'] = 30_000;
    m.memory = incident;
    const refused = await coordinator().admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a1' });
    expect(refused.kind).toBe('refuse');
    m.memory = { ...incident, availableRamMiB: 50_000, commitUsedMiB: 60_000 };
    const ok = await coordinator().admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'a2' });
    expect(ok.kind).toBe('proceed');
  });

  it('commit pressure at 90 % makes a VRAM-only acquire wait; status echoes the memory block', async () => {
    m.memory = { totalRamMiB: 65_200, availableRamMiB: 20_000, commitLimitMiB: 100_000, commitUsedMiB: 92_000 };
    const c = coordinator();
    expect((await c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 2_000 })).status).toBe('wait');
    expect(await c.statusBody()).toMatchObject({ memory: { commitUsedMiB: 92_000, commitLimitMiB: 100_000 } });
  });

  it('without a memory block, VRAM-only admission is unchanged', async () => {
    m.memory = undefined;
    expect((await coordinator().acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 2_000 })).status).toBe('grant');
  });
});
