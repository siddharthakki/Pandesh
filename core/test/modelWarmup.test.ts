import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { decideWarmup, lastChatModel, warmChatModelOnce } from '../runtime/modelWarmup';

let dir: string;
let db: CoreDatabase;
const turn = (att: string, model: string, requestKind: string, provider?: string) => {
  recordRuntimeEvent(db, { domain: 'attempt', entityId: att, eventType: 'model_call', actor: 'core', metadata: { model, ...(provider ? { provider } : {}) } });
  recordRuntimeEvent(db, { domain: 'attempt', entityId: att, eventType: 'final_verification_recorded', actor: 'core', metadata: { requestKind } });
};
const gpu = (freeVramMb: number) => ({ name: 'RTX 3090', totalVramMb: 24_576, freeVramMb });

describe('chat model warm-up at Core start (Build 262)', () => {
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warmup-')); db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('picks the local model of the last plain chat turn, not a task or a cloud turn', () => {
    expect(lastChatModel(db)).toBeNull();
    turn('a1', 'gemma4:26b', 'answer');
    turn('a2', 'qwen3.8:27b', 'task');
    turn('a3', 'gpt-oss-120b', 'answer', 'groq');
    expect(lastChatModel(db)).toBe('gemma4:26b');
    expect(lastChatModel(db, Date.now() + 30 * 86_400_000)).toBeNull();
  });

  it('warms only when nothing runs, Ollama is empty and the GPU has room', () => {
    const ok = { model: 'gemma4:26b', runningAttempts: 0, resident: new Map(), gpu: gpu(22_000) };
    expect(decideWarmup(ok)).toEqual({ warm: true, model: 'gemma4:26b' });
    expect(decideWarmup({ ...ok, model: null }).warm).toBe(false);
    expect(decideWarmup({ ...ok, runningAttempts: 1 }).warm).toBe(false);
    expect(decideWarmup({ ...ok, resident: undefined }).warm).toBe(false);
    expect(decideWarmup({ ...ok, resident: new Map([['qwen3.8:27b', {}]]) }).warm).toBe(false);
    expect(decideWarmup({ ...ok, gpu: null }).warm).toBe(false);
    expect(decideWarmup({ ...ok, gpu: gpu(4_000) }).warm).toBe(false);
  });

  it('sizes the room it needs from the model (production after deploy: 19.3 GB free, Gemma 14.6 GB)', () => {
    const prod = { model: 'gemma4:26b', runningAttempts: 0, resident: new Map(), gpu: gpu(19_331) };
    expect(decideWarmup(prod).warm).toBe(false); // size unknown: the flat 20 GB budget
    expect(decideWarmup({ ...prod, modelSizeMb: 14.6 * 1024 })).toEqual({ warm: true, model: 'gemma4:26b' });
    expect(decideWarmup({ ...prod, modelSizeMb: 17 * 1024 }).warm).toBe(false); // 17 GB + 3 GB KV does not fit in 19.3 GB
  });

  it('loads the selected model of another engine when that engine is up and empty and nobody uses the graphics card', async () => {
    const q = 'llama-swap#qwen'; const ok = { model: null, selectedModel: q, runningAttempts: 0, resident: undefined, engineResident: [] as string[], gpu: gpu(21_000) };
    expect(decideWarmup(ok)).toEqual({ warm: true, model: q });
    // At login the engine is not up yet: the caller tries again on these words.
    expect(decideWarmup({ ...ok, engineResident: 'unreadable' })).toMatchObject({ warm: false, reason: expect.stringMatching(/did not answer/i) });
    for (const no of [{ runningAttempts: 1 }, { engineResident: ['qwen'] }, { engineResident: ['gemma'] }, { resident: new Map([['gemma4:26b', {}]]) }, { gpu: gpu(9_000) }, { gpu: null }]) expect(decideWarmup({ ...ok, ...no }), JSON.stringify(no)).toMatchObject({ warm: false, reason: expect.not.stringMatching(/did not answer/i) });
    const loads: string[] = [];
    await warmChatModelOnce(db, { resident: async () => undefined, gpu: async () => gpu(21_000), load: async (m) => { loads.push(m); return { ok: true, model: m, durationMs: 1 }; }, modelSizeMb: async () => null, selectedModel: async () => q, engineResident: async () => [] });
    expect(loads).toEqual([q]);
  });

  it('loads once with the chosen model and never when the decision says no', async () => {
    const loads: string[] = [];
    const load = async (m: string) => { loads.push(m); return { ok: true, model: m, durationMs: 1 }; };
    turn('a1', 'gemma4:26b', 'answer');
    const r = await warmChatModelOnce(db, { resident: async () => new Map(), gpu: async () => gpu(22_000), load, modelSizeMb: async () => null, selectedModel: async () => null, engineResident: async () => [] });
    expect(r.result?.ok).toBe(true);
    await warmChatModelOnce(db, { resident: async () => new Map([['gemma4:26b', {}]]), gpu: async () => gpu(2_000), load, modelSizeMb: async () => null, selectedModel: async () => null, engineResident: async () => [] });
    expect(loads).toEqual(['gemma4:26b']);
  });
});
