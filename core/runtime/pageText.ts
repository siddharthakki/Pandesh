/**
 * A long text shown in parts: a part ends where a sentence or a line ends, it says which part of how much it is, and names the call
 * that brings the next one. Or the places where something stands, with their surroundings. Pure; used for web pages.
 */
export interface TextView { from?: unknown; find?: unknown }
export interface ShownText {
  /** What this is, for the line before the text. */
  head: string;
  shown: string;
  /** How to get what is not shown; '' when there is nothing more. */
  next: string;
}

const MAX_PLACES = 8;
const MAX_COUNTED = 1_000;
const SENTENCE_OR_LINE_END = /\n|[.!?…]["'”’»)\]]*(?=\s)|[。！？]/g;

/** Where a part that starts at `from` ends: at most `limit` characters on, after a whole sentence or line, else after a word. */
export function partEnd(text: string, from: number, limit: number): number {
  if (text.length - from <= limit) return text.length;
  const window = text.slice(from, from + limit + 1);
  let best = 0;
  for (const m of window.matchAll(SENTENCE_OR_LINE_END)) { const end = m.index + m[0].length; if (end <= limit) best = end; }
  if (best < limit / 2) best = window.lastIndexOf(' ', limit - 1) + 1;
  if (best < limit / 2) best = /[\uD800-\uDBFF]/.test(window[limit - 1]) ? limit - 1 : limit;
  return from + Math.max(1, best);
}

/** Where the surroundings of a place start: at most `limit` characters before it, at the start of a sentence or line, else of a word. */
function startBefore(text: string, at: number, limit: number): number {
  if (at <= limit) return 0;
  const window = text.slice(at - limit, at);
  const first = [...window.matchAll(SENTENCE_OR_LINE_END)].map((m) => m.index + m[0].length).find((end) => end < limit);
  const start = first ?? (window.indexOf(' ') + 1);
  return at - limit + start + (/^\s*/.exec(window.slice(start))?.[0].length ?? 0);
}

type Span = [start: number, end: number];

function phraseAt(text: string, find: string, from: number): Span[] {
  const phrase = new RegExp(find.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu');
  phrase.lastIndex = from;
  const out: Span[] = [];
  for (let m = phrase.exec(text); m && out.length < MAX_COUNTED; m = phrase.exec(text)) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** The lines that hold most of the words asked for; a word that stands everywhere counts for little. */
function wordsAt(text: string, find: string, from: number): Span[] {
  const words = [...new Set(find.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])];
  const pieces: Array<{ span: Span; has: string[] }> = [];
  const seenIn = new Map<string, number>();
  for (let start = from; start < text.length;) {
    const line = text.indexOf('\n', start);
    const end = Math.min(partEnd(text, start, 400), line < 0 ? text.length : line + 1);
    const own = new Set(text.slice(start, end).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
    const has = words.filter((w) => own.has(w));
    for (const w of has) seenIn.set(w, (seenIn.get(w) ?? 0) + 1);
    if (has.length) pieces.push({ span: [start, end], has });
    start = end;
  }
  const scored = pieces.map((p) => ({ span: p.span, score: p.has.reduce((n, w) => n + 1 / seenIn.get(w)!, 0) + p.has.length / 100 }));
  const best = Math.max(0, ...scored.map((p) => p.score));
  return scored.filter((p) => p.score >= best * 0.6).sort((a, b) => b.score - a.score).slice(0, 4).map((p) => p.span).sort((a, b) => a[0] - b[0]);
}

/**
 * The part of `text` a call asked for, in about `room` characters. `what` names the text ("the page"), `call` writes the call that asks
 * for another view of it.
 */
export function showText(text: string, view: TextView, room: number, what: string, call: (view: { from?: number; find?: string }) => string): ShownText {
  const from = Math.min(text.length, Math.max(0, Math.floor(Number(view.from)) || 0));
  const find = typeof view.find === 'string' ? view.find.trim().slice(0, 200) : '';
  const total = text.length;
  if (find) {
    const exact = phraseAt(text, find, from);
    const places = exact.length ? exact : wordsAt(text, find, from);
    const where = from ? ` from character ${from} on` : '';
    if (!places.length) return { head: `"${find}" was not found in the text of ${what}${where} (${total} characters).`, shown: '', next: `Try another word, or read on: ${call({ from: from || 0 })}.` };
    const around = Math.min(400, Math.max(100, Math.floor(room / Math.min(places.length, MAX_PLACES) / 2) - 60));
    const spans: Span[] = [];
    let used = 0;
    let shownPlaces = 0;
    for (const [start, end] of places) {
      const last = spans[spans.length - 1];
      const a = Math.max(startBefore(text, start, around), last?.[1] ?? 0);
      const b = Math.max(partEnd(text, Math.min(end, total), around), last?.[1] ?? 0);
      if (spans.length && (used + (b - a) + 30 > room || spans.length >= MAX_PLACES)) break;
      if (last && a <= last[1]) last[1] = b; else spans.push([a, b]);
      used += b - a + 30;
      shownPlaces += 1;
    }
    const left = places.length - shownPlaces;
    const count = `${places.length}${places.length >= MAX_COUNTED ? ' or more' : ''} place${places.length === 1 ? '' : 's'}`;
    return {
      head: exact.length ? `"${find}" stands in ${count} of the text of ${what}${where} (${total} characters)${left > 0 ? `; the first ${shownPlaces} are shown` : ''}.`
        : `"${find}" does not stand on ${what} in these words${where}. The places with most of the words (of ${total} characters):`,
      shown: spans.map(([a, b]) => { let at = a; let cut = Math.min(b, a + room); if (at > 0 && /[\uDC00-\uDFFF]/.test(text[at])) at += 1; if (cut > at && /[\uD800-\uDBFF]/.test(text[cut - 1])) cut -= 1; return `[at character ${a}]\n${text.slice(at, cut).trim()}`; }).join('\n\n'),
      next: `${left > 0 && exact.length ? `The other places: ${call({ find, from: places[shownPlaces][0] })}. ` : ''}More around a place: ${call({ from: spans[0][0] })}.`,
    };
  }
  if (from >= total && total > 0) return { head: `There is nothing from character ${from} on: the text of ${what} has ${total} characters.`, shown: '', next: '' };
  const to = partEnd(text, from, Math.max(200, room));
  if (from === 0 && to === total) return { head: `The text of ${what}, all of it (${total} characters):`, shown: text, next: '' };
  return {
    head: `The text of ${what}, characters ${from} to ${to} of ${total}.${to < total ? ` This is NOT the whole text.` : ` This is the end of the page text.`}`,
    shown: text.slice(from, to).trimEnd(),
    next: to < total ? `${total - to} characters follow that you have not seen. The next part: ${call({ from: to })}. To look for something in all of it: ${call({ find: '<words>' })}.` : '',
  };
}

/** As many rows as fit, and how many are left out. */
export function rowsWithin(rows: readonly string[], room: number, max = Infinity): string[] {
  const out: string[] = [];
  let used = 40;
  for (const row of rows) {
    if (out.length >= max || used + row.length + 1 > room) break;
    out.push(row); used += row.length + 1;
  }
  return out.length < rows.length ? [...out, `(${rows.length - out.length} more, not listed here)`] : out;
}
