// Self-checks for the live-acceptance gate logic. Run: node --test scripts/live-acceptance-gate.test.mjs
// (plain node:test; no Ollama, no Electron, no production access).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STARRED, SCRATCH_ONLY, LIVE_SUITE, SCRATCH_SUITE, EXTRA_SUITE, evaluateGate, isHarnessOnlyChange, recordPending, applyCheck, verdictsOf, journeySummary, STATUS_ACCEPTED, STATUS_PENDING } from './lib/live-acceptance-lib.mjs';

const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);
const installed = { commit: C1, build: 294 };
const row = (id, verdict = 'PASS') => ({ id: `X${id}`, auditId: id, verdict, ok: verdict === 'PASS' });
const liveFile = (runId, { commit = C1, build = 294, fail = [], skip = [], cleanupOk = true, restored = true, finished = '2026-12-07T10:00:00Z', mode = 'live-installed', fixtures = false } = {}) => ({
  name: `live-${runId}.json`, mtime: Date.parse(finished),
  data: { summary: { suite: LIVE_SUITE, mode, runId, finishedAt: finished, install: { commit, build }, fixtures, cleanup: { ok: cleanupOk }, safety: { productionRestored: restored } },
    results: STARRED.filter((id) => !SCRATCH_ONLY.includes(id) && !skip.includes(id)).map((id) => row(id, fail.includes(id) ? 'FAIL' : 'PASS')) },
});
const scratchFile = (name, { commit = C1, fail = [], dirty = false, finished = '2026-12-07T09:00:00Z' } = {}) => ({
  name, mtime: Date.parse(finished),
  data: { summary: { suite: SCRATCH_SUITE, commit, dirty, finishedAt: finished }, results: SCRATCH_ONLY.map((id) => row(id, fail.includes(id) ? 'FAIL' : 'PASS')) },
});

// Each live run pairs with its own scratch run (nearest finished at/after it, never reused), so tests supply two.
const scratchPair = (name, o = {}) => [scratchFile(name.replace('.json', '-1.json'), { finished: '2026-12-07T10:30:00Z', ...o }), scratchFile(name.replace('.json', '-2.json'), { finished: '2026-12-07T11:30:00Z', ...o })];

test('two live runs plus scratch results for the exact commit, 19 of 19: accepted', () => {
  const r = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2', { finished: '2026-12-07T11:00:00Z' }), ...scratchPair('s1.json')] });
  assert.equal(r.accepted, true);
  assert.equal(r.passBoth, 19);
  assert.equal(r.agree, 19);
});

test('18 of 19 is enough, 17 of 19 is not (agreement counted per scenario across both runs)', () => {
  const ok = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json', { fail: [59] })] });
  assert.equal(ok.passBoth, 18);
  assert.equal(ok.accepted, true);
  const no = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json', { fail: [59, 33] })] });
  assert.equal(no.passBoth, 17);
  assert.equal(no.accepted, false);
});

test('two runs that disagree do not count the scenario; agreeing on a failure never accepts', () => {
  const r = evaluateGate({ installed, files: [liveFile('r1', { fail: [10, 11] }), liveFile('r2', { fail: [10] }), ...scratchPair('s.json')] });
  assert.equal(r.passBoth, 17);
  assert.equal(r.agree, 18); // 10 agreed (both FAIL), 11 disagreed
  assert.equal(r.accepted, false);
  assert.equal(r.table.find((t) => t.id === 10).passBoth, false);
  assert.equal(r.table.find((t) => t.id === 11).agree, false);
});

test('a live run for another commit is ignored: exact installed commit is required', () => {
  const r = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2', { commit: C2 }), ...scratchPair('s.json')] });
  assert.equal(r.accepted, false);
  assert.equal(r.rejected.length, 1);
  assert.match(r.rejected[0].why, /installed is aaaaaaaa/);
  assert.match(r.problems.join(' '), /need two live runs/);
});

test('a live run against another build number, with a fixture, without cleanup or without a normal restart is refused', () => {
  for (const bad of [{ build: 293 }, { fixtures: true }, { cleanupOk: false }, { restored: false }, { mode: 'scratch' }]) {
    const r = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2', bad), ...scratchPair('s.json')] });
    assert.equal(r.accepted, false, JSON.stringify(bad));
    assert.equal(r.rejected.length, 1, JSON.stringify(bad));
  }
});

test('aborted and development-subset runs are refused', () => {
  for (const extra of [{ aborted: 'busy' }, { subset: ['L01'] }]) {
    const bad = liveFile('r2'); Object.assign(bad.data.summary, extra);
    const r = evaluateGate({ installed, files: [liveFile('r1'), bad, ...scratchPair('s.json')] });
    assert.equal(r.accepted, false);
    assert.equal(r.rejected.length, 1);
  }
});

test('the same run counted twice is not two runs', () => {
  const r = evaluateGate({ installed, files: [liveFile('same'), { ...liveFile('same'), name: 'copy.json' }, ...scratchPair('s.json')] });
  assert.equal(r.accepted, false);
  assert.match(r.problems.join(' '), /found 1/);
});

test('refuses without any result file', () => {
  const r = evaluateGate({ installed, files: [] });
  assert.equal(r.accepted, false);
  assert.match(r.problems.join(' '), /no result files exist/);
});

test('missing scratch results leave S33 and S59 MISSING, which is not a pass', () => {
  const r = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2')] });
  assert.equal(r.passBoth, 17);
  assert.equal(r.accepted, false);
  assert.equal(r.table.find((t) => t.id === 33).run1, 'MISSING');
});

test('scratch results must be exact-commit, or differ only in harness/scripts/docs; dirty scratch runs are refused', () => {
  const drift = (a, b) => a === C1 && b === C2; // C2 differs from the installed commit in harness files only
  const ok = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json', { commit: C2 })], harnessOnlyDrift: drift });
  assert.equal(ok.accepted, true);
  const strict = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json', { commit: C2 })] });
  assert.equal(strict.accepted, false);
  const product = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json', { commit: C2 })], harnessOnlyDrift: () => false });
  assert.equal(product.accepted, false);
  const dirty = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json', { dirty: true })] });
  assert.equal(dirty.accepted, false);
});

test('a scenario recorded as ERROR is not a pass; PASS needs both verdict and ok', () => {
  const v = verdictsOf({ results: [{ auditId: 1, verdict: 'PASS', ok: false }, { auditId: 2, verdict: 'ERROR', ok: false }, { auditId: 3, verdict: 'PASS', ok: true }, { auditId: 99, verdict: 'PASS', ok: true }] });
  assert.equal(v.get(1), 'ERROR');
  assert.equal(v.get(2), 'ERROR');
  assert.equal(v.get(3), 'PASS');
  assert.equal(v.has(99), false);
});

test('harness-only change detection', () => {
  assert.equal(isHarnessOnlyChange(['acceptance/live-acceptance/installed-path.mjs', 'scripts/x.mjs', 'docs/a.md']), true);
  assert.equal(isHarnessOnlyChange(['acceptance/a.mjs', 'core/runtime/x.ts']), false);
  assert.equal(isHarnessOnlyChange(['apps/desktop/src/main.ts']), false);
});

test('state: pending is recorded, accepted is not demoted by recording pending again', () => {
  const t = '2026-12-07T12:00:00Z';
  const p = recordPending(null, installed, t);
  assert.equal(p.status, STATUS_PENDING);
  assert.equal(recordPending(p, installed, 'later').since, t);
  const good = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json')] });
  const acc = applyCheck(p, installed, good, t);
  assert.equal(acc.status, STATUS_ACCEPTED);
  assert.equal(recordPending(acc, installed, 'later').status, STATUS_ACCEPTED);
  // a new build (new commit) starts pending again
  assert.equal(recordPending(acc, { commit: C2, build: 295 }, 'later').status, STATUS_PENDING);
  const bad = evaluateGate({ installed, files: [] });
  assert.equal(applyCheck(p, installed, bad, t).status, STATUS_PENDING);
});

test('CLI: refuses (exit 2) without a result file, records pending (exit 3), never accepts on its own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-gate-'));
  try {
    fs.writeFileSync(path.join(dir, 'build-identity.json'), JSON.stringify({ commit: C1, buildNumber: 294 }));
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'live-acceptance-gate.mjs');
    const common = ['--install', dir, '--live-dir', path.join(dir, 'live'), '--scratch-dir', path.join(dir, 'scratch'), '--state', path.join(dir, 'state.json'), '--json'];
    const none = spawnSync(process.execPath, [script, ...common], { encoding: 'utf8' });
    assert.equal(none.status, 2);
    assert.match(none.stdout, /no readable result file/);
    const pend = spawnSync(process.execPath, [script, ...common, '--record-pending'], { encoding: 'utf8' });
    assert.equal(pend.status, 3);
    assert.match(pend.stdout, /pending live acceptance/);
    const st = spawnSync(process.execPath, [script, ...common, '--status'], { encoding: 'utf8' });
    assert.equal(st.status, 3);
    // two valid live runs + scratch results on disk -> accepted (exit 0) and recorded
    fs.mkdirSync(path.join(dir, 'live')); fs.mkdirSync(path.join(dir, 'scratch'));
    fs.writeFileSync(path.join(dir, 'live', 'a.json'), JSON.stringify(liveFile('r1').data));
    fs.writeFileSync(path.join(dir, 'live', 'b.json'), JSON.stringify(liveFile('r2').data));
    for (const [n, fin] of [['s1.json', '2026-12-07T10:30:00Z'], ['s2.json', '2026-12-07T11:30:00Z']]) fs.writeFileSync(path.join(dir, 'scratch', n), JSON.stringify(scratchFile(n, { finished: fin }).data));
    const ok = spawnSync(process.execPath, [script, ...common], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const st2 = spawnSync(process.execPath, [script, ...common, '--status'], { encoding: 'utf8' });
    assert.equal(st2.status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('non-gated extra scenarios (gated:false) never change the gate, in a separate file or inside a live file', () => {
  const extraRow = (id, auditId, verdict = 'PASS') => ({ id, auditId, gated: false, verdict, ok: verdict === 'PASS' });
  // 1) an extras-only result file (its own suite) is ignored: two real runs still decide, a failing extra changes nothing
  const extrasFile = { name: 'extras-x.json', mtime: Date.parse('2026-12-07T12:00:00Z'), data: { summary: { suite: EXTRA_SUITE, runId: 'e1', finishedAt: '2026-12-07T12:00:00Z', install: { commit: C1, build: 294 }, cleanup: { ok: true }, safety: { productionRestored: true } }, results: [extraRow('CTX', 'CTX', 'FAIL'), extraRow('VOL1', 'VOL1'), extraRow('MON1', 'MON1', 'UNVERIFIABLE')] } };
  const base = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json')] });
  const withExtras = evaluateGate({ installed, files: [liveFile('r1'), liveFile('r2'), ...scratchPair('s.json'), extrasFile] });
  assert.equal(withExtras.accepted, base.accepted);
  assert.equal(withExtras.passBoth, base.passBoth);
  assert.equal(withExtras.rejected.length, 0, 'an extras file is not a rejected live file, it is simply not read');
  // 2) an extras-only file can never stand in for a live run
  const alone = evaluateGate({ installed, files: [liveFile('r1'), extrasFile, ...scratchPair('s.json')] });
  assert.equal(alone.accepted, false);
  // 3) a gated:false row inside a live file is skipped even if its auditId were a starred number
  const v = verdictsOf({ results: [{ auditId: 1, gated: false, verdict: 'PASS', ok: true }, { auditId: 'CTX', gated: false, verdict: 'PASS', ok: true }, { auditId: 2, verdict: 'PASS', ok: true }] });
  assert.equal(v.has(1), false);
  assert.equal(v.has(2), true);
  assert.equal(v.size, 1);
  // 4) a PASS extras row does not rescue a failing gated scenario
  const failing = liveFile('r1', { fail: [1, 2] }); failing.data.results.push(extraRow('CTX', 'CTX'));
  const r2 = liveFile('r2', { fail: [1, 2] });
  assert.equal(evaluateGate({ installed, files: [failing, r2, ...scratchPair('s.json')] }).accepted, false);
});

test('each live run pairs with a DISTINCT scratch run (nearest after it, never reused); the pairing is reported', () => {
  const r1 = liveFile('r1', { finished: '2026-12-07T10:00:00Z' }); const r2 = liveFile('r2', { finished: '2026-12-07T12:00:00Z' });
  const s1 = scratchFile('s-round1.json', { finished: '2026-12-07T10:30:00Z', fail: [33] });
  const s2 = scratchFile('s-round2.json', { finished: '2026-12-07T12:30:00Z' });
  const g = evaluateGate({ installed, files: [r1, r2, s2, s1] });
  const row33 = g.table.find((t) => t.id === 33);
  assert.equal(row33.run2, 'FAIL'); assert.equal(row33.run1, 'PASS'); // run1 = newer live run, run2 = older assert.equal(row33.passBoth, false);
  assert.deepEqual(g.runs.map((r) => r.scratchFile.file), ['s-round2.json', 's-round1.json']);
  assert.notEqual(g.runs[0].scratchFile.file, g.runs[1].scratchFile.file);
  // a single scratch file can serve only one run; the other run's S33/S59 stay MISSING (not a pass)
  const one = evaluateGate({ installed, files: [r1, r2, s1] });
  assert.ok(['MISSING'].includes(one.table.find((t) => t.id === 59).run1) || ['MISSING'].includes(one.table.find((t) => t.id === 59).run2));
  // a scratch result that finished before the live run is not "after" it
  const before = evaluateGate({ installed, files: [r1, r2, scratchFile('early.json', { finished: '2026-12-07T09:00:00Z' })] });
  assert.equal(before.table.find((t) => t.id === 33).run1, 'MISSING');
});

test('journeys: executed ones are counted, manual and not-available are listed apart and never pass', () => {
  const jr = (id, verdict) => ({ id, auditId: Number(id.slice(1)), gated: false, verdict, ok: verdict === 'PASS' });
  const f = { name: 'extras-1.json', mtime: 1, data: { summary: { suite: EXTRA_SUITE, mode: 'live-installed', finishedAt: '2026-12-19T10:00:00Z', install: { commit: C1 }, fixtures: false }, results: [jr('J01', 'PASS'), jr('J02', 'FAIL'), jr('J06', 'MANUAL'), jr('J18', 'NOT-AVAILABLE')] } };
  const s = journeySummary({ installed, files: [f] });
  assert.equal(s.executed, 2); assert.equal(s.pass, 1); assert.deepEqual(s.notPass, ['J02:FAIL']);
  assert.deepEqual(s.manual, ['J06']); assert.deepEqual(s.notAvailable, ['J18']);
  const other = journeySummary({ installed: { commit: C2, build: 1 }, files: [f] });
  assert.equal(other.executed, 0);
  // journeys never change the L gate
  assert.equal(verdictsOf({ results: [jr('J01', 'PASS')] }).size, 0);
});
