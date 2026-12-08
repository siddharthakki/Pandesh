/**
 * Audit B-06 (stop-all): the owner's "Stop everything" is Core's persisted SAFE_MODE state, and every timed loop is paused while
 * it holds: a stopped tick reads and writes nothing, the state survives a restart, resume continues from the normal schedule,
 * and only the owner's host (never a model, tool or plain client) can enter or leave it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { createScheduledTask } from '../domain/scheduledTasks';
import { createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { ensureTaskOutcome, getTaskOutcome } from '../domain/taskOutcomes';
import { startScheduledTaskLoop } from '../runtime/scheduler';
import { startFollowUpCheckLoop } from '../runtime/followUpRoutine';
import { startBackgroundTaskLoop } from '../runtime/backgroundWorker';
import { startDevStoryLoop } from '../runtime/kandev/devStories';
import { startPandaBridgeLoop } from '../runtime/kandev/pandaBridge';
import { listNotifications } from '../domain/notificationOutbox';
import { LocalAutonomySecurityKernel, isEverythingStopped } from '../security/kernel';
import { startApiServer, type RunningApiServer } from '../api/server';
import { generateToken } from '../auth/token';

let dir: string;
let dbPath: string;
let db: CoreDatabase;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-stopall-'));
  dbPath = path.join(dir, 'core.db');
  db = openCoreDatabase(dbPath).db;
  LocalAutonomySecurityKernel.setInstance(null);
});
afterEach(() => {
  vi.useRealTimers();
  LocalAutonomySecurityKernel.setInstance(null);
  try { db.close(); } catch { /* already closed */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Every row of every table, as one string: if it is equal before and after, nothing was written. */
function fingerprint(d: CoreDatabase): string {
  const tables = d.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return tables.map((t) => `${t.name}:${JSON.stringify(d.all(`SELECT * FROM "${t.name}"`))}`).join('\n');
}
const stopNow = (d: CoreDatabase) => LocalAutonomySecurityKernel.getInstance(d).getSafeModeManager().enterSafeMode({ reason: 'test stop', actor: 'host:jarvis' });
const resumeNow = (d: CoreDatabase) => LocalAutonomySecurityKernel.getInstance(d).getSafeModeManager().exitSafeMode({ reason: 'test resume', actor: 'host:jarvis' });
const makeDue = (id: string) => db.run('UPDATE scheduled_tasks SET nextRunAt = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), id]);

describe('scheduler tick while stopped', () => {
  it('500 ticks write nothing and send nothing, across a close and reopen of the database, and resume runs the task from its normal schedule', async () => {
    vi.useFakeTimers();
    const task = createScheduledTask(db, { title: 'Daily note', instruction: 'write the note', dailyTime: '09:00', timezone: 'Europe/Berlin' });
    makeDue(task.id);
    const calls: string[] = [];
    const executor = {
      contextDefaults: () => ({ selectedModel: 'fake-model', selectedProvider: 'ollama' }),
      execute: async (attemptId: string) => { calls.push(attemptId); db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]); },
    };
    stopNow(db);
    const before = fingerprint(db);
    const stop1 = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000);
    await vi.advanceTimersByTimeAsync(500_000); // 500 one-second ticks (plus the 5 s start-up tick)
    stop1();
    expect(calls).toHaveLength(0);
    expect(listNotifications(db)).toHaveLength(0);
    expect(fingerprint(db)).toBe(before);

    // Core restarts: the database is closed and reopened, a new security kernel hydrates from it.
    db.close();
    LocalAutonomySecurityKernel.setInstance(null);
    db = openCoreDatabase(dbPath).db;
    expect(isEverythingStopped(db)).toBe(true);
    const reopened = fingerprint(db);
    expect(reopened).toBe(before);
    const stop2 = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000);
    await vi.advanceTimersByTimeAsync(500_000);
    stop2();
    expect(calls).toHaveLength(0);
    expect(listNotifications(db)).toHaveLength(0);
    expect(fingerprint(db)).toBe(reopened);
    // The paused task is neither advanced nor counted as missed.
    expect(db.get<{ nextRunAt: string; lastRunAt: string | null }>('SELECT nextRunAt, lastRunAt FROM scheduled_tasks WHERE id = ?', [task.id])?.lastRunAt).toBeNull();

    // Resume: one owner action; the due task now runs, once.
    resumeNow(db);
    expect(isEverythingStopped(db)).toBe(false);
    const stop3 = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000);
    await vi.advanceTimersByTimeAsync(20_000);
    stop3();
    expect(calls).toHaveLength(1);
  });
});

describe('every gated loop starts nothing while stopped and runs again after resume', () => {
  /** A database whose method calls are counted, so "it touched nothing" is a number, not a guess. */
  function counting(real: CoreDatabase): { proxy: CoreDatabase; calls: () => number; reset: () => void } {
    let n = 0;
    const proxy = new Proxy(real, {
      get(target, prop) {
        const value = (target as never)[prop];
        return typeof value === 'function' ? (...args: unknown[]) => { n += 1; return (value as (...a: unknown[]) => unknown).apply(target, args); } : value;
      },
    }) as CoreDatabase;
    return { proxy, calls: () => n, reset: () => { n = 0; } };
  }

  const loops: Array<{ name: string; start: (d: CoreDatabase) => () => void }> = [
    { name: 'follow-up check', start: (d) => startFollowUpCheckLoop(d, new EventBroadcaster(), 1_000, { cwd: dir }) },
    { name: 'background tasks', start: (d) => startBackgroundTaskLoop(d, new EventBroadcaster(), 1_000, { cwd: dir }) },
    { name: 'dev stories', start: (d) => startDevStoryLoop(d, undefined, 1_000) },
    { name: 'panda bridge', start: (d) => startPandaBridgeLoop({ db: d, kandev: {} as never, dataDir: dir, executor: {} as never, services: {} as never }, 1_000) },
  ];

  it.each(loops)('$name: zero database calls in 200 stopped ticks, work again after resume', async ({ start }) => {
    vi.useFakeTimers();
    const { proxy, calls, reset } = counting(db);
    stopNow(proxy);
    expect(isEverythingStopped(proxy)).toBe(true); // hydrates and caches the kernel for the counting database
    reset();
    const stop = start(proxy);
    await vi.advanceTimersByTimeAsync(200_000);
    expect(calls()).toBe(0);
    resumeNow(proxy);
    reset();
    await vi.advanceTimersByTimeAsync(20_000);
    stop();
    expect(calls()).toBeGreaterThan(0);
  });
});

describe('only the owner host can stop and resume (through the one Core route)', () => {
  const TOKEN = generateToken();
  const HOST = generateToken();
  let api: RunningApiServer;
  let baseUrl: string;
  let broadcaster: EventBroadcaster;
  beforeEach(async () => {
    broadcaster = new EventBroadcaster();
    api = await startApiServer({
      db, token: TOKEN, hostToken: HOST, broadcaster, dataDir: dir,
      coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 't', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
      onShutdown: () => {},
    });
    baseUrl = `http://127.0.0.1:${api.port}`;
  });
  afterEach(async () => { await api.close(); });
  const call = (p: string, method: string, headers: Record<string, string> = {}, body: unknown = {}) => fetch(`${baseUrl}${p}`, {
    method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'desktop', ...headers }, body: method === 'POST' ? JSON.stringify(body) : undefined,
  });

  it('a plain client and a model are refused on both routes; the host stops and resumes', async () => {
    expect((await call('/v1/security/safe-mode/enter', 'POST')).status).toBe(403);
    expect((await call('/v1/security/safe-mode/enter', 'POST', { 'X-Caller-Type': 'model' })).status).toBe(403);
    expect(isEverythingStopped(db)).toBe(false);

    const entered = await call('/v1/security/safe-mode/enter', 'POST', { 'X-Host-Token': HOST }, { reason: 'The owner pressed Stop everything' });
    expect(entered.status).toBe(200);
    expect(isEverythingStopped(db)).toBe(true);
    expect(await (await call('/v1/security/safe-mode/status', 'GET')).json()).toMatchObject({ active: true });

    // Neither a plain client nor a model (even one that holds the host token) can clear it.
    expect((await call('/v1/security/safe-mode/exit', 'POST')).status).toBe(403);
    expect((await call('/v1/security/safe-mode/exit', 'POST', { 'X-Caller-Type': 'model' })).status).toBe(403);
    expect(isEverythingStopped(db)).toBe(true);

    const exited = await call('/v1/security/safe-mode/exit', 'POST', { 'X-Host-Token': HOST }, { reason: 'The owner pressed Resume' });
    expect(exited.status).toBe(200);
    expect(isEverythingStopped(db)).toBe(false);
    expect(await (await call('/v1/security/safe-mode/status', 'GET')).json()).toMatchObject({ active: false });
  });

  it('Stop everything through the route broadcasts attempt_cancelled live, so the desktop ends the run (scratch S59)', async () => {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'R' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'Analyze each file', requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: 'corr_stopall_route' });
    const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop' });
    acquireFence(db, att.id, { owner: 'executor', actor: 'test' });
    db.run("UPDATE attempts SET status = 'running' WHERE id = ?", [att.id]);
    const published: Array<{ entityId: string; eventType: string }> = [];
    const original = broadcaster.publishRuntime.bind(broadcaster);
    broadcaster.publishRuntime = ((event: { entityId: string; eventType: string }) => { published.push(event); return original(event as never); }) as typeof broadcaster.publishRuntime;
    expect((await call('/v1/security/safe-mode/enter', 'POST', { 'X-Host-Token': HOST }, { reason: 'The owner pressed Stop everything' })).status).toBe(200);
    expect(published.some((e) => e.entityId === att.id && e.eventType === 'attempt_cancelled')).toBe(true);
  });
  it('a new request while stopped starts nothing: /v1/submit is refused and no request or attempt is created (scratch S59)', async () => {
    expect((await call('/v1/security/safe-mode/enter', 'POST', { 'X-Host-Token': HOST }, { reason: 'The owner pressed Stop everything' })).status).toBe(200);
    const before = db.get<{ n: number }>('SELECT COUNT(*) n FROM attempts')?.n;
    const refused = await call('/v1/submit', 'POST', { 'Idempotency-Key': 'stopall-submit-1' }, { conversationId: null, message: 'Create notes/while-stopped.txt containing exactly: no', requestedMode: 'baat_kar' });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(await refused.json())).toMatch(/Everything is stopped/);
    expect(db.get<{ n: number }>('SELECT COUNT(*) n FROM attempts')?.n).toBe(before);
  });
});

describe('Stop everything ends running attempts the way a Stop does', () => {
  it('a fenced running attempt becomes cancelled with cancelledAt and an attempt_cancelled event, so the desktop does not keep a ghost run (scratch S59)', () => {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'Analyze each file', requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: 'corr_stopall_attempt' });
    const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop' });
    acquireFence(db, att.id, { owner: 'executor', actor: 'test' });
    db.run("UPDATE attempts SET status = 'running' WHERE id = ?", [att.id]);
    stopNow(db);
    const row = db.get<{ status: string; cancelledAt: string | null; cancelRequestedAt: string | null }>('SELECT status, cancelledAt, cancelRequestedAt FROM attempts WHERE id = ?', [att.id]);
    expect(row?.status).toBe('cancelled');
    expect(row?.cancelledAt).toBeTruthy();
    expect(row?.cancelRequestedAt).toBeTruthy();
    const events = db.all<{ eventType: string }>("SELECT eventType FROM runtime_events WHERE entityId = ? ORDER BY rowid", [att.id]).map((e) => e.eventType);
    expect(events).toContain('attempt_cancelled');
  });

  it('no task record is left in_progress: two running attempts with open records are both closed as partial', () => {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T2' });
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: `task ${n}`, requestedMode: 'saath_kar', resolvedMode: 'saath_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `corr_stopall_outcome_${n}` });
      const att = createAttempt(db, { requestId: req.id, kind: 'saath_kar', actor: 'client:desktop' });
      acquireFence(db, att.id, { owner: `executor-${n}`, actor: 'test' });
      db.run("UPDATE attempts SET status = 'running' WHERE id = ?", [att.id]);
      ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: `task ${n}` });
      ids.push(att.id);
    }
    stopNow(db);
    const outcomes = ids.map((id) => getTaskOutcome(db, id)?.status);
    expect(outcomes).toEqual(['partial', 'partial']);
    expect(db.get<{ n: number }>("SELECT COUNT(*) n FROM task_outcomes WHERE status = 'in_progress'")?.n).toBe(0);
  });
});