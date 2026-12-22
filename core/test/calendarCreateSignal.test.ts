/**
 * Live acceptance 2026-12-07 (Build 295, three Google accounts): calendar_create_event "succeeded" with the output
 * "t.signal?.addEventListener is not a function" and no event existed.
 *   1. The governed registry handed `{ correlationId }` to the connector's prepare hook where it expects an AbortSignal, so the
 *      real transport (`input.signal?.addEventListener`) threw.
 *   2. The Pi engine read the failure flag of a tool that THREW from the wrong place and recorded the call as succeeded.
 * The layers here are the production ones: governed dispatch -> scopeGooglePrepare/scopeGoogleExecutor -> the calendar adapter,
 * with a fake `gws` that behaves like the real transport on its `signal` (it rejects anything that is not an AbortSignal).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { dispatchConnectorAction } from '../domain/connectorDispatch';
import { createConversation } from '../domain/conversations';
import { startDelegation } from '../domain/delegation';
import { submitRequest } from '../domain/submission';
import { resolveCapabilityApproval } from '../domain/capabilityDispatch';
import { setConnectorPermission } from '../domain/connectors';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { buildConnectorAdapters, CONNECTOR_CREDENTIAL_ENV } from '../runtime/connectors/connectorDefinitions';
import { createGwsCalendarExecutor, createGwsCalendarPrepare, createGwsCalendarProbe, type GwsCalendarAdapterConfig } from '../runtime/connectors/gwsCalendarAdapter';
import { scopeGoogleExecutor, scopeGooglePrepare } from '../runtime/connectors/googleAccountScope';
import { clearGmailAccessToken, getGmailAccessToken, getGmailAccountEmail, googleScopeGranted, setGmailAccessToken } from '../runtime/connectors/gmailAccessTokenStore';
import { toolCallFailed } from '../runtime/piAgentEngine';
import type { RunGwsResult } from '../runtime/connectors/gwsTransport';
import type { ApprovalRecord } from '../shared/wireTypes';

const CAL_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const ACCOUNTS = ['a@example.com', 'b@example.com', 'c@example.com'];

let dir: string;
let db: CoreDatabase;
let binaryPath: string;

/** A one-calendar fake of Google that, like runGws, calls signal.addEventListener when a signal is given. */
function fakeGws() {
  const events = new Map<string, any>();
  const signals: unknown[] = [];
  const reply = (data: unknown): RunGwsResult => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: '', timedOut: false, aborted: false });
  const run = async (input: { args: string[]; signal?: AbortSignal }): Promise<RunGwsResult> => {
    signals.push(input.signal);
    // The same line as gwsTransport.runGws: throws for anything that is not an AbortSignal.
    input.signal?.addEventListener('abort', () => undefined, { once: true });
    const method = input.args[2];
    const pIdx = input.args.indexOf('--params');
    const bIdx = input.args.indexOf('--json');
    const params = pIdx >= 0 ? JSON.parse(input.args[pIdx + 1]) : {};
    const body = bIdx >= 0 ? JSON.parse(input.args[bIdx + 1]) : undefined;
    if (method === 'list') return reply({ items: [...events.values()] });
    if (method === 'insert') {
      const id = `ev${events.size + 1}`;
      const ev = { id, etag: `"${id}"`, status: 'confirmed', summary: body?.summary, start: body?.start, end: body?.end, htmlLink: `https://calendar.example/${id}` };
      events.set(id, ev);
      return reply(ev);
    }
    if (method === 'get') return events.has(String(params.eventId)) ? reply(events.get(String(params.eventId))) : { exitCode: 1, stdout: JSON.stringify({ error: { code: 404, message: 'notFound', reason: 'notFound' } }), stderr: '', timedOut: false, aborted: false };
    return { exitCode: 1, stdout: JSON.stringify({ error: { code: 400, message: 'unsupported', reason: 'unsupported' } }), stderr: '', timedOut: false, aborted: false };
  };
  return { events, signals, run: run as unknown as GwsCalendarAdapterConfig['runGwsFn'] };
}

function wire(fake: ReturnType<typeof fakeGws>) {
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
  const reg = new GovernedCapabilityRegistry();
  for (const adapter of connectors.values()) reg.register(adapter);
  return { reg, connectors };
}

const decisionFrom = (a: ApprovalRecord) => ({
  hostVerified: true, approvalId: a.id, resolution: 'approved' as const, attemptId: a.attemptId,
  expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus,
  requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash,
  actor: 'client-1', clientId: 'client-1', idempotencyKey: `approve:${a.id}`,
});

const base = { correlationId: 'conv-cal-signal', cwd: process.cwd(), actor: 'core', clientId: 'client-1' };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-signal-'));
  binaryPath = path.join(dir, 'fake-gws.exe');
  fs.writeFileSync(binaryPath, 'pinned-for-test');
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  delete process.env[CONNECTOR_CREDENTIAL_ENV.google_calendar];
});
afterEach(() => { db.close(); clearGmailAccessToken(); fs.rmSync(dir, { recursive: true, force: true }); });

async function createThroughGovernedDispatch(emails: string[], args: Record<string, unknown>) {
  emails.forEach((email, i) => setGmailAccessToken('tok', new Date(Date.now() + 3_600_000).toISOString(), email, [CAL_SCOPE], { primary: i === 0 }));
  const fake = fakeGws();
  const { reg, connectors } = wire(fake);
  await connectors.get('google_calendar')!.probeHealth();
  setConnectorPermission(db, { hostVerified: true, connectorId: 'google_calendar', tier: 'execute', granted: true, actor: 'operator' });
  const call = { ...base, toolName: 'calendar_create_event', arguments: args };
  const requested = await dispatchConnectorAction(db, reg, connectors as never, call);
  if (requested.outcome !== 'approval_required') throw new Error(`expected approval_required, got ${requested.outcome}`);
  resolveCapabilityApproval(db, decisionFrom(requested.approval));
  const executed = await dispatchConnectorAction(db, reg, connectors as never, call);
  return { fake, executed };
}

describe('calendar_create_event through governed dispatch and the Google account scope', () => {
  const event = { title: 'Acceptance test', start: '2026-12-30T10:30:00+01:00', end: '2026-12-30T11:00:00+01:00' };

  it('creates the event on the named account when several accounts are connected, and only a real AbortSignal reaches the transport', async () => {
    const { fake, executed } = await createThroughGovernedDispatch(ACCOUNTS, { ...event, account: ACCOUNTS[1] });
    expect(executed.outcome).toBe('executed');
    if (executed.outcome !== 'executed') return;
    expect(executed.toolInvocation.status).toBe('succeeded');
    expect(fake.events.size).toBe(1);
    expect(fake.signals.length).toBeGreaterThan(0);
    for (const s of fake.signals) expect(s === undefined || s instanceof AbortSignal).toBe(true);
  });

  it('creates the event with a single connected account', async () => {
    const { fake, executed } = await createThroughGovernedDispatch([ACCOUNTS[0]], event);
    expect(executed.outcome).toBe('executed');
    if (executed.outcome !== 'executed') return;
    expect(executed.toolInvocation.status).toBe('succeeded');
    expect(fake.events.size).toBe(1);
    for (const s of fake.signals) expect(s === undefined || s instanceof AbortSignal).toBe(true);
  });
});

describe('a specialist\'s calendar entry is judged by the person\'s own message too', () => {
  const event = { title: 'Lunch', start: '2026-12-30T12:30:00+01:00', end: '2026-12-30T13:00:00+01:00' };
  /** The person's turn, a specialist working for it, and the specialist's calendar call. */
  async function throughSpecialist(person: string, brief: string, clientId = 'client-1', attendees?: string[]) {
    setGmailAccessToken('tok', new Date(Date.now() + 3_600_000).toISOString(), ACCOUNTS[0], [CAL_SCOPE], { primary: true });
    const { reg, connectors } = wire(fakeGws());
    await connectors.get('google_calendar')!.probeHealth();
    setConnectorPermission(db, { hostVerified: true, connectorId: 'google_calendar', tier: 'execute', granted: true, actor: 'operator' });
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'test' });
    const lead = submitRequest(db, { clientId, currentMessage: person, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: dir, capability: { hasWorkspace: true, gitCapable: false }, correlationId: 'corr-lead', toolPermissionPolicy: {} } as Parameters<typeof submitRequest>[1]);
    const child = startDelegation(db, { parentAttemptId: lead.attempt.id, toAgentId: 'personal', brief, clientId, defaults: { selectedProvider: 'ollama', selectedModel: 'zeta:1b' }, workspaceRoot: dir, conversation: 'own' });
    const r = await dispatchConnectorAction(db, reg, connectors as never, { ...base, correlationId: child.conversationId!, permissionScope: child.attemptId!, scopeIdentity: child.attemptId!, toolName: 'calendar_create_event', arguments: { ...event, ...(attendees ? { attendees } : {}) }, requestText: brief });
    return attendees ? r : r.outcome;
  }

  it('refuses when the person asked only for suggestions, whatever the brief says', async () => {
    expect(await throughSpecialist('Find a lunch slot with Anna this week. Only suggest slots, do not create anything.', 'Create a lunch event with Anna on Wednesday at 12:30.')).toBe('denied');
  });
  it('refuses when the brief asks only for suggestions', async () => {
    expect(await throughSpecialist('Schedule lunch with Anna on Wednesday at 12:30.', 'Suggest three free slots for lunch, without creating events.')).toBe('denied');
  });
  it('guests are left off when the person said so and the brief forgot it', async () => {
    const person = 'Schedule lunch with Anna on Wednesday at 12:30, but do not send her an invite yet.'; const brief = 'Create a lunch event with Anna on Wednesday at 12:30.';
    const r = await throughSpecialist(person, brief, 'client-1', ['anna@example.com']) as { outcome: string; approval?: { summary?: unknown } };
    expect(r.outcome).toBe('approval_required');
    const card = JSON.stringify(db.all('SELECT * FROM approvals'));
    expect(card).toContain('NOT invited: anna@example.com');
    expect(card).not.toContain('Google will email invitations');
    expect(await throughSpecialist(person, brief)).toBe('approval_required');
  });
  it('guests stay off when the model wraps its arguments once more', async () => {
    setGmailAccessToken('tok', new Date(Date.now() + 3_600_000).toISOString(), ACCOUNTS[0], [CAL_SCOPE], { primary: true });
    const { reg, connectors } = wire(fakeGws());
    await connectors.get('google_calendar')!.probeHealth();
    setConnectorPermission(db, { hostVerified: true, connectorId: 'google_calendar', tier: 'execute', granted: true, actor: 'operator' });
    const r = await dispatchConnectorAction(db, reg, connectors as never, { ...base, toolName: 'calendar_create_event', arguments: { account: ACCOUNTS[0], arguments: { ...event, attendees: ['anna@example.com'] } }, requestText: 'Schedule lunch with Anna on Wednesday at 12:30 but dont invite her yet' });
    expect(r.outcome).toBe('approval_required');
    const card = JSON.stringify(db.all('SELECT * FROM approvals'));
    expect(card).toContain('NOT invited: anna@example.com');
    expect(card).not.toContain('Google will email invitations');
    expect(JSON.parse(String((db.get('SELECT summary FROM approvals') as { summary: string }).summary)).arguments.account).toBe(ACCOUNTS[0]);
  });
  it('asks when both want the entry', async () => {
    expect(await throughSpecialist('Schedule lunch with Anna on Wednesday at 12:30.', 'Create a lunch event with Anna on Wednesday at 12:30.')).toBe('approval_required');
  });
});

describe('a tool that threw is recorded as failed', () => {
  it('reads the failure flag pi-agent-core puts on the hook context for a thrown tool', () => {
    // pi-agent-core: a throwing tool becomes { result: { content: [{ type: "text", text: message }] }, isError: true }; `result.isError` is absent.
    const thrown = { isError: true, result: { content: [{ type: 'text', text: 't.signal?.addEventListener is not a function' }] } };
    expect(toolCallFailed(thrown)).toBe(true);
  });

  it('still honours a result that reports its own error, and does not flag a good result', () => {
    expect(toolCallFailed({ isError: false, result: { isError: true } })).toBe(true);
    expect(toolCallFailed({ isError: false, result: { content: [{ type: 'text', text: 'ok' }] } })).toBe(false);
  });
});
