/**
 * Build 242 on 241: Build 241's InferenceCoordinator is measured routing's fit oracle. The preview is the coordinator's
 * own admission decision (measured need, safetyMarginMiB, decideAcquire) taken read-only: no lease, ticket or event, and
 * nothing evicted. Scripted machine (status command + Ollama are fakes), real SQLite. No GPU, no real model.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { InferenceCoordinator, type LeaseMode } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader, type InferenceLabStatus } from '../runtime/inference/inferenceLabStatus';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';
import { buildRoutingSnapshot, getRoutingFitOracle, setRoutingFitOracle } from '../runtime/routing/routingSnapshot';
import { measuredRoutingInputFor } from '../runtime/routing/measuredRoutingInput';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { startApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';

const G12 = 'gemma4:12b';
const G26 = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
const Q27 = 'qwen3.8:27b-mtp-q4_K_M';
const CANDIDATES = [G26, Q27, G12];
const FOOTPRINTS: Record<string, number> = { [G12]: 8_581, [G26]: 16_186, [Q27]: 16_184 };

let dir: string;
let db: CoreDatabase;
let external: number;
let resident: Map<string, number>;
let statusRuns: number;
let unloads: string[];
let clock: number;

const status = (): InferenceLabStatus => {
  const used = external + [...resident.values()].reduce((a, b) => a + b, 0);
  return {
    schema: 'inferencelab-status/1', checkedAt: new Date().toISOString(),
    engines: [{ id: 'ollama', url: 'http://127.0.0.1:11434', reachable: true, responseMs: 3 }],
    loadedModels: [...resident].map(([id, vramMiB]) => ({ id, engine: 'ollama', vramMiB, context: 32_768 })),
    gpu: { totalMiB: 24_576, usedMiB: used, freeMiB: 24_576 - used },
    externalVramMiB: external,
    footprints: { entries: Object.entries(FOOTPRINTS).map(([model_id, peak]) => ({ model_id, engine: 'ollama', ctx: 32_768, peak_mib_above_baseline: peak })) },
    loopbackOnly: true,
  };
};
const ollama = (): EngineAdapter => ({
  id: 'ollama', baseUrl: 'fake',
  listModels: async () => Object.keys(FOOTPRINTS),
  resident: async () => [...resident.keys()].map((model) => ({ model, contextLength: 32_768 })),
  load: async (model) => { resident.set(model, FOOTPRINTS[model] ?? 4_000); return { outcome: 'ok', engine: 'ollama', model, latencyMs: 1 }; },
  unload: async (model) => { unloads.push(model); resident.delete(model); return { outcome: 'ok', engine: 'ollama', model, latencyMs: 1 }; },
  infer: async (model) => ({ outcome: 'ok', engine: 'ollama', model, latencyMs: 1, text: 'PONG' }),
});
const coordinator = (mode: LeaseMode, cacheMs = 2_000): InferenceCoordinator => new InferenceCoordinator({
  db, mode, engines: { ollama: ollama() }, coreBusy: () => false, sleep: async () => {}, now: () => clock,
  status: new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, cacheMs, now: () => clock, run: async () => { statusRuns += 1; return { code: 0, stdout: JSON.stringify(status()), timedOut: false }; } }),
});
const count = (table: string): number => db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-fit-oracle-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  external = 0;
  resident = new Map();
  statusRuns = 0;
  unloads = [];
  clock = Date.parse('2026-12-01T12:00:00Z');
});
afterEach(() => { setRoutingFitOracle(undefined); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('InferenceCoordinator as the routing fit oracle (Build 242 on 241)', () => {
  it('lease mode off: no view and no status read, so routing keeps the static rungs', async () => {
    const c = coordinator('off');
    expect(await c.previewFit(CANDIDATES.map((model) => ({ model, engine: 'ollama', numCtx: 32_768 })))).toBeUndefined();
    expect(await c.residentModels()).toBeUndefined();
    expect(await buildRoutingSnapshot(c, CANDIDATES, { numCtx: 32_768 })).toBeUndefined();
    expect(statusRuns).toBe(0);
  });

  it('ComfyUI holding 12 GB: the 12B fits, the 26B and 27B do not, by the coordinator\'s own numbers', async () => {
    external = 12_000;
    const snap = await buildRoutingSnapshot(coordinator('observe'), CANDIDATES, { numCtx: 32_768 });
    expect(snap?.fit?.get(G12)).toMatchObject({ verdict: 'fits', needMiB: 8_581 });
    expect(snap?.fit?.get(G26)?.verdict).not.toMatch(/^fits/);
    expect(snap?.fit?.get(Q27)?.verdict).not.toMatch(/^fits/);
    expect(snap?.fit?.get(G26)?.needMiB).toBe(16_186);
    expect([...(snap?.resident ?? [])]).toEqual([]);
    // One status read serves both questions (the reader de-duplicates and caches).
    expect(statusRuns).toBe(1);
  });

  it('read-only: no lease, no event, no reservation and nothing evicted, even when a fit would need an eviction', async () => {
    // Core loaded the 12B (admitted + confirmed: Core owns it, idle). With 6 GB external, the 26B fits only by evicting it.
    external = 6_000;
    const c = coordinator('enforce', 0);
    const admit = await c.admitLoad({ model: G12, engine: 'ollama', numCtx: 32_768, attemptId: 'att-1' });
    resident.set(G12, FOOTPRINTS[G12]);
    expect(await c.confirmLoad(admit, true)).toBe(true);
    const leases = count('gpu_leases');
    const events = count('runtime_events');
    const fit = await c.previewFit(CANDIDATES.map((model) => ({ model, engine: 'ollama', numCtx: 32_768 })));
    const resid = await c.residentModels();
    expect(fit?.get(G12)).toMatchObject({ kind: 'grant', evict: [] });
    const g26 = fit?.get(G26);
    expect(g26?.kind).toBe('grant');
    expect(g26?.kind === 'grant' ? g26.evict.map((e) => e.modelId) : []).toEqual([G12]);
    expect(resid).toEqual(new Set([G12]));
    expect(count('gpu_leases')).toBe(leases);
    expect(count('runtime_events')).toBe(events);
    expect(unloads).toEqual([]);
    expect(resident.has(G12)).toBe(true);
  });

  it('end to end: the registered coordinator drives the shadow decision on the submit path', async () => {
    external = 12_000;
    const c = coordinator('observe');
    await c.statusBody(); // a status read the coordinator already holds (e.g. a turn's load admission 3 s ago)
    clock += 3_000;
    setRoutingFitOracle(c);
    const text = 'Remind me tomorrow at 9 to call the dentist';
    const measuredRouting = await measuredRoutingInputFor({ db, text, hasWorkspace: true, memorySave: false, candidates: CANDIDATES, mode: 'shadow' });
    expect(measuredRouting?.snapshot?.fit?.get(G12)?.verdict).toBe('fits');
    expect(statusRuns).toBe(1); // shadow did not measure the machine itself
    const conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
    const r = submitRequest(db, {
      clientId: 'test-client', currentMessage: text, requestedMode: 'baat_kar', conversationId, capability: { hasWorkspace: true, gitCapable: true },
      correlationId: 'fit-e2e', toolPermissionPolicy: {}, installedModelsCatalog: { reachable: true, models: CANDIDATES }, ...(measuredRouting ? { measuredRouting } : {}),
    });
    const ev = JSON.parse(db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'model_selection_decided'", [r.attempt!.id])!.metadata);
    expect(ev.selectedModel).toBe(G26); // shadow: the static choice still runs
    expect(ev.measuredRouting).toMatchObject({ mode: 'shadow', applied: false, measuredModel: G12, staticModel: G26 });
    expect(count('gpu_leases')).toBe(0);
  });

  it('shadow never measures the machine: no held read, no view, no wait; the submit is not delayed', async () => {
    external = 12_000;
    const c = coordinator('observe');
    let slowRuns = 0;
    // A status command that would take 5 s: shadow must not run it at all.
    (c as unknown as { deps: { status: InferenceLabStatusReader } }).deps.status = new InferenceLabStatusReader({ script: 'fake.ps1', exists: () => true, now: () => clock, run: async () => { slowRuns += 1; await new Promise((r) => setTimeout(r, 5_000)); return { code: 0, stdout: JSON.stringify(status()), timedOut: false }; } });
    const started = Date.now();
    const input = await measuredRoutingInputFor({ db, text: 'Remind me at 9 to call the dentist', hasWorkspace: true, memorySave: false, candidates: CANDIDATES, mode: 'shadow', oracle: c });
    expect(Date.now() - started).toBeLessThan(200);
    expect(input?.mode).toBe('shadow');
    expect(input?.snapshot).toBeUndefined();
    expect(slowRuns).toBe(0);
  });

  it('a held read older than the coordinator accepts gives no view, never a false "nothing fits"', async () => {
    external = 12_000;
    const c = coordinator('observe');
    await c.statusBody();
    clock += 11_000;
    expect(await c.previewFit(CANDIDATES.map((model) => ({ model, engine: 'ollama', numCtx: 32_768 })), { cachedOnly: true })).toBeUndefined();
    expect(await c.residentModels({ cachedOnly: true })).toBeUndefined();
    expect(await buildRoutingSnapshot(c, CANDIDATES, { numCtx: 32_768, cachedOnly: true })).toBeUndefined();
    expect(statusRuns).toBe(1);
  });

  it("'on' decides with a current view: it reads the status (bounded) when none is held", async () => {
    external = 12_000;
    const c = coordinator('observe');
    const input = await measuredRoutingInputFor({ db, text: 'Remind me at 9 to call the dentist', hasWorkspace: true, memorySave: false, candidates: CANDIDATES, mode: 'on', oracle: c });
    expect(input?.snapshot?.fit?.get(G12)?.verdict).toBe('fits');
    expect(input?.snapshot?.fit?.get(G26)?.verdict).not.toMatch(/^fits/);
    expect(statusRuns).toBe(1);
  });

  it('the API server registers its coordinator as the oracle and removes it on close', async () => {
    const c = coordinator('observe');
    const api = await startApiServer({
      db, token: generateToken(), hostToken: generateToken(), broadcaster: new EventBroadcaster(), dataDir: dir, inferenceCoordinator: c,
      coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 't', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
      onShutdown: () => {},
    });
    try {
      expect(getRoutingFitOracle()).toBe(c);
    } finally {
      await api.close();
    }
    expect(getRoutingFitOracle()).toBeUndefined();
  });
});
