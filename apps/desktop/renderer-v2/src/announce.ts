/**
 * What a screen reader hears when a chat reply has finished. The streamed tokens and the running timer are not in a
 * live region; this says each finished reply once. Opening another chat or reloading one says nothing.
 */
export type ReplySeen = { conv: string | null | undefined; id: string | null };

const SPOKEN_LIMIT = 1200;

/** The reply as plain words: Markdown marks removed, links reduced to their text, long replies cut with a note. */
export function spokenText(markdown: string): string {
  const plain = markdown
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > SPOKEN_LIMIT ? `${plain.slice(0, SPOKEN_LIMIT).replace(/\s+\S*$/, '')}… (the rest is in the conversation)` : plain;
}

/**
 * Compares the newest assistant message with the one seen before. Text only when the same chat gained a new reply,
 * or when a reply is awaited from a message sent here (a new chat gets its id with that first reply). The first load
 * of a chat, a switch to another chat and a reload with nothing new all give no text.
 */
export function replyToAnnounce(before: ReplySeen | null, conv: string | null | undefined, messages: ReadonlyArray<{ id: string; role: string; content: string }>, awaitingReply = false): { seen: ReplySeen; text: string | null } {
  let last: { id: string; content: string } | null = null;
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'assistant') { last = messages[i]; break; }
  const seen: ReplySeen = { conv, id: last?.id ?? null };
  if (!before || !last || (before.conv === conv && before.id === last.id)) return { seen, text: null };
  if (before.conv !== conv && !awaitingReply) return { seen, text: null };
  const words = spokenText(last.content);
  return { seen, text: words ? `Pandesh replied: ${words}` : null };
}
