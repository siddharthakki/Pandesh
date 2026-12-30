/**
 * The mission failure ladder (P0, Genesis comparison 2026-12-10).
 *
 * A mission step used to end the whole mission on its first failure ("never retried on its own"). Pandesh already
 * classifies why a turn failed (routing/failureCause.ts: `classifyTurnFailure` + `recoveryFor`, Build 242) and already
 * has the pieces to act on it (escalation.ts: stronger LOCAL model; executionEpoch: fresh context). This module only
 * CONNECTS them for mission steps: one pure planner that turns a typed cause into the next rung, bounded and never
 * repeating a rung.
 *
 * Rungs, in the order a cause may use them:
 *   escalate_model     a stronger approved LOCAL model (escalation.ts planEscalation; never cloud: a cloud model stays an
 *                      explicit, separate offer the person accepts)
 *   escalate_cloud     (Build 334) ONE attempt on the free cloud model the person allowed on this mission's start card, only after the
 *                      stronger local models are used up; offered by the runner only while that permission is live
 *   retry_alternative  the same step again with Core's own account of what failed and an instruction to use a different
 *                      method or say plainly why none exists
 *   reset_context      the same step again from a fresh child attempt with a much shorter hand-off (a full window is a
 *                      property of the prompt, not of the model)
 *   wait_retry         wait, then the same step again (GPU busy, model server gone). The only rung used more than once: nothing about
 *                      the step was wrong, so it waits longer each time (WAIT_RETRY_MS) until the ceiling below
 * A cause that is a decision (permission, policy, consent, a side effect already applied, a cancel) or that nothing here
 * can change ends the step at once, with the reason, exactly as before. Replanning a step into sub-steps is NOT here
 * (it needs a model call; recorded as not built in the capability register).
 *
 * Pure: no database, no clock, no model.
 */
import { recoveryFor, type TurnFailureCause } from './routing/failureCause';

export type StepRung = 'escalate_model' | 'escalate_cloud' | 'retry_alternative' | 'reset_context' | 'wait_retry';

export type StepRecoveryPlan =
  | { kind: 'rung'; rung: StepRung; reason: string }
  | { kind: 'stop'; reason: string };

export interface StepRecoveryState {
  /** Rungs already used for this step, in order. */
  tried: readonly StepRung[];
}

export interface StepRecoveryContext {
  /** True when planEscalation found a stronger approved local model that has not tried this step. */
  strongerLocalModelAvailable: boolean;
  /** Build 334: the mission holds a live cloud permission, the model is still offerable, the step's content may leave the PC, and the local models are used up. */
  cloudModelAvailable?: boolean;
  /** The person picked the model for the mission: a capability failure never swaps it silently. */
  explicitSelection?: boolean;
  /** A step of a long list: waiting for the model may go on for longer. */
  inList?: boolean;
}

/** Hard ceiling per step, whatever the causes: the ladder is bounded, never a loop. */
export const MAX_STEP_RECOVERIES = 3;

const WAIT_CAUSES: ReadonlySet<TurnFailureCause> = new Set(['oom', 'partial_offload', 'load_timeout', 'lease_wait', 'lease_refused', 'engine_down']);

/** How long the first, second and third wait for the model takes: a busy GPU, a restarting server, a server someone has to start. */
export const WAIT_RETRY_MS = [20_000, 2 * 60_000, 10 * 60_000] as const;
/** A list works while nobody is there, so it waits on like a chat does: about an hour and three quarters in all, then it pauses. */
export const LIST_WAIT_RETRY_MS = [...WAIT_RETRY_MS, 30 * 60_000, 60 * 60_000] as const;

/** Rungs a cause may use, best first. An empty list means "stop". */
export function rungsFor(cause: TurnFailureCause, ctx: StepRecoveryContext): StepRung[] {
  switch (cause) {
    case 'tool_selection_error':
    case 'model_output_failure':
    case 'capability_missing':
      return [...(ctx.strongerLocalModelAvailable && !ctx.explicitSelection ? (['escalate_model'] as StepRung[]) : []), ...(ctx.cloudModelAvailable && !ctx.strongerLocalModelAvailable && !ctx.explicitSelection ? (['escalate_cloud'] as StepRung[]) : []), 'retry_alternative', 'reset_context'];
    case 'tool_execution_failure':
      return ['retry_alternative'];
    case 'context_exhausted':
      return ['reset_context'];
    default:
      return WAIT_CAUSES.has(cause) ? ['wait_retry'] : [];
  }
}

export function planStepRecovery(cause: TurnFailureCause, state: StepRecoveryState, ctx: StepRecoveryContext): StepRecoveryPlan {
  // Decisions and unknowns end the step with the reason Core already uses for a turn.
  const base = recoveryFor(cause, { explicitSelection: Boolean(ctx.explicitSelection), canFreeMemory: false, retriedAfterFree: false });
  const rungs = rungsFor(cause, ctx);
  if (!rungs.length) {
    return { kind: 'stop', reason: base.kind === 'report' ? base.reason : cause === 'none' ? 'no recoverable cause was recorded' : `no recovery is defined for "${cause}"` };
  }
  const onlyWaits = Boolean(ctx.inList) && rungs[0] === 'wait_retry' && state.tried.every((r) => r === 'wait_retry');
  if (state.tried.length >= (onlyWaits ? LIST_WAIT_RETRY_MS.length : MAX_STEP_RECOVERIES)) {
    return { kind: 'stop', reason: `the recovery ladder is exhausted (${state.tried.join(', ')}); the cause was ${cause.replace(/_/g, ' ')}` };
  }
  const next = rungs.find((r) => r === 'wait_retry' || !state.tried.includes(r));
  if (!next) return { kind: 'stop', reason: `every recovery for ${cause.replace(/_/g, ' ')} was already tried (${state.tried.join(', ')})` };
  return { kind: 'rung', rung: next, reason: `${cause.replace(/_/g, ' ')} -> ${next.replace(/_/g, ' ')}` };
}

/** What a rung changes about the next run of the step (applied by the mission runner). */
export interface StepRetryChange {
  /** Appended to the step brief. */
  lesson?: string;
  /** A stronger local model for the child attempt. */
  model?: string;
  /** Build 334: run the next attempt on the mission's permitted cloud model (the runner supplies the provider and model). */
  cloud?: boolean;
  /** Hand over only a short summary of earlier steps. */
  compactContext?: boolean;
  /** Wait this long first. */
  waitMs?: number;
}

export function retryChangeFor(rung: StepRung, failure: { cause: TurnFailureCause; error: string | null }, model?: string, waitsBefore = 0): StepRetryChange {
  const what = (failure.error ?? '').replace(/\s+/g, ' ').slice(0, 300);
  switch (rung) {
    case 'escalate_model':
      return { model, lesson: `RECOVERY (from Pandesh Core): the previous attempt of this step did not finish${what ? ` (${what})` : ''}. You are a stronger model taking it over: do only what is still missing and say exactly what now exists.` };
    case 'escalate_cloud':
      return { cloud: true, lesson: `RECOVERY (from Pandesh Core): the previous attempt of this step did not finish${what ? ` (${what})` : ''}. You are a cloud model taking it over because the owner allowed that for this mission. You see only this step's brief and the earlier steps' results: do only what is still missing and say exactly what now exists.` };
    case 'retry_alternative':
      return { lesson: `RECOVERY (from Pandesh Core): the previous attempt of this step failed${what ? `: ${what}` : ''}. Do NOT repeat the same call or approach. Use a different tool, path or method; if there is genuinely none, say plainly what is impossible and why instead of claiming success.` };
    case 'reset_context':
      return { compactContext: true, lesson: 'RECOVERY (from Pandesh Core): the previous attempt of this step filled the model\'s context window. You start fresh with only a short summary of earlier steps: read files on demand instead of pasting them, and keep every tool result short.' };
    case 'wait_retry':
      return { waitMs: LIST_WAIT_RETRY_MS[Math.min(waitsBefore, LIST_WAIT_RETRY_MS.length - 1)] };
  }
}
