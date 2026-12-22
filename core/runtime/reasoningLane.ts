/**
 * Build 315 (W2 adaptive reasoning): whether a local Ollama turn thinks.
 *
 * Measured on Compare-15 (w4-w2-latency.md): thinking made 17 of 75 turns better, 8 worse and 50 no different, and it
 * cost 14 s median per turn (p90 64 s Core-side). No cheap text signal picks the 17 (digits, correction or constraint
 * words reach 22-38% precision), so there is no phrase list for "hard" requests. Thinking is off by default and the
 * model's own default thinking (the `think` field omitted, never `true`: Gemma 4 answers `true` with HTTP 400) is used
 * only when:
 *  - the person asks for it in so many words ("think it through", "take your time"), or
 *  - this attempt retries one that did not finish (the escalation or Auto reroute of the same request), or
 *  - the previous turn of this chat did not finish and did not think: the new message is most likely the retry.
 * Thinking is used at most once in a row for a failure: a deep turn that also fails does not make the next one deep,
 * so the cost cannot repeat on a loop of failures.
 *
 * The other local engines (OpenAI-compatible: llama-swap, Strata, LocalAI) have no `think` field. There the same decision
 * picks the request's reasoning_effort: "low" on the fast lane, "medium" on the deep lane, never higher
 * (piCloudTarget.localEngineReasoningEffort). The lane is recorded for those turns too, so "once in a row" holds there.
 */
import type { CoreDatabase } from '../db/connection';

export type ReasoningLane = 'fast' | 'deep';

export interface ReasoningLaneDecision {
  lane: ReasoningLane;
  /** The value for the Ollama `think` field: false, or undefined = omit the field (model default thinking). */
  think: false | undefined;
  reason: 'default' | 'asked' | 'retry_of_unfinished' | 'after_unfinished_turn' | 'env_override';
}

export interface ReasoningLaneFacts {
  /** KARKEDIKHA_OLLAMA_THINK (resolveOllamaChatControls): an explicit experiment setting wins. */
  envThink?: boolean;
  /** The person's own message for this turn. */
  userText: string;
  /** This attempt continues one of the same request that ended unfinished (escalation, Auto reroute). */
  retriesUnfinishedAttempt: boolean;
  /** The predecessor attempt of this request already thought. */
  predecessorWasDeep: boolean;
  /** The last attempt of the previous turn in this chat ended unfinished. */
  previousTurnUnfinished: boolean;
  /** That previous attempt already thought. */
  previousTurnWasDeep: boolean;
}

/** An explicit request to think, not a guess at difficulty. Kept to words that ask for thinking itself. */
const ASKED_TO_THINK = /\b(?:think(?:ing)?\s+(?:it\s+|this\s+|that\s+)?(?:through|over|carefully|hard(?:er)?|deeply|step[- ]by[- ]step)|take\s+your\s+time|reason\s+(?:it\s+|this\s+)?(?:through|out|carefully|step[- ]by[- ]step)|think\s+harder)\b/i;
/**
 * "Step by step" asks for thinking only when it belongs to thinking, reasoning or working something out ("work it out
 * step by step", "solve this step by step", "think about it step by step"). "Give me step-by-step install instructions"
 * asks for a kind of ANSWER (instructions, a guide, a tutorial, a plan, a recipe, an explanation), not for thinking.
 */
const STEPWISE_THINKING = /\b(?:think(?:ing)?|reason(?:ing)?|work(?:ing)?\s+(?:it|this|that|them|things)\s+out|work(?:ing)?\s+through|figur(?:e|ing)\s+(?:it|this|that)\s+out|solv(?:e|ing)|deriv(?:e|ing)|calculat(?:e|ing)|prov(?:e|ing))\b[^.?!\n]{0,40}?\bstep[- ]by[- ]step\b(?!\s+(?:\w+\s+){0,2}(?:instructions?|guides?|tutorials?|plans?|recipes?|explanations?|walk[- ]?throughs?|directions|how[- ]?to|manuals?|checklists?|lists?))/i;

export function askedToThink(text: string): boolean {
  const said = String(text ?? '');
  return ASKED_TO_THINK.test(said) || STEPWISE_THINKING.test(said);
}

export function decideReasoningLane(facts: ReasoningLaneFacts): ReasoningLaneDecision {
  if (facts.envThink === false) return { lane: 'fast', think: false, reason: 'env_override' };
  if (facts.envThink === true) return { lane: 'deep', think: undefined, reason: 'env_override' };
  if (askedToThink(facts.userText)) return { lane: 'deep', think: undefined, reason: 'asked' };
  if (facts.retriesUnfinishedAttempt && !facts.predecessorWasDeep) return { lane: 'deep', think: undefined, reason: 'retry_of_unfinished' };
  if (facts.previousTurnUnfinished && !facts.previousTurnWasDeep) return { lane: 'deep', think: undefined, reason: 'after_unfinished_turn' };
  return { lane: 'fast', think: false, reason: 'default' };
}

/** The event this module records on every local turn; read back to know whether an earlier attempt thought. */
export const REASONING_LANE_EVENT = 'reasoning_lane';

function hasEvent(db: CoreDatabase, attemptId: string, eventType: string): boolean {
  return Boolean(db.get("SELECT 1 FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = ? LIMIT 1", [attemptId, eventType]));
}

function wasDeep(db: CoreDatabase, attemptId: string): boolean {
  const row = db.get<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = ? ORDER BY sequence DESC LIMIT 1", [attemptId, REASONING_LANE_EVENT]);
  if (!row) return false;
  try { return (JSON.parse(row.metadata) as { lane?: unknown }).lane === 'deep'; } catch { return false; }
}

/** An attempt that ended without finishing: Core's own record (turn_unfinished), an escalation, or a failed status. */
function unfinished(db: CoreDatabase, attemptId: string, status: string | null | undefined): boolean {
  return status === 'failed' || hasEvent(db, attemptId, 'turn_unfinished') || hasEvent(db, attemptId, 'attempt_escalated');
}

/** Reads the facts from Core's own records. Any read error leaves the turn on the fast lane. */
export function reasoningLaneFacts(db: CoreDatabase, input: { attemptId: string; requestId: string; conversationId?: string | null; userText: string; envThink?: boolean }): ReasoningLaneFacts {
  const facts: ReasoningLaneFacts = {
    envThink: input.envThink, userText: input.userText,
    retriesUnfinishedAttempt: false, predecessorWasDeep: false, previousTurnUnfinished: false, previousTurnWasDeep: false,
  };
  try {
    const self = db.get<{ predecessorAttemptId: string | null }>('SELECT predecessorAttemptId FROM attempts WHERE id = ?', [input.attemptId]);
    const pred = self?.predecessorAttemptId
      ? db.get<{ id: string; status: string; requestId: string }>('SELECT id, status, requestId FROM attempts WHERE id = ?', [self.predecessorAttemptId])
      : undefined;
    if (pred && pred.requestId === input.requestId) {
      facts.retriesUnfinishedAttempt = unfinished(db, pred.id, pred.status);
      facts.predecessorWasDeep = wasDeep(db, pred.id);
    }
    if (input.conversationId) {
      const prev = db.get<{ id: string; status: string }>(
        'SELECT a.id AS id, a.status AS status FROM attempts a JOIN requests r ON r.id = a.requestId WHERE r.conversationId = ? AND a.requestId != ? ORDER BY a.createdAt DESC LIMIT 1',
        [input.conversationId, input.requestId],
      );
      if (prev) {
        facts.previousTurnUnfinished = unfinished(db, prev.id, prev.status);
        facts.previousTurnWasDeep = wasDeep(db, prev.id);
      }
    }
  } catch { /* fast lane */ }
  return facts;
}
