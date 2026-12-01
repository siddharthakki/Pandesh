/**
 * P1 2026-12-01: gmail_read_attachment failed in 4 of 11 production calls because the model mis-copied the ~400-character
 * attachment id (a few characters short, the message id instead, an invented id). Core now shows short handles scoped to
 * the account and the message and resolves them itself (opaqueHandles.ts). Unit tests for the resolver, then whole Pi
 * turns against a scripted model with a fake Gmail bridge that, like Gmail, only accepts the exact id.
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
import { OpaqueHandleRegistry, resolveGmailAttachmentArgs, withGmailAttachmentHandles } from '../runtime/opaqueHandles';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

/** A real-looking Gmail attachment token (404 characters, as measured on the owner's PC). */
const token = (seed: string) => `ANGjdJ${seed}`.padEnd(404, 'x7Q_');
const ID_1042 = token('_1042_');
const ID_1017 = token('_1017_');
const MSG = '18c0000000000a01';

const searchOutput = (attachments: Array<{ id: string; filename: string }>) => JSON.stringify({
  results: [{ id: MSG, threadId: MSG, subject: 'Invoice INV-1042', from: 'Acme Supplies <billing@acme-supplies.example>', attachments: attachments.map((a) => ({ ...a, mimeType: 'application/pdf', size: 48211 })) }],
  truncated: false,
});

describe('OpaqueHandleRegistry', () => {
  it('issues short handles per scope and resolves handle, exact id, then a unique label', () => {
    const r = new OpaqueHandleRegistry('att');
    const issued = r.register('s1', [{ id: 'LONG_A', label: 'a.pdf' }, { id: 'LONG_B', label: 'b.pdf' }]);
    expect(issued.map((i) => i.handle)).toEqual(['att1', 'att2']);
    expect(r.resolve('s1', 'att2')).toMatchObject({ ok: true, id: 'LONG_B', via: 'handle' });
    expect(r.resolve('s1', 'ATT1')).toMatchObject({ ok: true, id: 'LONG_A', via: 'handle' });
    expect(r.resolve('s1', 'LONG_A')).toMatchObject({ ok: true, id: 'LONG_A', via: 'id' });
    expect(r.resolve('s1', 'b.pdf')).toMatchObject({ ok: true, id: 'LONG_B', via: 'label' });
    expect(r.resolve('s1', 'garbage', 'a.pdf')).toMatchObject({ ok: true, id: 'LONG_A', via: 'label' });
    // Re-registering keeps the handles stable.
    expect(r.register('s1', [{ id: 'LONG_B', label: 'b.pdf' }]).map((i) => i.handle)).toEqual(['att2']);
  });

  it('a handle never resolves in another scope, and handles are unique across scopes', () => {
    const r = new OpaqueHandleRegistry('att');
    r.register('s1', [{ id: 'LONG_A', label: 'a.pdf' }]);
    expect(r.resolve('s2', 'att1')).toMatchObject({ ok: false, reason: 'wrong_scope' });
    expect(r.register('s2', [{ id: 'LONG_C', label: 'a.pdf' }]).map((i) => i.handle)).toEqual(['att2']);
    // The label hint never lets another scope's handle through.
    expect(r.resolve('s2', 'att1', 'a.pdf')).toMatchObject({ ok: false, reason: 'wrong_scope' });
    expect(r.resolve('s2', 'att2')).toMatchObject({ ok: true, id: 'LONG_C' });
  });

  it('duplicate file names never resolve silently', () => {
    const r = new OpaqueHandleRegistry('att');
    r.register('s1', [{ id: 'LONG_A', label: 'invoice.pdf' }, { id: 'LONG_B', label: 'invoice.pdf' }]);
    const res = r.resolve('s1', 'invoice.pdf');
    expect(res).toMatchObject({ ok: false, reason: 'ambiguous_label' });
    expect(r.resolve('s1', 'nope', 'invoice.pdf')).toMatchObject({ ok: false, reason: 'ambiguous_label' });
    expect(r.resolve('s1', 'att2', 'invoice.pdf')).toMatchObject({ ok: true, id: 'LONG_B' });
  });
});

describe('Gmail attachment handles', () => {
  it('rewrites search and thread results to handles, scoped to account and message', () => {
    const r = new OpaqueHandleRegistry('att');
    const shown = withGmailAttachmentHandles(searchOutput([{ id: ID_1042, filename: 'INV-1042.pdf' }]), 'acct-a', r);
    expect(shown.issued).toBe(1);
    expect(shown.output).not.toContain(ID_1042);
    expect(JSON.parse(shown.output).results[0].attachments).toEqual([{ attachmentId: 'att1', filename: 'INV-1042.pdf', mimeType: 'application/pdf', size: 48211 }]);
    const thread = withGmailAttachmentHandles(JSON.stringify({ threadId: 't', messages: [{ id: 'm2', attachments: [{ id: ID_1017, filename: 'INV-1017.pdf', mimeType: 'application/pdf', size: 1 }] }] }), 'acct-a', r);
    expect(JSON.parse(thread.output).messages[0].attachments[0].attachmentId).toBe('att2');
    expect(resolveGmailAttachmentArgs({ messageId: MSG, attachmentId: 'att1' }, 'acct-a', r)).toMatchObject({ ok: true, args: { attachmentId: ID_1042, filename: 'INV-1042.pdf' } });
    expect(resolveGmailAttachmentArgs({ messageId: 'm2', attachmentId: 'att2' }, 'acct-a', r)).toMatchObject({ ok: true, args: { attachmentId: ID_1017 } });
    // A handle with the wrong message, or with another account, is refused: never the attachment in the same position.
    expect(resolveGmailAttachmentArgs({ messageId: 'm2', attachmentId: 'att1' }, 'acct-a', r)).toMatchObject({ ok: false, reason: 'wrong_scope' });
    expect(resolveGmailAttachmentArgs({ messageId: MSG, attachmentId: 'att1' }, 'acct-b', r)).toMatchObject({ ok: false, reason: 'wrong_scope' });
    // A handle this registry never issued (another conversation, or before a restart) is refused, never passed on.
    expect(resolveGmailAttachmentArgs({ messageId: MSG, attachmentId: 'att9' }, 'acct-a', r)).toMatchObject({ ok: false, reason: 'unknown_handle' });
  });

  it('the three production failures are refused with the list, never sent on', () => {
    const r = new OpaqueHandleRegistry('att');
    withGmailAttachmentHandles(searchOutput([{ id: ID_1042, filename: 'INV-1042.pdf' }]), 'a', r);
    for (const bad of [ID_1042.slice(0, 403), MSG, 'ANGjdJ_invented_attachment_id']) {
      const res = resolveGmailAttachmentArgs({ messageId: MSG, attachmentId: bad }, 'a', r);
      expect(res).toMatchObject({ ok: false, reason: 'not_found' });
      expect(!res.ok && res.message).toMatch(/att1: INV-1042\.pdf/);
    }
  });

  it('a message this request never listed passes a real id through unchanged (Gmail still checks it)', () => {
    const r = new OpaqueHandleRegistry('att');
    expect(resolveGmailAttachmentArgs({ messageId: 'other', attachmentId: ID_1042 }, 'a', r)).toMatchObject({ ok: true, via: 'passthrough', args: { attachmentId: ID_1042 } });
  });
});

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

describe('a whole turn reads an invoice attachment by handle', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-att-handles-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const def = (name: string) => ({ name, description: `${name} stub`, parameters: { type: 'object', properties: {} }, tier: 'read' as const });

  async function turn(attachments: Array<{ id: string; filename: string }>, readArgs: (seen: string) => Record<string, unknown>, options: { search?: boolean; conversationId?: string } = {}) {
    const dispatched: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const executed = (output: string, ok = true) => ({ outcome: 'executed', toolInvocation: { status: ok ? 'succeeded' : 'failed', evidence: { output, ...(ok ? {} : { resultCategory: 'gmail_read_attachment_failed' }) } } });
    const connectors = {
      definitions: [def('gmail_search'), def('gmail_read_thread'), def('gmail_read_attachment')],
      describeServices: () => ['- Gmail: connected and verified'],
      accountKey: () => 'acct-test',
      dispatch: async (tool: string, args: Record<string, unknown>) => {
        dispatched.push({ tool, args });
        if (tool === 'gmail_search') return executed(searchOutput(attachments));
        if (tool === 'gmail_read_attachment') {
          // Gmail accepts only the exact token.
          const known = attachments.find((a) => a.id === args.attachmentId);
          return known ? executed(JSON.stringify({ filename: known.filename, status: 'extracted', text: 'Invoice INV-1042 Total 128.40 EUR' })) : executed('{"error":{"code":400,"message":"Invalid attachment token"}}', false);
        }
        return executed('{}');
      },
    };
    let step = 0;
    script = (call) => {
      const after = afterToolResult(call);
      step += 1;
      if (options.search === false && step === 1) step = 2;
      if (step === 1) return { tool: { name: 'gmail_search', args: { query: 'from:acme invoice', includeAttachments: true } } };
      if (step === 2) return { tool: { name: 'gmail_read_attachment', args: readArgs(after ?? '') } };
      return { text: after && /128\.40/.test(after) ? 'The invoice total is 128.40 EUR.' : 'I could not read the attachment.' };
    };
    const message = 'What is the total of the latest Acme invoice?';
    const conv = options.conversationId ? { id: options.conversationId } : createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', connectors } as never);
    const toolResults = model.calls.map((c) => afterToolResult(c)).filter(Boolean).join('\n');
    return { reply: String((result as { reply?: string }).reply ?? ''), dispatched, toolResults, conversationId: conv.id };
  }

  it('the model sees att1, never the 404-character token, and Core reads the exact attachment', async () => {
    const run = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], (seen) => ({ messageId: MSG, attachmentId: /"attachmentId":"(att\d+)"/.exec(seen)?.[1] ?? 'missing' }));
    expect(run.toolResults).toContain('"attachmentId":"att1"');
    expect(run.toolResults).not.toContain(ID_1042);
    const read = run.dispatched.find((d) => d.tool === 'gmail_read_attachment');
    expect(read?.args.attachmentId).toBe(ID_1042);
    expect(run.reply).toMatch(/128\.40/);
  }, 60_000);

  it('the production failure (a token copied 1 character short) is refused with the list and never reaches Gmail', async () => {
    const run = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], () => ({ messageId: MSG, attachmentId: ID_1042.slice(0, 403) }));
    expect(run.dispatched.filter((d) => d.tool === 'gmail_read_attachment')).toHaveLength(0);
    expect(run.toolResults).toMatch(/att1: INV-1042\.pdf/);
  }, 60_000);

  it('two turns in one conversation: the handle from turn 1 resolves in turn 2 to the exact attachment it was issued for', async () => {
    const first = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], (seen) => ({ messageId: MSG, attachmentId: /"attachmentId":"(att\d+)"/.exec(seen)?.[1] ?? 'missing' }));
    const second = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], () => ({ messageId: MSG, attachmentId: 'att1' }), { search: false, conversationId: first.conversationId });
    const reads = second.dispatched.filter((d) => d.tool === 'gmail_read_attachment');
    expect(reads).toHaveLength(1);
    expect(reads[0].args.attachmentId).toBe(ID_1042);
  }, 60_000);

  it('two turns: the turn-1 handle with another message id is refused and nothing is read', async () => {
    const first = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], (seen) => ({ messageId: MSG, attachmentId: /"attachmentId":"(att\d+)"/.exec(seen)?.[1] ?? 'missing' }));
    const second = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], () => ({ messageId: '18c0000000000b02', attachmentId: 'att1' }), { search: false, conversationId: first.conversationId });
    expect(second.dispatched.filter((d) => d.tool === 'gmail_read_attachment')).toHaveLength(0);
    expect(second.toolResults).toMatch(/different message \(or account\)/);
  }, 60_000);

  it('a handle from another conversation is refused, never passed on', async () => {
    const other = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }], () => ({ messageId: MSG, attachmentId: 'att1' }), { search: false });
    expect(other.dispatched.filter((d) => d.tool === 'gmail_read_attachment')).toHaveLength(0);
    expect(other.toolResults).toMatch(/not a known attachment handle in this conversation/);
  }, 60_000);

  it('a unique file name resolves; a duplicate file name does not', async () => {
    const unique = await turn([{ id: ID_1042, filename: 'INV-1042.pdf' }, { id: ID_1017, filename: 'INV-1017.pdf' }], () => ({ messageId: MSG, attachmentId: 'INV-1017.pdf' }));
    expect(unique.dispatched.find((d) => d.tool === 'gmail_read_attachment')?.args.attachmentId).toBe(ID_1017);
    const dup = await turn([{ id: ID_1042, filename: 'invoice.pdf' }, { id: ID_1017, filename: 'invoice.pdf' }], () => ({ messageId: MSG, attachmentId: 'x', filename: 'invoice.pdf' }));
    expect(dup.dispatched.filter((d) => d.tool === 'gmail_read_attachment')).toHaveLength(0);
    expect(dup.toolResults).toMatch(/more than one attachment with that name/);
  }, 60_000);
});
