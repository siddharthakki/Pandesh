import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { CORE_RULE_REFUSALS, coreRuleRefusalOf, turnFailureFacts } from '../runtime/routing/turnFailureFacts';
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

  // 2026-12-22: Core's own fixed rules. A bigger model meets the same rule, but only when the rule is what left the work undone.
  it.each(Object.keys(CORE_RULE_REFUSALS))('%s with nothing done after it is a policy block, with the true reason', (eventType) => {
    const id = attempt('completed');
    tool(id, 'read_file', 'succeeded');
    event(id, eventType, { toolName: 'x' });
    event(id, 'turn_unfinished', { reason: 'nothing_built' });
    tool(id, 'update_task_outcome', 'succeeded'); // bookkeeping is not "went on another way"
    expect(coreRuleRefusalOf(db, id)).toBe(CORE_RULE_REFUSALS[eventType]);
    expect(causeOf(id)).toBe('policy_block');
    expect(causeAllowsStrongerModel(causeOf(id))).toBe(false);
  });
  it('a turn that was refused once and then went on another way is not blocked by the rule', () => {
    const id = attempt('completed');
    event(id, 'office_rebuild_refused', { toolName: 'create_office_document' });
    tool(id, 'office_app_edit', 'succeeded');
    event(id, 'turn_unfinished', { reason: 'nothing_built' });
    expect(coreRuleRefusalOf(db, id)).toBeNull();
    expect(causeOf(id)).not.toBe('policy_block');
    // A later call that failed is not another way; a second refusal after the success counts again.
    const failed = attempt('completed');
    event(failed, 'operator_bypass_refused', { toolName: 'write_file' });
    tool(failed, 'operate_act', 'failed');
    expect(coreRuleRefusalOf(db, failed)).toBe(CORE_RULE_REFUSALS.operator_bypass_refused);
    const again = attempt('completed');
    event(again, 'unasked_action_refused', { tool: 'write_file' });
    tool(again, 'read_file', 'succeeded');
    event(again, 'unasked_action_refused', { tool: 'write_file' });
    expect(coreRuleRefusalOf(db, again)).toBe(CORE_RULE_REFUSALS.unasked_action_refused);
    expect(coreRuleRefusalOf(db, attempt('completed'))).toBeNull();
  });
  it('a refused mission plan carries the reason Core gave', () => {
    const id = attempt('completed');
    event(id, 'mission_plan_refused', { step: 1, agentId: 'coding', reason: 'step 1 for the Coding agent: D:\\Other is outside the folders allowed' });
    expect(coreRuleRefusalOf(db, id)).toBe('Pandesh refused the plan for the background work before anything started: step 1 for the Coding agent: D:\\Other is outside the folders allowed');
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
