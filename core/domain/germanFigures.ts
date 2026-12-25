/**
 * Finding the official figure a question is about. The rows are in germanFiguresData.ts; a private collection on this PC can add more
 * (moneyTool.ts reads it). A row says its own year, and a figure of the year before is only ever shown as that.
 */
import { GERMAN_FIGURES } from './germanFiguresData';

export interface OfficialFigure {
  id: string; /** 0: a rule without a tax year. */ year: number; topic: string; label: string; value: string; rule: string; law: string; source: string;
  /** Why the row is not settled: planned, or read on one page only. */
  open?: string;
}

/** Said in nearly every row, so they choose none. */
const EVERYWHERE = new Set(['tax', 'taxes', 'rate', 'rates', 'allowance', 'allowances', 'figure', 'figures', 'amount', 'limit', 'year', 'german', 'germany', 'official', 'the', 'for', 'and', 'steuer', 'pauschale', 'how', 'much', 'what']);
export const FIGURES_AT_ONCE = 12;

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
const root = (w: string) => (w.length > 5 ? w.replace(/(?:ing|ern|en|es|e|s|n)$/, '') : w);

export interface FoundFigure extends OfficialFigure { /** The year asked for has no row of its own; this one is of the year before. */ older?: boolean }

/** The rows for a year and a subject, best first. Empty when nothing fits: the caller says so instead of naming a figure. */
export function findFigures(year: number, topic: string, extra: readonly OfficialFigure[] = []): FoundFigure[] {
  const asked = [...new Set(wordsOf(topic))]; const telling = asked.filter((w) => !EVERYWHERE.has(w)).map(root);
  const words = telling.length ? telling : asked.map(root);
  if (!words.length) return [];
  const score = (f: OfficialFigure) => {
    const label = f.label.toLowerCase(); const rest = `${f.id} ${f.topic} ${f.rule}`.toLowerCase();
    return words.reduce((sum, w) => sum + (label.includes(w) ? 3 : rest.includes(w) ? 1 : 0), 0);
  };
  const all = [...GERMAN_FIGURES, ...extra.filter((e) => !GERMAN_FIGURES.some((g) => g.id === e.id && g.year === e.year))];
  const own = all.filter((f) => f.year === year || f.year === 0);
  const has = new Set(own.map((f) => f.label));
  const older = all.filter((f) => f.year === year - 1 && f.year !== 0 && !has.has(f.label)).map((f) => ({ ...f, older: true }));
  const found: Array<{ f: FoundFigure; s: number }> = [...own, ...older].map((f) => ({ f, s: score(f) })).filter((x) => x.s > 0);
  const best = Math.max(0, ...found.map((x) => x.s));
  // A row that carries one word of the rule text is noise next to one that carries it in its name.
  return found.filter((x) => best < 3 || x.s >= 3).sort((a, b) => b.s - a.s || Number(a.f.older ?? false) - Number(b.f.older ?? false)).slice(0, FIGURES_AT_ONCE).map((x) => x.f);
}

/** The subjects there are rows for, for the model that asked without one. */
export function figureTopics(extra: readonly OfficialFigure[] = []): string[] {
  return [...new Set([...GERMAN_FIGURES, ...extra].map((f) => f.topic))].sort();
}
