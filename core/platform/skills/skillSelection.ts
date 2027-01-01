/**
 * Which written methods a turn gets. One place for the built-in skills, the person's own and what Pandesh learned:
 *
 *   1. a procedure that worked for the same kind of job is given first (Core's own record: tools, inputs, proof);
 *   2. a skill the request plainly asks for is opened by Core, without asking the model;
 *   3. the other skills that can work with the tools of this turn are one line each in a short index; the model opens it with read_skill.
 *
 * The text of a skill nobody opened is never in the prompt. A skill is advice: it grants no tool, permission or path, and a step
 * that changes something asks the way it always did.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../../db/connection';
import { practiceTurn } from './practiceTurns';
import { allSkillRecords, successRate } from './skillLedger';
import { bestLikeness, jobWords, plainlyAsksFor, SAME_JOB, sharedWords } from './skillMatch';
import { compileSkills, parseSkillMarkdown, SkillRegistry, type SkillManifest } from './skillRuntime';
import { loadUserSkills } from './skillService';
import { registerBuiltinSkills } from './skillSources';
import { compactSteps, jobsOf, listLearned, type SkillWorkflow, type StoredWorkflow } from './skillWorkflow';

export const INDEX_MAX_CHARS = 1_500;
const LINE_MAX_CHARS = 170;
const MAX_OPENED = 2;
const OPENED_TOKENS = 900;

/**
 * What a skill may ask for (`requires:`), and the tools that provide it. A capability is there when one of its tools is offered in this
 * turn: Core decides that before a skill is looked at. It used to be compared with an empty set, so every skill that named one, all the
 * built-in ones among them, could never be used.
 */
const CAPABILITY_TOOLS: Record<string, readonly string[]> = {
  'workspace.read': ['read_file'], 'workspace.write': ['write_file'], 'terminal.execute': ['run_checks', 'run_command'],
  'browser.navigate': ['operate_browser_open', 'browser_open_site', 'browser_goto'], 'browser.inspect': ['operate_browser_read', 'browser_read', 'inspect_page'],
};

export interface TurnTools {
  /** The tools offered in this turn. */
  tools?: ReadonlySet<string>;
  workspaceOpen?: boolean;
  /** The turn carries a picture and the model sees it. */
  picture?: boolean;
}

/** Whether a skill can work in this turn; the reason when it cannot. */
export function cannotWork(skill: SkillManifest, turn: TurnTools): string | null {
  const blocked = skill.trust === 'builtin' ? undefined : skill.flags.find((f) => f.severity === 'block');
  if (skill.kind === 'host-hook') return 'it runs by itself';
  if (blocked) return `blocked (${blocked.rule})`;
  const r = skill.requires;
  if (r.workspace && !turn.workspaceOpen) return 'it needs an open folder';
  if (r.vision && !turn.picture) return 'it needs a picture';
  const missing = r.capabilities.filter((c) => !(CAPABILITY_TOOLS[c] ?? [c]).some((t) => turn.tools?.has(t)));
  return missing.length ? `it needs ${missing.join(', ')}` : null;
}

/** The tools that do the work of a procedure must be offered; its look-ups may differ. A turn that does not say what it offers is not judged. */
function procedureFits(w: SkillWorkflow, turn: TurnTools): boolean {
  if (w.needs?.folder && turn.workspaceOpen === false) return false;
  const changing = w.steps.filter((s) => s.consequential || s.effect !== 'read');
  return !turn.tools || (changing.length ? changing : w.steps).every((s) => turn.tools!.has(s.tool));
}

/** The procedure that worked for this kind of job, or null. Drafts count unless they were set aside or the person said no. */
export function provenProcedure(learned: readonly StoredWorkflow[], request: string, turn: TurnTools): StoredWorkflow | null {
  const words = jobWords(request); let best: { l: StoredWorkflow; score: number } | null = null;
  for (const l of learned) {
    const w = l.workflow;
    if (w.provenance.origin !== 'learned' || w.needsRepair || w.promotion.declined || compactSteps(w.steps).length < 2) continue;
    const alike = bestLikeness(words, jobsOf(w));
    if (alike < SAME_JOB || !procedureFits(w, turn)) continue;
    const score = alike + Math.min(w.counters.learned, 10) / 100;
    if (!best || score > best.score) best = { l, score };
  }
  return best?.l ?? null;
}

/** The procedure as the model reads it: what to do in what order, what must be there, and which checks proved it. */
export function procedureText(l: Pick<StoredWorkflow, 'id' | 'workflow'>): string {
  const w = l.workflow; const steps = compactSteps(w.steps);
  const lines = steps.map((s, i) => `${i + 1}. ${s.tool}${s.params.length ? ` (${s.params.map((p) => p.name).join(', ')})` : ''}${s.repeated ? ', for each one' : ''}${s.consequential ? ' (asks first as always)' : ''}`);
  const checks = [...new Set(steps.flatMap((s) => s.checks))].slice(0, 6);
  return `WHAT WORKED BEFORE for this kind of job ("${l.id}", ${w.counters.learned}x, last ${w.provenance.lastLearnedAt.slice(0, 10)}, result checked by Pandesh). Do it in this order; take every name and value from the new request:\n${lines.join('\n')}\nPandesh checks each change itself${checks.length ? ` (${checks.join(', ')})` : ''}: do not repeat a check it already passed. If a step does not fit this request, leave the order and do what the request says.`;
}

export interface SkillTurn {
  /** Opened by Core: their text is in `guidance`. */
  ids: string[];
  guidance: string;
  /** One line for each other skill that can work here; empty when there is none. */
  index: string;
  listed: string[];
  /** There is something to open: the turn needs read_skill. */
  readable: boolean;
}

export interface SelectOptions extends TurnTools {
  db?: CoreDatabase;
  /** The person said "use the skill X" for this turn. */
  forceId?: string | null;
  attemptId?: string;
  /** False on a cloud model: the person's own skills and what Pandesh learned are private and stay out; only built-in ones are left. */
  local?: boolean;
  /** Offer procedures that are still drafts (learning is on and the person did not ask to look at drafts first). */
  reuse?: boolean;
  /** The request is work, not talk: the person's own skills are listed even when they share no word with it. */
  work?: boolean;
}

/** The skills of this turn. Null when there is nothing to say (the common case costs nothing). */
export async function selectSkillsForTurn(dataDir: string | undefined, request: string, opts: SelectOptions = {}): Promise<SkillTurn | null> {
  const registry = new SkillRegistry();
  registerBuiltinSkills(registry);
  const own = opts.local === false ? null : await loadUserSkills(dataDir);
  for (const s of own?.registry.list() ?? []) registry.add(s);
  const practice = practiceTurn(opts.attemptId);
  if (practice?.candidateDir) {
    if (practice.supersedes) registry.remove(practice.supersedes);
    const file = path.join(practice.candidateDir, 'SKILL.md');
    const parsed = await parseSkillMarkdown(fs.readFileSync(file, 'utf8'), { source: 'user', origin: file, trust: 'user' });
    if (parsed.ok) registry.add(parsed.skill);
  }
  const learned = opts.local === false ? [] : listLearned(dataDir).filter((l) => l.location === 'skill' || (opts.reuse === true && !practice));
  const steps = new Map(learned.filter((l) => l.location === 'skill' && l.workflow.provenance.origin === 'learned').map((l) => [l.id, l]));
  const usable = registry.list().filter((s) => !cannotWork(s, opts) && (!steps.has(s.id) || procedureFits(steps.get(s.id)!.workflow, opts)));

  const words = new Set(jobWords(request, 400));
  const records = opts.db ? allSkillRecords(opts.db) : null;
  const rank = (s: SkillManifest) => sharedWords(s, words) + successRate(records?.get(s.id));
  const order = (a: SkillManifest, b: SkillManifest) => rank(b) - rank(a) || a.id.localeCompare(b.id);

  const forced = usable.find((s) => s.id === opts.forceId);
  const procedure = provenProcedure(learned, request, opts);
  const asked = usable.filter((s) => s !== forced && !steps.has(s.id) && plainlyAsksFor(s, request)).sort(order);
  const texts: string[] = []; const ids: string[] = []; const open: SkillManifest[] = [];
  const add = (l: StoredWorkflow) => { if (ids.length < MAX_OPENED && !ids.includes(l.id)) { ids.push(l.id); texts.push(procedureText(l)); } };
  const openSkill = (s: SkillManifest) => { if (steps.has(s.id)) add(steps.get(s.id)!); else if (ids.length < MAX_OPENED) { ids.push(s.id); open.push(s); } };
  if (forced) openSkill(forced);
  if (procedure) add(procedure);
  asked.forEach(openSkill);
  const compiled = compileSkills(open, OPENED_TOKENS);
  if (compiled) texts.push(open.some((s) => s.trust !== 'builtin') ? `${compiled}\n\nread_skill opens the full text and the reference files of: ${open.filter((s) => s.trust !== 'builtin').map((s) => s.id).join(', ')}.` : compiled);

  // A built-in one is listed when the request shares two words with it; the person's own and the learned ones in every piece of work.
  const rest = usable.filter((s) => !ids.includes(s.id) && (s.trust === 'builtin' ? sharedWords(s, words) >= 2 : opts.work || sharedWords(s, words) > 0)).sort(order);
  const { text: index, listed } = indexOf(rest);
  if (!ids.length && !index) return null;
  return { ids, guidance: texts.join('\n\n'), index, listed, readable: Boolean(index) || open.some((s) => s.trust !== 'builtin') };
}

/** One line a skill: its id and when to use it. Never longer than INDEX_MAX_CHARS; what does not fit is found by its subject. */
export function indexOf(skills: readonly Pick<SkillManifest, 'id' | 'description'>[]): { text: string; listed: string[] } {
  if (!skills.length) return { text: '', listed: [] };
  const lines = ['SKILLS: written methods, not tools. When one line fits this job, open it with read_skill {id} before you start; otherwise carry on without.'];
  const more = (n: number) => `- ${n} more: read_skill {id: "<the job in a few words>"} finds the one that fits.`;
  const listed: string[] = []; let used = lines[0]!.length;
  for (const s of skills) {
    const line = `- ${s.id}: ${s.description.replace(/\s+/g, ' ')}`; const cut = line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS - 1).replace(/\s+\S*$/, '')}…` : line;
    const left = skills.length - listed.length - 1;
    if (used + cut.length + 1 + (left ? more(left).length + 1 : 0) > INDEX_MAX_CHARS) break;
    lines.push(cut); listed.push(s.id); used += cut.length + 1;
  }
  if (listed.length < skills.length) lines.push(more(skills.length - listed.length));
  return { text: lines.join('\n'), listed };
}
