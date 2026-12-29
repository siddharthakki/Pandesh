/**
 * Google lookups that do not depend on each other run at the same time: the accounts of one search, and the lookups of one step.
 * Whole turns against a scripted model; invented mailboxes; the real multi-account wrapper.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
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
import { clearGmailAccessToken, getGmailAccountEmail, listGoogleAccounts, setGmailAccessToken } from '../runtime/connectors/gmailAccessTokenStore';
import { scopeGoogleExecutor } from '../runtime/connectors/googleAccountScope';
import { MAX_METADATA_TOTAL, createGwsGmailExecutor } from '../runtime/connectors/gwsGmailAdapter';
import { ToolPipeline, type PipelineTool } from '../runtime/toolPipeline';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.events'];
const EMAILS = ['one@example.com', 'two@example.com', 'three@example.com'];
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

describe('Google lookups at the same time', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-together-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
    clearGmailAccessToken();
  });
  afterEach(() => { clearGmailAccessToken(); try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string, tools: Array<{ name: string; args: Record<string, unknown> }>, accounts = EMAILS) {
    accounts.forEach((email, i) => setGmailAccessToken(`t${i}`, new Date(Date.now() + 3_600_000).toISOString(), email, SCOPES, { label: `Box${i + 1}` }));
    const calls: Array<{ tool: string; account: string; query: string }> = [];
    let running = 0; let peak = 0;
    const scoped = scopeGoogleExecutor(async (tool, args) => {
      const account = getGmailAccountEmail() ?? '';
      calls.push({ tool, account, query: String(args.query ?? '') });
      running += 1; peak = Math.max(peak, running);
      // The first account is the slowest: the order of the answers must not follow who is ready first.
      await new Promise((r) => setTimeout(r, account === EMAILS[0] ? 120 : 40));
      running -= 1;
      const n = EMAILS.indexOf(account) + 1;
      return { status: 'succeeded', exitCode: 0, output: JSON.stringify(tool === 'gmail_search'
        ? { results: [{ id: `m${n}`, threadId: `t${n}`, subject: `Bill ${n}`, from: 'a@example.com', snippet: '', labels: [], attachments: [{ id: `LONG-ID-${n}`, filename: `bill${n}.pdf`, mimeType: 'application/pdf', size: 10 }] }], counts: { matched: 1, matchedIsExact: true, listed: 1, shown: 1, failedLookups: 0 } }
        : { timeZone: 'Europe/Berlin', events: [] }) };
    });
    const def = (name: string) => ({ name, description: name, parameters: { type: 'object', properties: { query: { type: 'string' }, account: { type: 'string' } } }, tier: 'read' as const });
    const connectors = {
      definitions: [def('gmail_search'), def('calendar_list_events')], describeServices: () => [], accountKey: () => getGmailAccountEmail() ?? null,
      dispatch: async (tool: string, args: Record<string, unknown>) => {
        const r = await scoped(tool, args, {} as never);
        return { outcome: 'executed', toolInvocation: { status: r.status, evidence: { output: r.output } } };
      },
    };
    let step = 0;
    script = () => { step += 1; return step === 1 ? { tools } : { text: 'done' }; };
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', connectors } as never);
    const text = model.calls.map((c) => afterToolResult(c)).filter(Boolean).join('\n');
    const journal = db.all<{ n: string; e: string | null }>("SELECT toolName n, endedAt e FROM tool_invocations WHERE attemptId = ? AND toolName IN ('gmail_search', 'calendar_list_events')", [att.id]);
    return { calls, peak, text, journal };
  }

  it('one search over all accounts asks them together and answers in their order, attachments numbered the same way', async () => {
    const { calls, peak, text } = await turn('Find my bills in all accounts', [{ name: 'gmail_search', args: { query: 'bill', account: 'all' } }]);
    expect(calls.map((c) => c.account).sort()).toEqual([...EMAILS].sort());
    expect(peak).toBe(3);
    const at = listGoogleAccounts().map((a) => text.indexOf(`Bill ${EMAILS.indexOf(a.accountEmail) + 1}`));
    expect(at.every((x) => x >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).toMatch(/att1[\s\S]*att2[\s\S]*att3/);
  });

  it('a period the person named reaches every account, not only the first', async () => {
    const { calls } = await turn('Which bills came by mail this week, in all accounts?', [{ name: 'gmail_search', args: { query: 'bill', account: 'all' } }]);
    expect(calls).toHaveLength(3);
    for (const c of calls) expect(c.query).toMatch(/after:/);
    expect(new Set(calls.map((c) => c.query)).size).toBe(1);
  });

  it('mail and calendar of one step run together, and both are in the journal', async () => {
    const { peak, journal } = await turn('What is in my mail and calendar?', [{ name: 'gmail_search', args: { query: 'a' } }, { name: 'calendar_list_events', args: {} }], [EMAILS[0]]);
    expect(peak).toBe(2);
    expect(journal.map((j) => j.n).sort()).toEqual(['calendar_list_events', 'gmail_search']);
    expect(journal.every((j) => j.e)).toBe(true);
  });

  it('the calendars of all accounts are read together', async () => {
    const { calls, peak } = await turn('What is in my calendar?', [{ name: 'calendar_list_events', args: {} }]);
    expect(calls).toHaveLength(3);
    expect(peak).toBe(3);
  });

  it('only lookups are marked for running together, never a tool with an effect', () => {
    const tool = (name: string, consequential = false) => ({ name, parameters: { type: 'object', properties: {} }, consequential, execute: async () => ({}) }) as unknown as PipelineTool;
    const tools = [tool('gmail_search'), tool('gmail_send_message', true), tool('write_file'), tool('something_new'), tool('drive_search', true)];
    new ToolPipeline(() => tools, { halted: () => null, started: () => undefined, note: () => undefined }, new Set(['gmail_search', 'gmail_send_message', 'write_file', 'drive_search'])).adopt();
    expect(tools.map((t) => t.executionMode)).toEqual(['parallel', 'sequential', 'sequential', 'sequential', 'sequential']);
  });

  it('many searches at once stay under one limit, and every mail is still read', async () => {
    let running = 0; let peak = 0;
    const bin = path.join(dir, 'gws.exe');
    fs.writeFileSync(bin, 'x');
    const run = createGwsGmailExecutor({
      getAccessToken: () => 't', getAccountEmail: () => EMAILS[0], configDir: dir, bindings: { record: (c: never) => c, get: () => undefined } as never,
      binaryPath: bin, expectedSha256: crypto.createHash('sha256').update('x').digest('hex'),
      runGwsFn: (async (input: { args: string[] }) => {
        const ok = (data: unknown) => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: '', timedOut: false, aborted: false });
        if (input.args.includes('list')) return ok({ messages: Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, threadId: `t${i}` })) });
        running += 1; peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
        return ok({ id: JSON.parse(input.args[input.args.length - 1]).id, payload: { headers: [] } });
      }) as never,
    });
    const all = await Promise.all(Array.from({ length: 6 }, () => run('gmail_search', { query: 'a', maxResults: 12 }, {} as never)));
    for (const r of all) expect(JSON.parse(r.output).results).toHaveLength(12);
    expect(peak).toBe(MAX_METADATA_TOTAL);
  });
});
