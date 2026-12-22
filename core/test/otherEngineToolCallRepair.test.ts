/**
 * The other local engines (llama-swap, Strata, LocalAI: OpenAI-compatible streaming) get what the Ollama path has:
 * a tool call written as text runs, a slipped tool name runs, and the deep reasoning lane is used and recorded.
 * Real engine, scripted OpenAI-compatible server.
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
import { ensureTaskOutcome } from '../domain/taskOutcomes';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig } from '../runtime/inference/engineRegistry';
import { afterToolResult, type ScriptedModelCall, type ScriptedReply } from './support/scriptedOllama';
import { startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

let script: (call: ScriptedModelCall & { model: string }, n: number) => ScriptedReply = () => ({ text: 'unset' });
let engine: ScriptedOpenAI;
let previousUrl: string | undefined;
let piEngine: typeof import('../runtime/piAgentEngine');
let db: CoreDatabase;
let dir: string;

const JSON_CALL = '{"name": "calculate", "arguments": {"expression": "2+3"}}';
const MARKUP_CALL = '<tool_call>\n{"name": "calculate", "arguments": {"expression": "2+3"}}\n</tool_call>';

beforeAll(async () => {
  engine = await startScriptedOpenAI(['qwen-3b'], (call) => script(call, engine.calls.length));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = 'http://127.0.0.1:9';
  piEngine = await import('../runtime/piAgentEngine');
});
afterAll(async () => {
  setActiveInferenceCoordinator(undefined);
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await engine.close();
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-engine-repair-'));
  db = openDatabase(path.join(dir, 'core.db'));
  runMigrations(db);
  engine.calls.length = 0;
  const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
  const { engines } = buildEngineAdapters(config);
  setActiveInferenceCoordinator(new InferenceCoordinator({ db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines, coreBusy: () => false, mode: 'off' }));
});
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

async function turn(message = 'What is 2+3? Use the calculator.', conversationId?: string) {
  const convId = conversationId ?? createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' }).id;
  appendMessage(db, convId, { role: 'user', content: message, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: convId, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  ensureTaskOutcome(db, { attemptId: att.id, conversationId: convId, requestId: req.id, objective: message });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  const callsBefore = engine.calls.length;
  const result = await new piEngine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: convId, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fakeswap#qwen-3b', provider: 'ollama' } as never);
  const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]).map((e) => ({ eventType: e.eventType, metadata: JSON.parse(e.metadata) as Record<string, unknown> }));
  const rows = db.all<{ toolName: string; status: string }>('SELECT toolName, status FROM tool_invocations WHERE attemptId = ? ORDER BY rowid', [att.id]);
  return { att, convId, reply: String((result as { reply?: string }).reply ?? ''), events, rows, calls: engine.calls.slice(callsBefore) };
}

describe('a tool call written as text on an OpenAI-compatible engine', () => {
  it('runs at once: no correction round, the answer comes from the tool result', async () => {
    script = (call) => (afterToolResult(call) !== null ? { text: `The answer is ${afterToolResult(call)}.` } : { text: JSON_CALL });
    const { reply, events, rows, calls } = await turn();
    expect(rows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['calculate:succeeded']);
    expect(calls).toHaveLength(2);
    expect(reply).toMatch(/5/);
    expect(reply).not.toMatch(/"name"/);
    expect(events.some((e) => e.eventType === 'inline_tool_call_corrected')).toBe(false);
    expect(events.some((e) => e.eventType === 'turn_unfinished')).toBe(false);
    const repaired = events.filter((e) => e.eventType === 'tool_call_repaired');
    expect(repaired).toHaveLength(1);
    expect(repaired[0].metadata).toMatchObject({ textCallsRecovered: 1, engine: 'fakeswap' });
    expect(JSON.stringify(repaired[0].metadata)).not.toMatch(/2\+3|expression/);
    const modelCall = events.find((e) => e.eventType === 'model_call')!;
    expect(modelCall.metadata).toMatchObject({ inlineToolCallsRecovered: 1, toolCalls: 1 });
  }, 60_000);

  it('a call the model only shows as an example is not run', async () => {
    for (const text of [`Here is how the call looks: ${JSON_CALL} and that is all.`, `${JSON_CALL}\nThat is an example of a tool call.`]) {
      script = () => ({ text });
      const { reply, rows, events } = await turn('Show me an example of a JSON tool call.');
      expect(rows).toHaveLength(0);
      expect(events.some((e) => e.eventType === 'tool_call_repaired')).toBe(false);
      expect(reply).toContain('"name": "calculate"');
    }
  }, 60_000);

  it('markup is still not run by the transport: one correction asks for a real call, as before', async () => {
    script = (call, n) => (afterToolResult(call) !== null ? { text: 'The answer is 5.' } : n <= 1 ? { text: MARKUP_CALL } : { tool: { name: 'calculate', args: { expression: '2+3' } } });
    const { rows, events } = await turn();
    expect(rows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['calculate:succeeded']);
    expect(events.filter((e) => e.eventType === 'inline_tool_call_corrected')).toHaveLength(1);
    expect(events.some((e) => e.eventType === 'tool_call_repaired')).toBe(false);
  }, 60_000);
});

describe('a slipped tool name on an OpenAI-compatible engine', () => {
  it('runs under the real name; an invented name is answered with the closest tools', async () => {
    script = (call, n) => (afterToolResult(call) !== null && n >= 3 ? { text: `The answer is ${afterToolResult(call)}.` } : n <= 1 ? { tool: { name: 'calculator_app', args: { expression: '2+3' } } } : { tool: { name: 'functions.Calculate', args: { expression: '2+3' } } });
    const { rows, events, calls, reply } = await turn();
    expect(afterToolResult(calls[1])).toMatch(/^Tool calculator_app not found\. /);
    expect(afterToolResult(calls[1])).toContain('request_tools');
    expect(rows.map((r) => `${r.toolName}:${r.status}`)).toEqual(['calculate:succeeded']);
    expect(events.filter((e) => e.eventType === 'tool_call_repaired').map((e) => e.metadata)).toEqual([expect.objectContaining({ tools: ['calculate'], nameRepairs: { prefix_removed: 1 } })]);
    expect(reply).toMatch(/5/);
  }, 60_000);
});

describe('reasoning on an OpenAI-compatible engine', () => {
  const lane = (events: Array<{ eventType: string; metadata: Record<string, unknown> }>) => events.filter((e) => e.eventType === 'reasoning_lane').map((e) => e.metadata);

  it('is "low" by default and "medium" when the person asks for thinking; both are recorded', async () => {
    script = () => ({ text: 'Paris.' });
    const plain = await turn('What is the capital of France?');
    expect(plain.calls.map((c) => c.reasoningEffort)).toEqual(['low']);
    expect(lane(plain.events)).toEqual([expect.objectContaining({ lane: 'fast', reason: 'default', engine: 'fakeswap', reasoningEffort: 'low' })]);
    const asked = await turn('Think it through step by step: what is the capital of France?');
    expect(new Set(asked.calls.map((c) => c.reasoningEffort))).toEqual(new Set(['medium']));
    expect(lane(asked.events)).toEqual([expect.objectContaining({ lane: 'deep', reason: 'asked', reasoningEffort: 'medium' })]);
  }, 60_000);

  it('the turn after an unfinished one thinks once, and only once in a row', async () => {
    // Every reply is a tool call in markup: each turn ends unfinished (nothing ran).
    script = () => ({ text: MARKUP_CALL });
    const first = await turn();
    expect(first.events.some((e) => e.eventType === 'turn_unfinished')).toBe(true);
    expect(new Set(first.calls.map((c) => c.reasoningEffort))).toEqual(new Set(['low']));
    const second = await turn('Please try that again.', first.convId);
    expect(lane(second.events)).toEqual([expect.objectContaining({ lane: 'deep', reason: 'after_unfinished_turn' })]);
    expect(new Set(second.calls.map((c) => c.reasoningEffort))).toEqual(new Set(['medium']));
    expect(second.events.some((e) => e.eventType === 'turn_unfinished')).toBe(true);
    const third = await turn('Please try that again.', first.convId);
    expect(lane(third.events)).toEqual([expect.objectContaining({ lane: 'fast', reason: 'default' })]);
    expect(new Set(third.calls.map((c) => c.reasoningEffort))).toEqual(new Set(['low']));
    for (const t of [first, second, third]) expect(t.calls.every((c) => c.reasoningEffort !== 'high')).toBe(true);
  }, 90_000);
});
