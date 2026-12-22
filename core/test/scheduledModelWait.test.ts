/** A scheduled run that found no model tries again later: bounded, only when nothing ran, and never silently lost (2026-12-22). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { cancelScheduledTask, createScheduledTask } from '../domain/scheduledTasks';
import { waitingRuns } from '../domain/scheduledRuns';
import { listNotifications } from '../domain/notificationOutbox';
import { MODEL_WAIT_MS, modelWasUnavailable, startScheduledTaskLoop } from '../runtime/scheduler';

let dir: string; let db: CoreDatabase; let ran: string[]; let reason: string | null; let usesTool: boolean; let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-22T06:59:00Z')); vi.spyOn(console, 'log').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-schedwait-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; ran = []; reason = 'm timed out loading after 180 s: the local model server is busy or out of GPU memory'; usesTool = false;
});
afterEach(() => { stop?.(); vi.useRealTimers(); vi.restoreAllMocks(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const executor = { contextDefaults: () => ({ selectedModel: 'm', selectedProvider: 'ollama' }), activeCount: () => 0, execute: async (id: string) => {
  ran.push(id);
  if (usesTool) db.run("INSERT INTO tool_invocations (id, attemptId, toolName, argsSummary, status, startedAt) VALUES (?, ?, 'read_file', '{}', 'succeeded', ?)", [`t${ran.length}`, id, new Date().toISOString()]);
  db.run("UPDATE attempts SET status = ?, failureReason = ? WHERE id = ?", [reason ? 'failed' : 'completed', reason, id]);
} };
const told = () => listNotifications(db, 100).filter((n) => n.sourceId.startsWith('sched-run:'));
const start = () => { const t = createScheduledTask(db, { title: 'Daily briefing', instruction: 'Give me my morning briefing.', dailyTime: '07:00', timezone: 'UTC' }); stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 30_000, { cwd: dir }); return t; };
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('a scheduled run without a model', () => {
  it('knows the reasons Core writes, and no others', () => {
    for (const r of ['m timed out loading after 180 s: busy', 'Lost the connection to the local model server (Ollama) before a reply was generated: connect ECONNREFUSED 127.0.0.1:11434', 'x cannot run this turn: the local engine "llama-swap" is not answering', 'The local model (Ollama) stopped responding before a reply was generated: no output']) expect(modelWasUnavailable(r)).toBe(true);
    for (const r of [null, 'The model completed the turn without generating a reply', 'the requested work did not happen: x', 'Rate limit reached']) expect(modelWasUnavailable(r)).toBe(false);
  });
  it('is tried again after ten minutes and then succeeds, with nothing reported', async () => {
    start(); await pass(120_000); expect(ran).toHaveLength(1);
    reason = null; await pass(MODEL_WAIT_MS); expect(ran).toHaveLength(2); await pass(3 * MODEL_WAIT_MS); expect(ran).toHaveLength(2); expect(told()).toEqual([]);
  });
  it('gives up after two more tries, says so once, and hundreds of ticks later nothing more has happened', async () => {
    start(); await pass(120_000 + 2 * MODEL_WAIT_MS); expect(ran).toHaveLength(3); expect(told()).toHaveLength(1);
    await pass(10 * 60 * 60_000); expect(ran).toHaveLength(3); expect(told()).toHaveLength(1);
  });
  it('is not repeated when a tool had run, or for another reason', async () => {
    usesTool = true; start(); await pass(120_000 + 3 * MODEL_WAIT_MS); expect(ran).toHaveLength(1); expect(told()).toHaveLength(1);
  });
  it('is not repeated once the person cancelled the routine', async () => {
    const t = start(); await pass(120_000); cancelScheduledTask(db, t.id); await pass(3 * MODEL_WAIT_MS); expect(ran).toHaveLength(1);
  });
  it('stays on record when Pandesh closes while it waits: nothing runs, nothing is reported yet', async () => {
    start(); await pass(120_000); stop(); await pass(3 * MODEL_WAIT_MS); expect(ran).toHaveLength(1); expect(told()).toEqual([]);
    expect(waitingRuns(db)).toHaveLength(1);
  });
});
