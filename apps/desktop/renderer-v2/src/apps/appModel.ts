/** Small pure helpers for the personal-app page (parsing what a person typed, labels for messages). */
import type { AppData, AppSpec, Cell, Column, Row, RowIssue } from '../../../../../core/shared/appSpec';

/** What an input shows for a stored value. */
export function cellText(v: Cell | undefined): string {
  return v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v);
}

/**
 * What a typed value means for a column: a Cell, or undefined when it cannot be read (the page then shows the stored value
 * again). Empty text is null (the "required" check is the validator's job).
 */
export function parseCellInput(col: Column, raw: string): Cell | undefined {
  const t = raw.trim();
  if (t === '') return null;
  if (col.type === 'number') { const n = Number(t); return Number.isFinite(n) ? n : undefined; }
  if (col.type === 'bool') return t === 'true' || t === 'yes';
  return col.type === 'text' ? raw : t;
}

export const blankDraft = (columns: Column[]): Record<string, Cell> => Object.fromEntries(columns.filter((c) => !c.compute).map((c) => [c.key, c.type === 'bool' ? false : null]));

/** Empty cells stay null; the validator decides whether that is allowed. */
export function draftToRow(columns: Column[], draft: Record<string, Cell>): Row {
  const row: Row = {};
  for (const c of columns) if (!c.compute) { const v = draft[c.key]; row[c.key] = v === undefined || v === '' ? null : v; }
  return row;
}

/** The values a ref column may take: the distinct non-empty values of the referenced column (computed ones included). */
export function refChoices(spec: AppSpec, data: AppData, ref: { table: string; column: string }): string[] {
  const rows = data[ref.table] ?? [];
  const seen = new Set<string>();
  for (const r of rows) { const v = r[ref.column]; if (v !== null && v !== undefined && v !== '') seen.add(String(v)); }
  return [...seen];
}

export function issueText(issues: RowIssue[]): string {
  const first = issues.slice(0, 3).map((i) => (i.row >= 0 ? `Row ${i.row + 1}: ${i.message}` : i.message));
  return `${first.join(' ')}${issues.length > 3 ? ` (and ${issues.length - 3} more)` : ''}`;
}

const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
export const formatNumber = (n: number): string => (Number.isFinite(n) ? nf.format(n) : '–');
