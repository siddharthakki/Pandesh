/**
 * The first tick of the loop (5 s after start) must die with stop(), like the interval does. It used to survive stop()
 * and fire on a closed database ("database is not open") after a shutdown within 5 s of start — the same bug Build 236
 * fixed for the cancellation recovery sweep (cancellationRecovery.ts:217-221), which scheduler.ts never got.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { EventBroadcaster } from '../ws/broadcaster';
import { startScheduledTaskLoop } from '../runtime/scheduler';

let dir: string; let db: CoreDatabase;
beforeEach(() => { vi.useFakeTimers(); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-schedloop-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { vi.useRealTimers(); fs.rmSync(dir, { recursive: true, force: true }); });

const executor = { execute: async () => {} };

describe('the scheduler loop stop handle', () => {
  it('stop() before the first tick also clears it: no tick runs on the closed database', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stop = startScheduledTaskLoop(db, new EventBroadcaster(), executor as never, 1_000);
    stop();
    db.close();
    vi.advanceTimersByTime(5_000);
    // A tick that survived stop() would claim on the closed database and log "scheduler claim failed".
    expect(error.mock.calls.filter((args) => String(args[0]).includes('claim failed'))).toHaveLength(0);
    error.mockRestore();
  });
});
