/**
 * Acceptance 476 retest (2026-11-30, Build 230): "Yes, search my Gmail for invoices" got "I am starting the search now"
 * with the tools offered and not one tool call; Pandesh only appended a correction. A turn that calls no tool at all and
 * says the work is starting is now asked once to make the call. A scripted local server speaking Ollama's native
 * /api/chat stands in for the model; nothing here touches the network or a real profile.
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
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';

type Msg = { role: string; content: unknown };
let server: http.Server;
let calls: Msg[][] = [];
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
/** What the scripted model does on the first call: announce the work without a tool call, or just answer. */
let firstReply = 'I will search for the two invoice amounts first. I am starting the search now.';

function frame(res: http.ServerResponse, message: Record<string, unknown>, done: boolean) {
  res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '', ...message }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
}
const text = (m: Msg) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(404); res.end(); return; }
      const messages = (JSON.parse(body).messages as Msg[]).filter((m) => m.role !== 'system' && m.role !== 'developer');
      calls.push(messages);
      const last = messages[messages.length - 1];
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (last.role === 'tool') frame(res, { content: `The total is ${(text(last).match(/\d+(?:\.\d+)?/g) ?? []).pop() ?? '?'}.` }, false);
      else if (/you called no tool in this turn/.test(text(last))) frame(res, { tool_calls: [{ function: { name: 'calculate', arguments: { expression: '1250 + 2040' } } }] }, false);
      else frame(res, { content: firstReply }, false);
      frame(res, {}, true);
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

describe('a turn that says the work is starting but calls no tool', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-announce-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    calls = [];
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    return new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);
  }

  it('is asked once to make the call, and the answer comes from the tool', async () => {
    firstReply = 'I will search for the two invoice amounts first. I am starting the search now.';
    const result = await turn('Please look up what 1250 plus 2040 comes to. Read only.');
    expect(calls.some((c) => /you called no tool in this turn/.test(text(c[c.length - 1])))).toBe(true);
    expect(result.reply).toContain('The total is 3290');
    expect(result.reply).not.toMatch(/starting the search now/);
  });

  it('leaves a plain answer alone', async () => {
    firstReply = 'Paris is the capital of France.';
    const result = await turn('What is the capital of France?');
    expect(calls.length).toBe(1);
    expect(result.reply).toContain('Paris');
  });
});
