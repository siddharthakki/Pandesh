/**
 * The exam of a draft skill (Academy): does it help on tasks it was not written from? Each unseen task is done twice, without and with
 * the draft. Whoever wrote the draft, it passes the same assessment as an outside skill first, and it may take no request away from a
 * skill that is already there.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseSkillMarkdown, resolveSkills, SkillRegistry, type SkillManifest } from './skillRuntime';
import { SKILL_MIN_SCORE, skillsDir } from './skillService';
import { assessSkillText } from './skillCandidates';
import { readWorkflowFile, WORKFLOW_FILE, type PracticePairs, type PracticeStatus, type PracticeValidation } from './skillWorkflow';

export function recordExam(dir: string, family: string, exam: 'nomination' | 'confirmation', result: PracticeValidation, status: PracticeStatus): void {
  const w = readWorkflowFile(dir);
  if (w) fs.writeFileSync(path.join(dir, WORKFLOW_FILE), `${JSON.stringify({ ...w, practice: { ...w.practice, family, status, [exam]: result } }, null, 2)}\n`, 'utf8');
}

/** Every candidate, whoever wrote it, enters through the same assessment as an outside skill (skillCandidates.ts). Null = it may be examined. */
export async function refusesCandidate(dir: string): Promise<string | null> {
  let text = ''; try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { return 'the draft cannot be read'; }
  const a = await assessSkillText(text, { origin: path.join(dir, 'SKILL.md'), kind: 'local-repository', dir });
  return a.verdict === 'avoid' ? `the draft did not pass the assessment: ${a.lines.at(-1) ?? ''}` : null;
}

/** Exact one-sided sign test: how likely at least this many wins are among the decided pairs if the skill changes nothing and the pairs are independent. */
export function countPairs(pairs: ReadonlyArray<{ without: boolean; with: boolean }>): PracticePairs {
  const wins = pairs.filter((p) => p.with && !p.without).length; const losses = pairs.filter((p) => p.without && !p.with).length;
  const n = wins + losses; let term = 1; let sum = 0; // term = C(n, k)
  for (let k = 0; k <= n; k++) { if (k >= wins) sum += term; term = (term * (n - k)) / (k + 1); }
  return { wins, losses, ties: pairs.length - n, signTestP: Math.round((sum / 2 ** n) * 1e4) / 1e4 };
}

/** One exam: ten pairs, four more passes with the skill than without. Passing the first nominates, passing a second on fresh draws promotes. */
export const PROMOTION_PAIRS = 10;
export const PROMOTION_MARGIN = 4;
export const SCREEN_PAIRS = 5;

/** 'more' = keep running; the decision needs every pair, except when it can no longer be reached or the first five show nothing. */
export function judgePairs(pairs: ReadonlyArray<{ without: boolean; with: boolean }>): { decision: 'pass' | 'reject' | 'more'; margin: number; reason: string } {
  const n = pairs.length; const w = pairs.filter((p) => p.with).length; const o = pairs.filter((p) => p.without).length; const margin = w - o;
  const said = `${w} of ${n} with the skill, ${o} of ${n} without`;
  if (n >= PROMOTION_PAIRS) return margin >= PROMOTION_MARGIN ? { decision: 'pass', margin, reason: said } : { decision: 'reject', margin, reason: `${said}: not ${PROMOTION_MARGIN} more` };
  if (n >= SCREEN_PAIRS && margin <= 0) return { decision: 'reject', margin, reason: `${said}: no gain in the first ${n}` };
  if (margin + (PROMOTION_PAIRS - n) < PROMOTION_MARGIN) return { decision: 'reject', margin, reason: `${said}: ${PROMOTION_MARGIN} more can no longer be reached` };
  return { decision: 'more', margin, reason: said };
}

async function load(dir: string): Promise<SkillManifest | null> {
  try {
    const parsed = await parseSkillMarkdown(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), { source: 'user', origin: path.join(dir, 'SKILL.md'), trust: 'user' });
    return parsed.ok ? parsed.skill : null;
  } catch { return null; }
}

/**
 * Whether the candidate would be offered where it should and nowhere it should not. `own` are requests of its family; `others`
 * are requests other skills or tasks answer today. A turn in which the candidate is not offered is the same turn as before, so
 * no earlier task can get worse through it.
 */
export async function collisions(dataDir: string, candidateDir: string, own: readonly string[], others: readonly string[]): Promise<string[]> {
  const candidate = await load(candidateDir);
  if (!candidate) return ['the draft cannot be read'];
  const w = readWorkflowFile(candidateDir);
  const registry = new SkillRegistry();
  const learnedTriggers: string[] = [];
  let dirs: string[] = []; try { dirs = fs.readdirSync(skillsDir(dataDir)); } catch { /* none yet */ }
  for (const name of dirs) {
    if (name === w?.supersedes) continue;
    const dir = path.join(skillsDir(dataDir), name);
    const s = await load(dir); if (s) registry.add(s);
    const tags = readWorkflowFile(dir)?.tags; if (tags?.length) learnedTriggers.push(tags.join(' '));
  }
  registry.add(candidate);
  const picks = (q: string) => resolveSkills(registry, { intent: q, grantedCapabilities: new Set<string>(), workspaceOpen: true, minScore: SKILL_MIN_SCORE, maxSkills: 2, budgetTokens: 900 }).selected.some((s) => s.id === candidate.id);
  const problems: string[] = [];
  const missed = own.filter((q) => !picks(q)).length; const taken = [...others, ...learnedTriggers].filter(picks).length;
  if (missed) problems.push(`it is not offered for ${missed} of its own ${own.length} tasks`);
  if (taken) problems.push(`it is also offered for ${taken} request(s) of other tasks`);
  return problems;
}
