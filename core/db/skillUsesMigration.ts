/**
 * Migration 60 (skill learning directive 2026-12-14): the outcome ledger for skills.
 *
 * One row per (skill, attempt): which skill was selected or read in a turn, and the turn's receipt state at the end of it.
 * The key makes recording idempotent (a replay writes nothing). Number 59 belongs to the model selection service; this
 * migration deliberately takes 60 so the two branches can merge in either order.
 */
export const MIGRATION_60_SKILL_USES = `
CREATE TABLE IF NOT EXISTS skill_uses (
  skillId TEXT NOT NULL,
  attemptId TEXT NOT NULL,
  outcome TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (skillId, attemptId)
);
CREATE INDEX IF NOT EXISTS idx_skill_uses_skill ON skill_uses(skillId, at);
`;
