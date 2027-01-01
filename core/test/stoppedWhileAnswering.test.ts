/**
 * A question asked beside a running download was answered with "the download is still in progress" 26 seconds after the person had stopped it
 * (1 January 2027): what runs was looked up once, when the turn began. It is looked up again before every model call and before the reply is kept.
 * A scripted local server stands in for the model; nothing here touches the network or a real profile.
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
import { endedMeanwhile, endedMeanwhileNote, type PriorTurn, type PriorTurnStatus } from '../domain/conversationTaskHistory';

const JOB = 'Download the sample pictures into the test folder';
type Msg = { role: string; content: unknown };
const text = (m: Msg) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
let server: http.Server;
let calls: string[] = [];
let duringFirstCall: () => void = () => {};
let replies: Record<string, unknown>[] = [];
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url?.startsWith('/api/generate')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
      if (!req.url?.startsWith('/api/chat')) { res.writeHead(404); res.end(); return; }
      calls.push((JSON.parse(body).messages as Msg[]).map(text).join('\n'));
      if (calls.length === 1) duringFirstCall();
      const message = replies[Math.min(calls.length, replies.length) - 1];
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const done of [false, true]) res.write(`${JSON.stringify({ model: 'fake', message: { role: 'assistant', content: '', ...(done ? {} : message) }, done, ...(done ? { done_reason: 'stop', prompt_eval_count: 1, eval_count: 1 } : {}) })}\n`);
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

describe('a task that is stopped while a question beside it is answered', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-stopped-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    calls = []; duringFirstCall = () => {};
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const submit = (conversationId: string, message: string) => {
    appendMessage(db, conversationId, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    return { req, att: createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' }) };
  };

  async function ask(question: string) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    const job = submit(conv.id, JOB);
    db.run("UPDATE attempts SET status = 'running' WHERE id = ?", [job.att.id]);
    const { req, att } = submit(conv.id, question);
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const stop = () => { const at = new Date().toISOString(); db.run("UPDATE attempts SET status = 'cancelled', cancelledAt = ? WHERE id = ?", [at, job.att.id]); };
    const run = () => new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: question, currentMessage: question, fenceToken: fence.token, model: 'fake-model' } as never);
    return { stop, run };
  }

  it('the reply that still calls it running says that it was stopped', async () => {
    const { stop, run } = await ask('What is the capital of France, and how is the download going?');
    duringFirstCall = stop;
    replies = [{ content: 'Paris is the capital of France. The download is still in progress.' }];
    const result = await run();
    expect(calls[0]).toContain('still running');
    expect(result.reply).toContain('Paris');
    expect(result.reply).toMatch(/Changed while I was writing this.*Download the sample pictures.*no longer running, you stopped it/);
  });

  it('the next model call of the same turn is told', async () => {
    const { stop, run } = await ask('Please look up what 1250 plus 2040 comes to. Read only.');
    duringFirstCall = stop;
    replies = [{ tool_calls: [{ function: { name: 'calculate', arguments: { expression: '1250 + 2040' } } }] }, { content: 'The total is 3290.' }];
    const result = await run();
    expect(calls[0]).not.toContain('CHANGED SINCE THIS TURN BEGAN');
    expect(calls[1]).toContain('CHANGED SINCE THIS TURN BEGAN');
    expect(result.reply).toContain('3290');
    expect(result.reply).not.toContain('Changed while I was writing this');
  });

  it('a task that really runs on is left alone', async () => {
    const { run } = await ask('What is the capital of France, and how is the download going?');
    replies = [{ content: 'Paris is the capital of France. The download is still in progress.' }];
    expect((await run()).reply).not.toContain('Changed while I was writing this');
  });
});

describe('what counts as said to be running', () => {
  const turn = (status: PriorTurnStatus, requestId = 'r1'): PriorTurn => ({ requestId, message: JOB, status, at: '2027-01-01T10:00:00.000Z', failureReason: null });
  const ended = endedMeanwhile([turn('running')], [turn('cancelled')]);

  it('only what ran at the start and no longer does', () => {
    expect(ended).toHaveLength(1);
    expect(endedMeanwhile([turn('running')], [turn('waiting')])).toEqual([]);
    expect(endedMeanwhile([turn('failed')], [turn('failed')])).toEqual([]);
    expect(endedMeanwhile([turn('running')], [turn('running'), turn('completed', 'r2')])).toEqual([]);
  });

  it.each(['The download is still in progress.', "It's still running.", 'I am still downloading them.', 'Der Download läuft noch.', 'It is not finished yet, the download is running.'])('%s', (reply) => {
    expect(endedMeanwhileNote(reply, ended)).toContain('you stopped it');
  });

  it.each(['The download is no longer running.', 'It is not running, you stopped it.', 'Der Download läuft nicht mehr.', 'Paris is the capital of France.'])('not: %s', (reply) => {
    expect(endedMeanwhileNote(reply, ended)).toBeNull();
  });
});
