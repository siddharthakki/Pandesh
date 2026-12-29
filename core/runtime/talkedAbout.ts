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

/** The person means something that was spoken of before: "which one was the cheaper one again?", "the recipe from last time". */
const REFERS_BACK = /\b(?:again|once more|last time|the other day|earlier|yesterday|(?:you|we) (?:said|told|found|made|wrote|had|agreed|talked|looked|worked|calculated|compared|did)|did (?:you|we)|(?:what|which|who|where|when|how much|how many)\b[^.?!]{0,40}\bwas)\b|(?<!\p{L})(?:noch ?mal|nochmals|neulich|gestern|vorhin|letztens|letztes mal|wie war|was war|wer war|wo war|(?:hattest|hast) du|hatten wir|haben wir)(?!\p{L})/iu;
const COMMON = new Set('about again also another anything before cheaper could does done each find from give have help here into just know last like look make many more most much need next only other over please same should show some something tell than that their them then there these they thing things this those today want week were what when where which while will with would year your aber alle auch bitte dann dass deine denn diese dieser doch eine einem einen einer etwas habe haben heute kann kannst machen mehr mein meine mich nicht noch oder schon sein sind soll über unter viel wann warum welche welcher wenn wieder wird wurde'.split(' '));
const stems = (s: string): Set<string> => new Set((s.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !COMMON.has(w)).map((w) => w.replace(/(?:en|es|s|n)$/u, '').slice(0, 6)));

/** The closest earlier chat to a question that refers back, with what was asked and answered; null when none is close or this chat holds it. */
export function earlierChatFact(db: CoreDatabase, text: string, conversationId: string | null, now = new Date()): string | null {
  if (!REFERS_BACK.test(text) || asksWhatWasSaid(text)) return null;
  const wanted = stems(text); if (wanted.size < 1) return null;
  const rows = db.all<{ message: string; createdAt: string; conversationId: string }>(
    `SELECT currentMessage AS message, createdAt, conversationId FROM requests WHERE conversationId IS NOT NULL AND createdAt >= ?
       AND COALESCE(clientId, '') NOT LIKE 'core:%' AND COALESCE(routeReason, '') NOT IN ('m38_capability_dispatch','background_task_resumption','mission','delegation')
       AND NOT EXISTS (SELECT 1 FROM agent_handoffs h WHERE h.childRequestId = requests.id) ORDER BY createdAt DESC LIMIT 600`, [new Date(now.getTime() - 60 * 86_400_000).toISOString()]);
  const shared = (m: string): number => { const s = stems(m); return [...wanted].filter((w) => s.has(w)).length; };
  // Spoken of in this very chat: it is before the model already.
  if (rows.some((r) => r.conversationId === conversationId && r.message.trim() !== text.trim() && shared(r.message) > 0)) return null;
  const near = rows.filter((r) => r.conversationId !== conversationId).map((row) => ({ row, n: shared(row.message) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 12);
  // One word in common is not enough by itself ("tariffs"), but the answer may hold the other ("power/meter.csv").
  let best: { row: (typeof rows)[number]; n: number; said: Array<{ role: string; content: string }>; at: number } | null = null;
  for (const { row } of near) {
    const said = db.all<{ role: string; content: string }>(`SELECT role, content FROM conversation_messages WHERE conversationId = ? AND role IN ('user','assistant') ORDER BY seq ASC LIMIT 200`, [row.conversationId]);
    const at = said.findIndex((m) => m.role === 'user' && m.content.trim() === row.message.trim()); if (at < 0) continue;
    const n = shared(said.slice(at, at + 2).map((m) => m.content).join('\n'));
    if (n >= Math.min(2, wanted.size) && (!best || n > best.n)) best = { row, n, said, at };
  }
  if (!best) return null;
  const { said, at } = best;
  const lines = said.slice(at, at + 4).map((m) => `${m.role === 'user' ? 'They asked' : 'You answered'}: ${m.content.replace(/\s+/g, ' ').slice(0, m.role === 'user' ? 300 : 900)}`);
  return `FROM AN EARLIER CHAT with this person (${best.row.createdAt.slice(0, 16).replace('T', ' ')} UTC), the closest one to this question, from Pandesh's records:\n${lines.join('\n')}\nWhen this is what they mean, answer from it and say in a few words that it is from then. When it is not, leave it out.`;
}
