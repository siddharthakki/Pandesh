/**
 * Build 326 (audit 2026-12-16, B1): the schedule is advanced when a run is claimed, so if submitting the claimed run throws, the
 * run is gone. The person must be told, exactly once per occurrence, however many ticks or scheduler instances see the failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { createScheduledTask, getScheduledTask } from '../domain/scheduledTasks';
import { listNotifications } from '../domain/notificationOutbox';

const claimState = vi.hoisted(() => ({ rows: [] as Array<{ task: unknown; late: boolean }> }));

vi.mock('../domain/submission', () => ({
  submitRequest: () => { throw new Error('submit refused for the test'); },
}));
vi.mock('../domain/scheduledTasks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/scheduledTasks')>();
  // Every tick (and every scheduler instance) sees the same claimed occurrence, as after a repeated claim or a restart.
  return { ...actual, claimDueScheduledTasks: () => claimState.rows };
});

import { startScheduledTaskLoop } from '../runtime/scheduler';

let dir: string; let db: CoreDatabase;
beforeEach(() => { vi.useFakeTimers(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-schedfail-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { vi.useRealTimers(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const executor = { contextDefaults: () => ({ selectedModel: 'm', selectedProvider: 'ollama' }), execute: async () => {} };
const failures = () => listNotifications(db, 100).filter((n) => n.sourceId.startsWith('sched-submit:'));

describe('a scheduled run that could not be submitted', () => {
  it('tells the person exactly once per occurrence, across hundreds of ticks and a second scheduler instance', () => {
    const task = createScheduledTask(db, { title: 'Nightly notes', instruction: 'write notes', dailyTime: '09:00', timezone: 'Europe/Berlin' });
    claimState.rows = [{ task: getScheduledTask(db, task.id), late: false }];
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const first = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000, { cwd: dir });
    vi.advanceTimersByTime(300_000); // 300 ticks
    first();
    expect(failures()).toHaveLength(1);

    const second = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000, { cwd: dir });
    vi.advanceTimersByTime(300_000);
    second();

    const rows = failures();
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('task_failed');
    expect(rows[0].sourceId).toBe(`sched-submit:${task.id}:${task.nextRunAt}`);
    expect(rows[0].title).toContain('Nightly notes');
  });

  it('a different occurrence of the same task is a different notification', () => {
    const task = createScheduledTask(db, { title: 'Nightly notes', instruction: 'write notes', dailyTime: '09:00', timezone: 'Europe/Berlin' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dayOne = getScheduledTask(db, task.id);
    claimState.rows = [{ task: dayOne, late: false }, { task: { ...dayOne, nextRunAt: new Date(Date.parse(dayOne.nextRunAt) + 86_400_000).toISOString() }, late: false }];
    const stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000, { cwd: dir });
    vi.advanceTimersByTime(50_000);
    stop();
    expect(failures()).toHaveLength(2);
  });
});
