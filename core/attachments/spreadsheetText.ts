/**
 * An Excel workbook (.xlsx, .xlsm) as text: the one reader for local files, attachments and Google Drive.
 *
 * Data only: saved values and saved formula results. Nothing is calculated, no macro is looked at, no link is followed.
 * Before the rows of a sheet stand its formulas, one line for a formula that was filled down. Rows keep their Excel numbers. Whatever is left out of a large workbook is named in the text itself.
 */
import * as fs from 'node:fs/promises';
import { FormulaPatterns } from './formulaPatterns';
import { DAMAGED_WORKBOOK, OLE_MAGIC, PASSWORD_PROTECTED } from './spreadsheetKind';

/** Reading blocks Core for about 80 ms per unpacked MB (measured 2026-12-22), and a small zip can unpack to anything. */
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 100;
const MAX_CELL_CHARS = 1_000;
/** Under the 2,000,000 characters documentExtraction keeps, so the note about what was cut is never cut itself. */
const MAX_TEXT_CHARS = 1_800_000;
/** Parts of a workbook that hold no cell values; rules over whole columns make them very slow to read. */
const IGNORED_PARTS = ['dataValidations', 'conditionalFormatting', 'drawing', 'legacyDrawing', 'picture', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'extLst'];

/** The person reads this message: it says what is wrong with the file, not what a library reported. */
export class SpreadsheetError extends Error {
  constructor(message: string) { super(message); this.name = 'SpreadsheetError'; }
}

/** What the zip says it unpacks to; null when its directory cannot be read. */
function unpackedBytes(zip: Buffer): number | null {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) return null;
    total += zip.readUInt32LE(at + 24);
    at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return total;
}

const two = (n: number) => String(n).padStart(2, '0');
/** Excel keeps no time zone; exceljs hands the wall-clock time over as UTC. Before 1900 it is a time of day without a date. */
function dateText(d: Date): string {
  if (Number.isNaN(d.getTime())) return '(not a date)';
  const seconds = d.getUTCSeconds() ? `:${two(d.getUTCSeconds())}` : '';
  const time = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}${seconds}`;
  if (d.getUTCFullYear() < 1900) return time;
  const day = d.toISOString().slice(0, 10);
  return time === '00:00' ? day : `${day} ${time}`;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return dateText(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'object') {
    const o = v as { text?: unknown; result?: unknown; error?: unknown; formula?: unknown; sharedFormula?: unknown; richText?: Array<{ text?: string }> };
    if (Array.isArray(o.richText)) return cellText(o.richText.map((r) => r.text ?? '').join(''));
    if (o.result !== undefined && o.result !== null) return cellText(o.result);
    if (typeof o.error === 'string') return o.error;
    // Written by a program that did not calculate it: an empty cell here would read as "no value".
    if (typeof o.formula === 'string') return cellText(`(formula =${o.formula}, no saved result)`);
    if (typeof o.sharedFormula === 'string') return '(formula, no saved result)';
    if (o.text !== undefined) return cellText(o.text);
    return '';
  }
  // Excel keeps 15 significant digits: 94.95, not the 94.94999999999999 the file holds.
  const text = (typeof v === 'number' ? String(Number(v.toPrecision(15))) : String(v)).replace(/[\t\r\n]+/g, ' ');
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}… [${text.length - MAX_CELL_CHARS} more characters]` : text;
}

/** One text per sheet. Throws SpreadsheetError with a plain reason. */
export async function readSpreadsheet(file: string): Promise<string[]> {
  const bytes = await fs.readFile(file);
  if (bytes.subarray(0, 8).equals(OLE_MAGIC)) {
    throw new SpreadsheetError(bytes.includes(Buffer.from('EncryptedPackage', 'utf16le')) ? PASSWORD_PROTECTED : 'this is an old .xls workbook under a new name. Save it in Excel as .xlsx, then try that file');
  }
  const unpacked = unpackedBytes(bytes);
  if (unpacked === null) throw new SpreadsheetError(DAMAGED_WORKBOOK);
  if (unpacked > MAX_UNPACKED_BYTES) throw new SpreadsheetError(`the workbook holds ${Math.round(unpacked / 1024 / 1024)} MB of data; more than ${MAX_UNPACKED_BYTES / 1024 / 1024} MB is not read. Save the sheet you need as its own file, or as CSV`);
  const mod = await import('exceljs');
  const ExcelJS = (mod as unknown as { default?: typeof mod }).default ?? mod;
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(bytes as never, { ignoreNodes: IGNORED_PARTS } as never);
  } catch { throw new SpreadsheetError(DAMAGED_WORKBOOK); }
  if (workbook.worksheets.length === 0) throw new SpreadsheetError(DAMAGED_WORKBOOK);

  const out: string[] = [];
  let used = 0;
  for (const sheet of workbook.worksheets) {
    const rows: string[] = []; const formulas = new FormulaPatterns();
    let total = 0; let first = 0; let last = 0; let shownTo = 0; let widest = 0; let full = false;
    sheet.eachRow({ includeEmpty: false }, (row, number) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: false }, (cell, column) => {
        // A merged area repeats its value in every cell; only the first one really holds it.
        const text = cell.isMerged && cell.master !== cell ? '' : cellText(cell.value);
        if (text) cells[column - 1] = text;
        if (text && column <= MAX_COLUMNS && cell.formula) formulas.add(number, column, cell.formula);
      });
      if (!cells.length) return;
      total += 1; first ||= number; last = number; widest = Math.max(widest, cells.length);
      if (full) return;
      const line = `row ${number}: ${Array.from(cells.slice(0, MAX_COLUMNS), (c) => c ?? '').join('\t')}`;
      if (rows.length >= MAX_ROWS || used + line.length > MAX_TEXT_CHARS) { full = true; return; }
      rows.push(line); used += line.length + 1; shownTo = number;
    });
    const left: string[] = [];
    if (rows.length < total) left.push(`${total - rows.length} of ${total} rows (${shownTo ? `everything after row ${shownTo}` : 'all of them'})`);
    if (widest > MAX_COLUMNS) left.push(`every column after the first ${MAX_COLUMNS} (the sheet has ${widest})`);
    out.push([
      `## Sheet: ${sheet.name}${sheet.state && sheet.state !== 'visible' ? ' (hidden in Excel)' : ''}${total ? ` (rows ${first}-${last}, ${widest} column${widest === 1 ? '' : 's'})` : ' (empty)'}`,
      ...(left.length ? [`[NOT SHOWN: ${left.join('; ')}. Do not count or add up this sheet from this text.]`] : []),
      ...formulas.lines(), ...rows, '',
    ].join('\n'));
  }
  return out;
}

/** Every sheet as one text. */
export async function xlsxToText(file: string): Promise<string> {
  return (await readSpreadsheet(file)).join('\n');
}

/** For a read that shows a part of the lines: what is still missing and where each sheet starts. '' when nothing is. */
export function restOfWorkbook(lines: readonly string[], end: number): string {
  if (end >= lines.length) return '';
  const starts = lines.flatMap((l, i) => (l.startsWith('## Sheet: ') ? [`${l.slice(10).replace(/ \([^()]*\)$/, '')} from line ${i + 1}`] : []));
  return `\n[NOT SHOWN YET: lines ${end + 1}-${lines.length}. Sheets: ${starts.slice(0, 40).join('; ')}. Read on with startLine and endLine before you count or add up.]`;
}
