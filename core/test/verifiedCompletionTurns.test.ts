/**
 * Verified completion, slice 1a (A1–A6): whole Pi turns against a scripted local model speaking Ollama's /api/chat.
 * Core reads back what a write really stored, asks once when the reply gives advice instead of doing a requested action,
 * and decides the outcome from that evidence, never from the model's wording. Nothing touches the network or a real profile.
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
import { createApproval } from '../domain/approvals';
import { permissionBlockOf } from '../runtime/escalation';
import { acquireFence } from '../domain/fence';
import { setMemoryLearningPolicy } from '../domain/memoryLearning';
import { resolveTimeExpression, hostTimeZone } from '../domain/timeResolution';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createMemoryCapabilityAdapter } from '../runtime/memoryCapability';
import { buildPiMemoryBridge, type PiMemoryBridge } from '../runtime/piMemoryBridge';
import { afterToolResult, lastUserText, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

const CONTINUE = /the request asks you to do something, and no tool has done it/;
const tz = hostTimeZone();
const tomorrow = () => (resolveTimeExpression('tomorrow', Date.now(), tz) as { date: string }).date;

beforeAll(async () => {
  model = await startScriptedOllama((call) => script(call));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  Engine = (await import('../runtime/piAgentEngine')).PiAgentEngine;
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});

describe('verified completion: whole turns', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-vc-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string, memory?: (conversationId: string, attemptId: string) => PiMemoryBridge | undefined, capabilities?: unknown) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', ...(memory ? { memory: memory(conv.id, att.id) } : {}), ...(capabilities ? { capabilities } : {}) } as never);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    const meta = (type: string) => events.filter((e) => e.eventType === type).map((e) => JSON.parse(e.metadata) as Record<string, any>);
    const outcome = meta('final_verification_recorded').pop() ?? {};
    return { reply: String((result as { reply?: string }).reply ?? ''), meta, outcome, attemptId: att.id };
  }

  const realMemory = (conversationId: string, attemptId: string) => {
    const registry = new GovernedCapabilityRegistry().register(createMemoryCapabilityAdapter({ db }));
    return buildPiMemoryBridge({ db, registry, correlationId: conversationId, clientId: 'desktop', cwd: dir, actor: 'test', actingAttemptId: attemptId } as never);
  };

  const ADVICE = 'Open the Clock app in Windows 11, go to Alarms, press + and add an alarm for 9:00 tomorrow named "Call the dentist".';

  it('A1: a reminder request answered with Clock-app steps, also after the one continuation, is NOT DONE (failed)', async () => {
    script = () => ({ text: ADVICE });
    const t = await turn('Could you remind me tomorrow at 09:00 to call the dentist?');
    const continued = t.meta('announced_step_continued');
    expect(continued.map((m) => m.reason)).toEqual(['advice_instead_of_action']);
    expect(model.calls.filter((c) => CONTINUE.test(lastUserText(c) + JSON.stringify(c.messages[c.messages.length - 1]?.content ?? ''))).length).toBe(1);
    expect(t.reply.startsWith('**NOT DONE**')).toBe(true);
    expect(t.outcome).toMatchObject({ state: 'failed', cause: 'advice_instead_of_action', passed: false });
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM everyday_reminders')?.n).toBe(0);
  });

  it('A2: the same request, carried out with create_reminder at 09:00 after the continuation, is verified by read-back', async () => {
    script = (call) => {
      if (afterToolResult(call)) return { text: 'Done: I set a reminder for tomorrow at 09:00 to call the dentist.' };
      const last = JSON.stringify(call.messages[call.messages.length - 1]?.content ?? '');
      if (CONTINUE.test(last)) return { tool: { name: 'create_reminder', args: { title: 'Call the dentist', date: tomorrow(), time: '09:00' } } };
      return { text: ADVICE };
    };
    const t = await turn('Could you remind me tomorrow at 09:00 to call the dentist?');
    expect(t.meta('announced_step_continued').map((m) => m.reason)).toEqual(['advice_instead_of_action']);
    expect(t.outcome).toMatchObject({ state: 'verified', passed: true });
    expect((t.outcome.checks as Array<{ name: string; ok: boolean }>).find((c) => c.name === 'time_as_requested')?.ok).toBe(true);
    expect(t.reply).not.toMatch(/NOT DONE/);
  });

  it('A3: "How do I set a reminder in Windows 11?" is answered in one model call', async () => {
    script = () => ({ text: ADVICE });
    const t = await turn('How do I set a reminder in Windows 11?');
    expect(model.calls.length).toBe(1);
    expect(t.meta('announced_step_continued')).toEqual([]);
    expect(t.outcome).toMatchObject({ state: 'answered', passed: true });
    expect(t.reply).not.toMatch(/NOT DONE/);
  });

  it('A4: a reminder stored at 10:00 when 09:00 was asked is NOT DONE, and the reminder still exists', async () => {
    script = (call) => afterToolResult(call)
      ? { text: 'Your reminder is set for tomorrow morning.' }
      : { tool: { name: 'create_reminder', args: { title: 'Call the dentist', date: tomorrow(), time: '10:00' } } };
    const t = await turn('Please remind me tomorrow at 09:00 to call the dentist.');
    expect(t.outcome).toMatchObject({ state: 'failed', cause: 'verification_failed', passed: false });
    expect(t.reply.startsWith('**NOT DONE**')).toBe(true);
    expect(t.reply).toMatch(/STORED, BUT NOT AS ASKED/);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM everyday_reminders')?.n).toBe(1);
    expect(t.meta('tool_read_back_mismatch')).toHaveLength(1);
  });

  it('A5: a memory bridge that reports mem_ghost with no stored row is failed, and the claim is withheld', async () => {
    setMemoryLearningPolicy(db, true, null);
    const ghost = (conversationId: string, attemptId: string): PiMemoryBridge => ({
      definitions: realMemory(conversationId, attemptId)!.definitions,
      dispatch: async () => ({ outcome: 'executed', toolInvocation: { id: 'tinv_ghost', status: 'succeeded', evidence: { output: JSON.stringify({ memoryId: 'mem_ghost' }) } } }) as never,
    });
    script = (call) => afterToolResult(call)
      ? { text: 'I have saved it to your memory: your dentist is Dr Rao.' }
      : { tool: { name: 'memory_remember', args: { value: 'my dentist is Dr Rao', subject: 'dentist', predicate: 'is' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn('Hi Pandesh. Remember that my dentist is Dr Rao.', ghost);
    expect(t.outcome).toMatchObject({ state: 'failed', cause: 'verification_failed', passed: false });
    expect(t.reply.startsWith('**NOT DONE**')).toBe(true);
    expect(t.reply).toMatch(/\[Not done/);
    expect(t.meta('tool_read_back_mismatch')).toHaveLength(1);
  });

  it('claim guard: the installed coffee case (memory card unanswered) is blocked and "I\'ve noted that you don\'t like coffee" is withheld', async () => {
    const unanswered = (conversationId: string, attemptId: string): PiMemoryBridge => ({
      definitions: realMemory(conversationId, attemptId)!.definitions,
      // What the installed Build 237 check returned: the approval was never answered, so nothing was written.
      dispatch: async () => ({ outcome: 'denied', reason: 'The user did not respond to the memory approval in time. NOTHING was written.' }) as never,
    });
    script = (call) => afterToolResult(call)
      ? { text: "I've noted that you don't like coffee. (I'll ask you to confirm this if you'd like me to store it permanently in my long-term memory)." }
      : { tool: { name: 'memory_remember', args: { value: "I don't like coffee", subject: 'beverages', predicate: 'dislikes coffee' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn("Hi Pandesh. Remember that I don't like coffee.", unanswered);
    expect(t.outcome).toMatchObject({ state: 'blocked', passed: false });
    expect(t.reply.startsWith('**NOT DONE**')).toBe(true);
    expect(t.reply).not.toMatch(/I've noted that you don't like coffee/);
    expect(t.reply).toMatch(/\[Not done: no memory change was performed/);
  });

  it('1b: "Note: the rice supplier delivers on Wednesdays" kept with create_note is read back and verified', async () => {
    script = (call) => afterToolResult(call)
      ? { text: 'Saved as a note.' }
      : { tool: { name: 'create_note', args: { title: 'Supplier', body: 'the rice supplier delivers on Wednesdays' } } };
    const t = await turn('Note: the rice supplier delivers on Wednesdays');
    expect(t.outcome).toMatchObject({ state: 'verified', passed: true });
    expect((t.outcome.checks as Array<{ tool: string; name: string; ok: boolean }>).filter((c) => c.tool === 'create_note').map((c) => `${c.name}:${c.ok}`)).toEqual(['row_exists:true', 'title_as_written:true', 'body_as_written:true', 'covers_request:true']);
  });

  it('A6: "Remember that my dentist is Dr Rao." with only a memory_recall gets Core\'s own write, read back: verified', async () => {
    setMemoryLearningPolicy(db, true, null);
    script = (call) => afterToolResult(call)
      ? { text: "Got it, I'll remember that." }
      : { tool: { name: 'memory_recall', args: { query: 'dentist' } } };
    const t = await turn('Remember that my dentist is Dr Rao.', realMemory);
    expect(t.meta('memory_fallback_invoked').map((m) => m.type)).toEqual(['remember']);
    const row = db.get<{ displayValue: string; state: string }>("SELECT displayValue, state FROM memory_facts WHERE state = 'active'");
    expect(row?.displayValue).toMatch(/dentist is Dr Rao/i);
    expect(t.outcome).toMatchObject({ state: 'verified', passed: true });
  });

  // Live 2026-12-22: the page was open and the answer right, but the turn counted as "nothing was built" and went to two more models.
  const browser = (status: 'succeeded' | 'failed') => ({
    brief: '',
    definitions: [{ name: 'browser_open_site', description: 'Open a web page', parameters: { type: 'object', properties: { url: { type: 'string' } } }, consequential: false, capabilityId: 'browser' }],
    dispatch: async () => ({ outcome: 'executed', attemptId: 'x', toolInvocation: { id: 't1', status, evidence: { output: status === 'succeeded' ? 'Bamboo - Wikipedia. Bamboos are a diverse group of mostly evergreen perennial flowering plants.' : 'The page did not load.' } } }),
  });
  const openThenSay = (text: string) => (call: ScriptedModelCall): ScriptedReply => afterToolResult(call) ? { text } : { tool: { name: 'browser_open_site', args: { url: 'https://en.wikipedia.org/wiki/Bamboo' } } };
  const OPEN = 'Open the Wikipedia page about bamboo in your browser and tell me its first sentence.';

  it('a page opened as asked is done: no NOT DONE, no second model', async () => {
    script = openThenSay('The first sentence is: Bamboos are a diverse group of mostly evergreen perennial flowering plants.');
    const t = await turn(OPEN, undefined, browser('succeeded'));
    expect(t.meta('turn_unfinished')).toEqual([]);
    expect(t.outcome).toMatchObject({ state: 'answered' });
    expect(t.reply).not.toMatch(/NOT DONE|nothing was built/i);
  });

  it('a page that did not open is still not done, and so is a request that wants more than the page', async () => {
    script = openThenSay('Bamboo is a plant.');
    const failed = await turn(OPEN, undefined, browser('failed'));
    expect(failed.outcome.state).not.toBe('answered');
    const more = await turn('Open the Wikipedia page about bamboo and save its first sentence to bamboo.txt.', undefined, browser('succeeded'));
    expect(more.outcome.state).not.toBe('answered');
    expect(more.meta('turn_unfinished')[0]).toMatchObject({ reason: 'nothing_built' });
  });

  // Live 2026-12-22: "Don't allow" on a page card was read as a weak model; a second model took over and asked for the same page again.
  it('a declined page card is the end of it: the refusal is on the turn, so no other model is tried', async () => {
    script = openThenSay('The page was not opened.');
    const bridge = { ...browser('succeeded'), dispatch: async () => {
      const own = createRequest(db, { clientId: 'desktop', currentMessage: 'capability record', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: {}, correlationId: 'capability' } as never);
      const record = createAttempt(db, { requestId: own.id, kind: 'baat_kar', actor: 'test' });
      return { outcome: 'approval_required', attemptId: record.id, approval: createApproval(db, { attemptId: record.id, kind: 'mutation', summary: { toolName: 'browser_open_site' }, actor: 'test', initialResolution: 'rejected', resolvedBy: 'user' }) };
    } };
    const t = await turn(OPEN, undefined, bridge);
    expect(t.meta('capability_card_not_approved')[0]).toMatchObject({ reason: 'declined' });
    expect(t.meta('announced_step_continued')).toEqual([]);
    expect(permissionBlockOf(db, t.attemptId)).toBe('you declined the approval');
    expect(t.outcome.state).not.toBe('answered');
  });
});
