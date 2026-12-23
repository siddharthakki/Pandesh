/**
 * Which model works in a mission. One the person picked stays the only one, on every route that can change the model: the mission runner's
 * own recovery, the chat's hand-over to a stronger model, the reroute of an Auto choice and an engine that does not load. And the report
 * says which model did which job, so that a hand-over is never unseen.
 *
 * Live 2026-12-22: Gemma was picked, the runner kept it, and the chat's hand-over inside the step loaded a 27B model.
 */
import { getAttemptContext } from '../domain/attemptContext';
import type { CoreDatabase } from '../db/connection';
import type { Mission, MissionStep } from '../domain/missions';

/** The mission this attempt works for: a step's own attempt, a later try of it, or a specialist that one of these called. */
export function missionLeadOf(db: CoreDatabase, attemptId: string): string | null {
  let id: string | null = attemptId;
  for (let depth = 0; id && depth < 6; depth += 1) {
    const lead: { lead: string } | undefined = db.get('SELECT m.parentAttemptId AS lead FROM attempts t JOIN attempts c ON c.requestId = t.requestId JOIN mission_steps s ON s.childAttemptId = c.id JOIN missions m ON m.id = s.missionId WHERE t.id = ? LIMIT 1', [id]);
    if (lead) return lead.lead;
    id = db.get<{ p: string | null }>('SELECT parentAttemptId AS p FROM attempts WHERE id = ?', [id])?.p ?? null;
  }
  return null;
}

/** The person picked the model of the turn that started the mission. */
export function leadModelPicked(db: CoreDatabase, leadAttemptId: string): boolean {
  try { return Boolean(getAttemptContext(db, leadAttemptId).modelSelection?.userOverrode); } catch { return false; }
}

/** This attempt belongs to a mission whose model the person picked: no other model may take it over. */
export function modelIsFixedByMission(db: CoreDatabase, attemptId: string): boolean {
  const lead = missionLeadOf(db, attemptId);
  return lead !== null && leadModelPicked(db, lead);
}

/** The models that worked on a step, in order: every try, and every attempt a hand-over made of it. */
export function modelsOfStep(db: CoreDatabase, step: Pick<MissionStep, 'childAttemptId'>): string[] {
  if (!step.childAttemptId) return [];
  try {
    const rows = db.all<{ m: string | null }>(
      `WITH RECURSIVE c(id) AS (SELECT ? UNION SELECT a.predecessorAttemptId FROM attempts a JOIN c ON a.id = c.id WHERE a.predecessorAttemptId IS NOT NULL
         UNION SELECT b.id FROM attempts b JOIN attempts a ON b.requestId = a.requestId JOIN c ON a.id = c.id)
       SELECT COALESCE(i.actualModel, i.requestedModel) AS m FROM model_invocations i WHERE i.attemptId IN (SELECT id FROM c) ORDER BY i.rowid`, [step.childAttemptId]);
    return [...new Set(rows.map((r) => r.m).filter((m): m is string => Boolean(m)))];
  } catch { return []; }
}

/** One line for the report: "Model: X for every job.", or which model did which job. Null when no model ran. */
export function modelsLine(db: CoreDatabase, m: Pick<Mission, 'steps' | 'list'>): string | null {
  const word = m.list ? 'job' : 'step';
  const by = new Map<string, number[]>();
  for (const s of m.steps) { const used = modelsOfStep(db, s); if (used.length) by.set(used.join(', then '), [...(by.get(used.join(', then ')) ?? []), s.idx + 1]); }
  if (!by.size) return null;
  if (by.size === 1 && !m.steps.some((s) => modelsOfStep(db, s).length > 1)) return `Model: ${[...by.keys()][0]}, for every ${word} that ran.`;
  return `Models: ${[...by].map(([model, nrs]) => `${word}${nrs.length > 1 ? 's' : ''} ${nrs.join(', ')}: ${model}${model.includes(', then ') ? ' (handed over)' : ''}`).join('; ')}.`;
}
