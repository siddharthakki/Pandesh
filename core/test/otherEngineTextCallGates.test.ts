/**
 * A tool call recovered from TEXT on an OpenAI-compatible local engine is an ordinary call: it meets the approval card
 * and Plan Only like a native one. Production path (real executor and engine) against a scripted OpenAI-compatible server.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { appendMessage, createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { setConversationPermissionMode } from '../domain/permissionModes';
import { InferenceCoordinator } from '../runtime/inference/inferenceCoordinator';
import { InferenceLabStatusReader } from '../runtime/inference/inferenceLabStatus';
import { setActiveInferenceCoordinator } from '../runtime/inference/activeCoordinator';
import { buildEngineAdapters, readEngineConfig } from '../runtime/inference/engineRegistry';
import { afterToolResult, createPiHarness, fakeCapability, type FakeCapability, type PiHarness, type ScriptedModelCall, type ScriptedReply } from './support/piHarness';
import { startScriptedOpenAI, type ScriptedOpenAI } from './support/scriptedOpenAI';

let engine: ScriptedOpenAI;
let script: (call: ScriptedModelCall, n: number) => ScriptedReply = () => ({ text: 'unset' });
let h: PiHarness | undefined;

beforeAll(async () => { engine = await startScriptedOpenAI(['qwen-3b'], (call) => script(call, engine.calls.length)); });
afterAll(async () => { setActiveInferenceCoordinator(undefined); await engine.close(); });
afterEach(async () => { setActiveInferenceCoordinator(undefined); await h?.close(); h = undefined; });

async function turn(options: { text: string; answer?: 'approve' | 'reject'; capability?: FakeCapability; planOnly?: boolean }) {
  h = await createPiHarness({ answer: options.answer ?? 'approve', ...(options.capability ? { capabilities: [options.capability] } : {}) });
  engine.calls.length = 0;
  const config = readEngineConfig({ env: { KARKEDIKHA_OLLAMA_URL: 'http://127.0.0.1:9', PANDESH_ENGINES: JSON.stringify([{ id: 'fakeswap', kind: 'openai', baseUrl: engine.url }]) } });
  setActiveInferenceCoordinator(new InferenceCoordinator({ db: h.db, status: new InferenceLabStatusReader({ run: async () => { throw new Error('no InferenceLab in tests'); } }), engines: buildEngineAdapters(config).engines, coreBusy: () => false, mode: 'off' }));
  const conv = createConversation(h.db, { mode: 'baat_kar', actor: 'user' });
  if (options.planOnly) setConversationPermissionMode(h.db, conv.id, 'plan', 'user', true);
  appendMessage(h.db, conv.id, { role: 'user', content: options.text, actor: 'user' });
  const { attempt } = submitRequest(h.db, {
    clientId: 'desktop', currentMessage: options.text, requestedMode: 'baat_kar', conversationId: conv.id, workspaceRoot: h.workspace,
    requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fakeswap#qwen-3b', toolPermissionPolicy: { profile: 'confirm-mutations' },
    capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}`,
  } as Parameters<typeof submitRequest>[1]);
  await h.executor.execute(attempt.id);
  const record = h.collect(attempt.id, conv.id);
  return { ...record, engineCalls: [...engine.calls], cards: record.approvals.map((a) => JSON.parse(String(h!.db.get<{ summary: string }>('SELECT summary FROM approvals WHERE id = ?', [a.id])!.summary)) as { toolName?: string; arguments?: unknown }) };
}

const SEND_AS_TEXT = '{"name": "fake_send", "arguments": {"value": "hello"}}';

describe('a text-recovered call on an OpenAI-compatible engine', () => {
  for (const answer of ['approve', 'reject'] as const) {
    it(`asks the person first; "${answer}" decides`, async () => {
      const cap = fakeCapability([{ name: 'fake_send', risk: 'consequential' }]);
      script = (call, n) => (n <= 1 ? { tool: { name: 'request_tools', args: { groups: ['documents'] } } } : afterToolResult(call) !== null && n > 2 ? { text: `Result: ${afterToolResult(call)}` } : { text: SEND_AS_TEXT });
      const t = await turn({ text: 'Send the note hello', answer, capability: cap });
      // The model used this engine, and the call came as text.
      expect(t.engineCalls.length).toBeGreaterThanOrEqual(3);
      expect(t.events.filter((e) => e.eventType === 'tool_call_repaired').map((e) => e.metadata)).toEqual([expect.objectContaining({ textCallsRecovered: 1 })]);
      expect(t.approvals.map((a) => `${a.toolName}:${a.resolution}`)).toEqual([`fake_send:${answer === 'approve' ? 'approved' : 'rejected'}`]);
      expect(t.cards[0]).toMatchObject({ toolName: 'fake_send', arguments: { value: 'hello' } });
      expect(cap.calls).toEqual(answer === 'approve' ? [{ tool: 'fake_send', args: { value: 'hello' } }] : []);
    }, 60_000);
  }

  it('is refused in Plan Only: nothing is written', async () => {
    script = (call) => (afterToolResult(call) !== null ? { text: `Result: ${afterToolResult(call)}` } : { text: '{"name": "write_file", "arguments": {"filePath": "notes.txt", "content": "hello"}}' });
    const t = await turn({ text: 'Create the file notes.txt with the text hello in the project folder', planOnly: true });
    const recovered = t.events.filter((e) => e.eventType === 'tool_call_repaired');
    expect(recovered.length).toBeGreaterThanOrEqual(1);
    for (const e of recovered) expect(e.metadata).toMatchObject({ textCallsRecovered: 1 });
    // Every time the call came, the answer was the Plan Only refusal.
    const results = t.engineCalls.map((c) => afterToolResult(c as ScriptedModelCall)).filter((r): r is string => r !== null);
    expect(results.length).toBe(recovered.length);
    for (const r of results) expect(r).toMatch(/NOT DONE \(Plan Only mode\): write_file/);
    expect(h!.workspaceFiles()).toEqual([]);
    expect(t.approvals).toHaveLength(0);
  }, 60_000);
});
