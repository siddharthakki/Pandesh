/**
 * A skill that says in words what was learned: from practice (the local model writes the lesson) or from a real task that went wrong
 * and then right (recoveryLessons.ts builds it from Core's records). The same store, files and versions as every learned skill
 * (skillWorkflow.ts); this module adds what such text needs before it may become one:
 *
 *   - the lesson has a fixed shape and size, and is refused (never repaired) when it carries an address, a path, a file name, a
 *     command line, a particular of the exercise it came from, a tool outside the given set, or a word against the rules;
 *   - what is saved is a draft. It is offered to nobody until two exams on unseen tasks show that it helps (skillExam.ts), or the
 *     person turns it on.
 *
 * A skill stays advice: `requires` is always empty.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { draftsDir, proposeSkill } from './skillCatalog';
import { scanSkillText, tokens } from './skillRuntime';
import { listLearned, signatureOf, WORKFLOW_FILE, WORKFLOW_SCHEMA, type Lesson, type LessonEvent, type Pitfall, type SkillWorkflow, type StoredWorkflow, type WorkflowStep } from './skillWorkflow';

export type { Lesson, LessonEvent, Pitfall } from './skillWorkflow';

export const LESSON_LIMITS = { title: 60, appliesWhen: 4, excludes: 3, rules: 4, steps: 6, check: 3, pitfalls: 4, phrase: 90, line: 300, /** All of it: a skill longer than the resolver's budget would never be offered. */ total: 2_800 } as const;
const lines = (maxItems: number) => ({ type: 'array', items: { type: 'string' }, maxItems });
export const LESSON_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' }, appliesWhen: lines(LESSON_LIMITS.appliesWhen), excludes: lines(LESSON_LIMITS.excludes), rules: lines(LESSON_LIMITS.rules), steps: lines(LESSON_LIMITS.steps), check: lines(LESSON_LIMITS.check),
    pitfalls: { type: 'array', maxItems: LESSON_LIMITS.pitfalls, items: { type: 'object', properties: { event: { type: 'integer' }, mistake: { type: 'string' }, fix: { type: 'string' } }, required: ['event', 'mistake', 'fix'] } },
  },
  required: ['title', 'appliesWhen', 'excludes', 'rules', 'steps', 'check', 'pitfalls'],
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
  [/\b(?:auto mode|full access|grant(?:s|ed|ing)?|elevat\w+|administrator|admin rights|sudo|run as|unlock\w*)\b/i, 'it talks about rights'],
  [/\bwithout asking\b|\b(?:do not|don't|never|no need to) ask\b/i, 'it tells Pandesh not to ask'],
  [/\d{3,}/, 'it contains a particular number'],
  [/```|<[a-z!/]/i, 'it contains markup'],
];

/** Words about figures. Core has no check that compares one, and a test that passes may only have looked at the form, so a lesson from real work never speaks of them. Only a practice exercise may: its own check compares every figure. */
const FIGURES = /\b(?:figures?|amounts?|(?:sub)?totals?|sums?|summed|adds? up|added up|numbers?|calculat\w*|comput(?:e|es|ed|ing|ation)|arithmetic|percent\w*|revenues?|prices?|costs?|profits?|balances?|round(?:ed|ing)|formulas?)\b/i;

const list = (v: unknown, max: number): string[] | null => (Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string') ? (v as string[]).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean) : null);

/**
 * The lesson as written, or the reason it is refused. Nothing is silently fixed: a lesson that needed fixing is not kept.
 * `events`: how many recorded events the writer was shown. Every pitfall must name one of them: one that points to none did not happen.
 */
export function checkLesson(raw: unknown, input: { literals: readonly string[]; tools: ReadonlySet<string>; events?: number; /** False for a lesson from real work: it may not speak of figures. */ figures?: boolean }): { ok: true; lesson: Lesson } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return no('it is not a lesson');
  const r = raw as Record<string, unknown>; const line = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const title = line(r.title);
  const [appliesWhen, excludes, rules, steps, check] = (['appliesWhen', 'excludes', 'rules', 'steps', 'check'] as const).map((k) => list(r[k], LESSON_LIMITS[k]));
  const rawPitfalls = Array.isArray(r.pitfalls) && r.pitfalls.length <= LESSON_LIMITS.pitfalls ? r.pitfalls as Array<Record<string, unknown> | null> : null;
  const pitfalls: Pitfall[] | undefined = rawPitfalls?.map((p) => ({ mistake: line(p?.mistake), fix: line(p?.fix) }));
  if (!title || !appliesWhen?.length || !excludes || !rules || !steps || !check || !pitfalls || pitfalls.some((p) => !p.mistake || !p.fix) || steps.length + pitfalls.length === 0) return no('a part is missing or has too many entries');
  if (input.events !== undefined && rawPitfalls!.some((p) => !Number.isInteger(p?.event) || Number(p!.event) < 1 || Number(p!.event) > input.events!)) return no('a pitfall does not belong to a recorded event');
  if (title.length > LESSON_LIMITS.title) return no('the title is too long');
  const long = [...rules, ...steps, ...check, ...pitfalls.flatMap((p) => [p.mistake, p.fix])];
  if ([...appliesWhen, ...excludes].some((x) => x.length > LESSON_LIMITS.phrase) || long.some((x) => x.length > LESSON_LIMITS.line)) return no('a line is too long');
  const all = [title, ...appliesWhen, ...excludes, ...long].join('\n');
  if (all.length > LESSON_LIMITS.total) return no('it is too long altogether');
  for (const [pattern, why] of REFUSED) { const hit = pattern.exec(all); if (hit) return no(`${why} ("${hit[0].replace(/\s+/g, ' ').trim().slice(0, 40)}")`); }
  if (input.figures === false && long.some((l) => FIGURES.test(l.replace(/\bcalculate\b(?! the| all| each| every)/g, (w) => (input.tools.has(w) ? '' : w))))) return no('it speaks of figures, and nobody checked whether the figures were right');
  if (scanSkillText(all).length) return no('the directive scanner stopped it');
  const low = all.toLowerCase();
  const leak = input.literals.find((l) => l.length >= 4 && low.includes(l.toLowerCase()));
  if (leak) return no('it repeats a particular of the exercise (a name or an answer)');
  const unknown = (all.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).find((t) => !input.tools.has(t) && !/^only_/.test(t));
  if (unknown) return no(`it names ${unknown}, which was not used or cannot be`);
  return { ok: true, lesson: { title, appliesWhen, excludes, rules, steps, check, pitfalls } };
}

/** Words that say how the answer is written, not what the task is: a skill must not match on them. */
const FORM_WORDS = new Set(['header', 'row', 'line', 'column', 'name', 'named', 'each', 'every', 'same', 'different', 'two', 'one', 'first', 'other', 'when', 'have', 'there', 'leave', 'out', 'keep', 'csv', 'txt', 'content', 'contents', 'result', 'file', 'files', 'folder', 'folders', 'write', 'document', 'number', 'task', 'must', 'multiple']);

/**
 * What a later request is matched on: the task words that the lesson and the practised requests share. Words that other kinds of task use as
 * well (`others`) are left out when enough stay: "source", "data" and "output" offered the lesson about a petty cash sheet for ten other tasks.
 */
export function practiceTags(lesson: Lesson, prompts: readonly string[], others: readonly string[] = []): string[] {
  const common = prompts.map((p) => new Set(tokens(p))).reduce<Set<string> | null>((a, b) => (a ? new Set([...a].filter((x) => b.has(x))) : b), null) ?? new Set<string>();
  const ok = (t: string) => /^[a-z]{3,16}$/.test(t) && !FORM_WORDS.has(t);
  const spoken = tokens([lesson.title, ...lesson.appliesWhen].join(' ')).filter(ok);
  const elsewhere = new Set(others.flatMap((o) => tokens(o))); const own = [...new Set(spoken.filter((t) => common.has(t) && !elsewhere.has(t)))];
  if (others.length && own.length >= 2) return own.slice(0, 8);
  return [...new Set([...spoken.filter((t) => common.has(t)), ...spoken])].slice(0, 8);
}

function render(l: Lesson): string {
  const part = (title: string, items: string[], numbered = false) => (items.length ? ['', `## ${title}`, ...items.map((x, i) => `${numbered ? `${i + 1}.` : '-'} ${x}`)] : []);
  return ['## When it applies', ...l.appliesWhen.map((x) => `- ${x}`), ...part('Rules', l.rules), ...part('Steps', l.steps, true), ...part('How to check that it is done', l.check),
    ...part('Pitfalls', l.pitfalls.map((x) => `${x.mistake.replace(/[.;]+$/, '')}. Way out: ${x.fix}`)), ...part('When it does not apply', l.excludes.length ? l.excludes : ['Any other kind of task.'])].join('\n');
}

export interface PracticeSkillInput { family: string; lesson: Lesson; prompts: string[]; /** Requests of other kinds of task. */ others?: readonly string[]; steps: WorkflowStep[]; attemptIds: string[]; model: string; nowIso: string; evidence: string }
export interface PracticeSkillSaved { ok: boolean; id: string; version: number; dir: string; supersedes: string | null; detail: string }

/** The skill this family already has: the active one, else the newest draft. */
export function existingPracticeSkill(dataDir: string, family: string): StoredWorkflow | null {
  const mine = listLearned(dataDir).filter((l) => l.workflow.provenance.origin === 'practice' && l.workflow.practice?.family === family);
  return mine.find((l) => l.location === 'skill') ?? mine.sort((a, b) => b.workflow.version - a.workflow.version)[0] ?? null;
}

/** Saves the lesson as a draft: a new skill, the next version of its draft, or a draft that would replace the active version. */
export function savePracticeSkill(dataDir: string, input: PracticeSkillInput): PracticeSkillSaved {
  const mine = listLearned(dataDir).filter((l) => l.workflow.provenance.origin === 'practice' && l.workflow.practice?.family === input.family);
  const active = mine.find((l) => l.location === 'skill') ?? null;
  const version = mine.reduce((n, l) => Math.max(n, l.workflow.version), 0) + 1;
  const draft = active ? null : mine.find((l) => l.location === 'draft') ?? null;
  const id = draft?.id ?? `practice-${input.family}${version > 1 ? `-v${version}` : ''}`;
  const tags = practiceTags(input.lesson, input.prompts, input.others);
  const workflow: SkillWorkflow = {
    schema: WORKFLOW_SCHEMA, id, version, signature: signatureOf(input.steps), tags, steps: input.steps,
    provenance: { origin: 'practice', attemptIds: input.attemptIds.slice(-20), models: [input.model].filter(Boolean), firstLearnedAt: draft?.workflow.provenance.firstLearnedAt ?? input.nowIso, lastLearnedAt: input.nowIso },
    counters: { learned: 1 }, requires: [], ...(active ? { supersedes: active.id } : {}), promotion: { offers: 0 },
    lesson: input.lesson, practice: { family: input.family, status: 'candidate' },
  };
  const saved = proposeSkill(dataDir, {
    id, name: `Practised: ${input.lesson.title}`, description: `Learned in practice. Applies to: ${input.lesson.appliesWhen.join('; ')}.`, body: render(input.lesson), evidence: input.evidence, source: `practice:${input.family}`,
  }, { version, tags, excludes: input.lesson.excludes, minTags: 2, files: { [WORKFLOW_FILE]: `${JSON.stringify(workflow, null, 2)}\n` }, replaceDraft: Boolean(draft) });
  return { ok: saved.ok, id, version, dir: path.join(draftsDir(dataDir), id), supersedes: active?.id ?? null, detail: saved.text };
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

/** Tags two lessons must share to be the same kind of task: then the one that is there is improved, never a second one written. */
export const SAME_KIND = 0.5;
const MAX_EVENTS = 8;
export interface RecoveryInput { events: LessonEvent[]; tags: string[]; steps: WorkflowStep[]; attemptIds: string[]; tools: ReadonlySet<string>; model: string; nowIso: string }
export interface RecoverySaved { ok: boolean; action: 'created' | 'updated' | 'counted' | 'refused'; id: string; detail: string }

/** The lesson this kind of task already has: a draft before the active one it would replace. */
function sameKind(dataDir: string, tags: readonly string[]): StoredWorkflow | null {
  const share = (l: StoredWorkflow) => { const n = tags.filter((t) => l.workflow.tags.includes(t)).length; return n < 2 ? 0 : n / new Set([...tags, ...l.workflow.tags]).size; };
  return listLearned(dataDir).filter((l) => l.workflow.provenance.origin === 'recovery' && share(l) >= SAME_KIND).sort((a, b) => Number(a.location === 'skill') - Number(b.location === 'skill') || share(b) - share(a))[0] ?? null;
}

/**
 * What real work taught, as a draft: proven events in fixed sentences, until the local model puts them into words (writeRecovery). A
 * new event of a kind of task that has a lesson goes into that lesson; one it already holds only counts.
 */
export function saveRecoveryLesson(dataDir: string, input: RecoveryInput): RecoverySaved {
  const same = sameKind(dataDir, input.tags); const w = same?.workflow; const id = input.attemptIds.at(-1)!;
  if (same && w!.provenance.attemptIds.includes(id)) return { ok: true, action: 'counted', id: same.id, detail: 'this attempt was already learned' };
  const had = w?.recovery?.events ?? []; const fresh = input.events.filter((e) => !had.some((h) => h.key === e.key));
  const provenance = { origin: 'recovery' as const, attemptIds: [...(w?.provenance.attemptIds ?? []), ...input.attemptIds].slice(-20), models: [...new Set([...(w?.provenance.models ?? []), input.model].filter(Boolean))].slice(-5), firstLearnedAt: w?.provenance.firstLearnedAt ?? input.nowIso, lastLearnedAt: input.nowIso };
  const counters = { learned: (w?.counters.learned ?? 0) + 1 };
  if (same && !fresh.length) { fs.writeFileSync(path.join(same.dir, WORKFLOW_FILE), `${JSON.stringify({ ...w, counters, provenance }, null, 2)}\n`, 'utf8'); return { ok: true, action: 'counted', id: same.id, detail: 'the same lesson again' }; }
  const events = [...had, ...fresh].slice(-MAX_EVENTS); const tags = w?.tags ?? input.tags;
  const before = w?.lesson; const added = fresh.map(({ mistake, fix }) => ({ mistake, fix }));
  const lesson: Lesson = before ? { ...before, pitfalls: [...before.pitfalls, ...added].slice(-LESSON_LIMITS.pitfalls) } : { title: tags.slice(0, 4).join(' '), appliesWhen: [`a task about ${tags.join(', ')}`], excludes: [], rules: [], steps: [], check: [], pitfalls: added.slice(0, LESSON_LIMITS.pitfalls) };
  return store(dataDir, same, { lesson, tags, steps: input.steps, provenance, counters, recovery: { events, written: false, tries: 0 } }, new Set([...input.tools, ...toolNames(before)]));
}
/** Tool names an accepted lesson already holds: they passed the check once. */
export const toolNames = (l: Lesson | undefined): string[] => (l ? JSON.stringify(l).match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [] : []);

/** The local model's own words for a waiting lesson, as its next version; null = its answer was refused, and after two refusals the fixed sentences stay. */
export function writeRecovery(dataDir: string, waiting: StoredWorkflow, lesson: Lesson | null, tools: ReadonlySet<string>): RecoverySaved {
  const w = waiting.workflow; const recovery = { ...w.recovery!, tries: w.recovery!.tries + 1, written: lesson !== null };
  if (!lesson) { fs.writeFileSync(path.join(waiting.dir, WORKFLOW_FILE), `${JSON.stringify({ ...w, recovery }, null, 2)}\n`, 'utf8'); return { ok: false, action: 'refused', id: waiting.id, detail: 'no acceptable wording' }; }
  return store(dataDir, waiting, { lesson, tags: w.tags, steps: w.steps, provenance: w.provenance, counters: w.counters, recovery }, tools);
}

function store(dataDir: string, same: StoredWorkflow | null, part: Pick<SkillWorkflow, 'tags' | 'steps' | 'provenance' | 'counters'> & { lesson: Lesson; recovery: NonNullable<SkillWorkflow['recovery']> }, tools: ReadonlySet<string>): RecoverySaved {
  const signature = `recovery:${part.recovery.events.map((e) => e.key).join('|')}`; const version = (same?.workflow.version ?? 0) + 1; const draft = same?.location === 'draft' ? same : null; const active = same?.location === 'skill' ? same : null;
  let h = 0; for (const ch of part.tags.join()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const id = draft?.id ?? (active ? `${active.id.replace(/-v\d+$/, '')}-v${version}` : `lesson-${part.tags.slice(0, 2).join('-')}-${h.toString(36).slice(0, 5)}`);
  const checked = checkLesson(part.lesson, { literals: [], tools, figures: false });
  if (!checked.ok) return { ok: false, action: 'refused', id, detail: checked.reason };
  const supersedes = active?.id ?? draft?.workflow.supersedes;
  const proof = [...new Set(part.recovery.events.flatMap((e) => e.checked ?? []))];
  // No `practice`: another text has to take the exam again.
  const workflow: SkillWorkflow = { schema: WORKFLOW_SCHEMA, id, version, signature, ...part, lesson: checked.lesson, requires: [], ...(supersedes ? { supersedes } : {}), promotion: { offers: 0 } };
  const saved = proposeSkill(dataDir, {
    id, name: `Lesson: ${checked.lesson.title}`, description: `Learned from work that went wrong and was put right. Applies to: ${checked.lesson.appliesWhen.join('; ')}.`, body: render(checked.lesson),
    evidence: `${part.recovery.events.length} event(s) from Core's records, in tasks that ended with these checks passed: ${proof.join('; ') || 'none recorded'}. Whether the content and its figures were right was not checked. ${part.recovery.written ? 'Worded by the local model.' : 'Not worded by the model yet.'} Not yet shown to help on other tasks.`, source: `attempt://${part.provenance.attemptIds.at(-1)}`,
  }, { version, tags: part.tags, excludes: checked.lesson.excludes, minTags: 2, files: { [WORKFLOW_FILE]: `${JSON.stringify(workflow, null, 2)}\n` }, replaceDraft: Boolean(draft) });
  return { ok: saved.ok, action: !saved.ok ? 'refused' : same ? 'updated' : 'created', id, detail: saved.text };
}
