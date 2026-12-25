/**
 * Build 326 (computer-use evaluation 2026-12-15): a model on another engine runs with the context that engine really gives
 * it. Strata gives Qwen4 65,536 tokens, but Pi capped every answer at the 32,768 Pandesh configures for Ollama, minus the
 * prompt; three computer-use tasks stopped at a ~29k prompt with 1-457 tokens left and were reported as "thinking".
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
import { clearModelAwarenessCache } from '../runtime/modelAwareness';
import { clearEffectiveContextFailuresForTests } from '../runtime/inference/effectiveContext';
import { startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

let engine: ScriptedOpenAI;
let previousUrl: string | undefined;
let piEngine: typeof import('../runtime/piAgentEngine');
let db: CoreDatabase;
let dir: string;

beforeAll(async () => {
  engine = await startScriptedOpenAI(['roomy', 'tight', 'huge'], (call) => (call.model === 'tight'
    ? { thoughtOnly: 'I' }
    : { text: 'Here is the summary.' }), { nCtx: { roomy: 65_536, tight: 8_192, huge: 131_072 } });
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
  clearModelAwarenessCache();
  clearEffectiveContextFailuresForTests();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-engine-window-'));
  db = openDatabase(path.join(dir, 'core.db'));
  runMigrations(db);
  engine.calls.length = 0;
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
  ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: message.slice(0, 200) });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  const result = await new piEngine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model, provider: 'ollama' } as never);
  const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
  return { reply: String((result as { reply?: string }).reply ?? ''), events };
}

// About 20k tokens of text: with a 32,768 window and Pandesh's own prompt there is almost no room left to answer.
const LONG = `Summarize this log in one line.\n${Array.from({ length: 1_800 }, (_, i) => `line ${i}: window opened, button clicked, value read`).join('\n')}`;

describe('Build 326: the engine\'s real context window', () => {
  it('a long prompt on a 65,536-token engine has all that is left for its answer', async () => {
    const { reply } = await turn('fakeswap#roomy', LONG);
    expect(reply).toContain('Here is the summary.');
    expect(engine.calls.length).toBeGreaterThan(0);
    expect(engine.calls[0].maxTokens).toBeGreaterThan(28_000); expect(engine.calls[0].maxTokens).toBeLessThan(45_000);
  }, 60_000);

  it('a window of 131,072 gives a whole big page room in one answer', async () => {
    await turn('fakeswap#huge', LONG);
    expect(engine.calls[0].maxTokens).toBeGreaterThan(90_000); expect(engine.calls[0].maxTokens).toBeLessThan(111_072);
  }, 60_000);

  it('a full window is reported as a full window, not as thinking, and is not retried with a bigger budget', async () => {
    const { reply, events } = await turn('fakeswap#tight', LONG);
    expect(engine.calls).toHaveLength(0); // 20k tokens do not fit in 8,192: the call is never sent to be cut by the engine
    expect(reply).toContain("context window");
    expect(reply).not.toMatch(/thinking/i);
    expect(events.some((e) => e.eventType === 'context_window_full')).toBe(true);
    expect(events.some((e) => e.eventType === 'reasoning_budget_retry')).toBe(false);
  }, 60_000);
});
