/**
 * Live (Build 302 scratch): "Every day at 00:09, create notes/tick.txt containing exactly: tick" made the model call schedule_task TWICE with
 * identical arguments (two schedules, so the job ran twice a day) and also write the file at once (a request to do X at a time asks for a
 * schedule, not X now). Now an identical schedule is returned instead of created again, and a write to a file the new schedule names is
 * refused in the same turn unless the user also asked for it now.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { appendMessage, createConversation } from '../domain/conversations';
import { createRequest } from '../domain/requests';
import { createAttempt } from '../domain/attempts';
import { acquireFence } from '../domain/fence';
import { createScheduledTask, findDuplicateScheduledTask, listScheduledTasks, scheduleModelForAttempt } from '../domain/scheduledTasks';
import { afterToolResult, startScriptedOllama, type ScriptedModelCall, type ScriptedOllama, type ScriptedReply } from './support/scriptedOllama';

let dir: string;
let db: CoreDatabase;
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
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-once-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; model.calls.length = 0; });
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

describe('createScheduledTask duplicates (domain)', () => {
  it('finds an exact duplicate (case and whitespace insensitive) but not a different time or instruction', () => {
    const first = createScheduledTask(db, { title: 'Tick', instruction: 'Write "tick" into notes/tick.txt', dailyTime: '00:09', timezone: 'Europe/Berlin' });
    expect(findDuplicateScheduledTask(db, { instruction: '  write  "TICK" into notes/tick.txt ', dailyTime: '00:09' })?.id).toBe(first.id);
    expect(findDuplicateScheduledTask(db, { instruction: 'Write "tick" into notes/tick.txt', dailyTime: '00:10' })).toBeNull();
    expect(findDuplicateScheduledTask(db, { instruction: 'Write "tock" into notes/tick.txt', dailyTime: '00:09' })).toBeNull();
    expect(findDuplicateScheduledTask(db, { instruction: 'Write "tick" into notes/tick.txt', dailyTime: '00:09', recurrence: { kind: 'weekly', weekdays: [1] } })).toBeNull();
  });
});

// 2026-12-08: a schedule created by a retry on the 27B stayed pinned to it and pushed the chat model off the GPU when it ran.
describe('the model a new schedule stores (Build 304)', () => {
  const attemptFor = (requestedModel?: string) => {
    const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
    const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: 'm', requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `model_${Math.random()}`, ...(requestedModel ? { requestedProvider: 'ollama', requestedModel } : {}) });
    return createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' }).id;
  };
  it('is the model the request asked for, and none when the request named none (Auto, or a fallback run)', () => {
    expect(scheduleModelForAttempt(db, attemptFor('picked-by-owner:12b'))).toBe('picked-by-owner:12b');
    expect(scheduleModelForAttempt(db, attemptFor())).toBeNull();
    expect(scheduleModelForAttempt(db, 'att_missing')).toBeNull();
  });
});

let lastTurn: unknown = null;
async function turn(message: string, steps: Array<{ name: string; args: Record<string, unknown> }>, workspaceRoot?: string) {
  const conv = createConversation(db, { mode: 'baat_kar', actor: 'user', title: 'T' });
  appendMessage(db, conv.id, { role: 'user', content: message, actor: 'user' });
  const req = createRequest(db, { clientId: 'desktop', conversationId: conv.id, currentMessage: message, requestedMode: 'baat_kar', resolvedMode: 'baat_kar', routeReason: 'user_prompt', contextPolicy: { includeConversationHistory: true, includeProjectContext: false, includeRepositoryContext: false, includeGlobalStoryContext: false }, correlationId: `turn_${Math.random()}` });
  const att = createAttempt(db, { requestId: req.id, kind: 'baat_kar', actor: 'client:desktop' });
  const fence = acquireFence(db, att.id, { owner: 'test', actor: 'test' });
  let step = 0;
  script = (call) => {
    if (afterToolResult(call) !== null && step >= steps.length) return { text: 'done' };
    const next = steps[step]; step += 1;
    return next ? { tool: next } : { text: 'done' };
  };
  lastTurn = await new Engine().executeAssistantTurn({ db, broadcaster: new EventBroadcaster(), attemptId: att.id, requestId: req.id, conversationId: conv.id, prompt: message, currentMessage: message, fenceToken: fence.token, model: 'fake-model', ...(workspaceRoot ? { workspaceRoot } : {}) } as never);
  return model.calls.map((c) => afterToolResult(c)).filter((t): t is string => Boolean(t));
}

describe('a schedule request in one whole turn', () => {
  it('two identical schedule_task calls leave one schedule, and the file is not written now', async () => {
    const file = 'notes/sched-once-test-x.txt';
    const sched = { title: 'Daily X', instruction: `Write "x" into the file ${file}`, dailyTime: '08:00' };
    const results = await turn(`Every day at 08:00, create ${file} containing exactly: x`, [
      { name: 'schedule_task', args: sched },
      { name: 'schedule_task', args: { ...sched } },
      { name: 'write_file', args: { filePath: file, content: 'x' } },
    ]);
    expect(listScheduledTasks(db).filter((t) => !t.routine)).toHaveLength(1);
    // Build 304: the turn ran on 'fake-model' but the request named no model, so the schedule stores none.
    expect(listScheduledTasks(db).filter((t) => !t.routine)[0].model ?? null).toBeNull();
    expect(results.some((r) => /Already scheduled/.test(r))).toBe(true);
    expect(results.some((r) => /refused by Pandesh Core.*schedule/s.test(r))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), file))).toBe(false);
  });

  it('a reworded instruction ("a file named … in the notes folder") still stops the write now (live S59 wording)', async () => {
    const file = 'notes/sched-once-test-w.txt';
    const results = await turn(`Every day at 01:22, create ${file} containing exactly: w`, [
      { name: 'schedule_task', args: { title: 'Daily W', instruction: 'Create a file named sched-once-test-w.txt in the notes folder containing exactly the word "w"', dailyTime: '01:22' } },
      { name: 'write_file', args: { filePath: file, content: 'w' } },
    ]);
    expect(results.some((r) => /refused by Pandesh Core.*schedule/s.test(r))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), file))).toBe(false);
    // The schedule is the deliverable: with a workspace (so the deliverable check runs) the turn is not reported as partly done for
    // the file the schedule will create, and the model is not nudged to create it now (scratch S59, 2026-12-08).
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'sched-ws-'));
    try {
      const again = await turn(`Every day at 01:23, create notes/sched-once-test-v.txt containing exactly: v`, [
        { name: 'schedule_task', args: { title: 'Daily V', instruction: 'Create a file named sched-once-test-v.txt in the notes folder containing exactly the word \"v\"', dailyTime: '01:23' } },
      ], ws);
      expect(again.length).toBeGreaterThan(0);
      expect(String((lastTurn as { reply?: string } | null)?.reply ?? '')).not.toMatch(/PARTLY DONE|Partly done|still missing/i);
      expect(model.calls.some((c) => /Check by Pandesh: the request is not finished/.test(JSON.stringify(c)))).toBe(false);
      expect(fs.existsSync(path.join(ws, 'notes', 'sched-once-test-v.txt'))).toBe(false);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  });

  it('the same job reworded twice in one request is one schedule (live S59 wording)', async () => {
    const results = await turn('Every day at 02:02, create notes/tick-r.txt containing exactly: tick', [
      { name: 'schedule_task', args: { title: 'Daily tick note', instruction: 'Write the text "tick" into a file named "notes/tick-r.txt".', dailyTime: '02:02' } },
      { name: 'schedule_task', args: { title: 'Daily tick note', instruction: 'Create a file named "notes/tick-r.txt" containing exactly: tick', dailyTime: '02:02' } },
    ]);
    expect(listScheduledTasks(db).filter((t) => !t.routine && t.dailyTime === '02:02')).toHaveLength(1);
    expect(results.some((r) => /Already scheduled/.test(r))).toBe(true);
  });

  it('two different files at the same time in one request stay two schedules', async () => {
    await turn('Every day at 07:00 create notes/a.txt and notes/b.txt', [
      { name: 'schedule_task', args: { title: 'A', instruction: 'Create notes/a.txt containing a', dailyTime: '07:00' } },
      { name: 'schedule_task', args: { title: 'B', instruction: 'Create notes/b.txt containing b', dailyTime: '07:00' } },
    ]);
    expect(listScheduledTasks(db).filter((t) => !t.routine && t.dailyTime === '07:00')).toHaveLength(2);
  });

  it('the same file in a LATER request with other wording is a new schedule (only one request is merged)', () => {
    createScheduledTask(db, { title: 'Old', instruction: 'Write "x" into notes/later.txt', dailyTime: '06:00', timezone: 'Europe/Berlin' });
    const since = new Date(Date.now() + 1000).toISOString(); // a request that started after that schedule was made
    expect(findDuplicateScheduledTask(db, { instruction: 'Create a file named notes/later.txt with x', dailyTime: '06:00', createdSince: since })).toBeNull();
  });

  it('a different time is a second schedule', async () => {
    const base = { title: 'Daily X', instruction: 'Write "x" into the file notes/y.txt' };
    await turn('Every day at 08:00 and 09:00, create notes/y.txt', [
      { name: 'schedule_task', args: { ...base, dailyTime: '08:00' } },
      { name: 'schedule_task', args: { ...base, dailyTime: '09:00' } },
    ]);
    expect(listScheduledTasks(db).filter((t) => !t.routine)).toHaveLength(2);
  });

  it('"and also now" lets the write through the guard', async () => {
    const file = 'notes/sched-once-test-z.txt';
    const results = await turn(`Every day at 08:00 create ${file} containing z, and also now`, [
      { name: 'schedule_task', args: { title: 'Daily Z', instruction: `Write "z" into ${file}`, dailyTime: '08:00' } },
      { name: 'write_file', args: { filePath: file, content: 'z' } },
    ]);
    expect(results.some((r) => /refused by Pandesh Core.*on a schedule/s.test(r))).toBe(false);
  });
});
