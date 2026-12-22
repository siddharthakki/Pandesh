/**
 * Build 331: a tool call the model WROTE AS TEXT (JSON object or <tool_call> markup) is never the user's answer on an
 * OpenAI-compatible engine. One re-prompt asks for a real call; a second text call ends the turn honestly.
 *
 * Since the transport recovers a reply that is nothing but a JSON call (openAiTextCallRecovery, as the Ollama transport
 * does), the re-prompt is what remains for <tool_call> markup; the JSON cases below now run without a correction.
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
import { deriveResultStatus } from '../domain/resultStatus';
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
const NATIVE = { tool: { name: 'calculate', args: { expression: '2+3' } } } as ScriptedReply;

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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-inline-331-'));
  db = openDatabase(path.join(dir, 'core.db'));
  runMigrations(db);
  engine.calls.length = 0;
  const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
  const { engines } = buildEngineAdapters(config);
  setActiveInferenceCoordinator(new InferenceCoordinator({ db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines, coreBusy: () => false, mode: 'off' }));
});
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

async function turn(message = 'What is 2+3? Use the calculator.') {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: message });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  const result = await new piEngine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fakeswap#qwen-3b', provider: 'ollama' } as never);
  const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
  const runs = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND toolName = 'calculate' AND status = 'succeeded'", [att.id])!.n;
  return { att, reply: String((result as { reply?: string }).reply ?? ''), events, runs };
}

describe('Build 331: a tool call written as text on an OpenAI-compatible engine', () => {
  it('a JSON object is run by the transport: no correction, the call runs once', async () => {
    script = (call) => (afterToolResult(call) !== null ? { text: 'The answer is 5.' } : { text: JSON_CALL });
    const { reply, events, runs } = await turn();
    expect(reply).toMatch(/5/);
    expect(reply).not.toMatch(/"name"|<tool_call>/);
    expect(runs).toBe(1);
    expect(engine.calls).toHaveLength(2);
    expect(events.some((e) => e.eventType === 'inline_tool_call_corrected')).toBe(false);
    expect(events.some((e) => e.eventType === 'turn_unfinished')).toBe(false);
  }, 60_000);

  for (const [label, written] of [['<tool_call> markup', MARKUP_CALL]] as const) {
    it(`${label} gets one correction, then the native call runs once`, async () => {
      script = (call, n) => (afterToolResult(call) !== null ? { text: 'The answer is 5.' } : n <= 1 ? { text: written } : NATIVE);
      const { reply, events, runs } = await turn();
      expect(reply).toMatch(/5/);
      expect(reply).not.toMatch(/"name"|<tool_call>/);
      expect(runs).toBe(1);
      expect(events.filter((e) => e.eventType === 'inline_tool_call_corrected')).toHaveLength(1);
      expect(events.some((e) => e.eventType === 'turn_unfinished')).toBe(false);
      const corrections = engine.calls.filter((c) => JSON.stringify(c.messages).includes('wrote a tool call as text'));
      expect(corrections.length).toBeGreaterThanOrEqual(1);
    }, 60_000);
  }

  it('a text call to an offered tool with a missing required argument is told what is missing, then the call runs once', async () => {
    let told = '';
    script = (call, n) => {
      const result = afterToolResult(call);
      if (result !== null && /Validation failed/.test(result)) { told = result; return NATIVE; }
      return result !== null ? { text: 'The answer is 5.' } : n <= 1 ? { text: '{"name": "calculate", "arguments": {}}' } : NATIVE;
    };
    const { reply, events, runs } = await turn();
    expect(told).toMatch(/Validation failed for tool "calculate"[\s\S]*expression/);
    expect(reply).toMatch(/5/);
    expect(reply).not.toMatch(/"name"/);
    expect(runs).toBe(1);
    expect(events.some((e) => e.eventType === 'inline_tool_call_corrected')).toBe(false);
    expect(events.some((e) => e.eventType === 'turn_unfinished')).toBe(false);
  }, 60_000);

  it('two text tool calls in a row end the turn honestly: no tool runs, no raw call shown, not a success', async () => {
    script = () => ({ text: MARKUP_CALL });
    const { att, reply, events, runs } = await turn();
    expect(engine.calls).toHaveLength(2);
    expect(runs).toBe(0);
    expect(reply).not.toMatch(/"name"|<tool_call>/);
    expect(reply).toContain('NOT run');
    const unfinished = events.filter((e) => e.eventType === 'turn_unfinished');
    expect(unfinished).toHaveLength(1);
    expect(JSON.parse(unfinished[0].metadata)).toMatchObject({ reason: 'tool_call_as_text' });
    expect(events.filter((e) => e.eventType === 'inline_tool_call_corrected')).toHaveLength(1);
    const status = deriveResultStatus(db, att.id);
    expect(status.status).toBe('partial');
    expect(status.reason).toMatch(/tool call as text/);
  }, 60_000);

  it('a prose answer with a JSON example for an unknown tool, or a data code block, is left alone', async () => {
    for (const text of [
      'Here is the shape: {"name": "no_such_tool", "arguments": {"x": 1}} and that is all.',
      'Your settings:\n```json\n{"theme": "dark", "size": 12}\n```\nAnything else?',
      '{"name": "no_such_tool", "arguments": {"x": 1}}',
    ]) {
      engine.calls.length = 0;
      script = () => ({ text });
      const { reply, events } = await turn('Show me an example of a JSON tool call.');
      expect(engine.calls).toHaveLength(1);
      expect(events.some((e) => e.eventType === 'inline_tool_call_corrected')).toBe(false);
      expect(reply).toContain(text.slice(0, 20));
    }
  }, 60_000);

  it('markup after real prose is removed from the shown reply', async () => {
    script = () => ({ text: `The sum is 5.\n\n${MARKUP_CALL}` });
    const { reply, events } = await turn();
    expect(engine.calls).toHaveLength(1);
    expect(reply).toContain('The sum is 5.');
    expect(reply).not.toMatch(/<tool_call>|"name"/);
    expect(events.some((e) => e.eventType === 'inline_tool_call_corrected')).toBe(false);
  }, 60_000);

  it('a model that keeps writing the call as text is asked once, not again: 2 model calls, nothing runs', async () => {
    let served = 0;
    script = () => { served += 1; return { text: served % 2 ? MARKUP_CALL : `${MARKUP_CALL}\n` }; };
    const { reply, runs } = await turn();
    expect(engine.calls).toHaveLength(2);
    expect(served).toBe(2);
    expect(runs).toBe(0);
    expect(reply).not.toMatch(/"name"|<tool_call>/);
  }, 60_000);
});

describe('toolCallWrittenAsText', () => {
  const tools = [{ name: 'calculate', description: '', parameters: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'] } }];
  it('matches only a complete call to an offered tool, or markup with nothing else', async () => {
    const f = (await import('../runtime/piAgentEngine')).toolCallWrittenAsText;
    expect(f(JSON_CALL, tools, false)).toBe(true);
    expect(f('```json\n' + JSON_CALL + '\n```', tools, false)).toBe(true);
    expect(f(JSON_CALL, tools, true)).toBe(false);
    expect(f(JSON_CALL + ' then I will explain', tools, false)).toBe(false);
    expect(f('{"name": "other", "arguments": {}}', tools, false)).toBe(false);
    expect(f('{"theme": "dark"}', tools, false)).toBe(false);
    expect(f(MARKUP_CALL, tools, true)).toBe(true);
    expect(f('Result: 5 ' + MARKUP_CALL, tools, false)).toBe(false);
    expect(f(JSON_CALL, [], false)).toBe(false);
  });
  it('an offered tool with invalid arguments counts; unknown tools, plain data and cut-off replies do not', async () => {
    const f = (await import('../runtime/piAgentEngine')).toolCallWrittenAsText;
    const bad = '{"name": "calculate", "arguments": {}}';
    expect(f(bad, tools, false)).toBe(true);
    expect(f(bad, tools, true)).toBe(false);
    expect(f('{"name": "no_such_tool", "arguments": {}}', tools, false)).toBe(false);
    expect(f('{"name": "Alice", "age": 3}', tools, false)).toBe(false);
  });
});
