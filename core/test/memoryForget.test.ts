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
import { expireApproval, listPendingApprovals, resolveApproval } from '../domain/approvals';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createMemoryCapabilityAdapter } from '../runtime/memoryCapability';
import { rememberMemory } from '../domain/memory';
import { buildPiMemoryBridge, type PiMemoryBridge } from '../runtime/piMemoryBridge';
import { forgetRequest, resolveForgetTarget } from '../runtime/memoryForget';
import { classifyRequestKind } from '../runtime/makeIntent';
import { startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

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

describe('"Forget my ..." is done, asked about or said not to be done', () => {
  let db: CoreDatabase;
  let dir: string;
  let decide: 'rejected' | 'expired' | 'approved' | null;
  let approver: NodeJS.Timeout;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-forget-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
    decide = null;
    // Stands in for the person at the card: declines it, or lets it lapse (the expiry the turn itself applies on timeout).
    approver = setInterval(() => {
      if (!decide) return;
      for (const a of listPendingApprovals(db)) {
        try {
          if (decide === 'expired') expireApproval(db, a.id, { actor: 'test', reason: 'no answer was recorded' });
          else resolveApproval(db, a.id, { hostVerified: true, resolution: decide === 'approved' ? 'approved' : 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' } as never);
        } catch { /* raced with the turn */ }
      }
    }, 100);
  });
  afterEach(() => { clearInterval(approver); try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string, memory?: (conversationId: string, attemptId: string) => PiMemoryBridge | undefined) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', ...(memory ? { memory: memory(conv.id, att.id) } : {}) } as never);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    const meta = (type: string) => events.filter((e) => e.eventType === type).map((e) => JSON.parse(e.metadata) as Record<string, any>);
    return { reply: String((result as { reply?: string }).reply ?? ''), meta };
  }

  const realMemory = (conversationId: string, attemptId: string) => {
    const registry = new GovernedCapabilityRegistry().register(createMemoryCapabilityAdapter({ db }));
    return buildPiMemoryBridge({ db, registry, correlationId: conversationId, clientId: 'desktop', cwd: dir, actor: 'test', actingAttemptId: attemptId } as never);
  };
  const memories = () => db.all<{ id: string }>("SELECT id, displayValue FROM memory_facts WHERE state = 'active' ORDER BY createdAt, id").map((f) => (f as unknown as { displayValue: string }).displayValue);


  const save = (conv: string, values: string[]) => values.forEach((value) => {
    const message = appendMessage(db, conv, { role: 'user', content: 'Remember: ' + value, actor: 'user' });
    rememberMemory(db, { value, memoryType: 'user', scopeType: 'user', scopeId: 'user_profile', subject: 'user_fact', predicate: 'preference_or_fact', sensitivity: 'internal', sourceConversationId: conv, sourceMessageId: message.id, consentApprovalId: null, actor: 'test' } as never);
  });
  const known = (...values: string[]) => save(createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'S' }).id, values);

  it('reads a plain request to forget one thing, in English and German, and nothing else', () => {
    for (const [ask, about] of [['Forget my shoe size.', 'my shoe size'], ['Please forget that I am allergic to nuts', 'that I am allergic to nuts'], ['Can you delete my old address from your memory?', 'my old address'], ['Vergiss bitte meine Schuhgröße.', 'meine Schuhgröße'], ['Vergiss, dass ich gern Tee trinke', 'dass ich gern Tee trinke'], ['Lösche meine alte Adresse aus deinem Gedächtnis', 'meine alte Adresse']]) { expect(forgetRequest(ask), ask).toBe(about); expect(classifyRequestKind(ask), ask).toBe('action'); }
    for (const ask of ["Don't forget my appointment", 'I forgot my password', 'Forget it', 'Forget everything', 'Forget my address but keep the city', 'Vergiss nicht, die Bank anzurufen', 'Forget my address and remember the new one: Main Street 4', 'Forget my preferences', 'Delete my notes.txt']) expect(forgetRequest(ask), ask).toBeNull();
  });

  it('finds the fact by its telling words, and only when one fits', () => {
    known('My shoe size is 43.', 'My sister Mira wears shoe size 38.', 'My carpet is green.');
    expect(resolveForgetTarget(db, { about: "Mira's shoe size" })).toMatchObject({ text: 'My sister Mira wears shoe size 38.' });
    expect(resolveForgetTarget(db, { about: 'my shoe size' })).toMatchObject({ candidates: [{}, {}] });
    expect(resolveForgetTarget(db, { about: 'my car' })).toEqual({ candidates: [] });
    expect(resolveForgetTarget(db, { about: 'my preferences' })).toEqual({ candidates: [] });
  });

  it('the model says it has forgotten and calls nothing: Core asks on the card and does it', async () => {
    known('My shoe size is 43.', 'I drink tea in the morning.'); decide = 'approved';
    script = () => ({ text: 'I have forgotten your shoe size.' });
    const t = await turn('Forget my shoe size.', realMemory);
    expect(memories()).toEqual(['I drink tea in the morning.']);
    expect(t.reply).toBe('I have forgotten this: "My shoe size is 43."');
    const card = db.get<{ summary: string }>("SELECT summary FROM approvals WHERE summary LIKE '%memory_forget%'");
    expect(card!.summary).toContain('My shoe size is 43.');
  });

  it('declined: the fact stays, and the reply says so', async () => {
    known('My shoe size is 43.'); decide = 'rejected';
    script = () => ({ text: 'Done, I have forgotten it.' });
    const t = await turn('Vergiss meine shoe size.', realMemory);
    expect(memories()).toEqual(['My shoe size is 43.']);
    expect(t.reply).toMatch(/did not forget it: the card was declined/);
    expect(t.reply).not.toMatch(/Done, I have forgotten/);
  });

  it('two fit: it asks which one and shows no card; none fits: it says there is nothing', async () => {
    known('My shoe size is 43.', 'My sister Mira wears shoe size 38.');
    script = () => ({ text: 'I have forgotten it.' });
    const two = await turn('Forget my shoe size', realMemory);
    expect(two.reply).toMatch(/Which one should I forget\?/); expect(two.reply).not.toMatch(/NOT DONE/);
    const none = await turn('Forget my blood type', realMemory);
    expect(none.reply).toMatch(/nothing saved about that/); expect(none.reply).not.toMatch(/NOT DONE|I have forgotten/);
    expect(memories()).toHaveLength(2); expect(listPendingApprovals(db)).toEqual([]);
  });

  it('a push to go on repeats the request, so the model does not take the push for the request', async () => {
    script = () => ({ text: 'You can do that in the Clock app.' });
    await turn('Remind me tomorrow at 9 to call the plumber', realMemory);
    expect(JSON.stringify(model.calls.at(-1))).toContain("in the user's words: \\\"Remind me tomorrow at 9 to call the plumber");
  });
});
