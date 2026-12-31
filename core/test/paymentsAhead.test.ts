import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { setConnectorPermission } from '../domain/connectors';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import type { ConnectorAdapter } from '../runtime/connectors/connectorCapability';
import { paymentsAheadTick } from '../runtime/paymentsAhead';
import type { ConnectorId } from '../shared/wireTypes';

let dir = ''; let db: CoreDatabase; let calls: string[] = []; let ok = true;
const adapters = () => new Map([['gmail', { isConfigured: () => true, health: () => ({ state: 'available' }), run: async (c: { name: string }) => { calls.push(c.name); return ok ? { status: 'succeeded', output: '{}' } : { status: 'failed', output: 'no net' }; } } as unknown as ConnectorAdapter]]) as Map<ConnectorId, ConnectorAdapter>;
const open = () => { db = openDatabase(path.join(dir, 'core.db')); runMigrations(db); };
const tick = (day = '2026-12-31', busy = false) => paymentsAheadTick(db, adapters(), dir, () => busy, new Date(`${day}T10:00:00Z`));
const asked = () => recordRuntimeEvent(db, { domain: 'attempt', entityId: 'a1', eventType: 'tool_call', actor: 'test', clientId: 'test', idempotencyKey: 'k1', metadata: { toolName: 'gmail_recurring_payments' } } as Parameters<typeof recordRuntimeEvent>[1]);
const rows = () => db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM routine_deliveries) + (SELECT COUNT(*) FROM runtime_events) AS n')!.n;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'payments-')); calls = []; ok = true; open(); });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('the payment mails are read before the person asks', () => {
  it('only for somebody who asks for it, with their permission, and not while something runs', async () => {
    expect(await tick()).toBe('never asked'); asked(); expect(await tick('2026-12-31', true)).toBe('busy'); expect(await tick()).toBe('failed'); expect(calls).toEqual([]);
    setConnectorPermission(db, { hostVerified: true, connectorId: 'gmail', tier: 'read', granted: true, actor: 'test' }); expect(await tick('2027-01-01')).toBe('read'); expect(calls).toEqual(['gmail_recurring_payments']);
  });
  it('once a day, also over 400 ticks, a restart and a failure', async () => {
    asked(); setConnectorPermission(db, { hostVerified: true, connectorId: 'gmail', tier: 'read', granted: true, actor: 'test' }); ok = false; expect(await tick()).toBe('failed'); const before = rows();
    for (let i = 0; i < 400; i += 1) { if (i === 200) { db.close(); open(); } expect(await tick()).toBe('done today'); }
    expect(calls).toHaveLength(1); expect(rows()).toBe(before); ok = true; expect(await tick('2027-01-01')).toBe('read'); expect(calls).toHaveLength(2);
  });
});
