/**
 * What the person said while their task ran ("actually, make it yellow", "and a fourth one for figs").
 *
 * It was handed to the running model and written into the chat, but the task itself kept only its first wording: the next round of a long
 * job and a round after a restart started from the old request, and the checks at the end compared the result with it (27 December 2026).
 * The words stand once, in the chat; the event of the task points at that message. Nothing is copied and nothing is rewritten.
 */
import type { CoreDatabase } from '../db/connection';

export interface RequestChange { text: string; /** It replaces something of the request, by the person's own wording. */ correction: boolean }

export function saidWhileRunning(db: CoreDatabase, attemptIds: readonly string[]): RequestChange[] {
  if (!attemptIds.length) return [];
  const rows = db.all<{ eventType: string; metadata: string }>(
    `SELECT eventType, metadata FROM runtime_events WHERE domain = 'attempt' AND entityId IN (${attemptIds.map(() => '?').join(',')}) AND eventType IN ('attempt_corrected','attempt_steered') ORDER BY sequence ASC LIMIT 50`, [...attemptIds]);
  const out: RequestChange[] = [];
  for (const row of rows) {
    let meta: { messageId?: unknown; text?: unknown } = {};
    try { meta = JSON.parse(row.metadata) as typeof meta; } catch { continue; }
    const text = typeof meta.messageId === 'string' ? db.get<{ content: string }>('SELECT content FROM conversation_messages WHERE id = ?', [meta.messageId])?.content : meta.text;
    if (typeof text === 'string' && text.trim()) out.push({ text: text.trim(), correction: row.eventType === 'attempt_corrected' });
  }
  return out;
}

/** The changes as lines for a model that did not hear them. Empty when there were none. */
export function changesForModel(changes: readonly RequestChange[]): string {
  if (!changes.length) return '';
  return `SAID BY THE PERSON WHILE IT RAN, in this order (where they differ from the request, the later words count; everything they do not touch stays as it was asked):\n${changes.map((c) => `- ${c.text.replace(/\s+/g, ' ')}`).join('\n')}`;
}

/** Words with which people rename something they had asked for, or leave it out. "It should be yellow, not green" is neither. */
const TAKES_BACK = /\b(?:instead|skip|drop|leave (?:it |that |them |this )?out|forget (?:it|about|the)|only|just|rename|call(?:ed)?|named?|replace|cancel|remove|without|(?:don'?t|do not|no) (?:need|make|write|create|want|do)|statt|stattdessen|ohne|lieber|nur|umbenenn\w*|hei(?:ß|ss)en|nenn\w*|weglassen|lass|brauche? kein\w*)\b/i;
/** True when these words may have taken a named result away, or its name: then nobody can say that it is missing. */
export const mayTakeBack = (text: string): boolean => TAKES_BACK.test(text);
