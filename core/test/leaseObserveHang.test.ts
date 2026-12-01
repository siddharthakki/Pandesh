/**
 * Observe-mode hang (2026-12-01, scratch, bundle d4922b65): a turn stopped after gpu_admission_observed. Whatever froze
 * that Core, the lease layer must never be what holds a turn: every await the turn path makes through the coordinator is
 * bounded by the coordinator itself (not only by the adapter or runner it was given), and mode off touches nothing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader, type InferenceLabStatus } from '../runtime/inference/inferenceLabStatus';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';

const NEVER = new Promise<never>(() => { /* never settles */ });
const BOUND_MS = 2_000; // generous: the coordinator's own bound in these tests is 100 ms

function status(): InferenceLabStatus {
  return {
    schema: 'inferencelab-status/1', checkedAt: new Date().toISOString(),
    engines: [{ id: 'ollama', url: 'http://127.0.0.1:11434', reachable: true, responseMs: 5 }],
    loadedModels: [], gpu: { totalMiB: 24_576, usedMiB: 3_200, freeMiB: 21_376 }, externalVramMiB: 3_200,
    footprints: { entries: [{ model_id: 'gemma4:26b-a4b-it-qat', engine: 'ollama', ctx: 32_768, peak_mib_above_baseline: 16_186 }] },
    loopbackOnly: true,
  };
}

/** An engine whose every call never answers (a wedged Ollama), counting calls. */
function wedgedEngine(calls: { n: number }): EngineAdapter {
  const hang = () => { calls.n += 1; return NEVER; };
  return { id: 'ollama', baseUrl: 'fake', listModels: hang, resident: hang, load: hang, unload: hang, infer: hang } as unknown as EngineAdapter;
}

/** An engine that must not be called at all (mode off). */
function untouchableEngine(calls: { n: number }): EngineAdapter {
  const touch = () => { calls.n += 1; throw new Error('engine called in mode off'); };
  return { id: 'ollama', baseUrl: 'fake', listModels: touch, resident: touch, load: touch, unload: touch, infer: touch } as unknown as EngineAdapter;
}

const within = async <T>(p: Promise<T>, ms = BOUND_MS): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`did not settle within ${ms} ms`)), ms); });
  try { return await Promise.race([p, t]); } finally { clearTimeout(timer); }
};

let dir: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lease-hang-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const okReader = (runs: { n: number }) => new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, cacheMs: 0, run: async () => { runs.n += 1; return { code: 0, stdout: JSON.stringify(status()), timedOut: false }; } });

describe('the status read is bounded by the reader itself', () => {
  it('a status command that never returns (runner never resolves) fails closed within the reader timeout', async () => {
    const reader = new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, timeoutMs: 100, run: () => NEVER });
    const r = await within(reader.read());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/timed out/);
  });

  it('a hung read does not pin later reads: the next read runs again after the timeout', async () => {
    let calls = 0;
    const reader = new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, timeoutMs: 100, cacheMs: 0,
      run: () => { calls += 1; return calls === 1 ? NEVER : Promise.resolve({ code: 0, stdout: JSON.stringify(status()), timedOut: false }); } });
    expect((await within(reader.read())).ok).toBe(false);
    expect((await within(reader.read({ fresh: true }))).ok).toBe(true);
  });
});

describe('mode observe: a turn is never held by the lease layer', () => {
  it('admitLoad grants (observed) and returns even when the engine never answers', async () => {
    const calls = { n: 0 };
    const c = new InferenceCoordinator({ db, mode: 'observe', status: okReader({ n: 0 }), engines: { ollama: wedgedEngine(calls) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    const admit = await within(c.admitLoad({ model: 'gemma4:26b-a4b-it-qat', engine: 'ollama', numCtx: 32_768, attemptId: 'att_obs' }));
    expect(admit.kind).toBe('proceed');
    const ev = db.all<{ eventType: string; metadata: string }>(`SELECT eventType, metadata FROM runtime_events WHERE entityId = 'att_obs'`);
    expect(ev.map((e) => e.eventType)).toContain('gpu_admission_observed');
  });

  it('confirmLoad returns (unconfirmed) when the engine never answers, and the ticket is gone', async () => {
    const c = new InferenceCoordinator({ db, mode: 'observe', status: okReader({ n: 0 }), engines: { ollama: wedgedEngine({ n: 0 }) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    const admit = { kind: 'proceed' as const, waitedMs: 0, ticket: 'att_obs' };
    // A ticket like the observe path issues (non-reserving).
    (c as unknown as { tickets: Map<string, unknown> }).tickets.set('att_obs', { id: 'att_obs', engine: 'ollama', model: 'gemma4:26b-a4b-it-qat', numCtx: 32_768, needMiB: 16_186, needRamMiB: 0, reserve: false, expiresAtMs: Date.now() + 60_000 });
    expect(await within(c.confirmLoad(admit, true))).toBe(false);
    expect((c as unknown as { tickets: Map<string, unknown> }).tickets.size).toBe(0);
  });

  it('classifyLoadFailure answers load_timeout when the engine and the status command never answer', async () => {
    const reader = new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, timeoutMs: 100, run: () => NEVER });
    const c = new InferenceCoordinator({ db, mode: 'observe', status: reader, engines: { ollama: wedgedEngine({ n: 0 }) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    expect(await within(c.classifyLoadFailure('ollama', 'gemma4:26b-a4b-it-qat'))).toBe('load_timeout');
  });

  it('a hung admission read does not block a second turn behind the serial chain for longer than the bound', async () => {
    const reader = new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, timeoutMs: 100, cacheMs: 0, run: () => NEVER });
    const c = new InferenceCoordinator({ db, mode: 'observe', status: reader, engines: { ollama: wedgedEngine({ n: 0 }) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    const [a, b] = await within(Promise.all([
      c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'att_1' }),
      c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'att_2' }),
    ]));
    expect([a.kind, b.kind]).toEqual(['proceed', 'proceed']); // observe never gates, even on an unknown machine
  });
});

describe('lease admission on stale or unknown GPU figures (a stuck nvidia-smi inside the status command)', () => {
  const hungReader = () => new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, timeoutMs: 100, cacheMs: 0, run: () => NEVER });
  it('enforce: fails closed (refused with the reason), within the bound', async () => {
    const c = new InferenceCoordinator({ db, mode: 'enforce', status: hungReader(), engines: { ollama: wedgedEngine({ n: 0 }) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    const admit = await within(c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'att_enf' }));
    expect(admit.kind).toBe('refuse');
    if (admit.kind === 'refuse') expect(admit.reason).toMatch(/unknown|stale/i);
  });

  it('enforce: after good figures, a status command that stops answering is refused; the earlier figures are never reused', async () => {
    let runs = 0;
    const reader = new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, timeoutMs: 100, cacheMs: 60_000,
      run: () => (runs++ === 0 ? Promise.resolve({ code: 0, stdout: JSON.stringify(status()), timedOut: false }) : NEVER) });
    expect((await reader.read()).ok).toBe(true); // the last good figures, still in the cache
    const c = new InferenceCoordinator({ db, mode: 'enforce', status: reader, engines: { ollama: wedgedEngine({ n: 0 }) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    const n = await within(c.acquire({ holder: 'inferencelab-x', priority: 'background', expected_peak_vram_mib: 1_000 }));
    expect(n.status).toBe('refuse'); // decided on a fresh read, which failed: unknown, fail closed
    expect(runs).toBe(2);
  });

  it('observe: records and proceeds (never gates), within the bound', async () => {
    const c = new InferenceCoordinator({ db, mode: 'observe', status: hungReader(), engines: { ollama: wedgedEngine({ n: 0 }) }, coreBusy: () => false, engineCallTimeoutMs: 100 } as never);
    expect((await within(c.admitLoad({ model: 'gemma4:12b', engine: 'ollama', numCtx: 32_768, attemptId: 'att_obs2' }))).kind).toBe('proceed');
  });
});

describe('mode off: the turn path touches nothing', () => {
  it('admitLoad, confirmLoad and classifyLoadFailure read no status, call no engine, write nothing', async () => {
    const runs = { n: 0 };
    const calls = { n: 0 };
    const c = new InferenceCoordinator({ db, mode: 'off', status: okReader(runs), engines: { ollama: untouchableEngine(calls) }, coreBusy: () => false });
    const admit = await within(c.admitLoad({ model: 'gemma4:26b-a4b-it-qat', engine: 'ollama', numCtx: 32_768, attemptId: 'att_off' }));
    expect(admit).toEqual({ kind: 'proceed', waitedMs: 0 });
    expect(await within(c.confirmLoad(admit, true))).toBe(false);
    expect(await within(c.confirmLoad(admit, false))).toBe(false);
    expect(await within(c.classifyLoadFailure('ollama', 'gemma4:26b-a4b-it-qat'))).toBe('load_timeout');
    c.sweep();
    expect(runs.n).toBe(0);
    expect(calls.n).toBe(0);
    expect(db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM gpu_leases) + (SELECT COUNT(*) FROM runtime_events) AS n')!.n).toBe(0);
  });
});
