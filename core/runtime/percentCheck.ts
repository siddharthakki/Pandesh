/**
 * A percentage in an answer that its own two figures contradict: "3.4 kWh per load; a modern one 1.75 kWh. That's roughly a 75% cut" (it is 49),
 * "655 kWh, about 60% more than the 215 to 240 of the summer" (it is some 180), both from the everyday trial of 31 December 2026.
 * Core works the change out from the figures that stand in the same sentence or the one before. It speaks only when no two of them give the
 * percentage, and when the percentage stands in nothing that was read or told.
 */
import { NUMBER, readings } from './amountsInAnswer';

export interface WrongPercent { /** As written: "75%". */ said: string; sentence: string; up: boolean; /** The changes the figures do give, biggest pair first. */ pairs: Array<{ from: number; to: number; unit: string; percent: number }> }

const UP = String.raw`more|higher|increase|rise|jump|growth|costlier|pricier|longer|heavier|faster|mehr|höher\p{L}*|teurer|länger|schwerer|schneller|anstieg|zuwachs`;
const DOWN = String.raw`less|lower|fewer|cut|drop|decrease|reduction|savings?(?=\s*(?:[.,;:!?)]|$|(?:on|in|per|over|compared|vs|versus|a|each|every)\b))|saved|cheaper|shorter|lighter|discount|weniger|niedriger\p{L}*|billiger|günstiger|kürzer|leichter|gespart|ersparnis|rückgang`;
const UP_VERB = String.raw`rose|rises?|risen|rising|grew|grows?|increas\p{L}+|jump\p{L}*|climb\p{L}*|went up|up|stieg\p{L}*|steig\p{L}*|gestiegen|wuchs|erhöh\p{L}*`;
const DOWN_VERB = String.raw`sav(?:e|es|ing)|cuts?|cutting|reduc\p{L}+|drop\p{L}*|fell|falls?|fallen|decreas\p{L}+|went down|down|spar\p{L}*|sank|sink\p{L}*|gesunken|senk\p{L}*|fiel|fällt`;
const PERCENT = String.raw`(?<![\d.,–-])(\d{1,3}(?:[.,]\d{1,2})?)\s?(?:%|percent|per cent|prozent)`;
const AFTER = new RegExp(`${PERCENT}[*_]*\\s+(?:\\p{L}+\\s+)?(?:(${UP})|(${DOWN}))(?!\\p{L})`, 'giu');
const BEFORE = new RegExp(`(?<!\\p{L})(?:(${UP_VERB})|(${DOWN_VERB}))\\s+(?:\\p{L}+\\s+){0,2}?[*_~≈]*${PERCENT}`, 'giu');
const ROUGH = /(?:~|≈|\b(?:about|around|roughly|nearly|almost|some|over|approx\p{L}*|ca|etwa|rund|ungefähr|fast|gut|knapp))\.?\s*(?:an?\s+|ein\p{L}*\s+)?[\s*_]*$/iu;
const MONEY = /^(?:€|eur|euros?|\$|usd|dollars?|£|gbp|pounds?|chf|₹|inr)$/i;

/** The figures of a text with what they measure; a range gives both its ends. */
export function measured(text: string): Array<{ value: number; unit: string }> {
  const out: Array<{ value: number; unit: string; at: number; end: number }> = [];
  for (const m of text.matchAll(NUMBER)) {
    const at = m.index!; const end = at + m[0].length; const behind = text.slice(end, end + 24); const front = text.slice(Math.max(0, at - 5), at);
    if (/^\s?(?:%|percent|per cent|prozent)/i.test(behind) || /[\p{L}\[]\.?$/u.test(front.replace(/\s?(?:EUR|USD|GBP|CHF)\s?$/i, ''))) continue;
    const sign = /(€|\$|£|₹|EUR|USD|GBP|CHF)\s?$/i.exec(front)?.[1]; const word = /^\s?(€|\$|£|₹|\p{L}+)/u.exec(behind)?.[1] ?? '';
    const per = /^\s?(?:€|\$|£|₹|\p{L}*)\s?\/\s?(\p{L}+)/u.exec(behind)?.[1] ?? '';
    const base = sign || MONEY.test(word) ? 'money' : word.toLowerCase().replace(/(?<=\p{L}{3})s$/u, '');
    // "1,000" is a thousand here, unless it begins with a nought.
    const ways = readings(m[0]); out.push({ value: /^0/.test(m[0]) ? ways[0]! : Math.max(...ways), unit: base ? base + (per ? `/${per.toLowerCase()}` : '') : '', at, end });
  }
  for (let i = out.length - 2; i >= 0; i -= 1) if (!out[i].unit && /^\s?(?:[-–]|to|bis|and|und|→|->)\s?[€$£~≈]?\s?$/.test(text.slice(out[i].end, out[i + 1].at))) out[i].unit = out[i + 1].unit;
  return out.filter((n) => n.unit && Number.isFinite(n.value) && n.value > 0);
}

const change = (a: number, b: number, up: boolean): number => { const lo = Math.min(a, b); const hi = Math.max(a, b); return ((hi - lo) / (up ? lo : hi)) * 100; };

export function wrongPercents(answer: string, given = ''): WrongPercent[] {
  const told = new Set([...given.matchAll(new RegExp(PERCENT, 'giu'))].map((m) => Number(m[1].replace(',', '.'))));
  const out: WrongPercent[] = [];
  for (const line of answer.replace(/```[\s\S]*?```/g, ' ').split('\n')) {
    if (/^\s*\|/.test(line)) continue;
    const sentences = line.split(/(?<=[.!?\])*])\s+(?=[\p{Lu}*])/u);
    sentences.forEach((sentence, i) => {
      const claims = [...[...sentence.matchAll(AFTER)].map((m) => ({ p: m[1], up: Boolean(m[2]), at: m.index! })), ...[...sentence.matchAll(BEFORE)].map((m) => ({ p: m[3], up: Boolean(m[1]), at: m.index! + m[0].lastIndexOf(m[3]) }))]
        .filter((c, k, all) => all.findIndex((o) => o.at === c.at) === k);
      if (!claims.length) return;
      const own = pairsOf(measured(sentence)); const groups = own.length ? own : pairsOf(measured(`${sentences[i - 1] ?? ''} ${sentence}`));
      if (!groups.length) return;
      for (const c of claims) {
        const p = Number(c.p.replace(',', '.')); if (told.has(p)) continue;
        const rough = ROUGH.test(sentence.slice(0, c.at)); const off = rough ? Math.max(5, p * 0.12) : Math.max(1.5, p * 0.03);
        const pairs = groups.map((g) => ({ from: c.up ? Math.min(g.a, g.b) : Math.max(g.a, g.b), to: c.up ? Math.max(g.a, g.b) : Math.min(g.a, g.b), unit: g.unit, percent: change(g.a, g.b, c.up) }));
        if (pairs.some((g) => Math.abs(g.percent - p) <= off)) continue;
        out.push({ said: `${c.p}%`, sentence: sentence.trim().slice(0, 400), up: c.up, pairs: pairs.sort((x, y) => Math.abs(y.from - y.to) / Math.max(y.from, y.to) - Math.abs(x.from - x.to) / Math.max(x.from, x.to)).slice(0, 6) });
      }
    });
  }
  return out.slice(0, 6);
}
function pairsOf(all: ReadonlyArray<{ value: number; unit: string }>): Array<{ a: number; b: number; unit: string }> {
  const out: Array<{ a: number; b: number; unit: string }> = [];
  for (let i = 0; i < all.length; i += 1) for (let j = i + 1; j < all.length; j += 1) if (all[i].unit === all[j].unit && all[i].value !== all[j].value) out.push({ a: all[i].value, b: all[j].value, unit: all[i].unit });
  return out;
}

const nameUnit = (u: string): string => u.replace('money', 'in money'); const short = (n: number): string => String(Math.round(n * 100) / 100); const whole = (n: number): string => String(n < 10 ? Math.round(n * 10) / 10 : Math.round(n));
export function percentRepairPrompt(answer: string, wrong: readonly WrongPercent[]): string {
  return `Your answer:\n<<<\n${answer}\n>>>\n\nPandesh worked the percentages out from the figures beside them, and these do not fit:\n${wrong.map((w) => `- "${w.said}" in: ${w.sentence}\n  ${w.pairs.map((p) => `from ${short(p.from)} to ${short(p.to)} (${nameUnit(p.unit)}) is ${whole(p.percent)}% ${w.up ? 'more' : 'less'}`).join('; ')}`).join('\n')}\n\nWrite the answer again with only this put right, and what follows from it. Take the pair the sentence is about. If a percentage is about something else than these figures, leave it. Every other figure, name, link and mark stays as it is. Only the answer, no remark.`;
}
/** Taken only when fewer are wrong and no other figure got lost or came new. */
export function percentsBetter(before: string, after: string, wrongBefore: readonly WrongPercent[], wrongAfter: readonly WrongPercent[]): boolean {
  if (wrongAfter.length >= wrongBefore.length || after.length < before.length * 0.7 || after.length > before.length * 1.3) return false;
  const plain = (t: string): string[] => [...t.matchAll(NUMBER)].map((m) => m[0]); const said = new Set(wrongBefore.map((w) => w.said.replace('%', '')));
  const old = plain(before); const now = plain(after); const right = wrongBefore.flatMap((w) => w.pairs.map((p) => p.percent));
  return old.filter((n) => !said.has(n)).every((n) => now.includes(n)) && now.filter((n) => !old.includes(n)).every((n) => readings(n).some((v) => right.some((r) => Math.abs(r - v) <= Math.max(5, r * 0.12))));
}
/** For the person, where the model did not put it right: only the plain case with two figures. */
export function percentNote(wrong: readonly WrongPercent[], german = false): string | null {
  const w = wrong.find((x) => x.pairs.length === 1); if (!w) return null; const p = w.pairs[0];
  const de = (n: number) => short(n).replace('.', ',');
  return german ? `**Checked by Pandesh — Prozent:** Von ${de(p.from)} auf ${de(p.to)} sind es ${whole(p.percent).replace('.', ',')} % ${w.up ? 'mehr' : 'weniger'}, nicht ${w.said}.` : `**Checked by Pandesh — percentage:** from ${short(p.from)} to ${short(p.to)} is ${whole(p.percent)}% ${w.up ? 'more' : 'less'}, not ${w.said}.`;
}
