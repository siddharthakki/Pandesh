/** What the person can close: reminders and promises for good, work that is over off the lists, running work never. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createReminder, getReminder } from '../domain/everydayTools';
import { createCommitment, getCommitment } from '../domain/commitments';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { listTaskOverview } from '../domain/taskOverview';
import { CLOSE_AT_ONCE_MAX, PUT_AWAY_MAX, closeOpenItems, listOpenItems, putAwayIds } from '../domain/openItems';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-open-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const task = (status: string, claimExpiresAt: string | null = null) => {
  const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
  const { attempt } = submitRequest(db, { clientId: 'desktop', currentMessage: 'Do it', requestedMode: 'saath_kar', conversationId: conv.id, requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: {}, capability: { hasWorkspace: false, gitCapable: false }, correlationId: `t-${Math.random()}` } as Parameters<typeof submitRequest>[1]);
  db.run('UPDATE attempts SET status = ?, claimOwner = ?, claimExpiresAt = ? WHERE id = ?', [status, claimExpiresAt ? 'core:1' : null, claimExpiresAt, attempt.id]);
  return attempt.id;
};
const listed = () => listTaskOverview(db, 30).map((t) => t.attemptId);

describe('closing what is on the screen', () => {
  it('a reminder and a promise are listed by date and really done or cancelled', () => {
    const old = createReminder(db, { title: 'Pick up the parcel', dueAt: '2026-11-25T16:45:00Z' });
    const promise = createCommitment(db, { title: 'Send the tax form', dueAt: '2099-01-10T08:00:00Z' } as Parameters<typeof createCommitment>[1]);
    expect(listOpenItems(db).map((i) => [i.kind, i.overdue])).toEqual([['reminder', true], ['promise', false]]);
    expect(closeOpenItems(db, [old.id], 'cancel').closed).toEqual([old.id]);
    expect(closeOpenItems(db, [promise.id], 'done').closed).toEqual([promise.id]);
    expect(getReminder(db, old.id).status).toBe('cancelled');
    expect(getCommitment(db, promise.id)?.status).toBe('satisfied');
    expect(listOpenItems(db)).toEqual([]);
    // Pressed twice, or closed on the phone meanwhile: nothing changes and nothing is refused.
    expect(closeOpenItems(db, [old.id, promise.id], 'done').refused).toEqual([]);
    expect(getReminder(db, old.id).status).toBe('cancelled');
  });

  it('work that is over leaves the list; its record stays', () => {
    const ids = ['completed', 'failed', 'cancelled', 'blocked'].map((s) => task(s));
    const dead = task('running', '2026-11-18T10:00:00Z');
    expect(listed()).toEqual(expect.arrayContaining([...ids, dead]));
    expect(closeOpenItems(db, [...ids, dead], 'cancel')).toMatchObject({ refused: [] });
    expect(listed()).toEqual([]);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM attempts')?.n).toBe(5);
  });

  it('work that goes on is not put away, and what is taken up again comes back', () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    const running = task('running', later); const queued = task('queued'); const over = task('failed');
    const r = closeOpenItems(db, [running, queued, over, 'att_unknown'], 'cancel');
    expect(r.closed).toEqual([over]);
    expect(r.refused.map((x) => x.id)).toEqual([running, queued, 'att_unknown']);
    expect(listed()).toEqual(expect.arrayContaining([running, queued]));
    db.run('UPDATE attempts SET status = ?, claimOwner = ?, claimExpiresAt = ? WHERE id = ?', ['running', 'core:1', later, over]);
    expect(listed()).toContain(over);
  });

  it('is bounded', () => {
    for (let n = 0; n < 4; n += 1) closeOpenItems(db, Array.from({ length: 300 }, (_, i) => `run:s${n}:${i}`), 'cancel');
    expect(putAwayIds(db)).toHaveLength(PUT_AWAY_MAX);
    expect(putAwayIds(db)[0]).toBe('run:s3:0');
    expect(closeOpenItems(db, Array.from({ length: 300 }, (_, i) => `run:x:${i}`), 'cancel').closed).toHaveLength(CLOSE_AT_ONCE_MAX);
  });
});
