/**
 * Build 246 (live 2026-12-01): "build a simple three-js website with cats" on the cloud model GLM ran 641 s, made two
 * thinking-only calls, called no tool and ended "no reply". A scripted OpenAI-compatible provider stands in for the cloud:
 *  A. a request that needs local tools is answered by Core at once, with no cloud call;
 *  B. a thinking-only pass stopped for length is retried once with a larger budget, never the identical call, and ends
 *     with the cause when that also only thinks;
 *  C. the diagnostics name the real provider and count cloud calls.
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
import { CloudCredentialStore } from '../runtime/cloudCredentials';

interface CloudCall { model: string; maxTokens: number; lastUser: string }

const OWNER_PROMPT = 'build a simple three-js we bsite with some nice cat animations walking around. differnt types of cats';
const THINKING = 'Let me think about how to structure this answer in detail. '.repeat(20);

let cloud: http.Server;
let ollama: http.Server;
let cloudCalls: CloudCall[] = [];
let ollamaChatCalls = 0;
let cloudBase = '';
let previousUrl: string | undefined;
let previousDefault: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let THOUGHT_OUT_OF_BUDGET_REPLY = '';

function chunk(res: http.ServerResponse, delta: Record<string, unknown>, finish: string | null) {
  res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model: 'glm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
}

beforeAll(async () => {
  cloud = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (!req.url?.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return; }
      const payload = JSON.parse(body);
      const users = (payload.messages as Array<{ role: string; content: unknown }>).filter((m) => m.role === 'user');
      const call: CloudCall = { model: payload.model, maxTokens: Number(payload.max_completion_tokens ?? payload.max_tokens ?? 0), lastUser: JSON.stringify(users[users.length - 1]?.content ?? '') };
      cloudCalls.push(call);
      const asked = JSON.stringify(payload.messages);
      if (asked.includes('OVERLOADED')) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'model is overloaded, try again later' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // THINK_ALWAYS: only reasoning, cut by the token limit. THINK_ONCE: the same at the default budget, an answer once
      // the budget is larger. Anything else: a plain answer.
      const thinkOnly = asked.includes('THINK_ALWAYS') || (asked.includes('THINK_ONCE') && call.maxTokens <= 12_288);
      if (thinkOnly) {
        chunk(res, { role: 'assistant', reasoning_content: THINKING }, null);
        chunk(res, {}, 'length');
      } else {
        chunk(res, { role: 'assistant', reasoning_content: asked.includes('THINK_ONCE') ? 'Short thought.' : undefined, content: 'Quantum tunnelling lets a particle cross a barrier it classically could not.' }, null);
        chunk(res, {}, 'stop');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  ollama = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/chat')) ollamaChatCalls += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((r) => cloud.listen(0, '127.0.0.1', r));
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
  cloudBase = `http://127.0.0.1:${(cloud.address() as AddressInfo).port}/v1`;
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  previousDefault = process.env.KARKEDIKHA_DEFAULT_MODEL;
  process.env.KARKEDIKHA_OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  process.env.KARKEDIKHA_DEFAULT_MODEL = 'gemma4:26b';
  const mod = await import('../runtime/piAgentEngine');
  Engine = mod.PiAgentEngine;
  THOUGHT_OUT_OF_BUDGET_REPLY = mod.THOUGHT_OUT_OF_BUDGET_REPLY;
});

afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  if (previousDefault === undefined) delete process.env.KARKEDIKHA_DEFAULT_MODEL; else process.env.KARKEDIKHA_DEFAULT_MODEL = previousDefault;
  await new Promise<void>((r) => cloud.close(() => r()));
  await new Promise<void>((r) => ollama.close(() => r()));
});

const selection = (model: string) => ({
  requiredCapabilities: {}, candidates: [], escalationCandidates: [], selectedProvider: 'nvidia', selectedModel: model,
  selectionReason: 'test', suitabilitySummary: 'test', userOverrode: true, routingPolicy: 'explicit-cloud',
  cloudSpend: { mode: 'FREE_ONLY', modelFreeness: 'free' }, cloudChatApproved: true, cloudChatSource: 'picked_before_chat',
});

describe('Build 246: cloud turn failures', () => {
  let db: CoreDatabase;
  let tempDir: string;
  const credentials = new CloudCredentialStore();

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-b246-'));
    db = openDatabase(path.join(tempDir, 'core.db'));
    runMigrations(db);
    cloudCalls = [];
    ollamaChatCalls = 0;
    credentials.clearAll();
    credentials.set('nvidia', { baseUrl: cloudBase, apiKey: 'nv-test-key' });
  });
  afterEach(() => {
    try { db.close(); } catch {}
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  });

  /** Each test uses its own model name: Core remembers, per process, which cloud models think. */
  async function turn(text: string, model: string) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'Cloud' });
    appendMessage(db, conv.id, { role: 'user', content: text, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: text, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new Engine().executeAssistantTurn({
      db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: text, currentMessage: text,
      fenceToken: fence.token, model, provider: 'nvidia', cloud: { context: { selectedProvider: 'nvidia', selectedModel: model, modelSelection: selection(model) } as never, credentials },
    });
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    const meta = (type: string) => events.filter((e) => e.eventType === type).map((e) => JSON.parse(e.metadata) as Record<string, any>);
    return { reply: String(listMessages(db, conv.id).at(-1)?.content ?? ''), meta, events: events.map((e) => e.eventType) };
  }

  it('A: a request to build files on a cloud model is answered at once by Core, with no cloud call', async () => {
    const t = await turn(OWNER_PROMPT, 'z-ai/glm-a');
    expect(cloudCalls).toHaveLength(0);
    expect(ollamaChatCalls).toBe(0);
    expect(t.meta('model_call')).toEqual([]);
    expect(t.meta('cloud_tools_needed_notice')).toHaveLength(1);
    expect(t.reply).toMatch(/runs on z-ai\/glm-a/);
    expect(t.reply).toMatch(/cannot create or change files/);
    expect(t.reply).toMatch(/pick a local model in the model menu \(for example gemma4:26b/);
    expect(t.meta('step_finish')[0]).toMatchObject({ modelCalls: 0, reason: 'cloud_tools_needed' });
  }, 60_000);

  it('A negative control + C: a question still goes to the cloud model; diagnostics name the provider and count the call', async () => {
    const t = await turn('Explain in one sentence what quantum tunnelling is.', 'z-ai/glm-c');
    expect(cloudCalls).toHaveLength(1);
    expect(t.meta('cloud_tools_needed_notice')).toEqual([]);
    expect(t.reply).toMatch(/Quantum tunnelling lets a particle/);
    expect(t.meta('model_call')[0]).toMatchObject({ provider: 'nvidia', status: 200, finishReason: 'stop' });
    expect(t.meta('model_call')[0].textChars).toBeGreaterThan(20);
    expect(t.meta('request_diagnostics')[0]).toMatchObject({ provider: 'nvidia' });
    expect(t.meta('request_diagnostics')[0].modelCalls[0]).toMatchObject({ provider: 'nvidia', finishReason: 'stop' });
    expect(t.meta('step_finish').at(-1)?.modelCalls).toBe(1);
    expect(t.meta('completion_gate_round')).toEqual([]);
  }, 60_000);

  it('B: thinking-only cut by the token limit is retried once with a larger budget, not the identical call', async () => {
    const t = await turn('Explain THINK_ONCE quantum tunnelling in one sentence.', 'z-ai/glm-b1');
    expect(cloudCalls).toHaveLength(2);
    expect(cloudCalls[1].maxTokens).toBeGreaterThan(cloudCalls[0].maxTokens);
    expect(t.meta('model_call')[0]).toMatchObject({ finishReason: 'length', textChars: 0 });
    expect(t.meta('model_call')[0].reasoningChars).toBeGreaterThan(100);
    expect(t.meta('reasoning_budget_retry')).toHaveLength(1);
    expect(t.meta('completion_gate_round')).toEqual([]);
    expect(t.reply).toMatch(/Quantum tunnelling lets a particle/);
    // The model is now known to think: the next turn starts with the larger budget.
    cloudCalls = [];
    await turn('Explain THINK_ONCE quantum tunnelling again.', 'z-ai/glm-b1');
    expect(cloudCalls).toHaveLength(1);
    expect(cloudCalls[0].maxTokens).toBeGreaterThan(12_288);
  }, 60_000);

  it('B: when the larger budget also ends thinking-only, the turn ends at once with the cause', async () => {
    const t = await turn('Explain THINK_ALWAYS quantum tunnelling in one sentence.', 'z-ai/glm-b2');
    expect(cloudCalls).toHaveLength(2);
    expect(t.reply).toContain(THOUGHT_OUT_OF_BUDGET_REPLY);
    expect(t.reply.match(/NOT DONE/g)).toHaveLength(1);
    expect(t.meta('reasoning_budget_exhausted')).toHaveLength(1);
    expect(t.meta('completion_gate_round')).toEqual([]);
    expect(t.meta('turn_unfinished')[0]).toMatchObject({ reason: 'no_reply', lastFinishReason: 'length', cause: 'reasoning_used_output_budget' });
    expect(JSON.stringify(t.meta('final_verification_recorded'))).toMatch(/whole output budget thinking/);
    expect(t.meta('step_finish').at(-1)?.modelCalls).toBe(2);
  }, 60_000);

  it('Build 249 (review): a chosen cloud model that fails never switches silently to another model, provider or local', async () => {
    // A second free provider is configured too: it must not be tried.
    credentials.set('groq', { baseUrl: cloudBase, apiKey: 'gq-test-key' });
    const t = await turn('Explain OVERLOADED quantum tunnelling in one sentence.', 'moonshot/kimi-x');
    expect(cloudCalls.length).toBeGreaterThan(0);
    expect(new Set(cloudCalls.map((c) => c.model))).toEqual(new Set(['moonshot/kimi-x']));
    expect(ollamaChatCalls).toBe(0);
    for (const call of t.meta('model_call')) expect(call.provider).toBe('nvidia');
    expect(t.meta('model_call')[0]).toMatchObject({ status: 503 });
    expect(t.reply).not.toMatch(/Quantum tunnelling lets a particle/);
  }, 60_000);
});
