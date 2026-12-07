/**
 * A scheduled run is claimed exactly once. Live S59 on the scratch instance (2026-12-07): after Stop everything was lifted, one
 * paused daily run became two scheduler attempts 15 ms apart, because the claim advanced nextRunAt without checking that it was
 * still the value it had read. A second claimer (another tick, or another Core on the same database) holding the same stale read
 * must now claim nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { claimDueScheduledTasks, createScheduledTask, getScheduledTask } from '../domain/scheduledTasks';

let dir: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-once-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** The database as a second claimer saw it a moment earlier: its read returns the rows captured before the first claim. */
function staleReader(real: CoreDatabase, staleRows: Array<Record<string, unknown>>): CoreDatabase {
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === 'all') return (sql: string, params?: unknown[]) => (/FROM scheduled_tasks WHERE enabled = 1 AND nextRunAt <= \?/.test(sql) ? staleRows : target.all(sql, params));
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as CoreDatabase;
}

describe('a scheduled run is claimed exactly once', () => {
  it.each(['daily', 'once'] as const)('two claimers holding the same due read fire one run (%s)', (kind) => {
    const created = new Date('2026-12-07T23:00:00.000Z');
    const task = kind === 'daily'
      ? createScheduledTask(db, { title: 'tick', instruction: 'create notes/tick.txt containing exactly: tick', dailyTime: '00:09', timezone: 'Europe/Berlin', now: created })
      : createScheduledTask(db, { title: 'tick', instruction: 'create notes/tick.txt containing exactly: tick', runAt: '2026-12-07T23:09:00.000Z', timezone: 'Europe/Berlin', now: created });
    const due = new Date(Date.parse(task.nextRunAt) + 58_000); // resumed 58 s after it fell due, inside the catch-up window
    const staleRows = db.all<Record<string, unknown>>('SELECT * FROM scheduled_tasks WHERE enabled = 1 AND nextRunAt <= ? ORDER BY nextRunAt ASC', [due.toISOString()]);
    expect(staleRows).toHaveLength(1);

    const first = claimDueScheduledTasks(db, due);
    const second = claimDueScheduledTasks(staleReader(db, staleRows), new Date(due.getTime() + 15));
    expect(first.map((c) => c.task.id)).toEqual([task.id]);
    expect(second).toEqual([]);
    const after = getScheduledTask(db, task.id);
    if (kind === 'daily') expect(Date.parse(after.nextRunAt)).toBeGreaterThan(due.getTime());
    else expect(after.enabled).toBe(false);
  });

  it('a later tick after the run was claimed claims nothing until the next occurrence', () => {
    const task = createScheduledTask(db, { title: 'tick', instruction: 'tick', dailyTime: '00:09', timezone: 'Europe/Berlin', now: new Date('2026-12-07T23:00:00.000Z') });
    const due = new Date(Date.parse(task.nextRunAt) + 1_000);
    expect(claimDueScheduledTasks(db, due)).toHaveLength(1);
    expect(claimDueScheduledTasks(db, new Date(due.getTime() + 30_000))).toHaveLength(0);
  });
});
