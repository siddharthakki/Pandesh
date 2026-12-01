/**
 * Build 237: the deploy idle guard asks the running Core (GET /v1/core/update-readiness), the same signal the updater and
 * the installer read. Busy for a recent user message, a running attempt with a live owner (however long it has been
 * quiet), an outside worker's live lease, an open tool call, a running mission or a scheduled task about to fire; idle
 * for a "running" row nobody owns any more. Fails closed when Core cannot be asked.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { startApiServer, type RunningApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import { createConversation, appendMessage } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { acquireFence } from '../domain/fence';
import { transitionAttempt } from '../domain/attempts';

const TOKEN = generateToken();
let dir: string; let dataDir: string; let db: CoreDatabase; let api: RunningApiServer; let n = 0;
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-guard-'));
  dataDir = path.join(dir, 'KarkeDikha', 'desktop');
  fs.mkdirSync(dataDir, { recursive: true });
  db = openCoreDatabase(path.join(dataDir, 'core.db')).db;
  api = await startApiServer({
    db, token: TOKEN, broadcaster: new EventBroadcaster(), dataDir,
    coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 'guard-test', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir }),
    onShutdown: () => {},
  });
  fs.writeFileSync(path.join(dataDir, 'core.json'), JSON.stringify({ pid: process.pid, port: api.port }));
  fs.writeFileSync(path.join(dataDir, 'core.token'), TOKEN);
});
afterEach(async () => { await api.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Old enough that nothing counts as recent: the person spoke an hour ago, the event log is quiet. */
function quietPast() {
  db.run('UPDATE runtime_events SET createdAt = ?', [iso(60)]);
  db.run("UPDATE conversation_messages SET createdAt = ? WHERE role = 'user'", [iso(60)]);
  db.run('UPDATE attempts SET createdAt = ?', [iso(60)]);
}

function guard(env: Record<string, string> = {}): Promise<{ busy: boolean; reasons: string[] }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', path.join(process.cwd(), 'scripts', 'deploy-guard.mjs')], { env: { ...process.env, KARKEDIKHA_DESKTOP_DATA_DIR: '', LOCALAPPDATA: dir, ...env } });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.on('error', reject);
    child.on('close', () => { try { resolve(JSON.parse(stdout.trim().split('\n').pop()!)); } catch (e) { reject(e); } });
  });
}

function runningAttempt(owner: string, leaseMs = 120_000): string {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
  const r = submitRequest(db, {
    clientId: 'test-client', currentMessage: 'Keep working', requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `corr-${++n}`, toolPermissionPolicy: {}, selectedProvider: 'ollama', selectedModel: 'zeta:1b',
  });
  const fence = acquireFence(db, r.attempt.id, { owner, actor: 'test', leaseMs });
  transitionAttempt(db, r.attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  return r.attempt.id;
}

describe('deploy idle guard (one signal: Core\'s update-readiness)', () => {
  it('is idle when nothing happened for an hour', async () => {
    quietPast();
    expect(await guard()).toEqual({ busy: false, reasons: [] });
  });

  it('is busy for a user message in the last 5 minutes', async () => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
    appendMessage(db, conv.id, { role: 'user', content: 'hello', actor: 'user' });
    db.run('UPDATE runtime_events SET createdAt = ?', [iso(60)]);
    expect((await guard()).reasons.join()).toMatch(/user message/);
  });

  it('a "running" row a gone Core left behind does not block; an outside worker with a live lease does, however quiet', async () => {
    const orphan = runningAttempt('core:executor:999999');
    db.run('UPDATE attempts SET updatedAt = ? WHERE id = ?', [iso(40), orphan]);
    quietPast();
    expect(await guard()).toEqual({ busy: false, reasons: [] });
    const outside = runningAttempt('kd-worker');
    db.run('UPDATE attempts SET updatedAt = ? WHERE id = ?', [iso(40), outside]);
    quietPast();
    const g = await guard();
    expect(g.busy).toBe(true);
    expect(g.reasons.join()).toMatch(new RegExp(`${outside}.*outside worker kd-worker`));
  });

  it('is busy for a running mission and a scheduled task about to fire', async () => {
    quietPast();
    db.run('PRAGMA foreign_keys = OFF');
    db.run("INSERT INTO missions (id, conversationId, parentAttemptId, clientId, objective, status, createdAt, updatedAt) VALUES ('m1', 'c', 'a', 'x', 'o', 'running', ?, ?)", [iso(3), iso(3)]);
    const cols = db.all<{ name: string; notnull: number; dflt_value: unknown }>("PRAGMA table_info('scheduled_tasks')");
    const values: Record<string, unknown> = { id: 's1', nextRunAt: new Date(Date.now() + 2 * 60_000).toISOString() };
    for (const c of cols) if (c.notnull && c.dflt_value === null && !(c.name in values)) values[c.name] = c.name.endsWith('At') ? iso(60) : 'x';
    db.run(`INSERT INTO scheduled_tasks (${Object.keys(values).join(',')}) VALUES (${Object.keys(values).map(() => '?').join(',')})`, Object.values(values) as never[]);
    const reasons = (await guard()).reasons.join('|');
    for (const word of ['mission m1', 'scheduled task s1']) expect(reasons).toContain(word);
  });

  it('fails closed when Core cannot be asked', async () => {
    fs.rmSync(path.join(dataDir, 'core.token'));
    const g = await guard();
    expect(g.busy).toBe(true);
    expect(g.reasons.join()).toMatch(/could not read Core's readiness/);
    fs.writeFileSync(path.join(dataDir, 'core.token'), TOKEN);
    fs.writeFileSync(path.join(dataDir, 'core.json'), JSON.stringify({ pid: process.pid, port: 9 }));
    expect((await guard()).busy).toBe(true);
  });
});
