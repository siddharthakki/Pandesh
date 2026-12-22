/**
 * Academy nightly improvement as a built-in scheduled routine (routine 'academy_nightly').
 *
 * ON by default: Core creates the schedule once (03:00 Europe/Berlin) unless the owner switched it off. Off switch: disable
 * the task (setAcademyEnabled(db, false)) or start Core with KARKEDIKHA_ACADEMY=off; an owner-disabled task is never re-enabled.
 *
 * Safety: the pass runs scripts/academy/nightly.mjs as a child process, against the SCRATCH slot only (PANDESH_SCRATCH_ROOT,
 * default D:\PandeshP0Dev). A data folder outside the scratch root, or Core's own profile, is refused. It runs only when Core
 * is idle (the same readiness signal as the deploy guard) and the GPU is not busy. It prepares evidence and an INACTIVE
 * staged version; it never activates, merges or changes production code.
 *
 * Background-routine rules: one ledger row per night (`academy:<YYYY-MM-DD>`, table academy_runs). The report and the done
 * state are written by ONE statement (+ notification) in one transaction. Retries and deferrals are bounded; a terminal state
 * (done, failed, skipped, refused) is looked up first and a repeat tick writes nothing.
 */
import { detectGpuFresh, type GpuInfo } from './hardwareCapacity';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { createScheduledTask, listRoutineTasks, type ScheduledTaskRecord } from '../domain/scheduledTasks';
import { enqueueNotification } from '../domain/notificationOutbox';
import { assertScratch } from './academy';
import { findIntegrationHome, integrationCandidates } from '../shared/localIntegrations';

export const ACADEMY_ROUTINE = 'academy_nightly';
export const ACADEMY_MAX_ATTEMPTS = 3;
export const ACADEMY_MAX_DEFERRALS = 8;
export const ACADEMY_RUN_LIMIT_MS = 3 * 3_600_000;
const DEFER_MS = 30 * 60_000;
/** The scratch slot: PANDESH_SCRATCH_ROOT, local-integrations.json, or the developer layout, found by its Academy config. */
const defaultScratch = (): string => findIntegrationHome('scratch', 'academy-nightly.json') ?? integrationCandidates('scratch')[0] ?? '';

export interface AcademyNightlyConfig { repoPath: string; spellId: string; casesFile: string; minutes?: number; propose?: boolean; model?: string }
export interface AcademyRunResult { ok: boolean; stoppedEarly?: string | null; summary?: string; error?: string }
export interface AcademyDeps {
  readiness: () => { idle: boolean; reasons: string[] };
  gpuBusy: () => string | null | Promise<string | null>;
  run: (input: { config: AcademyNightlyConfig; dataDir: string; scratchRoot: string }) => Promise<AcademyRunResult>;
}

type Row = { night: string; status: string; attempts: number; deferrals: number; startedAt: string | null };
const TERMINAL = new Set(['done', 'failed', 'skipped', 'refused']);

export function academySchedule(db: CoreDatabase): ScheduledTaskRecord | null { return listRoutineTasks(db, ACADEMY_ROUTINE)[0] ?? null; }

/** Creates the schedule once (on by default). Never touches an existing row, so an owner-disabled Academy stays off. */
export function ensureAcademySchedule(db: CoreDatabase, env: NodeJS.ProcessEnv = process.env): ScheduledTaskRecord | null {
  if (/^(off|0|false|no)$/i.test(env.KARKEDIKHA_ACADEMY ?? '')) return academySchedule(db);
  const existing = academySchedule(db);
  if (existing) return existing;
  return createScheduledTask(db, {
    title: 'Academy nightly improvement',
    instruction: 'Run the Academy improvement pass on the scratch environment and prepare a morning report.',
    dailyTime: '03:00', timezone: 'Europe/Berlin', routine: ACADEMY_ROUTINE,
    purpose: 'Scratch environment only; reports evidence and stages inactive versions; never changes production.',
    scope: { scratchRoot: env.PANDESH_SCRATCH_ROOT?.trim() || defaultScratch() },
  });
}

export function setAcademyEnabled(db: CoreDatabase, enabled: boolean): boolean {
  const t = academySchedule(db);
  if (!t) return false;
  db.run('UPDATE scheduled_tasks SET enabled = ?, updatedAt = ? WHERE id = ? AND enabled != ?', [enabled ? 1 : 0, new Date().toISOString(), t.id, enabled ? 1 : 0]);
  return true;
}

export function academyNightId(task: { timezone: string }, now: Date): string {
  return `academy:${new Intl.DateTimeFormat('en-CA', { timeZone: task.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)}`;
}

const getRow = (db: CoreDatabase, night: string) => db.get<Row>('SELECT night, status, attempts, deferrals, startedAt FROM academy_runs WHERE night = ?', [night]);

function readConfig(scratchRoot: string): AcademyNightlyConfig | null {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(scratchRoot, 'academy-nightly.json'), 'utf8')) as Partial<AcademyNightlyConfig>;
    if (typeof c.repoPath !== 'string' || typeof c.spellId !== 'string' || typeof c.casesFile !== 'string') return null;
    return { repoPath: c.repoPath, spellId: c.spellId, casesFile: c.casesFile, minutes: c.minutes, propose: c.propose, model: c.model };
  } catch { return null; }
}

const within = (parent: string, child: string) => { const r = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase()); return !r.startsWith('..') && !path.isAbsolute(r); };

/** Why this data folder may not be used, or null. Scratch root only; never Core's own profile or a KarkeDikha profile. */
export function academyRefusal(dataDir: string, scratchRoot: string, productionDataDir: string | undefined): string | null {
  try { assertScratch(dataDir, scratchRoot); } catch (e) { return e instanceof Error ? e.message : String(e); }
  if (productionDataDir && (within(productionDataDir, dataDir) || within(dataDir, productionDataDir))) return 'the data folder overlaps the production profile';
  if (/karkedikha/i.test(dataDir) || /karkedikha/i.test(scratchRoot)) return 'the data folder looks like a production profile';
  return null;
}

function finish(db: CoreDatabase, task: ScheduledTaskRecord, night: string, status: 'done' | 'failed' | 'skipped' | 'refused', detail: string, report: string | null, notify: boolean): void {
  const at = new Date().toISOString();
  db.transaction(() => {
    db.run(`INSERT INTO academy_runs (night, taskId, status, attempts, deferrals, startedAt, finishedAt, detail, report) VALUES (?, ?, ?, 0, 0, NULL, ?, ?, ?)
            ON CONFLICT(night) DO UPDATE SET status = excluded.status, finishedAt = excluded.finishedAt, detail = excluded.detail, report = excluded.report`, [night, task.id, status, at, detail.slice(0, 500), report]);
    db.run('UPDATE scheduled_tasks SET lastRunAt = ?, updatedAt = ? WHERE id = ?', [at, at, task.id]);
    if (notify) enqueueNotification(db, { kind: 'routine_report', sourceId: night, title: 'Academy: nightly pass finished', body: detail.slice(0, 300) });
  });
}

function rearm(db: CoreDatabase, task: ScheduledTaskRecord, ms: number, now: Date): void {
  db.run('UPDATE scheduled_tasks SET nextRunAt = ?, updatedAt = ? WHERE id = ?', [new Date(now.getTime() + ms).toISOString(), now.toISOString(), task.id]);
}

export async function runAcademyRoutine(db: CoreDatabase, input: { task: ScheduledTaskRecord; deps: AcademyDeps; productionDataDir?: string; now?: Date }): Promise<{ action: string }> {
  const { task, deps } = input;
  const now = input.now ?? new Date();
  const night = academyNightId(task, now);
  const row = getRow(db, night);
  if (row && TERMINAL.has(row.status)) return { action: 'noop:' + row.status };
  if (row?.status === 'running' && row.startedAt && now.getTime() - Date.parse(row.startedAt) < ACADEMY_RUN_LIMIT_MS) return { action: 'noop:running' };
  if (row && row.attempts >= ACADEMY_MAX_ATTEMPTS) { finish(db, task, night, 'failed', `stopped after ${row.attempts} attempts`, null, true); return { action: 'failed:attempts' }; }

  const scratchRoot = String((task.scope as { scratchRoot?: unknown } | null)?.scratchRoot ?? '').trim() || defaultScratch();
  const dataDir = path.join(scratchRoot, 'profile');
  const refusal = academyRefusal(dataDir, scratchRoot, input.productionDataDir);
  if (refusal) { finish(db, task, night, 'refused', `refused: ${refusal}`, null, true); return { action: 'refused' }; }
  const config = readConfig(scratchRoot);
  if (!config) { finish(db, task, night, 'skipped', `not configured: ${path.join(scratchRoot, 'academy-nightly.json')} (repoPath, spellId, casesFile) is missing`, null, false); return { action: 'skipped:not_configured' }; }

  const readiness = deps.readiness();
  const busy = !readiness.idle ? `Pandesh is busy (${readiness.reasons[0] ?? 'unknown'})` : await deps.gpuBusy();
  if (busy) {
    if ((row?.deferrals ?? 0) + 1 >= ACADEMY_MAX_DEFERRALS) { finish(db, task, night, 'skipped', `skipped tonight: ${busy}`, null, false); return { action: 'skipped:busy' }; }
    db.run(`INSERT INTO academy_runs (night, taskId, status, attempts, deferrals) VALUES (?, ?, 'deferred', 0, 1) ON CONFLICT(night) DO UPDATE SET deferrals = deferrals + 1, status = 'deferred'`, [night, task.id]);
    rearm(db, task, DEFER_MS, now);
    return { action: 'deferred' };
  }

  db.run(`INSERT INTO academy_runs (night, taskId, status, attempts, deferrals, startedAt) VALUES (?, ?, 'running', 1, 0, ?) ON CONFLICT(night) DO UPDATE SET status = 'running', attempts = attempts + 1, startedAt = excluded.startedAt`, [night, task.id, now.toISOString()]);
  let result: AcademyRunResult;
  try { result = await deps.run({ config, dataDir, scratchRoot }); } catch (e) { result = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  if (result.ok && !result.stoppedEarly) {
    finish(db, task, night, 'done', result.summary ?? 'pass completed', result.summary ?? '', true);
    return { action: 'done' };
  }
  const attempts = (getRow(db, night)?.attempts ?? 1);
  if (attempts >= ACADEMY_MAX_ATTEMPTS) { finish(db, task, night, 'failed', `failed: ${result.error ?? result.stoppedEarly ?? 'unknown'}`, null, true); return { action: 'failed' }; }
  db.run(`UPDATE academy_runs SET status = 'retry', detail = ? WHERE night = ?`, [String(result.error ?? result.stoppedEarly ?? 'stopped').slice(0, 500), night]);
  rearm(db, task, 60 * 60_000, now);
  return { action: 'retry' };
}

/** Real runner: scripts/academy/nightly.mjs as a child process with the scratch root in its environment. */
export const spawnAcademyRunner: AcademyDeps['run'] = ({ config, dataDir, scratchRoot }) => new Promise((resolve) => {
  const script = path.join(config.repoPath, 'scripts', 'academy', 'nightly.mjs');
  if (!fs.existsSync(script)) { resolve({ ok: false, error: `no academy script at ${script}` }); return; }
  const env: NodeJS.ProcessEnv = { ...process.env, PANDESH_SCRATCH_ROOT: scratchRoot };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = ['--import', 'tsx', script, '--data', dataDir, '--spell', config.spellId, '--cases', config.casesFile, '--minutes', String(config.minutes ?? 120), ...(config.propose ? ['--propose'] : []), ...(config.model ? ['--model', config.model] : [])];
  const child = spawn(process.execPath, args, { cwd: config.repoPath, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
  child.stderr.on('data', (c: Buffer) => { err += c.toString('utf8'); });
  const timer = setTimeout(() => child.kill(), ACADEMY_RUN_LIMIT_MS);
  child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
  child.on('close', (code) => {
    clearTimeout(timer);
    if (code !== 0) { resolve({ ok: false, error: (err.trim().split(/\r?\n/).pop() || `exit ${code}`).slice(0, 300) }); return; }
    try {
      const j = JSON.parse(out.slice(out.indexOf('{'))) as { stoppedEarly: string | null; baseline: number | { train?: number }; candidates: Array<{ name: string }>; decision: { accepted: string | null; stagedVersion: number | null; reason: string } };
      resolve({ ok: true, stoppedEarly: j.stoppedEarly, summary: `Academy: ${j.candidates.length} candidate(s) tried. ${j.decision.reason}`.slice(0, 600) });
    } catch { resolve({ ok: false, error: 'the Academy pass printed no readable result' }); }
  });
});

/**
 * Is someone else working on the card? Enough free memory: no. Little free memory: yes, unless a local model that Pandesh talks to
 * is what fills it AND the card is idle. A game, ComfyUI or a render beside the loaded model keeps the card busy, so practice
 * still gives way to it; a loaded model that nobody is using no longer stops every pass (2026-12-22: it always did).
 * Read through hardwareCapacity (one GPU authority; gpuAuthorityFixes test). The driver's figure trails by about a second, so a
 * busy reading is asked again twice. Unknown reading = not busy, like nightly.mjs.
 */
export const ACADEMY_MIN_FREE_VRAM_MB = 6 * 1024;
export const ACADEMY_IDLE_UTILIZATION = 30;
export async function gpuBusyWith(input: { read: () => Promise<GpuInfo | null>; modelLoaded: () => Promise<boolean>; sleep?: (ms: number) => Promise<void> }): Promise<string | null> {
  let gpu = await input.read();
  if (!gpu || gpu.freeVramMb >= ACADEMY_MIN_FREE_VRAM_MB) return null;
  const free = `${Math.round(gpu.freeVramMb / 1024)} GB free`;
  if (gpu.utilization === undefined || !(await input.modelLoaded())) return `GPU busy (${free})`;
  for (let i = 0; i < 2 && (gpu?.utilization ?? 0) >= ACADEMY_IDLE_UTILIZATION; i++) { await (input.sleep ?? ((ms) => new Promise((r) => { setTimeout(r, ms); })))(1_200); gpu = await input.read(); }
  return (gpu?.utilization ?? 0) >= ACADEMY_IDLE_UTILIZATION ? `GPU busy (${free}, ${gpu!.utilization} % in use)` : null;
}
/** A model is loaded on one of the local engines Pandesh uses. An engine that does not answer counts as empty. */
async function localModelLoaded(): Promise<boolean> {
  const c = getActiveInferenceCoordinator();
  if (!c) return false;
  const lists = await Promise.all(c.engineIds().map((id) => Promise.race([c.engine(id)?.resident().catch(() => undefined), new Promise<undefined>((r) => { setTimeout(() => r(undefined), 3_000).unref?.(); })])));
  return lists.some((l) => (l?.length ?? 0) > 0);
}
export function defaultGpuBusy(): Promise<string | null> { return gpuBusyWith({ read: detectGpuFresh, modelLoaded: localModelLoaded }); }

/** The briefing's "Pandesh at work" lines: nights that finished since the last brief. */
export function academyLines(db: CoreDatabase, sinceIso: string): string[] {
  let rows: Array<{ night: string; status: string; detail: string | null }> = [];
  try { rows = db.all('SELECT night, status, detail FROM academy_runs WHERE finishedAt > ? ORDER BY finishedAt ASC', [sinceIso]); } catch { return []; }
  return rows.map((r) => `- Academy (${r.night.slice(8)}): ${r.status === 'done' ? '' : `${r.status}. `}${r.detail ?? ''}`.trim());
}
