/**
 * Build 315 (W2 adaptive reasoning): thinking off by default; the model's own thinking (field omitted, never `true`)
 * only when the person asks for it or the turn retries one that did not finish, and never twice in a row for failures.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CoreDatabase } from '../db/connection';
import { askedToThink, decideReasoningLane, reasoningLaneFacts, REASONING_LANE_EVENT, type ReasoningLaneFacts } from '../runtime/reasoningLane';
import { createPiOllamaFetch, type OllamaCallMetrics } from '../runtime/piOllamaNativeFetch';

const base: ReasoningLaneFacts = { userText: 'What is on my calendar tomorrow?', retriesUnfinishedAttempt: false, predecessorWasDeep: false, previousTurnUnfinished: false, previousTurnWasDeep: false };

describe('decideReasoningLane', () => {
  it('sends think:false by default, whatever the request looks like (no difficulty phrase list)', () => {
    for (const userText of ['hi', 'Actually I finished at 21:45, how many hours is that?', 'Make it shorter, no bullets', 'Compare these three laptops']) {
      expect(decideReasoningLane({ ...base, userText })).toEqual({ lane: 'fast', think: false, reason: 'default' });
    }
  });

  it('omits the field (model default thinking) when the person asks for thinking in so many words', () => {
    for (const userText of ['Think it through before you answer', 'take your time with this', 'Can you reason step by step?', 'think harder', 'please think carefully about the budget']) {
      expect(decideReasoningLane({ ...base, userText })).toEqual({ lane: 'deep', think: undefined, reason: 'asked' });
    }
    expect(askedToThink('I think the meeting is at 3')).toBe(false);
    // "Step by step" asks for thinking only when it belongs to thinking or working something out.
    for (const asks of ['Work it out step by step', 'Solve this step by step please', 'think about it step-by-step', 'Reason about the tax rule step by step', 'calculate the total step by step', 'Figure it out step by step']) expect(askedToThink(asks), asks).toBe(true);
    for (const wants of [
      'give me step-by-step install instructions', 'Give me step by step instructions for the router', 'write a step-by-step guide to sourdough', 'a step by step tutorial on git rebase',
      'I need a step-by-step plan for the move', 'step by step recipe for dal', 'explain step by step how DNS works', 'Step by step, how do I install Node?', 'show me how to do it step by step',
      'I think you should give me step-by-step instructions', 'solve my problem with a step-by-step guide',
    ]) expect(askedToThink(wants), wants).toBe(false);
    expect(askedToThink('What do you think of this?')).toBe(false);
  });

  it('thinks on the retry of an unfinished attempt, once', () => {
    expect(decideReasoningLane({ ...base, retriesUnfinishedAttempt: true })).toMatchObject({ lane: 'deep', reason: 'retry_of_unfinished' });
    expect(decideReasoningLane({ ...base, retriesUnfinishedAttempt: true, predecessorWasDeep: true })).toMatchObject({ lane: 'fast', think: false });
  });

  it('thinks on the turn after an unfinished turn, unless that turn already thought', () => {
    expect(decideReasoningLane({ ...base, previousTurnUnfinished: true })).toMatchObject({ lane: 'deep', reason: 'after_unfinished_turn' });
    expect(decideReasoningLane({ ...base, previousTurnUnfinished: true, previousTurnWasDeep: true })).toMatchObject({ lane: 'fast', think: false });
  });

  it('an explicit environment setting wins (benchmarks)', () => {
    expect(decideReasoningLane({ ...base, envThink: false, userText: 'think it through' })).toEqual({ lane: 'fast', think: false, reason: 'env_override' });
    expect(decideReasoningLane({ ...base, envThink: true })).toEqual({ lane: 'deep', think: undefined, reason: 'env_override' });
  });
});

/** A tiny stand-in for Core's database: attempts, requests and runtime events, answering the queries reasoningLane makes. */
function fakeDb(rows: {
  attempts: Array<{ id: string; requestId: string; status: string; predecessorAttemptId?: string; createdAt: string }>;
  requests: Array<{ id: string; conversationId: string }>;
  events: Array<{ entityId: string; eventType: string; metadata?: unknown }>;
}): CoreDatabase {
  const get = (sql: string, params: unknown[] = []): unknown => {
    if (sql.startsWith('SELECT predecessorAttemptId')) {
      const a = rows.attempts.find((x) => x.id === params[0]);
      return a ? { predecessorAttemptId: a.predecessorAttemptId ?? null } : undefined;
    }
    if (sql.startsWith('SELECT id, status, requestId')) return rows.attempts.find((x) => x.id === params[0]);
    if (sql.includes('JOIN requests')) {
      const [conversationId, requestId] = params as string[];
      const inChat = new Set(rows.requests.filter((r) => r.conversationId === conversationId && r.id !== requestId).map((r) => r.id));
      return rows.attempts.filter((a) => inChat.has(a.requestId)).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
    }
    if (sql.includes('SELECT metadata FROM runtime_events')) {
      const e = rows.events.filter((x) => x.entityId === params[0] && x.eventType === params[1]).pop();
      return e ? { metadata: JSON.stringify(e.metadata ?? {}) } : undefined;
    }
    if (sql.includes('SELECT 1 FROM runtime_events')) return rows.events.find((x) => x.entityId === params[0] && x.eventType === params[1]) ? { 1: 1 } : undefined;
    throw new Error(`unexpected query: ${sql}`);
  };
  return { get } as unknown as CoreDatabase;
}

describe('reasoningLaneFacts', () => {
  const requests = [{ id: 'r1', conversationId: 'c1' }, { id: 'r2', conversationId: 'c1' }];

  it('sees an escalated attempt of the same request that ended unfinished', () => {
    const db = fakeDb({
      requests,
      attempts: [{ id: 'a1', requestId: 'r2', status: 'completed', createdAt: '1' }, { id: 'a2', requestId: 'r2', status: 'running', predecessorAttemptId: 'a1', createdAt: '2' }],
      events: [{ entityId: 'a1', eventType: 'turn_unfinished' }, { entityId: 'a1', eventType: REASONING_LANE_EVENT, metadata: { lane: 'fast' } }],
    });
    const facts = reasoningLaneFacts(db, { attemptId: 'a2', requestId: 'r2', conversationId: 'c1', userText: 'x' });
    expect(facts).toMatchObject({ retriesUnfinishedAttempt: true, predecessorWasDeep: false });
    expect(decideReasoningLane(facts).lane).toBe('deep');
  });

  it('sees that the previous turn of the chat failed, and whether it already thought', () => {
    const attempts = [{ id: 'a1', requestId: 'r1', status: 'failed', createdAt: '1' }, { id: 'a2', requestId: 'r2', status: 'running', createdAt: '2' }];
    const shallow = reasoningLaneFacts(fakeDb({ requests, attempts, events: [] }), { attemptId: 'a2', requestId: 'r2', conversationId: 'c1', userText: 'try again' });
    expect(decideReasoningLane(shallow)).toMatchObject({ lane: 'deep', reason: 'after_unfinished_turn' });
    const deep = reasoningLaneFacts(fakeDb({ requests, attempts, events: [{ entityId: 'a1', eventType: REASONING_LANE_EVENT, metadata: { lane: 'deep' } }] }), { attemptId: 'a2', requestId: 'r2', conversationId: 'c1', userText: 'try again' });
    expect(decideReasoningLane(deep)).toMatchObject({ lane: 'fast', think: false });
  });

  it('a finished previous turn and a fresh attempt stay fast; a database error stays fast', () => {
    const db = fakeDb({ requests, attempts: [{ id: 'a1', requestId: 'r1', status: 'completed', createdAt: '1' }, { id: 'a2', requestId: 'r2', status: 'running', createdAt: '2' }], events: [] });
    expect(decideReasoningLane(reasoningLaneFacts(db, { attemptId: 'a2', requestId: 'r2', conversationId: 'c1', userText: 'x' })).lane).toBe('fast');
    const broken = { get: () => { throw new Error('locked'); } } as unknown as CoreDatabase;
    expect(decideReasoningLane(reasoningLaneFacts(broken, { attemptId: 'a2', requestId: 'r2', conversationId: 'c1', userText: 'x' })).lane).toBe('fast');
  });
});

describe('the think field on the wire', () => {
  const servers: http.Server[] = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(undefined))))); });

  async function sentBody(think: boolean | undefined): Promise<{ body: Record<string, unknown>; metrics?: OllamaCallMetrics }> {
    let body: Record<string, unknown> = {};
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        body = JSON.parse(raw);
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.end(`${JSON.stringify({ message: { role: 'assistant', content: 'ok' }, done: true, done_reason: 'stop' })}\n`);
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    let metrics: OllamaCallMetrics | undefined;
    const pf = createPiOllamaFetch({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, numCtx: () => 8192, think, onMetrics: (m) => { metrics = m; } });
    const res = await pf('http://x/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'gemma4:12b', messages: [{ role: 'user', content: 'hi' }], stream: true }) });
    await res.text();
    return { body, metrics };
  }

  it('sends think:false on the fast lane and omits the field on the deep lane (never true)', async () => {
    const fast = await sentBody(false);
    expect(fast.body.think).toBe(false);
    expect(fast.metrics?.think).toBe(false);
    const deep = await sentBody(undefined);
    expect('think' in deep.body).toBe(false);
    expect(deep.metrics?.think).toBeNull();
  });
});
