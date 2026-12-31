/**
 * "It costs 2 euros more, so it pays for itself in about 12 days", in an answer that gives the saving as 20.83 euros a year (it is 35 days;
 * 31 December 2026). Price and saving stand in the answer, so Core divides them. It speaks only when no price of the sentence, or of the one
 * before, and no saving of the answer give the time.
 */
import { amountsIn } from './arithmeticCheck';
import { readings } from './amountsInAnswer';

export interface WrongPayback { said: string; sentence: string; price: number; perYear: number; right: string; /** Only one price and one saving: nothing to choose. */ plain: boolean }

const PAYS = /(?<!\p{L})(?:pays? (?:for )?(?:itself|themselves|back|off)|paid (?:for itself|back|off)|payback|break[- ]?even|earns? (?:itself|its (?:price|cost)) back|amorti\p{L}+|rechnet sich|macht sich bezahlt|(?:wieder )?drin)(?!\p{L})/iu;
const SPAN = /(?<![\d.,])(\d+(?:[.,]\d+)?)(?:\s?(?:-|–|to|bis)\s?(\d+(?:[.,]\d+)?))?[\s*_]*(days?|weeks?|months?|years?|tagen?|wochen?|monate?n?|jahre?n?)(?!\p{L})/giu;
const YEARS = (unit: string): number => (/^(?:day|tag)/i.test(unit) ? 1 / 365 : /^(?:week|woche)/i.test(unit) ? 7 / 365 : /^mon/i.test(unit) ? 1 / 12 : 1);
const EACH = /^[\s*_)]*(?:(?:\/|per|a|each|every|pro|im|jedes|je)\s?(year|yr|annum|month|jahr|monat)|(annually|yearly|jährlich))(?!\p{L})/iu;
const SAVES = /(?<!\p{L})(?:sav\p{L}+|cheaper|less|spar\p{L}+|erspar\p{L}+|weniger|günstiger)(?!\p{L})/iu;
const told = (years: number): string => (years < 0.17 ? `${Math.round(years * 365)} days` : years < 2 ? `${Math.round(years * 12)} months` : `${Math.round(years * 10) / 10} years`);

export function wrongPaybacks(answer: string): WrongPayback[] {
  const text = answer.replace(/```[\s\S]*?```/g, ' '); if (!PAYS.test(text) || text.length > 40_000) return [];
  const sentences = text.split('\n').flatMap((l) => l.split(/(?<=[.!?])\s+(?=[\p{Lu}*])/u)); const savings: number[] = []; const isSaving = new Set<string>();
  for (const s of sentences) for (const a of amountsIn(s)) {
    const each = EACH.exec(s.slice(a.index + a.raw.length)); if (!each) continue; isSaving.add(`${s}|${a.index}`);
    if (SAVES.test(s)) savings.push(readings(a.numberText)[0]! * (/^(?:month|monat)/i.test(each[1] ?? '') ? 12 : 1));
  }
  if (!savings.length) return [];
  const out: WrongPayback[] = [];
  sentences.forEach((s, i) => {
    if (!PAYS.test(s) || /\?\W*$/.test(s)) return;
    const prices = [s, sentences[i - 1] ?? ''].map((x) => amountsIn(x).filter((a) => !isSaving.has(`${x}|${a.index}`)).map((a) => readings(a.numberText)[0]!).filter((n) => n > 0)).find((p) => p.length) ?? [];
    if (!prices.length) return;
    for (const m of s.matchAll(SPAN)) {
      if (EACH.test(s.slice(m.index! + m[0].length)) || Math.abs(m.index! - s.search(PAYS)) > 90) continue;
      const from = Number(m[1]!.replace(',', '.')) * YEARS(m[3]!); const to = m[2] ? Number(m[2].replace(',', '.')) * YEARS(m[3]!) : from;
      const ways = prices.flatMap((p) => savings.map((v) => ({ p, v, years: p / v })));
      if (ways.some((w) => w.years >= from * 0.8 && w.years <= to * 1.25)) continue;
      const w = ways[0]!; out.push({ said: m[0].replace(/[*_]/g, '').trim(), sentence: s.trim().slice(0, 400), price: w.p, perYear: w.v, right: told(w.years), plain: new Set(prices).size === 1 && new Set(savings).size === 1 });
      break;
    }
  });
  return out.slice(0, 3);
}
const n = (v: number): string => String(Math.round(v * 100) / 100);
export const paybackRepairPrompt = (answer: string, wrong: readonly WrongPayback[]): string => `Your answer:\n<<<\n${answer}\n>>>\n\nPandesh divided the price by the saving, and the time does not fit:\n${wrong.map((w) => `- "${w.said}" in: ${w.sentence}\n  ${n(w.price)} at a saving of ${n(w.perYear)} a year is ${w.right}`).join('\n')}\n\nWrite the answer again with only this time put right, and what follows from it. If it is about another price or saving, name both beside it. Everything else stays as it is, with its figures, links and marks. Only the answer, no remark.`;
export const paybackNote = (wrong: readonly WrongPayback[]): string | null => { const w = wrong.find((x) => x.plain); return w ? `**Checked by Pandesh — payback:** ${n(w.price)} at a saving of ${n(w.perYear)} a year is ${w.right}, not ${w.said}.` : null; };
