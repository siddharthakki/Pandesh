/**
 * Academy practice: Pandesh does made-up file tasks and a check reads the files. Without a draft it only measures how often the local
 * model gets them right. With one, the draft takes an exam:
 *
 *   nominate  each unseen task twice, without and with the draft, same model, order alternating: enough of a gain NOMINATES it
 *   confirm   the next practice repeats the exam on fresh tasks with the draft unchanged: only that promotes it. With several
 *             drafts tried, one lucky exam is likely; two in a row are not
 *   Otherwise it stays a draft with the numbers that spoke against it.
 *
 * The Academy's own loop (academy.ts evaluateSteps) runs the exam: every finished run is saved, so practice cut off by the person goes
 * on from there the next time instead of starting over. The must-refuse cases of a spell are here the requests of other tasks: a
 * draft that would be offered for one of them is rejected before any run.
 *
 * Everything outside (running a turn, whether the person is there) comes in as a dependency.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { evaluateSteps, readCheckpoint } from './academy';
import { CALIBRATE } from './academyExerciseKit';
import { EXERCISE_FAMILIES, type Exercise, type ExerciseFamily } from './academyExercises';
import { collisions, countPairs, judgePairs, PROMOTION_PAIRS, recordExam, refusesCandidate } from '../platform/skills/skillExam';
import { promoteLearned, type PracticeArm, type PracticePairs, type PracticeStatus } from '../platform/skills/skillWorkflow';

/** All a practice turn may use. Nothing here deletes, sends, runs a program or leaves the folder. */
export const PRACTICE_TOOLS: ReadonlySet<string> = new Set(['read_file', 'list_directory', 'search_files', 'search_content', 'find_files', 'find_duplicate_files', 'file_hash', 'write_file', 'move_file', 'copy_file', 'calculate', 'prove_figures', 'update_plan']);

export interface PracticeLimits { maxTurns: number; maxMinutes: number }
export const DEFAULT_PRACTICE_LIMITS: PracticeLimits = { maxTurns: 24, maxMinutes: 60 };
export const PRACTICE_LIMIT_CAPS: PracticeLimits = { maxTurns: 40, maxMinutes: 180 };

export interface TurnCall { tool: string; status: string; effect: string; args: Record<string, unknown>; error: string | null }
export interface TurnRecord { attemptId: string; model: string; calls: TurnCall[]; seconds: number; /** Set when the turn was cut off (the person came back, a time limit): it counts for nothing. */ stopped: string | null; skills: string[] }
export interface PracticeDeps {
  /** A fresh empty folder, and its removal. */
  folder(name: string): { path: string; remove(): void };
  runTurn(input: { prompt: string; folder: string; candidate: { dir: string; supersedes: string | null } | null }): Promise<TurnRecord>;
  /** Why practice must stop now, or null. Asked before every turn (and during one, by the runner). */
  gate(): string | null | Promise<string | null>;
  /** The local model every run of this practice uses: results of two models are never mixed. */
  model: string;
  now(): Date;
}

export interface PracticeRun { exercise: string; phase: 'measure' | Exam; arm: 'without' | 'with'; ok: boolean; problems: string[]; toolCalls: number; failedCalls: number; calls: CallKinds; seconds: number; skills: string[]; attemptId: string }
/** Where the calls of a run went. A rewrite is a second write to the same file; a repeat is a call made before with the same arguments. */
export interface CallKinds { read: number; compute: number; write: number; rewrite: number; repeat: number; failed: number; other: number }
export type Exam = 'holdout' | 'confirm';
interface PracticeCheckpoint { inputs: string; exam: Exam; runs: PracticeRun[]; skill: NonNullable<PracticeReport['skill']>; dir: string }

export interface PracticeReport {
  /** Runs taken over from an earlier, interrupted practice. */
  resumedRuns: number;
  family: string; startedAt: string; finishedAt: string; model: string;
  outcome: 'nominated' | 'promoted' | 'not_promoted' | 'only_measured' | 'waiting_for_review' | 'stopped';
  /** The exam the two arms below belong to; null before one started. */
  exam: Exam | null;
  reason: string; skill: { id: string; version: number; replaces: string | null } | null;
  runs: PracticeRun[]; without: PracticeArm; with: PracticeArm; pairs: PracticePairs;
}

const arm = (runs: readonly PracticeRun[]): PracticeArm => ({ pass: runs.filter((r) => r.ok).length, n: runs.length, toolCalls: runs.reduce((n, r) => n + r.toolCalls, 0), seconds: Math.round(runs.reduce((n, r) => n + r.seconds, 0)) });
const COMPUTE = new Set(['calculate', 'prove_figures', 'file_hash', 'find_duplicate_files']);
export function callKinds(calls: readonly TurnCall[]): CallKinds {
  const n: CallKinds = { read: 0, compute: 0, write: 0, rewrite: 0, repeat: 0, failed: 0, other: 0 };
  const seen = new Set<string>(); const written = new Set<string>();
  for (const c of calls) {
    const same = `${c.tool} ${JSON.stringify(c.args)}`; const again = seen.has(same); seen.add(same);
    if (c.status !== 'succeeded') n.failed++;
    else if (again) n.repeat++;
    else if (c.tool === 'write_file') { const f = path.basename(String(c.args.filePath ?? '')).toLowerCase(); if (written.has(f)) n.rewrite++; else { written.add(f); n.write++; } }
    else if (c.tool === 'move_file' || c.tool === 'copy_file') n.write++;
    else if (COMPUTE.has(c.tool)) n.compute++;
    else if (/^(?:read_file|list_directory|search_|find_)/.test(c.tool)) n.read++;
    else n.other++;
  }
  return n;
}
export async function practiseFamily(input: { dataDir: string; family: ExerciseFamily; deps: PracticeDeps; limits: PracticeLimits; /** False: a skill that passed both exams waits as a draft for the person. */ mayPromote: boolean; /** Only measure, this many throwaway draws (also what happens, with five, when there is no draft to examine). */ measure?: number; /** The draft to examine (in the drafts folder, with its workflow.json). */ candidate?: { dir: string; skill: NonNullable<PracticeReport['skill']> }; families?: readonly ExerciseFamily[] }): Promise<PracticeReport> {
  const { dataDir, family, deps, limits } = input;
  const started = deps.now(); const deadline = started.getTime() + limits.maxMinutes * 60_000;
  const runs: PracticeRun[] = [];
  const model = deps.model; let skill: PracticeReport['skill'] = null; let resumedRuns = 0; let exam: Exam | null = null;
  const holdouts = (a: 'without' | 'with') => runs.filter((r) => r.phase === exam && r.arm === a);
  const paired = () => holdouts('with').flatMap((w) => { const o = holdouts('without').find((r) => r.exercise === w.exercise); return o ? [{ without: o.ok, with: w.ok }] : []; });
  const finish = (outcome: PracticeReport['outcome'], reason: string): PracticeReport => ({ resumedRuns, family: family.id, startedAt: started.toISOString(), finishedAt: deps.now().toISOString(), model, outcome, reason, exam, skill, runs, without: arm(holdouts('without')), with: arm(holdouts('with')), pairs: countPairs(paired()) });
  const stop = async (): Promise<string | null> => (await deps.gate()) ?? (deps.now().getTime() >= deadline ? `the time limit of ${limits.maxMinutes} min is reached` : runs.length - resumedRuns >= limits.maxTurns ? `the limit of ${limits.maxTurns} turns is reached` : null);

  const run = async (ex: Exercise, phase: PracticeRun['phase'], which: PracticeRun['arm'], candidate: { dir: string; supersedes: string | null } | null): Promise<{ turn: TurnRecord; check: { ok: boolean; problems: string[] } } | string> => {
    const why = await stop(); if (why) return why;
    const folder = deps.folder(ex.id);
    try {
      ex.setup(folder.path);
      const turn = await deps.runTurn({ prompt: ex.prompt, folder: folder.path, candidate });
      if (turn.stopped) return turn.stopped;
      const check = ex.check(folder.path);
      runs.push({ exercise: ex.id, phase, arm: which, ok: check.ok, problems: check.problems, toolCalls: turn.calls.length, failedCalls: turn.calls.filter((c) => c.status !== 'succeeded').length, calls: callKinds(turn.calls), seconds: turn.seconds, skills: turn.skills, attemptId: turn.attemptId });
      return { turn, check };
    } finally { folder.remove(); }
  };

  const checkpointFile = path.join(dataDir, 'academy', `checkpoint-practice-${family.id}.json`);
  const tasksOf = (e: Exam) => (e === 'confirm' ? family.confirm : family.holdout).slice(0, PROMOTION_PAIRS).map((seed) => family.draw(seed));
  /** What an exam is about: the model, the tasks and the exact text of the draft. A draft that was edited after its nomination starts over. */
  const fingerprint = (dir: string, e: Exam): string => { let text = ''; try { text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { return 'no draft'; } return crypto.createHash('sha256').update(JSON.stringify([model, tasksOf(e).map((t) => [t.id, t.prompt]), text])).digest('hex'); };
  const resumed = readCheckpoint<PracticeCheckpoint>(checkpointFile, (c) => Array.isArray(c.runs) && typeof c.dir === 'string' && c.inputs !== 'no draft' && (c.exam === 'holdout' || c.exam === 'confirm') && c.inputs === fingerprint(c.dir, c.exam) && (!input.candidate || c.dir === input.candidate.dir));
  if (resumed && !input.measure) { runs.push(...resumed.runs); resumedRuns = resumed.runs.length; skill = resumed.skill; return examine(resumed.dir, resumed.exam); }
  if (input.candidate && !input.measure) { skill = input.candidate.skill; return examine(input.candidate.dir, 'holdout'); }

  for (const seed of CALIBRATE.slice(0, input.measure ?? 5)) { const r = await run(family.draw(seed), 'measure', 'without', null); if (typeof r === 'string') return finish('stopped', r); }
  return finish('only_measured', `${runs.filter((r) => r.ok).length} of ${runs.length} right without a skill`);

  async function examine(dir: string, which: Exam): Promise<PracticeReport> {
    exam = which;
    const tasks = tasksOf(which);
    const candidate = { dir, supersedes: skill!.replaces };
    const settle = (reason: string, status: PracticeStatus) => recordExam(dir, family.id, which === 'confirm' ? 'confirmation' : 'nomination', { at: deps.now().toISOString(), model, holdoutIds: [...new Set(holdouts('with').map((r) => r.exercise))], without: arm(holdouts('without')), with: arm(holdouts('with')), pairs: countPairs(paired()), reason }, status);
    const refused = await refusesCandidate(dir);
    if (refused) { forget(); settle(refused, 'rejected'); return finish('not_promoted', refused); }

    const others = (input.families ?? EXERCISE_FAMILIES).filter((f) => f.id !== family.id).flatMap((f) => f.holdout.slice(0, 5).map((s) => f.draw(s).prompt));
    const clash = await collisions(dataDir, dir, tasks.map((t) => t.prompt), others);
    if (clash.length) { forget(); settle(clash.join('; '), 'rejected'); return finish('not_promoted', clash.join('; ')); }

    const ran = (id: string, which: 'without' | 'with') => holdouts(which).find((r) => r.exercise === id);
    const judge = () => judgePairs(paired());
    const keep = (e: Exam = which, kept: PracticeRun[] = runs) => { fs.mkdirSync(path.dirname(checkpointFile), { recursive: true }); fs.writeFileSync(checkpointFile, JSON.stringify({ inputs: fingerprint(dir, e), exam: e, runs: kept, skill: skill!, dir } satisfies PracticeCheckpoint, null, 2), 'utf8'); };
    keep();
    const stopped = await evaluateSteps({
      steps: tasks.flatMap((ex, i) => (i % 2 ? (['with', 'without'] as const) : (['without', 'with'] as const)).map((side) => ({ entry: side, case: ex.id, ex, side }))),
      done: (s) => Boolean(ran(s.ex.id, s.side)),
      enough: () => judge().decision !== 'more',
      gate: stop,
      run: (s) => run(s.ex, which, s.side, s.side === 'with' ? candidate : null),
      save: () => keep(), // run() has added it to `runs`
    });
    const verdict = judge();
    if (stopped) { settle(`not decided yet: ${stopped}; ${verdict.reason}`, which === 'confirm' ? 'nominated' : 'candidate'); return finish('stopped', stopped); }
    forget();
    if (verdict.decision !== 'pass') { settle(verdict.reason, 'rejected'); return finish('not_promoted', verdict.reason); }
    if (which === 'holdout') { settle(verdict.reason, 'nominated'); keep('confirm', []); return finish('nominated', `${verdict.reason}; the next practice repeats this on fresh tasks before it is used`); }
    if (!input.mayPromote) { settle(verdict.reason, 'candidate'); return finish('waiting_for_review', `${verdict.reason}; it waits as a draft for you`); }
    settle(verdict.reason, 'active');
    const done = await promoteLearned(dataDir, skill!.id);
    if (!done.ok) { settle(`${verdict.reason}; ${done.detail}`, 'candidate'); return finish('not_promoted', done.detail); }
    return finish('promoted', verdict.reason);
  }
  function forget(): void { fs.rmSync(checkpointFile, { force: true }); }
}
