/**
 * Two messages sent quickly one after the other are two turns. While the model still loads for the first, the second is in the chat already: the first
 * turn then answers both, and the second answers again. A turn sees neither the messages that came after its own and wait for their own turn, nor its
 * own a second time.
 */
import type { CoreDatabase } from '../db/connection';

export interface Waiting { own: string | null; later: ReadonlySet<string> }

export function whoWaits(db: CoreDatabase, conversationId: string, attemptId: string): Waiting {
  const own = db.get<{ id: string; seq: number; turns: number }>(`SELECT m.id AS id, m.seq AS seq, (SELECT count(*) FROM conversation_turns o WHERE o.userMessageId = m.id) AS turns
    FROM conversation_turns t JOIN conversation_messages m ON m.id = t.userMessageId WHERE t.attemptId = ?`, [attemptId]);
  if (!own) return { own: null, later: new Set() };
  const later = db.all<{ id: string }>(`SELECT m.id AS id FROM conversation_turns t JOIN conversation_messages m ON m.id = t.userMessageId
    WHERE t.conversationId = ? AND t.attemptId <> ? AND t.terminalAt IS NULL AND m.seq > ?`, [conversationId, attemptId, own.seq]);
  // Answered before and asked for again: then the old answer stands in the chat, and its question stays with it.
  return { own: own.turns === 1 ? own.id : null, later: new Set(later.map((m) => m.id)) };
}

export const withoutWaiting = <M extends { id: string }>(messages: readonly M[], w: Waiting): M[] => messages.filter((m) => m.id !== w.own && !w.later.has(m.id));
