import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { claimDueScheduledTasks } from '../domain/scheduledTasks';
import {
  ACADEMY_MAX_ATTEMPTS, ACADEMY_MAX_DEFERRALS, ACADEMY_ROUTINE, academyLines, academyNightId, academyRefusal, academySchedule,
  ensureAcademySchedule, runAcademyRoutine, setAcademyEnabled, type AcademyDeps,
} from '../runtime/academyRoutine';
import { renderOperationsSection } from '../runtime/operationsBriefing';

let dir: string; let scratch: string; let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academy-'));
  scratch = path.join(dir, 'PandeshP0Dev'); fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(scratch, 'academy-nightly.json'), JSON.stringify({ repoPath: dir, spellId: 's1', casesFile: 'c.json' }));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => { db.close?.(); fs.rmSync(dir, { recursive: true, force: true }); });

const mk = () => ensureAcademySchedule(db, { PANDESH_SCRATCH_ROOT: scratch })!;
const deps = (over: Partial<AcademyDeps> & { calls?: { n: number } } = {}): AcademyDeps => ({
  readiness: () => ({ idle: true, reasons: [] }), gpuBusy: () => null,
  run: async () => { if (over.calls) over.calls.n++; return { ok: true, stoppedEarly: null, summary: 'Academy: 1 candidate(s) tried. everything rejected' }; },
  ...over,
});
const snapshot = () => JSON.stringify([db.all('SELECT * FROM academy_runs'), db.all('SELECT id, nextRunAt, lastRunAt, enabled FROM scheduled_tasks'), db.all('SELECT * FROM notification_outbox')]);

describe('academy nightly routine', () => {
  it('is on by default, created once, and the off switch works (and stays off)', () => {
    const t = mk();
    expect(t.routine).toBe(ACADEMY_ROUTINE); expect(t.enabled).toBe(true); expect(t.dailyTime).toBe('03:00');
    mk(); expect(db.all('SELECT id FROM scheduled_tasks WHERE routine = ?', [ACADEMY_ROUTINE])).toHaveLength(1);
    expect(setAcademyEnabled(db, false)).toBe(true);
    expect(academySchedule(db)!.enabled).toBe(false);
    mk(); expect(academySchedule(db)!.enabled).toBe(false); // restart does not re-enable
    expect(claimDueScheduledTasks(db, new Date(Date.now() + 3 * 86_400_000), () => undefined)).toHaveLength(0);
  });

  it('KARKEDIKHA_ACADEMY=off creates no schedule', () => {
    expect(ensureAcademySchedule(db, { KARKEDIKHA_ACADEMY: 'off' })).toBeNull();
    expect(academySchedule(db)).toBeNull();
  });

  it('refuses anything outside the scratch root or inside a production profile', () => {
    expect(academyRefusal(path.join(scratch, 'profile'), scratch, undefined)).toBeNull();
    expect(academyRefusal('C:\\Users\\x\\AppData\\Local\\KarkeDikha\\desktop', scratch, undefined)).toMatch(/scratch/);
    expect(academyRefusal(path.join(scratch, 'profile'), scratch, path.join(scratch, 'profile'))).toMatch(/production/);
    expect(academyRefusal(path.join('C:\\', 'x'), 'C:\\', undefined)).toBeTruthy();
  });

  it('a task whose scratch root is production is refused once, runs nothing, and stays refused', async () => {
    const t = mk(); db.run('UPDATE scheduled_tasks SET scopeJson = ? WHERE id = ?', [JSON.stringify({ scratchRoot: 'C:\\Users\\x\\AppData\\Local\\KarkeDikha' }), t.id]);
    const calls = { n: 0 }; const task = academySchedule(db)!; const now = new Date('2026-12-20T01:30:00Z');
    expect((await runAcademyRoutine(db, { task, deps: deps({ calls }), now })).action).toBe('refused');
    const snap = snapshot();
    for (let i = 0; i < 200; i++) await runAcademyRoutine(db, { task, deps: deps({ calls }), now });
    expect(calls.n).toBe(0); expect(snapshot()).toBe(snap);
  });

  it('hundreds of ticks and a restart in one night: exactly one run, nothing written after done, report in the briefing', async () => {
    const task = mk(); const calls = { n: 0 }; const now = new Date('2026-12-20T01:30:00Z');
    expect((await runAcademyRoutine(db, { task, deps: deps({ calls }), now })).action).toBe('done');
    const snap = snapshot();
    for (let i = 0; i < 300; i++) await runAcademyRoutine(db, { task, deps: deps({ calls }), now: new Date(now.getTime() + i * 60_000) });
    db.close?.(); db = openCoreDatabase(path.join(dir, 'core.db')).db; // restart
    mk();
    for (let i = 0; i < 300; i++) await runAcademyRoutine(db, { task: academySchedule(db)!, deps: deps({ calls }), now: new Date(now.getTime() + i * 60_000) });
    expect(calls.n).toBe(1);
    expect(snapshot()).toBe(snap);
    expect(db.get<{ night: string; status: string; report: string }>('SELECT * FROM academy_runs')).toMatchObject({ night: 'academy:2026-12-20', status: 'done' });
    expect(academyLines(db, '2000-01-01T00:00:00Z')[0]).toContain('everything rejected');
    expect(renderOperationsSection(db, dir, '2000-01-01T00:00:00Z')).toContain('Academy');
    // the next night is a new id and runs once
    const next = new Date('2026-12-21T01:30:00Z');
    expect(academyNightId(task, next)).toBe('academy:2026-12-21');
    await runAcademyRoutine(db, { task, deps: deps({ calls }), now: next }); expect(calls.n).toBe(2);
  });

  it('a busy PC or busy GPU defers a bounded number of times, then skips the night and stops writing', async () => {
    const task = mk(); const calls = { n: 0 }; const now = new Date('2026-12-20T01:30:00Z');
    const busy = deps({ calls, readiness: () => ({ idle: false, reasons: ['a message was sent 2 minutes ago'] }) });
    for (let i = 0; i < ACADEMY_MAX_DEFERRALS - 1; i++) expect((await runAcademyRoutine(db, { task, deps: busy, now })).action).toBe('deferred');
    expect((await runAcademyRoutine(db, { task, deps: busy, now })).action).toBe('skipped:busy');
    const snap = snapshot();
    for (let i = 0; i < 300; i++) await runAcademyRoutine(db, { task, deps: busy, now });
    expect(calls.n).toBe(0); expect(snapshot()).toBe(snap);
    const gpu = deps({ calls, gpuBusy: () => 'GPU busy (90 %)' });
    expect((await runAcademyRoutine(db, { task, deps: gpu, now: new Date('2026-12-21T01:30:00Z') })).action).toBe('deferred');
    expect(calls.n).toBe(0);
  });

  it('a failing run is retried at most the limit, then a failed state stops it', async () => {
    const task = mk(); let n = 0; const now = new Date('2026-12-20T01:30:00Z');
    const bad = deps({ run: async () => { n++; return { ok: false, error: 'boom' }; } });
    for (let i = 0; i < 300; i++) await runAcademyRoutine(db, { task, deps: bad, now });
    expect(n).toBe(ACADEMY_MAX_ATTEMPTS);
    expect(db.get<{ status: string }>('SELECT status FROM academy_runs')!.status).toBe('failed');
    const snap = snapshot(); await runAcademyRoutine(db, { task, deps: bad, now }); expect(snapshot()).toBe(snap);
  });

  it('a run in progress (or crashed mid-run) is not duplicated within the run limit, and a stale one is retried', async () => {
    const task = mk(); const calls = { n: 0 }; const now = new Date('2026-12-20T01:30:00Z');
    db.run(`INSERT INTO academy_runs (night, taskId, status, attempts, startedAt) VALUES ('academy:2026-12-20', ?, 'running', 1, ?)`, [task.id, now.toISOString()]);
    for (let i = 0; i < 50; i++) await runAcademyRoutine(db, { task, deps: deps({ calls }), now: new Date(now.getTime() + 60_000) });
    expect(calls.n).toBe(0);
    await runAcademyRoutine(db, { task, deps: deps({ calls }), now: new Date(now.getTime() + 4 * 3_600_000) });
    expect(calls.n).toBe(1);
  });

  it('unconfigured scratch (no academy-nightly.json) is skipped once and nothing runs', async () => {
    fs.rmSync(path.join(scratch, 'academy-nightly.json'));
    const task = mk(); const calls = { n: 0 }; const now = new Date('2026-12-20T01:30:00Z');
    expect((await runAcademyRoutine(db, { task, deps: deps({ calls }), now })).action).toBe('skipped:not_configured');
    const snap = snapshot(); for (let i = 0; i < 100; i++) await runAcademyRoutine(db, { task, deps: deps({ calls }), now });
    expect(calls.n).toBe(0); expect(snapshot()).toBe(snap);
  });
});
