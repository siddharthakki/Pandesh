/**
 * Build 248, end to end (reviewer, 2026-12-02: "demonstrate that a looping agent actually stops"). A scripted local model
 * that calls a tool forever, in a whole Pi turn: the turn stops at the ceiling, no model call or tool runs after that,
 * the reply says honestly that the task is not done, and the task outcome is partial. Production 2026-12-01: one turn ran
 * 221 model calls and 218 tool calls.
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
import { ensureTaskOutcome, getTaskOutcome } from '../domain/taskOutcomes';
import { openCoreDatabase } from '../db/openCore';
import { submitRequest } from '../domain/submission';
import { setConversationPermissionMode, setFolderAuto } from '../domain/permissionModes';
import { startScriptedOllama, type ScriptedOllama } from './support/scriptedOllama';

let model: ScriptedOllama;
let parallel = 1;
/** Each call asks a new sum, so the loop reaches the ceiling; an identical repeated call is stopped earlier by another guard. */
let distinct = true;
let n = 0;
/** Slice 332: a test may script its own replies for a whole turn. */
let scripted: (() => { text: string } | { tool: { name: string; args: Record<string, unknown> } }) | null = null;
let previousUrl: string | undefined;
let engine: typeof import('../runtime/piAgentEngine');

beforeAll(async () => {
  // Never stops on its own: every model call asks for one more calculation.
  // Never stops on its own: every model call asks for more calculations (several at once when `parallel` is set).
  model = await startScriptedOllama(() => scripted ? scripted() : (parallel > 1
    ? { tools: Array.from({ length: parallel }, (_, i) => ({ name: 'calculate', args: { expression: `${i}+${++n}` } })) }
    : { tool: { name: 'calculate', args: { expression: distinct ? `${++n}+1` : '1+1' } } }));
  previousUrl = process.env.KARKEDIKHA_OLLAMA_URL;
  process.env.KARKEDIKHA_OLLAMA_URL = model.url;
  engine = await import('../runtime/piAgentEngine');
});
afterAll(async () => {
  if (previousUrl === undefined) delete process.env.KARKEDIKHA_OLLAMA_URL; else process.env.KARKEDIKHA_OLLAMA_URL = previousUrl;
  await model.close();
});

describe('a looping agent stops at the step ceiling', () => {
  let db: CoreDatabase;
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-ceiling-'));
    db = openDatabase(path.join(dir, 'core.db'));
    runMigrations(db);
    model.calls.length = 0;
    parallel = 1;
    distinct = true;
  });
  afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  it('stops, runs nothing after the ceiling, says it is not done, and records a partial outcome', async () => {
    const message = 'Add one and one, again and again, until you are completely sure.';
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: message });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);

    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    const ceiling = events.filter((e) => e.eventType === 'step_ceiling_reached').map((e) => JSON.parse(e.metadata) as { modelCalls: number; toolCalls: number });
    expect(ceiling).toHaveLength(1);

    // Nothing ran after the ceiling: exactly the budget of model calls, on every path (loop, reprompts, recovery).
    expect(model.calls.length).toBe(engine.PI_MAX_MODEL_CALLS_PER_TURN);
    expect(ceiling[0].modelCalls).toBe(engine.PI_MAX_MODEL_CALLS_PER_TURN);
    const toolRuns = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND toolName = 'calculate'", [att.id])!.n;
    expect(toolRuns).toBeLessThanOrEqual(Math.max(ceiling[0].toolCalls, ceiling[0].modelCalls) + 1);
    expect(events.some((e) => e.eventType === 'reprompt_skipped_step_ceiling') || !events.some((e) => e.eventType === 'evidence_retry_requested')).toBe(true);

    const reply = String((result as { reply?: string }).reply ?? '');
    expect(reply).toMatch(/NOT done/);
    expect(reply).toMatch(/calculate ×\d+/);
    expect(getTaskOutcome(db, att.id)?.status).toBe('partial');
    // One turn, one turn_unfinished: the ceiling write and the general reason chain must not both record it.
    expect(events.filter((e) => e.eventType === 'turn_unfinished')).toHaveLength(1);
  }, 60_000);

  it('the same call with the same result again and again is stopped before the ceiling (round 2, 2026-12-13)', async () => {
    distinct = false;
    const message = 'Add one and one, again and again, until you are completely sure.';
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: message });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);
    const events = db.all<{ eventType: string }>('SELECT eventType FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    expect(events.some((e) => e.eventType === 'repeated_same_result_refused')).toBe(true);
    const toolRuns = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND toolName = 'calculate' AND status = 'succeeded'", [att.id])!.n;
    expect(toolRuns).toBe(3);
    expect(model.calls.length).toBeLessThan(engine.PI_MAX_MODEL_CALLS_PER_TURN);
  }, 60_000);

  it('reserves the tool budget before execution: parallel calls never pass the tool limit', async () => {
    parallel = 7;
    const message = 'Add many numbers at once, again and again.';
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
    const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
    ensureTaskOutcome(db, { attemptId: att.id, conversationId: conv.id, requestId: req.id, objective: message });
    const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
    const result = await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model' } as never);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [att.id]);
    const ceiling = events.filter((e) => e.eventType === 'step_ceiling_reached').map((e) => JSON.parse(e.metadata) as { modelCalls: number; toolCalls: number });
    expect(ceiling).toHaveLength(1);
    expect(ceiling[0].toolCalls).toBe(engine.PI_MAX_TOOL_CALLS_PER_TURN);
    const toolRuns = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM tool_invocations WHERE attemptId = ? AND toolName = 'calculate' AND status = 'succeeded'", [att.id])!.n;
    expect(toolRuns).toBeGreaterThanOrEqual(engine.PI_MAX_TOOL_CALLS_PER_TURN - 7);
    expect(toolRuns).toBeLessThanOrEqual(engine.PI_MAX_TOOL_CALLS_PER_TURN);
    expect(model.calls.length).toBeLessThan(engine.PI_MAX_MODEL_CALLS_PER_TURN);
    expect(String((result as { reply?: string }).reply ?? '')).toMatch(/NOT done/);
    expect(getTaskOutcome(db, att.id)?.status).toBe('partial');
  }, 60_000);
});

// Slice 332 (item E): inside the person's Auto folder a turn may work longer; the loop guards are unchanged.
describe('step ceilings inside an Auto folder', () => {
  let db: CoreDatabase;
  let dir: string;
  let ws: string;
  let other: string;
  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-ceiling-auto-')));
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    ws = path.join(dir, 'work'); other = path.join(dir, 'other');
    fs.mkdirSync(ws); fs.mkdirSync(other); fs.mkdirSync(path.join(dir, 'users', 'home'), { recursive: true });
    model.calls.length = 0;
    n = 0;
  });
  afterEach(() => { scripted = null; try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const grant = (folder: string) => setFolderAuto(db, { folder, on: true, actor: 'desktop', hostVerified: true, home: path.join(dir, 'users', 'home') });
  const submit = (message: string, folder: string, mode?: 'plan', policy: Record<string, unknown> = { profile: 'p' }) => {
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
    appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
    if (mode) setConversationPermissionMode(db, conv.id, mode, 'desktop', true);
    const { attempt, request } = submitRequest(db, { clientId: 'desktop', currentMessage: message, requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: folder, requestedProvider: 'ollama', selectedModel: 'fake-model', toolPermissionPolicy: policy, capability: { hasWorkspace: true, gitCapable: false }, correlationId: `c-${Math.random()}` });
    return { conv, attempt, request };
  };
  const run = async (message: string, folder: string) => {
    const { conv, attempt, request } = submit(message, folder);
    ensureTaskOutcome(db, { attemptId: attempt.id, conversationId: conv.id, requestId: request.id, objective: message });
    const fence = acquireFence(db, attempt.id, { owner: 'test', actor: 'test' });
    const result = await new engine.PiAgentEngine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: attempt.id, requestId: request.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', workspaceRoot: folder } as never);
    const events = db.all<{ eventType: string; metadata: string }>('SELECT eventType, metadata FROM runtime_events WHERE entityId = ? ORDER BY sequence', [attempt.id]);
    return { attempt, events, reply: String((result as { reply?: string }).reply ?? '') };
  };

  it('stepCeilingsFor: 120/400 only when an active Auto grant frozen into the request covers the workspace', () => {
    const none = submit('hello one', ws).attempt.id;
    expect(engine.stepCeilingsFor(db, none, ws)).toEqual({ modelCalls: 60, toolCalls: 80 });
    grant(ws);
    // A grant made after the request was frozen never widens it.
    expect(engine.stepCeilingsFor(db, none, ws)).toEqual({ modelCalls: 60, toolCalls: 80 });
    const covered = submit('hello two', ws).attempt.id;
    expect(engine.stepCeilingsFor(db, covered, ws)).toEqual({ modelCalls: 120, toolCalls: 400 });
    expect(engine.stepCeilingsFor(db, covered, path.join(ws, 'sub'))).toEqual({ modelCalls: 120, toolCalls: 400 });
    expect(engine.stepCeilingsFor(db, covered, other)).toEqual({ modelCalls: 60, toolCalls: 80 });
    expect(engine.stepCeilingsFor(db, covered, null)).toEqual({ modelCalls: 60, toolCalls: 80 });
    expect(engine.stepCeilingsFor(db, 'att_unknown', ws)).toEqual({ modelCalls: 60, toolCalls: 80 });
    // Plan Only and a read-only workspace keep the ordinary limits.
    expect(engine.stepCeilingsFor(db, submit('hello three', ws, 'plan').attempt.id, ws)).toEqual({ modelCalls: 60, toolCalls: 80 });
    expect(engine.stepCeilingsFor(db, submit('hello four', ws, undefined, { profile: 'p', workspaceAccess: 'read' }).attempt.id, ws)).toEqual({ modelCalls: 60, toolCalls: 80 });
    // A grant on a different folder does not cover this workspace.
    setFolderAuto(db, { folder: ws, on: false, actor: 'desktop', hostVerified: true, home: path.join(dir, 'users', 'home') });
    grant(other);
    expect(engine.stepCeilingsFor(db, submit('hello five', ws).attempt.id, ws)).toEqual({ modelCalls: 60, toolCalls: 80 });
  });

  it('without a grant the same long turn still stops at 60 model calls', async () => {
    scripted = () => (model.calls.length < 70 ? { tool: { name: 'calculate', args: { expression: `${++n}+1` } } } : { text: 'Done.' });
    const { events, reply } = await run('Add one to many numbers, one at a time.', ws);
    expect(model.calls.length).toBe(engine.PI_MAX_MODEL_CALLS_PER_TURN);
    expect(events.some((e) => e.eventType === 'step_ceiling_reached')).toBe(true);
    expect(reply).toMatch(/NOT done/);
  }, 60_000);

  it('with an Auto grant on the workspace, 35 distinct calls finish normally', async () => {
    grant(ws);
    scripted = () => (model.calls.length < 35 ? { tool: { name: 'calculate', args: { expression: `${++n}+1` } } } : { text: 'Done.' });
    const { events, reply } = await run('Add one to many numbers, one at a time.', ws);
    expect(model.calls.length).toBe(35);
    expect(events.some((e) => e.eventType === 'step_ceiling_reached')).toBe(false);
    expect(reply).not.toMatch(/NOT done/);
  }, 60_000);

  it('with an Auto grant, the same call repeating is still stopped by the existing guard, far before 120', async () => {
    grant(ws);
    scripted = () => ({ tool: { name: 'calculate', args: { expression: '1+1' } } });
    const { events } = await run('Add one and one, again and again.', ws);
    expect(events.some((e) => e.eventType === 'step_ceiling_reached')).toBe(false);
    expect(events.some((e) => e.eventType === 'repeated_same_result_refused')).toBe(true);
    expect(model.calls.length).toBe(7); // 3 runs, then refused (repeated_same_result_refused) and the turn ends
  }, 60_000);
});
