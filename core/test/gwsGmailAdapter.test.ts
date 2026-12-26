/**
 * Focused tests for the Gmail-specific static allowlist over the `gws`
 * transport (feasibility checkpoint, AI_OS_ARCHITECTURE.md "Google Workspace
 * CLI (`gws`) as connector transport" and "Gmail draft-bound send safety").
 * `runGwsFn` is injected exactly like every other connector's `probe`/
 * `executor` override, so these prove the allowlist/validation/error-mapping/
 * digest logic without spawning any process.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import {
  createGwsGmailExecutor,
  createGwsGmailProbe,
  MAX_METADATA_CONCURRENCY,
  wordFormVariants,
  type GwsGmailAdapterConfig,
  type GwsGmailDraftBindingStore,
  type StoredGmailDraftBinding,
} from '../runtime/connectors/gwsGmailAdapter';
import { computeGmailDraftDigest, type GmailDraftContent } from '../runtime/connectors/gmailDraftDigest';
import { ATTACHMENT_MAX_OUTPUT_CHARS, type RunGwsResult } from '../runtime/connectors/gwsTransport';
import type { ToolExecutionContext } from '../runtime/toolRunner';

let dir: string;
let binaryPath: string;
let ctx: ToolExecutionContext;
let accessToken: string | null;
let accountEmail: string | null;

function fakeDigestFor(p: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function fakeBindingStore(): GwsGmailDraftBindingStore {
  const store = new Map<string, StoredGmailDraftBinding>();
  return {
    record: (content: GmailDraftContent) => {
      const binding: StoredGmailDraftBinding = { ...content, digest: computeGmailDraftDigest(content) };
      store.set(content.draftId, binding);
      return binding;
    },
    get: (draftId: string) => store.get(draftId),
  };
}

function baseConfig(overrides: Partial<GwsGmailAdapterConfig> = {}): GwsGmailAdapterConfig {
  return {
    getAccessToken: () => accessToken,
    getAccountEmail: () => accountEmail,
    configDir: path.join(dir, 'config'),
    binaryPath,
    expectedSha256: fakeDigestFor(binaryPath),
    bindings: fakeBindingStore(),
    ...overrides,
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gws-gmail-adapter-'));
  binaryPath = path.join(dir, 'fake-gws.exe');
  fs.writeFileSync(binaryPath, 'not a real binary, only used for digest pinning in tests');
  ctx = { cwd: dir, signal: new AbortController().signal };
  accessToken = null;
  accountEmail = null;
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function stubRunGws(result: Partial<RunGwsResult>): () => Promise<RunGwsResult> {
  return async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, aborted: false, ...result });
}

describe('createGwsGmailExecutor: static allowlist', () => {
  it('refuses any tool name outside the fixed four, before ever touching a token or the binary', async () => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_delete_everything', {}, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gws_not_allowlisted');
  });

  it('fails closed with no action taken when no access token is present', async () => {
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('connector_not_configured');
  });

  it('fails closed with no action taken when no account is connected (no account email)', async () => {
    accessToken = 'token';
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('connector_not_configured');
  });

  it('fails closed when the pinned binary is missing', async () => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({ binaryPath: path.join(dir, 'nope.exe'), runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gws_binary_unavailable');
  });

  it('fails closed when the binary digest does not match the pinned value (tamper detection)', async () => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({ expectedSha256: 'f'.repeat(64), runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gws_binary_unavailable');
    expect(result.output).toMatch(/digest mismatch/);
  });

  it('reports cancellation distinctly from a normal failure', async () => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({ aborted: true, exitCode: null }) }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.resultCategory).toBe('gws_cancelled');
  });

  it('reports a timeout distinctly from a normal failure', async () => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({ timedOut: true, exitCode: null }) }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.resultCategory).toBe('gws_timeout');
  });

  it('maps a Google API error JSON into a readable, non-secret failure', async () => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
    const executor = createGwsGmailExecutor(baseConfig({
      runGwsFn: stubRunGws({ exitCode: 1, stdout: '{"error":{"code":401,"message":"Request had invalid authentication credentials.","reason":"authError"}}' }),
    }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.status).toBe('failed');
    expect(result.output).toMatch(/authError/);
    expect(result.output).toMatch(/401/);
    expect(result.output).not.toMatch(/token/i);
  });
});

describe('gmail_search', () => {
  beforeEach(() => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
  });

  it('bounds maxResults regardless of what is requested, and never auto-paginates', async () => {
    let listArgs: string[] = [];
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('list')) { listArgs = input.args; return { exitCode: 0, stdout: '{"messages":[]}', stderr: '', timedOut: false, aborted: false }; }
      return { exitCode: 0, stdout: '{}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    await executor('gmail_search', { maxResults: 999999 }, ctx);
    const paramsIndex = listArgs.indexOf('--params');
    const params = JSON.parse(listArgs[paramsIndex + 1]);
    expect(params.maxResults).toBeLessThanOrEqual(50);
    expect(listArgs).not.toContain('--page-all');
  });

  it('lists ids then fetches bounded per-message metadata, returning subject/from/date/snippet', async () => {
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('list')) {
        return { exitCode: 0, stdout: '{"messages":[{"id":"m1","threadId":"t1"},{"id":"m2","threadId":"t2"}]}', stderr: '', timedOut: false, aborted: false };
      }
      const paramsIndex = input.args.indexOf('--params');
      const params = JSON.parse(input.args[paramsIndex + 1]);
      const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
      const bodies: Record<string, unknown> = {
        m1: { id: 'm1', threadId: 't1', snippet: 'hi there', payload: { headers: [{ name: 'Subject', value: 'Hello' }, { name: 'From', value: 'a@example.com' }], body: { data: b64('x') } } },
        m2: { id: 'm2', threadId: 't2', snippet: 'bye', payload: { headers: [{ name: 'Subject', value: 'Bye' }, { name: 'From', value: 'b@example.com' }], body: { data: b64('y') } } },
      };
      return { exitCode: 0, stdout: JSON.stringify(bodies[params.id as string]), stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_search', { query: 'is:unread' }, ctx);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    expect(parsed.results).toHaveLength(2);
    expect(parsed.results[0]).toMatchObject({ id: 'm1', subject: 'Hello', from: 'a@example.com', snippet: 'hi there' });
  });

  it('a single failed per-message metadata lookup does not fail the whole search (partial results)', async () => {
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('list')) {
        return { exitCode: 0, stdout: '{"messages":[{"id":"m1"},{"id":"m2"}]}', stderr: '', timedOut: false, aborted: false };
      }
      const paramsIndex = input.args.indexOf('--params');
      const params = JSON.parse(input.args[paramsIndex + 1]);
      if (params.id === 'm1') return { exitCode: 1, stdout: '{"error":{"code":404,"message":"not found"}}', stderr: '', timedOut: false, aborted: false };
      return { exitCode: 0, stdout: '{"id":"m2","payload":{"headers":[{"name":"Subject","value":"ok"}]}}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_search', {}, ctx);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0].subject).toBe('ok');
  });

  it('fetches per-message metadata with bounded concurrency and preserves list order', async () => {
    // 6 stubs > MAX_METADATA_CONCURRENCY (5). Each get is held on a pending gate
    // until every already-dispatched lookup has been logged, so the peak in-flight
    // count is provable (bounded by the cap) — then gates open in reverse order to
    // prove the result list keeps the original list order regardless of completion.
    let inFlight = 0;
    let peak = 0;
    const dispatchOrder: string[] = [];
    let openSignal: (() => void) | null = null;
    const openPromise = new Promise<void>((resolve) => { openSignal = resolve; });
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('list')) {
        const stubs = Array.from({ length: 6 }, (_, i) => ({ id: `m${i + 1}`, threadId: `t${i + 1}` }));
        return { exitCode: 0, stdout: JSON.stringify({ messages: stubs }), stderr: '', timedOut: false, aborted: false };
      }
      const params = JSON.parse(input.args[input.args.indexOf('--params') + 1]) as { id: string };
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      dispatchOrder.push(params.id);
      if (dispatchOrder.length >= MAX_METADATA_CONCURRENCY) openSignal?.();
      await new Promise<void>((resolve) => { setTimeout(resolve, Math.floor(Math.random() * 20)); });
      await openPromise;
      inFlight -= 1;
      return { exitCode: 0, stdout: JSON.stringify({ id: params.id, threadId: '', payload: { headers: [{ name: 'Subject', value: `subject-of-${params.id}` }], body: { data: '' } } }), stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_search', { maxResults: 50 }, ctx);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    // Order is preserved from the list, not from completion order.
    expect(parsed.results.map((r: { subject: string }) => r.subject)).toEqual([
      'subject-of-m1', 'subject-of-m2', 'subject-of-m3', 'subject-of-m4', 'subject-of-m5', 'subject-of-m6',
    ]);
    // Fan-out really happened (more than one lookup overlapped)…
    expect(peak).toBeGreaterThan(1);
    // …but never exceeded the bound.
    expect(peak).toBeLessThanOrEqual(MAX_METADATA_CONCURRENCY);
    // The dispatcher starts in list order before any gate opens.
    expect(dispatchOrder.slice(0, MAX_METADATA_CONCURRENCY)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
  });
});

describe('gmail_read_thread', () => {
  beforeEach(() => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
  });

  it('requires threadId before ever invoking gws', async () => {
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_read_thread', {}, ctx);
    expect(result.resultCategory).toBe('gws_invalid_arguments');
  });

  it('parses every message in the thread payload', async () => {
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
    const thread = {
      id: 't1',
      messages: [
        { id: 'm1', threadId: 't1', payload: { headers: [{ name: 'Subject', value: 'Hi' }], body: { data: b64('hello') } } },
        { id: 'm2', threadId: 't1', payload: { headers: [{ name: 'Subject', value: 'Re: Hi' }], body: { data: b64('reply') } } },
      ],
    };
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({ stdout: JSON.stringify(thread) }) }));
    const result = await executor('gmail_read_thread', { threadId: 't1' }, ctx);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[1].bodyText).toBe('reply');
  });

  it('the id of a message in the thread opens the thread too, another error is told as it is', async () => {
    const calls: string[] = [];
    const answer = (stdout: string, exitCode = 0) => ({ exitCode, stdout, stderr: '', timedOut: false, aborted: false });
    const gws = (code: number) => async (input: { args: string[] }) => {
      const id = JSON.parse(input.args[input.args.indexOf('--params') + 1]).id as string; calls.push(`${input.args[2]} ${id}`);
      if (input.args[2] === 'messages') return answer(JSON.stringify({ id, threadId: 't1' }));
      return id === 't1' ? answer(JSON.stringify({ id: 't1', messages: [{ id: 'm1', threadId: 't1' }, { id: 'm2', threadId: 't1' }] })) : answer(JSON.stringify({ error: { code, message: 'Requested entity was not found.', reason: code === 404 ? 'notFound' : 'backendError' } }), 1);
    };
    const found = await createGwsGmailExecutor(baseConfig({ runGwsFn: gws(404) as never }))('gmail_read_thread', { threadId: 'm2' }, ctx);
    expect(found.status).toBe('succeeded');
    expect(JSON.parse(found.output)).toMatchObject({ threadId: 't1' });
    expect(calls).toEqual(['threads m2', 'messages m2', 'threads t1']);
    calls.length = 0;
    expect((await createGwsGmailExecutor(baseConfig({ runGwsFn: gws(500) as never }))('gmail_read_thread', { threadId: 'm2' }, ctx)).status).toBe('failed');
    expect(calls.every((c) => c === 'threads m2')).toBe(true);
  });
});

/** A stateful gws: drafts.create answers with the id, drafts.get answers with the stored draft (or what `live` says). */
function createFake(draftId: string, storedBody: string, threadId = 'thread-1', live: { fail?: boolean } = {}) {
  const b64 = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
  return async (input: { args: string[] }) => {
    const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false, aborted: false });
    if (input.args.includes('create')) return ok(JSON.stringify({ id: draftId, message: { id: 'msg-1', threadId } }));
    if (live.fail) return { exitCode: 1, stdout: '', stderr: 'boom', timedOut: false, aborted: false };
    return ok(JSON.stringify({ id: draftId, message: { id: 'msg-1', threadId, payload: { headers: [{ name: 'To', value: 'bob@example.com' }, { name: 'Subject', value: 'Hi' }], body: { data: b64(storedBody) } } } }));
  };
}

describe('gmail_create_draft', () => {
  beforeEach(() => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
  });

  it('a draft whose re-read differs from the request is failed, unverified, and never bound (so it can never be sent)', async () => {
    const bindings = fakeBindingStore();
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: createFake('draft-1', 'SOMETHING ELSE') as any }));
    const result = await executor('gmail_create_draft', { to: ['bob@example.com'], subject: 'Hi', bodyText: 'Hello Bob' }, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_create_draft_unverified');
    expect(result.output).toContain('draft-1');
    expect(result.output).toContain('NOT verified');
    expect(result.verification?.ok).toBe(false);
    expect(bindings.get('draft-1')).toBeUndefined();
  });

  it('a draft that cannot be re-read is failed, unverified, and never bound', async () => {
    const bindings = fakeBindingStore();
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: createFake('draft-1', 'Hello Bob', 'thread-1', { fail: true }) as any }));
    const result = await executor('gmail_create_draft', { to: ['bob@example.com'], subject: 'Hi', bodyText: 'Hello Bob' }, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_create_draft_unverified');
    expect(result.verification?.ok).toBe(false);
    expect(result.verification?.checks[0]).toMatchObject({ name: 'draft_exists', ok: false });
    expect(bindings.get('draft-1')).toBeUndefined();
  });

  it('requires a non-empty "to" and a body before ever invoking gws', async () => {
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_create_draft', { subject: 'x', bodyText: 'y' }, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gws_invalid_arguments');
  });

  it('creates a draft and records a digest-bound binding for it', async () => {
    const bindings = fakeBindingStore();
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: createFake('draft-1', 'Hello Bob') as any }));
    const result = await executor('gmail_create_draft', { to: ['bob@example.com'], subject: 'Hi', bodyText: 'Hello Bob' }, ctx);
    expect(result.status).toBe('succeeded');
    expect(JSON.parse(result.output)).toEqual({ verified: true, draftId: 'draft-1', threadId: 'thread-1' });
    expect(result.verification).toMatchObject({ ok: true, coversObjective: true });
    expect(result.verification?.checks.map((c) => c.name)).toEqual(['draft_exists', 'matches_request']);
    const binding = bindings.get('draft-1');
    expect(binding?.subject).toBe('Hi');
    expect(binding?.to).toEqual(['bob@example.com']);
    expect(binding?.accountEmail).toBe('me@example.com');
  });

  it('rejects a caller-supplied draftId — only gws-assigned IDs are ever bound', async () => {
    const bindings = fakeBindingStore();
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: createFake('draft-real', 'Hello', 'thread-9') as any }));
    const result = await executor('gmail_create_draft', { to: ['bob@example.com'], subject: 'Hi', bodyText: 'Hello', draftId: 'attacker-chosen' }, ctx);
    expect(result.status).toBe('succeeded');
    expect(JSON.parse(result.output).draftId).toBe('draft-real');
    expect(bindings.get('attacker-chosen')).toBeUndefined();
  });
});

describe('gmail_send_draft: draft-bound send safety', () => {
  beforeEach(() => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
  });

  function liveDraftStub(overrides: Record<string, unknown> = {}) {
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
    return {
      id: 'draft-1',
      message: {
        id: 'msg-1',
        threadId: 'thread-1',
        payload: {
          headers: [
            { name: 'To', value: 'bob@example.com' },
            { name: 'Subject', value: 'Hi' },
          ],
          body: { data: b64('Hello Bob') },
        },
      },
      ...overrides,
    };
  }

  it('requires draftId before ever invoking gws', async () => {
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_send_draft', {}, ctx);
    expect(result.resultCategory).toBe('gws_invalid_arguments');
  });

  it('refuses to send when no approved digest is present on the context (unapproved send)', async () => {
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, ctx);
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_send_draft_unapproved');
  });

  it('sends when the live draft matches the approved digest exactly', async () => {
    const bindings = fakeBindingStore();
    const content: GmailDraftContent = {
      accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
      to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
    };
    const expectedDigest = bindings.record(content).digest;
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('messages')) return { exitCode: 0, stdout: '{"id":"msg-sent","labelIds":["SENT"]}', stderr: '', timedOut: false, aborted: false };
      if (input.args.includes('get')) return { exitCode: 0, stdout: JSON.stringify(liveDraftStub()), stderr: '', timedOut: false, aborted: false };
      return { exitCode: 0, stdout: '{"id":"msg-sent","threadId":"thread-1"}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
    expect(result.status).toBe('succeeded');
    expect(JSON.parse(result.output)).toEqual({ verified: true, messageId: 'msg-sent', threadId: 'thread-1' });
    expect(result.verification).toMatchObject({ ok: true, coversObjective: true });
    expect(result.verification?.checks.map((c) => c.name)).toEqual(['message_exists', 'in_sent']);
  });

  it('sends successfully even when the draft has a Bcc (unverifiable via Gmail re-read, trusted from the binding)', async () => {
    const bindings = fakeBindingStore();
    const content: GmailDraftContent = {
      accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
      to: ['bob@example.com'], cc: [], bcc: ['secret-cc@example.com'], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
    };
    const expectedDigest = bindings.record(content).digest;
    // Gmail's read-back never includes Bcc — this stub has none, exactly as
    // Gmail's real API behaves, and the send must still succeed.
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('messages')) return { exitCode: 0, stdout: '{"id":"msg-sent","labelIds":["SENT"]}', stderr: '', timedOut: false, aborted: false };
      if (input.args.includes('get')) return { exitCode: 0, stdout: JSON.stringify(liveDraftStub()), stderr: '', timedOut: false, aborted: false };
      return { exitCode: 0, stdout: '{"id":"msg-sent","threadId":"thread-1"}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
    expect(result.status).toBe('succeeded');
  });

  it('never leaks message content in the send result — only IDs', async () => {
    const bindings = fakeBindingStore();
    const content: GmailDraftContent = {
      accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
      to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
    };
    const expectedDigest = bindings.record(content).digest;
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('messages')) return { exitCode: 0, stdout: '{"id":"msg-sent","labelIds":["SENT"]}', stderr: '', timedOut: false, aborted: false };
      if (input.args.includes('get')) return { exitCode: 0, stdout: JSON.stringify(liveDraftStub()), stderr: '', timedOut: false, aborted: false };
      return { exitCode: 0, stdout: '{"id":"msg-sent","threadId":"thread-1"}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
    expect(result.output).not.toContain('Hello Bob');
    expect(result.output).not.toContain('bob@example.com');
  });

  it('refuses to send when the live draft body changed after review (draft changed after review)', async () => {
    const bindings = fakeBindingStore();
    const original: GmailDraftContent = {
      accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
      to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
    };
    const expectedDigest = bindings.record(original).digest;
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
    const tampered = liveDraftStub({
      message: { id: 'msg-1', threadId: 'thread-1', payload: { headers: [{ name: 'To', value: 'bob@example.com' }, { name: 'Subject', value: 'Hi' }], body: { data: b64('SOMETHING ELSE ENTIRELY') } } },
    });
    let sendCalled = false;
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('get')) return { exitCode: 0, stdout: JSON.stringify(tampered), stderr: '', timedOut: false, aborted: false };
      sendCalled = true;
      return { exitCode: 0, stdout: '{"id":"msg-sent"}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_send_draft_stale_digest');
    expect(sendCalled).toBe(false);
    expect(result.output).not.toContain('SOMETHING ELSE ENTIRELY');
  });

  it('refuses to send when the connected account identity changed after review', async () => {
    const bindings = fakeBindingStore();
    const original: GmailDraftContent = {
      accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
      to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
    };
    const expectedDigest = bindings.record(original).digest;
    accountEmail = 'someone-else@example.com'; // a different Google account is now connected
    let sendCalled = false;
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('messages')) return { exitCode: 0, stdout: '{"id":"msg-sent","labelIds":["SENT"]}', stderr: '', timedOut: false, aborted: false };
      if (input.args.includes('get')) return { exitCode: 0, stdout: JSON.stringify(liveDraftStub()), stderr: '', timedOut: false, aborted: false };
      sendCalled = true;
      return { exitCode: 0, stdout: '{"id":"msg-sent"}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_send_draft_stale_digest');
    expect(sendCalled).toBe(false);
  });

  it('refuses when no binding is on record for the draft id, even with a plausible-looking expected digest', async () => {
    const bindings = fakeBindingStore(); // nothing recorded
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: stubRunGws({}) }));
    const result = await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: 'a'.repeat(64) });
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_send_draft_unapproved');
  });

  it('retains the binding after a successful send, so a retried/idempotent re-dispatch is never misread as "unapproved"', async () => {
    const bindings = fakeBindingStore();
    const content: GmailDraftContent = {
      accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
      to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
    };
    const expectedDigest = bindings.record(content).digest;
    const runGwsFn = async (input: { args: string[] }) => {
      if (input.args.includes('messages')) return { exitCode: 0, stdout: '{"id":"msg-sent","labelIds":["SENT"]}', stderr: '', timedOut: false, aborted: false };
      if (input.args.includes('get')) return { exitCode: 0, stdout: JSON.stringify(liveDraftStub()), stderr: '', timedOut: false, aborted: false };
      return { exitCode: 0, stdout: '{"id":"msg-sent"}', stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    await executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
    expect(bindings.get('draft-1')).toBeDefined();
  });
});

describe('gmail_read_attachment', () => {
  beforeEach(() => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
  });

  it('validates messageId and attachmentId are required', async () => {
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result1 = await executor('gmail_read_attachment', { attachmentId: 'att1' }, ctx);
    expect(result1.status).toBe('failed');
    expect(result1.resultCategory).toBe('gws_invalid_arguments');

    const result2 = await executor('gmail_read_attachment', { messageId: 'msg1' }, ctx);
    expect(result2.status).toBe('failed');
    expect(result2.resultCategory).toBe('gws_invalid_arguments');
  });

  it('reads and decodes a text attachment', async () => {
    let capturedArgs: string[] = [];
    const textContent = 'Contract Agreement Terms\n1. Scope of work\n2. Payment terms';
    const b64 = Buffer.from(textContent, 'utf8').toString('base64url');
    const runGwsFn = async (input: { args: string[] }) => {
      capturedArgs = input.args;
      return { exitCode: 0, stdout: JSON.stringify({ size: textContent.length, data: b64 }), stderr: '', timedOut: false, aborted: false };
    };
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_read_attachment', {
      messageId: 'msg-100',
      attachmentId: 'att-200',
      filename: 'contract.txt',
      mimeType: 'text/plain',
    }, ctx);
    expect(result.status).toBe('succeeded');
    expect(capturedArgs).toContain('attachments');
    expect(capturedArgs).toContain('get');
    const paramsIdx = capturedArgs.indexOf('--params');
    const params = JSON.parse(capturedArgs[paramsIdx + 1]);
    expect(params).toEqual({ userId: 'me', messageId: 'msg-100', id: 'att-200' });

    const parsed = JSON.parse(result.output);
    expect(parsed.extractedText).toBe(textContent);
    expect(parsed.status).toBe('extracted');
    expect(parsed.filename).toBe('contract.txt');
  });

  // P1 2026-12-01: handles from an earlier turn, file names, and mis-copied tokens (4 of 11 production calls failed).
  describe('handles and mis-copied ids', () => {
    const TOKEN_A = 'ANGjdJ_A'.padEnd(404, 'q');
    const TOKEN_B = 'ANGjdJ_B'.padEnd(404, 'r');
    const message = (names: [string, string]) => ({
      id: 'msg-7', threadId: 'msg-7', payload: { mimeType: 'multipart/mixed', parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from('hi').toString('base64url') } },
        { mimeType: 'application/pdf', filename: names[0], body: { attachmentId: TOKEN_A, size: 10 } },
        { mimeType: 'text/plain', filename: names[1], body: { attachmentId: TOKEN_B, size: 5 } },
      ] },
    });
    function fakeGmail(names: [string, string]) {
      const calls: Array<{ kind: string; params: any }> = [];
      const runGwsFn = async (input: { args: string[] }) => {
        const params = JSON.parse(input.args[input.args.indexOf('--params') + 1]);
        const kind = input.args.includes('attachments') ? 'attachment' : 'message';
        calls.push({ kind, params });
        const ok = (body: unknown) => ({ exitCode: 0, stdout: JSON.stringify(body), stderr: '', timedOut: false, aborted: false });
        if (kind === 'message') return ok(message(names));
        if (params.id === TOKEN_B) return ok({ size: 5, data: Buffer.from('total', 'utf8').toString('base64url') });
        if (params.id === TOKEN_A) return ok({ size: 10, data: Buffer.from('a', 'utf8').toString('base64url') });
        return { exitCode: 1, stdout: '{"error":{"code":400,"message":"Invalid attachment token","status":"INVALID_ARGUMENT"}}', stderr: '', timedOut: false, aborted: false };
      };
      return { calls, executor: createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any })) };
    }

    it('a handle is never mapped to an attachment by position: Gmail refuses it and the answer lists the file names', async () => {
      const g = fakeGmail(['INV-1.pdf', 'notes.txt']);
      const result = await g.executor('gmail_read_attachment', { messageId: 'msg-7', attachmentId: 'att2' }, ctx);
      expect(result.status).toBe('failed');
      expect(g.calls.filter((c) => c.kind === 'attachment').map((c) => c.params.id)).toEqual(['att2']);
      expect(result.output).toMatch(/INV-1\.pdf; notes\.txt/);
    });

    it('a unique file name resolves; a duplicate file name is refused with the names', async () => {
      const unique = fakeGmail(['INV-1.pdf', 'notes.txt']);
      expect((await unique.executor('gmail_read_attachment', { messageId: 'msg-7', attachmentId: 'notes.txt' }, ctx)).status).toBe('succeeded');
      const dup = fakeGmail(['invoice.pdf', 'invoice.pdf']);
      const refused = await dup.executor('gmail_read_attachment', { messageId: 'msg-7', attachmentId: 'invoice.pdf' }, ctx);
      expect(refused.status).toBe('failed');
      expect(refused.output).toMatch(/more than one attachment with that name.*invoice\.pdf; invoice\.pdf/);
      expect(dup.calls.filter((c) => c.kind === 'attachment')).toHaveLength(0);
    });

    it('a token copied 1 character short fails once and answers with the file names; nothing is guessed', async () => {
      const g = fakeGmail(['INV-1.pdf', 'notes.txt']);
      const result = await g.executor('gmail_read_attachment', { messageId: 'msg-7', attachmentId: TOKEN_A.slice(0, 403) }, ctx);
      expect(result.status).toBe('failed');
      expect(result.output).toMatch(/INV-1\.pdf; notes\.txt/);
      expect(g.calls.map((c) => c.kind)).toEqual(['attachment', 'message']);
    });
  });

  it('handles empty attachment data gracefully', async () => {
    const runGwsFn = async () => ({ exitCode: 0, stdout: JSON.stringify({ size: 0 }), stderr: '', timedOut: false, aborted: false });
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_read_attachment', {
      messageId: 'msg-100',
      attachmentId: 'att-empty',
      filename: 'empty.pdf',
    }, ctx);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    expect(parsed.status).toBe('empty_attachment');
    expect(parsed.extractedText).toBeNull();
  });

  it('handles unsupported binary formats without error', async () => {
    const b64 = Buffer.from([0x00, 0x01, 0x02]).toString('base64url');
    const runGwsFn = async () => ({ exitCode: 0, stdout: JSON.stringify({ size: 3, data: b64 }), stderr: '', timedOut: false, aborted: false });
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runGwsFn as any }));
    const result = await executor('gmail_read_attachment', {
      messageId: 'msg-100',
      attachmentId: 'att-bin',
      filename: 'data.zip',
      mimeType: 'application/zip',
    }, ctx);
    expect(result.status).toBe('succeeded');
    const parsed = JSON.parse(result.output);
    expect(parsed.status).toBe('unsupported_format');
    expect(parsed.extractedText).toBeNull();
  });
});

describe('createGwsGmailProbe', () => {
  it('reports not-ok with no token, without attempting to run gws', async () => {
    const probe = createGwsGmailProbe(baseConfig({ runGwsFn: stubRunGws({}) }));
    const result = await probe(new AbortController().signal);
    expect(result.ok).toBe(false);
  });

  it('reports ok on a successful getProfile call', async () => {
    accessToken = 'token';
    const probe = createGwsGmailProbe(baseConfig({ runGwsFn: stubRunGws({ stdout: '{"emailAddress":"me@example.com"}' }) }));
    const result = await probe(new AbortController().signal);
    expect(result.ok).toBe(true);
  });

  it('reports not-ok on an auth failure, with a non-secret reason', async () => {
    accessToken = 'token';
    const probe = createGwsGmailProbe(baseConfig({
      runGwsFn: stubRunGws({ exitCode: 1, stdout: '{"error":{"code":401,"message":"invalid credentials","reason":"authError"}}' }),
    }));
    const result = await probe(new AbortController().signal);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/authError/);
  });
});

describe('gmail_search covers everything the user asked for (production failure 2026-11-25)', () => {
  const metadata = (id: string) => JSON.stringify({ id, threadId: id, snippet: 's', internalDate: '1767225600000', labelIds: ['INBOX'], payload: { headers: [{ name: 'Subject', value: `Rechnung ${id}` }, { name: 'From', value: 'billing@example.com' }, { name: 'Date', value: 'Thu, 1 Jan 2026 10:00:00 +0100' }] } });
  const searchRunner = (listQueries: string[], respond: (q: string | undefined, pageToken: string | undefined) => { ids: string[]; next?: string }) => async (input: { args: string[] }): Promise<RunGwsResult> => {
    const params = JSON.parse(input.args[input.args.indexOf('--params') + 1]);
    if (input.args.includes('list')) {
      listQueries.push(`${params.q ?? ''}|${params.pageToken ?? ''}`);
      const r = respond(params.q, params.pageToken);
      return { exitCode: 0, stdout: JSON.stringify({ messages: r.ids.map((id) => ({ id, threadId: id })), resultSizeEstimate: 120, ...(r.next ? { nextPageToken: r.next } : {}) }), stderr: '', timedOut: false, aborted: false };
    }
    return { exitCode: 0, stdout: metadata(params.id), stderr: '', timedOut: false, aborted: false };
  };
  const ready = () => { accessToken = 'token'; accountEmail = 'me@example.com'; };

  it('passes the page token on and returns nextPageToken, with metadata for the whole page', async () => {
    ready();
    const queries: string[] = [];
    const ids = Array.from({ length: 50 }, (_, i) => `m${i}`);
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: searchRunner(queries, (_q, token) => (token ? { ids: ['z1', 'z2'] } : { ids, next: 'PAGE2' })) as never }));
    const first = JSON.parse((await executor('gmail_search', { query: 'Rechnung after:2026/01/01', maxResults: 50 }, ctx)).output);
    expect(first.results).toHaveLength(50); // not just the first 20
    expect(first.nextPageToken).toBe('PAGE2');
    expect(first.note).toContain('pageToken');
    const second = JSON.parse((await executor('gmail_search', { query: 'Rechnung after:2026/01/01', maxResults: 50, pageToken: 'PAGE2' }, ctx)).output);
    expect(second.results.map((r: { id: string }) => r.id)).toEqual(['z1', 'z2']);
    expect(second.nextPageToken).toBeUndefined();
    expect(queries).toEqual(['Rechnung after:2026/01/01|', 'Rechnung after:2026/01/01|PAGE2']);
  });

  it('keeps the words as written, and only when nothing matches tries the other singular/plural form, saying so', async () => {
    ready();
    const queries: string[] = [];
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: searchRunner(queries, (q) => (q === 'Acmes Rechnung' ? { ids: ['a1'] } : { ids: [] })) as never }));
    const out = JSON.parse((await executor('gmail_search', { query: 'Acme Rechnung' }, ctx)).output);
    expect(queries[0]).toBe('Acme Rechnung|'); // the original query always runs first, unchanged
    expect(out.retriedWith).toBe('Acmes Rechnung');
    expect(out.results).toHaveLength(1);
    expect(out.note).toContain('Tell the user which spelling matched');
    const exact = JSON.parse((await createGwsGmailExecutor(baseConfig({ runGwsFn: searchRunner([], () => ({ ids: ['x'] })) as never }))('gmail_search', { query: 'Acme' }, ctx)).output);
    expect(exact.retriedWith).toBeUndefined(); // a query that matched is never rewritten
  });

  it('wordFormVariants toggles one plain word at a time and leaves operators, dates and short words alone', () => {
    expect(wordFormVariants('Acme Rechnung')).toEqual(['Acmes Rechnung', 'Acme Rechnungs', 'Acmes Rechnungs']);
    expect(wordFormVariants('Conficar Rechnungen')).toEqual(['Conficars Rechnungen', 'Conficar Rechnung', 'Conficars Rechnung']);
    expect(wordFormVariants('Acmes')).toEqual(['Acme']);
    expect(wordFormVariants('from:bob@example.com after:2026/01/01 "exact phrase" is:unread')).toEqual([]);
    expect(wordFormVariants('glass')).toEqual([]); // "ss" is not a plural
  });

  it('reads a large attachment: the output cap is raised so the base64 JSON is not cut in the middle', async () => {
    ready();
    let seenCap: number | undefined;
    const data = Buffer.from('Rechnung Nr. 4711\nGesamtbetrag 119,00 EUR', 'utf8').toString('base64url');
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: (async (input: { maxOutputChars?: number }) => { seenCap = input.maxOutputChars; return { exitCode: 0, stdout: JSON.stringify({ size: 40, data }), stderr: '', timedOut: false, aborted: false }; }) as never }));
    const out = JSON.parse((await executor('gmail_read_attachment', { messageId: 'm1', attachmentId: 'a1', filename: 'r.txt', mimeType: 'text/plain' }, ctx)).output);
    expect(seenCap).toBe(ATTACHMENT_MAX_OUTPUT_CHARS);
    expect(out.extractedText).toContain('Rechnung Nr. 4711');
  });

  it('says where to get the ids when the message id is missing', async () => {
    ready();
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: stubRunGws({}) }));
    const r = await executor('gmail_read_attachment', { attachmentId: 'a1' }, ctx);
    expect(r.status).toBe('failed');
    expect(r.output).toContain('messages[].id');
  });
});

describe('documents without a thread read per message (invoices, contracts)', () => {
  it('includeAttachments lists each hit\'s attachments, and a long attachment keeps its start and its end', async () => {
    accessToken = 'token'; accountEmail = 'me@example.com';
    const formats: string[] = [];
    const long = `Rechnung Nr. 4711\n${'Position 1 Beschreibung. '.repeat(1500)}\nGesamtbetrag 119,00 EUR`;
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: (async (input: { args: string[] }) => {
      const params = JSON.parse(input.args[input.args.indexOf('--params') + 1]);
      if (input.args.includes('attachments')) return { exitCode: 0, stdout: JSON.stringify({ size: long.length, data: Buffer.from(long).toString('base64url') }), stderr: '', timedOut: false, aborted: false };
      if (input.args.includes('list')) return { exitCode: 0, stdout: JSON.stringify({ messages: [{ id: 'm1', threadId: 't1' }] }), stderr: '', timedOut: false, aborted: false };
      formats.push(params.format);
      return { exitCode: 0, stdout: JSON.stringify({ id: 'm1', threadId: 't1', internalDate: '1767225600000', payload: { headers: [{ name: 'Subject', value: 'Ihre Rechnung' }], mimeType: 'multipart/mixed', parts: [{ mimeType: 'text/plain', body: { data: Buffer.from('Hallo').toString('base64url') } }, { filename: 'rechnung.txt', mimeType: 'text/plain', body: { attachmentId: 'att1', size: long.length } }] } }), stderr: '', timedOut: false, aborted: false };
    }) as never }));
    const found = JSON.parse((await executor('gmail_search', { query: 'Rechnung has:attachment', includeAttachments: true }, ctx)).output);
    expect(formats).toEqual(['full']);
    expect(found.results[0].attachments).toEqual([{ id: 'att1', filename: 'rechnung.txt', mimeType: 'text/plain', size: long.length }]);
    const plain = JSON.parse((await executor('gmail_search', { query: 'Rechnung' }, ctx)).output);
    expect(plain.results[0].attachments).toBeUndefined(); // off unless asked for
    const read = JSON.parse((await executor('gmail_read_attachment', { messageId: 'm1', attachmentId: 'att1', filename: 'rechnung.txt', mimeType: 'text/plain' }, ctx)).output);
    expect(read.textChars).toBe(long.length);
    expect(read.extractedText.length).toBeLessThan(13_000);
    expect(read.extractedText).toContain('Rechnung Nr. 4711');
    expect(read.extractedText).toContain('Gesamtbetrag 119,00 EUR'); // the total at the end survives
    expect(read.truncated).toBe(true);
  });
});

describe('gmail_collect_documents lists every document, with sources and an honest coverage line', () => {
  const invoice = (n: number) => `Rechnungsnummer: RE-${n}\nRechnungsdatum: 0${n}.01.2026\nGesamtbetrag ${n}0,00 €`;
  const runner = (opts: { failAttachment?: string } = {}) => (async (input: { args: string[] }) => {
    const params = JSON.parse(input.args[input.args.indexOf('--params') + 1]);
    const ok = (o: unknown) => ({ exitCode: 0, stdout: JSON.stringify(o), stderr: '', timedOut: false, aborted: false });
    if (input.args.includes('attachments')) {
      if (params.id === opts.failAttachment) return { exitCode: 1, stdout: '', stderr: 'boom', timedOut: false, aborted: false };
      return ok({ size: 50, data: Buffer.from(invoice(Number(String(params.id).replace(/[^0-9]/g, '')))).toString('base64url') });
    }
    if (input.args.includes('list')) {
      if (params.q === 'Acme Rechnung') return ok({ messages: [] });
      return params.pageToken ? ok({ messages: [{ id: 'm3', threadId: 'm3' }] }) : ok({ messages: [{ id: 'm1', threadId: 'm1' }, { id: 'm2', threadId: 'm2' }], nextPageToken: 'P2' });
    }
    return ok({ id: params.id, threadId: params.id, internalDate: String(1767225600000 + Number(String(params.id).slice(1)) * 86400000), payload: { headers: [{ name: 'Subject', value: `Ihre Rechnung ${params.id}` }], mimeType: 'multipart/mixed', parts: [{ filename: `${params.id}.txt`, mimeType: 'text/plain', body: { attachmentId: `a-${params.id}`, size: 50 } }] } });
  }) as never;
  const ready = () => { accessToken = 'token'; accountEmail = 'me@example.com'; };

  it('follows every page, reads every attachment, and returns number, date, total, source ids and complete coverage', async () => {
    ready();
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runner() }));
    const out = JSON.parse((await executor('gmail_collect_documents', { query: 'Rechnung after:2026/01/01 has:attachment' }, ctx)).output);
    expect(out.coverage).toMatchObject({ pagesFetched: 2, messagesFound: 3, documentsRead: 3, documentsNotRead: 0, complete: true });
    expect(out.documents.map((d: { facts: { number: string } }) => d.facts.number).sort()).toEqual(['RE-1', 'RE-2', 'RE-3']);
    expect(out.documents[0]).toMatchObject({ messageId: expect.any(String), attachmentId: expect.stringMatching(/^a-m/), status: 'read' });
    expect(out.table).toContain('RE-2');
    expect(out.table).toContain('20,00 €');
    expect(out.note).toContain('All 3 message(s)');
    expect(out.totals).toMatchObject({ found: 3, of: 3, sum: '60,00 €' }); // 10 + 20 + 30, added by code
  });

  it('says it is not complete when an attachment cannot be read, and keeps the others', async () => {
    ready();
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: runner({ failAttachment: 'a-m2' }) }));
    const out = JSON.parse((await executor('gmail_collect_documents', { query: 'Rechnung' }, ctx)).output);
    expect(out.coverage).toMatchObject({ documentsRead: 2, documentsNotRead: 1, complete: false });
    expect(out.documents.find((d: { messageId: string }) => d.messageId === 'm2').status).toBe('read_failed');
    expect(out.note).toContain('Not complete');
  });

  const failingLookup = (failures: number) => {
    const base = runner();
    let left = failures;
    return (async (input: { args: string[] }) => {
      const params = JSON.parse(input.args[input.args.indexOf('--params') + 1]);
      const isGet = input.args.includes('get') && !input.args.includes('attachments') && !input.args.includes('labels');
      if (isGet && params.id === 'm2' && left > 0) { left -= 1; return { exitCode: 1, stdout: '', stderr: 'connection reset', timedOut: false, aborted: false }; }
      return (base as (i: unknown) => Promise<unknown>)(input);
    }) as never;
  };

  it('retries a message lookup that failed once, so a transient error does not drop a document from the total', async () => {
    ready();
    const out = JSON.parse((await createGwsGmailExecutor(baseConfig({ runGwsFn: failingLookup(1) }))('gmail_collect_documents', { query: 'Rechnung' }, ctx)).output);
    expect(out.coverage).toMatchObject({ messagesFound: 3, messagesNotLoaded: 0, documentsRead: 3, complete: true });
    expect(out.totals).toMatchObject({ found: 3, sum: '60,00 €' });
  });

  it('says so, and is not complete, when a message cannot be loaded even after the retry', async () => {
    ready();
    const out = JSON.parse((await createGwsGmailExecutor(baseConfig({ runGwsFn: failingLookup(9) }))('gmail_collect_documents', { query: 'Rechnung' }, ctx)).output);
    expect(out.coverage).toMatchObject({ messagesFound: 2, messagesNotLoaded: 1, complete: false });
    expect(out.note).toContain('1 matching message(s) could not be loaded');
  });

  it('asks every later page with the spelling that matched', async () => {
    ready();
    const queries: string[] = [];
    const base = runner();
    const executor = createGwsGmailExecutor(baseConfig({ runGwsFn: (async (input: { args: string[] }) => { const p = JSON.parse(input.args[input.args.indexOf('--params') + 1]); if (input.args.includes('list')) queries.push(`${p.q}|${p.pageToken ?? ''}`); return (base as (i: unknown) => Promise<unknown>)(input); }) as never }));
    const out = JSON.parse((await executor('gmail_collect_documents', { query: 'Acme Rechnung' }, ctx)).output);
    expect(out.retriedWith).toBe('Acmes Rechnung');
    expect(queries).toEqual(['Acme Rechnung|', 'Acmes Rechnung|', 'Acmes Rechnung|P2']);
  });

  it('requires a query', async () => {
    ready();
    const r = await createGwsGmailExecutor(baseConfig({ runGwsFn: runner() }))('gmail_collect_documents', {}, ctx);
    expect(r.status).toBe('failed');
  });
});

describe('gmail_send_draft: the send is confirmed (Build 331)', () => {
  beforeEach(() => {
    accessToken = 'token';
    accountEmail = 'me@example.com';
  });

  const content: GmailDraftContent = {
    accountEmail: 'me@example.com', draftId: 'draft-1', threadId: 'thread-1',
    to: ['bob@example.com'], cc: [], bcc: [], subject: 'Hi', bodyText: 'Hello Bob', bodyHtml: null,
  };

  async function sendWith(sendStdout: string, messageRead: { stdout?: string; fail?: boolean }) {
    const b64 = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
    const draft = { id: 'draft-1', message: { id: 'msg-1', threadId: 'thread-1', payload: { headers: [{ name: 'To', value: 'bob@example.com' }, { name: 'Subject', value: 'Hi' }], body: { data: b64('Hello Bob') } } } };
    const bindings = fakeBindingStore();
    const expectedDigest = bindings.record(content).digest;
    const runGwsFn = async (input: { args: string[] }) => {
      const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false, aborted: false });
      if (input.args.includes('messages')) return messageRead.fail ? { exitCode: 1, stdout: '', stderr: 'boom', timedOut: false, aborted: false } : ok(messageRead.stdout ?? '');
      if (input.args.includes('get')) return ok(JSON.stringify(draft));
      return ok(sendStdout);
    };
    const executor = createGwsGmailExecutor(baseConfig({ bindings, runGwsFn: runGwsFn as any }));
    return executor('gmail_send_draft', { draftId: 'draft-1' }, { ...ctx, gmailDraftExpectedDigest: expectedDigest });
  }

  const expectUnconfirmed = (result: Awaited<ReturnType<typeof sendWith>>) => {
    expect(result.status).toBe('failed');
    expect(result.resultCategory).toBe('gmail_send_draft_unconfirmed');
    expect(result.output).toContain('Do NOT send again');
    expect(result.output).toContain('Sent folder');
    expect(result.verification?.ok).toBe(false);
    expect(result.output).not.toContain('Hello Bob');
  };

  it('a response without a message id is not success', async () => {
    const result = await sendWith('{}', {});
    expectUnconfirmed(result);
  });

  it('a message found with the SENT label is verified', async () => {
    const result = await sendWith('{"id":"msg-sent","threadId":"thread-1"}', { stdout: '{"id":"msg-sent","labelIds":["SENT"]}' });
    expect(result.status).toBe('succeeded');
    expect(result.verification).toMatchObject({ ok: true, coversObjective: true });
  });

  it('a message that cannot be read back is unconfirmed, with the message id', async () => {
    const result = await sendWith('{"id":"msg-sent"}', { fail: true });
    expectUnconfirmed(result);
    expect(result.output).toContain('msg-sent');
  });

  it('a message without the SENT label is unconfirmed', async () => {
    const result = await sendWith('{"id":"msg-sent"}', { stdout: '{"id":"msg-sent","labelIds":["DRAFT"]}' });
    expectUnconfirmed(result);
    expect(result.output).toContain('msg-sent');
  });

  it('the confirmed result carries no message content', async () => {
    const result = await sendWith('{"id":"msg-sent"}', { stdout: '{"id":"msg-sent","labelIds":["SENT"],"snippet":"Hello Bob","payload":{"headers":[{"name":"To","value":"bob@example.com"}]}}' });
    expect(result.output).not.toContain('Hello Bob');
    expect(result.output).not.toContain('bob@example.com');
  });
});
