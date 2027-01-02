/**
 * What actually happened to earlier tasks in a conversation, read from Core's attempt records (Build 159 audit D4).
 *
 * A cancelled turn leaves the user's message but no assistant reply, so the model could not tell a cancelled task from a
 * pending one ("you just asked me to analyze documents … I'm ready to do it"). The attempt rows are the ground truth:
 * this module turns them into a short history the model sees, and into a direct answer for "what happened to my task?".
 */
import type { CoreDatabase } from '../db/connection';

export type PriorTurnStatus = 'completed' | 'cancelled' | 'failed' | 'interrupted' | 'running' | 'waiting';

export interface PriorTurn {
  requestId: string;
  message: string;
  status: PriorTurnStatus;
  /** When it reached that state (or was last updated). */
  at: string;
  failureReason: string | null;
}

const MESSAGE_ECHO = 140;

function classify(row: { status: string; claimExpiresAt: string | null }, now: number): PriorTurnStatus {
  switch (row.status) {
    case 'completed': return 'completed';
    case 'cancelled': return 'cancelled';
    case 'cancelling': return 'cancelled';
    case 'failed': return 'failed';
    case 'recovery_required': return 'interrupted';
    case 'waiting_for_approval':
    case 'paused':
    case 'blocked': return 'waiting';
    default: {
      // A running row whose claim lapsed has no live executor: the app stopped or restarted under it.
      const expires = row.claimExpiresAt ? Date.parse(row.claimExpiresAt) : NaN;
      return Number.isFinite(expires) && expires < now ? 'interrupted' : 'running';
    }
  }
}

/** The latest attempt of each earlier request in the conversation, newest first (the current request excluded). */
export function listPriorTurns(db: CoreDatabase, conversationId: string, options: { excludeRequestId?: string; limit?: number; now?: number } = {}): PriorTurn[] {
  const rows = db.all<{ requestId: string; message: string; status: string; at: string; failureReason: string | null; claimExpiresAt: string | null; later: number }>(
    `SELECT r.id AS requestId, r.currentMessage AS message, a.status AS status,
            COALESCE(a.cancelledAt, a.completedAt, a.updatedAt) AS at, a.failureReason AS failureReason, a.claimExpiresAt AS claimExpiresAt,
            r.rowid > COALESCE((SELECT o.rowid FROM requests o WHERE o.id = ?), 9000000000000000) AS later
       FROM requests r
       JOIN attempts a ON a.requestId = r.id
      WHERE r.conversationId = ? AND r.id != ?
        AND a.rowid = (SELECT a2.rowid FROM attempts a2 WHERE a2.requestId = r.id ORDER BY a2.createdAt DESC, a2.rowid DESC LIMIT 1)
      ORDER BY r.createdAt DESC, r.rowid DESC
      LIMIT ?`,
    [options.excludeRequestId ?? '', conversationId, options.excludeRequestId ?? '', options.limit ?? 5],
  );
  const now = options.now ?? Date.now();
  return rows.map((row) => ({ requestId: row.requestId, message: row.message, status: classify(row, now), at: row.at, failureReason: row.failureReason, later: Boolean(row.later) }))
    // A message sent after this one that still waits for its turn is no earlier task (waitingMessages.ts).
    .filter((t) => !(t.later && t.status === 'running')).map(({ later: _later, ...t }) => t);
}

const STATUS_WORDS: Record<PriorTurnStatus, string> = {
  completed: 'completed',
  cancelled: 'CANCELLED by the user (stopped before it finished; nothing after the stop ran, and it was not resumed)',
  failed: 'FAILED (not completed)',
  interrupted: 'INTERRUPTED (the app stopped while it was running; it was not resumed and is not complete)',
  running: 'still running',
  waiting: 'waiting for the user (approval or input)',
};

function echo(message: string): string {
  const flat = message.replace(/\s+/g, ' ').trim();
  return flat.length > MESSAGE_ECHO ? `${flat.slice(0, MESSAGE_ECHO)}…` : flat;
}

/** A system-prompt section; empty when there is no earlier task. */
export function renderTaskHistorySection(turns: readonly PriorTurn[]): string {
  if (turns.length === 0) return '';
  const lines = turns.map((turn) => `- "${echo(turn.message)}" → ${STATUS_WORDS[turn.status]}${turn.status === 'failed' && turn.failureReason ? `: ${echo(turn.failureReason)}` : ''} (${turn.at})`);
  return `EARLIER TASKS IN THIS CONVERSATION (Core's records, newest first — authoritative; do not contradict them):\n${lines.join('\n')}\nA task marked CANCELLED, FAILED or INTERRUPTED is not done and is not pending: say so plainly if asked, and only redo it if the user asks.`;
}

const LIVE: ReadonlySet<PriorTurnStatus> = new Set(['running', 'waiting']);

/**
 * Tasks that were at work when this turn began and no longer are. A question asked beside a download was answered with "the download is still in
 * progress" 26 seconds after the person had stopped it: the records were read once, at the start of the turn (1 January 2027).
 */
export function endedMeanwhile(atStart: readonly PriorTurn[], now: readonly PriorTurn[]): PriorTurn[] {
  const live = new Set(atStart.filter((turn) => LIVE.has(turn.status)).map((turn) => turn.requestId));
  return now.filter((turn) => live.has(turn.requestId) && !LIVE.has(turn.status));
}

/** For the next model call of the same turn: it takes the place of what the task history said at the start. */
export function endedMeanwhileFact(ended: readonly PriorTurn[]): string {
  return ended.length ? `CHANGED SINCE THIS TURN BEGAN (Core's records; this replaces what the list of earlier tasks says):\n${ended.map((turn) => `- "${echo(turn.message)}" → ${STATUS_WORDS[turn.status]}`).join('\n')}` : '';
}

const AT_WORK = '(?:running|working|going|downloading|searching|building|processing|loading|collecting|in\\s+progress|under\\s?way)';
const NOT_AT_WORK = new RegExp(`\\b(?:no\\s+longer|not|isn['’]t|nothing\\s+is)\\s+(?:currently\\s+|still\\s+|actively\\s+)?${AT_WORK}\\b|\\bnicht\\s+mehr\\b[^.!?\\n]{0,30}|\\bläuft\\s+nicht\\b`, 'gi');
const SAID_AT_WORK = new RegExp(`\\b(?:still|currently|is|are|'s|’s)\\s+(?:still\\s+|currently\\s+|actively\\s+)?${AT_WORK}\\b|\\bin\\s+progress\\b|\\bläuft\\s+(?:noch|gerade|weiter|im\\s+Hintergrund)\\b|\\bnoch\\s+(?:dabei|am\\s+Laufen|in\\s+Arbeit)\\b`, 'i');

/** The line under a reply that says a task goes on although it ended while the reply was written; null when the reply does not say so. */
export function endedMeanwhileNote(reply: string, ended: readonly PriorTurn[]): string | null {
  if (!ended.length || !SAID_AT_WORK.test(reply.replace(NOT_AT_WORK, ' '))) return null;
  const how: Partial<Record<PriorTurnStatus, string>> = { cancelled: 'you stopped it', completed: 'it finished', failed: 'it failed', interrupted: 'it was interrupted' };
  return ended.map((turn) => `**Changed while I was writing this:** "${echo(turn.message)}" is no longer running, ${how[turn.status]}.`).join('\n\n');
}

/** "What happened to my previous task? Was it completed, cancelled or interrupted?" and similar status questions. */
export function isTaskStatusQuestion(text: string): boolean {
  const t = text.trim();
  return /\b(?:what\s+happened\s+(?:to|with)|status\s+of|did\s+(?:you\s+)?(?:finish|complete)|was\s+(?:it|that|my)\b[^?]*\b(?:completed|finished|cancell?ed|interrupted|done))\b[^?]*\b(?:previous|last|earlier|my|that|the)\b[^?]*\b(?:task|request|job|work|analysis|report)\b/i.test(t)
    || /\b(?:previous|last|earlier)\s+(?:task|request|job)\b[^?]*\b(?:completed|cancell?ed|interrupted|finished|done|happen)/i.test(t);
}

/** A direct, record-based answer about the most recent earlier task; null when there is none. */
export function answerTaskStatusQuestion(turns: readonly PriorTurn[]): string | null {
  const last = turns[0];
  if (!last) return null;
  const what = `Your previous task — "${echo(last.message)}" —`;
  switch (last.status) {
    case 'completed': return `${what} completed (${last.at}). Its result is the reply directly after it in this conversation.`;
    case 'cancelled': return `${what} was cancelled: you stopped it at ${last.at} before it finished. Nothing after the stop was run, it was not resumed after the restart, and no result from it was delivered. Say "do it again" if you want me to start it over.`;
    case 'failed': return `${what} failed at ${last.at} and is not complete${last.failureReason ? `: ${echo(last.failureReason)}` : ''}. Say "try again" if you want me to rerun it.`;
    case 'interrupted': return `${what} was interrupted: the app stopped while it was running (last activity ${last.at}). It was not resumed and is not complete. Say "do it again" if you want me to start it over.`;
    case 'running': return `${what} is still running (last activity ${last.at}).`;
    case 'waiting': return `${what} is waiting for you (an approval or an answer) since ${last.at}.`;
  }
}
