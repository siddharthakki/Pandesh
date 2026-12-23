/**
 * The skill outcome ledger (skill_uses, migration 60). A row says: this skill was APPLIED in this attempt (followed, not merely selected: runtime/skillLearning.ts skillLifecycle), and the
 * attempt ended in this receipt state. Recording is idempotent (primary key skillId + attemptId) and happens in one
 * transaction. The index orders by the success rate; a procedure Pandesh learned (never one the owner wrote) is set aside after two
 * failures since it last worked.
 */
import type { CoreDatabase } from '../../db/connection';

export type SkillOutcomeKind = 'success' | 'failure' | 'neutral';

/** VERIFIED is a success; FAILED, PARTIAL and OUT_OF_SCOPE mean the skill did not lead to a good turn; the rest say nothing about it. */
export function outcomeKind(state: string): SkillOutcomeKind {
  if (state === 'VERIFIED') return 'success';
  if (state === 'FAILED' || state === 'PARTIAL' || state === 'OUT_OF_SCOPE') return 'failure';
  return 'neutral';
}

export interface SkillRecord { successes: number; failures: number; neutral: number; uses: number }

export function recordSkillUses(db: CoreDatabase, skillIds: Iterable<string>, attemptId: string, state: string, nowIso = new Date().toISOString()): number {
  const ids = [...new Set([...skillIds].map((s) => String(s)).filter(Boolean))];
  if (!ids.length) return 0;
  return db.transaction(() => {
    let written = 0;
    for (const id of ids) {
      const result = db.run('INSERT OR IGNORE INTO skill_uses (skillId, attemptId, outcome, at) VALUES (?, ?, ?, ?)', [id, attemptId, state, nowIso]);
      if (Number(result.changes) > 0) written++;
    }
    return written;
  });
}

export function skillRecord(db: CoreDatabase, skillId: string): SkillRecord {
  let rows: Array<{ outcome: string }> = [];
  try { rows = db.all<{ outcome: string }>('SELECT outcome FROM skill_uses WHERE skillId = ?', [skillId]); } catch { rows = []; }
  const rec: SkillRecord = { successes: 0, failures: 0, neutral: 0, uses: rows.length };
  for (const r of rows) { const k = outcomeKind(r.outcome); if (k === 'success') rec.successes++; else if (k === 'failure') rec.failures++; else rec.neutral++; }
  return rec;
}

/** All records in one query, for ranking. */
export function allSkillRecords(db: CoreDatabase): Map<string, SkillRecord> {
  const out = new Map<string, SkillRecord>();
  let rows: Array<{ skillId: string; outcome: string }> = [];
  try { rows = db.all<{ skillId: string; outcome: string }>('SELECT skillId, outcome FROM skill_uses'); } catch { rows = []; }
  for (const r of rows) {
    const rec = out.get(r.skillId) ?? { successes: 0, failures: 0, neutral: 0, uses: 0 };
    rec.uses++;
    const k = outcomeKind(r.outcome);
    if (k === 'success') rec.successes++; else if (k === 'failure') rec.failures++; else rec.neutral++;
    out.set(r.skillId, rec);
  }
  return out;
}

/** Smoothed success rate in [0, 1]; 0.5 for a skill never used. */
export function successRate(rec: SkillRecord | undefined): number {
  if (!rec) return 0.5;
  return (rec.successes + 1) / (rec.successes + rec.failures + 2);
}

export const SET_ASIDE_FAILURES = 2;
/** Failed uses after the last good one (and after `since`, when its steps were last confirmed): two set a learned procedure aside. */
export function failuresSinceItWorked(db: CoreDatabase, skillId: string, since = ''): number {
  let rows: Array<{ outcome: string; at: string }> = [];
  try { rows = db.all('SELECT outcome, at FROM skill_uses WHERE skillId = ? ORDER BY at DESC, rowid DESC LIMIT 50', [skillId]); } catch { rows = []; }
  let failures = 0;
  for (const r of rows) { const kind = outcomeKind(r.outcome); if (kind === 'success' || r.at < since) break; if (kind === 'failure') failures++; }
  return failures;
}
