/**
 * Build 241: Core serves InferenceLab's GPU Lease Protocol v1.1 at /v1/gpu/lease/* with the field names and statuses
 * gpu-lease.ps1 parses, and the inference operations at /v1/inference/* for the Pandesh app only. Scripted machine,
 * no GPU, no real model.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { startApiServer, type RunningApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';

const TOKEN = generateToken();
const HOST = generateToken();
let dir: string;
let db: CoreDatabase;
let api: RunningApiServer;
let baseUrl: string;
const resident = new Map<string, number>();

const statusJson = () => JSON.stringify({
  schema: 'inferencelab-status/1', checkedAt: new Date().toISOString(),
  engines: [{ id: 'ollama', url: 'http://127.0.0.1:11434', reachable: true, responseMs: 3 }],
  loadedModels: [...resident].map(([id, vramMiB]) => ({ id, engine: 'ollama', vramMiB, context: 32768 })),
  gpu: { totalMiB: 24_576, usedMiB: 6_700 + [...resident.values()].reduce((a, b) => a + b, 0), freeMiB: 0 },
  externalVramMiB: 6_700, footprints: { entries: [{ model_id: 'gemma4:12b', engine: 'ollama', ctx: 32768, peak_mib_above_baseline: 8_581 }] }, loopbackOnly: true,
});

const ollama: EngineAdapter = {
  id: 'ollama', baseUrl: 'fake',
  listModels: async () => ['gemma4:12b'],
  resident: async () => [...resident.keys()].map((model) => ({ model, contextLength: 32768 })),
  load: async (model) => { resident.set(model, 8_581); return { outcome: 'ok', engine: 'ollama', model, latencyMs: 1 }; },
  unload: async (model) => { resident.delete(model); return { outcome: 'ok', engine: 'ollama', model, latencyMs: 1 }; },
  infer: async (model) => ({ outcome: 'ok', engine: 'ollama', model, latencyMs: 1, text: 'PONG' }),
};

function call(p: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  return fetch(`${baseUrl}${p}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'inferencelab', ...(init.headers ?? {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpu-lease-routes-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  resident.clear();
  const coordinator = new InferenceCoordinator({
    db, mode: 'enforce', engines: { ollama }, coreBusy: () => false, sleep: async () => {},
    status: new InferenceLabStatusReader({ script: 's', exists: () => true, cacheMs: 0, run: async () => ({ code: 0, stdout: statusJson(), timedOut: false }) }),
  });
  api = await startApiServer({
    db, token: TOKEN, hostToken: HOST, broadcaster: new EventBroadcaster(), dataDir: dir, inferenceCoordinator: coordinator,
    coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 't', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
    onShutdown: () => {},
  });
  baseUrl = `http://127.0.0.1:${api.port}`;
});

afterEach(async () => {
  await api.close();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('GPU lease routes (v1.1, as gpu-lease.ps1 calls them)', () => {
  it('acquire → renew → status → release with the documented fields', async () => {
    const g = await (await call('/v1/gpu/lease/acquire', { method: 'POST', body: { holder: 'inferencelab-llamacpp', purpose: 'bench', priority: 'background', expected_peak_vram_mib: 4000, context: 4096, max_duration_s: 600 } })).json();
    expect(g).toMatchObject({ status: 'grant', lease_id: expect.any(String), granted_at: expect.any(String), expires_at: expect.any(String) });
    expect(await (await call('/v1/gpu/lease/renew', { method: 'POST', body: { lease_id: g.lease_id, holder: 'inferencelab-llamacpp' } })).json()).toMatchObject({ status: 'ok' });
    const st = await (await call('/v1/gpu/lease/status')).json();
    expect(st).toMatchObject({ mode: 'enforce', holder: 'inferencelab-llamacpp', external_vram_mib: expect.any(Number), baseline_mib: expect.any(Number), core_own_leases: [] });
    const r = await (await call('/v1/gpu/lease/release', { method: 'POST', body: { lease_id: g.lease_id, holder: 'inferencelab-llamacpp' } })).json();
    expect(r).toMatchObject({ status: 'released', baseline_mib: expect.any(Number) });
  });

  it('refuses an oversize request with numbers (gpu-lease.ps1 exits 1)', async () => {
    resident.set('gemma4:26b-a4b-it-qat', 16_648);
    const r = await (await call('/v1/gpu/lease/acquire', { method: 'POST', body: { holder: 'inferencelab-ninfer', priority: 'background', expected_peak_vram_mib: 19_000 } })).json();
    expect(r).toMatchObject({ status: 'refuse', lease_id: null, need_mib: 19_000 });
    expect(resident.has('gemma4:26b-a4b-it-qat')).toBe(true);
  });

  it('health answers from the cached read', async () => {
    await call('/v1/gpu/lease/status');
    expect(await (await call('/v1/gpu/lease/health')).json()).toMatchObject({ ok: true, mode: 'enforce', free_mib: expect.any(Number) });
  });

  it('401 without the Core token', async () => {
    const res = await fetch(`${baseUrl}/v1/gpu/lease/status`);
    expect(res.status).toBe(401);
  });

  it('a model or tool cannot take a GPU lease', async () => {
    const res = await call('/v1/gpu/lease/acquire', { method: 'POST', headers: { 'X-Caller-Type': 'model' }, body: { holder: 'x', priority: 'background', expected_peak_vram_mib: 1 } });
    expect(res.status).toBe(403);
  });

  it('interactive priority (which can preempt holders) is reserved for the Pandesh app', async () => {
    const res = await call('/v1/gpu/lease/acquire', { method: 'POST', body: { holder: 'x', priority: 'interactive', expected_peak_vram_mib: 1 } });
    expect(res.status).toBe(403);
    const host = await call('/v1/gpu/lease/acquire', { method: 'POST', headers: { 'X-Host-Token': HOST }, body: { holder: 'pandesh-ui', priority: 'interactive', expected_peak_vram_mib: 1 } });
    expect((await host.json()).status).toBe('grant');
  });

  it('rejects malformed bodies', async () => {
    expect((await call('/v1/gpu/lease/acquire', { method: 'POST', body: { holder: 'x', priority: 'urgent', expected_peak_vram_mib: 1 } })).status).toBe(400);
    expect((await call('/v1/gpu/lease/acquire', { method: 'POST', body: { priority: 'batch', expected_peak_vram_mib: 1 } })).status).toBe(400);
  });
});

describe('inference operations are host-only', () => {
  it('an InferenceLab client (Core token only) cannot load or unload models through Core', async () => {
    expect((await call('/v1/inference/load', { method: 'POST', body: { engine: 'ollama', model: 'gemma4:12b' } })).status).toBe(403);
    expect((await call('/v1/inference/status')).status).toBe(403);
  });

  it('the app can load, infer and unload with outcomes', async () => {
    const h = { 'X-Host-Token': HOST };
    expect(await (await call('/v1/inference/load', { method: 'POST', headers: h, body: { engine: 'ollama', model: 'gemma4:12b', num_ctx: 32768 } })).json()).toMatchObject({ outcome: 'ok' });
    expect(await (await call('/v1/inference/infer', { method: 'POST', headers: h, body: { engine: 'ollama', model: 'gemma4:12b', prompt: 'PING' } })).json()).toMatchObject({ outcome: 'ok', text: 'PONG' });
    expect(await (await call('/v1/inference/unload', { method: 'POST', headers: h, body: { engine: 'ollama', model: 'gemma4:12b', expected_mib: 8581 } })).json()).toMatchObject({ outcome: 'ok', freed_mib: 8581 });
  });
});

describe('system memory on the lease route', () => {
  it('accepts expected_peak_ram_mib; with no memory reading yet, a RAM-declaring request is refused (fail closed)', async () => {
    const r = await (await call('/v1/gpu/lease/acquire', { method: 'POST', body: { holder: 'inferencelab-cpu', priority: 'background', expected_peak_vram_mib: 0, expected_peak_ram_mib: 30_000 } })).json();
    expect(r).toMatchObject({ status: 'refuse', lease_id: null });
    expect(String(r.reason)).toMatch(/system memory state unknown/);
    expect((await call('/v1/gpu/lease/acquire', { method: 'POST', body: { holder: 'x', priority: 'background', expected_peak_vram_mib: 1, expected_peak_ram_mib: -5 } })).status).toBe(400);
  });
});
