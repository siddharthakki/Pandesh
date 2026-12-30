/**
 * Changing the text of an open document by what is meant: add at the end, replace this text, insert next to that text. The place
 * is worked out from the text itself, never from where the cursor happens to stand (Gemma runs 2026-12-23: a new number typed at the
 * start of the file, a line typed three times, a whole file typed in front of itself). Nothing here touches a window.
 */
export interface EditStep { action: string; text?: string; find?: string; all?: boolean; wholeWord?: boolean; after?: string; before?: string }
export const isEdit = (action: string): boolean => /^(?:append|replace|insert)_text$/.test(action);

export interface Splice { start: number; end: number; text: string }
export type EditPlan = { splices: Splice[]; expected: string; said: string } | { refusal: string };

const LF = (s: string) => s.replace(/\r\n?/g, '\n');
/** The line ending a text uses; Windows' own when it has none yet. */
export const lineEnding = (s: string): string => (s.includes('\r\n') ? '\r\n' : s.includes('\n') ? '\n' : s.includes('\r') ? '\r' : '\r\n');
const quoted = (s: string, most = 80) => `"${s.length > most ? `${s.slice(0, most)}…` : s}"`.replace(/\n/g, '\\n');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with one kind of line ending, and where each of its characters stands in the original. */
function normal(raw: string): { text: string; at: (i: number) => number } {
  if (!raw.includes('\r')) return { text: raw, at: (i) => i };
  const map: number[] = []; let text = '';
  for (let i = 0; i < raw.length; i++) { map.push(i); if (raw[i] === '\r') { text += '\n'; if (raw[i + 1] === '\n') i++; } else text += raw[i]; }
  return { text, at: (i) => (i < map.length ? map[i] : raw.length) };
}

function places(text: string, find: string, wholeWord: boolean): number[] {
  const re = new RegExp(`${wholeWord ? '(?<![\\p{L}\\p{N}_])' : ''}${esc(find)}${wholeWord ? '(?![\\p{L}\\p{N}_])' : ''}`, 'gu');
  // One slot more than a step can change: a list that fills up means there are more matches than 10000, which planEdit refuses.
  const out: number[] = []; let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < 10_001) { out.push(m.index); if (!m[0].length) break; }
  return out;
}
/**
 * "Replace every rice with potato", and "no price given" became "no ppotato given" (2026-12-23). When a word is to be replaced everywhere
 * and it stands both by itself and inside longer words, the longer words stay. Null when there is no such doubt.
 */
export function wordsLeftAlone(text: string, find: string): { inside: string[] } | null {
  if (!/^[\p{L}\p{N}_]+$/u.test(find)) return null;
  const alone = places(text, find, true); if (!alone.length) return null;
  const inside = places(text, find, false).filter((at) => !alone.includes(at)).map((at) => (/[\p{L}\p{N}_]*$/u.exec(text.slice(0, at))![0]) + (/^[\p{L}\p{N}_]*/u.exec(text.slice(at))![0]));
  return inside.length ? { inside: [...new Set(inside)] } : null;
}
const lineOf = (text: string, at: number) => ({ no: text.slice(0, at).split('\n').length, line: text.slice(text.lastIndexOf('\n', at - 1) + 1, (text.indexOf('\n', at) + 1 || text.length + 1) - 1) });

function notThere(text: string, find: string, wholeWord: boolean): string {
  const loose = places(text.toLowerCase(), find.toLowerCase(), false);
  if (loose.length) { const l = lineOf(text, loose[0]); return `${quoted(find)} is not in the document${wholeWord ? ' as a whole word' : ''}, but line ${l.no} is ${quoted(l.line)}: write "find" exactly as it stands there`; }
  const first = find.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  const near = first.length > 2 ? text.split('\n').findIndex((l) => l.toLowerCase().includes(first)) : -1;
  return `${quoted(find)} is not in the document${near >= 0 ? `; line ${near + 1} is ${quoted(text.split('\n')[near])}` : text.trim() ? `; it begins ${quoted(text.trim().slice(0, 120))}` : ', which is empty'}`;
}

/** Where the step's text goes in what the document holds now, and what the document must hold afterwards. */
export function planEdit(step: EditStep, held: string): EditPlan {
  const eol = lineEnding(held); const doc = normal(held); const text = LF(String(step.text ?? ''));
  const cut = (list: Array<{ from: number; to: number; text: string }>, said: (now: string) => string): EditPlan => {
    const splices = list.map((s) => ({ start: doc.at(s.from), end: doc.at(s.to), text: s.text }));
    let expected = held; for (const s of [...splices].reverse()) expected = expected.slice(0, s.start) + s.text.replace(/\n/g, eol) + expected.slice(s.end);
    return { splices, expected, said: said(LF(expected)) };
  };
  // An empty document has no place to stand next to: the text is simply put there.
  if (step.action === 'append_text' || (step.action === 'insert_text' && !doc.text.trim())) {
    if (!text.trim()) return { refusal: 'there is no text to add' };
    const body = text.replace(/^\n+/, '').replace(/\n+$/, '');
    const full = doc.text.length > 0; const closed = /\n$/.test(doc.text);
    // A new line of its own; a document whose last line is closed keeps it so.
    return cut([{ from: doc.text.length, to: doc.text.length, text: `${full && !closed ? '\n' : ''}${body}${closed ? '\n' : ''}` }], (now) => {
      const lines = now.replace(/\n+$/, '').split('\n'); const n = body.split('\n').length;
      return `added at the end, line ${lines.length - n + 1}${n > 1 ? ` to ${lines.length}` : ''}: ${quoted(body)}`;
    });
  }
  if (step.action === 'replace_text') {
    const find = LF(String(step.find ?? ''));
    if (!find.trim()) return { refusal: '"find" is missing: the text that is there now, exactly' };
    const spared = step.all && step.wholeWord === undefined ? wordsLeftAlone(doc.text, find) : null;
    const at = places(doc.text, find, step.wholeWord === true || spared !== null);
    if (!at.length) return { refusal: notThere(doc.text, find, step.wholeWord === true) };
    // More matches than a step can list: a plan for the first 10000 would claim a change the document does not get.
    if (at.length > 10_000) return { refusal: `${quoted(find)} is there more than 10000 times, which is more than this step can list and change at once. Give more of the text around the places you mean, or change them line by line` };
    if (at.length > 1 && !step.all) {
      // The step that would be right stands first, ready to send: told only in words, a small model sent the same step five times (2026-12-23).
      const every = JSON.stringify({ action: 'replace_text', find: step.find, text: step.text, all: true, ...(step.wholeWord ? { whole_word: true } : {}) });
      return { refusal: `${quoted(find)} is there ${at.length} times. To change every one, send ${every.length > 400 ? 'the same step with "all": true' : every}${step.wholeWord ? '' : ' (with "whole_word": true longer words are left alone)'}. To change one, give "find" more of the text around it: ${at.slice(0, 8).map((a) => { const l = lineOf(doc.text, a); return `line ${l.no} ${quoted(l.line, 60)}`; }).join('; ')}` };
    }
    if (find === text) return { refusal: '"find" and "text" are the same, so there is nothing to change' };
    return cut(at.map((a) => ({ from: a, to: a + find.length, text })), (now) => {
      let shift = 0; const lines = at.slice(0, 6).map((a) => { const l = lineOf(now, a + shift); shift += text.length - find.length; return `line ${l.no} is now ${quoted(l.line)}`; });
      return `${at.length === 1 ? 'replaced' : `replaced ${at.length} times`}: ${[...new Set(lines)].join('; ')}${spared ? `. Left alone, because ${quoted(find)} is only a part of the word there: ${spared.inside.slice(0, 5).map((w) => quoted(w)).join(', ')} ("whole_word": false changes these too)` : ''}`;
    });
  }
  const anchor = LF(String(step.after ?? step.before ?? '')); const after = step.after !== undefined;
  if (!anchor.trim()) return { refusal: '"after" or "before" is missing: the text next to which it goes, exactly as it stands there' };
  if (!text) return { refusal: 'there is no text to insert' };
  const at = places(doc.text, anchor, false);
  if (!at.length) return { refusal: notThere(doc.text, anchor, false) };
  if (at.length > 1) return { refusal: `${quoted(anchor)} is there ${at.length} times: ${at.slice(0, 8).map((a) => { const l = lineOf(doc.text, a); return `line ${l.no} ${quoted(l.line, 60)}`; }).join('; ')}. Give more of the text around the place you mean` };
  // Next to a whole line: a line of its own. Next to a part of a line: right there.
  const from = at[0]; const to = from + anchor.replace(/\n+$/, '').length;
  const whole = (from === 0 || doc.text[from - 1] === '\n') && (to >= doc.text.length || doc.text[to] === '\n');
  const put = whole ? (after ? { at: to, text: `\n${text.replace(/^\n/, '').replace(/\n$/, '')}` } : { at: from, text: `${text.replace(/^\n/, '').replace(/\n$/, '')}\n` }) : { at: after ? from + anchor.length : from, text };
  return cut([{ from: put.at, to: put.at, text: put.text }], (now) => { const l = lineOf(now, put.at + (put.text.startsWith('\n') ? 1 : 0)); return `inserted ${after ? 'after' : 'before'} ${quoted(anchor, 40)}: line ${l.no} is now ${quoted(l.line)}`; });
}

/** Whether the document holds exactly what it was to hold; a different kind of line ending counts as different when it had one. */
export function editHolds(expected: string, before: string, now: string): boolean {
  return /[\r\n]/.test(before) ? now === expected : LF(now) === LF(expected);
}
