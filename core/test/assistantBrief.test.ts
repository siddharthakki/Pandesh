/**
 * Pandesh's brief and its one proactive routine.
 *
 * The brief must be a projection of real Core state: at most three attention
 * items, a pending approval first, an actionable failure or interruption
 * next, a recently completed result after that — and nothing at all when
 * nothing needs the operator.
 *
 * The daily brief routine must fire exactly once per occurrence. The
 * delivery ledger — not a convention — is what refuses the second delivery.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { createConversation } from '../domain/conversations';
import { createAttempt, claimAttempt, transitionAttempt, failAttempt } from '../domain/attempts';
import { createApproval } from '../domain/approvals';
import { briefTitle, buildAssistantHomeItems, buildAssistantTodaySections } from '../domain/assistantBrief';
import {
  claimRoutineDelivery,
  completeRoutineDelivery,
  configureDailyBriefRoutine,
  disableDailyBriefRoutine,
  getDailyBriefRoutine,
  releaseRoutineDelivery,
} from '../domain/assistantRoutine';
import { runDailyBriefRoutine } from '../runtime/assistantRoutine';
import { buildAssistantBrief, readConnector } from '../runtime/assistantBrief';
import { EventBroadcaster } from '../ws/broadcaster';
import { listMessages } from '../domain/conversations';
import { createReminder } from '../domain/everydayTools';
import { getScheduledTask } from '../domain/scheduledTasks';
import { setConnectorPermission } from '../domain/connectors';
import { listNotifications } from '../domain/notificationOutbox';
import {
  clearGmailAccessToken,
  getGmailAccountEmail,
  setGmailAccessToken,
} from '../runtime/connectors/gmailAccessTokenStore';
import { scopeGoogleExecutor } from '../runtime/connectors/googleAccountScope';
import type { ConnectorAdapter, ConnectorExecutor } from '../runtime/connectors/connectorCapability';
import type { ConnectorId } from '../shared/wireTypes';

let dir: string;
let db: CoreDatabase;
let n = 0;

function submit(message: string) {
  const conv = createConversation(db, { mode: 'saath_kar', actor: 'test' });
  return submitRequest(db, {
    clientId: 'test-client',
    currentMessage: message,
    requestedMode: 'saath_kar',
    conversationId: conv.id,
    workspaceRoot: dir,
    capability: { hasWorkspace: true, gitCapable: false },
    correlationId: `corr-${++n}`,
    toolPermissionPolicy: { profile: 'confirm-mutations', allowedTools: ['read_file'] },
    modelSelection: {
      selectedProvider: 'ollama',
      selectedModel: 'zeta:1b',
      selectionReason: 'test',
      suitabilitySummary: 'test',
      userOverrode: false,
      candidates: [],
      escalationCandidates: [],
      requiredCapabilities: {
        readOnlyExplanation: false,
        repositoryExploration: true,
        toolCalling: true,
        fileModification: true,
        codingComplexity: 'low',
        contextRequirement: 'small',
        vision: false,
        validationAndRepair: false,
      },
    },
  });
}

function claimLive(attemptId: string, leaseMs = 60_000): void {
  claimAttempt(db, attemptId, { claimOwner: 'core:executor:4242', leaseMs, actor: 'test' });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-brief-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the assistant brief — Home', () => {
  it('shows nothing at all when nothing needs the operator', () => {
    expect(buildAssistantHomeItems(db)).toEqual([]);
  });

  it('puts a pending approval first and offers a real action on it', () => {
    const sub = submit('Rewrite the invoice page');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    const approval = createApproval(db, {
      attemptId: sub.attempt.id,
      kind: 'mutation',
      summary: { toolName: 'write_file' },
      presentation: { cardText: 'Write invoice.html', scope: 'C:/repo/invoice.html' },
      actor: 'test',
    });

    const items = buildAssistantHomeItems(db);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('approval');
    expect(items[0].stance).toBe('fact');
    expect(items[0].source.kind).toBe('core_approval');
    expect(items[0].source.reference).toBe(approval.id);
    expect(items[0].state).toBe('pending');
    const approve = items[0].actions.find((action) => action.label === 'Approve');
    expect(approve?.kind).toBe('resolve_approval');
    expect(approve?.approvalId).toBe(approval.id);
  });

  it('Build 263 "one Inbox": lists every pending approval, oldest first, beyond the cap for other items', () => {
    const ids: string[] = [];
    for (const text of ['Write a', 'Write b', 'Write c', 'Write d']) {
      const sub = submit(text);
      transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
      ids.push(createApproval(db, { attemptId: sub.attempt.id, kind: 'mutation', summary: { toolName: 'write_file' }, actor: 'test' }).id);
    }
    const failed = submit('Build the report');
    failAttempt(db, failed.attempt.id, { failureReason: 'the model refused', actor: 'test' });
    const items = buildAssistantHomeItems(db);
    expect(items.filter((i) => i.kind === 'approval').map((i) => i.source.reference)).toEqual(ids);
    expect(items.some((i) => i.kind === 'task_failed')).toBe(true);
  });

  it('Build 263 "one Inbox": an approval older than a day is still waiting, not hidden', () => {
    const sub = submit('Write the old report');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    const approval = createApproval(db, { attemptId: sub.attempt.id, kind: 'mutation', summary: { toolName: 'write_file' }, actor: 'test' });
    db.run('UPDATE approvals SET requestedAt = ? WHERE id = ?', [new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(), approval.id]);

    const items = buildAssistantHomeItems(db);
    expect(items.filter((i) => i.kind === 'approval').map((i) => i.source.reference)).toContain(approval.id);
  });

  it('reports an actionable failure and an interruption with their real state', () => {
    const failed = submit('Build the report');
    failAttempt(db, failed.attempt.id, { failureReason: 'the model refused', actor: 'test' });

    const items = buildAssistantHomeItems(db);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('task_failed');
    expect(items[0].state).toBe('failed');
    expect(items[0].detail).toContain('the model refused');
    expect(items[0].source.kind).toBe('core_attempt');
  });

  it('names an approval in plain words, not by its internal tool name', () => {
    const sub = submit('Clean up the workspace');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    createApproval(db, {
      attemptId: sub.attempt.id,
      kind: 'mutation',
      summary: { toolName: 'run_checks' },
      presentation: { cardText: 'Pandesh wants to run a command that deletes files: del approval-proof.txt' },
      actor: 'test',
    });
    const [item] = buildAssistantHomeItems(db);
    expect(item.title).toBe('Approval needed — run a command');
    expect(item.title).not.toMatch(/run_checks|run checks/);
    expect(item.detail).toContain('del approval-proof.txt');
  });

  it('lets a failure age out of "needs you" after a day instead of nagging forever', () => {
    const failed = submit('Build the report');
    failAttempt(db, failed.attempt.id, { failureReason: 'the model refused', actor: 'test' });
    expect(buildAssistantHomeItems(db)).toHaveLength(1);
    const twoDaysLater = Date.now() + 48 * 60 * 60 * 1000;
    expect(buildAssistantHomeItems(db, { nowMs: twoDaysLater })).toEqual([]);
  });

  it('stops listing a failure once the same conversation has since completed the request again', () => {
    const first = submit('Build the report');
    failAttempt(db, first.attempt.id, { failureReason: 'the model refused', actor: 'test' });
    expect(buildAssistantHomeItems(db)).toHaveLength(1);
    const second = submitRequest(db, {
      clientId: 'test', currentMessage: 'Build the report', requestedMode: 'baat_kar', workspaceRoot: null,
      requestedProvider: 'ollama', requestedModel: 'm', capability: { hasWorkspace: false, gitCapable: false },
      correlationId: 'corr-again', conversationId: first.request.conversationId ?? undefined,
    } as never);
    transitionAttempt(db, second.attempt.id, { toStatus: 'running', actor: 'test' });
    transitionAttempt(db, second.attempt.id, { toStatus: 'completed', actor: 'test' });
    expect(buildAssistantHomeItems(db).filter((item) => item.kind === 'task_failed')).toHaveLength(0);
  });

  it('clips a long request at a word boundary, never mid-word', () => {
    const long = 'Please keep every detail of this long request and plan Gmail triage and Calendar conflicts in Europe/Berlin time with dictation';
    const clipped = briefTitle(long, 60);
    expect(clipped.endsWith('…')).toBe(true);
    expect(clipped.length).toBeLessThanOrEqual(61);
    expect(long.startsWith(clipped.slice(0, -1))).toBe(true);
    expect(long.charAt(clipped.length - 1)).toBe(' ');
    expect(briefTitle('short  text')).toBe('short text');
    expect(briefTitle('')).toBe('(untitled request)');
  });

  it('never shows more than three attention items', () => {
    for (let index = 0; index < 5; index += 1) {
      const sub = submit(`Task ${index}`);
      failAttempt(db, sub.attempt.id, { failureReason: 'boom', actor: 'test' });
    }
    expect(buildAssistantHomeItems(db).length).toBeLessThanOrEqual(3);
  });

  it('shows a running task as real progress, but never as a stale "running"', () => {
    const sub = submit('Draft the proposal');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    claimLive(sub.attempt.id);

    const items = buildAssistantHomeItems(db);
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('task_running');
    expect(items[0].state).toBe('running');
  });
});

describe('the assistant brief — Today', () => {
  it('separates work, approvals and follow-ups, and marks suggestions as suggestions', () => {
    const sub = submit('Fix the login');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    createApproval(db, { attemptId: sub.attempt.id, kind: 'mutation', summary: { toolName: 'write_file' }, actor: 'test' });
    createReminder(db, { title: 'Call the bank', body: '', dueAt: new Date(Date.now() - 60_000).toISOString() });

    const sections = buildAssistantTodaySections(db);
    const byId = new Map(sections.map((section) => [section.id, section]));
    expect(byId.get('work')?.items.length).toBeGreaterThan(0);
    expect(byId.get('approvals')?.items.length).toBe(1);
    expect(byId.get('follow_ups')?.items.some((item) => item.kind === 'reminder')).toBe(true);
    const suggestions = byId.get('suggestions')?.items ?? [];
    expect(suggestions.length).toBeGreaterThan(0);
    expect(suggestions.every((item) => item.stance === 'suggestion')).toBe(true);
  });
});

describe('the daily brief routine', () => {
  it('is created disabled when asked to be, and can be switched on again', () => {
    const routine = configureDailyBriefRoutine(db, { dailyTime: '07:30', timezone: 'UTC', enabled: false });
    expect(routine.enabled).toBe(false);
    expect(routine.nextRunAt).toBeNull();

    const enabled = configureDailyBriefRoutine(db, { dailyTime: '07:30', timezone: 'UTC', enabled: true });
    expect(enabled.enabled).toBe(true);
    expect(enabled.nextRunAt).toBeTruthy();
    expect(enabled.dailyTime).toBe('07:30');

    const disabled = disableDailyBriefRoutine(db);
    expect(disabled?.enabled).toBe(false);
    expect(getDailyBriefRoutine(db)?.enabled).toBe(false);
  });

  it('rejects an impossible time of day', () => {
    expect(() => configureDailyBriefRoutine(db, { dailyTime: '25:00', timezone: 'UTC' })).toThrow();
  });

  it('delivers an occurrence exactly once — the ledger refuses the second claim', () => {
    const routine = configureDailyBriefRoutine(db, { dailyTime: '07:30', timezone: 'UTC' });
    const occurrence = 'routine@2026-10-21T07:30:00.000Z';

    expect(claimRoutineDelivery(db, routine.id, occurrence)).toBe(true);
    // The same occurrence can never be claimed twice, whatever the caller does.
    expect(claimRoutineDelivery(db, routine.id, occurrence)).toBe(false);
    // A different occurrence is a different delivery.
    expect(claimRoutineDelivery(db, routine.id, 'routine@2026-10-22T07:30:00.000Z')).toBe(true);

    completeRoutineDelivery(db, routine.id, occurrence, { conversationId: 'conv_1', messageId: 'msg_1' });
    const row = db.get<{ deliveredAt: string | null }>(
      'SELECT deliveredAt FROM routine_deliveries WHERE routineId = ? AND occurrenceKey = ?',
      [routine.id, occurrence],
    );
    expect(row?.deliveredAt).toBeTruthy();
  });

  it('survives a restart: the routine and its ledger live in Core, not in the app', () => {
    const routine = configureDailyBriefRoutine(db, { dailyTime: '07:30', timezone: 'UTC' });
    expect(claimRoutineDelivery(db, routine.id, 'routine@x')).toBe(true);
    db.close();

    const reopened = openCoreDatabase(path.join(dir, 'core.db')).db;
    try {
      expect(getDailyBriefRoutine(reopened)?.enabled).toBe(true);
      expect(claimRoutineDelivery(reopened, routine.id, 'routine@x')).toBe(false);
    } finally {
      reopened.close();
    }
  });
});

describe('the assistant brief — a live task is not an interrupted one', () => {
  it('does not call a task that never had a worker interrupted', () => {
    const sub = submit('Draft the plan');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    const items = buildAssistantHomeItems(db);
    expect(items.every((item) => item.kind !== 'task_interrupted')).toBe(true);
  });

  it('treats an expired lease as an interruption', () => {
    const sub = submit('Draft the plan');
    transitionAttempt(db, sub.attempt.id, { toStatus: 'running', actor: 'test' });
    claimAttempt(db, sub.attempt.id, { claimOwner: 'core:executor:4242', leaseMs: 1, actor: 'test' });
    db.run('UPDATE attempts SET claimExpiresAt = ? WHERE id = ?', [
      new Date(Date.now() - 60_000).toISOString(),
      sub.attempt.id,
    ]);
    const items = buildAssistantHomeItems(db);
    expect(items[0]?.kind).toBe('task_interrupted');
  });
});

/* ── several Google accounts, read by Core itself ─────────────────────── */

const GMAIL_READ = 'https://www.googleapis.com/auth/gmail.readonly';
const later = () => new Date(Date.now() + 3_600_000).toISOString();

const MAIL_BY_ACCOUNT: Record<string, { id: string; subject: string }> = {
  'me@gmail.com': { id: 'g1', subject: 'Personal invoice' },
  'me@company.com': { id: 'w1', subject: 'Work contract' },
  'family@example.com': { id: 'f1', subject: 'School trip' },
};

function grantConnectorRead(connectorId: ConnectorId): void {
  setConnectorPermission(db, { hostVerified: true, connectorId, tier: 'read', granted: true, actor: 'test' });
}

/** A connector adapter whose executor is the real multi-account wrapper. */
function fakeConnector(connectorId: ConnectorId, executor: ConnectorExecutor): ConnectorAdapter {
  return {
    id: connectorId,
    connectorId,
    definitions: () => [],
    tier: () => 'read',
    classify: () => 'read_only',
    health: () => ({ state: 'available', checkedAt: new Date().toISOString() }),
    isConfigured: () => true,
    redactArguments: (_tool, args) => args,
    run: (call, ctx) => executor(call.name, call.arguments, ctx),
    probeHealth: async () => ({ state: 'available', checkedAt: new Date().toISOString() }),
  } as unknown as ConnectorAdapter;
}

function searchResult(account: string) {
  const message = MAIL_BY_ACCOUNT[account];
  return {
    query: 'is:unread in:inbox',
    results: [{
      id: message.id,
      threadId: `t-${message.id}`,
      subject: message.subject,
      from: 'Sender <sender@example.com>',
      receivedLocal: '09:00',
      receivedAt: '2026-12-07T04:00:00.000Z',
    }],
    counts: { matched: 1, matchedIsExact: true, listed: 1, shown: 1, failedLookups: 0 },
  };
}

const gmailByAccount: ConnectorExecutor = async (toolName) => {
  const account = getGmailAccountEmail() ?? '';
  if (toolName === 'gmail_search') {
    return { status: 'succeeded', exitCode: 0, output: JSON.stringify(searchResult(account)) };
  }
  if (toolName === 'gmail_read_thread') {
    return {
      status: 'succeeded',
      exitCode: 0,
      output: JSON.stringify({
        threadId: 'thread-1',
        messages: [{ id: 'm1', threadId: 'thread-1', from: 'Priya <priya@example.com>', receivedAt: '2026-12-07T05:00:00.000Z' }],
      }),
    };
  }
  return { status: 'failed', exitCode: null, output: `unexpected tool ${toolName}` };
};

const calendarOk: ConnectorExecutor = async () => ({
  status: 'succeeded',
  exitCode: 0,
  output: JSON.stringify({ timeZone: 'UTC', events: [] }),
});

describe('the assistant brief — several Google accounts', () => {
  afterEach(() => clearGmailAccessToken());

  function connectThreeAccounts(): void {
    setGmailAccessToken('t1', later(), 'me@gmail.com', [GMAIL_READ], { label: 'Personal' });
    setGmailAccessToken('t2', later(), 'me@company.com', [GMAIL_READ], { label: 'Work' });
    setGmailAccessToken('t3', later(), 'family@example.com', [GMAIL_READ], { label: 'Family' });
  }

  function registry(gmail: ConnectorExecutor) {
    return new Map<ConnectorId, ConnectorAdapter>([
      ['gmail', fakeConnector('gmail', scopeGoogleExecutor(gmail))],
      ['google_calendar', fakeConnector('google_calendar', calendarOk)],
    ]);
  }

  it('lists mail from every connected account, and says which account each came from', async () => {
    connectThreeAccounts();
    grantConnectorRead('gmail');
    grantConnectorRead('google_calendar');

    const brief = await buildAssistantBrief(db, { includeExternal: true, cwd: dir, connectorRegistry: registry(gmailByAccount) });
    const email = brief.today.find((section) => section.id === 'email')!;
    expect(email.available).toBe(true);
    expect(email.label).toContain('Personal (me@gmail.com)');
    expect(email.label).toContain('Work (me@company.com)');
    expect(email.label).toContain('Family (family@example.com)');

    const titles = email.items.map((item) => item.title);
    expect(titles).toContain('Personal invoice');
    expect(titles).toContain('Work contract');
    expect(titles).toContain('School trip');
    const work = email.items.find((item) => item.title === 'Work contract')!;
    expect(work.detail).toContain('Work (me@company.com)');
    expect(work.id).toBe('email:me@company.com:w1');
  });

  it('names the account that failed and still shows the accounts that were read', async () => {
    connectThreeAccounts();
    grantConnectorRead('gmail');
    grantConnectorRead('google_calendar');

    const oneFails: ConnectorExecutor = async (toolName) => {
      const account = getGmailAccountEmail() ?? '';
      if (toolName === 'gmail_search' && account === 'me@company.com') {
        return { status: 'failed', exitCode: null, output: 'Gmail permission was revoked' };
      }
      return { status: 'succeeded', exitCode: 0, output: JSON.stringify(searchResult(account)) };
    };
    const brief = await buildAssistantBrief(db, { includeExternal: true, cwd: dir, connectorRegistry: registry(oneFails) });
    const email = brief.today.find((section) => section.id === 'email')!;
    expect(email.available).toBe(true);
    const titles = email.items.map((item) => item.title);
    expect(titles).toContain('Personal invoice');
    expect(titles).toContain('School trip');
    expect(titles).not.toContain('Work contract');
    const failed = email.items.find((item) => item.title.includes('could not be read'));
    expect(failed?.title).toBe('Work (me@company.com) could not be read');
    expect(failed?.detail).toContain('Gmail permission was revoked');
    expect(failed?.state).toBe('unknown');
  });

  it('returns a thread as structured data even though the model-facing text carries an account prefix', async () => {
    connectThreeAccounts();
    grantConnectorRead('gmail');
    const read = await readConnector(
      db,
      registry(gmailByAccount),
      'gmail',
      'gmail_read_thread',
      { threadId: 'thread-1' },
      dir,
      new AbortController().signal,
    );
    expect(read.ok).toBe(true);
    expect((read.data as { messages: unknown[] }).messages).toHaveLength(1);
    expect(read.accounts).toEqual([
      expect.objectContaining({ accountEmail: 'me@gmail.com', ok: true }),
    ]);
  });
});

describe('the daily brief routine — a source it could not read', () => {
  afterEach(() => clearGmailAccessToken());

  function routineTask() {
    const routine = configureDailyBriefRoutine(db, { dailyTime: '07:30', timezone: 'UTC' });
    return getScheduledTask(db, routine.id);
  }

  function registry(gmail: ConnectorExecutor) {
    return new Map<ConnectorId, ConnectorAdapter>([
      ['gmail', fakeConnector('gmail', gmail)],
      ['google_calendar', fakeConnector('google_calendar', calendarOk)],
    ]);
  }

  it('states the missing source near the top, raises one notification, and never redelivers', async () => {
    grantConnectorRead('gmail');
    grantConnectorRead('google_calendar');
    const gmailFails: ConnectorExecutor = async () => ({
      status: 'failed',
      exitCode: null,
      output: 'Gmail is temporarily unavailable',
    });
    const task = routineTask();
    const broadcaster = new EventBroadcaster();
    const nowMs = Date.parse(task.nextRunAt);

    const first = await runDailyBriefRoutine(db, broadcaster, {
      task, connectorRegistry: registry(gmailFails), cwd: dir, nowMs,
    });
    expect(first.delivered).toBe(true);
    const messages = listMessages(db, first.conversationId!);
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toContain('Coverage warning:');
    expect(messages[0].content).toContain('email could not be read (Gmail is temporarily unavailable)');
    expect(messages[0].content.indexOf('Coverage warning:')).toBeLessThan(messages[0].content.indexOf('Top 3 priorities'));

    const coverage = () => listNotifications(db).filter((n) => n.sourceId === `daily-brief-coverage:${first.occurrenceKey}`);
    expect(coverage()).toHaveLength(1);
    expect(coverage()[0].title).toBe('Your daily brief is missing a source');
    expect(coverage()[0].body).toContain('email could not be read');

    const second = await runDailyBriefRoutine(db, broadcaster, {
      task, connectorRegistry: registry(gmailFails), cwd: dir, nowMs,
    });
    expect(second.delivered).toBe(false);
    expect(listMessages(db, first.conversationId!)).toHaveLength(1);
    expect(coverage()).toHaveLength(1);
  });

  it('raises no coverage notification when every source was read', async () => {
    grantConnectorRead('gmail');
    grantConnectorRead('google_calendar');
    const gmailEmpty: ConnectorExecutor = async () => ({
      status: 'succeeded',
      exitCode: 0,
      output: JSON.stringify({
        query: 'is:unread in:inbox',
        results: [],
        counts: { matched: 0, matchedIsExact: true, listed: 0, shown: 0, failedLookups: 0 },
      }),
    });
    const task = routineTask();
    const result = await runDailyBriefRoutine(db, new EventBroadcaster(), {
      task, connectorRegistry: registry(gmailEmpty), cwd: dir, nowMs: Date.parse(task.nextRunAt),
    });
    expect(result.delivered).toBe(true);
    expect(listMessages(db, result.conversationId!)[0].content).not.toContain('Coverage warning');
    expect(listNotifications(db).filter((n) => n.title === 'Your daily brief is missing a source')).toEqual([]);
  });
});
