/**
 * Reads the facts `classifyTurnFailure` needs from Core's own records for one attempt. Read-only; a handful of indexed
 * lookups. Tool evidence text is matched in memory only (to tell "the tool failed on its own" from "the model chose
 * wrong") and never returned or recorded.
 *
 * The permission-block check stays in escalation.ts (`permissionBlockOf`); its result is passed in, so this module does
 * not import escalation.ts and escalation.ts can import this one.
 */
import type { CoreDatabase } from '../../db/connection';
import { classifyFailureFingerprint } from '../../platform/autoReroute';
import type { EngineOutcomeWord, TurnFailureFacts } from './failureCause';
import { parseLocalModelRef } from '../inference/engineRegistry';

const NON_ACTING = /^(?:update_task_outcome|update_plan|request_tools)$/;
/** A tool failure that another model would hit the same way: connector, file system, network, quota, access. */
export const EXTERNAL_TOOL_FAILURE = /\b(?:not connected|reconnect|no (?:google|gmail|calendar)\b|connector|ENOENT|no such file|does not exist|not found|network|ECONN\w*|ETIMEDOUT|timed? ?out|rate.?limit|quota|HTTP (?:401|403|429|5\d\d)|access (?:is )?denied|permission denied|offline|unavailable)\b/i;
/** Core refused a call on policy grounds (production event types, 2026-12-01). */
export const POLICY_EVENTS = [
  'repeated_failed_call_refused', 'pdf_tool_refused', 'journal_foreign_reference_refused', 'web_research_query_refused',
  'memory_secret_refused', 'memory_invented_date_refused', 'turn_blocked',
] as const;
/**
 * Refusals Core makes by a fixed rule on the words of the request, each with what the person should read. A bigger
 * model gets the same request and meets the same rule, so the turn is not handed up for it.
 */
export const CORE_RULE_REFUSALS: Readonly<Record<string, string>> = {
  office_rebuild_refused: 'the request starts from an existing Word, Excel or PowerPoint file, and Pandesh does not write such a file again from scratch, because that would lose what it holds',
  operator_bypass_refused: 'the work was asked for in an app on the screen, and Pandesh does not write or copy the file behind that app instead',
  office_question_redirected: 'the request reads as a question about the file, so Pandesh did not change the file',
  unasked_action_refused: 'the message reads as a question or a remark, not as an order, so Pandesh did not create, change, run, open or send anything',
  scheduled_work_done_now_refused: 'the work was asked for on a schedule, so Pandesh set up the schedule and did not also do the work now',
  connector_action_refused_by_request_intent: 'the request asked only to look or to suggest (or said not to change anything), so Pandesh changed nothing in the calendar or the mailbox',
  mission_plan_refused: 'Pandesh refused the plan for the background work before anything started',
};
const CORE_RULE_EVENTS = Object.keys(CORE_RULE_REFUSALS);
const ENGINE_WORD = /\((oom|partial_offload|load_timeout|engine_down|model_not_found|refused_no_lease|lease_wait|context_exceeded|truncated|unsupported)\)/;

type Db = Pick<CoreDatabase, 'get' | 'all'>;
const meta = (row: { metadata?: string } | undefined): Record<string, unknown> => {
  try { return row?.metadata ? JSON.parse(row.metadata) as Record<string, unknown> : {}; } catch { return {}; }
};

/**
 * The local engines (`ollama`, `llama-swap`, ...) whose model did not finish loading in these attempts. An engine that
 * timed out loading is stuck or out of memory: asking it to load a second and third model costs a full wait each time
 * (production 2026-12-16: three 180 s waits on one stuck Ollama while another engine had a model ready).
 */
export function enginesThatTimedOutLoading(db: Db, attemptIds: readonly string[]): Set<string> {
  const stuck = new Set<string>();
  for (const id of attemptIds) {
    const facts = turnFailureFacts(db, id, { isMutatingTool: () => false });
    if (facts.engineOutcome !== 'load_timeout') continue;
    const selected = db.get<{ selectedProvider: string; selectedModel: string }>('SELECT selectedProvider, selectedModel FROM attempt_contexts WHERE attemptId = ?', [id]);
    if (selected?.selectedProvider === 'ollama') stuck.add(parseLocalModelRef(String(selected.selectedModel ?? '')).engine);
  }
  return stuck;
}

/**
 * The fixed rule that left this turn's work undone, in plain words, or null. Only the last such refusal counts, and
 * only when no tool succeeded after it: a turn that was refused once and then went on another way (office_app_edit in
 * place of a rebuild, a lookup in place of an unasked action) was not stopped by the rule, and stays open to a
 * stronger model like any other turn.
 */
export function coreRuleRefusalOf(db: Db, attemptId: string): string | null {
  const row = db.get<{ eventType: string; metadata: string; createdAt: string }>(
    `SELECT eventType, metadata, createdAt FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType IN (${CORE_RULE_EVENTS.map(() => '?').join(',')}) ORDER BY sequence DESC LIMIT 1`, [attemptId, ...CORE_RULE_EVENTS]);
  if (!row) return null;
  const wentOn = db.all<{ toolName: string }>(
    "SELECT toolName FROM tool_invocations WHERE attemptId = ? AND status IN ('succeeded','completed') AND startedAt > ?", [attemptId, row.createdAt])
    .some((c) => !NON_ACTING.test(c.toolName));
  if (wentOn) return null;
  const detail = meta(row).reason;
  return typeof detail === 'string' && detail.trim() ? `${CORE_RULE_REFUSALS[row.eventType]}: ${detail.replace(/\s+/g, ' ').trim().slice(0, 300)}` : CORE_RULE_REFUSALS[row.eventType];
}

export function turnFailureFacts(db: Db, attemptId: string, opts: { isMutatingTool: (tool: string) => boolean; permissionBlock?: boolean }): TurnFailureFacts {
  const attempt = db.get<{ status: string; failureReason: string | null; cancelRequestedAt: string | null }>(
    'SELECT status, failureReason, cancelRequestedAt FROM attempts WHERE id = ?', [attemptId]);
  const lastEvent = (type: string) => db.get<{ metadata: string }>(
    'SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = ? ORDER BY sequence DESC LIMIT 1', [attemptId, type]);
  const failureReason = attempt?.failureReason ?? '';

  // Engine / admission outcome (Build 241 records it on the load event and in the failure reason).
  const loading = meta(lastEvent('model_loading_finished'));
  let engineOutcome: EngineOutcomeWord | undefined =
    typeof loading.outcome === 'string' && loading.outcome !== 'ok' ? loading.outcome as EngineOutcomeWord
      : loading.timedOut === true ? 'load_timeout' : undefined;
  if (!engineOutcome && lastEvent('gpu_admission_refused')) engineOutcome = 'refused_no_lease';
  const word = ENGINE_WORD.exec(failureReason)?.[1] as EngineOutcomeWord | undefined;
  if (!engineOutcome && word) engineOutcome = word;

  const unfinishedReason = meta(lastEvent('turn_unfinished')).reason;
  const unfinished: TurnFailureFacts['unfinished'] = unfinishedReason === 'no_reply' || unfinishedReason === 'reply_cut_off' || unfinishedReason === 'tool_call_as_text' ? 'no_reply'
    : unfinishedReason === 'nothing_built' || unfinishedReason === 'step_failed_twice' || unfinishedReason === 'built_incomplete' || unfinishedReason === 'not_done' || /^Partly done: still missing /.test(failureReason) ? 'nothing_built' : undefined;
  const judged = meta(lastEvent('final_verification_recorded'));

  const calls = db.all<{ toolName: string; status: string; evidence: string | null }>(
    'SELECT toolName, status, evidence FROM tool_invocations WHERE attemptId = ?', [attemptId]).filter((c) => !NON_ACTING.test(c.toolName));
  const failed = calls.filter((c) => c.status === 'failed');
  const contextExhausted = db.all<{ metadata: string }>(
    "SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'model_call' ORDER BY sequence DESC LIMIT 3", [attemptId])
    .some((r) => meta(r).contextExhausted === true);
  const policyBlock = Boolean(db.get(
    `SELECT 1 FROM runtime_events WHERE entityId = ? AND eventType IN (${POLICY_EVENTS.map(() => '?').join(',')}) LIMIT 1`, [attemptId, ...POLICY_EVENTS])) || coreRuleRefusalOf(db, attemptId) !== null;
  const consentDeclined = Boolean(db.get("SELECT 1 FROM approvals WHERE attemptId = ? AND status = 'rejected' LIMIT 1", [attemptId]));

  const fingerprint = failureReason ? classifyFailureFingerprint(failureReason) : undefined;
  return {
    lifecycle: attempt?.status ?? 'unknown',
    ...(attempt?.cancelRequestedAt ? { cancelRequested: true } : {}),
    ...(fingerprint ? { fingerprint } : {}),
    ...(engineOutcome ? { engineOutcome } : {}),
    ...(unfinished ? { unfinished } : {}),
    ...(typeof judged.cause === 'string' ? { judgedCause: judged.cause } : {}),
    ...(typeof judged.state === 'string' ? { judgedState: judged.state } : {}),
    ...(typeof judged.requestKind === 'string' ? { requestKind: judged.requestKind as 'action' | 'answer' } : {}),
    actingCalls: calls.length,
    failedActingCalls: failed.length,
    failedForExternalReason: failed.length > 0 && failed.every((c) => EXTERNAL_TOOL_FAILURE.test(String(c.evidence ?? ''))),
    permissionBlock: Boolean(opts.permissionBlock),
    policyBlock,
    consentDeclined,
    contextExhausted,
    sideEffectApplied: calls.some((c) => opts.isMutatingTool(c.toolName) && c.status !== 'failed' && c.status !== 'cancelled'),
  };
}
