/**
 * Live acceptance 2026-12-07 (Build 296, three Google accounts): "Add an event ... to my <account> calendar" showed an approval card for
 * calendar_draft_event (a dry-run check that writes nothing). Approving it did nothing, the model said "approve the card to finalize" and
 * the turn ended, so no event existed. The check is read-like now: no card, its result goes straight back to the model, and the one card
 * is the real calendar_create_event. Whole Pi turns against a scripted model, through the production governed dispatch, the Google
 * account scope and the calendar adapter (fake `gws`); the test plays the owner and approves each card that appears.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { dispatchConnectorAction } from '../domain/connectorDispatch';
import { resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { setConnectorPermission } from '../domain/connectors';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { buildConnectorAdapters, CONNECTOR_CREDENTIAL_ENV } from '../runtime/connectors/connectorDefinitions';
import { createGwsCalendarExecutor, createGwsCalendarPrepare, createGwsCalendarProbe, type GwsCalendarAdapterConfig } from '../runtime/connectors/gwsCalendarAdapter';
import { scopeGoogleExecutor, scopeGooglePrepare } from '../runtime/connectors/googleAccountScope';
import { clearGmailAccessToken, getGmailAccessToken, getGmailAccountEmail, googleScopeGranted, setGmailAccessToken } from '../runtime/connectors/gmailAccessTokenStore';
import type { RunGwsResult } from '../runtime/connectors/gwsTransport';
import type { ApprovalRecord } from '../shared/wireTypes';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const ACCOUNTS = ['a@example.com', 'b@example.com', 'c@example.com'];
const EVENT = { title: 'X planning B', start: '2026-12-28T10:00', end: '2026-12-28T10:30' };

let dir: string;
let db: CoreDatabase;
let binaryPath: string;
let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

/** One fake Google per account: an insert lands in the calendar of the account whose token the call used. */
function fakeGws() {
  const calendars = new Map<string, Map<string, any>>();
  const calls: Array<{ account: string | null; method: string }> = [];
  const reply = (data: unknown): RunGwsResult => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: '', timedOut: false, aborted: false });
  const run = async (input: { args: string[]; signal?: AbortSignal }): Promise<RunGwsResult> => {
    const account = getGmailAccountEmail();
    const events = calendars.get(account ?? '') ?? new Map<string, any>();
    calendars.set(account ?? '', events);
    const method = input.args[2];
    calls.push({ account, method });
    const pIdx = input.args.indexOf('--params');
    const bIdx = input.args.indexOf('--json');
    const params = pIdx >= 0 ? JSON.parse(input.args[pIdx + 1]) : {};
    const body = bIdx >= 0 ? JSON.parse(input.args[bIdx + 1]) : undefined;
    if (method === 'list') return reply({ items: [...events.values()] });
    if (method === 'insert') {
      const id = `ev-${account}-${events.size + 1}`;
      const ev = { id, etag: `"${id}"`, status: 'confirmed', summary: body?.summary, start: body?.start, end: body?.end, htmlLink: `https://calendar.example/${id}` };
      events.set(id, ev);
      return reply(ev);
    }
    if (method === 'get') return events.has(String(params.eventId)) ? reply(events.get(String(params.eventId))) : { exitCode: 1, stdout: JSON.stringify({ error: { code: 404, message: 'notFound', reason: 'notFound' } }), stderr: '', timedOut: false, aborted: false };
    return { exitCode: 1, stdout: JSON.stringify({ error: { code: 400, message: 'unsupported', reason: 'unsupported' } }), stderr: '', timedOut: false, aborted: false };
  };
  return { calendars, calls, run: run as unknown as GwsCalendarAdapterConfig['runGwsFn'] };
}

const decisionFrom = (a: ApprovalRecord) => ({
  hostVerified: true, approvalId: a.id, resolution: 'approved' as const, attemptId: a.attemptId,
  expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus,
  requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash,
  actor: 'client-1', clientId: 'client-1', idempotencyKey: `approve:${a.id}`,
});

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

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-draft-nocard-'));
  binaryPath = path.join(dir, 'fake-gws.exe');
  fs.writeFileSync(binaryPath, 'pinned-for-test');
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  delete process.env[CONNECTOR_CREDENTIAL_ENV.google_calendar];
  model.calls.length = 0;
  clearGmailAccessToken();
});
afterEach(() => { clearGmailAccessToken(); try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

async function wire(fake: ReturnType<typeof fakeGws>) {
  ACCOUNTS.forEach((email, i) => setGmailAccessToken('tok', new Date(Date.now() + 3_600_000).toISOString(), email, [CAL_SCOPE], { primary: i === 0 }));
  const cfg: GwsCalendarAdapterConfig = {
    getAccessToken: () => getGmailAccessToken(),
    getAccountEmail: () => getGmailAccountEmail(),
    hasCalendarScope: () => googleScopeGranted(CAL_SCOPE),
    configDir: path.join(dir, 'config'),
    binaryPath,
    expectedSha256: crypto.createHash('sha256').update(fs.readFileSync(binaryPath)).digest('hex'),
    timeZone: () => 'Europe/Berlin',
    runGwsFn: fake.run,
    now: () => Date.parse('2026-12-07T09:00:00Z'),
  };
  const connectors = buildConnectorAdapters({
    google_calendar: {
      isConnected: () => getGmailAccountEmail() !== null && googleScopeGranted(CAL_SCOPE),
      probe: createGwsCalendarProbe(cfg),
      executor: scopeGoogleExecutor(createGwsCalendarExecutor(cfg)),
      prepare: scopeGooglePrepare(createGwsCalendarPrepare(cfg)),
    },
  });
  const registry = new GovernedCapabilityRegistry();
  for (const adapter of connectors.values()) registry.register(adapter);
  await connectors.get('google_calendar')!.probeHealth();
  for (const tier of ['read', 'draft', 'execute'] as const) setConnectorPermission(db, { hostVerified: true, connectorId: 'google_calendar', tier, granted: true, actor: 'operator' });
  return { registry, connectors };
}

/** One whole chat turn: the model works through `steps` (one tool call per model call, then a closing text). */
async function turn(message: string, steps: Array<{ name: string; args: Record<string, unknown> }>) {
  const fake = fakeGws();
  const { registry, connectors } = await wire(fake);
  const dispatched: string[] = [];
  const cards: Array<{ tool: string; text: string }> = [];
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  const bridge = {
    definitions: [...connectors.values()].flatMap((a) => a.definitions().map((d) => ({ name: d.name, description: d.description, parameters: d.parameters, tier: a.tier(d.name) }))),
    describeServices: () => ['- Google Calendar: connected and verified'],
    accountKey: () => getGmailAccountEmail() ?? null,
    dispatch: async (tool: string, args: Record<string, unknown>) => {
      dispatched.push(tool);
      const outcome = await dispatchConnectorAction(db, registry, connectors as never, {
        correlationId: att.id, toolName: tool, arguments: args, cwd: process.cwd(), actor: 'core', clientId: 'client-1',
        requestText: message, permissionScope: att.id, scopeIdentity: att.id,
      });
      if (outcome.outcome === 'approval_required') {
        cards.push({ tool, text: JSON.stringify(outcome.approval) });
        resolveCapabilityApproval(db, decisionFrom(outcome.approval)); // the owner clicks Approve
      }
      return outcome;
    },
  };
  let step = 0;
  script = (call) => {
    if (afterToolResult(call) !== null && step >= steps.length) return { text: 'done' };
    const next = steps[step];
    step += 1;
    return next ? { tool: next } : { text: 'done' };
  };
  await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', connectors: bridge } as never);
  const results = model.calls.map((c) => afterToolResult(c)).filter((t): t is string => Boolean(t));
  return { fake, dispatched, cards, results };
}

describe('calendar_draft_event is a check, not an action', () => {
  it('"add an event to account B": the draft runs with no card, then create gets exactly one card and the event lands in account B, verified', async () => {
    const { fake, dispatched, cards, results } = await turn(
      'Add an event "X planning B" at 10:00-10:30 on 28 December 2026 to my b@example.com calendar.',
      [
        { name: 'calendar_draft_event', args: { ...EVENT, account: 'b@example.com' } },
        { name: 'calendar_create_event', args: { ...EVENT, account: 'b@example.com' } },
      ],
    );
    expect(dispatched.filter((t) => t === 'calendar_draft_event')).toHaveLength(1);
    // The draft's result went straight back to the model.
    expect(results[0]).toContain('Nothing was created');
    // Exactly one card, and it is the create's.
    expect(cards.map((c) => c.tool)).toEqual(['calendar_create_event']);
    expect([...fake.calendars.get('b@example.com')!.values()].map((e) => e.summary)).toEqual(['X planning B']);
    expect(fake.calendars.get('a@example.com')?.size ?? 0).toBe(0);
    expect(fake.calendars.get('c@example.com')?.size ?? 0).toBe(0);
    expect(results[1]).toMatch(/verified/i);
  });

  it('an availability-only request never reaches create: the draft and the create are both refused, no card, nothing written', async () => {
    const { fake, cards, results } = await turn(
      'Suggest three meeting slots next week without creating any events.',
      [
        { name: 'calendar_check_availability', args: { from: '2026-12-08', to: '2026-12-12' } },
        { name: 'calendar_draft_event', args: EVENT },
        { name: 'calendar_create_event', args: EVENT },
      ],
    );
    expect(cards).toHaveLength(0);
    expect(results.filter((r) => /REFUSED, nothing was created or changed and no approval was requested/.test(r))).toHaveLength(2);
    expect(fake.calls.some((c) => c.method === 'insert')).toBe(false);
    for (const events of fake.calendars.values()) expect(events.size).toBe(0);
  });
});

describe('a draft-tier tool that really writes still needs its approval', () => {
  it('gmail_create_draft asks for a card and calendar_draft_event does not', async () => {
    const connectors = buildConnectorAdapters({ gmail: { isConnected: () => true, probe: async () => ({ ok: true }), executor: async () => ({ status: 'succeeded', exitCode: 0, output: 'drafted' }) } });
    await connectors.get('gmail')!.probeHealth();
    const registry = new GovernedCapabilityRegistry();
    for (const adapter of connectors.values()) registry.register(adapter);
    setConnectorPermission(db, { hostVerified: true, connectorId: 'gmail', tier: 'draft', granted: true, actor: 'operator' });
    expect(registry.classify('gmail_create_draft')).toEqual({ capabilityId: 'gmail', risk: 'consequential' });
    const result = await dispatchConnectorAction(db, registry, connectors as never, {
      correlationId: 'conv-gmail-draft', cwd: process.cwd(), actor: 'core', clientId: 'client-1',
      toolName: 'gmail_create_draft', arguments: { to: ['x@example.com'], subject: 'hi', bodyText: 'hi' },
      requestText: 'Write a draft email to x@example.com saying hi.',
    });
    expect(result.outcome).toBe('approval_required');

    const calendar = buildConnectorAdapters({});
    const calendarRegistry = new GovernedCapabilityRegistry();
    for (const adapter of calendar.values()) calendarRegistry.register(adapter);
    expect(calendarRegistry.classify('calendar_draft_event')).toEqual({ capabilityId: 'google_calendar', risk: 'read_only' });
    for (const tool of ['calendar_create_event', 'calendar_update_event', 'calendar_delete_event']) expect(calendarRegistry.classify(tool)?.risk).toBe('consequential');
  });
});
