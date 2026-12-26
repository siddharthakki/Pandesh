/**
 * Amounts of money in an answer that stand in nothing the turn read, was told or calculated. After web research such figures
 * are compared with the sources; after reading mail, files or statements nothing did, so an invented fee or date looked as
 * good as a read one. Core only says which amounts it could not find; it never says that an amount is right.
 *
 * It speaks only when it is sure to have looked at the right place: the tools of the turn returned amounts, and the amount is
 * not one of them, not rounded from one, and not a plain step from them (a sum of the lines above it, a year of months, the
 * sum, difference or product of two read numbers).
 */
import { amountsIn } from './arithmeticCheck';

const NUMBER = /(?<![\w.,])\d{1,3}(?:[.,' \u00a0]\d{3})+(?:[.,]\d{1,2})?(?![\d])|(?<![\w.,])\d+(?:[.,]\d{1,4})?(?!\d)/g;
/** Every reading of a written number: "1.250" may be 1250 or 1.25. */
function readings(raw: string): number[] {
  const t = raw.replace(/[' \u00a0]/g, ''); const out = new Set<number>();
  const comma = t.lastIndexOf(','); const dot = t.lastIndexOf('.');
  if (comma < 0 && dot < 0) out.add(Number(t));
  else if (comma >= 0 && dot >= 0) out.add(Number(comma > dot ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '')));
  else { const sep = comma >= 0 ? ',' : '.'; const parts = t.split(sep); if (parts.length === 2) out.add(Number(parts.join('.'))); if (parts.slice(1).every((p) => p.length === 3)) out.add(Number(parts.join(''))); }
  return [...out].filter(Number.isFinite);
}
/** Said to be a guess by the answer itself. */
const ESTIMATE = /(?:~|≈|\b(?:about|around|roughly|approx(?:\.|imately)?|circa|ca\.?|etwa|rund|ungefähr|estimated?|geschätzt|up to|bis zu|say))[\s*_:]*$/i;
const cents = (n: number) => Math.round(n * 100);
const MAX_FOR_PAIRS = 120;

export function amountsWithoutSource(answer: string, given: { tools: string; other: string }): string[] {
  const read = amountsIn(given.tools);
  if (read.length < 2) return [];
  const known = new Set<number>();
  for (const m of `${given.tools}\n${given.other}`.matchAll(NUMBER)) for (const n of readings(m[0])) known.add(cents(n));
  const base = [...new Set(read.flatMap((a) => readings(a.numberText)))];
  const whole = new Set([...known].map((c) => Math.round(c / 100)));
  const steps = new Set<number>();
  for (const n of base) for (const f of [12, 1 / 12, 4, 0.25, 3, 1 / 3, 2, 0.5]) steps.add(cents(n * f));
  if (base.length <= MAX_FOR_PAIRS) for (const a of base) for (const b of base) { steps.add(cents(a + b)); steps.add(cents(Math.abs(a - b))); }
  const small = [...known].map((c) => c / 100).filter((n) => Number.isInteger(n) && n > 1 && n <= 400).slice(0, 200);
  if (base.length <= MAX_FOR_PAIRS) for (const a of base) for (const n of small) { steps.add(cents(a * n)); steps.add(cents(a / n)); steps.add(cents((a * n) / 100)); }
  const out: string[] = [];
  const text = answer.replace(/```[\s\S]*?```/g, ' ');
  const said: number[] = [];
  for (const a of amountsIn(text)) {
    const values = readings(a.numberText);
    const isWhole = !/[.,]\d{1,2}$/.test(a.numberText.trim());
    const ok = values.some((v) => v === 0 || known.has(cents(v)) || steps.has(cents(v)) || (isWhole && whole.has(v)) || isSumOf(said, v, isWhole) || (isWhole && [...steps].some((s) => Math.round(s / 100) === v)));
    if (!ok && !ESTIMATE.test(text.slice(Math.max(0, a.index - 24), a.index))) out.push(a.raw.trim());
    said.push(...values.slice(0, 1));
  }
  return [...new Set(out)];
}
/** The line for the person, or null. */
export function amountsNote(missing: readonly string[]): string | null {
  if (!missing.length) return null;
  const one = missing.length === 1;
  return `**Checked by Pandesh — amounts:** ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ` and ${missing.length - 6} more` : ''} ${one ? 'is' : 'are'} in nothing I read, and I did not calculate ${one ? 'it' : 'them'}. Please look at the source before you rely on ${one ? 'it' : 'them'}.`;
}
/** The amounts just before it add up to it: any run that ends right before, or the same run without the lines that are sums themselves. */
function isSumOf(said: readonly number[], v: number, isWhole: boolean): boolean {
  let sum = 0;
  for (let i = said.length - 1; i >= 0 && said.length - i <= 60; i -= 1) { sum += said[i]!; if (cents(sum) === cents(v) || (isWhole && Math.round(sum) === v)) return true; }
  const tail = said.slice(-14); const reach = new Set<number>([0]);
  for (const n of tail) for (const r of [...reach]) if (reach.size < 20_000) reach.add(r + cents(n));
  return reach.has(cents(v));
}
