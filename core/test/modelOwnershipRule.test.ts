/**
 * Build 326: Pandesh never unloads or disturbs a model it cannot show it loaded itself. Fakes only: fake engines, fake
 * Ollama residency notes. No model is loaded and nothing touches the GPU.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';
import { freePandeshModelsOnOtherEngines, isPandeshOwn, parkedReleaseDecision, releaseEscalationModel } from '../runtime/inference/engineHandover';
import { makeRoomForCreative } from '../runtime/inference/creativeGpuRoom';
import { clearModelAwarenessCache, forgetPandeshModel, noteActiveModel, noteLoadedByPandesh, notePandeshModel, pandeshModelRefs } from '../runtime/modelAwareness';
import { engineLoadLogLine, forgetResidentNotes, isKnownResident, noteResidentNow } from '../runtime/ollamaResidency';
import { decideWarmup, warmChatModelOnce } from '../runtime/modelWarmup';
import { AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL } from '../shared/approvedModels';

const ENGINE_MODEL = 'strata-qwen4-35b-a3b-iq3xxs';
const REF = `llama-swap#${ENGINE_MODEL}`;

function fake(id: string, resident: string[], log: string[]): EngineAdapter {
  return {
    id,
    resident: async () => resident.map((model) => ({ model })),
    unload: async (model: string) => { log.push(`${id}:${model}`); return { outcome: 'ok', engine: id, model, latencyMs: 1 }; },
  } as unknown as EngineAdapter;
}

beforeEach(() => { clearModelAwarenessCache(); forgetResidentNotes(); });
afterEach(() => { clearModelAwarenessCache(); forgetResidentNotes(); });

describe('D1: ownership means Pandesh loaded it', () => {
  it('a turn selecting a model does not make it Pandesh\'s', () => {
    noteActiveModel(AUTO_PRIMARY_MODEL, 'ollama');
    noteActiveModel(REF, 'llama-swap');
    expect(pandeshModelRefs()).toEqual([]);
  });

  it('absent before + loaded = own; resident before or unreadable = not own; an earlier own record stays', () => {
    expect(noteLoadedByPandesh(AUTO_PRIMARY_MODEL, AUTO_PRIMARY_MODEL, ['someone-else:7b'])).toBe(true);
    expect(pandeshModelRefs()).toEqual([AUTO_PRIMARY_MODEL]);
    // Already resident when Pandesh went to load it (also with Ollama's ":latest" spelling): not recorded.
    expect(noteLoadedByPandesh('tool:7b', 'tool:7b', ['tool:7b'])).toBe(false);
    expect(noteLoadedByPandesh('tool:latest', 'tool:latest', ['tool'])).toBe(false);
    expect(noteLoadedByPandesh(REF, ENGINE_MODEL, undefined)).toBe(false);
    expect(pandeshModelRefs()).toEqual([AUTO_PRIMARY_MODEL]);
    // A later turn finds it resident (Pandesh's own load): the earlier record stays valid.
    expect(noteLoadedByPandesh(AUTO_PRIMARY_MODEL, AUTO_PRIMARY_MODEL, [AUTO_PRIMARY_MODEL])).toBe(false);
    expect(pandeshModelRefs()).toEqual([AUTO_PRIMARY_MODEL]);
  });
});

describe('(a)/(b) handover, creative room, escalation release and parked release follow the one ownership rule', () => {
  it('handover and creative room: a model that was already resident (not recorded) is never unloaded; one Pandesh loaded is', async () => {
    const log: string[] = [];
    const ollama = fake('ollama', [AUTO_PRIMARY_MODEL], log);
    const swap = fake('llama-swap', [ENGINE_MODEL], log);
    const engine = (id: string) => (id === 'ollama' ? ollama : swap);
    // Both were resident before Pandesh's load, so nothing was recorded.
    noteLoadedByPandesh(AUTO_PRIMARY_MODEL, AUTO_PRIMARY_MODEL, [AUTO_PRIMARY_MODEL]);
    noteLoadedByPandesh(REF, ENGINE_MODEL, [ENGINE_MODEL]);
    await freePandeshModelsOnOtherEngines({ targetEngine: '__creative__', engine, otherAttemptsRunning: false, ownRefs: pandeshModelRefs() });
    await makeRoomForCreative({ needMiB: 12_000, mem: { freeMiB: 1_000, totalMiB: 24_576 }, engine, otherAttemptsRunning: false, ownRefs: pandeshModelRefs(), probe: async () => null, sleep: async () => undefined });
    await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', targetModel: 'gemma-next:9b', engine, otherAttemptsRunning: false, ownRefs: pandeshModelRefs() });
    expect(log).toEqual([]);
    // Absent before, loaded by Pandesh: still unloaded as before.
    noteLoadedByPandesh(AUTO_PRIMARY_MODEL, AUTO_PRIMARY_MODEL, []);
    const r = await freePandeshModelsOnOtherEngines({ targetEngine: '__creative__', engine, otherAttemptsRunning: false, ownRefs: pandeshModelRefs() });
    expect(r.unloaded).toEqual([AUTO_PRIMARY_MODEL]);
    expect(log).toEqual([`ollama:${AUTO_PRIMARY_MODEL}`]);
  });

  it('escalation release needs the ownership record', async () => {
    const log: string[] = [];
    const ollama = fake('ollama', [AUTO_RETAINED_MODEL], log);
    const base = { model: AUTO_RETAINED_MODEL, primary: AUTO_PRIMARY_MODEL, adapter: ollama, otherAttemptsRunning: false };
    // An approved model that was already resident (someone else's) is not released, whatever the list says it may be.
    expect(await releaseEscalationModel({ ...base, ownRefs: [] })).toBe('skipped');
    expect(await releaseEscalationModel(base)).toBe('skipped');
    expect(log).toEqual([]);
    expect(await releaseEscalationModel({ ...base, ownRefs: [AUTO_RETAINED_MODEL] })).toBe('unloaded');
    expect(log).toEqual([`ollama:${AUTO_RETAINED_MODEL}`]);
  });

  it('parked release: only a model Pandesh loaded, and not while another live attempt exists', () => {
    const base = { ref: AUTO_PRIMARY_MODEL, ownRefs: [AUTO_PRIMARY_MODEL], otherAttemptsRunning: false, hasCoordinator: true };
    expect(parkedReleaseDecision(base)).toEqual({ release: true });
    expect(parkedReleaseDecision({ ...base, ownRefs: [] })).toEqual({ release: false, reason: 'the model was not loaded by Pandesh' });
    expect(parkedReleaseDecision({ ...base, otherAttemptsRunning: true })).toEqual({ release: false, reason: 'another turn is running' });
    expect(parkedReleaseDecision({ ...base, hasCoordinator: false })).toEqual({ release: false, reason: 'no inference coordinator' });
    expect(isPandeshOwn(REF, [AUTO_PRIMARY_MODEL])).toBe(false);
  });
});

describe('(c) after a Pandesh unload the residency note and the ownership record are gone', () => {
  it('handover unload forgets both for Ollama', async () => {
    const log: string[] = [];
    notePandeshModel(AUTO_RETAINED_MODEL);
    noteResidentNow(AUTO_RETAINED_MODEL, { numCtx: 32_768 });
    expect(isKnownResident(AUTO_RETAINED_MODEL, { numCtx: 32_768 })).toBe(true);
    const r = await freePandeshModelsOnOtherEngines({ targetEngine: '__creative__', engine: () => fake('ollama', [AUTO_RETAINED_MODEL], log), otherAttemptsRunning: false, ownRefs: pandeshModelRefs() });
    expect(r.unloaded).toEqual([AUTO_RETAINED_MODEL]);
    expect(isKnownResident(AUTO_RETAINED_MODEL, { numCtx: 32_768 })).toBe(false);
    expect(pandeshModelRefs()).toEqual([]);
  });

  it('handover unload of an engine model forgets its record', async () => {
    notePandeshModel(REF);
    await freePandeshModelsOnOtherEngines({ targetEngine: 'ollama', targetModel: AUTO_PRIMARY_MODEL, engine: (id) => (id === 'llama-swap' ? fake(id, [ENGINE_MODEL], []) : undefined), otherAttemptsRunning: false, ownRefs: pandeshModelRefs() });
    expect(pandeshModelRefs()).toEqual([]);
  });

  it('escalation release forgets both; a failed unload forgets nothing', async () => {
    notePandeshModel(AUTO_RETAINED_MODEL);
    noteResidentNow(AUTO_RETAINED_MODEL, { numCtx: 32_768 });
    const failing = { id: 'ollama', unload: async (m: string) => ({ outcome: 'load_timeout', engine: 'ollama', model: m, latencyMs: 1 }) } as unknown as EngineAdapter;
    const input = { model: AUTO_RETAINED_MODEL, primary: AUTO_PRIMARY_MODEL, otherAttemptsRunning: false, ownRefs: [AUTO_RETAINED_MODEL] };
    expect(await releaseEscalationModel({ ...input, adapter: failing })).toBe('failed');
    expect(isKnownResident(AUTO_RETAINED_MODEL, { numCtx: 32_768 })).toBe(true);
    expect(pandeshModelRefs()).toEqual([AUTO_RETAINED_MODEL]);
    expect(await releaseEscalationModel({ ...input, adapter: fake('ollama', [AUTO_RETAINED_MODEL], []) })).toBe('unloaded');
    expect(isKnownResident(AUTO_RETAINED_MODEL, { numCtx: 32_768 })).toBe(false);
    expect(pandeshModelRefs()).toEqual([]);
  });

  it('forgetPandeshModel drops one record', () => {
    notePandeshModel('a'); notePandeshModel('b');
    forgetPandeshModel('a');
    expect(pandeshModelRefs()).toEqual(['b']);
  });
});

describe('(d) the warm-up loads the person\'s choice only, and leaves what other engines hold alone', () => {
  const ok = { model: 'gemma4:26b', runningAttempts: 0, resident: new Map(), gpu: { name: 'RTX 3090', totalVramMb: 24_576, freeVramMb: 22_000 } };
  it('decideWarmup takes the selected engine model, and skips for a model llama-swap holds and when that cannot be read', () => {
    expect(decideWarmup({ ...ok, selectedModel: 'gemma4:26b', engineResident: [] })).toEqual({ warm: true, model: 'gemma4:26b' });
    expect(decideWarmup({ ...ok, selectedModel: REF, engineResident: [] })).toEqual({ warm: true, model: REF });
    expect(decideWarmup({ ...ok, selectedModel: REF, engineResident: [ENGINE_MODEL] }).warm).toBe(false);
    expect(decideWarmup({ ...ok, engineResident: [ENGINE_MODEL] }).warm).toBe(false);
    expect(decideWarmup({ ...ok, engineResident: 'unreadable' }).warm).toBe(false);
  });

  it('warmChatModelOnce never calls load in those cases, and records what it loaded from absent as own', async () => {
    const { openDatabase } = await import('../db/connection');
    const { runMigrations } = await import('../db/migrations');
    const { recordRuntimeEvent } = await import('../domain/runtimeEvents');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warm326-'));
    const db = openDatabase(path.join(dir, 'core.db'));
    try {
      runMigrations(db);
      recordRuntimeEvent(db, { domain: 'attempt', entityId: 'a1', eventType: 'model_call', actor: 'core', metadata: { model: 'gemma4:26b' } });
      recordRuntimeEvent(db, { domain: 'attempt', entityId: 'a1', eventType: 'final_verification_recorded', actor: 'core', metadata: { requestKind: 'answer' } });
      const loads: string[] = [];
      const load = async (m: string) => { loads.push(m); return { ok: true, model: m, durationMs: 1 }; };
      const base = { resident: async () => new Map(), gpu: async () => ok.gpu, load, modelSizeMb: async () => null };
      const a = await warmChatModelOnce(db, { ...base, selectedModel: async () => REF, engineResident: async () => [ENGINE_MODEL] });
      const b = await warmChatModelOnce(db, { ...base, selectedModel: async () => null, engineResident: async () => [ENGINE_MODEL] });
      const c = await warmChatModelOnce(db, { ...base, selectedModel: async () => null, engineResident: async () => undefined });
      expect([a.decision.warm, b.decision.warm, c.decision.warm]).toEqual([false, false, false]);
      expect(loads).toEqual([]);
      expect(pandeshModelRefs()).toEqual([]);
      const d = await warmChatModelOnce(db, { ...base, selectedModel: async () => 'gemma4:26b', engineResident: async () => [] });
      expect(d.result?.ok).toBe(true);
      expect(loads).toEqual(['gemma4:26b']);
      expect(pandeshModelRefs()).toEqual(['gemma4:26b']);
      await warmChatModelOnce(db, { ...base, selectedModel: async () => REF, engineResident: async () => [] });
      expect(loads).toEqual(['gemma4:26b', REF]); expect(pandeshModelRefs()).toContain(REF);
    } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('(e) the engine-load log line', () => {
  it('names engine, model, ok, duration and outcome, and nothing else', () => {
    const line = engineLoadLogLine({ attemptId: 'att_1', engine: 'llama-swap', model: REF, ok: false, durationMs: 1234.4, outcome: 'load_timeout', at: new Date('2026-12-16T10:00:00Z') });
    expect(line).toBe(`[karkedikha-core 2026-12-16T10:00:00.000Z] attemptId=att_1 stage=model_residency engine=llama-swap model=${REF} ok=false durationMs=1234 outcome=load_timeout`);
    // A raw server sentence or a URL with credentials in the outcome cannot get through as free text.
    expect(engineLoadLogLine({ attemptId: 'a', engine: 'e', model: 'm', ok: false, durationMs: 1, outcome: 'http://user:pw@host/x failed badly' })).not.toMatch(/user:pw|\s{2}|failed badly/);
  });
});
