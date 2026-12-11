/**
 * Taught routine, W1 (owner decision 2026-12-11): when the person teaches a routine, Core proposes the procedural-memory
 * card itself (the model never has to call memory_remember). Nothing is stored until the person approves the card; a
 * declined card stores nothing and the reply says so; the approved routine survives a restart and a later request that
 * triggers it is told the steps.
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
import { listPendingApprovals, resolveApproval } from '../domain/approvals';
import { setMemoryLearningPolicy } from '../domain/memoryLearning';
import { extractTaughtRoutine, taughtRoutinesFact } from '../domain/taughtRoutines';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createMemoryCapabilityAdapter } from '../runtime/memoryCapability';
import { buildPiMemoryBridge } from '../runtime/piMemoryBridge';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

const TEACH = 'Here is a routine I want you to learn. When I say "weekly report for X": read C:\\w\\data\\X.csv (columns date,value), then write C:\\w\\reports\\X-weekly.md with exactly four lines: "# Weekly report: X", "Total: <sum of value>", "Average: <average to 2 decimals>", "Max: <largest value>". Do it now for X = north.';

describe('extractTaughtRoutine', () => {
  it('takes the quoted trigger and the steps, and drops the "do it now" tail', () => {
    const r = extractTaughtRoutine(TEACH)!;
    expect(r.trigger).toBe('weekly report for X');
    expect(r.steps).toMatch(/^read C:\\w\\data\\X\.csv/);
    expect(r.steps).toMatch(/Max: <largest value>"\.?$/);
    expect(r.steps).not.toMatch(/Do it now/i);
    expect(r.steps).not.toMatch(/routine I want you to learn/i);
  });
  it('does not treat ordinary instructions as a routine', () => {
    expect(extractTaughtRoutine('When I say "stop", stop talking and wait for me to continue the next thing.')).toBeNull();
    expect(extractTaughtRoutine('If I say "weekly report for north" in the meeting, please write it all down for later today.')).toBeNull(); // no teaching word
    expect(extractTaughtRoutine('Learn this: when I say "ok go", fine.')).toBeNull(); // no real steps
    expect(extractTaughtRoutine('Please read the file C:\\a.csv and write a summary of it to C:\\b.md.')).toBeNull(); // no trigger
  });
});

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

describe('routine card proposed by Core', () => {
  let db: CoreDatabase; let dir: string; let decide: 'approved' | 'rejected' | null; let approver: NodeJS.Timeout; let cards = 0;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-rc-'));
    db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); model.calls.length = 0; decide = 'approved'; cards = 0;
    approver = setInterval(() => {
      for (const a of listPendingApprovals(db)) {
        cards++;
        if (!decide) continue;
        try { resolveApproval(db, a.id, { hostVerified: true, resolution: decide, attemptId: a.attemptId, gate: a.kind, expectedAttemptRevision: a.expectedAttemptRevision, expectedAttemptStatus: a.expectedAttemptStatus, requestedActionDigest: a.requestedActionDigest, frozenContextHash: a.frozenContextHash, expectedRevision: a.revision, actor: 'test-operator' }); } catch {}
      }
    }, 100);
    script = () => ({ text: 'Done for north.' });
  });
  afterEach(() => { clearInterval(approver); try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  async function turn(message: string) {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const registry = new GovernedCapabilityRegistry().register(createMemoryCapabilityAdapter({ db }));
    const memory = buildPiMemoryBridge({ db, registry, correlationId: conv.id, clientId: 'desktop', cwd: dir, actor: 'test', actingAttemptId: att.id } as never);
    const result = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', memory } as never);
    return String((result as { reply?: string }).reply ?? '');
  }
  const routines = () => db.all<{ subject: string; displayValue: string }>("SELECT subject, displayValue FROM memory_facts WHERE state = 'active' AND memoryType = 'procedural'");

  it('stores the routine only after the card is approved, and a later request that triggers it is told the steps', async () => {
    const reply = await turn(TEACH);
    expect(cards).toBeGreaterThan(0);
    expect(reply).toMatch(/I saved the routine "weekly report for X"/);
    expect(routines()).toHaveLength(1);
    expect(routines()[0].subject.toLowerCase()).toBe('weekly report for x');
    expect(taughtRoutinesFact(db, 'weekly report for south')).toMatch(/read C:\\w\\data\\X\.csv/);
  });

  it('survives a restart: the routine is still there after the database is reopened', async () => {
    await turn(TEACH);
    db.close();
    db = openDatabase(path.join(dir, 'core.db')); runMigrations(db);
    expect(taughtRoutinesFact(db, 'weekly report for south')).toMatch(/Total: <sum of value>/);
  });

  it('a declined card stores nothing and the reply says it was not saved', async () => {
    decide = 'rejected';
    const reply = await turn(TEACH);
    expect(routines()).toHaveLength(0);
    expect(reply).toMatch(/I did not save the routine "weekly report for X"/);
    expect(reply).not.toMatch(/I saved the routine/);
  });

  it('shows a card even when automatic learning is on', async () => {
    setMemoryLearningPolicy(db, true, null);
    decide = null; // nobody answers: the card must be there, so nothing is stored yet
    const pending = turn(TEACH);
    await new Promise((r) => setTimeout(r, 1500));
    expect(cards).toBeGreaterThan(0);
    expect(routines()).toHaveLength(0);
    decide = 'rejected';
    await pending;
    expect(routines()).toHaveLength(0);
  }, 20_000);

  it('an ordinary instruction opens no card', async () => {
    const reply = await turn('When I say "stop", stop talking and wait for me to continue the next thing.');
    expect(cards).toBe(0);
    expect(reply).not.toMatch(/routine/i);
    expect(routines()).toHaveLength(0);
  });

  it('does not open a second card when the model already stored the routine itself', async () => {
    script = (call) => afterToolResult(call)
      ? { text: 'Stored.' }
      : { tool: { name: 'memory_remember', args: { memoryType: 'procedural', scopeType: 'user', subject: 'weekly report for X', predicate: 'routine', value: 'read X.csv and write X-weekly.md with total, average and max' } } };
    await turn(TEACH);
    expect(routines()).toHaveLength(1);
    expect(routines()[0].displayValue).toMatch(/read X\.csv/);
  });
});
