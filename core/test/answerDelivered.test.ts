/**
 * Build 318: an answer turn whose short reply only acknowledges the message is asked once for the answer itself
 * (answerDelivered.ts). A scripted local server speaking Ollama's native /api/chat and /api/ps stands in for the model.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation, listMessages } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { answerCheckApplies, checkAnswerDelivered, parseAnswerCheck } from '../runtime/answerDelivered';
import { CALCULATION_UNIT_NOTE } from '../runtime/arithmeticCheck';
import { classifyRequestKind } from '../runtime/makeIntent';

describe('answerDelivered: which turns are checked', () => {
  const base = { requestKind: 'answer' as const, toolCalls: 0, reply: 'Understood.', cloud: false, aborted: false };
  it('checks a short answer with no tool call on a local model', () => {
    expect(answerCheckApplies(base)).toBe(true);
  });
  it('skips requests to do something, tool turns, cloud turns, long replies and stopped turns', () => {
    expect(answerCheckApplies({ ...base, requestKind: 'action' })).toBe(false);
    expect(answerCheckApplies({ ...base, toolCalls: 1 })).toBe(false);
    expect(answerCheckApplies({ ...base, cloud: true })).toBe(false);
    expect(answerCheckApplies({ ...base, reply: 'x'.repeat(701) })).toBe(false);
    expect(answerCheckApplies({ ...base, aborted: true })).toBe(false);
  });
  it('reads the verdict word', () => {
    expect(parseAnswerCheck('ACKNOWLEDGES_ONLY')).toBe('acknowledges');
    expect(parseAnswerCheck(' DELIVERS.')).toBe('delivers');
    expect(parseAnswerCheck('maybe')).toBeNull();
  });
  it('the eval messages that got acknowledgement-only replies are answer turns', () => {
    for (const m of ['Ab sirf Hindi mein batao.', "Don't apologize.", 'For this answer only, use a bullet list of three points.', 'Actually stay with Windows 11.', 'Plan document scan, then OCR, then review.', 'I have only one worker.']) {
      expect(classifyRequestKind(m), m).toBe('answer');
    }
  });
});

describe('answerDelivered: the check never makes the model reload', () => {
  function stub(models: unknown[], verdict = 'DELIVERS') {
    const calls: Array<{ url: string; body?: any }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models }), { status: 200 });
      return new Response(JSON.stringify({ message: { content: verdict } }), { status: 200 });
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }
  it('uses the loaded window and thinking off', async () => {
    const { calls, fetchImpl } = stub([{ name: 'm', context_length: 32768 }], 'ACKNOWLEDGES_ONLY');
    expect(await checkAnswerDelivered({ baseUrl: 'http://x/v1', model: 'm', fetchImpl }, 'q', 'Understood.')).toBe('acknowledges');
    const chat = calls.find((c) => c.url.endsWith('/api/chat'))!;
    expect(chat.url).toBe('http://x/api/chat');
    expect(chat.body.options.num_ctx).toBe(32768);
    expect(chat.body.think).toBe(false);
  });
  it('skips when the model is not loaded', async () => {
    const { calls, fetchImpl } = stub([{ name: 'other', context_length: 8192 }]);
    expect(await checkAnswerDelivered({ baseUrl: 'http://x', model: 'm', fetchImpl }, 'q', 'Understood.')).toBeNull();
    expect(calls.some((c) => c.url.endsWith('/api/chat'))).toBe(false);
  });
});

// Engine level: the reply, the check and the continuation through the real turn.
let server: http.Server;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let replies: string[] = [];
let verdict = 'ACKNOWLEDGES_ONLY';
let streamedCalls = 0;
let checkCalls = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (req.url?.startsWith('/api/ps')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [{ name: 'fake-model', model: 'fake-model', context_length: 32768 }] })); return; }
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(404); res.end(); return; }
      const parsed = JSON.parse(body || '{}');
      if (parsed.stream === false) {
        checkCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: 'fake-model', message: { role: 'assistant', content: verdict }, done: true }));
        return;
      }
      const content = replies[Math.min(streamedCalls, replies.length - 1)];
      streamedCalls += 1;
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ model: 'fake-model', message: { role: 'assistant', content }, done: false })}\n`);
      res.write(`${JSON.stringify({ model: 'fake-model', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 })}\n`);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});

afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await new Promise<void>((r) => server.close(() => r()));
});

describe('an acknowledgement-only answer gets one continuation', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-answerdelivered-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    streamedCalls = 0; checkCalls = 0;
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string) {
    const broadcaster = new EventBroadcaster();
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new Engine().executeAssistantTurn({ db, broadcaster, attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);
    return listMessages(db, conv.id).filter((m) => m.role === 'assistant').pop()?.content ?? '';
  }

  it('replaces "I shall provide a bulleted list" with the list', async () => {
    replies = ['I shall provide my response in a bulleted list of three points.', '* Cloud is remote.\n* A NAS is local.\n* Both need backups.'];
    verdict = 'ACKNOWLEDGES_ONLY';
    const stored = await turn('For this answer only, use a bullet list of three points about cloud storage and a NAS.');
    expect(checkCalls).toBe(1);
    expect(streamedCalls).toBe(2);
    expect(stored).toContain('* A NAS is local.');
    expect(stored).not.toContain('I shall provide');
  });

  it('leaves a delivered answer alone', async () => {
    replies = ['Eva is in the middle.'];
    verdict = 'DELIVERS';
    const stored = await turn('Who is in the middle now?');
    expect(checkCalls).toBe(1);
    expect(streamedCalls).toBe(1);
    expect(stored).toContain('Eva is in the middle.');
  });

  it('never shows the calculate unit note', async () => {
    replies = [`9 + 15/60 = 9.25${CALCULATION_UNIT_NOTE}`];
    verdict = 'DELIVERS';
    const stored = await turn('What is nine and a quarter as a decimal?');
    expect(stored).toContain('9.25');
    expect(stored).not.toContain('no unit');
  });
});
