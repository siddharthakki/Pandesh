/**
 * The single place a Core attempt becomes a Board column (pure, unit-tested in
 * apps/desktop/test/uiV2BoardModel.test.ts). Status comes from Core; "running"
 * additionally requires Core's lease-backed `live` proof, so the attempt of a
 * worker that died is never shown as running, and nothing is ever shown as
 * completed before Core records it.
 */
export type Column = 'needs' | 'running' | 'queued' | 'blocked' | 'completed' | 'failed';

export interface BoardTask { status: string; live: boolean; interrupted: boolean }

export function columnOf(t: BoardTask): Column {
  switch (t.status) {
    case 'waiting_for_approval': return 'needs';
    case 'running': case 'validating': case 'cancelling':
      return t.live && !t.interrupted ? 'running' : 'blocked';
    case 'created': case 'queued': return t.interrupted ? 'blocked' : 'queued';
    case 'blocked': case 'paused': case 'recovery_required': return 'blocked';
    case 'completed': return 'completed';
    case 'failed': case 'cancelled': return 'failed';
    default: return 'blocked';
  }
}

export function needsYouCount(tasks: BoardTask[], pendingInSnapshot: boolean): number {
  const n = tasks.filter((t) => columnOf(t) === 'needs').length;
  return n || (pendingInSnapshot ? 1 : 0);
}

// ---- Build 263 "Simple Pandesh": short cards ----

/** A worker task waiting this long is history, not "needs you": it moves to the collapsed Older group. */
export const OLD_AFTER_MS = 7 * 86_400_000;

/** Build 276: a stopped worker task stays under "Needs you" for a day (the owner saw a day-old one on top); one waiting for review, a week. */
export const STOPPED_STALE_MS = 24 * 60 * 60_000;
export function isStaleWorker(w: { since: string | null | undefined; state: string }, now: number): boolean {
  if (w.state !== 'failed') return isOld(w.since, now);
  const t = Date.parse(String(w.since ?? ''));
  return Number.isFinite(t) && now - t > STOPPED_STALE_MS;
}
export function isOld(sinceIso: string | null | undefined, now: number): boolean {
  const t = Date.parse(String(sinceIso ?? ''));
  return Number.isFinite(t) && now - t > OLD_AFTER_MS;
}

/** "just now", "12 min ago", "3 h ago", "10 days ago". */
export function ageText(sinceIso: string | null | undefined, now: number): string {
  const t = Date.parse(String(sinceIso ?? ''));
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86_400);
  return `${d} day${d === 1 ? '' : 's'} ago`;
}

/** The first sentence of a reason, at most `max` characters; `more` is true when there was more to read. */
export function shortReason(text: string | null | undefined, max = 140): { short: string; more: boolean } {
  const full = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!full) return { short: '', more: false };
  const m = full.match(/^.+?[.!?](?=\s|$)/);
  let short = m ? m[0] : full;
  if (short.length > max) short = `${short.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
  return { short, more: short.length < full.length };
}

// ---- Activity grouping (Activity aside) ----
interface GroupableStep { capability?: string; kind?: string; [k: string]: unknown }
/** Consecutive steps of the same kind (e.g. eight file reads) fold into one row; a failure is never hidden. */
export interface ActivityGroup<T> { key: string; items: T[] }
export function groupActivities<T extends GroupableStep>(list: T[]): Array<ActivityGroup<T>> {
  const out: Array<ActivityGroup<T>> = [];
  for (const a of list) {
    const k = String(a.capability ?? a.kind ?? 'step');
    const last = out[out.length - 1];
    if (last && last.key === k) last.items.push(a); else out.push({ key: k, items: [a] });
  }
  // Only runs of 3+ are folded; shorter runs stay as single rows.
  return out.flatMap((g) => (g.items.length >= 3 ? [g] : g.items.map((a) => ({ key: g.key, items: [a] }))));
}

