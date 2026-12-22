/**
 * The scope judge gets an answer from a model that likes to reason first (live 2026-12-22: 24 of 90 judgements on Strata came back empty).
 * The real judge and engine adapter against a scripted local server.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { LlamaSwapAdapter } from '../runtime/inference/engineAdapters';
import { localModelScopeJudge } from '../runtime/scopeJudge';

interface Asked { max_tokens: number; chat_template_kwargs?: { enable_thinking?: boolean } }
let server: http.Server; let asked: Asked[] = []; let issues: string[] = [];
let reply: (q: Asked, n: number) => { status?: number; content?: string; thought?: string; cut?: boolean; delayMs?: number };
const candidates = [{ id: 'r1', kind: 'read' as const, tool: 'read', target: 'D:\\Work\\a.txt' }];
const YES = '{"r1":"needed"}';

beforeEach(async () => {
  asked = []; issues = [];
  server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const q = JSON.parse(body) as Asked; asked.push(q);
      const a = reply(q, asked.length);
      setTimeout(() => {
        res.writeHead(a.status ?? 200, { 'content-type': 'application/json' });
        res.end(a.status ? 'chat_template_kwargs is not supported' : JSON.stringify({ choices: [{ message: { content: a.content ?? '', reasoning_content: a.thought }, finish_reason: a.cut ? 'length' : 'stop' }] }));
      }, a.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const adapter = new LlamaSwapAdapter(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  setActiveInferenceCoordinator({ engine: () => adapter } as never);
});
afterEach(async () => { setActiveInferenceCoordinator(undefined); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); });
const judge = (signal?: AbortSignal) => localModelScopeJudge('llama-swap#some-model', { cloud: false, onIssue: (r) => issues.push(r) })!({ request: 'Read a.txt', candidates, signal });

it('asks for the answer without reasoning, once, when that works', async () => {
  reply = () => ({ content: YES });
  expect(await judge()).toEqual({ r1: 'needed' });
  expect(asked).toMatchObject([{ max_tokens: 200, chat_template_kwargs: { enable_thinking: false } }]);
});

it('a model that reasons all the same gets one more try with room for it', async () => {
  reply = (q) => (q.max_tokens > 1_000 ? { content: YES, thought: 'x'.repeat(900) } : { thought: 'x'.repeat(900), cut: true });
  expect(await judge()).toEqual({ r1: 'needed' });
  expect(asked.map((q) => q.max_tokens)).toEqual([200, 1_500]);
  expect(issues).toEqual([]);
});

it('no answer after that is no answer: never "within scope", and only two questions', async () => {
  reply = () => ({ thought: 'x'.repeat(5_000), cut: true });
  expect(await judge()).toBeNull();
  expect(asked).toHaveLength(2);
  expect(issues.join()).toMatch(/thinking used the whole budget/);
});

it('an engine that refuses the field is asked again without it', async () => {
  reply = (q) => (q.chat_template_kwargs ? { status: 400 } : { content: YES });
  expect(await judge()).toEqual({ r1: 'needed' });
  expect(asked[1]).not.toHaveProperty('chat_template_kwargs');
});

it('an answer that makes no sense is not asked for twice, and a stopped turn asks nothing more', async () => {
  reply = () => ({ content: 'I think it is fine.' });
  expect(await judge()).toBeNull();
  expect(asked).toHaveLength(1);
  const stop = new AbortController();
  reply = () => { stop.abort(); return { thought: 'x', cut: true, delayMs: 20 }; };
  expect(await judge(stop.signal)).toBeNull();
  expect(asked).toHaveLength(2);
});
