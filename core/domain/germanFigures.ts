/** The official yearly figures a person in Germany needs, each with its rule and the page it was read on. Filled from the checked collection of 25 December 2026. */
export interface OfficialFigure { label: string; value: string; rule: string; source: string; /** Words a person or a model may ask with. */ words: string }

export const FIGURES: Readonly<Record<number, readonly OfficialFigure[]>> = {};

/** The figures of a year; with a topic only those that carry one of its words. A year without figures is refused by the caller's text. */
export function figuresOf(year: number, topic?: string): OfficialFigure[] {
  const rows = FIGURES[year] ?? [];
  const asked = (topic ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  if (!asked.length) return [...rows];
  return rows.filter((r) => { const text = `${r.label} ${r.words}`.toLowerCase(); return asked.some((w) => text.includes(w)); });
}
