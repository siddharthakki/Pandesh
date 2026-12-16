/**
 * Escalation by the actual failure cause (Build 242).
 *
 * Today one signal ("unfinished" or "failed with a model fingerprint") sends every failure up the ladder, and a stronger
 * model repeated the same failure in 8 of 10 cases (11-30 routing audit, root cause 4). The cause decides the recovery:
 *
 *   tool_selection_error   wrong tool, no tool for an action, malformed call   -> a stronger model (the model is the problem)
 *   model_output_failure   empty, cut off or truncated reply                   -> a stronger model
 *   capability_missing     the model cannot see / cannot call tools            -> a model that can
 *   oom / partial_offload  out of GPU memory, or loaded partly on the CPU      -> NOT up: free idle Pandesh memory and retry
 *                                                                                 the same model once; then a smaller one (Auto)
 *   load_timeout           loading did not finish                              -> retry once after freeing; then report
 *   engine_down / model_not_found                                              -> another qualified model on a reachable engine (Auto)
 *   lease_refused          cannot fit beside other GPU users                   -> a smaller one that fits (Auto), never kills anything
 *   lease_wait             another holder has the GPU                          -> wait (Build 241 admission), then report
 *   context_exhausted      the prompt filled the window                        -> report (a bigger model has the same window)
 *   tool_execution_failure the right tool ran and failed (connector, file)     -> report the tool's failure; no other model
 *   permission_block / policy_block / consent_declined                         -> report; never another model against a decision
 *   side_effect_applied    something already changed                           -> never re-run by another model
 *   cancelled              the person stopped it                               -> nothing
 *
 * Explicit operator selection: a model-capability cause may still continue on a stronger local model, announced in the
 * chat (owner rule 2026-11-12, escalation.ts). A resource cause never swaps an explicit pick: it is reported with the
 * numbers. No path here reaches a cloud model; the existing "ask first" offer after exhaustion stays the only way.
 *
 * Pure. The facts are read by the caller from Core's records (see `turnFailureFacts` in ROUTING-EDITS.md).
 */
import type { FailureFingerprint } from '../../platform/autoReroute';

export type EngineOutcomeWord = 'ok' | 'oom' | 'partial_offload' | 'load_timeout' | 'engine_down' | 'model_not_found' | 'unsupported'
  | 'context_exceeded' | 'truncated' | 'refused_no_lease' | 'lease_wait' | 'unload_unverified' | 'engine_error';

export type TurnFailureCause =
  | 'none' | 'cancelled' | 'permission_block' | 'policy_block' | 'consent_declined' | 'side_effect_applied' | 'context_exhausted'
  | 'oom' | 'partial_offload' | 'load_timeout' | 'engine_down' | 'model_not_found' | 'lease_refused' | 'lease_wait'
  | 'capability_missing' | 'tool_execution_failure' | 'tool_selection_error' | 'model_output_failure';

export interface TurnFailureFacts {
  lifecycle: 'completed' | 'failed' | 'cancelled' | string;
  cancelRequested?: boolean;
  /** classifyFailureFingerprint(failureReason) for a failed attempt. */
  fingerprint?: FailureFingerprint;
  /** Build 241: the engine/admission outcome recorded for this attempt's load (model_loading_finished.outcome / gpu_admission_refused). */
  engineOutcome?: EngineOutcomeWord;
  /** unfinishedTurnOf(...).reason or the turn_unfinished event. */
  unfinished?: 'nothing_built' | 'no_reply' | 'model_failure';
  /** judgeTurn's cause (final_verification_recorded.cause), e.g. 'advice_instead_of_action', 'tool_failed', 'not_verified'. */
  judgedCause?: string;
  judgedState?: string;
  requestKind?: 'action' | 'answer';
  /** Acting tool calls the model made (not update_task_outcome/request_tools). */
  actingCalls: number;
  /** Of those, how many failed. */
  failedActingCalls: number;
  /** A failed call's result says the tool itself failed (connector missing, file not found, network): not a model choice. */
  failedForExternalReason?: boolean;
  permissionBlock?: boolean;
  policyBlock?: boolean;
  consentDeclined?: boolean;
  contextExhausted?: boolean;
  sideEffectApplied?: boolean;
}

export function classifyTurnFailure(f: TurnFailureFacts): TurnFailureCause {
  if (f.lifecycle === 'cancelled' || f.cancelRequested) return 'cancelled';
  if (f.permissionBlock) return 'permission_block';
  if (f.policyBlock) return 'policy_block';
  if (f.consentDeclined) return 'consent_declined';
  // judgeTurn causes that are decisions or unknowns, never a weaker model's fault.
  if (f.judgedCause === 'needs_input' || f.judgedCause === 'work_in_progress') return 'none';
  if (f.judgedCause === 'refused') return 'policy_block';
  if (f.judgedCause === 'started_not_finished') return 'side_effect_applied';
  if (f.sideEffectApplied && f.lifecycle === 'failed') return 'side_effect_applied';
  if (f.contextExhausted || f.engineOutcome === 'context_exceeded') return 'context_exhausted';
  switch (f.engineOutcome) {
    case 'oom': return 'oom';
    case 'partial_offload': return 'partial_offload';
    case 'load_timeout': return 'load_timeout';
    case 'engine_down': return 'engine_down';
    case 'model_not_found': return 'model_not_found';
    case 'refused_no_lease': return 'lease_refused';
    case 'lease_wait': return 'lease_wait';
    default: break;
  }
  if (f.fingerprint === 'provider_unavailable') return 'engine_down';
  // A load timeout is known from the load event (engineOutcome above). A bare 'timeout' is the model stalling mid-answer:
  // that keeps today's behaviour (a stronger model), because nothing shows the GPU was the cause.
  if (f.fingerprint === 'timeout') return 'model_output_failure';
  if (f.fingerprint === 'model_capability_unsupported' || f.engineOutcome === 'unsupported') return 'capability_missing';
  if (f.fingerprint === 'protocol_failure') return 'tool_selection_error';
  if (f.fingerprint === 'empty_reply' || f.fingerprint === 'model_output_truncated' || f.engineOutcome === 'truncated' || f.unfinished === 'no_reply') return 'model_output_failure';
  // The model chose to act and the tool itself failed for a reason outside the model: another model would hit the same wall.
  if (f.failedActingCalls > 0 && f.failedForExternalReason && f.failedActingCalls === f.actingCalls) return 'tool_execution_failure';
  if (f.judgedCause === 'advice_instead_of_action' || f.judgedCause === 'claims_withheld') return 'tool_selection_error';
  if (f.unfinished === 'nothing_built' && f.actingCalls === 0) return 'tool_selection_error';
  if (f.unfinished === 'nothing_built' || f.unfinished === 'model_failure') return f.failedActingCalls > 0 && f.failedForExternalReason ? 'tool_execution_failure' : 'tool_selection_error';
  if (f.lifecycle === 'failed') return f.fingerprint ? 'model_output_failure' : 'none';
  return 'none';
}

export type RecoveryAction =
  | { kind: 'none' }
  | { kind: 'escalate'; requireCapability?: 'tools' | 'vision' }
  | { kind: 'free_and_retry_same' }
  | { kind: 'step_down' }
  | { kind: 'switch_model' }
  | { kind: 'wait' }
  | { kind: 'report'; reason: string };

export interface RecoveryContext {
  /** The operator picked this model (userOverrode). */
  explicitSelection: boolean;
  /** This turn already had one free-and-retry for a memory cause (a recorded retry, never assumed). */
  retriedAfterFree?: boolean;
  /**
   * Pandesh can free its own idle models before a retry (the inference coordinator, Build 241+). False on a Core without
   * one: then no same-model retry is offered, because nothing would be different the second time.
   */
  canFreeMemory?: boolean;
  /** Which capability the failing model lacked, when known. */
  missingCapability?: 'tools' | 'vision';
}

export function recoveryFor(cause: TurnFailureCause, ctx: RecoveryContext): RecoveryAction {
  const report = (reason: string): RecoveryAction => ({ kind: 'report', reason });
  switch (cause) {
    case 'none':
    case 'cancelled':
      return { kind: 'none' };
    case 'permission_block': return report('a permission stopped it; no other model is tried against the person\'s decision');
    case 'policy_block': return report('Pandesh\'s policy does not allow this; another model would be refused the same way');
    case 'consent_declined': return report('the person declined; nothing else is tried');
    case 'side_effect_applied': return report('something was already changed; another model does not repeat it');
    case 'context_exhausted': return report('the request filled the model\'s context window; a stronger model has the same window');
    case 'tool_execution_failure': return report('the tool itself failed (not the model\'s choice); another model would hit the same failure');
    case 'tool_selection_error':
    case 'model_output_failure':
      return { kind: 'escalate' };
    case 'capability_missing':
      return { kind: 'escalate', ...(ctx.missingCapability ? { requireCapability: ctx.missingCapability } : {}) };
    // Each line says only what happened: "twice" and "after freeing" only when a retry after freeing really ran.
    case 'oom':
    case 'partial_offload':
      if (ctx.canFreeMemory && !ctx.retriedAfterFree) return { kind: 'free_and_retry_same' };
      return ctx.explicitSelection
        ? report(ctx.retriedAfterFree
          ? 'the model you picked does not fit in graphics memory right now, even after Pandesh freed its own idle models'
          : 'the model you picked does not fit in graphics memory right now')
        : { kind: 'step_down' };
    case 'load_timeout':
      if (ctx.canFreeMemory && !ctx.retriedAfterFree) return { kind: 'free_and_retry_same' };
      return report(ctx.retriedAfterFree ? 'the model did not finish loading, twice' : 'the model did not finish loading');
    case 'engine_down':
    case 'model_not_found':
      return ctx.explicitSelection ? report('the model you picked is not available on its engine right now') : { kind: 'switch_model' };
    case 'lease_refused':
      return ctx.explicitSelection ? report('the model you picked cannot fit beside the other programs using the GPU; nothing was stopped') : { kind: 'step_down' };
    case 'lease_wait':
      return { kind: 'wait' };
  }
}

/** Escalation to a stronger model is right only for these causes. Used as the gate in maybeEscalate. */
export function causeAllowsStrongerModel(cause: TurnFailureCause): boolean {
  return cause === 'tool_selection_error' || cause === 'model_output_failure' || cause === 'capability_missing';
}
