/** A scheduled run survives a crash or restart at any point, is never repeated after an effect, and an idle tick writes nothing (2026-12-22). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { settleAttemptsOnBoot } from '../domain/bootReconciliation';
import { acquireFence } from '../domain/fence';
import { transitionAttempt } from '../domain/attempts';
import { cancelScheduledTask, createScheduledTask, setScheduledTaskEnabled } from '../domain/scheduledTasks';
import { claimScheduledRuns, waitingRunLines, waitingRuns } from '../domain/scheduledRuns';
import { createGrant, grantContentDigest, recordGrantUse, scheduledTaskOfAttempt } from '../domain/routineWriteGrants';
import { listNotifications } from '../domain/notificationOutbox';
import { MODEL_WAIT_MS, startScheduledTaskLoop } from '../runtime/scheduler';

const NO_MODEL = 'm timed out loading after 180 s: the local model server is busy or out of GPU memory';
type Behaviour = 'no-model' | 'ok' | 'hang';
let dir: string; let db: CoreDatabase; let ran: string[]; let mode: Behaviour; let tools: string[]; let handTo: ((id: string) => void) | null; let stop: (() => void) | null;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-22T06:59:00Z')); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-scheddur-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; ran = []; mode = 'no-model'; tools = []; handTo = null; stop = null;
});
afterEach(() => { stop?.(); vi.useRealTimers(); vi.restoreAllMocks(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const executor = { contextDefaults: () => ({ selectedModel: 'm', selectedProvider: 'ollama' }), activeCount: () => 0, execute: async (id: string) => {
  ran.push(id);
  if (handTo) return handTo(id);
  const mine = mode;
  if (mine === 'hang') {
    const fence = acquireFence(db, id, { owner: 'core:executor:1', actor: 'test', leaseMs: 120_000 });
    transitionAttempt(db, id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  }
  tools.forEach((t, i) => db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, ?, '{}', 'succeeded', ?)", [`t${ran.length}-${i}`, id, t, new Date().toISOString()]));
  if (mine === 'hang') return new Promise<void>(() => { /* the process dies with it */ });
  db.run('UPDATE attempts SET status = ?, failureReason = ? WHERE id = ?', [mine === 'ok' ? 'completed' : 'failed', mine === 'ok' ? null : NO_MODEL, id]);
} };
const begin = () => { stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 30_000, { cwd: dir }); };
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** What a crash or a restart does: this process is gone, the file stays, the next one settles what was left and starts its loop. */
const restart = (offForMs = 0) => { stop?.(); db.close(); vi.setSystemTime(Date.now() + offForMs); db = openCoreDatabase(path.join(dir, 'core.db')).db; settleAttemptsOnBoot(db); begin(); };
const daily = () => createScheduledTask(db, { title: 'Briefing', instruction: 'Give me my briefing.', dailyTime: '07:00', timezone: 'UTC' });
const once = () => createScheduledTask(db, { title: 'Once', instruction: 'Tell me the news.', runAt: '2026-12-22T07:00:00.000Z', timezone: 'UTC' });
const told = () => listNotifications(db, 100).filter((n) => /^sched-/.test(n.sourceId));
const runs = () => db.all<{ status: string }>("SELECT status FROM routine_runs WHERE routine = 'instruction'").map((r) => r.status);

describe('a job that worked', () => {
  it('tells what it found, once per run, and not again after a restart or in hundreds of ticks', async () => {
    daily(); mode = 'ok'; tools = ['web_research'];
    handTo = (id) => { db.run('UPDATE attempts SET status = ? WHERE id = ?', ['completed', id]); const c = db.get<{ c: string }>('SELECT r.conversationId AS c FROM requests r JOIN attempts a ON a.requestId = r.id WHERE a.id = ?', [id])!.c;
      db.run("INSERT INTO conversation_messages (id, conversationId, role, content, createdAt) VALUES (?, ?, 'assistant', '**Two mails** need you today.', ?)", [`m-${id}`, c, new Date().toISOString()]); };
    begin(); await pass(120_000); expect(ran).toHaveLength(1); expect(told()).toMatchObject([{ kind: 'routine_report', title: 'Briefing', body: 'Two mails need you today.' }]);
    await pass(300 * 30_000); restart(); await pass(300 * 30_000); expect(told()).toHaveLength(1);
  });
});

describe('a restart while a run waits for its model', () => {
  it.each([['daily', daily], ['one-time', once]] as const)('%s: the wait is kept, the run happens once and nothing is reported', async (_name, make) => {
    make(); begin(); await pass(120_000); expect(ran).toHaveLength(1);
    mode = 'ok'; restart(); await pass(60_000); expect(ran).toHaveLength(1); // not before its time
    await pass(MODEL_WAIT_MS); expect(ran).toHaveLength(2); expect(runs()).toEqual(['succeeded']); expect(told()).toEqual([]);
    await pass(3 * MODEL_WAIT_MS); expect(ran).toHaveLength(2);
  });
  it('the tries are counted across restarts, and the last failure is reported once', async () => {
    daily(); begin(); await pass(120_000);
    for (let i = 0; i < 5; i += 1) { restart(); await pass(MODEL_WAIT_MS + 60_000); }
    expect(ran).toHaveLength(3); expect(told()).toHaveLength(1); expect(runs()).toEqual(['failed']);
  });
  it('Pandesh stayed off until it was too late: not run, reported once', async () => {
    daily(); begin(); await pass(120_000); restart(7 * 3_600_000); await pass(120_000); restart(); await pass(120_000);
    expect(ran).toHaveLength(1); expect(told()).toHaveLength(1); expect(told()[0].body).toContain('the model was not available'); expect(runs()).toEqual(['failed']);
  });
});

describe('a crash at another moment', () => {
  it('right after the occurrence was claimed: it still runs, once', async () => {
    once(); vi.setSystemTime(new Date('2026-12-22T07:00:10Z')); claimScheduledRuns(db, new Date(), () => {}); expect(ran).toEqual([]);
    mode = 'ok'; restart(); await pass(120_000); expect(ran).toHaveLength(1); expect(runs()).toEqual(['succeeded']);
  });
  it('while it was only looking things up: done again, nothing reported', async () => {
    daily(); mode = 'hang'; tools = ['update_task_outcome', 'request_tools', 'get_briefing_data', 'gmail_search']; begin(); await pass(120_000); expect(ran).toHaveLength(1);
    mode = 'ok'; restart(); await pass(180_000); expect(ran).toHaveLength(2); expect(runs()).toEqual(['succeeded']); expect(told()).toEqual([]);
  });
  it.each(['write_file', 'operate_act', 'some_new_tool'])('after %s: never repeated, reported once', async (tool) => {
    daily(); mode = 'hang'; tools = ['read_file', tool]; begin(); await pass(120_000);
    mode = 'ok'; restart(); await pass(180_000); restart(); await pass(180_000);
    expect(ran).toHaveLength(1); expect(told()).toHaveLength(1); expect(told()[0].title).toContain('was interrupted'); expect(runs()).toEqual(['failed']);
  });
  it('a run that crashes Pandesh every time stops after its tries', async () => {
    daily(); mode = 'hang'; begin(); await pass(120_000);
    for (let i = 0; i < 6; i += 1) { restart(); await pass(180_000); }
    expect(ran).toHaveLength(3); expect(told()).toHaveLength(1);
  });
});

describe('cancelled during the wait', () => {
  it.each([['daily', daily], ['one-time', once]] as const)('%s: not tried again, also not after a restart', async (_name, make) => {
    const t = make(); begin(); await pass(120_000); expect(waitingRunLines(db, (s) => s)).toHaveLength(1);
    cancelScheduledTask(db, t.id); expect(waitingRunLines(db, (s) => s)).toEqual([]);
    mode = 'ok'; restart(); await pass(3 * MODEL_WAIT_MS); expect(ran).toHaveLength(1); expect(runs()).toEqual(['skipped']); expect(told()).toEqual([]);
  });
  it('a routine switched off and on again within the wait keeps its try', async () => {
    const t = daily(); begin(); await pass(120_000); setScheduledTaskEnabled(db, t.id, false); setScheduledTaskEnabled(db, t.id, true);
    mode = 'ok'; await pass(MODEL_WAIT_MS); expect(ran).toHaveLength(2);
  });
});

describe('a run handed to another model', () => {
  const handOver = (first: string, to: 'completed' | 'failed') => { // what the executor leaves: both attempts ended, the second continues the first
    const id = `${first}_2`;
    db.run("UPDATE attempts SET status = 'failed', failureReason = 'The model completed the turn without generating a reply' WHERE id = ?", [first]);
    const cols = db.all<{ name: string }>('PRAGMA table_info(attempts)').map((c) => c.name);
    db.run(`INSERT INTO attempts (${cols.join(', ')}) SELECT ${cols.map((c) => (c === 'id' ? '?' : c === 'predecessorAttemptId' ? '?' : c === 'status' ? '?' : c === 'attemptNumber' ? 'attemptNumber + 1' : c)).join(', ')} FROM attempts WHERE id = ?`, [...cols.filter((c) => ['id', 'predecessorAttemptId', 'status'].includes(c)).map((c) => ({ id, predecessorAttemptId: first, status: to })[c as 'id']), first]);
  };
  it.each([['completed', 'succeeded', 0], ['failed', 'failed', 1]] as const)('the second one %s: the run is %s', async (to, status, notices) => {
    daily(); handTo = (id) => handOver(id, to); begin(); await pass(120_000); await pass(3 * MODEL_WAIT_MS);
    expect(ran).toHaveLength(1); expect(runs()).toEqual([status]); expect(told()).toHaveLength(notices);
  });
  it.each([['still right', 'ok', []], ['no longer right', 'changed', ['sched-verify']]] as const)('what the FIRST one wrote under the standing permission is checked on disk: %s', async (_name, onDisk, kinds) => {
    const ws = path.join(dir, 'ws'); fs.mkdirSync(ws); const file = path.join(ws, 'daily.txt');
    const t = createScheduledTask(db, { title: 'Daily', instruction: 'Write ok to daily.txt.', dailyTime: '07:00', timezone: 'UTC', model: 'm', scope: { workspaceRoot: ws, workspaceAccess: 'read_write' } });
    const grant = createGrant(db, { taskId: t.id, grantedBy: 'host:test' });
    handTo = (id) => {
      db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES ('w1', ?, 'write_file', '{}', 'succeeded', ?)", [id, new Date().toISOString()]);
      recordGrantUse(db, { grantId: grant.id, taskId: t.id, attemptId: id, path: file, contentDigest: grantContentDigest('ok'), contentBytes: 2, readbackMatched: true });
      fs.writeFileSync(file, onDisk); handOver(id, 'completed');
    };
    begin(); await pass(120_000);
    expect(runs()).toEqual(['succeeded']); expect(told().map((n) => n.sourceId.split(':')[0])).toEqual(kinds);
    expect(db.get<{ c: string }>('SELECT finalCheck AS c FROM routine_write_grant_uses')?.c).toBe(onDisk === 'ok' ? 'match' : 'changed_after_write');
  });
});

describe('identity and idleness', () => {
  it('keys come from the due time, and a repeat still belongs to its task (its standing write permission)', async () => {
    const t = daily(); begin(); await pass(120_000 + MODEL_WAIT_MS);
    const keys = db.all<{ k: string }>('SELECT idempotencyKey AS k FROM requests ORDER BY createdAt').map((r) => r.k);
    const due = Date.parse('2026-12-22T07:00:00Z');
    expect(keys).toEqual([`sched:${t.id}:${due}`, `sched:${t.id}:${due}:try2`]);
    expect(ran.map((id) => scheduledTaskOfAttempt(db, id))).toEqual([t.id, t.id]);
  });
  it.each(['waiting', 'finished'])('hundreds of ticks and a restart with a %s run write nothing', async (state) => {
    if (state === 'finished') mode = 'ok';
    daily(); begin(); await pass(120_000);
    if (state === 'waiting') db.run("UPDATE routine_runs SET detailJson = json_set(detailJson, '$.notBefore', '2026-12-22T12:30:00.000Z') WHERE status = 'waiting'");
    const dump = () => JSON.stringify(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map(({ name }) => { try { return [name, db.all(`SELECT * FROM "${name}"`)]; } catch { return [name]; } }));
    const before = dump(); const changes = () => db.get<{ n: number }>('SELECT total_changes() AS n')!.n;
    const n = changes(); await pass(300 * 30_000); expect(changes()).toBe(n);
    restart(); await pass(60_000); const m = changes(); await pass(300 * 30_000); expect(changes()).toBe(m);
    expect(dump()).toBe(before); expect(waitingRuns(db)).toHaveLength(state === 'waiting' ? 1 : 0);
  });
});
