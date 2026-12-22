/**
 * Academy (directive Room #405 feature 10), Phase 2 slice: an improvement pass that runs in the SCRATCH environment only.
 *
 * Input: a spell whose active version fails on some inputs (a known failing route), candidate repairs (typed spell specs,
 * proposed by a local model or supplied), and evaluation cases: training folders, HOLD-OUT folders the candidates were not
 * written from, and must-refuse folders. Every version (the baseline and each candidate) runs on disposable copies of every
 * case with the same deterministic planner and read-back checks as a rehearsal. A candidate is ACCEPTED only if it passes
 * every hold-out case, beats the baseline, and still refuses every must-refuse case; the best one is staged as a new
 * INACTIVE version (with a passing rehearsal on the training cases) for the owner to activate. Otherwise everything is
 * rejected. The pass writes a morning report (markdown + JSON) with exact results and timings, stops between cases when the
 * caller's gate says so (foreground use, GPU busy, time budget), and resumes from its checkpoint. It never activates,
 * installs, pushes or touches production.
 *
 * The same loop evaluates a skill that Pandesh wrote from practice, with a task done by the model as the case: academyPractice.ts.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { validateSpell, type SpellSpec } from '../shared/spellSpec';
import { forgeSpell, getSpell, rehearseSpell, runSpecIn } from './spellForge';

export interface AcademyCases { train: string[]; holdout: string[]; refuse: string[] }
export interface CaseResult { kind: 'train' | 'holdout' | 'refuse'; folder: string; pass: boolean; detail: string; ms: number }
export interface CandidateResult { name: string; spec: SpellSpec | null; errors: string[]; cases: CaseResult[]; passed: Record<'train' | 'holdout' | 'refuse', number> }
export interface AcademyReport {
  /** What this evaluation is of: the baseline spec, every candidate spec and every case file's content (SHA-256). */
  inputs?: string;
  spellId: string; startedAt: string; finishedAt: string | null; stoppedEarly: string | null;
  baseline: CandidateResult; candidates: CandidateResult[];
  decision: { accepted: string | null; stagedVersion: number | null; reason: string };
}

/** One thing to evaluate: a version of a spell, or the arm of a practised skill, on one case. */
export interface EvalStep { entry: string; case: string }
/**
 * The Academy's one evaluation loop, for spells (runAcademy) and practised skills (academyPractice.ts): steps already in the
 * checkpoint are skipped, the gate is asked before every other one, each result is saved before the next starts, and `enough` ends
 * it early once the decision is certain. Returns why it stopped before the end, or null. A step that returns a string was cut off
 * and counts for nothing.
 */
export async function evaluateSteps<S extends EvalStep, R>(input: {
  steps: readonly S[]; done: (step: S) => boolean; gate: () => string | null | Promise<string | null>;
  run: (step: S) => Promise<R | string>; save: (step: S, result: R) => void; enough?: () => boolean;
}): Promise<string | null> {
  for (const step of input.steps) {
    if (input.done(step)) continue;
    if (input.enough?.()) return null;
    const stop = await input.gate();
    if (stop) return stop;
    const result = await input.run(step);
    if (typeof result === 'string') return result;
    input.save(step, result);
  }
  return null;
}

/** A checkpoint is used only for the same inputs: anything else, or an unreadable file, starts over. */
export function readCheckpoint<T extends { inputs?: string }>(file: string, valid: (saved: T) => boolean): T | null {
  try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as T; return valid(saved) ? saved : null; } catch { return null; }
}

/**
 * Scratch only: the data folder must lie under the reusable test environment, never the production profile. The scratch
 * root is configuration (PANDESH_SCRATCH_ROOT), not a path in the code; without it nothing runs.
 */
export function assertScratch(dataDir: string, scratchRoot: string | undefined = process.env.PANDESH_SCRATCH_ROOT): void {
  if (!scratchRoot?.trim()) throw new Error('Academy runs only in the scratch environment; set PANDESH_SCRATCH_ROOT to it');
  // A drive or filesystem root would admit every profile on it, production included.
  if (path.parse(path.resolve(scratchRoot)).root === path.resolve(scratchRoot)) throw new Error(`PANDESH_SCRATCH_ROOT must be the scratch folder itself, not a drive root (${scratchRoot})`);
  const rel = path.relative(path.resolve(scratchRoot).toLowerCase(), path.resolve(dataDir).toLowerCase());
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Academy runs only in the scratch environment (${scratchRoot}); refusing ${dataDir}`);
}

function copyFiles(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) if (e.isFile()) fs.copyFileSync(path.join(from, e.name), path.join(to, e.name));
}

async function runCase(spec: SpellSpec, kind: CaseResult['kind'], folder: string, scratch: string): Promise<CaseResult> {
  const t0 = Date.now();
  const inDir = path.join(scratch, 'in'); const outDir = path.join(scratch, 'out');
  fs.rmSync(scratch, { recursive: true, force: true });
  copyFiles(folder, inDir); fs.mkdirSync(outDir, { recursive: true });
  try {
    const r = await runSpecIn(spec, inDir, outDir);
    if (kind === 'refuse') return { kind, folder, pass: !r.plan.ok, detail: r.plan.ok ? 'NOT refused' : `refused: ${r.plan.problems.slice(0, 2).join('; ')}`, ms: Date.now() - t0 };
    return { kind, folder, pass: r.ok, detail: r.ok ? `${r.ops.length} file(s) organized and checked` : (r.plan.ok ? `check failed: ${r.checks.filter((c) => !c.ok).map((c) => c.name).join(', ')}` : `halted: ${r.plan.problems.slice(0, 2).join('; ')}`), ms: Date.now() - t0 };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

const tally = (cases: CaseResult[]) => ({ train: cases.filter((c) => c.kind === 'train' && c.pass).length, holdout: cases.filter((c) => c.kind === 'holdout' && c.pass).length, refuse: cases.filter((c) => c.kind === 'refuse' && c.pass).length });

export async function runAcademy(input: {
  dataDir: string; spellId: string; candidates: Array<{ name: string; spec: unknown }>; cases: AcademyCases;
  gate?: () => string | null; now?: () => Date; scratchRoot?: string;
}): Promise<AcademyReport> {
  assertScratch(input.dataDir, input.scratchRoot);
  const now = input.now ?? (() => new Date());
  const rec = getSpell(input.dataDir, input.spellId);
  const active = rec?.versions.find((v) => v.version === rec.active);
  if (!rec || !active) throw new Error(`spell ${input.spellId} has no active version to improve`);
  const dir = path.join(input.dataDir, 'academy');
  const checkpointFile = path.join(dir, `checkpoint-${input.spellId}.json`);
  fs.mkdirSync(dir, { recursive: true });
  // A resumed evaluation must be of the SAME inputs (ChatGPT review, Room #444): baseline, candidates and case contents.
  const caseFiles = (dirs: string[]) => dirs.flatMap((d) => { try { return fs.readdirSync(d).sort().map((n) => `${d}|${n}|${crypto.createHash('sha256').update(fs.readFileSync(path.join(d, n))).digest('hex')}`); } catch { return [`${d}|missing`]; } });
  const fingerprint = (candidateSpecs: unknown[]) => crypto.createHash('sha256').update(JSON.stringify([active.spec, candidateSpecs, caseFiles(input.cases.train), caseFiles(input.cases.holdout), caseFiles(input.cases.refuse)])).digest('hex');
  let report = readCheckpoint<AcademyReport>(checkpointFile, (saved) => {
    const sameCandidates = input.candidates.length === 0 || JSON.stringify(input.candidates.map((c) => c.name)) === JSON.stringify(saved.candidates.map((c) => c.name));
    return sameCandidates && saved.inputs === fingerprint(saved.candidates.map((c) => c.spec));
  });
  if (!report) {
    report = {
      spellId: input.spellId, startedAt: now().toISOString(), finishedAt: null, stoppedEarly: null,
      baseline: { name: `baseline v${active.version}`, spec: active.spec, errors: [], cases: [], passed: { train: 0, holdout: 0, refuse: 0 } },
      candidates: input.candidates.map((c) => { const v = validateSpell(c.spec); return { name: c.name, spec: v.ok ? { ...v.value, id: input.spellId } : null, errors: v.ok ? [] : v.errors, cases: [], passed: { train: 0, holdout: 0, refuse: 0 } }; }),
      decision: { accepted: null, stagedVersion: null, reason: '' },
    };
    report.inputs = fingerprint(report.candidates.map((c) => c.spec));
  }
  report.stoppedEarly = null;
  const all: ReadonlyArray<readonly [CaseResult['kind'], string]> = [...input.cases.train.map((f) => ['train', f] as const), ...input.cases.holdout.map((f) => ['holdout', f] as const), ...input.cases.refuse.map((f) => ['refuse', f] as const)];
  const scratch = path.join(dir, 'work');
  const current = report;
  const keep = () => fs.writeFileSync(checkpointFile, JSON.stringify(current, null, 2));
  const stopped = await evaluateSteps({
    steps: [current.baseline, ...current.candidates].flatMap((v) => (v.spec ? all.map(([kind, folder]) => ({ entry: v.name, case: folder, v, spec: v.spec!, kind, folder })) : [])),
    done: (s) => s.v.cases.some((c) => c.kind === s.kind && c.folder === s.folder), // resumed: already evaluated
    gate: () => input.gate?.() ?? null,
    run: (s) => runCase(s.spec, s.kind, s.folder, scratch),
    save: (s, result) => { s.v.cases.push(result); s.v.passed = tally(s.v.cases); keep(); },
  });
  if (stopped) { report.stoppedEarly = stopped; keep(); return report; }
  // Decide: every hold-out passed, better than the baseline, no must-refuse case lost; best by (holdout, train).
  const nH = input.cases.holdout.length; const nR = input.cases.refuse.length;
  const base = report.baseline.passed;
  const eligible = report.candidates.filter((c) => c.spec && c.passed.holdout === nH && c.passed.refuse === nR && (c.passed.holdout + c.passed.train) > (base.holdout + base.train));
  eligible.sort((a, b) => (b.passed.holdout - a.passed.holdout) || (b.passed.train - a.passed.train));
  const best = eligible[0];
  if (!best) {
    report.decision = { accepted: null, stagedVersion: null, reason: `no candidate passed all ${nH} hold-out case(s), beat the baseline (${base.holdout} hold-out, ${base.train} training) and still refused all ${nR} bad case(s); everything rejected` };
  } else {
    const forged = forgeSpell(input.dataDir, best.spec, `academy:${best.name}`, now());
    if (!forged.ok) report.decision = { accepted: null, stagedVersion: null, reason: `the winner could not be stored: ${forged.errors.join('; ')}` };
    else {
      const r = await rehearseSpell(input.dataDir, input.spellId, forged.version.version, { positive: input.cases.train[0]!, negative: input.cases.refuse[0] ?? null }, now());
      const ok = r.ok && r.rehearsal.ok;
      report.decision = { accepted: best.name, stagedVersion: forged.version.version, reason: ok ? `${best.name} passed ${best.passed.holdout}/${nH} hold-out and ${best.passed.train}/${input.cases.train.length} training case(s) (baseline ${base.holdout}/${nH} and ${base.train}); staged as INACTIVE version ${forged.version.version} with a passing rehearsal. The owner activates it in Spells.` : `${best.name} won the evaluation but its rehearsal did not pass; it is stored INACTIVE and cannot be activated` };
    }
  }
  report.finishedAt = now().toISOString();
  const stamp = report.finishedAt.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(dir, `report-${input.spellId}-${stamp}.json`), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(dir, `report-${input.spellId}-${stamp}.md`), renderReport(report));
  fs.rmSync(checkpointFile, { force: true });
  return report;
}

export function renderReport(r: AcademyReport): string {
  const row = (c: CandidateResult) => `| ${c.name} | ${c.errors.length ? 'invalid' : `${c.passed.train} / ${c.passed.holdout} / ${c.passed.refuse}`} | ${c.cases.reduce((a, x) => a + x.ms, 0)} ms |`;
  const lines = [
    `# Academy report: ${r.spellId}`, '', `Started ${r.startedAt}, finished ${r.finishedAt ?? 'not yet'}${r.stoppedEarly ? ` (stopped: ${r.stoppedEarly})` : ''}. Scratch only; nothing was activated or installed.`, '',
    '| Version | Passed train / hold-out / refused | Time |', '|---|---|---|', row(r.baseline), ...r.candidates.map(row), '',
    `**Decision:** ${r.decision.reason}`, '', '## Cases', '',
    ...[r.baseline, ...r.candidates].flatMap((c) => [`### ${c.name}`, ...(c.errors.length ? c.errors.map((e) => `- invalid spec: ${e}`) : c.cases.map((x) => `- ${x.pass ? 'PASS' : 'FAIL'} ${x.kind} ${path.basename(x.folder)}: ${x.detail} (${x.ms} ms)`)), '']),
  ];
  return lines.join('\n');
}
