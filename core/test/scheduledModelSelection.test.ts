/**
 * Build 326 (audit 2026-12-16, defect 3): a scheduled task that names no model runs on the model the person has selected
 * now (Core's selection service), not on the value fixed when Core started. A task with its own model keeps it; a cloud
 * ref is never taken from the selection; with nothing selected the old fallback stays.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { EventBroadcaster } from '../ws/broadcaster';
import { createScheduledTask } from '../domain/scheduledTasks';
import { currentSelectedModel, startScheduledTaskLoop } from '../runtime/scheduler';
import { getAttemptContext } from '../domain/attemptContext';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-schedmodel-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const select = (ref: string) => db.run("INSERT OR REPLACE INTO model_selection (scope, scopeId, ref, source, restoreAfterTask, updatedAt) VALUES ('default', '', ?, 'api', 0, ?)", [ref, new Date().toISOString()]);
const due = (id: string) => db.run('UPDATE scheduled_tasks SET nextRunAt = ? WHERE id = ?', [new Date(Date.now() - 1000).toISOString(), id]);

describe('currentSelectedModel', () => {
  it('returns the stored local ref, and nothing for Auto, a cloud ref or no selection', () => {
    const b = new EventBroadcaster();
    expect(currentSelectedModel(db, b, dir, 'conv')).toBeUndefined();
    select('llama-swap#strata-qwen4-35b-a3b-iq3xxs');
    expect(currentSelectedModel(db, b, dir, 'conv')).toBe('llama-swap#strata-qwen4-35b-a3b-iq3xxs');
    select('auto');
    expect(currentSelectedModel(db, b, dir, 'conv')).toBeUndefined();
    select('nvidia::some-model');
    expect(currentSelectedModel(db, b, dir, 'conv')).toBeUndefined();
  });
});

describe('scheduled runs use the current selection', () => {
  it('the selected one, also for a task that stored the model of the day it was made', async () => {
    const plain = createScheduledTask(db, { title: 'Plain', instruction: 'say hi', dailyTime: '09:00', timezone: 'Europe/Berlin' });
    const own = createScheduledTask(db, { title: 'Own', instruction: 'say hi', dailyTime: '09:05', timezone: 'Europe/Berlin', model: 'gemma4:12b' });
    select('llama-swap#strata-qwen4-35b-a3b-iq3xxs');
    const calls: string[] = [];
    const executor = {
      contextDefaults: () => ({ selectedModel: 'fixed-at-start', selectedProvider: 'ollama' }),
      execute: async (attemptId: string) => { calls.push(attemptId); db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]); },
    };
    due(plain.id); due(own.id);
    const stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 60_000, { cwd: dir });
    try {
      const deadline = Date.now() + 14_000;
      while (Date.now() < deadline && calls.length < 2) await new Promise((r) => setTimeout(r, 100));
    } finally { stop(); }
    expect(calls).toHaveLength(2);
    const models = calls.map((id) => getAttemptContext(db, id).selectedModel).sort();
    expect(models).toEqual(['llama-swap#strata-qwen4-35b-a3b-iq3xxs', 'llama-swap#strata-qwen4-35b-a3b-iq3xxs']);
    expect(models).not.toContain('fixed-at-start');
  }, 30_000);

  it('nothing selected: the stored model', async () => {
    const own = createScheduledTask(db, { title: 'Own', instruction: 'say hi', dailyTime: '09:05', timezone: 'Europe/Berlin', model: 'gemma4:12b' });
    const calls: string[] = [];
    const executor = {
      contextDefaults: () => ({ selectedModel: 'fixed-at-start', selectedProvider: 'ollama' }),
      execute: async (attemptId: string) => { calls.push(attemptId); db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]); },
    };
    due(own.id);
    const stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 60_000, { cwd: dir });
    try {
      const deadline = Date.now() + 14_000;
      while (Date.now() < deadline && calls.length < 1) await new Promise((r) => setTimeout(r, 100));
    } finally { stop(); }
    expect(calls.map((id) => getAttemptContext(db, id).selectedModel)).toEqual(['gemma4:12b']);
  }, 30_000);

  it('nothing selected: the executor default is kept (today\'s behaviour)', async () => {
    const plain = createScheduledTask(db, { title: 'Plain', instruction: 'say hi', dailyTime: '09:00', timezone: 'Europe/Berlin' });
    const calls: string[] = [];
    const executor = {
      contextDefaults: () => ({ selectedModel: 'fixed-at-start', selectedProvider: 'ollama' }),
      execute: async (attemptId: string) => { calls.push(attemptId); db.run("UPDATE attempts SET status = 'completed' WHERE id = ?", [attemptId]); },
    };
    due(plain.id);
    const stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 60_000, { cwd: dir });
    try {
      const deadline = Date.now() + 14_000;
      while (Date.now() < deadline && calls.length < 1) await new Promise((r) => setTimeout(r, 100));
    } finally { stop(); }
    expect(calls).toHaveLength(1);
    expect(getAttemptContext(db, calls[0]).selectedModel).toBe('fixed-at-start');
  }, 30_000);
});
