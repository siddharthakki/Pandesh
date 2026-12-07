/**
 * Build 295: the chat briefing (get_briefing_data) with several Google accounts. Its internal reads used to parse the
 * model-facing text as one JSON document; with several accounts that text carries a "Google account: <label>" line per
 * account, so mail and calendar both came back "unreadable result" although every account was readable. Whole Pi turns
 * against a scripted model; the fake bridge runs the real multi-account wrapper, as production does.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { ymdInZone } from '../domain/briefingTriage';
import { clearGmailAccessToken, getGmailAccountEmail, setGmailAccessToken } from '../runtime/connectors/gmailAccessTokenStore';
import { scopeGoogleExecutor } from '../runtime/connectors/googleAccountScope';
import type { ConnectorExecutor } from '../runtime/connectors/connectorCapability';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

const GMAIL_READ = 'https://www.googleapis.com/auth/gmail.readonly';
const CAL = 'https://www.googleapis.com/auth/calendar.events';
const later = () => new Date(Date.now() + 3_600_000).toISOString();
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const BY_ACCOUNT: Record<string, { mailId: string; subject: string; event: string; time: string }> = {
  'me@gmail.com': { mailId: 'g1', subject: 'Personal NAS: failed login attempts', event: 'Dentist', time: '00:10' },
  'me@company.com': { mailId: 'w1', subject: 'Work VPN: failed login attempts', event: 'Board sync', time: '00:20' },
  'family@example.com': { mailId: 'f1', subject: 'Family router: failed login attempts', event: 'Parents evening', time: '00:30' },
};

function searchJson(account: string) {
  const row = BY_ACCOUNT[account];
  return JSON.stringify({
    query: 'q',
    results: [{ id: row.mailId, threadId: `t-${row.mailId}`, subject: row.subject, from: 'Synology <no-reply@synology.com>', snippet: 'There were 5 failed login attempts.', receivedAt: new Date().toISOString(), labels: ['INBOX', 'UNREAD'] }],
    truncated: false,
    counts: { matched: 1, matchedIsExact: true, listed: 1, shown: 1, failedLookups: 0 },
  });
}

function emptySearchJson() {
  return JSON.stringify({ query: 'q', results: [], truncated: false, counts: { matched: 0, matchedIsExact: true, listed: 0, shown: 0, failedLookups: 0 } });
}

function calendarJson(account: string) {
  const row = BY_ACCOUNT[account];
  const day = ymdInZone(Date.now(), ZONE);
  return JSON.stringify({ timeZone: ZONE, events: [{ id: `ev-${row.mailId}`, title: row.event, start: `${day}T${row.time}:00`, end: `${day}T${row.time.replace(':10', ':15').replace(':20', ':25').replace(':30', ':35')}:00`, allDay: false }] });
}

let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

beforeAll(async () => {
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});

describe('the chat briefing with several Google accounts', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-chat-brief-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
    clearGmailAccessToken();
  });
  afterEach(() => { clearGmailAccessToken(); try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const def = (name: string) => ({ name, description: `${name} stub`, parameters: { type: 'object', properties: {} }, tier: 'read' as const });

  function connect(emails: string[]): void {
    const labels: Record<string, string> = { 'me@gmail.com': 'Personal', 'me@company.com': 'Work', 'family@example.com': 'Family' };
    emails.forEach((email, i) => setGmailAccessToken(`t${i}`, later(), email, [GMAIL_READ, CAL], { label: labels[email] }));
  }

  /** One whole "morning briefing" turn. `failing` names accounts whose Google reads fail. */
  async function briefing(failing: string[] = []) {
    const dispatched: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const raw: ConnectorExecutor = async (toolName, args) => {
      const account = getGmailAccountEmail() ?? 'me@gmail.com';
      if (failing.includes(account)) return { status: 'failed', exitCode: null, output: 'Google permission was revoked' };
      return { status: 'succeeded', exitCode: 0, output: toolName === 'gmail_search' ? (String(args.query).includes('in:sent') ? emptySearchJson() : searchJson(account)) : calendarJson(account) };
    };
    const scoped = scopeGoogleExecutor(raw);
    const connectors = {
      definitions: [def('gmail_search'), def('calendar_list_events'), def('gmail_read_thread')],
      describeServices: () => ['- Gmail: connected and verified', '- Google Calendar: connected and verified'],
      accountKey: () => getGmailAccountEmail() ?? null,
      dispatch: async (tool: string, args: Record<string, unknown>) => {
        dispatched.push({ tool, args });
        const result = await scoped(tool, args, {} as never);
        return { outcome: 'executed', toolInvocation: { status: result.status, evidence: { output: result.output, resultCategory: result.resultCategory ?? null } } };
      },
    };
    let step = 0;
    script = (call) => {
      step += 1;
      return step === 1 ? { tool: { name: 'get_briefing_data', args: {} } } : { text: afterToolResult(call) ? 'done' : 'no tool result' };
    };
    const message = 'Give me my morning briefing';
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', connectors } as never);
    const text = model.calls.map((c) => afterToolResult(c)).filter(Boolean).join('\n');
    return { text, dispatched };
  }

  it('three accounts: mail and calendar list every account, and nothing is called unreadable', async () => {
    connect(['me@gmail.com', 'me@company.com', 'family@example.com']);
    const { text } = await briefing();
    expect(text).not.toContain('unreadable result');
    expect(text).not.toContain('could not be read');
    for (const row of Object.values(BY_ACCOUNT)) {
      expect(text).toContain(row.subject);
      expect(text).toContain(row.event);
    }
    expect(text).toContain('via Work (me@company.com)');
  });

  it('three accounts, one failing: the other two are listed and the failed one is named', async () => {
    connect(['me@gmail.com', 'me@company.com', 'family@example.com']);
    const { text } = await briefing(['me@company.com']);
    expect(text).not.toContain('unreadable result');
    expect(text).toContain(BY_ACCOUNT['me@gmail.com'].subject);
    expect(text).toContain(BY_ACCOUNT['family@example.com'].subject);
    expect(text).toContain(BY_ACCOUNT['me@gmail.com'].event);
    expect(text).toContain(BY_ACCOUNT['family@example.com'].event);
    expect(text).not.toContain(BY_ACCOUNT['me@company.com'].subject);
    expect(text).not.toContain(BY_ACCOUNT['me@company.com'].event);
    expect(text).toContain('could not read Work (me@company.com) (Google permission was revoked)');
    // The email source is partial, not "could not be read".
    expect(text).toContain('email coverage is partial');
    expect(text).not.toContain('email could not be read');
    expect(text).not.toContain('calendar could not be read');
  });

  it('every account failing still says why, per account', async () => {
    connect(['me@gmail.com', 'me@company.com']);
    const { text } = await briefing(['me@gmail.com', 'me@company.com']);
    expect(text).toContain('email could not be read');
    expect(text).toContain('Personal (me@gmail.com): ');
    expect(text).toContain('Work (me@company.com): ');
  });

  it('one account: the call is made once per source with no account argument, and the output has no account labels', async () => {
    connect(['me@gmail.com']);
    const { text, dispatched } = await briefing();
    expect(text).toContain(BY_ACCOUNT['me@gmail.com'].subject);
    expect(text).toContain(BY_ACCOUNT['me@gmail.com'].event);
    expect(text).not.toContain(' via ');
    expect(text).not.toContain('unreadable result');
    expect(dispatched.length).toBeGreaterThan(0);
    expect(dispatched.every((d) => d.args.account === undefined)).toBe(true);
  });
});
