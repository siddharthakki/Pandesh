/**
 * The outcome record of a task.
 *
 * A task is not a prompt. While it runs, the assistant keeps one durable
 * record of:
 *
 *   - the user's objective and the conditions that would make it successful,
 *   - the capabilities it chose to use,
 *   - the evidence that the work actually happened,
 *   - the blocker, when something outside its reach stops it,
 *   - the next action, so a restart or a change of surface can pick it up.
 *
 * The record is written by the assistant itself, during the turn, through
 * `update_task_outcome` — not reconstructed afterwards from the transcript.
 * That is what makes it usable for continuity: a task that was interrupted
 * still has its objective, its criteria and its next action.
 *
 * Two rules the module enforces:
 *   1. A task cannot be `satisfied` without evidence. "I did it" is not
 *      evidence; a tool invocation, a created artifact, a completed
 *      commitment or a verified result is.
 *   2. A task that is blocked must say what blocks it, and a task that is
 *      partial must name what is left. Otherwise the status is a mood.
 */
import type { CoreDatabase } from '../db/connection';
import { CoreError } from './errors';
import { nowIso } from './ids';

/**
 * in_progress, then exactly one of: satisfied (requested work done and verified by evidence), answered (a question was
 * answered: NOT evidence of completed work), partial (work remains), blocked (a dependency or permission prevented it),
 * failed (execution failed). Build 248 added answered and failed (reviewer 2026-12-02).
 */
export const TASK_OUTCOME_STATUSES = ['in_progress', 'satisfied', 'answered', 'partial', 'blocked', 'failed'] as const;
export type TaskOutcomeStatus = (typeof TASK_OUTCOME_STATUSES)[number];

/**
 * What a turn achieved, judged by Core from evidence (verified-completion slice 1). A separate dimension from the
 * attempt's lifecycle status: a completed attempt can carry any of these. `awaiting_approval` is a projection only.
 */
export const TASK_OUTCOME_STATES = ['answered', 'verified', 'executed_unverified', 'partial', 'blocked', 'failed', 'unknown', 'awaiting_approval'] as const;
export type TaskOutcomeState = (typeof TASK_OUTCOME_STATES)[number];

/** Core's judged outcome of an attempt, as recorded with its final verification. Separate from the lifecycle. */
export interface JudgedOutcome { state: TaskOutcomeState; cause: string | null; reason: string | null }

/**
 * The judged outcome recorded for an attempt (verified completion), or null when none was recorded (a turn from before
 * Build 237, a non-Pi engine, or one still running). Read-only; one indexed lookup.
 */
export function judgedOutcomeOf(db: CoreDatabase, attemptId: string): JudgedOutcome | null {
  const row = db.get<{ metadata: string }>(
    "SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'final_verification_recorded' ORDER BY sequence DESC LIMIT 1",
    [attemptId],
  );
  if (!row) return null;
  try {
    const m = JSON.parse(row.metadata) as { state?: unknown; cause?: unknown; stateReason?: unknown };
    if (typeof m.state !== 'string' || !(TASK_OUTCOME_STATES as readonly string[]).includes(m.state)) return null;
    return { state: m.state as TaskOutcomeState, cause: typeof m.cause === 'string' ? m.cause : null, reason: typeof m.stateReason === 'string' ? m.stateReason : null };
  } catch { return null; }
}

export const TASK_OUTCOME_MAX_OBJECTIVE = 1_000;
export const TASK_OUTCOME_MAX_CRITERIA = 400;
export const TASK_OUTCOME_MAX_ITEMS = 20;
export const TASK_OUTCOME_MAX_BLOCKER = 1_000;
export const TASK_OUTCOME_MAX_NEXT_ACTION = 1_000;
export const TASK_OUTCOME_MAX_SUMMARY = 2_000;

/** One piece of proof. Never prose, never a claim. */
export interface TaskOutcomeEvidence {
  /** What kind of proof this is, e.g. 'tool_invocation', 'artifact', 'approval'. */
  kind: string;
  /** The identifier of the thing that proves it. */
  reference: string;
}

export interface TaskOutcomeRecord {
  attemptId: string;
  conversationId: string | null;
  requestId: string | null;
  objective: string;
  successCriteria: string[];
  capabilities: string[];
  evidence: TaskOutcomeEvidence[];
  status: TaskOutcomeStatus;
  blocker: string | null;
  nextAction: string | null;
  summary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateTaskOutcomeInput {
  attemptId: string;
  conversationId?: string | null;
  requestId?: string | null;
  objective?: string;
  successCriteria?: string[];
  capabilities?: string[];
  evidence?: TaskOutcomeEvidence[];
  status?: TaskOutcomeStatus;
  blocker?: string | null;
  nextAction?: string | null;
  summary?: string | null;
}

function boundedText(value: string | null | undefined, field: string, max: number, required: boolean): string {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) {
    if (required) throw new CoreError('invalid_request', `${field} is required`);
    return '';
  }
  if (trimmed.length > max) throw new CoreError('invalid_request', `${field} exceeds ${max} characters`);
  return trimmed;
}

function boundedList(values: readonly string[] | undefined, field: string, max: number): string[] {
  if (!values) return [];
  if (!Array.isArray(values)) throw new CoreError('invalid_request', `${field} must be an array of strings`);
  if (values.length > TASK_OUTCOME_MAX_ITEMS) {
    throw new CoreError('invalid_request', `${field} may contain at most ${TASK_OUTCOME_MAX_ITEMS} entries`);
  }
  return values
    .map((value) => boundedText(String(value ?? ''), field, max, false))
    .filter(Boolean)
    .slice(0, TASK_OUTCOME_MAX_ITEMS);
}

function boundedEvidence(values: TaskOutcomeEvidence[] | undefined): TaskOutcomeEvidence[] {
  if (!values) return [];
  if (!Array.isArray(values)) throw new CoreError('invalid_request', 'evidence must be an array of { kind, reference }');
  if (values.length > TASK_OUTCOME_MAX_ITEMS) {
    throw new CoreError('invalid_request', `evidence may contain at most ${TASK_OUTCOME_MAX_ITEMS} entries`);
  }
  return values
    .map((entry) => ({
      kind: boundedText(String(entry?.kind ?? ''), 'evidence kind', 80, true),
      reference: boundedText(String(entry?.reference ?? ''), 'evidence reference', 200, true),
    }))
    .slice(0, TASK_OUTCOME_MAX_ITEMS);
}

function mapOutcome(row: Record<string, unknown>): TaskOutcomeRecord {
  const parseArray = (value: unknown): string[] => {
    try {
      const parsed = JSON.parse(String(value ?? '[]'));
      return Array.isArray(parsed) ? parsed.map((entry) => String(entry)) : [];
    } catch {
      return [];
    }
  };
  const parseEvidence = (value: unknown): TaskOutcomeEvidence[] => {
    try {
      const parsed = JSON.parse(String(value ?? '[]'));
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((entry): entry is TaskOutcomeEvidence => Boolean(entry) && typeof entry === 'object')
        .map((entry) => ({ kind: String(entry.kind), reference: String(entry.reference) }));
    } catch {
      return [];
    }
  };
  return {
    attemptId: String(row.attemptId),
    conversationId: row.conversationId == null ? null : String(row.conversationId),
    requestId: row.requestId == null ? null : String(row.requestId),
    objective: String(row.objective),
    successCriteria: parseArray(row.successCriteria),
    capabilities: parseArray(row.capabilities),
    evidence: parseEvidence(row.evidence),
    status: String(row.status ?? 'in_progress') as TaskOutcomeStatus,
    blocker: row.blocker == null ? null : String(row.blocker),
    nextAction: row.nextAction == null ? null : String(row.nextAction),
    summary: row.summary == null ? null : String(row.summary),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export function getTaskOutcome(db: CoreDatabase, attemptId: string): TaskOutcomeRecord | undefined {
  const row = db.get<Record<string, unknown>>('SELECT * FROM task_outcomes WHERE attemptId = ?', [attemptId]);
  return row ? mapOutcome(row) : undefined;
}

export function listTaskOutcomes(
  db: CoreDatabase,
  filter: { conversationId?: string | null; status?: string | null; limit?: number } = {},
): TaskOutcomeRecord[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter.conversationId) {
    clauses.push('conversationId = ?');
    params.push(filter.conversationId);
  }
  if (filter.status) {
    clauses.push('status = ?');
    params.push(filter.status);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(200, Number(filter.limit ?? 50)));
  const rows = db.all<Record<string, unknown>>(
    `SELECT * FROM task_outcomes ${where} ORDER BY updatedAt DESC LIMIT ?`,
    [...params, limit],
  );
  return rows.map(mapOutcome);
}

/**
 * Creates or updates the outcome record of a task.
 *
 * The status is checked against the rest of the record, so a task cannot be
 * marked `satisfied` on a promise, and a blocked task always says what
 * blocks it.
 */
export function updateTaskOutcome(db: CoreDatabase, input: UpdateTaskOutcomeInput): TaskOutcomeRecord {
  const attemptId = String(input.attemptId ?? '').trim();
  if (!attemptId) throw new CoreError('invalid_request', 'attemptId is required');
  const existing = getTaskOutcome(db, attemptId);
  const at = nowIso();

  const objective = input.objective !== undefined
    ? boundedText(input.objective, 'objective', TASK_OUTCOME_MAX_OBJECTIVE, true)
    : existing?.objective ?? '';
  if (!objective) throw new CoreError('invalid_request', 'objective is required');

  const successCriteria = input.successCriteria !== undefined
    ? boundedList(input.successCriteria, 'successCriteria', TASK_OUTCOME_MAX_CRITERIA)
    : existing?.successCriteria ?? [];
  const capabilities = input.capabilities !== undefined
    ? boundedList(input.capabilities, 'capabilities', 120)
    : existing?.capabilities ?? [];
  const evidence = input.evidence !== undefined
    ? boundedEvidence(input.evidence)
    : existing?.evidence ?? [];
  const status = input.status ?? existing?.status ?? 'in_progress';
  if (!(TASK_OUTCOME_STATUSES as readonly string[]).includes(status)) {
    throw new CoreError('invalid_request', `status must be one of ${TASK_OUTCOME_STATUSES.join(', ')}`);
  }
  const blocker = input.blocker !== undefined
    ? (boundedText(input.blocker, 'blocker', TASK_OUTCOME_MAX_BLOCKER, false) || null)
    : existing?.blocker ?? null;
  const nextAction = input.nextAction !== undefined
    ? (boundedText(input.nextAction, 'nextAction', TASK_OUTCOME_MAX_NEXT_ACTION, false) || null)
    : existing?.nextAction ?? null;
  const summary = input.summary !== undefined
    ? (boundedText(input.summary, 'summary', TASK_OUTCOME_MAX_SUMMARY, false) || null)
    : existing?.summary ?? null;

  if (status === 'satisfied' && evidence.length === 0) {
    throw new CoreError('invalid_request', 'a task can only be satisfied with evidence that the work happened');
  }
  if (status === 'answered' && evidence.length === 0) {
    throw new CoreError('invalid_request', 'an answered task must point at the answer');
  }
  if (status === 'failed' && !blocker) {
    throw new CoreError('invalid_request', 'a failed task must say why it failed');
  }
  if (status === 'blocked' && !blocker) {
    throw new CoreError('invalid_request', 'a blocked task must say what blocks it');
  }
  if (status === 'partial' && !nextAction) {
    throw new CoreError('invalid_request', 'a partial task must name the next action that would finish it');
  }

  if (existing) {
    db.run(
      `UPDATE task_outcomes
          SET objective = ?, successCriteria = ?, capabilities = ?, evidence = ?, status = ?,
              blocker = ?, nextAction = ?, summary = ?, updatedAt = ?
        WHERE attemptId = ?`,
      [
        objective,
        JSON.stringify(successCriteria),
        JSON.stringify(capabilities),
        JSON.stringify(evidence),
        status,
        blocker,
        nextAction,
        summary,
        at,
        attemptId,
      ],
    );
  } else {
    db.run(
      `INSERT INTO task_outcomes
         (attemptId, conversationId, requestId, objective, successCriteria, capabilities, evidence, status, blocker, nextAction, summary, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        attemptId,
        input.conversationId ?? null,
        input.requestId ?? null,
        objective,
        JSON.stringify(successCriteria),
        JSON.stringify(capabilities),
        JSON.stringify(evidence),
        status,
        blocker,
        nextAction,
        summary,
        at,
        at,
      ],
    );
  }
  const stored = getTaskOutcome(db, attemptId);
  if (!stored) throw new CoreError('not_found', 'the task outcome was not stored');
  return stored;
}

/**
 * The objective of a request, bounded to what a person can read back.
 *
 * It is the user's own words, not a summary the assistant invented: the
 * record exists so the work can be resumed, and a rewritten objective would
 * be a second, vaguer truth.
 */
export function objectiveFromRequest(currentMessage: string): string {
  const text = String(currentMessage ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return 'the request as given';
  return text.length > TASK_OUTCOME_MAX_OBJECTIVE
    ? `${text.slice(0, TASK_OUTCOME_MAX_OBJECTIVE - 1)}…`
    : text;
}

/**
 * Creates the task record for a request, if there is not one already.
 *
 * This is the deterministic half of the task record: Core creates the record
 * the moment a substantive request starts, so the objective, the state and
 * the next action exist even if the assistant never gets to the point of
 * describing them. The assistant can then enrich the same row — that is what
 * `update_task_outcome` does — and it can never lose the record, because the
 * record was never the assistant's to create.
 *
 * A record that already exists is left exactly as it is: the assistant's own
 * objective, criteria and evidence are never overwritten by the raw request.
 */
export function ensureTaskOutcome(
  db: CoreDatabase,
  input: { attemptId: string; conversationId?: string | null; requestId?: string | null; objective: string },
): TaskOutcomeRecord {
  const existing = getTaskOutcome(db, input.attemptId);
  if (existing) return existing;
  return updateTaskOutcome(db, {
    attemptId: input.attemptId,
    conversationId: input.conversationId ?? null,
    requestId: input.requestId ?? null,
    objective: input.objective,
    status: 'in_progress',
  });
}

/**
 * Stamps a finished turn's evidence onto the task outcome.
 *
 * This is the one place where Core decides a task's final truth from what
 * actually happened, rather than from what the model said. A turn that
 * performed no consequential action leaves the record alone: an answer is not
 * a task, and forcing a verdict onto it would be noise.
 */
export function finalizeTaskOutcome(
  db: CoreDatabase,
  attemptId: string,
  outcome: { verdict: 'verified' | 'unverified' | 'attempted_failed' | 'conversational' | 'partial'; reason: string; performed: string[]; refused: string[]; failed: string[] },
  context: { answerMessageId?: string | null; state?: TaskOutcomeState; stateReason?: string } = {},
): TaskOutcomeRecord | undefined {
  const existing = getTaskOutcome(db, attemptId);
  if (!existing) return undefined;
  const legacyLooksDone = outcome.verdict === 'conversational' || outcome.verdict === 'verified';
  // A turn Core recorded as unfinished (a build request that ended with nothing built, or with no reply) is never
  // 'satisfied', whatever the model wrote into update_task_outcome (M0: C01 and F03 ended with the attempt failed and the
  // task record satisfied — a status/outcome contradiction).
  if ((outcome.verdict === 'conversational' || outcome.verdict === 'verified') && getUnfinishedTurn(db, attemptId)) {
    return updateTaskOutcome(db, {
      attemptId,
      status: existing.status === 'blocked' ? 'blocked' : 'partial',
      evidence: existing.evidence,
      blocker: getUnfinishedTurn(db, attemptId) === 'no_reply' ? 'the model produced no reply'
        : getUnfinishedTurn(db, attemptId) === 'step_ceiling' ? 'stopped at the step limit for one turn before the task was finished'
        : getUnfinishedTurn(db, attemptId) === 'tool_call_as_text' ? 'the model wrote its tool call as text instead of issuing it; the step was not run'
        : getUnfinishedTurn(db, attemptId) === 'reply_cut_off' ? 'the model stopped before finishing its reply; the step it announced was not carried out'
          : 'nothing was built — no file was written or changed',
      nextAction: existing.nextAction ?? 'Ask again, split the request into smaller steps, or resume with a stronger model.',
      summary: existing.summary ?? outcome.reason,
    });
  }
  // Verified completion (slice 1): Core's judged outcome says the work did not (fully) happen although the legacy verdict
  // looked done (an action answered with advice, a reminder stored at the wrong time, a call that never reported back).
  // The task record is never left 'satisfied' then.
  if (legacyLooksDone && context.state && existing.status !== 'blocked') {
    const why = (context.stateReason ?? outcome.reason).slice(0, TASK_OUTCOME_MAX_BLOCKER);
    if (context.state === 'blocked') {
      return updateTaskOutcome(db, { attemptId, status: 'blocked', evidence: existing.evidence, blocker: why, nextAction: existing.nextAction ?? 'Answer the question in the reply, or give what is missing, then ask again.', summary: existing.summary ?? outcome.reason });
    }
    if (context.state === 'failed' || context.state === 'partial' || context.state === 'unknown') {
      return updateTaskOutcome(db, {
        attemptId,
        status: 'partial',
        evidence: existing.evidence,
        blocker: why,
        nextAction: existing.nextAction ?? (context.state === 'unknown' ? 'Check whether the action happened before repeating it.' : 'Ask again; Pandesh will do the missing step with its tools.'),
        summary: existing.summary ?? outcome.reason,
      });
    }
  }
  // The work was blocked by a tool that failed and the reply asked the user how to go on: the task is blocked, with the
  // tool's own error as the blocker (M0 E01).
  if (legacyLooksDone) {
    const blocked = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'turn_blocked' ORDER BY sequence DESC LIMIT 1", [attemptId]);
    if (blocked) {
      let blocker = 'a tool this task needs failed';
      try { const m = JSON.parse(blocked.metadata) as { tool?: string; reason?: string }; blocker = `${m.tool ?? 'a tool'} failed: ${m.reason ?? ''}`.trim(); } catch { /* generic */ }
      return updateTaskOutcome(db, { attemptId, status: 'blocked', evidence: existing.evidence, blocker, nextAction: existing.nextAction ?? 'Fix or start the tool that failed, then ask again.', summary: existing.summary ?? outcome.reason });
    }
  }
  if (outcome.verdict === 'conversational') {
    // The request was answered rather than acted on. The answer itself is the
    // evidence: it is a durable message in the conversation, with an id that
    // points at it.
    const answerEvidence: TaskOutcomeEvidence[] = context.answerMessageId
      ? [{ kind: 'answer', reference: context.answerMessageId }]
      : [];
    const merged = [...existing.evidence, ...answerEvidence];
    const seen = new Set<string>();
    const evidence: TaskOutcomeEvidence[] = [];
    for (const item of merged) {
      const key = `${item.kind}:${item.reference}`;
      if (!seen.has(key)) {
        seen.add(key);
        evidence.push(item);
        if (evidence.length >= TASK_OUTCOME_MAX_ITEMS) break;
      }
    }
    // Build 248 review: "answered" needs a recorded answer; earlier evidence (a tool that ran) is not one.
    if (existing.status === 'in_progress' && answerEvidence.length === 0) {
      // Nothing to point at: no satisfaction nobody can check. Build 247/248 (production 2026-12-01: 792 of 940
      // outcomes stayed in_progress forever) - the record is closed as partial with the reason, never left open.
      return updateTaskOutcome(db, {
        attemptId, status: 'partial', evidence: existing.evidence,
        blocker: 'the turn ended without a recorded answer',
        nextAction: existing.nextAction ?? 'Ask again.',
        summary: existing.summary ?? outcome.reason,
      });
    }
    return updateTaskOutcome(db, {
      attemptId,
      // An answered request is ANSWERED, not verified work (it used to stay in_progress forever).
      status: existing.status === 'in_progress' ? 'answered' : existing.status,
      evidence,
      summary: existing.summary ?? outcome.reason,
    });
  }
  if (outcome.verdict === 'verified') {
    const newItems = outcome.performed.map((tool) => ({ kind: 'tool' as const, reference: tool }));
    const merged = [...existing.evidence, ...newItems];
    const seen = new Set<string>();
    const evidence: TaskOutcomeEvidence[] = [];
    for (const item of merged) {
      const key = `${item.kind}:${item.reference}`;
      if (!seen.has(key)) {
        seen.add(key);
        evidence.push(item);
        if (evidence.length >= TASK_OUTCOME_MAX_ITEMS) break;
      }
    }
    return updateTaskOutcome(db, {
      attemptId,
      status: existing.status === 'blocked' ? 'blocked' : 'satisfied',
      evidence,
      summary: existing.summary ?? outcome.reason,
    });
  }
  // The requested work did not happen, or it happened and failed. Either way
  // the task is not satisfied, and the reason says exactly which step.
  return updateTaskOutcome(db, {
    attemptId,
    status: existing.status === 'blocked' ? 'blocked' : 'partial',
    evidence: existing.evidence,
    blocker: outcome.reason,
    nextAction: existing.nextAction ?? 'Retry the step that did not run, or tell the user what is needed to unblock it.',
    summary: existing.summary ?? outcome.reason,
  });
}

/** The reason Core recorded a turn as unfinished ('nothing_built' | 'no_reply'), or null. */
function getUnfinishedTurn(db: CoreDatabase, attemptId: string): string | null {
  const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'turn_unfinished' ORDER BY sequence DESC LIMIT 1", [attemptId]);
  if (!row) return null;
  try { return (JSON.parse(row.metadata) as { reason?: string }).reason ?? 'nothing_built'; } catch { return 'nothing_built'; }
}

/**
 * Build 248: an attempt that reached a final state never leaves its task outcome open. Production 2026-12-01: 792 of
 * 940 outcomes were still in_progress, so the ledger could not tell finished work from abandoned work. Called inside
 * the attempt's own terminal transaction; a record a turn already closed is left exactly as it is (idempotent).
 */
export function closeOpenTaskOutcome(db: CoreDatabase, attemptId: string, terminal: string, reason?: string | null): TaskOutcomeRecord | undefined {
  const existing = getTaskOutcome(db, attemptId);
  if (!existing || existing.status !== 'in_progress') return existing;
  const why = String(reason ?? '').trim();
  if (terminal === 'failed') {
    return updateTaskOutcome(db, {
      attemptId, status: 'failed', evidence: existing.evidence,
      blocker: (why ? `the task failed: ${why}` : 'the task failed').slice(0, TASK_OUTCOME_MAX_BLOCKER),
      nextAction: existing.nextAction ?? 'Ask again; if it fails the same way, the reason above says what to fix.',
      summary: existing.summary ?? undefined,
    });
  }
  return updateTaskOutcome(db, {
    attemptId, status: 'partial', evidence: existing.evidence,
    blocker: terminal === 'cancelled' ? 'stopped before it finished' : (why || 'the turn ended without a recorded result').slice(0, TASK_OUTCOME_MAX_BLOCKER),
    nextAction: existing.nextAction ?? 'Ask again to finish it.',
    summary: existing.summary ?? undefined,
  });
}
