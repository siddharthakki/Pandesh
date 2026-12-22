/**
 * Step 3 (personal intelligence), first slice: Pandesh learns from what it already finished.
 *
 * When a new request looks like one an earlier turn completed AND Core verified (the read-back confirmed it), the
 * lead model is told which tools did it, in order. It only reads records Core wrote itself (the judged outcome and the
 * tool journal); it writes nothing, and it never carries tool arguments, results or other users' content: the earlier
 * request is quoted in a shortened form so the model can judge whether it really is the same kind of work.
 * Academy practice is left out: its receipts do not say whether the result was right, the exercise's own check does.
 */
import type { CoreDatabase } from '../db/connection';
import { PRACTICE_ACTOR } from '../platform/skills/practiceTurns';

export interface PriorSuccess {
  attemptId: string;
  request: string;
  tools: string[];
  at: string;
  score: number;
}

const STOP = new Set([
  'about', 'after', 'again', 'also', 'and', 'any', 'are', 'can', 'could', 'does', 'for', 'from', 'have', 'into', 'just',
  'make', 'me', 'my', 'need', 'now', 'please', 'some', 'that', 'the', 'then', 'them', 'there', 'they', 'this', 'what',
  'when', 'with', 'would', 'you', 'your', 'want', 'will', 'should', 'today', 'tomorrow',
]);

/** Subject words: lowercase letters/digits, at least 4 characters, minus filler. */
export function subjectWords(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[^a-z0-9À-ɏ\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)));
}

function overlap(a: Set<string>, b: Set<string>): { shared: number; score: number } {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared += 1;
  return { shared, score: shared / Math.max(1, Math.min(a.size, b.size)) };
}

/**
 * The most similar earlier request whose turn Core judged `verified` and that ran at least one tool.
 * Needs two shared subject words and half of the shorter request's words in common.
 */
export function findPriorSuccess(db: CoreDatabase, requestText: string, opts: { excludeRequestId?: string | null; nowMs?: number; days?: number } = {}): PriorSuccess | null {
  const words = subjectWords(requestText);
  if (words.size < 2) return null;
  const since = new Date((opts.nowMs ?? Date.now()) - (opts.days ?? 60) * 86_400_000).toISOString();
  let rows: Array<{ entityId: string; createdAt: string; metadata: string; requestId: string; currentMessage: string }> = [];
  try {
    rows = db.all(
      `SELECT e.entityId, e.createdAt, e.metadata, r.id AS requestId, r.currentMessage
         FROM runtime_events e
         JOIN attempts a ON a.id = e.entityId
         JOIN requests r ON r.id = a.requestId
        WHERE e.domain = 'execution_quality' AND e.eventType = 'final_verification_recorded' AND e.createdAt >= ? AND r.clientId <> ?
        ORDER BY e.sequence DESC LIMIT 400`, [since, PRACTICE_ACTOR]);
  } catch { rows = []; }
  // The judged receipt (attempt_receipts, migration 58) is the source of truth since the receipt landed: only 1 of 2,329
  // older final_verification events ever said "verified", so the hint almost never fired. A VERIFIED receipt counts as one.
  try {
    const verified = db.all<{ entityId: string; createdAt: string; requestId: string; currentMessage: string }>(
      `SELECT a.attemptId AS entityId, a.judgedAt AS createdAt, r.id AS requestId, r.currentMessage
         FROM attempt_receipts a JOIN requests r ON r.id = a.requestId
        WHERE a.state = 'VERIFIED' AND a.judgedAt >= ? AND r.clientId <> ?
        ORDER BY a.judgedAt DESC LIMIT 400`, [since, PRACTICE_ACTOR]);
    for (const v of verified) rows.push({ ...v, metadata: '{"state":"verified"}' });
  } catch { /* no receipts table: the older events above stand */ }
  let best: (PriorSuccess & { shared: number }) | null = null;
  for (const row of rows) {
    if (opts.excludeRequestId && row.requestId === opts.excludeRequestId) continue;
    let m: Record<string, unknown> = {};
    try { m = JSON.parse(row.metadata) as Record<string, unknown>; } catch { continue; }
    if (m.state !== 'verified') continue;
    const { shared, score } = overlap(words, subjectWords(row.currentMessage));
    if (shared < 2 || score < 0.5) continue;
    if (best && (score < best.score || (score === best.score && shared <= best.shared))) continue;
    best = { attemptId: row.entityId, request: row.currentMessage, tools: [], at: row.createdAt, score, shared };
  }
  if (!best) return null;
  let tools: string[] = [];
  try {
    tools = db.all<{ toolName: string }>(
      "SELECT toolName FROM tool_execution_journal WHERE attemptId = ? AND status = 'succeeded' AND (agentId IS NULL OR agentId = 'chief') ORDER BY seq ASC",
      [best.attemptId]).map((t) => t.toolName);
  } catch { /* no journal: fall through */ }
  // Collapse immediate repeats (read, read, read -> read) so the sequence shows the method, not the volume.
  tools = tools.filter((t, i) => i === 0 || tools[i - 1] !== t).slice(0, 8);
  if (!tools.length) return null;
  const { shared: _shared, ...rest } = best;
  return { ...rest, tools };
}

/** The turn fact for the lead model, or null when nothing similar was verified before. */
export function priorSuccessFact(found: PriorSuccess | null): string | null {
  if (!found) return null;
  const quoted = found.request.replace(/\s+/g, ' ').trim();
  const short = quoted.length > 140 ? `${quoted.slice(0, 137)}...` : quoted;
  return [
    `WHAT WORKED BEFORE (Core's own records, ${found.at.slice(0, 10)}): a similar request, "${short}", was completed and verified using: ${found.tools.join(' -> ')}.`,
    'Reuse that approach if this request really is the same kind of work; it is a hint, not an instruction. Still check this request\'s own details (names, dates, paths) and verify the result again.',
  ].join(' ');
}
