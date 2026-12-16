/**
 * GPU authority fixes (DR-1, DR-2, DR-13, DR-20), with fakes only: fake engines, fake fetch, fake GPU probe, a fake status
 * command. No model is loaded and nothing touches the GPU.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { LlamaSwapAdapter, type EngineAdapter, type EngineOpResult } from '../runtime/inference/engineAdapters';
import { freePandeshModelsOnOtherEngines } from '../runtime/inference/engineHandover';
import { makeRoomForCreative } from '../runtime/inference/creativeGpuRoom';
import { waitForVramSettle, type GpuInfo } from '../runtime/hardwareCapacity';
import { InferenceLabStatusReader, validateStatus } from '../runtime/inference/inferenceLabStatus';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { decideAcquire, type GpuView } from '../runtime/inference/gpuLeaseDecision';
import { clearEffectiveContextFailuresForTests, recordEngineEffectiveContext } from '../runtime/inference/effectiveContext';
import { activeModel, clearModelAwarenessCache, effectiveContextOf, noteActiveModel, noteLoadedByPandesh, pandeshModelRefs } from '../runtime/modelAwareness';
import { AUTO_PRIMARY_MODEL } from '../shared/approvedModels';

const QWEN4 = 'strata-qwen4-35b-a3b-iq3xxs';
const QWEN4_REF = `llama-swap#${QWEN4}`;

function fakeEngine(id: string, resident: string[], log: string[]): EngineAdapter {
  const live = new Set(resident);
  const op = (model: string): EngineOpResult => ({ outcome: 'ok', engine: id, model, latencyMs: 1 });
  return {
    id, baseUrl: 'http://127.0.0.1:1',
    listModels: async () => [...live],
    resident: async () => [...live].map((model) => ({ model })),
    load: async (model) => { live.add(model); return op(model); },
    unload: async (model) => { log.push(`${id}:${model}`); live.delete(model); return op(model); },
  } as unknown as EngineAdapter;
}

describe('DR-1/DR-2: Pandesh unloads only what is its own', () => {
  it("never unloads another client's Ollama model", async () => {
    const log: string[] = [];
    const ollama = fakeEngine('ollama', ['someone-elses-model:7b', AUTO_PRIMARY_MODEL], log);
    const r = await freePandeshModelsOnOtherEngines({ targetEngine: '__creative__', engine: (id) => (id === 'ollama' ? ollama : undefined), otherAttemptsRunning: false, ownRefs: [AUTO_PRIMARY_MODEL] });
    expect(log).toEqual([`ollama:${AUTO_PRIMARY_MODEL}`]);
    expect(r.unloaded).toEqual([AUTO_PRIMARY_MODEL]);
  });

  it('a model in use by a running attempt is never unloaded', async () => {
    const log: string[] = [];
    const ollama = fakeEngine('ollama', [AUTO_PRIMARY_MODEL], log);
    const swap = fakeEngine('llama-swap', [QWEN4], log);
    const r = await makeRoomForCreative({ needMiB: 12_000, mem: { freeMiB: 2_000, totalMiB: 24_576 }, engine: (id) => (id === 'ollama' ? ollama : swap), otherAttemptsRunning: true, ownRefs: [QWEN4_REF] });
    expect(log).toEqual([]);
    expect(r.note).toContain('another Pandesh task is using one');
    expect(r.note).toContain('still held by other programs');
  });

  it('llama-swap is unloaded per key, never with /unload (which drops every key)', async () => {
    const running = new Set([QWEN4, 'someone-elses-key']);
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      if (u.pathname === '/running') return new Response(JSON.stringify({ running: [...running].map((model) => ({ model, state: 'ready' })) }), { status: 200 });
      const m = /^\/api\/models\/unload\/(.+)$/.exec(u.pathname);
      if (m && init?.method === 'POST') { running.delete(decodeURIComponent(m[1])); return new Response('{}', { status: 200 }); }
      return new Response('nope', { status: 404 });
    }));
    try {
      const adapter = new LlamaSwapAdapter('http://127.0.0.1:18090');
      const r = await freePandeshModelsOnOtherEngines({ targetEngine: '__creative__', engine: (id) => (id === 'llama-swap' ? adapter : undefined), otherAttemptsRunning: false, ownRefs: [QWEN4_REF] });
      expect(r.unloaded).toEqual([QWEN4_REF]);
      expect([...running]).toEqual(['someone-elses-key']);
      expect(calls.filter((c) => c.startsWith('POST'))).toEqual([`POST /api/models/unload/${QWEN4}`]);
      expect(calls.some((c) => c.endsWith(' /unload'))).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });

  it('Qwen4 (a llama-swap ref in no capability table) is unloaded on a switch to Gemma, but only when Pandesh selected it', async () => {
    const log: string[] = [];
    const swap = fakeEngine('llama-swap', [QWEN4], log);
    const gemma = AUTO_PRIMARY_MODEL;
    const input = { targetEngine: 'ollama', targetModel: gemma, engine: (id: string) => (id === 'llama-swap' ? swap : fakeEngine('ollama', [], log)), otherAttemptsRunning: false };
    await freePandeshModelsOnOtherEngines({ ...input, ownRefs: [] });
    expect(log).toEqual([]); // another program's model: untouched
    const r = await freePandeshModelsOnOtherEngines({ ...input, ownRefs: [QWEN4_REF] });
    expect(r.unloaded).toEqual([QWEN4_REF]);
    expect(log).toEqual([`llama-swap:${QWEN4}`]);
  });

  it('Build 326: selecting a model is not owning it; only a load Pandesh saw start from absent records ownership', () => {
    clearModelAwarenessCache();
    noteActiveModel(QWEN4_REF, 'llama-swap');
    noteActiveModel('some-cloud-model', 'openrouter');
    expect(pandeshModelRefs()).toEqual([]);
    expect(activeModel()).toEqual({ name: 'some-cloud-model', kind: 'cloud' });
    expect(noteLoadedByPandesh(QWEN4_REF, QWEN4, [])).toBe(true);
    expect(pandeshModelRefs()).toEqual([QWEN4_REF]);
    clearModelAwarenessCache();
  });

  it('200 idle ticks write nothing: no unload, no event, no state change', async () => {
    const log: string[] = [];
    const swap = fakeEngine('llama-swap', [QWEN4], log);
    for (let i = 0; i < 200; i++) {
      const enough = await makeRoomForCreative({ needMiB: 4_000, mem: { freeMiB: 20_000, totalMiB: 24_576 }, engine: () => swap, otherAttemptsRunning: false, ownRefs: [QWEN4_REF] });
      expect(enough.note).toBe('');
      await freePandeshModelsOnOtherEngines({ targetEngine: 'llama-swap', engine: () => swap, otherAttemptsRunning: false, ownRefs: [QWEN4_REF] });
    }
    expect(log).toEqual([]);
  });
});

describe('DR-1: the settle-wait', () => {
  const gpu = (freeVramMb: number): GpuInfo => ({ name: 'x', totalVramMb: 24_576, freeVramMb });
  it('stops once two consecutive readings grow by less than 128 MiB', async () => {
    const readings = [2_000, 9_000, 17_000, 17_050, 99_999];
    let i = 0; let sleeps = 0;
    const last = await waitForVramSettle({ probe: async () => gpu(readings[i++]), sleep: async () => { sleeps++; } });
    expect(last?.freeVramMb).toBe(17_050);
    expect(sleeps).toBe(3);
  });
  it('gives up after 10 reads of 500 ms and with no GPU reading', async () => {
    let free = 0; const waits: number[] = [];
    await waitForVramSettle({ probe: async () => gpu((free += 1_000)), sleep: async (ms) => { waits.push(ms); } });
    expect(waits).toEqual(Array(10).fill(500));
    expect(await waitForVramSettle({ probe: async () => null, sleep: async () => undefined })).toBeNull();
  });
  it('the note says what Pandesh freed and what other programs hold', async () => {
    const log: string[] = [];
    const swap = fakeEngine('llama-swap', [QWEN4], log);
    const readings = [8_000, 8_000];
    let i = 0;
    const r = await makeRoomForCreative({ needMiB: 14_000, mem: { freeMiB: 2_000, totalMiB: 24_576 }, engine: () => swap, otherAttemptsRunning: false, ownRefs: [QWEN4_REF], probe: async () => gpu(readings[Math.min(i++, 1)]), sleep: async () => undefined });
    expect(r.unloaded).toEqual([QWEN4_REF]);
    expect(r.note).toContain(`unloaded its own idle model(s) ${QWEN4_REF}`);
    expect(r.note).toContain('8000 MiB free now');
    expect(r.note).toContain('about 16576 MiB of the 24576 MiB is still held by other programs');
  });
});

describe('DR-20: no NVIDIA GPU, no InferenceLab', () => {
  const noGpuStatus = { schema: 'inferencelab-status/1', checkedAt: 'x', engines: [], loadedModels: [], externalVramMiB: 0, loopbackOnly: true, footprints: null,
    memory: { totalRamMiB: 32_768, availableRamMiB: 20_000, commitLimitMiB: 60_000, commitUsedMiB: 20_000 } };

  it('a status with no gpu block validates as CPU-only; a malformed GPU block still fails', () => {
    for (const gpu of [undefined, null, { totalMiB: 0, usedMiB: 0, freeMiB: 0 }]) {
      const v = validateStatus({ ...noGpuStatus, gpu });
      expect('status' in v && v.status.cpuOnly).toBe(true);
    }
    expect('reason' in validateStatus({ ...noGpuStatus, gpu: { totalMiB: 24_576 } })).toBe(true);
  });

  it('CPU-only admits a small model on RAM, refuses one that does not fit in RAM, and never evicts', () => {
    const v = validateStatus({ ...noGpuStatus });
    if (!('status' in v)) throw new Error('fixture');
    const gpu: GpuView = { totalMiB: 0, usedMiB: 0, externalMiB: 0, statusAgeMs: 100, cpuOnly: true };
    const memory = { availableRamMiB: 20_000, commitLimitMiB: 60_000, commitUsedMiB: 20_000 };
    const small = decideAcquire(gpu, [], [], { holder: 'core:a', priority: 'interactive', needMiB: 4_000, modelId: 'small', engine: 'ollama' }, { nowMs: 0, memory });
    expect(small.kind).toBe('grant');
    const huge = decideAcquire(gpu, [], [], { holder: 'core:a', priority: 'interactive', needMiB: 40_000, modelId: 'big', engine: 'ollama' }, { nowMs: 0, memory });
    expect(huge.kind).toBe('refuse');
    const unknownGpu = decideAcquire({ ...gpu, cpuOnly: false }, [], [], { holder: 'h', priority: 'interactive', needMiB: 100 }, { nowMs: 0, memory });
    expect(unknownGpu.kind).toBe('refuse');
  });

  it('a missing InferenceLab is "not installed" and does not block a chat load, even in enforce mode', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-notinstalled-'));
    const db: CoreDatabase = openCoreDatabase(path.join(dir, 'core.db')).db;
    try {
      const status = new InferenceLabStatusReader({ script: 'missing.ps1', exists: () => false, cacheMs: 0 });
      const read = await status.read();
      expect(read.ok === false && read.notInstalled).toBe(true);
      const c = new InferenceCoordinator({ db, status, engines: {}, coreBusy: () => false, mode: 'enforce' });
      expect(await c.admitLoad({ model: 'm', engine: 'ollama', numCtx: 8_192, attemptId: 'a1' })).toMatchObject({ kind: 'proceed' });
      const events = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
      for (let i = 0; i < 200; i++) await c.admitLoad({ model: 'm', engine: 'ollama', numCtx: 8_192, attemptId: 'a1' });
      expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n).toBe(events);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a CPU-only machine admits a small model through the coordinator in enforce mode', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-cpuonly-'));
    const db: CoreDatabase = openCoreDatabase(path.join(dir, 'core.db')).db;
    try {
      const status = new InferenceLabStatusReader({ script: 's.ps1', exists: () => true, cacheMs: 0, run: async () => ({ code: 0, stdout: JSON.stringify(noGpuStatus), timedOut: false }) });
      const c = new InferenceCoordinator({ db, status, engines: {}, coreBusy: () => false, mode: 'enforce' });
      expect(await c.admitLoad({ model: 'tiny:1b', engine: 'ollama', numCtx: 8_192, attemptId: 'a1' })).toMatchObject({ kind: 'proceed' });
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('no spawnSync of nvidia-smi anywhere in core/runtime (the turn path never blocks on the GPU probe)', () => {
    const root = path.resolve(__dirname, '../runtime');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (!/\.tsx?$/.test(e.name)) continue;
        const text = fs.readFileSync(p, 'utf8');
        for (const m of text.matchAll(/(?:spawnSync|execFileSync|execSync)\s*\(/g)) {
          if (/nvidia-smi/i.test(text.slice(m.index!, m.index! + 400))) offenders.push(path.relative(root, p));
        }
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});

describe('DR-13: effective context', () => {
  beforeEach(() => { clearModelAwarenessCache(); clearEffectiveContextFailuresForTests(); });
  afterEach(() => clearModelAwarenessCache());

  it('reads n_ctx from /props, records it, and notes (never refuses) when it differs from the configured value', async () => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => { urls.push(url); return url.includes('/upstream/') ? new Response('', { status: 404 }) : new Response(JSON.stringify({ default_generation_settings: { n_ctx: 65_536 } }), { status: 200 }); }) as unknown as typeof fetch;
    const ec = await recordEngineEffectiveContext({ ref: QWEN4_REF, baseUrl: 'http://127.0.0.1:18090/', model: QWEN4, configuredCtx: 131_072, fetchFn });
    expect(ec).toMatchObject({ effective: 65_536, configured: 131_072 });
    expect(ec?.note).toContain('65536');
    expect(effectiveContextOf(QWEN4_REF)?.effective).toBe(65_536);
    const before = urls.length;
    await recordEngineEffectiveContext({ ref: QWEN4_REF, baseUrl: 'http://127.0.0.1:18090', model: QWEN4, configuredCtx: 131_072, fetchFn });
    expect(urls.length).toBe(before); // cached: no second read
  });

  it('no note when the contexts agree; a model without /props is not asked again at once', async () => {
    const ok = (async () => new Response(JSON.stringify({ n_ctx: 32_768 }), { status: 200 })) as unknown as typeof fetch;
    expect((await recordEngineEffectiveContext({ ref: 'llama-swap#a', baseUrl: 'http://127.0.0.1:18090', model: 'a', configuredCtx: 32_768, fetchFn: ok }))?.note).toBeUndefined();
    let calls = 0;
    const none = (async () => { calls++; return new Response('', { status: 404 }); }) as unknown as typeof fetch;
    expect(await recordEngineEffectiveContext({ ref: 'llama-swap#b', baseUrl: 'http://127.0.0.1:18090', model: 'b', fetchFn: none })).toBeUndefined();
    const first = calls;
    await recordEngineEffectiveContext({ ref: 'llama-swap#b', baseUrl: 'http://127.0.0.1:18090', model: 'b', fetchFn: none });
    expect(calls).toBe(first);
  });
});
