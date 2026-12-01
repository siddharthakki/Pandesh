/**
 * Grounded self-assessment, whole Pi turns against a scripted local model (no network, no real profile): the evidence
 * reaches the model's context on a self-assessment question, and the reply's unbacked ability claims are withheld.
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
import { recordRuntimeEvent } from '../domain/runtimeEvents';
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

describe('self-assessment turns', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-selfassess-turn-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
    // One verified reminder on record this month.
    recordRuntimeEvent(db, { domain: 'execution_quality', entityId: 'att_seed', eventType: 'final_verification_recorded', actor: 'test', metadata: { state: 'verified', performed: ['create_reminder'], verified: ['create_reminder'], failed: [], refused: [] } });
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    const meta = (type: string) => events.filter((e) => e.eventType === type).map((e) => JSON.parse(e.metadata) as Record<string, any>);
    return { reply: String((result as { reply?: string }).reply ?? ''), meta };
  }

  const sentToModel = () => model.calls.map((c) => JSON.stringify(c.messages)).join('\n');

  it('"What can you do?": the model is given the evidence, and "I manage your GPU" is withheld', async () => {
    script = () => ({ text: '- I can set reminders for you.\n- I manage your GPU so your models run fast.' });
    const t = await turn('What can you do?');
    expect(sentToModel()).toContain('PANDESH CAPABILITY EVIDENCE');
    expect(sentToModel()).toMatch(/Reminders and notes: VERIFIED/);
    expect(sentToModel()).toMatch(/Managing the GPU[^"\\]*: NOT AVAILABLE/);
    expect(t.reply).toContain('I can set reminders for you.');
    expect(t.reply).not.toMatch(/I manage your GPU/);
    expect(t.reply).toMatch(/\[Not backed: Managing the GPU/);
    expect(t.meta('unbacked_capability_claims_withheld')).toHaveLength(1);
    expect(t.meta('self_assessment_evidence')[0].levels).toMatchObject({ reminders_notes: 'verified', gpu: 'not_available' });
  });

  it('an ordinary request gets neither the evidence nor the guard', async () => {
    script = () => ({ text: 'Paris is the capital of France.' });
    const t = await turn('What is the capital of France?');
    expect(sentToModel()).not.toContain('PANDESH CAPABILITY EVIDENCE');
    expect(t.meta('self_assessment_evidence')).toEqual([]);
  });
});
