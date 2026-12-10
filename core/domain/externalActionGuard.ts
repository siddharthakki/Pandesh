/**
 * Duplicate protection for external actions (sending mail, creating calendar events): the same action with the same
 * arguments is not repeated just because a retry, a restart, a recovery rung or a second request asked again.
 *
 * It reuses the mutation ledger (mutationLedger.ts) instead of a new store: a completed action is recorded as an applied
 * row whose path is `connector:<id>` and whose result identity is a hash of the canonical arguments. The ledger's
 * existing rule applies: an action that is recorded as applied is never replayed on a guess. Consent, approval and
 * idempotency stay exactly where they were (dispatchConnectorAction, dispatchCapability); this only adds "already done".
 *
 * Window: 24 hours. A person who really wants it again says so ("again", "another", "once more", "resend"), and that
 * request goes through the normal approval like any other.
 */
import * as crypto from 'node:crypto';
import type { CoreDatabase } from '../db/connection';
import { markMutationApplied, mutationFingerprint, recordMutationIntent } from './mutationLedger';

export const EXTERNAL_ACTION_WINDOW_MS = 24 * 60 * 60 * 1000;
const EXTERNAL_BASELINE = 'external';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function externalActionFingerprint(connectorId: string, toolName: string, args: Record<string, unknown>): string {
  const resultSha256 = crypto.createHash('sha256').update(canonical(args), 'utf8').digest('hex');
  return mutationFingerprint({ toolName, path: `connector:${connectorId}`, baselineSha256: EXTERNAL_BASELINE, resultSha256 });
}

/** True when the person's own words ask for the action to be done again. */
export function asksForRepeat(requestText: string | undefined): boolean {
  return /\b(?:again|another|once more|one more|twice|re-?send|re-?do|duplicate|a second)\b/i.test(requestText ?? '');
}

/** When (and by which attempt) this exact action was already completed inside the window, or null. */
export function externalActionDone(db: CoreDatabase, fingerprint: string, now = Date.now()): { at: string; attemptId: string } | null {
  const row = db.all<{ completedAt: string | null; attemptId: string }>(
    "SELECT completedAt, attemptId FROM mutation_ledger WHERE fingerprint = ? AND status = 'applied'", [fingerprint])[0];
  if (!row?.completedAt) return null;
  return now - Date.parse(row.completedAt) <= EXTERNAL_ACTION_WINDOW_MS ? { at: row.completedAt, attemptId: row.attemptId } : null;
}

export function recordExternalActionDone(db: CoreDatabase, input: { attemptId: string; connectorId: string; toolName: string; arguments: Record<string, unknown>; at?: string }): void {
  const resultSha256 = crypto.createHash('sha256').update(canonical(input.arguments), 'utf8').digest('hex');
  const row = recordMutationIntent(db, { attemptId: input.attemptId, toolName: input.toolName, path: `connector:${input.connectorId}`, baselineSha256: EXTERNAL_BASELINE, resultSha256, ...(input.at ? { at: input.at } : {}) });
  markMutationApplied(db, row.fingerprint, input.at);
}
