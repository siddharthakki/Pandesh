/**
 * Build 309: the owner saw Pandesh type something, then it vanished and a different answer popped in. One cause: Gemma
 * sometimes writes its reasoning inline ("thought\n…<channel|>answer"). The stored reply dropped it, but the live stream
 * showed it. The live stream now goes through the same reasoning filter. A scripted local server speaking Ollama's
 * native /api/chat stands in for the model; nothing here touches the network or a real profile.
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

let server: http.Server;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
/** The reply is streamed in these chunks; markers are split across chunks on purpose. */
let chunks: string[] = [];

function frame(res: http.ServerResponse, content: string, done: boolean) {
  res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
}

class RecordingBroadcaster extends EventBroadcaster {
  tokens: string[] = [];
  publishRuntimeToken(token: { attemptId: string; invocationId: string; delta: string }) {
    this.tokens.push(token.delta);
  }
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const c of chunks) frame(res, c, false);
      frame(res, '', true);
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

describe('the live stream never shows inline reasoning', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-livestream-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string) {
    const broadcaster = new RecordingBroadcaster();
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new Engine().executeAssistantTurn({ db, broadcaster, attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);
    const stored = listMessages(db, conv.id).filter((m) => m.role === 'assistant').pop()?.content ?? '';
    return { result, stored, streamed: broadcaster.tokens.join('') };
  }

  it('drops a leading "thought" block, even with the marker split across chunks', async () => {
    chunks = ['thou', 'ght\nThe user asks for the capital. ', 'France -> Paris.<chan', 'nel|>Paris is ', 'the capital of France.'];
    const { stored, streamed } = await turn('What is the capital of France?');
    expect(streamed).toBe('Paris is the capital of France.');
    // What was shown live is what is kept.
    expect(stored).toContain('Paris is the capital of France.');
    expect(stored).not.toMatch(/thought|The user asks/);
  });

  it('drops a <think> block in the middle of the stream', async () => {
    chunks = ['<thi', 'nk>working it out</th', 'ink>Berlin is the capital of Germany.'];
    const { streamed } = await turn('What is the capital of Germany?');
    expect(streamed).toBe('Berlin is the capital of Germany.');
  });

  it('streams a plain answer unchanged', async () => {
    chunks = ['Rome is ', 'the capital ', 'of Italy.'];
    const { streamed } = await turn('What is the capital of Italy?');
    expect(streamed).toBe('Rome is the capital of Italy.');
  });
});
