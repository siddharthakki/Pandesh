/**
 * Build 236 (F3): Core's shutdown leaves no attempt "running" behind, and does not turn the user's work into a
 * cancellation. An attempt that is executing when Core shuts down ends as "Interrupted:" (result status `interrupted`,
 * resumable), its open tool call as `outcome_unknown`; nothing new starts while Core drains.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { startApiServer, type RunningApiServer } from '../api/server';
import { EventBroadcaster } from '../ws/broadcaster';
import { generateToken } from '../auth/token';
import { getAttempt } from '../domain/attempts';
import { deriveResultStatus } from '../domain/resultStatus';
import { RuntimeExecutor } from '../runtime/executor';
import type { ModelBackend } from '../runtime/modelBackend';
import { drainAndSettle } from '../runtime/gracefulShutdown';
import { setQuiescing } from '../runtime/updateGate';

const TOKEN = generateToken();
let dir: string;
let db: CoreDatabase;
let api: RunningApiServer;
let executor: RuntimeExecutor;
let modelCalls = 0;
let n = 0;

function abortError(): Error { const e = new Error('aborted'); e.name = 'AbortError'; return e; }

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-shutdown-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  modelCalls = 0;
  // A model call that never returns on its own: the shape of a real in-flight inference.
  const backend: ModelBackend = {
    streamChat: async (request) => {
      modelCalls += 1;
      await new Promise<void>((_resolve, reject) => {
        if (request.signal?.aborted) return reject(abortError());
        request.signal?.addEventListener('abort', () => reject(abortError()));
      });
      throw new Error('unreachable');
    },
  };
  const broadcaster = new EventBroadcaster();
  executor = new RuntimeExecutor(db, broadcaster, { backend, defaultModel: 'test-model', dataDir: dir });
  api = await startApiServer({
    db, token: TOKEN, broadcaster, dataDir: dir, executor,
    coreInfo: () => ({ coreVersion: '0.1.0', apiVersion: 1, instanceId: 'shutdown-test', startedAt: new Date().toISOString(), nodeVersion: process.version, electronVersion: null, dataDir: dir }),
    onShutdown: () => {},
  });
});

afterEach(async () => {
  setQuiescing(false);
  try { await api.close(); } catch { /* closed */ }
  try { db.close(); } catch { /* closed */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = (p: string, init: RequestInit = {}, idempotent = true) => fetch(`http://127.0.0.1:${api.port}${p}`, {
  ...init,
  headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', 'X-Client-Id': 'shutdown-test', ...(idempotent ? { 'Idempotency-Key': `idem-shutdown-${++n}` } : {}) },
});

async function startRunningAttempt(): Promise<string> {
  const conversation = await (await call('/v1/conversations', { method: 'POST', body: JSON.stringify({ mode: 'baat_kar' }) })).json();
  const request = await (await call('/v1/requests', {
    method: 'POST',
    body: JSON.stringify({
      currentMessage: 'Keep working.', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', conversationId: conversation.id,
      contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
    }),
  })).json();
  const attempt = await (await call('/v1/attempts', { method: 'POST', body: JSON.stringify({ requestId: request.id, kind: 'baat_kar' }) })).json();
  await call(`/v1/attempts/${attempt.id}/execute`, { method: 'POST', body: '{}' });
  for (let i = 0; i < 200 && !(executor.isExecuting(attempt.id) && modelCalls > 0); i += 1) await new Promise((r) => setTimeout(r, 20));
  expect(executor.isExecuting(attempt.id)).toBe(true);
  return attempt.id;
}

describe('graceful shutdown (Build 236, F3)', () => {
  it('an attempt executing at shutdown ends Interrupted (resumable), not cancelled and not running; its open tool call is unknown', async () => {
    const attemptId = await startRunningAttempt();
    db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES ('tinv_shutdown', ?, 'gmail_send_draft', '{}', 'pending', ?)", [attemptId, new Date().toISOString()]);

    api.beginShutdown();
    const result = await drainAndSettle({ db, executor, graceMs: 300, unwindMs: 5_000, pollMs: 20 });

    expect(result.drained).toBe(false);
    expect(result.settled).toEqual([expect.objectContaining({ attemptId, outcome: 'failed', previousStatus: 'running', unknownTools: 1 })]);
    expect(result.aborted).toBe(1);
    const after = getAttempt(db, attemptId);
    expect(after.status).toBe('failed');
    expect(after.cancelRequestedAt).toBeFalsy();
    expect(after.failureReason).toMatch(/^Interrupted: Pandesh shut down/);
    expect(deriveResultStatus(db, attemptId).status).toBe('interrupted');
    expect(db.get<{ status: string }>("SELECT status FROM tool_invocations WHERE id = 'tinv_shutdown'")?.status).toBe('outcome_unknown');
    // The unwinding engine did not rewrite the settlement, and no execution is left behind.
    expect(executor.isExecuting(attemptId)).toBe(false);
    expect(getAttempt(db, attemptId).failureReason).toMatch(/^Interrupted:/);
  });

  it('nothing new starts while Core shuts down: writes answer 503, the executor refuses, reads still answer', async () => {
    const conversation = await (await call('/v1/conversations', { method: 'POST', body: JSON.stringify({ mode: 'baat_kar' }) })).json();
    api.beginShutdown();
    const refused = await call('/v1/conversations', { method: 'POST', body: JSON.stringify({ mode: 'baat_kar' }) });
    expect(refused.status).toBe(503);
    expect(JSON.stringify(await refused.json())).toMatch(/core_shutting_down/);
    expect((await call(`/v1/conversations/${conversation.id}`, {}, false)).status).toBe(200);
    const result = await drainAndSettle({ db, executor, graceMs: 100, unwindMs: 100, pollMs: 20 });
    expect(result).toMatchObject({ drained: true, settled: [], aborted: 0 });
  });

  it('when nothing is running, shutdown drains at once and writes nothing', async () => {
    const before = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
    const t0 = Date.now();
    const result = await drainAndSettle({ db, executor, graceMs: 5_000, unwindMs: 5_000, pollMs: 20 });
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(result).toMatchObject({ drained: true, settled: [], missions: [], aborted: 0 });
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n).toBe(before);
  });
});
