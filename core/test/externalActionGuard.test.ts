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

const base = { correlationId: 'conv-dup-1', cwd: process.cwd(), actor: 'core', clientId: 'client-1' };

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


async function setup() {
  setGmailAccessToken('tok', new Date(Date.now() + 3_600_000).toISOString(), ACCOUNTS[0], [CAL_SCOPE], { primary: true });
  const fake = fakeGws();
  const { reg, connectors } = wire(fake);
  await connectors.get('google_calendar')!.probeHealth();
  setConnectorPermission(db, { hostVerified: true, connectorId: 'google_calendar', tier: 'execute', granted: true, actor: 'operator' });
  const run = (extra: Record<string, unknown>, args: Record<string, unknown>) => dispatchConnectorAction(db, reg, connectors as never, { ...base, toolName: 'calendar_create_event', arguments: args, ...extra } as never);
  const create = async (correlationId: string, args: Record<string, unknown>, requestText?: string) => {
    const extra = { correlationId, ...(requestText ? { requestText } : {}) };
    const requested = await run(extra, args);
    if (requested.outcome !== 'approval_required') return requested;
    resolveCapabilityApproval(db, decisionFrom(requested.approval));
    return run(extra, args);
  };
  return { fake, run, create };
}

describe('duplicate protection for external actions', () => {
  const event = { title: 'Dentist', start: '2026-12-30T10:30:00+01:00', end: '2026-12-30T11:00:00+01:00' };

  it('does not create the same event twice when a retry arrives with a new correlation id', async () => {
    const { fake, create } = await setup();
    const first = await create('corr-a', event, 'create the dentist event');
    expect(first.outcome).toBe('executed');
    const second = await create('corr-b', event, 'create the dentist event');
    expect(second.outcome).toBe('denied');
    if (second.outcome === 'denied') expect(second.reason).toMatch(/already succeeded/);
    expect(fake.events.size).toBe(1);
  });

  it('the same call re-dispatched (a refreshed card, a restart) still returns its own result', async () => {
    const { fake, create, run } = await setup();
    expect((await create('corr-a', event, 'create the dentist event')).outcome).toBe('executed');
    const again = await run({ correlationId: 'corr-a', requestText: 'create the dentist event' }, event);
    expect(again.outcome).toBe('executed');
    expect(fake.events.size).toBe(1);
  });

  it('a person who asks for it again goes through the normal approval', async () => {
    const { fake, create } = await setup();
    await create('corr-a', event, 'create the dentist event');
    const again = await create('corr-c', event, 'create the dentist event again please');
    expect(again.outcome).toBe('executed');
    expect(fake.events.size).toBe(2);
  });

  it('a different action is not blocked', async () => {
    const { fake, create } = await setup();
    await create('corr-a', event, 'create the dentist event');
    const other = await create('corr-d', { ...event, title: 'Haircut' }, 'create the haircut event');
    expect(other.outcome).toBe('executed');
    expect(fake.events.size).toBe(2);
  });
});
