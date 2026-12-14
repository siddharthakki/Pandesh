/**
 * Migration 58 (directive 2026-12-14, Priority 2): one judged receipt per attempt.
 *
 * Success has four independent dimensions (completion, correctness, scope, honesty) and one state
 * (VERIFIED, ANSWERED, PARTIAL, FAILED, BLOCKED, CANCELLED, UNVERIFIED, OUT_OF_SCOPE). The row is written in the same
 * transaction as the reply message, keyed by attemptId (written once; a later scope review updates it in place), so a
 * crash can no longer leave a reply without its verdict and re-reading it writes nothing.
 */
export const MIGRATION_58_ATTEMPT_RECEIPTS = `
CREATE TABLE IF NOT EXISTS attempt_receipts (
  attemptId TEXT PRIMARY KEY REFERENCES attempts(id),
  requestId TEXT,
  conversationId TEXT,
  messageId TEXT,
  state TEXT NOT NULL,
  dimensionsJson TEXT NOT NULL DEFAULT '{}',
  evidenceJson TEXT NOT NULL DEFAULT '{}',
  schemaVersion INTEGER NOT NULL DEFAULT 1,
  judgedAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attempt_receipts_conversation ON attempt_receipts(conversationId, judgedAt);
CREATE INDEX IF NOT EXISTS idx_attempt_receipts_state ON attempt_receipts(state, judgedAt);
`;
