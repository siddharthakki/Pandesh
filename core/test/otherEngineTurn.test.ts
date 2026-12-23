/**
 * Build 249 acceptance (1): a whole turn with a tool runs on a local engine other than Ollama, configured by entry only,
 * over its OpenAI-compatible API; the engine gets its own model id, the attempt records model x engine, and Ollama is
 * never contacted. A pick on an engine that is not configured is refused before anything runs.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
import { clearModelAwarenessCache, pandeshModelRefs } from '../runtime/modelAwareness';
import { afterToolResult } from './support/scriptedOllama';
import { startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

let engine: ScriptedOpenAI;
let previousUrl: string | undefined;
let piEngine: typeof import('../runtime/piAgentEngine');
let db: CoreDatabase;
let dir: string;

beforeAll(async () => {
  engine = await startScriptedOpenAI(['qwen-3b', 'small-ctx', 'stale-objective', 'thinker'], (call) => (call.model === 'small-ctx'
    ? { httpError: { status: 400, message: 'request (5015 tokens) exceeds the available context size (4096 tokens), try increasing it' } }
    // Scratch 2026-12-02: in a reused chat, the model wrote the PREVIOUS turn's objective into the task record.
    // Build 250 (LocalAI live 2026-12-02): every token went to reasoning even with thinking off; finish_reason length.
    : call.model === 'thinker'
    ? { thoughtOnly: 'Let me think about the request carefully. First I should consider' }
    : call.model === 'stale-objective'
    ? (afterToolResult(call) !== null ? { text: 'Node.js 26 is the current release.' } : { tool: { name: 'update_task_outcome', args: { objective: 'Build a 3D page with walking cats', status: 'in_progress' } } })
    : afterToolResult(call) !== null
    ? { text: 'The answer is 5.' }
    : { tool: { name: 'calculate', args: { expression: '2+3' } } }));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = 'http://127.0.0.1:9'; // nothing listens: any Ollama call would fail the turn
  piEngine = await import('../runtime/piAgentEngine');
});
afterAll(async () => {
  setActiveInferenceCoordinator(undefined);
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await engine.close();
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-engine-turn-'));
  db = openDatabase(path.join(dir, 'core.db'));
  runMigrations(db);
  engine.calls.length = 0;
  // The engine is added by configuration only (PANDESH_ENGINES), exactly as a person would.
  const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
  const { engines } = buildEngineAdapters(config);
  setActiveInferenceCoordinator(new InferenceCoordinator({ db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines, coreBusy: () => false, mode: 'off' }));
});
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

async function turn(model: string, message: string) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: message });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  const result = await new piEngine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model, provider: 'ollama' } as never);
  const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
  return { att, reply: String((result as { reply?: string }).reply ?? ''), events };
}

describe('a turn on a configured OpenAI-compatible engine', () => {
  it('Build 250: a local reasoning model that only thinks gets one retry with a larger budget, then a reply that says why', async () => {
    const { reply, events } = await turn('fakeswap#thinker', 'What is the capital of France?');
    // One normal call plus exactly one retry with the larger budget: never the identical call again and again.
    expect(engine.calls.length).toBe(2);
    expect(reply).toContain(piEngine.thoughtOutOfBudgetLocalReply('fakeswap'));
    expect(reply).not.toMatch(/a local model in the model menu/);
    const retry = events.filter((e) => e.eventType === 'reasoning_budget_retry');
    expect(retry).toHaveLength(1);
    expect(JSON.parse(retry[0].metadata)).toMatchObject({ provider: 'fakeswap', model: 'fakeswap#thinker' });
    const exhausted = events.filter((e) => e.eventType === 'reasoning_budget_exhausted');
    expect(exhausted).toHaveLength(1);
    expect(JSON.parse(exhausted[0].metadata)).toMatchObject({ provider: 'fakeswap', finishReason: 'length' });
    expect(events.some((e) => e.eventType === 'completion_gate_round')).toBe(false);
  });

  it('runs with a tool, sends the engine its own model id, and records model x engine', async () => {
    const { att, reply, events } = await turn('fakeswap#qwen-3b', 'What is 2+3? Use the calculator.');
    expect(reply).toMatch(/5/);
    expect(engine.calls.length).toBeGreaterThanOrEqual(2);
    expect(engine.calls.every((c) => c.model === 'qwen-3b')).toBe(true);
    expect(engine.calls[0].tools).toContain('calculate');
    // Build 250: the model is told from Core which model and engine it runs on (production: it could not name itself).
    const firstUser = JSON.stringify(engine.calls[0].messages.find((m) => m.role === 'user')?.content ?? '');
    expect(firstUser).toContain('MODEL IN USE (Core, exact): \\"qwen-3b\\" via the local engine fakeswap on this PC');
    const runs = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND toolName = 'calculate' AND status = 'succeeded'", [att.id])!.n;
    expect(runs).toBe(1);
    const calls = events.filter((e) => e.eventType === 'model_call').map((e) => JSON.parse(e.metadata) as { engine?: string; model?: string });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.engine === 'fakeswap' && c.model === 'fakeswap#qwen-3b')).toBe(true);
    const loaded = events.find((e) => e.eventType === 'model_loading_finished');
    expect(JSON.parse(loaded!.metadata)).toMatchObject({ engine: 'fakeswap', ok: true });
  }, 60_000);

  it('Build 326: every engine model call prints a stage=model_call line to the Core log (counts and timings only)', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
    try {
      await turn('fakeswap#qwen-3b', 'What is 2+3? Use the calculator.');
    } finally { spy.mockRestore(); }
    const modelCalls = lines.filter((l) => l.includes('stage=model_call'));
    expect(modelCalls.length).toBeGreaterThanOrEqual(2);
    for (const l of modelCalls) {
      expect(l).toMatch(/attemptId=\S+ stage=model_call model=fakeswap#qwen-3b engine=fakeswap promptTokens=\d+ outputTokens=\d+ totalMs=\d+ textChars=\d+ reasoningChars=\d+ toolCalls=\d+ maxTokens=\S+ finishReason=\S+ status=ok httpStatus=200/);
      expect(l).not.toContain(engine.url);
      expect(l).not.toMatch(/2\+3|calculator/);
    }
  }, 60_000);

  // Build 326: ownership is "Pandesh loaded it", and a load through another engine leaves one log line.
  const withResident = (resident: () => Promise<Array<{ model: string }> | undefined>) => {
    const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
    const { engines } = buildEngineAdapters(config);
    const wrapped = Object.create(engines.fakeswap) as { resident: typeof resident };
    wrapped.resident = resident;
    setActiveInferenceCoordinator(new InferenceCoordinator({ db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines: { ...engines, fakeswap: wrapped as never }, coreBusy: () => false, mode: 'off' }));
  };
  const logged = async (model: string) => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
    try { await turn(model, 'What is 2+3? Use the calculator.'); } finally { spy.mockRestore(); }
    return lines.filter((l) => l.includes('stage=model_residency'));
  };

  it('Build 326: a model absent before Pandesh loaded it becomes Pandesh\'s own, and the load leaves one log line', async () => {
    clearModelAwarenessCache();
    withResident(async () => []);
    const residency = await logged('fakeswap#qwen-3b');
    expect(residency).toHaveLength(1);
    expect(residency[0]).toMatch(/^\[karkedikha-core \S+\] attemptId=\S+ stage=model_residency engine=fakeswap model=fakeswap#qwen-3b ok=true durationMs=\d+ outcome=ok$/);
    expect(residency[0]).not.toContain(engine.url);
    expect(pandeshModelRefs()).toContain('fakeswap#qwen-3b');
  }, 60_000);

  it('Build 326: a model already resident before the load, or one whose residency cannot be read, is never recorded as Pandesh\'s', async () => {
    clearModelAwarenessCache();
    withResident(async () => [{ model: 'qwen-3b' }]);
    expect(await logged('fakeswap#qwen-3b')).toHaveLength(1); // the log line is written either way
    expect(pandeshModelRefs()).toEqual([]);
    withResident(async () => undefined);
    await logged('fakeswap#qwen-3b');
    expect(pandeshModelRefs()).toEqual([]);
    clearModelAwarenessCache();
  }, 60_000);

  it('an engine refusal is reported as that engine\'s, with its own reason and the fix (scratch 2026-12-02: 4096-token llama.cpp)', async () => {
    const { reply } = await turn('fakeswap#small-ctx', 'What is 2+3?');
    expect(reply).toMatch(/local engine fakeswap refused the model call/);
    expect(reply).toMatch(/exceeds the available context size \(4096 tokens\)/);
    expect(reply).toMatch(/4096-token context window, and this turn needed \d+ tokens; start it with at least \d+ \(for llama\.cpp: -c \d+\)/);
    expect(reply).not.toMatch(/cloud/i);
  }, 60_000);

  it('the task record keeps the request of THIS turn as its objective, whatever objective the model writes', async () => {
    const { att } = await turn('fakeswap#stale-objective', 'What is the latest Node.js version?');
    const row = db.get<{ objective: string }>('SELECT objective FROM task_outcomes WHERE attemptId = ?', [att.id]);
    expect(row?.objective).toBe('What is the latest Node.js version?');
    expect(row?.objective).not.toMatch(/cats/);
    // The model's update really ran (so the objective was not just left unwritten).
    const ran = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND toolName = 'update_task_outcome' AND status = 'succeeded'", [att.id])!.n;
    expect(ran).toBe(1);
  }, 60_000);

  it('refuses a model on an engine that is not configured, before anything runs', async () => {
    const { reply, events } = await turn('nowhere#qwen-3b', 'What is 2+3?');
    expect(reply).toMatch(/not configured on this PC/);
    expect(reply).toMatch(/no other model was substituted/);
    expect(engine.calls.length).toBe(0);
    expect(events.some((e) => e.eventType === 'model_call')).toBe(false);
  }, 60_000);

  it('refuses a model the engine does not have, with the engine\'s answer, and runs nothing', async () => {
    const { reply, events } = await turn('fakeswap#missing-7b', 'What is 2+3?');
    expect(reply).toMatch(/missing-7b/);
    expect(reply).toMatch(/not available on fakeswap/);
    expect(events.find((e) => e.eventType === 'model_choice_refused')).toBeDefined();
    expect(engine.calls.length).toBe(0);
  }, 60_000);
});

// Slice 332 (item B): llama-swap's /running is the truth for "already loaded"; a ready model needs no 1-token warm-up call.
describe('llama-swap residency at the start of a turn', () => {
  const useGateway = () => {
    const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'swapgw', kind: 'llama-swap', baseUrl: engine.url }]) } });
    const { engines } = buildEngineAdapters(config);
    setActiveInferenceCoordinator(new InferenceCoordinator({ db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines, coreBusy: () => false, mode: 'off' }));
  };
  const ask = async () => {
    useGateway();
    engine.probes = 0;
    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
    try { const r = await turn('swapgw#qwen-3b', 'What is 2+3? Use the calculator.'); return { ...r, lines }; } finally { spy.mockRestore(); engine.running = undefined; }
  };

  it('a model listed as ready costs zero warm-up completions; the turn\'s own calls still happen', async () => {
    engine.running = () => ({ status: 200, list: [{ model: 'qwen-3b', state: 'ready' }] });
    const { reply, lines } = await ask();
    expect(engine.probes).toBe(0);
    expect(engine.calls.length).toBeGreaterThanOrEqual(2);
    expect(reply).toMatch(/5/);
    const line = lines.filter((l) => l.includes('stage=model_residency'));
    expect(line).toHaveLength(1);
    expect(line[0]).toMatch(/ ok=true .*outcome=ok resident=running$/);
  }, 60_000);

  // After the one warm-up the gateway reports the model ready, as the real one does.
  const afterWarmUp = (before: () => { status: number; list?: Array<{ model: string; state: string }> }) => () => (engine.probes > 0 ? { status: 200, list: [{ model: 'qwen-3b', state: 'ready' }] } : before());

  it('a model not listed, a /running error, or a state other than ready each pay one warm-up, as before', async () => {
    for (const before of [() => ({ status: 200, list: [] }), () => ({ status: 500 }), () => ({ status: 200, list: [{ model: 'qwen-3b', state: 'loading' }] }), () => ({ status: 200, list: [{ model: 'other', state: 'ready' }] })]) {
      engine.running = afterWarmUp(before);
      const { reply, lines } = await ask();
      expect(engine.probes).toBe(1);
      expect(reply).toMatch(/5/);
      expect(lines.filter((l) => l.includes('stage=model_residency'))[0]).not.toContain('resident=running');
    }
  }, 120_000);
});
