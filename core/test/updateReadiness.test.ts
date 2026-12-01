/**
 * Build 236 review: Core's readiness fails closed. A query that cannot be answered is never read as "nothing there":
 * it adds a reason, so an update or deploy is not told Core is idle on a read it could not make.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { computeUpdateReadiness } from '../runtime/updateReadiness';

let dir: string;
let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readiness-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  db.run('UPDATE runtime_events SET createdAt = ?', [new Date(Date.now() - 3600_000).toISOString()]);
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const live = { activeAttempts: 0, held: () => false, capabilityInFlight: false, gmailWrites: 0, backgroundTasks: [] as string[] };

describe('update readiness fails closed', () => {
  it('is idle on a quiet database', () => {
    expect(computeUpdateReadiness(db, live)).toMatchObject({ idle: true, reasons: [] });
  });

  it('a query that throws makes it not idle, with the reason', () => {
    const throwing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'all') return (sql: string, params?: unknown[]) => { if (/FROM missions/.test(sql)) throw new Error('database is locked'); return target.all(sql, params as never); };
        return Reflect.get(target, prop, receiver);
      },
    }) as CoreDatabase;
    const r = computeUpdateReadiness(throwing, live);
    expect(r.idle).toBe(false);
    expect(r.reasons.join()).toMatch(/readiness unknown: the running missions could not be read \(database is locked\)/);
  });
});
