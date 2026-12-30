/**
 * A CSV the user asked for must open as one table: a header and rows with the same columns (re-run M3: the model
 * wrote "---" separator lines, which a spreadsheet or parser reads as one-column rows). Returns why the text is not
 * such a table, or null when it is. Quoted fields (RFC 4180) may contain commas, quotes and line breaks.
 * The cells may be separated by commas, semicolons (usual where the decimal sign is a comma: a German Excel writes and expects them), tabs or bars.
 */
export function separatorOf(text: string): string {
  const table = text.replace(/^\uFEFF/, ''); const head = (sep: string) => parseCsvRows(table, sep)[0]?.length ?? 0;
  const known = [',', ';', '\t', '|'].filter((s) => head(s) > 1).sort((a, b) => head(b) - head(a));
  return known.find((s) => { const rows = parseCsvRows(table.trimEnd(), s); return rows.every((r) => r.length === rows[0]!.length); }) ?? known[0] ?? ',';
}
export function parseCsvRows(text: string, separator = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') { quoted = true; continue; }
    if (c === separator) { row.push(field); field = ''; continue; }
    if (c === '\r' && text[i + 1] === '\n') continue;
    if (c === '\n' || c === '\r') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Whether the first row is a line of the table already and not the names of its columns: it holds an amount where the lines below hold theirs.
 * Four right tables without column names lost their first line in the check, and were called not checked (30 December 2026).
 */
export const firstRowIsALine = (rows: readonly string[][], amountAt: number): boolean => /\d/.test(rows[0]?.[amountAt] ?? '') && !/\p{L}/u.test((rows[0]![amountAt]!).replace(/\b(?:eur|euros?|usd|gbp)\b/giu, '')) && !/^\s*(?:19|20)\d{2}\s*$/.test(rows[0]![amountAt]!);

export function csvShapeProblem(text: string): string | null {
  const separator = separatorOf(text); const rows = parseCsvRows(text.replace(/^\uFEFF/, ''), separator);
  while (rows.length > 0 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0].trim() === '') rows.pop();
  if (rows.length === 0) return 'the file has no rows';
  const width = rows[0].length;
  if (width < 2) return `the header row ("${rows[0].join(separator).slice(0, 60)}") has only one column`;
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].length !== width) {
      const shown = rows[i].join(separator).slice(0, 60);
      return `row ${i + 1} ("${shown}") has ${rows[i].length} field${rows[i].length === 1 ? '' : 's'} but the header has ${width}`;
    }
  }
  return null;
}
