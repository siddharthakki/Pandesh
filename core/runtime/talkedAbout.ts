/**
 * "What did we talk about earlier today?" Pandesh keeps every chat, and named the one thing that stood in its memory out of a day of twenty
 * (packaged app, 27 Dec 2026). The list comes from the records: when, and what the person wrote. Only on a model of this PC.
 */
import type { CoreDatabase } from '../db/connection';

const ASKS = /\b(?:what|which\s+(?:things?|topics?))\b[^.?!]{0,30}\b(?:we|i|you)\b[^.?!]{0,20}\b(?:talk(?:ed|ing)?\s+about|discuss(?:ed)?|chat(?:ted)?\s+about|ask(?:ed)?\s+(?:you|me)|do|did)\b[^.?!]*\b(?:today|yesterday|earlier|this\s+(?:morning|afternoon|evening|week)|last\s+(?:time|night|week)|before|so\s+far)\b|\b(?:worüber|wovon|was)\b[^.?!]{0,20}\b(?:haben\s+wir|habe\s+ich)\b[^.?!]*\b(?:heute|gestern|vorhin|zuletzt|letzte\s+(?:woche|mal)|letztes\s+mal)\b/i;
/** What Pandesh or the person did in files or on the PC has its own report; a named subject is searched for. */
const TALK = /\b(?:talk|discuss|chat|ask|gesprochen|geredet|gefragt|unterhalten|besprochen)/i;

export function asksWhatWasSaid(text: string): boolean { return ASKS.test(text) && TALK.test(text); }

export function talkedAboutFact(db: CoreDatabase, text: string, conversationId: string | null, now = new Date(), timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string | null {
  if (!asksWhatWasSaid(text)) return null;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit' });
  const today = day.format(now); const yesterday = day.format(new Date(now.getTime() - 86_400_000));
  const week = /\bweek|woche/i.test(text); const last = /\blast\s+time|before\b|zuletzt|letztes\s+mal/i.test(text);
  const wanted = /\byesterday|last\s+night|gestern/i.test(text) ? yesterday : today;
  const rows = db.all<{ message: string; createdAt: string; conversationId: string }>(
    `SELECT currentMessage AS message, createdAt, conversationId FROM requests WHERE conversationId IS NOT NULL AND conversationId != ? AND createdAt >= ?
       AND COALESCE(clientId, '') NOT LIKE 'core:%' AND COALESCE(routeReason, '') NOT IN ('m38_capability_dispatch','background_task_resumption','mission','delegation')
       AND NOT EXISTS (SELECT 1 FROM agent_handoffs h WHERE h.childRequestId = requests.id) ORDER BY createdAt DESC LIMIT 300`,
    [conversationId ?? '', new Date(now.getTime() - 8 * 86_400_000).toISOString()]);
  const chats = new Map<string, typeof rows>();
  for (const r of rows) { if (!week && !last && day.format(new Date(r.createdAt)) !== wanted) continue; const c = chats.get(r.conversationId) ?? []; c.unshift(r); chats.set(r.conversationId, c); }
  const shown = [...chats.values()].slice(0, last ? 3 : 25).reverse();
  const span = last ? 'the last chats' : week ? 'the last seven days' : wanted === today ? 'today' : 'yesterday';
  if (!shown.length) return `THE PERSON'S OTHER CHATS (${span}), from Pandesh's records: none. Say so.`;
  const lines = shown.map((c) => `- ${week || last ? `${day.format(new Date(c[0].createdAt))} ` : ''}${clock.format(new Date(c[0].createdAt))}: ${c.slice(0, 4).map((m) => `"${m.message.replace(/\s+/g, ' ').slice(0, 90)}"`).join(', then ')}${c.length > 4 ? ` and ${c.length - 4} more` : ''}`);
  return `THE PERSON'S OTHER CHATS (${span}), complete from Pandesh's records, by when they began and what the person wrote. Answer from this list; no tool is needed. Group them into a few subjects in plain words, not one line each when there are many:\n${lines.join('\n')}`;
}
