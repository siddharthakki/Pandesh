/**
 * Which running turns are Academy practice, and what skill library each one sees. In memory only: practice dies with Core, and
 * nothing written by a turn can add an entry (only core/runtime/academyPracticeRunner.ts does).
 *
 * A practice turn teaches nothing by the ordinary path and leaves no row in the skill ledger: its result is judged from the
 * files afterwards, not from the turn's own receipt.
 */
/** Who asks in a practice turn, stored with its request: records of practice are told apart by it after the turn is over. */
export const PRACTICE_ACTOR = 'core:academy_practice';

export interface PracticeTurn {
  /** Folder of a draft offered in this turn only, as if it were active. Null = the library exactly as it is today. */
  candidateDir: string | null;
  /** The active skill the candidate would replace: not offered beside it. */
  supersedes: string | null;
  /** The one model this turn measures. What it could not do is the result: the turn is never handed to another model. */
  onlyModel: string;
}

const turns = new Map<string, PracticeTurn>();

export function beginPracticeTurn(attemptId: string, turn: PracticeTurn): () => void {
  turns.set(attemptId, turn);
  return () => { turns.delete(attemptId); };
}
export function practiceTurn(attemptId: string | null | undefined): PracticeTurn | null {
  return attemptId ? turns.get(attemptId) ?? null : null;
}
