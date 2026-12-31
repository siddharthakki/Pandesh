/**
 * The payment mails, read before the person asks. "What do I pay every month?" waited 107 and 116 s for the mailboxes (25 and 26 December 2026):
 * a mail is read only once (connectors/gmailPayments.ts), so the first question after some days pays for all new ones.
 *
 * Once a day, while nothing runs, for somebody who has asked for it in the last 90 days, with the Gmail permission they gave. It writes nothing but
 * the notes that the question itself would write, on this PC, and says nothing. One try a day, whether it worked or not.
 */
import type { CoreDatabase } from '../db/connection';
import { claimRoutineDelivery } from '../domain/assistantRoutine';
import type { ConnectorId } from '../shared/wireTypes';
import { readConnector } from './assistantBrief';
import type { ConnectorAdapter } from './connectors/connectorCapability';
import { RECURRING_TOOL } from './connectors/gmailPayments';

export const PAYMENTS_AHEAD = 'payments_ahead';
const TIMEOUT_MS = 180_000;

export async function paymentsAheadTick(db: CoreDatabase, adapters: Map<ConnectorId, ConnectorAdapter>, cwd: string, busy: () => boolean, now = new Date()): Promise<'busy' | 'done today' | 'never asked' | 'read' | 'failed'> {
  if (busy()) return 'busy';
  const day = now.toISOString().slice(0, 10);
  if (db.get('SELECT 1 AS x FROM routine_deliveries WHERE routineId = ? AND occurrenceKey = ?', [PAYMENTS_AHEAD, day])) return 'done today';
  const since = new Date(now.getTime() - 90 * 86_400_000).toISOString();
  if (!db.get("SELECT 1 AS x FROM runtime_events WHERE eventType = 'tool_call' AND createdAt > ? AND metadata LIKE ? LIMIT 1", [since, `%"${RECURRING_TOOL}"%`])) return 'never asked';
  // The day is taken before the work: a failure or a restart in the middle is no reason to begin again and again.
  if (!claimRoutineDelivery(db, PAYMENTS_AHEAD, day)) return 'done today';
  const stop = new AbortController(); const timer = setTimeout(() => stop.abort(), TIMEOUT_MS); timer.unref?.();
  try { return (await readConnector(db, adapters, 'gmail', RECURRING_TOOL, {}, cwd, stop.signal)).ok ? 'read' : 'failed'; } catch { return 'failed'; } finally { clearTimeout(timer); }
}

export function startPaymentsAheadLoop(db: CoreDatabase, adapters: Map<ConnectorId, ConnectorAdapter>, cwd: string, busy: () => boolean, intervalMs = 20 * 60_000): () => void {
  let running = false;
  const tick = () => { if (running) return; running = true; void paymentsAheadTick(db, adapters, cwd, busy).then((r) => { if (r === 'read' || r === 'failed') console.log(`[payments ahead] ${r}`); }).catch((e) => console.warn('[payments ahead]', e instanceof Error ? e.message : e)).finally(() => { running = false; }); };
  const first = setTimeout(tick, 5 * 60_000); const timer = setInterval(tick, intervalMs); first.unref?.(); timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}
