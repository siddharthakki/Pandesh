/**
 * Build 237 (audit F9/F10): no blind auto-replay after a restart.
 *
 * Work interrupted by a restart resumes on its own ONLY when all of these hold:
 *   - it has a valid checkpoint (where to continue from);
 *   - its authorization is still current (re-checked now, not remembered from before the restart);
 *   - its execution state is known: no call whose outcome is unknown, except a read;
 *   - what remains is read-only, DEMONSTRABLY: the step's kind is one whose code only reads, and every call already
 *     recorded for it is a read (verified from the ledger, not trusted from a label);
 *   - it has been resumed automatically fewer than MAX_AUTO_RESUMES times (the count is persisted, so restarts do not
 *     reset it), and the bounded backoff since the last automatic resume has passed.
 * Otherwise it is marked interrupted, completed work is kept, and the person is told now (an in-app notice) and decides.
 */
import type { CoreDatabase } from '../db/connection';

export const MAX_AUTO_RESUMES = 2;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 10 * 60_000;

export interface AutoResumeFacts {
  checkpointValid: boolean;
  authorized: boolean;
  /** Why authorization is missing, for the person. */
  authorizationDetail?: string;
  readOnlyKind: boolean;
  /** Tools recorded for this work that are not reads (empty = every recorded call was a read). */
  nonReadCalls: string[];
  /** Calls whose outcome is unknown and that are not reads. */
  unknownNonReads: number;
  autoResumes: number;
  lastAutoResumeAt: string | null;
}

export type AutoResumeDecision =
  | { action: 'resume' }
  | { action: 'wait'; until: string }
  | { action: 'interrupt'; reason: string };

export function backoffMs(autoResumes: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, autoResumes - 1));
}

export function decideAutoResume(facts: AutoResumeFacts, now: Date = new Date()): AutoResumeDecision {
  if (!facts.readOnlyKind) return { action: 'interrupt', reason: 'what remains can change something, so it is not repeated without you' };
  if (facts.nonReadCalls.length) return { action: 'interrupt', reason: `it had already used ${[...new Set(facts.nonReadCalls)].join(', ')}, which is not read-only` };
  if (facts.unknownNonReads > 0) return { action: 'interrupt', reason: 'an action it started may or may not have happened' };
  if (!facts.checkpointValid) return { action: 'interrupt', reason: 'there is no saved point to continue from' };
  if (!facts.authorized) return { action: 'interrupt', reason: facts.authorizationDetail ?? 'the access it needs is no longer allowed' };
  if (facts.autoResumes >= MAX_AUTO_RESUMES) return { action: 'interrupt', reason: `it was already continued automatically ${facts.autoResumes} times` };
  if (facts.lastAutoResumeAt && facts.autoResumes > 0) {
    const until = Date.parse(facts.lastAutoResumeAt) + backoffMs(facts.autoResumes);
    if (until > now.getTime()) return { action: 'wait', until: new Date(until).toISOString() };
  }
  return { action: 'resume' };
}

/** The tools recorded on these attempts: those that are not in `reads`, and unknown-outcome calls that are not reads. */
export function ledgerFacts(db: CoreDatabase, attemptIds: string[], reads: ReadonlySet<string>): { nonReadCalls: string[]; unknownNonReads: number } {
  if (!attemptIds.length) return { nonReadCalls: [], unknownNonReads: 0 };
  const rows = db.all<{ toolName: string; status: string }>(
    `SELECT toolName, status FROM tool_invocations WHERE attemptId IN (${attemptIds.map(() => '?').join(',')})`,
    attemptIds,
  );
  const nonRead = rows.filter((r) => !reads.has(r.toolName));
  return {
    nonReadCalls: nonRead.map((r) => r.toolName),
    unknownNonReads: nonRead.filter((r) => r.status === 'outcome_unknown' || r.status === 'pending').length,
  };
}
