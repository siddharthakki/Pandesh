import { describe, expect, it } from 'vitest';
import { causeAllowsStrongerModel, classifyTurnFailure, recoveryFor, type TurnFailureFacts } from '../runtime/routing/failureCause';

const base: TurnFailureFacts = { lifecycle: 'completed', actingCalls: 0, failedActingCalls: 0 };
const auto = { explicitSelection: false };
const explicit = { explicitSelection: true };

describe('failure cause → recovery (Build 242)', () => {
  it('a tool-selection error escalates to a stronger model', () => {
    for (const f of [
      { ...base, judgedCause: 'advice_instead_of_action', requestKind: 'action' as const },
      { ...base, unfinished: 'nothing_built' as const },
      { ...base, lifecycle: 'failed', fingerprint: 'protocol_failure' as const },
    ]) {
      const cause = classifyTurnFailure(f);
      expect(cause).toBe('tool_selection_error');
      expect(recoveryFor(cause, auto)).toEqual({ kind: 'escalate' });
      expect(causeAllowsStrongerModel(cause)).toBe(true);
      // An explicit local pick still continues on a stronger model, announced (owner rule 2026-11-12).
      expect(recoveryFor(cause, explicit)).toEqual({ kind: 'escalate' });
    }
  });

  it('an out-of-memory load never escalates: free and retry the same model, then step down (Auto) or report (explicit)', () => {
    for (const engineOutcome of ['oom', 'partial_offload'] as const) {
      const cause = classifyTurnFailure({ ...base, lifecycle: 'failed', engineOutcome });
      expect(causeAllowsStrongerModel(cause)).toBe(false);
      expect(recoveryFor(cause, { ...auto, canFreeMemory: true })).toEqual({ kind: 'free_and_retry_same' });
      expect(recoveryFor(cause, { ...auto, canFreeMemory: true, retriedAfterFree: true })).toEqual({ kind: 'step_down' });
      expect(recoveryFor(cause, { ...explicit, canFreeMemory: true, retriedAfterFree: true }).kind).toBe('report');
    }
  });

  // Lead review of #168: the text says only what happened. Without a way to free memory there is no retry, and no "twice".
  it('without a way to free memory: no same-model retry, and no claim of a retry or of freed memory', () => {
    const timeout = recoveryFor('load_timeout', auto);
    expect(timeout).toEqual({ kind: 'report', reason: 'the model did not finish loading' });
    expect(recoveryFor('load_timeout', { ...auto, canFreeMemory: true, retriedAfterFree: true })).toEqual({ kind: 'report', reason: 'the model did not finish loading, twice' });
    expect(recoveryFor('oom', auto)).toEqual({ kind: 'step_down' });
    const pick = recoveryFor('oom', explicit);
    expect(pick).toEqual({ kind: 'report', reason: 'the model you picked does not fit in graphics memory right now' });
    expect(JSON.stringify(pick)).not.toMatch(/freed/);
  });

  it('a lease refusal steps down for Auto and is reported for an explicit pick; nothing is ever killed', () => {
    const cause = classifyTurnFailure({ ...base, lifecycle: 'failed', engineOutcome: 'refused_no_lease' });
    expect(cause).toBe('lease_refused');
    expect(recoveryFor(cause, auto)).toEqual({ kind: 'step_down' });
    expect(recoveryFor(cause, explicit)).toMatchObject({ kind: 'report' });
    expect(recoveryFor(classifyTurnFailure({ ...base, lifecycle: 'failed', engineOutcome: 'lease_wait' }), auto)).toEqual({ kind: 'wait' });
  });

  it('a policy, permission or consent block never tries another model', () => {
    for (const f of [{ ...base, permissionBlock: true, unfinished: 'nothing_built' as const }, { ...base, policyBlock: true }, { ...base, consentDeclined: true }]) {
      const cause = classifyTurnFailure(f);
      expect(causeAllowsStrongerModel(cause)).toBe(false);
      expect(recoveryFor(cause, auto).kind).toBe('report');
    }
  });

  it('a tool that failed for an external reason is reported, not escalated', () => {
    const cause = classifyTurnFailure({ ...base, unfinished: 'nothing_built', actingCalls: 2, failedActingCalls: 2, failedForExternalReason: true });
    expect(cause).toBe('tool_execution_failure');
    expect(recoveryFor(cause, auto).kind).toBe('report');
  });

  it('context exhaustion, an applied side effect and a cancel stop the ladder', () => {
    expect(recoveryFor(classifyTurnFailure({ ...base, contextExhausted: true, unfinished: 'nothing_built' }), auto).kind).toBe('report');
    expect(classifyTurnFailure({ ...base, lifecycle: 'failed', sideEffectApplied: true, fingerprint: 'timeout' })).toBe('side_effect_applied');
    expect(recoveryFor(classifyTurnFailure({ ...base, lifecycle: 'cancelled' }), auto)).toEqual({ kind: 'none' });
  });

  it('engine failures switch models for Auto only; a missing capability escalates to a model that has it', () => {
    expect(recoveryFor(classifyTurnFailure({ ...base, lifecycle: 'failed', fingerprint: 'provider_unavailable' }), auto)).toEqual({ kind: 'switch_model' });
    expect(recoveryFor(classifyTurnFailure({ ...base, lifecycle: 'failed', engineOutcome: 'model_not_found' }), explicit).kind).toBe('report');
    expect(recoveryFor(classifyTurnFailure({ ...base, lifecycle: 'failed', fingerprint: 'model_capability_unsupported' }), { ...auto, missingCapability: 'vision' }))
      .toEqual({ kind: 'escalate', requireCapability: 'vision' });
    expect(classifyTurnFailure({ ...base, unfinished: 'no_reply' })).toBe('model_output_failure');
  });

  it('a model that stalls mid-answer (bare timeout, no load evidence) still escalates as today; a load timeout does not', () => {
    const stall = classifyTurnFailure({ ...base, lifecycle: 'failed', fingerprint: 'timeout' });
    expect(stall).toBe('model_output_failure');
    expect(causeAllowsStrongerModel(stall)).toBe(true);
    expect(causeAllowsStrongerModel(classifyTurnFailure({ ...base, lifecycle: 'failed', fingerprint: 'timeout', engineOutcome: 'load_timeout' }))).toBe(false);
  });

  it('a finished turn has no cause', () => {
    expect(classifyTurnFailure({ ...base, actingCalls: 1 })).toBe('none');
  });
});
