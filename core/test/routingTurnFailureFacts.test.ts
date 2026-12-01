import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { turnFailureFacts } from '../runtime/routing/turnFailureFacts';
import { causeAllowsStrongerModel, classifyTurnFailure } from '../runtime/routing/failureCause';

let dir: string;
let db: CoreDatabase;
let seq = 0;
const now = () => new Date(Date.UTC(2026, 11, 1, 9, 0, seq++)).toISOString();
const isMutatingTool = (t: string) => /^(?:write_file|create_reminder|memory_remember)$/.test(t);

function attempt(status: string, failureReason: string | null = null): string {
  const req = `req-${seq}`; const id = `att-${seq++}`;
  db.run("INSERT INTO requests (id, createdAt, clientId, currentMessage, requestedMode, resolvedMode, routeReason, correlationId) VALUES (?, ?, 'test', 'x', 'baat_kar', 'baat_kar', 'test', ?)", [req, now(), req]);
  db.run('INSERT INTO attempts (id, requestId, kind, status, createdAt, updatedAt, failureReason) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, req, 'baat_kar', status, now(), now(), failureReason]);
  return id;
}
function event(attemptId: string, eventType: string, metadata: Record<string, unknown>): void {
  db.run("INSERT INTO runtime_events (id, domain, entityId, eventType, actor, createdAt, metadata) VALUES (?, 'attempt', ?, ?, 'test', ?, ?)", [`ev-${seq++}`, attemptId, eventType, now(), JSON.stringify(metadata)]);
}
function tool(attemptId: string, toolName: string, status: string, evidence = ''): void {
  db.run('INSERT INTO tool_invocations (id, attemptId, toolName, status, startedAt, evidence) VALUES (?, ?, ?, ?, ?, ?)', [`ti-${seq++}`, attemptId, toolName, status, now(), evidence]);
}
const causeOf = (id: string, permissionBlock = false) => classifyTurnFailure(turnFailureFacts(db, id, { isMutatingTool, permissionBlock }));

describe('turn failure facts from Core records (Build 242)', () => {
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-facts-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
  afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

  it('advice instead of action → tool selection error → a stronger model', () => {
    const id = attempt('completed');
    event(id, 'final_verification_recorded', { state: 'failed', cause: 'advice_instead_of_action', requestKind: 'action' });
    expect(causeOf(id)).toBe('tool_selection_error');
    expect(causeAllowsStrongerModel(causeOf(id))).toBe(true);
  });

  it('a load timeout recorded by Pi (and Build 241 oom words) is a resource cause, never a stronger model', () => {
    const t = attempt('failed', 'gemma4:26b-a4b-it-qat timed out loading after 180 s: the local model server is busy or out of GPU memory');
    event(t, 'model_loading_finished', { phase: 'loading', ok: false, timedOut: true });
    expect(causeOf(t)).toBe('load_timeout');
    const o = attempt('failed', 'gemma4:26b-a4b-it-qat was not loaded: out of GPU memory (oom)');
    expect(causeOf(o)).toBe('oom');
    const r = attempt('failed', 'not loaded');
    event(r, 'gpu_admission_refused', { need_mib: 16186 });
    expect(causeOf(r)).toBe('lease_refused');
    for (const id of [t, o, r]) expect(causeAllowsStrongerModel(causeOf(id))).toBe(false);
  });

  it('a connector failure is the tool\'s, not the model\'s', () => {
    const id = attempt('completed');
    event(id, 'turn_unfinished', { reason: 'nothing_built' });
    tool(id, 'gmail_read_attachment', 'failed', '{"error":"Gmail is not connected; reconnect Google in Settings"}');
    expect(causeOf(id)).toBe('tool_execution_failure');
  });

  it('nothing built with no acting call is the model\'s tool choice; a permission block passed in wins', () => {
    const id = attempt('completed');
    event(id, 'turn_unfinished', { reason: 'nothing_built' });
    tool(id, 'update_task_outcome', 'succeeded');
    expect(causeOf(id)).toBe('tool_selection_error');
    expect(causeOf(id, true)).toBe('permission_block');
  });

  it('a policy refusal, a rejected card and an exhausted context stop the ladder', () => {
    const p = attempt('completed');
    event(p, 'repeated_failed_call_refused', {});
    expect(causeOf(p)).toBe('policy_block');
    const c = attempt('completed');
    db.run("INSERT INTO approvals (id, attemptId, kind, status, requestedAt) VALUES ('ap-1', ?, 'mutation', 'rejected', ?)", [c, now()]);
    expect(causeOf(c)).toBe('consent_declined');
    const x = attempt('completed');
    event(x, 'turn_unfinished', { reason: 'nothing_built' });
    event(x, 'model_call', { contextExhausted: true });
    expect(causeOf(x)).toBe('context_exhausted');
  });

  it('a failed attempt after a write is never re-run elsewhere; a call that never reported back is treated the same', () => {
    const w = attempt('failed', 'request timed out');
    tool(w, 'write_file', 'succeeded');
    expect(causeOf(w)).toBe('side_effect_applied');
    const u = attempt('completed');
    event(u, 'final_verification_recorded', { state: 'unknown', cause: 'started_not_finished' });
    expect(causeOf(u)).toBe('side_effect_applied');
  });
});
