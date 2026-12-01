/**
 * Build 240 close-out (owner decision 2026-12-01): "Note: …" is a note, "Remember: …" / "Remember that …" is persistent
 * memory. And when Pandesh's own memory write is blocked (the Allow card declined or unanswered), the person reads a plain
 * sentence, never the instruction meant for the model ("Do not claim it was remembered; offer to try again.").
 * Whole Pi turns against a scripted local model; nothing touches the network or a real profile.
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
import { expireApproval, listPendingApprovals, resolveApproval } from '../domain/approvals';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createMemoryCapabilityAdapter } from '../runtime/memoryCapability';
import { buildPiMemoryBridge, type PiMemoryBridge } from '../runtime/piMemoryBridge';
import { MEMORY_NOT_SAVED } from '../runtime/userFacingToolText';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let model: ScriptedOllama;
let previousUrl: string | undefined;
let Engine: typeof import('../runtime/piAgentEngine').PiAgentEngine;
let script: (call: ScriptedModelCall) => ScriptedReply = () => ({ text: '' });

const MODEL_DIRECTIVE = /Do not claim|do not retry|offer to (?:try|ask) again|Tell the user/i;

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

describe('Build 240: "Note:" vs "Remember", and blocked-memory wording', () => {
  let db: CoreDatabase;
  let dir: string;
  let decide: 'rejected' | 'expired' | null;
  let approver: NodeJS.Timeout;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-b240-'));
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
          else resolveApproval(db, a.id, { hostVerified: true, resolution: 'rejected', attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' } as never);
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
  const notes = () => db.all<{ body: string }>('SELECT body FROM everyday_notes WHERE deletedAt IS NULL');
  const memories = () => db.all<{ id: string }>("SELECT id FROM memory_facts WHERE state = 'active'");

  it('"Note: …" with no tool call from the model is saved as a note by Core, never as memory and never behind an Allow card', async () => {
    const dispatched: string[] = [];
    const recording = (conversationId: string, attemptId: string): PiMemoryBridge => ({
      definitions: realMemory(conversationId, attemptId)!.definitions,
      dispatch: async (name: string) => { dispatched.push(name); return { outcome: 'denied', reason: 'test bridge' } as never; },
    });
    script = () => ({ text: 'Got it.' });
    const t = await turn('Note: the rice supplier delivers on Wednesdays', recording);
    expect(dispatched).toEqual([]);
    expect(listPendingApprovals(db)).toEqual([]);
    expect(notes().map((n) => n.body)).toEqual(['the rice supplier delivers on Wednesdays']);
    expect(t.meta('memory_fallback_invoked').map((m) => m.type)).toEqual(['note']);
    expect(t.reply).toMatch(/Saved a note: "the rice supplier delivers on Wednesdays"/);
    expect(t.reply).not.toMatch(/NOT DONE/);
  });

  it('"Remember that …" still goes to memory (an Allow card); declined, the reply says so in plain words', async () => {
    decide = 'rejected';
    script = () => ({ text: 'Okay.' });
    const t = await turn("Remember that I don't like coffee.", realMemory);
    expect(t.meta('memory_fallback_invoked').map((m) => m.type)).toEqual(['remember']);
    expect(memories()).toEqual([]);
    expect(notes()).toEqual([]);
    expect(t.reply.startsWith('**NOT DONE**')).toBe(true);
    expect(t.reply).toContain(MEMORY_NOT_SAVED.declined);
    expect(t.reply).not.toMatch(MODEL_DIRECTIVE);
    expect(t.reply).not.toMatch(/NOTHING was written/);
  });

  it('"Remember: …" with the card unanswered: the reply tells the person what to do, not the model', async () => {
    decide = 'expired';
    script = () => ({ text: 'Okay.' });
    const t = await turn("Remember: I don't like coffee.", realMemory);
    expect(t.meta('memory_fallback_invoked').map((m) => m.type)).toEqual(['remember']);
    expect(memories()).toEqual([]);
    expect(t.reply.startsWith('**NOT DONE**')).toBe(true);
    expect(t.reply).toContain(MEMORY_NOT_SAVED.unanswered);
    expect(t.reply).not.toMatch(MODEL_DIRECTIVE);
  });

  it('the model copies the tool instruction into its reply: the instruction is removed, the rest stays', async () => {
    decide = 'rejected';
    script = (call) => afterToolResult(call)
      ? { text: 'You declined the memory card, so nothing was saved. Do not claim it was remembered and do not retry it unless they ask again.' }
      : { tool: { name: 'memory_remember', args: { value: "I don't like coffee", subject: 'drinks', predicate: 'dislikes' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn("Hi Pandesh. Remember that I don't like coffee.", realMemory);
    expect(memories()).toEqual([]);
    expect(t.reply).toMatch(/You declined the memory card, so nothing was saved\./);
    expect(t.reply).not.toMatch(MODEL_DIRECTIVE);
    expect(t.meta('model_directives_removed')).toHaveLength(1);
  });

  // Reviewer, Build 240: the same rules hold when the MODEL calls the tool, not only on Core's fallback path.
  const recordingMemory = (dispatched: string[]) => (conversationId: string, attemptId: string): PiMemoryBridge => ({
    definitions: realMemory(conversationId, attemptId)!.definitions,
    dispatch: async (name: string) => { dispatched.push(name); return { outcome: 'denied', reason: 'test bridge' } as never; },
  });

  it('model-made create_note with a secret is refused by the tool itself: nothing is saved', async () => {
    script = (call) => afterToolResult(call)
      ? { text: 'I could not save that.' }
      : { tool: { name: 'create_note', args: { title: 'Wifi', body: 'wifi password: hunter2-garden' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn('Note: wifi password: hunter2-garden. It is for the guest network.'); // gitleaks:allow (test fixture, not a secret)
    expect(notes()).toEqual([]);
    expect(t.meta('memory_secret_refused').map((m) => m.tool)).toEqual(['create_note']);
    expect(t.reply).not.toMatch(MODEL_DIRECTIVE);
  });

  it('Core\'s own note fallback refuses the same secret with the same check', async () => {
    script = () => ({ text: 'Okay.' });
    const t = await turn('Note: my api key: sk-abcdefghijklmnop');
    expect(notes()).toEqual([]);
    expect(t.meta('memory_secret_refused')).toHaveLength(1);
    expect(t.reply).toMatch(/looks like a secret/);
    expect(t.meta('announced_step_continued')).toEqual([]); // the refusal is a decline, not advice to be continued
    expect(t.reply).not.toMatch(/the reply only describes it/);
  });

  it('model-made memory_remember with a secret is refused before the memory bridge is reached', async () => {
    const dispatched: string[] = [];
    script = (call) => afterToolResult(call)
      ? { text: 'I did not store it.' }
      : { tool: { name: 'memory_remember', args: { value: 'my OpenRouter key is sk-abcdefghijklmnop', subject: 'keys', predicate: 'is' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn('Hi Pandesh. Remember my OpenRouter key sk-abcdefghijklmnop', recordingMemory(dispatched));
    expect(dispatched).toEqual([]);
    expect(memories()).toEqual([]);
    expect(t.meta('memory_secret_refused').map((m) => m.tool)).toEqual(['memory_remember']);
  });

  it('explicit "Note:" and the model calls memory_remember: no memory write; Core writes the note', async () => {
    const dispatched: string[] = [];
    script = (call) => afterToolResult(call)
      ? { text: 'Okay.' }
      : { tool: { name: 'memory_remember', args: { value: 'the rice supplier delivers on Wednesdays', subject: 'supplier', predicate: 'delivers' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn('Note: the rice supplier delivers on Wednesdays. Order before noon.', recordingMemory(dispatched));
    expect(dispatched).toEqual([]);
    expect(memories()).toEqual([]);
    expect(t.meta('note_request_memory_write_refused')).toHaveLength(1);
    expect(notes().map((n) => n.body)).toEqual(['the rice supplier delivers on Wednesdays. Order before noon.']);
    expect(t.reply).toMatch(/Saved a note: "the rice supplier delivers on Wednesdays\. Order before noon"/);
    expect(t.reply).not.toMatch(MODEL_DIRECTIVE);
    expect(t.reply).not.toMatch(/NOT DONE|Correction:/);
    expect(t.meta('note_request_memory_write_redirected')).toHaveLength(1);
    expect(t.meta('final_verification_recorded').pop()).toMatchObject({ passed: true });
  });

  it('explicit "Note:", memory_remember refused, then the model writes the note itself: exactly one note', async () => {
    const dispatched: string[] = [];
    script = (call) => {
      const after = afterToolResult(call);
      if (after && /asks for a note, not memory/.test(after)) return { tool: { name: 'create_note', args: { title: 'Supplier', body: 'the rice supplier delivers on Wednesdays' } } };
      if (after) return { text: 'Saved as a note.' };
      return { tool: { name: 'memory_remember', args: { value: 'the rice supplier delivers on Wednesdays', subject: 'supplier', predicate: 'delivers' } } };
    };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn('Note: the rice supplier delivers on Wednesdays. Order before noon.', recordingMemory(dispatched));
    expect(dispatched).toEqual([]);
    expect(notes()).toHaveLength(1);
    expect(t.meta('memory_fallback_invoked')).toEqual([]);
    expect(t.reply).not.toMatch(/NOT DONE|Correction:/);
    expect(t.meta('final_verification_recorded').pop()).toMatchObject({ passed: true });
  });

  it('explicit "Remember …" and the model only writes a note: the memory need stays uncovered, never verified', async () => {
    script = (call) => afterToolResult(call)
      ? { text: 'Saved.' }
      : { tool: { name: 'create_note', args: { title: 'Dentist', body: 'my dentist is Dr Rao' } } };
    // P1 2026-12-01: a clear one-sentence save skips the model (deterministic path); this test covers the model-made
    // path, so the request is phrased so that it still goes to the model.
    const t = await turn('Hi Pandesh. Remember that my dentist is Dr Rao.', realMemory);
    expect(notes()).toHaveLength(1);
    expect(memories()).toEqual([]);
    const outcome = t.meta('final_verification_recorded').pop()!;
    expect(outcome.state).not.toBe('verified');
    expect(outcome.passed).toBe(false);
    expect(String(outcome.stateReason)).toMatch(/nothing was saved to memory/);
  });

  // P1 2026-12-01: a clear explicit save takes Core's deterministic path before any model call. In production every
  // explicit memory request since 2026-11-29 waited for a full model call (~30 s) whose reply Core then replaced.
  it('"Note: …" is saved with zero model calls, read back and verified', async () => {
    script = () => ({ text: 'Noted!' });
    const t = await turn('Note: order more printer toner');
    expect(model.calls).toHaveLength(0);
    expect(t.meta('deterministic_save_path').map((m) => m.kind)).toEqual(['note']);
    // Scratch smoke 2026-12-01: the model load (18.3 s) ran before the save; a clear save now never loads the model.
    expect(t.meta('model_load_deferred')).toHaveLength(1);
    expect(t.meta('model_loading_started')).toHaveLength(0);
    expect(notes().map((n) => n.body)).toEqual(['order more printer toner']);
    expect(t.reply).toMatch(/Saved a note: "order more printer toner"/);
    expect(t.meta('final_verification_recorded').pop()).toMatchObject({ passed: true });
  });

  it('"Remember that …" shows the memory card with zero model calls (declined here, so nothing is stored)', async () => {
    decide = 'rejected';
    script = () => ({ text: 'Noted!' });
    const t = await turn('Remember that my preferred seat on long flights is the aisle.', realMemory);
    expect(model.calls).toHaveLength(0);
    expect(t.meta('deterministic_save_path').map((m) => m.kind)).toEqual(['memory']);
    expect(t.meta('memory_fallback_invoked').map((m) => m.type)).toEqual(['remember']);
    expect(memories()).toEqual([]);
    expect(t.reply).toContain(MEMORY_NOT_SAVED.declined);
  });

  it('a secret on the deterministic path is refused by the same check, with zero model calls', async () => {
    const t = await turn('Note: my api key: sk-abcdefghijklmnop');
    expect(model.calls).toHaveLength(0);
    expect(notes()).toEqual([]);
    expect(t.reply).toMatch(/looks like a secret/);
  });

  it('a clear save whose tool is not offered loads the model (lease and residency) before the model call', async () => {
    script = () => ({ text: 'Okay.' });
    const t = await turn('Remember that my preferred seat on long flights is the aisle.'); // no memory bridge in this run
    expect(t.meta('deterministic_save_path')).toEqual([]);
    expect(t.meta('model_load_deferred')).toHaveLength(1);
    expect(t.meta('model_loading_started')).toHaveLength(1);
    expect(model.calls.length).toBeGreaterThan(0);
  });

  // Build 246 (live 2026-12-01): "remember <word> as password for devfactory and jenkins" was saved as a plain note.
  it('a password stated in words is refused for memory and notes; nothing is stored', async () => {
    decide = 'rejected';
    script = (call) => afterToolResult(call) ? { text: 'Okay.' } : { tool: { name: 'create_note', args: { title: 'devfactory and jenkins', body: 'hunter2-garden' } } };
    for (const message of [
      'remember hunter2-garden as password for devfactory and jenkins', // gitleaks:allow (test fixture, not a secret)
      'Note: my password for jenkins is hunter2-garden', // gitleaks:allow (test fixture, not a secret)
      'Merke dir hunter2-garden als Passwort für Jenkins', // gitleaks:allow (test fixture, not a secret)
    ]) {
      const t = await turn(message, realMemory);
      expect(notes(), message).toEqual([]);
      expect(memories(), message).toEqual([]);
      expect(t.meta('memory_secret_refused').length, message).toBeGreaterThan(0);
    }
  });

  it('a harmless mention of a password is still saved (negative control)', async () => {
    script = () => ({ text: 'Okay.' });
    const t = await turn('Note: change my password for jenkins on Friday');
    expect(t.meta('memory_secret_refused')).toEqual([]);
    expect(notes().map((n) => n.body)).toEqual(['change my password for jenkins on Friday']);
  });

  it('ambiguous or compound requests still go to the model', async () => {
    decide = 'rejected';
    script = () => ({ text: 'Okay.' });
    for (const message of ['Note that the rice supplier delivers on Wednesdays', 'Remember that I need to book the flights to Pune', 'Remember it for later', 'Note: call the plumber. Then email the landlord.']) {
      model.calls.length = 0;
      const t = await turn(message, realMemory);
      expect(t.meta('deterministic_save_path'), message).toEqual([]);
      expect(model.calls.length, message).toBeGreaterThan(0);
    }
  });
});

describe('looksLikeSecret: passwords stated in words (Build 246)', () => {
  it('refuses "remember X as password", "my password is X", "the password for Y is X" (English and German)', async () => {
    const { looksLikeSecret } = await import('../runtime/piAgentEngine');
    for (const text of [
      'remember hunter2 as password for devfactory and jenkins', 'Save 4821 as my PIN', 'store abc123 as the password for the wifi',
      'my password for devfactory is hunter2', 'My jenkins password is s3cret!', 'the password for jenkins is hunter2',
      'merke dir hunter2 als Passwort für Jenkins', 'mein Passwort für Jenkins ist hunter2', 'das Kennwort für das WLAN ist abc123',
    ]) expect(looksLikeSecret(text), text).toBe(true); // gitleaks:allow (test fixtures, not secrets)
  });
  it('allows harmless mentions', async () => {
    const { looksLikeSecret } = await import('../runtime/piAgentEngine');
    for (const text of [
      'where do I keep my passwords?', 'remind me to change my password', 'remember to change my password tomorrow',
      'my password is too weak, how do I make a better one?', 'my password for jenkins is in 1Password',
      'How do I reset the password for jenkins?', 'the password for jenkins is stored in the vault', 'Remember that my favourite colour is green',
    ]) expect(looksLikeSecret(text), text).toBe(false);
  });
});

describe('clearSaveRequest', () => {
  it('only a clear one-sentence explicit save is deterministic', async () => {
    const { clearSaveRequest } = await import('../runtime/piAgentEngine');
    expect(clearSaveRequest('Note: order more printer toner')).toBe('note');
    expect(clearSaveRequest('Remember that my preferred seat on long flights is the aisle.')).toBe('memory');
    expect(clearSaveRequest('Keep in mind that I am vegetarian')).toBe('memory');
    expect(clearSaveRequest('Note that the supplier delivers on Wednesdays')).toBeNull();
    expect(clearSaveRequest('Do you remember my seat preference?')).toBeNull();
    expect(clearSaveRequest('Remember to call mum at 6')).toBeNull();
    expect(clearSaveRequest('Remember that I need to send the invoice to Bob')).toBeNull();
    expect(clearSaveRequest('Learn what I tell you without asking each time')).toBeNull();
    expect(clearSaveRequest('Remember that my dentist is Dr Rao. He moved to Main Street.')).toBeNull();
  });

  it('"Jot down: …" and "Add to my notes: …" with text after the colon are deterministic notes; vaguer forms are not', async () => {
    const { clearSaveRequest, extractMemoryFact } = await import('../runtime/piAgentEngine');
    expect(clearSaveRequest('Jot down: call the plumber about the boiler')).toBe('note');
    expect(clearSaveRequest('Add to my notes: printer toner is HP 305')).toBe('note');
    expect(clearSaveRequest('Pandesh, jot down: renew the car insurance in March')).toBe('note');
    expect(extractMemoryFact('Jot down: call the plumber about the boiler')).toBe('call the plumber about the boiler');
    expect(extractMemoryFact('Add to my notes: printer toner is HP 305')).toBe('printer toner is HP 305');
    // No colon, nothing after it, a pronoun, a question or a reminder: the model decides.
    expect(clearSaveRequest('Jot down the plumber number')).toBeNull();
    expect(clearSaveRequest('Jot down:')).toBeNull();
    expect(clearSaveRequest('Add to my notes: this')).toBeNull();
    expect(clearSaveRequest('Jot down: what time is it?')).toBeNull();
    expect(clearSaveRequest('Jot down: remind me to call Bob at 5')).toBeNull();
  });
});
