/**
 * Build 311: after an escalation the 27B must not stay loaded beside, or instead of, the primary; and a leftover attempt
 * row must not block the handover for ever.
 */
import { describe, expect, it } from 'vitest';
import { STALE_ATTEMPT_MS, otherLiveAttemptExists, releaseEscalationModel } from '../runtime/inference/engineHandover';
import { AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL } from '../shared/approvedModels';
import type { EngineAdapter } from '../runtime/inference/engineAdapters';
import { forgetResidentModel, isKnownResident, noteResidentNow, forgetResidentNotes } from '../runtime/ollamaResidency';

function adapter(outcome: 'ok' | 'timeout'): { engine: EngineAdapter; unloaded: string[] } {
  const unloaded: string[] = [];
  const engine = { id: 'ollama', unload: async (m: string) => { unloaded.push(m); return { outcome, engine: 'ollama', model: m, latencyMs: 1 }; } } as unknown as EngineAdapter;
  return { engine, unloaded };
}

describe('releasing the escalation model', () => {
  it('unloads the retained 27B, never the primary, never while another attempt runs', async () => {
    const a = adapter('ok');
    expect(await releaseEscalationModel({ model: AUTO_RETAINED_MODEL, primary: AUTO_PRIMARY_MODEL, adapter: a.engine, otherAttemptsRunning: false, ownRefs: [AUTO_RETAINED_MODEL] })).toBe('unloaded');
    expect(a.unloaded).toEqual([AUTO_RETAINED_MODEL]);
    expect(await releaseEscalationModel({ model: AUTO_PRIMARY_MODEL, primary: AUTO_PRIMARY_MODEL, adapter: a.engine, otherAttemptsRunning: false, ownRefs: [AUTO_PRIMARY_MODEL] })).toBe('skipped');
    expect(await releaseEscalationModel({ model: AUTO_RETAINED_MODEL, primary: AUTO_PRIMARY_MODEL, adapter: a.engine, otherAttemptsRunning: true, ownRefs: [AUTO_RETAINED_MODEL] })).toBe('skipped');
    expect(await releaseEscalationModel({ model: 'someone-elses-model:7b', primary: AUTO_PRIMARY_MODEL, adapter: a.engine, otherAttemptsRunning: false, ownRefs: ['someone-elses-model:7b'] })).toBe('skipped');
    expect(a.unloaded).toEqual([AUTO_RETAINED_MODEL]);
  });
  it('reports a failed unload honestly', async () => {
    expect(await releaseEscalationModel({ model: AUTO_RETAINED_MODEL, primary: AUTO_PRIMARY_MODEL, adapter: adapter('timeout').engine, otherAttemptsRunning: false, ownRefs: [AUTO_RETAINED_MODEL] })).toBe('failed');
  });
  it('forgets that an unloaded model is resident', () => {
    forgetResidentNotes();
    noteResidentNow(AUTO_RETAINED_MODEL, { numCtx: 32768 });
    expect(isKnownResident(AUTO_RETAINED_MODEL, { numCtx: 32768 })).toBe(true);
    forgetResidentModel(AUTO_RETAINED_MODEL);
    expect(isKnownResident(AUTO_RETAINED_MODEL, { numCtx: 32768 })).toBe(false);
  });
});

describe('a leftover attempt row does not block the handover', () => {
  const now = Date.parse('2026-12-09T15:00:00Z');
  // Mimics the SQL: claim in the future or updated within the window.
  const dbWith = (rows: Array<{ claimExpiresAt: string | null; updatedAt: string }>) => ({
    get: <T,>(_sql: string, params?: unknown[]) => ({ n: rows.filter((r) => (r.claimExpiresAt !== null && r.claimExpiresAt > String(params?.[1])) || r.updatedAt > String(params?.[2])).length }) as unknown as T,
  });
  it('a day-old created row is stale, a fresh one or a live claim counts', () => {
    expect(otherLiveAttemptExists(dbWith([{ claimExpiresAt: null, updatedAt: '2026-12-08T09:44:27.662Z' }]), 'att_x', now)).toBe(false);
    expect(otherLiveAttemptExists(dbWith([{ claimExpiresAt: null, updatedAt: new Date(now - 60_000).toISOString() }]), 'att_x', now)).toBe(true);
    expect(otherLiveAttemptExists(dbWith([{ claimExpiresAt: new Date(now + 60_000).toISOString(), updatedAt: '2026-12-08T09:44:27.662Z' }]), 'att_x', now)).toBe(true);
    expect(STALE_ATTEMPT_MS).toBe(30 * 60_000);
  });
});
