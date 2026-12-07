/**
 * "Pandesh needs your OK" (audit B-03): exactly one outbox notification per pending approval, never a stale one, text that
 * carries no secret or body, and the existing notification kinds untouched.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createAttempt, transitionAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createRequest } from '../domain/requests';
import { createApproval, expireApproval, getApproval, resolveApproval } from '../domain/approvals';
import { enqueueNotification, listDeliverable, listNotifications, notificationReport, recordDelivery } from '../domain/notificationOutbox';
import { approvalNotificationText, notifyApprovalNeeded, retireStaleApprovalNotifications } from '../domain/approvalNotifications';
import { createPairingCode, redeemPairingCode, submitBridgeTask } from '../domain/pandaBridge';
import { decideApproval, requestApproval } from '../domain/bridgeApprovals';
import { LocalAutonomySecurityKernel } from '../security/kernel';
import { newId } from '../domain/ids';

let dir: string;
let dbPath: string;
let db: CoreDatabase;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-apprnotif-'));
  dbPath = path.join(dir, 'core.db');
  db = openCoreDatabase(dbPath).db;
  LocalAutonomySecurityKernel.setInstance(null);
});
afterEach(() => {
  LocalAutonomySecurityKernel.setInstance(null);
  try { db.close(); } catch { /* already closed */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

function waitingAttempt() {
  const request = createRequest(db, {
    clientId: 'test', currentMessage: 'Do a thing', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-${newId('x')}`,
    contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
  });
  const attempt = createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' });
  const fence = acquireFence(db, attempt.id, { owner: 'core:executor:1', actor: 'test', leaseMs: 600_000 });
  transitionAttempt(db, attempt.id, { toStatus: 'running', fenceToken: fence.token, actor: 'test' });
  transitionAttempt(db, attempt.id, { toStatus: 'waiting_for_approval', fenceToken: fence.token, actor: 'test' });
  return attempt.id;
}
const ask = (attemptId: string, extra: Record<string, unknown> = {}) =>
  createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'write_file', ...extra }, presentation: { cardText: 'x' }, actor: 'test' });
const rows = () => db.all<{ id: string; kind: string; sourceId: string; status: string; attempts: number; title: string; body: string; lastError: string | null }>(
  "SELECT * FROM notification_outbox WHERE kind = 'approval_needed' ORDER BY createdAt");

describe('approval_needed queueing', () => {
  it('queues exactly one entry for a pending approval, keyed by its id, and re-notifying or reopening the database adds none', () => {
    const approval = ask(waitingAttempt());
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ kind: 'approval_needed', sourceId: approval.id, status: 'pending', attempts: 0 });
    for (let i = 0; i < 50; i++) notifyApprovalNeeded(db, getApproval(db, approval.id));
    expect(rows()).toHaveLength(1);
    db.close();
    LocalAutonomySecurityKernel.setInstance(null);
    db = openCoreDatabase(dbPath).db;
    notifyApprovalNeeded(db, getApproval(db, approval.id));
    expect(rows()).toHaveLength(1);
  });

  it('500 drains deliver at most once and write nothing after the first report, across a restart', () => {
    ask(waitingAttempt());
    let shown = 0;
    const drain = () => {
      retireStaleApprovalNotifications(db);
      for (const item of listDeliverable(db)) { shown += 1; recordDelivery(db, item.id, { status: 'delivered', via: 'windows_toast' }); }
    };
    for (let i = 0; i < 250; i++) drain();
    db.close();
    LocalAutonomySecurityKernel.setInstance(null);
    db = openCoreDatabase(dbPath).db;
    const before = JSON.stringify(db.all('SELECT * FROM notification_outbox'));
    const events = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n;
    for (let i = 0; i < 250; i++) drain();
    expect(shown).toBe(1);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(JSON.stringify(db.all('SELECT * FROM notification_outbox'))).toBe(before);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runtime_events')!.n).toBe(events);
  });

  it('queues nothing for an approval that is born decided (policy veto or auto-approval)', () => {
    const attemptId = waitingAttempt();
    createApproval(db, { attemptId, kind: 'mutation', summary: { toolName: 'write_file' }, actor: 'core:policy', initialResolution: 'rejected' });
    createApproval(db, { attemptId, kind: 'delivery', summary: { toolName: 'gmail_send_draft' }, actor: 'core:policy', initialResolution: 'approved' });
    expect(rows()).toHaveLength(0);
  });

  it('queues nothing while Stop-all is active', () => {
    const early = ask(waitingAttempt());
    LocalAutonomySecurityKernel.getInstance(db).getSafeModeManager().enterSafeMode({ reason: 'test stop', actor: 'host:jarvis' });
    // Stop-all cancelled that attempt, so its card is retired rather than shown.
    retireStaleApprovalNotifications(db);
    expect(rows().map((r) => [r.sourceId, r.status])).toEqual([[early.id, 'skipped']]);
    // A card born while stopped (a new, not yet cancelled attempt) queues nothing.
    const request = createRequest(db, {
      clientId: 'test', currentMessage: 'Late', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'test', correlationId: `corr-${newId('x')}`,
      contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false },
    });
    ask(createAttempt(db, { requestId: request.id, kind: 'baat_kar', actor: 'test' }).id);
    expect(rows()).toHaveLength(1);
  });
});

describe('stale approvals are never shown', () => {
  it('a decided approval is skipped, not failed, and is not deliverable', () => {
    const approval = ask(waitingAttempt());
    resolveApproval(db, approval.id, {
      resolution: 'approved', attemptId: approval.attemptId, gate: 'mutation', expectedAttemptRevision: approval.expectedAttemptRevision, expectedAttemptStatus: approval.expectedAttemptStatus,
      requestedActionDigest: approval.requestedActionDigest, frozenContextHash: approval.frozenContextHash, actor: 'host:test', hostVerified: true,
    });
    expect(listDeliverable(db)).toHaveLength(1); // not yet retired
    expect(retireStaleApprovalNotifications(db)).toHaveLength(1);
    expect(listDeliverable(db)).toHaveLength(0);
    expect(rows()[0]).toMatchObject({ status: 'skipped', attempts: 0 });
    expect(notificationReport(db).counts).toEqual({ skipped: 1, failed: 0, pending: 0, delivered: 0 });
    expect(retireStaleApprovalNotifications(db)).toHaveLength(0);
  });

  it('an expired approval, a superseded one and one whose request ended are skipped; the live one is still shown', () => {
    const a1 = ask(waitingAttempt());
    expireApproval(db, a1.id, { actor: 'test' });
    const attempt2 = waitingAttempt();
    const a2 = ask(attempt2);
    const a3 = ask(attempt2); // supersedes a2
    const attempt3 = waitingAttempt();
    ask(attempt3);
    db.run("UPDATE attempts SET status = 'cancelled' WHERE id = ?", [attempt3]); // what Stop-all does to a waiting attempt
    retireStaleApprovalNotifications(db);
    const byId = Object.fromEntries(rows().map((r) => [r.sourceId, r.status]));
    expect(byId[a1.id]).toBe('skipped');
    expect(byId[a2.id]).toBe('skipped');
    expect(byId[a3.id]).toBe('pending');
    expect(rows().filter((r) => r.status === 'skipped')).toHaveLength(3);
    expect(listDeliverable(db).map((r) => r.sourceId)).toEqual([a3.id]);
    expect(rows().every((r) => r.status !== 'failed')).toBe(true);
  });

  it('a host report of skipped (window in front) is final and counts as neither delivered nor failed', () => {
    ask(waitingAttempt());
    const [item] = listDeliverable(db);
    recordDelivery(db, item.id, { status: 'skipped', via: 'window_focused' });
    recordDelivery(db, item.id, { status: 'failed', via: 'windows_toast', error: 'late' });
    expect(rows()[0]).toMatchObject({ status: 'skipped', attempts: 0 });
    expect(listDeliverable(db)).toHaveLength(0);
  });

  it('a failed toast is retried up to the attempt limit and is then left failed, never re-queued', () => {
    ask(waitingAttempt());
    for (let i = 0; i < 20; i++) for (const item of listDeliverable(db)) recordDelivery(db, item.id, { status: 'failed', via: 'windows_toast', error: 'nope' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'failed', attempts: 3 });
  });
});

describe('notification text', () => {
  const SECRET = ['sk', 'ant', 'abcdefghijklmnopqrstuvwxyz0123'].join('-');
  it('names what Pandesh wants to do and carries no argument, file content or mail body', () => {
    const attemptId = waitingAttempt();
    const approval = createApproval(db, {
      attemptId, kind: 'mutation',
      summary: { toolName: 'write_file', arguments: { path: 'C:\\secret\\plan.txt', content: `BODY-TEXT ${SECRET}` }, requestedPath: 'C:\\secret\\plan.txt' },
      presentation: { cardText: `Write BODY-TEXT ${SECRET}`, paths: ['a', 'b', 'c'] }, actor: 'test',
    });
    const { title, body } = approvalNotificationText(db, approval);
    expect(title).toBe('Pandesh needs your OK: write a file (3 files)');
    for (const text of [title, body, JSON.stringify(rows())]) {
      expect(text).not.toMatch(/BODY-TEXT|sk-ant|secret|plan\.txt/);
    }
    expect(title.length).toBeLessThanOrEqual(120);
  });

  it('a confidential approval says only that an OK is needed', () => {
    const approval = ask(waitingAttempt(), { sensitivity: 'confidential', arguments: { to: 'x@example.com', body: 'private' } });
    expect(approvalNotificationText(db, approval)).toEqual({ title: 'Pandesh needs your OK', body: 'Open Pandesh to review.' });
    expect(rows()[0]).toMatchObject({ title: 'Pandesh needs your OK', body: 'Open Pandesh to review.' });
  });
});

describe('outside-agent (bridge) approvals', () => {
  function bridgeRequest(instruction: string, sensitivity: 'normal' | 'confidential') {
    const pairing = redeemPairingCode(db, { code: createPairingCode(db).code, label: 'Chrome (ChatGPT)' }).pairing;
    const task = submitBridgeTask(db, pairing, { clientRequestId: `req-${newId('r')}`, instruction, sourceRef: { kind: 'chatgpt' } }).task;
    const request = requestApproval(db, {
      taskId: task.id, executor: 'claude', agentLabel: 'Claude Code', provider: 'anthropic', model: null, project: { name: 'Pandesh', branch: 'main', commit: 'abc', access: 'read', uncommittedFiles: 0 },
      accessLevel: 'read only', exposure: [], instruction, instructionSha256: 'x', sensitivity, sensitivityReasons: sensitivity === 'confidential' ? ['looks private'] : [], includeContext: false, requestedBy: 'test',
    });
    return { task, request };
  }

  it('queues one entry, keyed by the request id, with no instruction text; staleness follows the request', () => {
    const { request, task } = bridgeRequest(`Inspect the router ${SECRET_TEXT}`, 'normal');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ sourceId: request.requestId, title: 'Pandesh needs your OK: send a task to Claude Code' });
    expect(JSON.stringify(rows())).not.toMatch(/router|private-note/);
    retireStaleApprovalNotifications(db);
    expect(rows()[0].status).toBe('pending');
    decideApproval(db, { taskId: task.id, requestId: request.requestId, decision: 'refuse', by: 'host:test' });
    retireStaleApprovalNotifications(db);
    expect(rows()[0].status).toBe('skipped');
  });

  it('a confidential request gets the generic text', () => {
    bridgeRequest('private-note', 'confidential');
    expect(rows()[0]).toMatchObject({ title: 'Pandesh needs your OK', body: 'Open Pandesh to review.' });
  });
});
const SECRET_TEXT = 'private-note';

describe('existing kinds are unchanged', () => {
  it('a task_completed entry is queued, deliverable and delivered exactly as before, and retiring approvals never touches it', () => {
    const { record, created } = enqueueNotification(db, { kind: 'task_completed', sourceId: 't1', title: 'Done', body: 'x' });
    expect(created).toBe(true);
    expect(enqueueNotification(db, { kind: 'task_completed', sourceId: 't1', title: 'Done', body: 'y' }).created).toBe(false);
    expect(retireStaleApprovalNotifications(db)).toHaveLength(0);
    expect(listDeliverable(db).map((r) => r.id)).toEqual([record.id]);
    recordDelivery(db, record.id, { status: 'delivered', via: 'windows_toast' });
    expect(listNotifications(db)[0]).toMatchObject({ kind: 'task_completed', status: 'delivered', attempts: 1, title: 'Done' });
    expect(listDeliverable(db)).toHaveLength(0);
  });
});
