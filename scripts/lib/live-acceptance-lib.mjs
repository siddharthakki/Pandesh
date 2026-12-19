// Pure logic for the live-acceptance gate (scripts/live-acceptance-gate.mjs). No I/O except where a function says so,
// so scripts/live-acceptance-gate.test.mjs can drive every rule with plain objects.
//
// Result files it understands:
//  - live runs   (acceptance/live-acceptance/installed-path.mjs): summary.suite = 'first-mission-step1-live-acceptance',
//                summary.mode = 'live-installed', summary.install.commit = the commit read from E:\Pandesh\build-identity.json
//  - scratch runs (acceptance/live-eval/desktop-path.mjs, S33 and S59): summary.suite = 'first-mission-step1-owner-smoke',
//                summary.commit = the repository HEAD the scratch instance was built from
import fs from 'node:fs';
import path from 'node:path';

/** Audit scenario ids (Part 5 of the 2026-12-06 master audit) that make up the gated acceptance scenarios: the 20 starred ones
 * minus 5 (Open Zoom), removed by the owner on 2026-12-08 because Zoom is not installed on this PC. */
export const STARRED = [1, 2, 3, 6, 7, 9, 10, 11, 12, 13, 14, 17, 22, 28, 33, 34, 36, 53, 59];
/** The two scenarios that are destructive or fault-injecting and therefore only ever run on the scratch instance. */
export const SCRATCH_ONLY = [33, 59];
export const LIVE_SUITE = 'first-mission-step1-live-acceptance';
export const SCRATCH_SUITE = 'first-mission-step1-owner-smoke';
/** Non-gated extra scenarios (CTX, APP*, PRINT, NAS*, VOL*, MON*, MEDIA*). A result file with this suite is never read by the gate. */
export const EXTRA_SUITE = 'first-mission-step1-live-extras';
export const DEFAULT_MIN_AGREE = 18; // one miss allowed out of 19
export const STATUS_PENDING = 'pending live acceptance';
export const STATUS_ACCEPTED = 'accepted';

/** Paths whose changes cannot alter the behaviour of an installed build (harness, scripts, docs only). */
const HARNESS_ONLY = /^(acceptance\/|scripts\/|docs\/|\.gitignore$)/;
export function isHarnessOnlyChange(files) {
  return files.every((f) => HARNESS_ONLY.test(String(f).replace(/\\/g, '/')));
}

/** The gated verdicts of one result file, keyed by audit id. Anything other than an exact PASS is not a pass. */
export function verdictsOf(file) {
  const out = new Map();
  for (const r of file?.results ?? []) {
    const id = Number(r?.auditId);
    if (r?.gated === false) continue; // extras never count toward the gate, whatever their id
    if (!STARRED.includes(id)) continue;
    // A scenario recorded twice in one file (should not happen) counts as the worse verdict.
    const v = r.verdict === 'PASS' && r.ok === true ? 'PASS' : (r.verdict === 'FAIL' ? 'FAIL' : 'ERROR');
    if (out.get(id) === 'FAIL' || out.get(id) === 'ERROR') continue;
    out.set(id, v);
  }
  return out;
}

/**
 * Why a LIVE result file may not be used for `installed` ({ commit, build }), or null if it is valid.
 * Exact commit: the file records the commit it read from the installed build's own identity file.
 */
export function liveFileProblem(file, installed) {
  const s = file?.summary;
  if (!s || s.suite !== LIVE_SUITE) return 'not a live-acceptance result file';
  if (s.mode !== 'live-installed') return `mode is ${s.mode}, not live-installed`;
  if (!s.install?.commit || s.install.commit !== installed.commit) return `ran against commit ${String(s.install?.commit ?? '?').slice(0, 8)}, installed is ${installed.commit.slice(0, 8)}`;
  if (installed.build != null && s.install.build !== installed.build) return `ran against build ${s.install.build}, installed is ${installed.build}`;
  if (s.fixtures) return 'the run used a fixture';
  if (!s.cleanup || s.cleanup.ok !== true) return 'the run did not clean up its test entries';
  if (s.safety?.productionRestored !== true) return 'production was not put back to a normal launch';
  if (!s.runId) return 'no runId';
  if (s.aborted) return `the run was aborted: ${String(s.aborted).slice(0, 80)}`;
  if (s.subset) return 'a development subset run (LIVE_ONLY) cannot count';
  return null;
}

/**
 * Why a SCRATCH result file may not be used, or null. Exact commit, or a commit that differs only in harness/scripts/docs
 * (`harnessOnlyDrift(fromCommit, toCommit)` answers that from git; absent = exact commit required).
 */
export function scratchFileProblem(file, installed, harnessOnlyDrift) {
  const s = file?.summary;
  if (!s || s.suite !== SCRATCH_SUITE) return 'not a scratch-suite result file';
  if (s.dirty) return 'the scratch run came from a dirty tree';
  if (!s.commit) return 'no commit recorded';
  if (s.commit !== installed.commit) {
    if (!harnessOnlyDrift) return `ran at commit ${s.commit.slice(0, 8)}, installed is ${installed.commit.slice(0, 8)}`;
    let drift = false;
    try { drift = harnessOnlyDrift(installed.commit, s.commit) === true; } catch { drift = false; }
    if (!drift) return `ran at commit ${s.commit.slice(0, 8)}, which differs from installed ${installed.commit.slice(0, 8)} in product code`;
  }
  return null;
}

/**
 * Evaluate the gate. `files` = [{ name, mtime, data }]. Needs two valid live runs; each run is combined with the newest valid
 * scratch result for each scratch-only scenario. Two runs "agree" on a scenario when both record the same verdict; the build is
 * accepted only when at least `minAgree` scenarios are PASS in BOTH runs (agreeing on a failure never accepts a build).
 */
export function evaluateGate({ installed, files, minAgree = DEFAULT_MIN_AGREE, harnessOnlyDrift }) {
  const problems = [];
  const live = [];
  const scratch = [];
  const rejected = [];
  for (const f of files) {
    const suite = f.data?.summary?.suite;
    if (suite === LIVE_SUITE) {
      const p = liveFileProblem(f.data, installed);
      if (p) rejected.push({ file: f.name, why: p }); else live.push(f);
    } else if (suite === SCRATCH_SUITE) {
      const p = scratchFileProblem(f.data, installed, harnessOnlyDrift);
      if (p) rejected.push({ file: f.name, why: p }); else scratch.push(f);
    }
  }
  const byNewest = (a, b) => Date.parse(b.data.summary.finishedAt ?? 0) - Date.parse(a.data.summary.finishedAt ?? 0) || b.mtime - a.mtime;
  live.sort(byNewest); scratch.sort(byNewest);
  if (files.length === 0) problems.push('no result files exist');
  // Two DIFFERENT runs: distinct runIds.
  const runs = []; const seen = new Set();
  for (const f of live) { if (seen.has(f.data.summary.runId)) continue; seen.add(f.data.summary.runId); runs.push(f); if (runs.length === 2) break; }
  if (runs.length < 2) problems.push(`need two live runs for commit ${installed.commit.slice(0, 8)}, found ${runs.length}`);

  // Each live run pairs with its OWN scratch run (S33/S59): the nearest valid scratch result finished at or after that live run,
  // never reused by the other run. Runs are paired oldest first so the earlier live run gets the earlier scratch result.
  const fin = (x) => Date.parse(x.data.summary.finishedAt ?? 0) || x.mtime;
  const usedScratch = new Set();
  const ordered = [...runs].sort((x, y) => fin(x) - fin(y));
  const pairing = new Map();
  for (const r of ordered) {
    const cand = scratch.filter((x) => !usedScratch.has(x.name) && fin(x) >= fin(r)).sort((x, y) => fin(x) - fin(y))[0] ?? null;
    if (cand) usedScratch.add(cand.name);
    pairing.set(r.name, cand);
  }
  const perRun = runs.map((r) => {
    const v = verdictsOf(r.data);
    const used = [];
    const s = pairing.get(r.name);
    for (const id of SCRATCH_ONLY) {
      if (v.has(id) || !s) continue;
      const sv = verdictsOf(s.data);
      if (sv.has(id)) { v.set(id, sv.get(id)); used.push({ id, file: s.name, commit: s.data.summary.commit, finishedAt: s.data.summary.finishedAt ?? null }); }
    }
    return { file: r.name, runId: r.data.summary.runId, finishedAt: r.data.summary.finishedAt ?? null, verdicts: v, scratchUsed: used, scratchFile: s ? { file: s.name, commit: s.data.summary.commit, finishedAt: s.data.summary.finishedAt ?? null } : null };
  });

  const table = STARRED.map((id) => {
    const a = perRun[0]?.verdicts.get(id) ?? 'MISSING';
    const b = perRun[1]?.verdicts.get(id) ?? 'MISSING';
    return { id, run1: a, run2: b, agree: a !== 'MISSING' && a === b, passBoth: a === 'PASS' && b === 'PASS' };
  });
  const agree = table.filter((t) => t.agree).length;
  const passBoth = table.filter((t) => t.passBoth).length;
  const accepted = runs.length === 2 && problems.length === 0 && passBoth >= minAgree;
  if (runs.length === 2 && passBoth < minAgree) problems.push(`only ${passBoth} of ${STARRED.length} scenarios pass in both runs (need ${minAgree}); ${agree} agree`);
  return { accepted, minAgree, passBoth, agree, total: STARRED.length, problems, rejected, runs: perRun.map((r) => ({ file: r.file, runId: r.runId, finishedAt: r.finishedAt, scratchFile: r.scratchFile, scratchUsed: r.scratchUsed })), table };
}

/** Read every *.json result file in the given directories (never throws; unreadable files are reported by name). */
export function readResultFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && n !== 'acceptance-state.json'); } catch { continue; }
    for (const n of names) {
      const full = path.join(dir, n);
      try { files.push({ name: full, mtime: fs.statSync(full).mtimeMs, data: JSON.parse(fs.readFileSync(full, 'utf8')) }); } catch { files.push({ name: full, mtime: 0, data: null }); }
    }
  }
  return files;
}

/** State file: which installed build is accepted, which is still waiting. One small JSON object, rewritten atomically. */
export function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
export function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}
/** A build's state never moves from accepted back to pending by itself: recording pending for the same commit is a no-op. */
export function recordPending(prev, { build, commit }, nowIso) {
  if (prev && prev.commit === commit && prev.status === STATUS_ACCEPTED) return prev;
  if (prev && prev.commit === commit && prev.status === STATUS_PENDING) return prev;
  return { schema: 1, build, commit, status: STATUS_PENDING, since: nowIso, acceptedAt: null, lastCheck: null };
}
export function applyCheck(prev, installed, result, nowIso) {
  const base = prev && prev.commit === installed.commit ? prev : { schema: 1, build: installed.build, commit: installed.commit, status: STATUS_PENDING, since: nowIso, acceptedAt: null, lastCheck: null };
  const lastCheck = { at: nowIso, accepted: result.accepted, passBoth: result.passBoth, agree: result.agree, total: result.total, problems: result.problems, runs: result.runs };
  if (result.accepted) return { ...base, status: STATUS_ACCEPTED, acceptedAt: base.acceptedAt ?? nowIso, lastCheck };
  // A build that was accepted stays accepted only if this check also holds; a failing re-check is recorded but does not demote silently.
  return { ...base, status: base.status === STATUS_ACCEPTED ? STATUS_ACCEPTED : STATUS_PENDING, lastCheck };
}

/**
 * Journeys J01..J23 (acceptance/live-acceptance/journeys.mjs), reported next to the gate and NEVER part of it.
 * Counts only EXECUTED journeys (a real verdict); MANUAL and NOT-AVAILABLE are listed separately and are never a pass.
 * Per journey the newest finished run for the installed commit wins; aborted, fixture and non-matching files are ignored.
 */
export const JOURNEY_NOT_EXECUTED = ['MANUAL', 'NOT-AVAILABLE'];
export function journeySummary({ installed, files }) {
  const latest = new Map();
  for (const f of files) {
    const s = f.data?.summary;
    if (!s || (s.suite !== LIVE_SUITE && s.suite !== EXTRA_SUITE) || s.mode !== 'live-installed' || s.fixtures || s.aborted) continue;
    if (s.install?.commit !== installed.commit) continue;
    const at = Date.parse(s.finishedAt ?? 0) || f.mtime || 0;
    for (const r of f.data.results ?? []) {
      if (!/^J\d{2}$/.test(String(r?.id))) continue;
      const prev = latest.get(r.id);
      if (!prev || at >= prev.at) latest.set(r.id, { at, verdict: String(r.verdict ?? 'ERROR'), file: f.name });
    }
  }
  const rows = [...latest.entries()].sort(([a], [b]) => a.localeCompare(b));
  const executed = rows.filter(([, v]) => !JOURNEY_NOT_EXECUTED.includes(v.verdict));
  return {
    executed: executed.length,
    pass: executed.filter(([, v]) => v.verdict === 'PASS').length,
    notPass: executed.filter(([, v]) => v.verdict !== 'PASS').map(([id, v]) => `${id}:${v.verdict}`),
    manual: rows.filter(([, v]) => v.verdict === 'MANUAL').map(([id]) => id),
    notAvailable: rows.filter(([, v]) => v.verdict === 'NOT-AVAILABLE').map(([id]) => id),
    gated: false,
    note: 'journeys are reported only; they never change the accepted/pending state',
  };
}
