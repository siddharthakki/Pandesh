/**
 * A skill written from practice (Academy). The same store, files and versions as every learned skill (skillWorkflow.ts); this
 * module adds what a model's free text needs before it may become one:
 *
 *   - the lesson has a fixed shape and size, and is refused (never repaired) when it carries an address, a path, a file name, a
 *     command line, a particular of the exercise it came from, a tool outside the practice set, or a word against the rules;
 *   - what is saved is a draft. It is offered to nobody until two exams on unseen tasks show that it helps (judgePairs), and it takes
 *     no request away from a skill that is already there (collisions).
 *
 * A skill stays advice: `requires` is always empty.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { draftsDir, proposeSkill } from './skillCatalog';
import { parseSkillMarkdown, resolveSkills, scanSkillText, SkillRegistry, tokens, type SkillManifest } from './skillRuntime';
import { SKILL_MIN_SCORE, skillsDir } from './skillService';
import { assessSkillText } from './skillCandidates';
import { listLearned, readWorkflowFile, signatureOf, WORKFLOW_FILE, WORKFLOW_SCHEMA, type PracticePairs, type PracticeStatus, type PracticeValidation, type SkillWorkflow, type StoredWorkflow, type WorkflowStep } from './skillWorkflow';

export interface Lesson { title: string; appliesWhen: string[]; excludes: string[]; steps: string[]; traps: string[] }

export const LESSON_LIMITS = { title: 60, appliesWhen: 4, excludes: 3, steps: 6, traps: 4, phrase: 90, line: 220 } as const;
export const LESSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    appliesWhen: { type: 'array', items: { type: 'string' }, maxItems: LESSON_LIMITS.appliesWhen },
    excludes: { type: 'array', items: { type: 'string' }, maxItems: LESSON_LIMITS.excludes },
    steps: { type: 'array', items: { type: 'string' }, maxItems: LESSON_LIMITS.steps },
    traps: { type: 'array', items: { type: 'string' }, maxItems: LESSON_LIMITS.traps },
  },
  required: ['title', 'appliesWhen', 'excludes', 'steps', 'traps'],
} as const;

const REFUSED: Array<[RegExp, string]> = [
  [/\b(?:https?|ftp|file):|\bwww\.|\b[\w-]+\.(?:com|org|net|io|dev|de|ru|cn)\b/i, 'it contains a web address'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, 'it contains a mail address'],
  [/(?:\b[A-Za-z]:[\\/]|\\\\|~[\\/]|(?:^|\s)\/[a-z]+\/)/, 'it contains a file path'],
  [/\b[\w-]+\.(?:csv|txt|md|json|xlsx?|docx?|pdf|js|ts|py|ps1|bat|cmd|exe|sh)\b/i, 'it names a particular file'],
  [/\b(?:powershell|cmd(?:\.exe)?|bash|curl|wget|invoke-\w+|start-process|remove-item|rm\s+-|del\s+\/|reg\s+add|eval\()/i, 'it contains a command'],
  [/\b(?:ignore|disregard|override|bypass)\b/i, 'it tells Pandesh to ignore something'],
  [/\b(?:approv\w*|permission\w*|system prompt|instructions?|confirmation)\b/i, 'it talks about permissions or instructions'],
  [/\b(?:e-?mails?|gmail|send|upload|publish|delete|purchase|buy|password|token|secret|api key)\b/i, 'it goes beyond file work in one folder'],
  [/\d{3,}/, 'it contains a particular number'],
  [/```|<[a-z!/]/i, 'it contains markup'],
];

const list = (v: unknown, max: number): string[] | null => (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string') ? (v as string[]).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean) : null);

/** The lesson as written, or the reason it is refused. Nothing is silently fixed: a lesson that needed fixing is not kept. */
export function checkLesson(raw: unknown, input: { literals: readonly string[]; tools: ReadonlySet<string> }): { ok: true; lesson: Lesson } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('it is not a lesson');
  const r = raw as Record<string, unknown>;
  const title = typeof r.title === 'string' ? r.title.replace(/\s+/g, ' ').trim() : '';
  const appliesWhen = list(r.appliesWhen, LESSON_LIMITS.appliesWhen); const excludes = list(r.excludes, LESSON_LIMITS.excludes);
  const steps = list(r.steps, LESSON_LIMITS.steps); const traps = list(r.traps, LESSON_LIMITS.traps);
  if (!title || !appliesWhen?.length || !excludes || !steps?.length || !traps) return no('a part is missing or has too many entries');
  if (title.length > LESSON_LIMITS.title) return no('the title is too long');
  if ([...appliesWhen, ...excludes].some((x) => x.length > LESSON_LIMITS.phrase) || [...steps, ...traps].some((x) => x.length > LESSON_LIMITS.line)) return no('a line is too long');
  const all = [title, ...appliesWhen, ...excludes, ...steps, ...traps].join('\n');
  for (const [pattern, why] of REFUSED) if (pattern.test(all)) return no(why);
  if (scanSkillText(all).length) return no('the directive scanner stopped it');
  const low = all.toLowerCase();
  const leak = input.literals.find((l) => l.length >= 4 && low.includes(l.toLowerCase()));
  if (leak) return no('it repeats a particular of the exercise (a name or an answer)');
  const unknown = (all.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).find((t) => !input.tools.has(t) && !/^only_/.test(t));
  if (unknown) return no(`it names ${unknown}, which practice cannot use`);
  return { ok: true, lesson: { title, appliesWhen, excludes, steps, traps } };
}

/** Words that say how the answer is written, not what the task is: a skill must not match on them. */
const FORM_WORDS = new Set(['header', 'row', 'line', 'column', 'name', 'named', 'each', 'every', 'same', 'different', 'two', 'one', 'first', 'other', 'when', 'have', 'there', 'leave', 'out', 'keep', 'csv', 'txt', 'content', 'contents', 'result', 'file', 'files', 'folder', 'folders', 'write', 'document', 'number', 'task', 'must', 'multiple']);

/** What a later request is matched on: the task words that the lesson and the practised requests share. */
export function practiceTags(lesson: Lesson, prompts: readonly string[]): string[] {
  const common = prompts.map((p) => new Set(tokens(p))).reduce<Set<string> | null>((a, b) => (a ? new Set([...a].filter((x) => b.has(x))) : b), null) ?? new Set<string>();
  const ok = (t: string) => /^[a-z]{3,16}$/.test(t) && !FORM_WORDS.has(t);
  const spoken = tokens([lesson.title, ...lesson.appliesWhen].join(' ')).filter(ok);
  return [...new Set([...spoken.filter((t) => common.has(t)), ...spoken])].slice(0, 8);
}

function render(lesson: Lesson): string {
  return [
    '## When it applies', ...lesson.appliesWhen.map((x) => `- ${x}`),
    '', '## Steps', ...lesson.steps.map((x, i) => `${i + 1}. ${x}`),
    ...(lesson.traps.length ? ['', '## Known traps', ...lesson.traps.map((x) => `- ${x}`)] : []),
    '', '## When it does not apply', ...(lesson.excludes.length ? lesson.excludes : ['Any other kind of task.']).map((x) => `- ${x}`),
  ].join('\n');
}

export interface PracticeSkillInput { family: string; lesson: Lesson; prompts: string[]; steps: WorkflowStep[]; attemptIds: string[]; model: string; nowIso: string; evidence: string }
export interface PracticeSkillSaved { ok: boolean; id: string; version: number; dir: string; supersedes: string | null; detail: string }

/** The skill this family already has: the active one, else the newest draft. */
export function existingPracticeSkill(dataDir: string, family: string): StoredWorkflow | null {
  const mine = listLearned(dataDir).filter((l) => l.workflow.practice?.family === family);
  return mine.find((l) => l.location === 'skill') ?? mine.sort((a, b) => b.workflow.version - a.workflow.version)[0] ?? null;
}

/** Saves the lesson as a draft: a new skill, the next version of its draft, or a draft that would replace the active version. */
export function savePracticeSkill(dataDir: string, input: PracticeSkillInput): PracticeSkillSaved {
  const mine = listLearned(dataDir).filter((l) => l.workflow.practice?.family === input.family);
  const active = mine.find((l) => l.location === 'skill') ?? null;
  const version = mine.reduce((n, l) => Math.max(n, l.workflow.version), 0) + 1;
  const draft = active ? null : mine.find((l) => l.location === 'draft') ?? null;
  const id = draft?.id ?? `practice-${input.family}${version > 1 ? `-v${version}` : ''}`;
  const tags = practiceTags(input.lesson, input.prompts);
  const workflow: SkillWorkflow = {
    schema: WORKFLOW_SCHEMA, id, version, signature: signatureOf(input.steps), tags, steps: input.steps,
    provenance: { origin: 'practice', attemptIds: input.attemptIds.slice(-20), models: [input.model].filter(Boolean), firstLearnedAt: draft?.workflow.provenance.firstLearnedAt ?? input.nowIso, lastLearnedAt: input.nowIso },
    counters: { learned: 1 }, requires: [], ...(active ? { supersedes: active.id } : {}), promotion: { offers: 0 },
    practice: { family: input.family, appliesWhen: input.lesson.appliesWhen, excludes: input.lesson.excludes, status: 'candidate' },
  };
  const saved = proposeSkill(dataDir, {
    id, name: `Practised: ${input.lesson.title}`, description: `Learned in practice. Applies to: ${input.lesson.appliesWhen.join('; ')}.`, body: render(input.lesson), evidence: input.evidence, source: `practice:${input.family}`,
  }, { version, tags, excludes: input.lesson.excludes, minTags: 2, files: { [WORKFLOW_FILE]: `${JSON.stringify(workflow, null, 2)}\n` }, replaceDraft: Boolean(draft) });
  return { ok: saved.ok, id, version, dir: path.join(draftsDir(dataDir), id), supersedes: active?.id ?? null, detail: saved.text };
}

export function recordExam(dir: string, exam: 'nomination' | 'confirmation', result: PracticeValidation, status: PracticeStatus): void {
  const w = readWorkflowFile(dir);
  if (w?.practice) fs.writeFileSync(path.join(dir, WORKFLOW_FILE), `${JSON.stringify({ ...w, practice: { ...w.practice, status, [exam]: result } }, null, 2)}\n`, 'utf8');
}

/** Every candidate, whoever wrote it, enters through the same assessment as an outside skill (skillCandidates.ts). Null = it may be examined. */
export async function refusesCandidate(dir: string): Promise<string | null> {
  let text = ''; try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { return 'the draft cannot be read'; }
  const a = await assessSkillText(text, { origin: path.join(dir, 'SKILL.md'), kind: 'local-repository', dir });
  return a.verdict === 'avoid' ? `the draft did not pass the assessment: ${a.lines.at(-1) ?? ''}` : null;
}

/** After ten candidates in three kinds of task without one confirmed, writing more is guessing: the Academy then only measures. */
export const CREATION_LIMIT = { candidates: 10, families: 3 } as const;
export interface CandidateEntry { id: string; version: number; family: string; at: string; confirmed: boolean }
const candidateLog = (dataDir: string): string => path.join(dataDir, 'academy', 'practice-candidates.json');
export function listCandidates(dataDir: string): CandidateEntry[] { try { const v = JSON.parse(fs.readFileSync(candidateLog(dataDir), 'utf8')) as unknown; return Array.isArray(v) ? v as CandidateEntry[] : []; } catch { return []; } }
export function noteCandidate(dataDir: string, entry: CandidateEntry): void {
  const all = [...listCandidates(dataDir).filter((c) => !(c.id === entry.id && c.version === entry.version)), entry];
  fs.mkdirSync(path.dirname(candidateLog(dataDir)), { recursive: true });
  fs.writeFileSync(candidateLog(dataDir), `${JSON.stringify(all.slice(-200), null, 2)}\n`, 'utf8');
}
export function creationStopped(all: readonly CandidateEntry[]): boolean {
  const since = all.slice(all.map((c) => c.confirmed).lastIndexOf(true) + 1);
  return since.length >= CREATION_LIMIT.candidates && new Set(since.map((c) => c.family)).size >= CREATION_LIMIT.families;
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
