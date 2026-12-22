/** The formulas of one sheet in few lines: a formula filled down a column is one line, "F2:F201 =VLOOKUP(C2,Customers!A:C,2,FALSE)". */
const MAX_LINES = 40;
const MAX_PER_COLUMN = 6;
const MAX_FORMULA_CHARS = 300;
const REF = /(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\w(])/gi;

const column = (n: number): string => { let s = ''; for (let c = n; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
/** The same text for every cell a formula was filled down to: rows count from the cell itself, text in quotes stays. */
const pattern = (formula: string, row: number): string => formula.split('"')
  .map((part, i) => (i % 2 ? part : part.replace(REF, (_m, _c, letters: string, fixed: string, r: string) => `${letters}${fixed ? `$${r}` : `[${Number(r) - row}]`}`))).join('"');

export class FormulaPatterns {
  private readonly runs = new Map<number, Array<{ from: number; to: number; formula: string; key: string }>>();
  add(row: number, col: number, formula: string): void {
    const key = pattern(formula, row);
    const list = this.runs.get(col) ?? [];
    const last = list[list.length - 1];
    if (last && last.key === key && last.to === row - 1) last.to = row; else list.push({ from: row, to: row, formula, key });
    this.runs.set(col, list);
  }
  lines(): string[] {
    const out: string[] = [];
    let left = 0;
    for (const [col, runs] of [...this.runs].sort((a, b) => a[0] - b[0])) {
      const name = column(col);
      const line = (r: { from: number; to: number; formula: string }) => {
        const text = r.formula.replace(/\s+/g, ' ');
        return `formula ${name}${r.from}${r.to > r.from ? `:${name}${r.to}` : ''} =${text.length > MAX_FORMULA_CHARS ? `${text.slice(0, MAX_FORMULA_CHARS)}…` : text}`;
      };
      // A column where nearly every cell has its own formula gets its longest runs and one example of the rest.
      const kept = runs.length <= MAX_PER_COLUMN ? runs : [...runs].filter((r) => r.to > r.from).sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, 3).sort((a, b) => a.from - b.from);
      const lines = kept.map(line);
      if (kept.length < runs.length) { const rest = runs.filter((r) => !kept.includes(r)); lines.push(`${line(rest[0])} and ${rest.length - 1} other formulas in column ${name}`); }
      if (out.length + lines.length > MAX_LINES) { left += 1; continue; }
      out.push(...lines);
    }
    if (left) out.push(`[the formulas of ${left} more columns are not listed]`);
    return out;
  }
}
