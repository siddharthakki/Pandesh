/**
 * Learned skills on disk: SKILL.md (the advice text the resolver loads) plus workflow.json (the structured record of the
 * steps: tool names, parameter NAMES and kinds, the check to re-run after each step, where it came from, how often it was
 * learned). A learned skill never carries `requires:`: it asks for no permission and cannot grant one.
 *
 * Folders:  <dataDir>/skill-proposals/<id>/   draft, never loaded
 *           <dataDir>/skills/<id>/            active, loaded and offered
 * Versions: the file being replaced is kept beside the new one as SKILL.v<N>.md and workflow.v<N>.json.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { draftsDir, proposeSkill } from './skillCatalog';
import { resetSkillCache, skillsDir } from './skillService';
import { parseSkillMarkdown, tokens } from './skillRuntime';

export const WORKFLOW_FILE = 'workflow.json';
export const WORKFLOW_SCHEMA = 1;
const MAX_ATTEMPT_IDS = 20;

export interface WorkflowStep {
  tool: string;
  /** Parameter NAMES with a coarse kind (string, number, boolean, array, object). Never a value. */
  params: Array<{ name: string; kind: string }>;
  effect: string;
  /** True when the step creates, changes or sends something: it will ask for approval the way it always does. */
  consequential: boolean;
  /** Names of the read-back checks that passed for this tool in the learning turn (what to re-run). */
  checks: string[];
}

export interface SkillWorkflow {
  schema: number;
  id: string;
  version: number;
  signature: string;
  tags: string[];
  steps: WorkflowStep[];
  provenance: { /** learned: the tool order of a verified turn. practice, recovery: a lesson in words (practiceSkill.ts). hermes: brought in as text (hermesSkillDrafts.ts). */ origin: 'learned' | 'practice' | 'recovery' | 'hermes'; attemptIds: string[]; models: string[]; firstLearnedAt: string; lastLearnedAt: string };
  counters: { learned: number };
  /** Always empty: a learned skill asks for no capability. */
  requires: string[];
  /** The active skill this draft would replace. */
  supersedes?: string;
  promotion: { offers: number };
  /** Set when the ledger sent an active skill back to a draft because it kept failing; cleared when it is turned on again. */
  needsRepair?: { at: string; reason: string };
  /** Set by an exam (skillExam.ts: the runs that decided about it), and by the practice that wrote the skill. */
  /** A skill in words: the lesson as it was accepted, for the next version to improve. */
  lesson?: Lesson;
  /** Only on a lesson from real work: its proven events, and whether the local model has put them into words yet. */
  recovery?: { events: LessonEvent[]; written: boolean; tries: number };
  /** Only on a skill brought in from elsewhere: lines of the original that were not taken over. For the person to see, never for the model. */
  leftOut?: string[];
  practice?: { family: string; status: PracticeStatus; /** The first exam. */ nomination?: PracticeValidation; /** The confirming exam on fresh draws. */ confirmation?: PracticeValidation };
}

/** A mistake that really happened, and the way out that really worked. */
export interface Pitfall { mistake: string; fix: string }
export interface Lesson { title: string; appliesWhen: string[]; excludes: string[]; rules: string[]; steps: string[]; /** How to prove that it is done. */ check: string[]; pitfalls: Pitfall[] }
/** One thing Core's records show went wrong and was put right. `words`: the error message, plain working words only (lessonWords.ts). */
export interface LessonEvent { key: string; mistake: string; fix: string; words?: string; /** What Core really checked once it was put right, in fixed words. "Verified" alone says less than it sounds: a file can be saved exactly as written and be wrong. */ checked?: string[] }

export type PracticeStatus = 'candidate' | 'nominated' | 'active' | 'rejected';
/** Pairs of the same task without and with the skill; signTestP is the exact one-sided sign test over wins and losses (ties say nothing). */
export interface PracticePairs { wins: number; losses: number; ties: number; signTestP: number }
export interface PracticeArm { pass: number; n: number; toolCalls: number; seconds: number }
export interface PracticeValidation { at: string; model: string; holdoutIds: string[]; without: PracticeArm; with: PracticeArm; pairs: PracticePairs; reason: string }

export type SkillLocation = 'draft' | 'skill';
export interface StoredWorkflow { id: string; location: SkillLocation; dir: string; workflow: SkillWorkflow }

export function signatureOf(steps: ReadonlyArray<Pick<WorkflowStep, 'tool' | 'effect'>>): string {
  return steps.map((s) => `${s.tool}:${s.effect}`).join('>');
}

export function readWorkflowFile(dir: string): SkillWorkflow | null {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(dir, WORKFLOW_FILE), 'utf8')) as SkillWorkflow;
    return w && w.schema === WORKFLOW_SCHEMA && Array.isArray(w.steps) && typeof w.id === 'string' ? w : null;
  } catch { return null; }
}

/** Every learned skill (draft or active). Folders without a workflow.json are the owner's own and are ignored here. */
export function listLearned(dataDir: string | undefined): StoredWorkflow[] {
  if (!dataDir) return [];
  const out: StoredWorkflow[] = [];
  for (const [root, location] of [[draftsDir(dataDir), 'draft'], [skillsDir(dataDir), 'skill']] as const) {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(root, e.name);
      const workflow = readWorkflowFile(dir);
      if (workflow) out.push({ id: e.name, location, dir, workflow });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  if (!a.size || !b.size) return 0;
  let shared = 0; for (const x of a) if (b.has(x)) shared++;
  return shared / (a.size + b.size - shared);
};

export const WORD_OVERLAP_MIN = 0.6;
export const TOOL_OVERLAP_MIN = 0.5;

/** The learned skill this candidate is a repeat of: same ordered tool/effect signature, or the same words and mostly the same tools. */
export function findFamily(existing: readonly StoredWorkflow[], candidate: { signature: string; tags: string[]; steps: WorkflowStep[] }): StoredWorkflow | null {
  const bySig = existing.filter((e) => e.workflow.signature === candidate.signature);
  if (bySig.length) return bySig.find((e) => e.location === 'skill') ?? bySig[0];
  const words = new Set(candidate.tags);
  const tools = new Set(candidate.steps.map((s) => s.tool));
  let best: { e: StoredWorkflow; score: number } | null = null;
  for (const e of existing) {
    const w = jaccard(words, new Set(e.workflow.tags));
    const t = jaccard(tools, new Set(e.workflow.steps.map((s) => s.tool)));
    if (w >= WORD_OVERLAP_MIN && t >= TOOL_OVERLAP_MIN && (!best || w + t > best.score)) best = { e, score: w + t };
  }
  return best?.e ?? null;
}

/** A request with its particulars removed: file names and paths, quoted text, addresses and long numbers become placeholders. */
export function generalizeRequest(text: string): string {
  return String(text ?? '')
    .replace(/["“”'‘’`][^"“”'‘’`\n]{1,200}["“”'‘’`]/g, ' <text> ')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, ' <address> ')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/])[^\s"'<>|*?]+/g, ' <file> ')
    .replace(/[^\s"'<>|*?\\/:]+\.[A-Za-z0-9]{1,8}\b/g, ' <file> ')
    .replace(/\b\d{3,}\b/g, ' <n> ')
    .replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** Words a later request is matched on: plain lower-case words of the generalized request. Anything with a digit or an odd length (an id, a key, a code) is left out. */
export function tagsOf(generalized: string): string[] {
  return tokens(generalized.replace(/<[a-z]+>/g, ' ')).filter((t) => /^[a-z]{3,16}$/.test(t)).slice(0, 8);
}

function render(w: SkillWorkflow, _generalized: string): { description: string; body: string } {
  const lines = w.steps.map((s, i) => {
    const params = s.params.length ? ` (${s.params.map((p) => `${p.name}: ${p.kind}`).join(', ')})` : '';
    const check = s.checks.length ? ` Check afterwards: ${s.checks.join(', ')}.` : '';
    return `${i + 1}. ${s.tool}${params}${s.consequential ? ' — changes something, so it asks first' : ''}.${check}`;
  });
  const distinct = [...new Set(w.steps.map((s) => s.tool))].join(', ');
  return {
    description: `Learned from a verified task about: ${w.tags.join(', ') || 'a task'}. Reuse the same order of tools for a similar request.`,
    body: [
      '## When to use', `A request about: ${w.tags.join(', ') || 'a task'}. The names, folders and values come from the new request, never from this note.`, '',
      '## Steps that worked', ...lines, '',
      '## How to check it', `Pandesh checks each change itself right after it is made (the checks above): do not repeat a check it already passed. Check more when evidence is missing, a check failed, the content must be right, or a result is unexpected. Tools used: ${distinct}.`, '',
      '## When not to use', 'When the new request needs a different tool or a different outcome. A step that changes something still asks for approval each time, and this note grants no permission.',
    ].join('\n'),
  };
}

export interface LearnedCandidate {
  steps: WorkflowStep[];
  generalizedRequest: string;
  attemptId: string;
  model: string;
  nowIso: string;
  /** The active learned skill this turn APPLIED (skillLifecycle). Its family wins over word matching: a reuse improves that skill, never starts a sibling. */
  familyHint?: string;
}

export interface SaveResult { ok: boolean; action: 'created' | 'bumped' | 'counted' | 'refused'; id: string; location: SkillLocation; version: number; detail: string }

function newId(tags: string[], signature: string): string {
  let h = 0; for (const ch of signature) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const stem = tags.slice(0, 3).join('-').replace(/[^a-z0-9-]+/g, '') || 'task';
  return `learned-${stem}-${h.toString(36).slice(0, 4)}`.slice(0, 48).replace(/-+$/, '');
}

function writeJson(file: string, value: unknown): void { fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); }

/**
 * Stores what a verified turn taught. One call, one attempt: an attempt already recorded in any learned skill writes nothing.
 * New → a draft. Repeat of a draft → the draft's version goes up and the old one is kept. Repeat of an active skill with the
 * same steps → only its counters change; different steps → a new draft that names the skill it would replace.
 */
export function saveLearned(dataDir: string, c: LearnedCandidate): SaveResult {
  const existing = listLearned(dataDir);
  const e = existing.find((x) => x.workflow.provenance.origin !== 'recovery' && x.workflow.provenance.attemptIds.includes(c.attemptId)); // a lesson from the same attempt is another matter
  if (e) {
    return { ok: true, action: 'counted', id: e.id, location: e.location, version: e.workflow.version, detail: 'this attempt was already learned' };
  }
  const signature = signatureOf(c.steps);
  const tags = tagsOf(c.generalizedRequest);
  const hinted = c.familyHint ? existing.find((e) => e.id === c.familyHint && e.location === 'skill') ?? null : null;
  // A lesson in words is not replaced by a bare list of tools: a verified turn that followed one has nothing to add.
  if (hinted && hinted.workflow.provenance.origin !== 'learned') return { ok: true, action: 'counted', id: hinted.id, location: 'skill', version: hinted.workflow.version, detail: 'the turn followed a lesson; there is nothing to add' };
  const family = hinted ?? findFamily(existing.filter((e) => e.workflow.provenance.origin === 'learned'), { signature, tags, steps: c.steps });
  const attemptIds = (prior: string[]) => [...prior, c.attemptId].slice(-MAX_ATTEMPT_IDS);
  const models = (prior: string[]) => [...new Set([...prior, c.model].filter(Boolean))].slice(-5);

  if (family && family.location === 'skill' && family.workflow.signature === signature) {
    const w: SkillWorkflow = { ...family.workflow, counters: { learned: family.workflow.counters.learned + 1 }, provenance: { ...family.workflow.provenance, attemptIds: attemptIds(family.workflow.provenance.attemptIds), models: models(family.workflow.provenance.models), lastLearnedAt: c.nowIso } };
    writeJson(path.join(family.dir, WORKFLOW_FILE), w);
    return { ok: true, action: 'counted', id: family.id, location: 'skill', version: w.version, detail: 'the active skill already has these steps; its counters went up' };
  }

  const supersedes = family?.location === 'skill' ? family.id : family?.workflow.supersedes;
  const baseVersion = family ? family.workflow.version : 0;
  const version = baseVersion + 1;
  const id = family?.location === 'draft' ? family.id : family?.location === 'skill' ? `${family.id.replace(/-v\d+$/, '')}-v${version}`.slice(0, 48) : newId(tags, signature);
  const workflow: SkillWorkflow = {
    schema: WORKFLOW_SCHEMA, id, version, signature, tags: family?.location === 'draft' ? [...new Set([...family.workflow.tags, ...tags])].slice(0, 10) : tags, steps: c.steps,
    provenance: {
      origin: 'learned',
      attemptIds: attemptIds(family?.location === 'draft' ? family.workflow.provenance.attemptIds : []),
      models: models(family?.location === 'draft' ? family.workflow.provenance.models : []),
      firstLearnedAt: family?.location === 'draft' ? family.workflow.provenance.firstLearnedAt : c.nowIso,
      lastLearnedAt: c.nowIso,
    },
    counters: { learned: family?.location === 'draft' ? family.workflow.counters.learned + 1 : 1 },
    requires: [],
    ...(supersedes ? { supersedes } : {}),
    promotion: { offers: family?.location === 'draft' ? family.workflow.promotion.offers : 0 },
  };
  const { description, body } = render(workflow, c.generalizedRequest);
  const checks = [...new Set(c.steps.flatMap((s) => s.checks))];
  const saved = proposeSkill(dataDir, {
    id, name: `Learned: ${tags.slice(0, 4).join(' ') || 'task'}`.slice(0, 100), description, body,
    evidence: `Learned from attempt ${c.attemptId} (${c.model || 'local model'}), verified by Core's own receipt; ${workflow.counters.learned} verified run(s) so far. Version ${version}.`,
    source: `attempt://${c.attemptId}`,
  }, { version, tags: workflow.tags, validation: checks, files: { [WORKFLOW_FILE]: `${JSON.stringify(workflow, null, 2)}\n` }, replaceDraft: family?.location === 'draft' });
  if (!saved.ok) return { ok: false, action: 'refused', id, location: 'draft', version, detail: saved.text };
  return { ok: true, action: family?.location === 'draft' ? 'bumped' : 'created', id, location: 'draft', version, detail: saved.text };
}

/** Counts one more card offer on a draft (the owner is not asked more than twice about the same version). */
export function noteOffer(dataDir: string, id: string): void {
  const dir = path.join(draftsDir(dataDir), id);
  const w = readWorkflowFile(dir);
  if (!w) return;
  writeJson(path.join(dir, WORKFLOW_FILE), { ...w, promotion: { offers: w.promotion.offers + 1 } });
}

export const MAX_OFFERS = 2;

export interface MoveResult { ok: boolean; detail: string }

/** Draft → active. Re-checks the draft the way the loader will: it must parse, carry no blocking finding and ask for no capability. */
export async function promoteLearned(dataDir: string, id: string): Promise<MoveResult> {
  const from = path.join(draftsDir(dataDir), id);
  const w = readWorkflowFile(from);
  if (!fs.existsSync(path.join(from, 'SKILL.md'))) return { ok: false, detail: `"${id}" is not a draft` };
  let text = '';
  try { text = fs.readFileSync(path.join(from, 'SKILL.md'), 'utf8'); } catch { return { ok: false, detail: 'the draft has no SKILL.md' }; }
  const parsed = await parseSkillMarkdown(text, { source: 'user', origin: from, trust: 'user' });
  if (!parsed.ok) return { ok: false, detail: parsed.reason };
  if (parsed.skill.requires.capabilities.length || (w?.requires.length ?? 0)) return { ok: false, detail: 'a learned skill must not ask for capabilities' };
  if (parsed.skill.flags.some((f) => f.severity === 'block')) return { ok: false, detail: 'the draft was blocked by the directive scanner' };
  const to = path.join(skillsDir(dataDir), id);
  if (fs.existsSync(to)) return { ok: false, detail: `a skill named "${id}" is already active` };
  fs.mkdirSync(skillsDir(dataDir), { recursive: true });
  // A draft that replaces an active learned skill takes its old files along as versions and removes the old folder.
  if (w?.supersedes) {
    const old = path.join(skillsDir(dataDir), w.supersedes);
    const oldWorkflow = readWorkflowFile(old);
    if (oldWorkflow) {
      try { fs.copyFileSync(path.join(old, 'SKILL.md'), path.join(from, `SKILL.v${oldWorkflow.version}.md`)); fs.copyFileSync(path.join(old, WORKFLOW_FILE), path.join(from, `workflow.v${oldWorkflow.version}.json`)); } catch { /* best effort */ }
      fs.rmSync(old, { recursive: true, force: true });
    }
  }
  fs.renameSync(from, to);
  if (w?.needsRepair) { const { needsRepair: _cleared, ...rest } = w; writeJson(path.join(to, WORKFLOW_FILE), rest); }
  resetSkillCache();
  return { ok: true, detail: `"${id}" is now an active skill` };
}

/** Active → draft, for a learned skill that keeps failing. The owner's own skills (no workflow.json) are never touched. */
export function demoteLearned(dataDir: string, id: string, why: 'manual' | 'ledger' = 'manual'): MoveResult {
  const from = path.join(skillsDir(dataDir), id);
  const w = readWorkflowFile(from);
  if (!w) return { ok: false, detail: `"${id}" is not a learned skill` };
  let to = path.join(draftsDir(dataDir), id);
  for (let n = 2; fs.existsSync(to) && n < 50; n++) to = path.join(draftsDir(dataDir), `${id}-demoted${n}`);
  if (fs.existsSync(to)) return { ok: false, detail: 'no free draft name' };
  fs.mkdirSync(draftsDir(dataDir), { recursive: true });
  fs.renameSync(from, to);
  if (why === 'ledger') writeJson(path.join(to, WORKFLOW_FILE), { ...w, needsRepair: { at: new Date().toISOString(), reason: 'it failed more often than it worked' } });
  resetSkillCache();
  return { ok: true, detail: `"${id}" went back to a draft` };
}

/**
 * A replaced version comes back: the skill that keeps failing goes to the drafts, and the version it replaced (kept beside it as
 * SKILL.v<N>.md and workflow.v<N>.json) is active again under its own id. Without an earlier version this is demoteLearned.
 */
export function rollbackLearned(dataDir: string, id: string, why: 'manual' | 'ledger' = 'manual'): MoveResult & { restored?: string } {
  const from = path.join(skillsDir(dataDir), id);
  const w = readWorkflowFile(from);
  let prior: { id: string; skill: string; workflow: string } | null = null;
  if (w?.supersedes) {
    for (let v = w.version - 1; v >= 1 && !prior; v--) {
      try {
        const skill = fs.readFileSync(path.join(from, `SKILL.v${v}.md`), 'utf8'); const workflow = fs.readFileSync(path.join(from, `workflow.v${v}.json`), 'utf8');
        if ((JSON.parse(workflow) as SkillWorkflow).id === w.supersedes) prior = { id: w.supersedes, skill, workflow };
      } catch { /* not this version */ }
    }
  }
  const down = demoteLearned(dataDir, id, why);
  if (!down.ok || !prior || !/^[a-z][a-z0-9-]{2,48}$/.test(prior.id)) return down;
  const to = path.join(skillsDir(dataDir), prior.id);
  if (fs.existsSync(to)) return down;
  fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, 'SKILL.md'), prior.skill, 'utf8');
  fs.writeFileSync(path.join(to, WORKFLOW_FILE), prior.workflow, 'utf8');
  resetSkillCache();
  return { ok: true, detail: `"${id}" went back to a draft and "${prior.id}" is active again`, restored: prior.id };
}
