/**
 * Migration 59: the model selection service's state (core/runtime/modelSelection.ts). One authoritative place for
 * "which model answers": a default row, one row per conversation, one per task, and a history of what each was before
 * (the previous-model stack that "switch back" pops).
 *
 * - (scope, scopeId) is the key; the default row has scopeId ''. Writing the same ref again changes nothing.
 * - The history only grows when a row changes to a different ref, so repeating a command writes nothing.
 * - model_selection_meta holds one-time facts, e.g. that the host's selected-model.json was imported as the default.
 */
export const MIGRATION_59_MODEL_SELECTION = `
CREATE TABLE IF NOT EXISTS model_selection (
  scope TEXT NOT NULL CHECK (scope IN ('default','conversation','task')),
  scopeId TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL,
  source TEXT NOT NULL,
  restoreAfterTask INTEGER NOT NULL DEFAULT 0,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (scope, scopeId)
);
CREATE TABLE IF NOT EXISTS model_selection_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  scopeId TEXT NOT NULL DEFAULT '',
  ref TEXT NOT NULL,
  replacedBy TEXT NOT NULL,
  source TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_selection_history_scope ON model_selection_history(scope, scopeId, seq);
CREATE TABLE IF NOT EXISTS model_selection_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;
