/**
 * Live acceptance 2026-12-07 (three Google accounts), calendar.
 * Build 296: "Add an event ... to my <account> calendar" showed an approval card for calendar_draft_event (a dry-run check that writes
 * nothing); approving it did nothing and no event existed. Build 297: the dry run was card-less, but the model still ended the turn with
 * "please approve the card" without ever calling calendar_create_event, so no card was shown and nothing was created. Now the model is not
 * offered calendar_draft_event at all: it calls calendar_create_event, which shows the one card and reports overlaps.
 * Also here: a calendar read that names no account reads every account with Calendar (merged, each event tagged, a failed account named),
 * and availability is computed from events.list because Pandesh is only granted calendar.events (freebusy answers 403 with that scope).
 * Whole Pi turns against a scripted model, through the production governed dispatch, the Google account scope and the calendar adapter
 * (fake `gws`); the test plays the owner and approves each card that appears.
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
import { coreRuleRefusalOf } from '../runtime/routing/turnFailureFacts';

const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const ACCOUNTS = ['a@example.com', 'b@example.com', 'c@example.com'];
const EVENT = { title: 'X planning B', start: '2026-12-28T10:00', end: '2026-12-28T10:30' };
const seedEvent = (id: string, summary: string, start: string, end: string) => ({ id, etag: `"${id}"`, status: 'confirmed', summary, start: { dateTime: start }, end: { dateTime: end }, htmlLink: `https://calendar.example/${id}` });

let dir: string;
let db: CoreDatabase;
let binaryPath: string;
let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

/** One fake Google per account: an insert lands in the calendar of the account whose token the call used. */
function fakeGws(opts: { seed?: Record<string, any[]>; failList?: string[]; freebusy403?: boolean } = {}) {
  const calendars = new Map<string, Map<string, any>>();
  for (const [account, list] of Object.entries(opts.seed ?? {})) calendars.set(account, new Map(list.map((e) => [e.id, e])));
  const calls: Array<{ account: string | null; method: string; resource: string }> = [];
  let armed = false; // injected failures start after the health probe

  const reply = (data: unknown): RunGwsResult => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: '', timedOut: false, aborted: false });
  const run = async (input: { args: string[]; signal?: AbortSignal }): Promise<RunGwsResult> => {
    const account = getGmailAccountEmail();
    const events = calendars.get(account ?? '') ?? new Map<string, any>();
    calendars.set(account ?? '', events);
    const method = input.args[2];
    calls.push({ account, method, resource: input.args[1] });
    if (input.args[1] === 'freebusy') return { exitCode: 1, stdout: JSON.stringify({ error: { code: 403, message: 'Request had insufficient authentication scopes.', reason: 'insufficientPermissions' } }), stderr: '', timedOut: false, aborted: false };
    if (method === 'list' && armed && opts.failList?.includes(account ?? '')) return { exitCode: 1, stdout: JSON.stringify({ error: { code: 503, message: 'backend error', reason: 'backendError' } }), stderr: '', timedOut: false, aborted: false };
    const pIdx = input.args.indexOf('--params');
    const bIdx = input.args.indexOf('--json');
    const params = pIdx >= 0 ? JSON.parse(input.args[pIdx + 1]) : {};
    const body = bIdx >= 0 ? JSON.parse(input.args[bIdx + 1]) : undefined;
    if (method === 'list') {
      const min = Date.parse(String(params.timeMin)); const max = Date.parse(String(params.timeMax ?? '9999-01-01T00:00:00Z'));
      return reply({ items: [...events.values()].filter((e) => !e.start?.dateTime || (Date.parse(e.start.dateTime) < max && Date.parse(e.end.dateTime) > min)) });
    }
    if (method === 'insert') {
      const id = `ev-${account}-${events.size + 1}`;
      const ev = { id, etag: `"${id}"`, status: 'confirmed', summary: body?.summary, start: body?.start, end: body?.end, attendees: body?.attendees, htmlLink: `https://calendar.example/${id}` };
      events.set(id, ev);
      return reply(ev);
    }
    if (method === 'get') return events.has(String(params.eventId)) ? reply(events.get(String(params.eventId))) : { exitCode: 1, stdout: JSON.stringify({ error: { code: 404, message: 'notFound', reason: 'notFound' } }), stderr: '', timedOut: false, aborted: false };
    return { exitCode: 1, stdout: JSON.stringify({ error: { code: 400, message: 'unsupported', reason: 'unsupported' } }), stderr: '', timedOut: false, aborted: false };
  };
  return { calendars, calls, arm: () => { armed = true; }, run: run as unknown as GwsCalendarAdapterConfig['runGwsFn'] };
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
async function turn(message: string, steps: Array<{ name: string; args: Record<string, unknown> }>, fakeOpts: Parameters<typeof fakeGws>[0] = {}) {
  const fake = fakeGws(fakeOpts);
  const { registry, connectors } = await wire(fake);
  fake.calls.length = 0; // the health probe above is not part of the turn
  fake.arm();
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
  return { fake, dispatched, cards, results, attemptId: att.id };
}

/** The JSON object inside a tool result's model-facing text. */
const jsonOf = (text: string) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, any>;

describe('an invite is one calendar_create_event with one card (calendar_draft_event is not offered to the model)', () => {
  it('"invite B and C to X at 12:00 from my A calendar": create runs directly, exactly one card, the event lands in A with both guests, verified', async () => {
    const invite = { title: 'X sync', start: '2026-12-28T12:00', end: '2026-12-28T12:30', attendees: ['b@example.com', 'c@example.com'], account: 'a@example.com' };
    const { fake, dispatched, cards, results } = await turn(
      'Invite b@example.com and c@example.com to "X sync" at 12:00 on 28 December 2026 from my a@example.com calendar.',
      [{ name: 'calendar_create_event', args: invite }],
    );
    // The model was never offered the dry run, and was offered the create.
    expect(model.calls[0].tools).not.toContain('calendar_draft_event');
    expect(model.calls[0].tools).toContain('calendar_create_event');
    expect(new Set(dispatched)).toEqual(new Set(['calendar_create_event'])); // dispatched again after the owner's approval, never a dry run first
    expect(cards.map((c) => c.tool)).toEqual(['calendar_create_event']);
    const created = [...fake.calendars.get('a@example.com')!.values()];
    expect(created.map((e) => e.summary)).toEqual(['X sync']);
    expect(created[0].attendees.map((a: any) => a.email)).toEqual(['b@example.com', 'c@example.com']);
    expect(fake.calendars.get('b@example.com')?.size ?? 0).toBe(0);
    expect(fake.calendars.get('c@example.com')?.size ?? 0).toBe(0);
    expect(results[0]).toMatch(/verified/i);
  });

  it('Build 331: the adapter\'s read-back reaches the judge, so a verified create is judged verified, not "executed, unverified"', async () => {
    const { attemptId } = await turn(
      'Add "X sync" 10:00-10:30 on 28 December 2026 to my a@example.com calendar.',
      [{ name: 'calendar_create_event', args: { title: 'X sync', start: '2026-12-28T10:00', end: '2026-12-28T10:30', account: 'a@example.com' } }],
    );
    const finals = db.all<{ metadata: string }>("SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'final_verification_recorded'", [attemptId]).map((e) => JSON.parse(e.metadata));
    expect(finals).toHaveLength(1);
    expect({ state: finals[0].state, verified: finals[0].verified }).toEqual({ state: 'verified', verified: ['calendar_create_event'] });
  });

  it('creating onto a busy slot: the one card names the overlap (create reports overlaps itself)', async () => {
    const { cards } = await turn(
      'Add "X planning B" 10:00-10:30 on 28 December 2026 to my b@example.com calendar.',
      [{ name: 'calendar_create_event', args: { ...EVENT, account: 'b@example.com' } }],
      { seed: { 'b@example.com': [seedEvent('b1', 'Existing B', '2026-12-28T10:15:00+01:00', '2026-12-28T10:45:00+01:00')] } },
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].text).toMatch(/overlaps/);
    expect(cards[0].text).toContain('Existing B');
  });

  // 2026-12-22: these orders were refused before the card. The card itself is unchanged.
  it('a polite order with "available" in it reaches the one card and is created', async () => {
    const { fake, cards } = await turn(
      'Can you book the first available time for "X planning" on 28 December 2026 in my a@example.com calendar?',
      [{ name: 'calendar_create_event', args: { ...EVENT, account: 'a@example.com' } }],
    );
    expect(cards.map((c) => c.tool)).toEqual(['calendar_create_event']);
    expect(fake.calls.filter((c) => c.method === 'insert')).toHaveLength(1);
  });

  it('"do not send invites yet": the event with guests is sent back, then created without them and nobody is emailed', async () => {
    const { fake, cards, results, attemptId } = await turn(
      'Schedule "X planning" for 28 December 2026 10:00 in my a@example.com calendar with b@example.com but do not send invites yet.',
      [
        { name: 'calendar_create_event', args: { ...EVENT, account: 'a@example.com', attendees: ['b@example.com'] } },
        { name: 'calendar_create_event', args: { ...EVENT, account: 'a@example.com' } },
      ],
    );
    expect(results[0]).toMatch(/said not to send invites.*again without "attendees"/);
    expect(cards).toHaveLength(1);
    expect(cards[0].text).not.toMatch(/email invitations/);
    const inserts = fake.calls.filter((c) => c.method === 'insert');
    expect(inserts).toHaveLength(1);
    const created = [...fake.calendars.get('a@example.com')!.values()];
    expect(created).toHaveLength(1);
    expect(created[0].attendees ?? []).toEqual([]);
    // The refusal is on the turn's own record, and the turn went on another way after it: not a block.
    expect(db.get("SELECT 1 AS x FROM runtime_events WHERE domain = 'attempt' AND entityId = ? AND eventType = 'connector_action_refused_by_request_intent'", [attemptId])).toBeTruthy();
    expect(coreRuleRefusalOf(db, attemptId)).toBeNull();
  });

  it('an availability-only request never reaches create: the create is refused, no card, nothing written', async () => {
    const { fake, cards, results, attemptId } = await turn(
      'Suggest three meeting slots next week without creating any events.',
      [
        { name: 'calendar_check_availability', args: { from: '2026-12-08', to: '2026-12-12' } },
        { name: 'calendar_create_event', args: EVENT },
      ],
    );
    expect(cards).toHaveLength(0);
    expect(results.filter((r) => /REFUSED, nothing was created or changed and no approval was requested/.test(r))).toHaveLength(1);
    expect(fake.calls.some((c) => c.method === 'insert')).toBe(false);
    for (const events of fake.calendars.values()) expect(events.size).toBe(0);
    // Recorded on the turn itself, where escalation looks; nothing was done after it, so no bigger model is tried.
    expect(coreRuleRefusalOf(db, attemptId)).toMatch(/asked only to look or to suggest/);
  });
});

describe('a calendar read that names no account reads every account with Calendar', () => {
  const seed = {
    'a@example.com': [seedEvent('a1', 'A only', '2026-12-28T09:00:00+01:00', '2026-12-28T09:30:00+01:00')],
    'b@example.com': [seedEvent('b1', 'B early', '2026-12-28T10:15:00+01:00', '2026-12-28T10:45:00+01:00'), seedEvent('b2', 'B late', '2026-12-28T10:30:00+01:00', '2026-12-28T11:00:00+01:00')],
    'c@example.com': [seedEvent('c1', 'C only', '2026-12-28T14:00:00+01:00', '2026-12-28T15:00:00+01:00')],
  };

  it('no account: one merged result with all three accounts\' events, each tagged, count === events.length, and one read per account', async () => {
    const { fake, results } = await turn("What's on my calendar on 28 December 2026?", [{ name: 'calendar_list_events', args: { from: '2026-12-28' } }], { seed });
    const body = jsonOf(results[0]);
    expect(body.events.map((e: any) => [e.account, e.title])).toEqual([
      ['a@example.com', 'A only'], ['b@example.com', 'B early'], ['b@example.com', 'B late'], ['c@example.com', 'C only'],
    ]);
    expect(body.count).toBe(body.events.length);
    expect(body.timeZone).toBe('Europe/Berlin');
    expect(body.accounts.map((a: any) => [a.email, a.ok, a.count])).toEqual([['a@example.com', true, 1], ['b@example.com', true, 2], ['c@example.com', true, 1]]);
    expect(body.partial).toBeUndefined();
    // No double reads: exactly one list call per account.
    expect(fake.calls.filter((c) => c.method === 'list').map((c) => c.account).sort()).toEqual(ACCOUNTS);
  });

  it('one account failing: a partial result that names the failed account (never a silent "0 events")', async () => {
    const { results } = await turn("What's on my calendar on 28 December 2026?", [{ name: 'calendar_list_events', args: { from: '2026-12-28' } }], { seed, failList: ['b@example.com'] });
    const body = jsonOf(results[0]);
    expect(body.partial).toBe(true);
    expect(body.failedAccounts).toEqual(['b@example.com']);
    expect(body.note).toMatch(/INCOMPLETE/);
    expect(body.note).toContain('b@example.com');
    expect(body.events.map((e: any) => e.title)).toEqual(['A only', 'C only']);
    expect(body.count).toBe(2);
    expect(body.accounts.find((a: any) => a.email === 'b@example.com')).toMatchObject({ ok: false });
  });

  it('every account failing is a failure, not an empty calendar', async () => {
    const { results } = await turn('What is on my calendar?', [{ name: 'calendar_list_events', args: { from: '2026-12-28' } }], { seed, failList: ACCOUNTS });
    expect(results[0]).toMatch(/Could not read any Google calendar/);
    expect(results[0]).not.toMatch(/"count":0/);
  });

  it('an explicit account still reads that one account only', async () => {
    const { fake, results } = await turn('What is on my b@example.com calendar on 28 December 2026?', [{ name: 'calendar_list_events', args: { from: '2026-12-28', account: 'b@example.com' } }], { seed });
    expect(results[0]).toContain('Google account: b@example.com');
    const body = jsonOf(results[0]);
    expect(body.events.map((e: any) => e.title)).toEqual(['B early', 'B late']);
    expect(body.accounts).toBeUndefined();
    expect(fake.calls.filter((c) => c.method === 'list').map((c) => c.account)).toEqual(['b@example.com']);
  });

  it('availability without an account merges busy time across accounts and works with the calendar.events scope (no freebusy call, no 403)', async () => {
    const { fake, results } = await turn('When am I free on 28 December 2026?', [{ name: 'calendar_check_availability', args: { from: '2026-12-28T09:00', to: '2026-12-28T12:00', durationMinutes: 30, count: 10 } }], { seed });
    const body = jsonOf(results[0]);
    expect(fake.calls.some((c) => c.resource === 'freebusy')).toBe(false);
    expect(body.busy.map((b: any) => b.account)).toEqual(['a@example.com', 'b@example.com', 'b@example.com']);
    // Busy 09:00-09:30 (A) and 10:15-11:00 (B): 09:30-10:15 and 11:00-12:00 stay free on every calendar.
    expect(body.free.map((f: any) => f.startLocal.slice(-5))).toEqual(['09:30', '11:00']);
    expect(body.suggestedSlots.map((s: any) => s.startLocal)).toEqual(['2026-12-28T09:30', '2026-12-28T11:00', '2026-12-28T11:30']);
    expect(body.accounts).toHaveLength(3);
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
