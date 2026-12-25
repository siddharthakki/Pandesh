/**
 * What the person can close on a screen: reminders, promises, and work that ended or got stuck (2026-12-25: a mission from
 * November stood under "Running", and reminders had no page and no button). Reminders and promises are really done or cancelled.
 * Work that is over is only put away: it leaves the lists on the PC and the phone, its chat and its record stay. Work that is
 * still running is never put away; that would hide it while it goes on.
 */
import type { CoreDatabase } from '../db/connection';
import { getMetadata, setMetadata } from '../db/metadata';
import { CoreError } from './errors';
import { cancelReminder, completeReminder, getReminder, listReminders } from './everydayTools';
import { getCommitment, listCommitments, updateCommitmentStatus } from './commitments';
import { findMission } from './missions';
import { isTerminalAttemptStatus } from './attemptTransitions';

const KEY = 'screen:put-away';
/** The newest ones are kept; an older one is off the lists by its age. */
export const PUT_AWAY_MAX = 500;
/** Enough for "Clear all" on a full screen. */
export const CLOSE_AT_ONCE_MAX = 200;

export type CloseHow = 'done' | 'cancel';
export interface OpenItem { id: string; kind: 'reminder' | 'promise'; title: string; detail: string | null; dueAt: string | null; overdue: boolean }

export function putAwayIds(db: CoreDatabase): string[] {
  try { const v = getMetadata<unknown>(db, KEY); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}

export function listOpenItems(db: CoreDatabase, nowMs = Date.now()): OpenItem[] {
  const late = (at: string | null) => { const t = Date.parse(at ?? ''); return Number.isFinite(t) && t <= nowMs; };
  const items: OpenItem[] = [
    ...listReminders(db, { status: 'open', limit: 100 }).map((r) => ({ id: r.id, kind: 'reminder' as const, title: r.title, detail: r.body || null, dueAt: r.dueAt, overdue: late(r.dueAt) })),
    ...listCommitments(db, { status: 'open', limit: 100 }).map((c) => ({ id: c.id, kind: 'promise' as const, title: c.title, detail: c.detail, dueAt: c.dueAt, overdue: late(c.dueAt) })),
  ];
  return items.sort((a, b) => (a.dueAt ?? '9').localeCompare(b.dueAt ?? '9'));
}

/** Whether a worker holds this attempt right now, or it still waits for its turn or an answer. */
function stillWorks(db: CoreDatabase, attemptId: string, nowMs: number): boolean {
  const row = db.get<{ status: string; claimOwner: string | null; claimExpiresAt: string | null }>('SELECT status, claimOwner, claimExpiresAt FROM attempts WHERE id = ?', [attemptId]);
  if (!row) throw new CoreError('not_found', 'That task does not exist any more.');
  if (isTerminalAttemptStatus(row.status as Parameters<typeof isTerminalAttemptStatus>[0])) return false;
  if (row.claimOwner) return Date.parse(row.claimExpiresAt ?? '') > nowMs;
  return !['blocked', 'paused', 'recovery_required'].includes(row.status);
}

function closeOne(db: CoreDatabase, id: string, how: CloseHow, nowMs: number): 'closed' | 'put_away' {
  if (id.startsWith('reminder_')) {
    if (!['scheduled', 'notified'].includes(getReminder(db, id).status)) return 'closed';
    if (how === 'done') completeReminder(db, id); else cancelReminder(db, id);
    return 'closed';
  }
  if (id.startsWith('commitment_')) {
    const c = getCommitment(db, id);
    if (!c) throw new CoreError('not_found', 'That promise does not exist any more.');
    if (c.status === 'open') updateCommitmentStatus(db, id, how === 'done' ? 'satisfied' : 'cancelled', 'Closed by the person on the screen');
    return 'closed';
  }
  if (id.startsWith('att_') && stillWorks(db, id, nowMs)) throw new CoreError('conflict', 'This task is still at work. Stop it first.');
  if (id.startsWith('msn_') && findMission(db, id)?.status === 'running') throw new CoreError('conflict', 'This mission is still running. Stop it first.');
  return 'put_away';
}

/** Closes what the person pressed on. One that cannot be closed says why and does not hold back the others. */
export function closeOpenItems(db: CoreDatabase, ids: readonly string[], how: CloseHow, nowMs = Date.now()): { closed: string[]; refused: Array<{ id: string; reason: string }> } {
  const closed: string[] = []; const away: string[] = []; const refused: Array<{ id: string; reason: string }> = [];
  for (const id of [...new Set(ids)].slice(0, CLOSE_AT_ONCE_MAX)) {
    try { if (closeOne(db, id, how, nowMs) === 'put_away') away.push(id); closed.push(id); } catch (err) { refused.push({ id, reason: err instanceof Error ? err.message : String(err) }); }
  }
  if (away.length) setMetadata(db, KEY, [...new Set([...away, ...putAwayIds(db)])].slice(0, PUT_AWAY_MAX));
  return { closed, refused };
}
