/**
 * Proof for everyday work (owner priority 2026-12-22): Office files, downloads, schedules and opened apps. In 14 days of
 * production 89 turns did their work and ended "not checked", because these tools either had no read-back or never said
 * whether the thing they made is the thing asked for. A learned skill needs a VERIFIED receipt, so none of that taught anything.
 *
 * Every check here reads the RESULT (the file on disk, the stored row, the windows Windows shows), never the tool's own
 * words. `coversObjective: true` needs positive evidence against the person's own request; what cannot be judged stays
 * undefined, which keeps the turn "not checked".
 */
import * as nodeCrypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import JSZip from 'jszip';
import type { CoreDatabase } from '../db/connection';
import { getScheduledTask, type ScheduledTaskRecord } from '../domain/scheduledTasks';
import { formatZoned, zonedParts } from '../domain/timeResolution';
import { coversRequest, fileRoleInRequest, reminderObjective, requestNamesFile, verifyOfficeFile, xmlText } from './callVerifiers';
import { normalizeSheets } from './documentToolsCapability';
import { withoutPastedData } from './makeIntent';
import type { CallVerification, VerificationCheck } from './turnOutcome';

const unjudged = { detail: 'could not be judged' };
const baseName = (file: string) => file.replace(/\\/g, '/').split('/').pop() ?? '';

// ── Office files ────────────────────────────────────────────────────────────────────────────────────────────────────

/** cells: per sheet, the shown value and the formula of each filled cell by its address. */
export interface OfficeContent { text: string; numbers: number[]; slides?: number; sheets?: number; cells?: Array<Map<string, { value: unknown; formula?: string }>> }

/**
 * What the person said about single cells ("A1 Item, B2 1200, B5 with the formula =SUM(B2:B4)"). `null` as value: a cell is
 * named, but the words do not say what belongs in it. (Live 2026-12-22: a workbook with every row two lines too low held all
 * the figures and passed.)
 */
export function statedCells(requestText: string): Array<{ ref: string; value: string | null }> {
  const text = String(requestText ?? '').replace(/[^\s"'<>|*?:]+\.(?:xlsx|xlsm|csv)\b/gi, ' ');
  const out: Array<{ ref: string; value: string | null }> = [];
  const REF = /(?<![\w(:+\-*/=$.])([A-Z]{1,2}[1-9]\d{0,3})(?![\w:)+\-*/])/g;
  const at = [...text.matchAll(REF)];
  at.forEach((m, i) => {
    const rest = text.slice(m.index! + m[0].length, at[i + 1]?.index ?? text.length);
    const said = /^\s*(?:(?:is|=|:|to|should\s+be|holds?|contains?)(?=[\s"“])\s*)?(?:(?:with|has)?\s*(?:the\s+)?formula\s+)?(=[^\s,;]+|"[^"]+"|“[^”]+”|[^,;\n]*?)\s*(?:[,;\n]|\.(?:\s|$)|\band\s*$|$)/i.exec(rest)?.[1]?.replace(/^["“]|["”]$/g, '').replace(/[.]$/, '').trim();
    out.push({ ref: m[1], value: said ? said : null });
  });
  return out;
}

/** One spelling for a number written in a request or a document: "1,200", "1.200", "1200.00" -> 1200 (both readings when unclear). */
function readings(token: string): number[] {
  const plain = Number(token.replace(/,/g, ''));
  const comma = Number(token.replace(/\./g, '').replace(',', '.'));
  return [...new Set([plain, comma].filter(Number.isFinite))];
}
const NUMBER = /\d+(?:[.,]\d+)*/g;

/** The figures and quoted words the person gave, without file names, addresses, cell references and formulas. */
export function statedContent(requestText: string): { numbers: string[]; quotes: string[]; slides?: number; sheets?: number; otherStructure: boolean } {
  // Quoted and pasted text counts here on purpose: words in quotes are what the person wants to see in the file.
  let text = String(requestText ?? '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
    .replace(/(?:[A-Za-z]:[\\/]|\\\\|\.{1,2}[\\/])[^\s"'<>|*?]+/g, ' ')
    .replace(/[^\s"'<>|*?:]+\.(?:docx|xlsx|xlsm|pptx|pdf|csv|txt|md|json|png|jpe?g)\b/gi, ' ');
  const quotes = [...text.matchAll(/["“”„]([^"“”„]{2,200})["“”„]/g)].map((m) => m[1].trim()).filter(Boolean);
  text = text
    .replace(/=\s*[A-Za-z(][^\s,;]*/g, ' ')
    .replace(/\b[A-Z]{1,3}\d{1,5}(?::[A-Z]{1,3}\d{1,5})?\b/g, ' ');
  const words: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const outsideQuotes = text.replace(/["“”„][^"“”„]{2,200}["“”„]/g, ' ');
  const count = (noun: string) => { const m = new RegExp(`\\b(\\d+|two|three|four|five|six|seven|eight|nine|ten)[ -](?:\\w+[ -])?${noun}\\b`, 'i').exec(outsideQuotes); return m ? words[m[1].toLowerCase()] ?? Number(m[1]) : undefined; };
  const slides = count('slides?');
  const sheets = count('(?:work)?sheets?');
  const STRUCTURE = /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten)[ -](?:\w+[ -])?(?:pages?|rows?|columns?|charts?|sections?|chapters?|words)\b/gi;
  const otherStructure = STRUCTURE.test(outsideQuotes);
  text = text.replace(/\b\d+[ -](?:\w+[ -])?(?:slides?|(?:work)?sheets?|pages?|rows?|columns?|charts?|sections?|chapters?|words|paragraphs?|bullets?|points?)\b/gi, ' ');
  return { numbers: [...new Set(text.match(NUMBER) ?? [])], quotes: [...new Set(quotes)], ...(slides !== undefined ? { slides } : {}), ...(sheets !== undefined ? { sheets } : {}), otherStructure };
}

const flat = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();

/** True when everything countable the person gave is in the file; undefined when something is missing or cannot be counted. */
export function contentAsStated(requestText: string, content: OfficeContent): true | undefined {
  const said = statedContent(requestText);
  if (said.otherStructure) return undefined;
  if (content.cells) {
    const cells = statedCells(requestText);
    const holds = (sheet: NonNullable<OfficeContent['cells']>[number]) => cells.every(({ ref, value }) => {
      const cell = sheet.get(ref);
      if (!cell || value === null) return false;
      if (value.startsWith('=')) return formulaKey(cell.formula ?? '') === formulaKey(value);
      return typeof cell.value === 'number' ? readings(value).includes(cell.value) : flat(String(cell.value ?? '')) === flat(value);
    });
    if (cells.length && !content.cells.some(holds)) return undefined;
  }
  if (said.slides !== undefined && said.slides !== content.slides) return undefined;
  if (said.sheets !== undefined && said.sheets !== content.sheets) return undefined;
  const text = flat(content.text);
  const have = new Set([...content.numbers, ...(content.text.match(NUMBER) ?? []).flatMap(readings)]);
  if (!said.numbers.every((n) => readings(n).some((v) => have.has(v)))) return undefined;
  // A quoted file name or sheet name was already taken out; what is left was meant to be in the file.
  return said.quotes.every((q) => text.includes(flat(q))) ? true : undefined;
}

type Cell = { value: unknown; address: string };
type Book = { worksheets: Array<{ name: string; getCell(r: number, c: number): Cell; eachRow(f: (row: { eachCell(g: (cell: Cell) => void): void }) => void): void }>; getWorksheet(name: string): Book['worksheets'][number] | undefined };
async function openWorkbook(file: string): Promise<Book> {
  const mod = await import('exceljs');
  const ExcelJS = ((mod as { default?: unknown }).default ?? mod) as { Workbook: new () => Book & { xlsx: { readFile(f: string): Promise<unknown> } } };
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  return book;
}
const formulaKey = (s: string) => s.replace(/^=/, '').replace(/\s+/g, '').toLowerCase();
const plainValue = (v: unknown): unknown => (v && typeof v === 'object' && 'richText' in v ? (v as { richText: Array<{ text: string }> }).richText.map((x) => x.text).join('') : v);

/** What a saved Office file says, read from disk. */
export async function readOfficeContent(file: string): Promise<OfficeContent> {
  if (/\.xls[xm]$/i.test(file)) {
    const book = await openWorkbook(file);
    const text: string[] = []; const numbers: number[] = []; const cells: NonNullable<OfficeContent['cells']> = [];
    for (const ws of book.worksheets) {
      text.push(ws.name);
      const here = new Map<string, { value: unknown; formula?: string }>(); cells.push(here);
      ws.eachRow((row) => row.eachCell((cell) => {
        const v = plainValue(cell.value);
        const shown = v && typeof v === 'object' && 'result' in v ? (v as { result?: unknown }).result : v;
        here.set(cell.address, { value: shown, ...(v && typeof v === 'object' && 'formula' in v ? { formula: String((v as { formula: unknown }).formula) } : {}) });
        if (typeof shown === 'number') numbers.push(shown); else if (shown instanceof Date) text.push(shown.toISOString().slice(0, 10)); else if (typeof shown === 'string') text.push(shown);
      }));
    }
    return { text: `${text.join('\n')}\n${await workbookTitle(file)}`, numbers, sheets: book.worksheets.length, cells };
  }
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  const parts = /\.pptx$/i.test(file) ? slides : ['word/document.xml'];
  let text = '';
  for (const p of parts) text += `\n${xmlText(await zip.file(p)?.async('string') ?? '')}`;
  return { text, numbers: [], ...(/\.pptx$/i.test(file) ? { slides: slides.length } : {}) };
}
async function workbookTitle(file: string): Promise<string> {
  const xml = await (await JSZip.loadAsync(fs.readFileSync(file))).file('docProps/core.xml')?.async('string');
  return xmlText(/<dc:title>[\s\S]*?<\/dc:title>/.exec(xml ?? '')?.[0] ?? '');
}

const KIND_WORDS: Record<string, RegExp> = {
  '.docx': /\b(?:word|docx|word document)\b/i,
  '.xlsx': /\b(?:excel|xlsx|spreadsheet|workbook)\b/i,
  '.pptx': /\b(?:powerpoint|pptx|presentation|slides?|slide deck|deck)\b/i,
};
const ASKS_TO_MAKE = /\b(?:create|make|build|write|generate|prepare|draft|produce|put\s+(?:\S+\s+){1,8}(?:in|into))\b/i;

/** The request asks for this file by name, or (when it names no Office file) for one of this kind. */
function askedForOfficeFile(requestText: string, file: string): boolean {
  if (requestNamesFile(requestText, file)) return fileRoleInRequest(requestText, file) === 'output';
  if (/\.(?:docx|xlsx|xlsm|pptx)\b/i.test(requestText)) return false; // another file was named: not this one
  return ASKS_TO_MAKE.test(requestText) && Boolean(KIND_WORDS[path.extname(file).toLowerCase()]?.test(requestText));
}

/**
 * create_office_document: the file is opened again; every cell of a workbook must hold the value or formula the call gave
 * (texts of a document or deck are checked by verifyOfficeFile). It is what was asked for when the request asks for this
 * file and every figure and quoted text the person gave is in it.
 */
export async function verifyOfficeRequest(file: string, args: Record<string, unknown>, requestText: string, readBack?: CallVerification): Promise<CallVerification> {
  const base = readBack ?? await verifyOfficeFile(file);
  if (!base.ok) return base;
  const checks: VerificationCheck[] = [...base.checks];
  if (/\.xlsx$/i.test(file)) {
    const want = normalizeSheets(args.sheets);
    if (!('sheets' in want)) return base;
    const book = await openWorkbook(file);
    let wrong = 0; let cells = 0;
    want.sheets.forEach((sheet, i) => {
      const ws = book.worksheets[i];
      sheet.rows.forEach((row, r) => row.forEach((cell, c) => {
        if (cell === null || cell === undefined || cell === '') return;
        cells += 1;
        const got = plainValue(ws?.getCell(r + 1, c + 1).value);
        const same = typeof cell === 'object' ? Boolean(got && typeof got === 'object' && 'formula' in got && formulaKey(String((got as { formula: string }).formula)) === formulaKey(cell.formula)) : String(got ?? '') === String(cell);
        if (!same) wrong += 1;
      }));
    });
    checks.push({ name: 'cells_as_written', ok: wrong === 0, detail: wrong ? `${wrong} of ${cells} differ` : `${cells} cells` });
    if (wrong) return { ok: false, checks, detail: `${file} was saved, but ${wrong} of ${cells} cells do not hold what was written` };
  }
  if (!askedForOfficeFile(requestText, file)) return { ...base, checks };
  checks.push({ name: 'file_asked_for', ok: true });
  const stated = contentAsStated(requestText, await readOfficeContent(file));
  checks.push({ name: 'holds_what_was_stated', ok: true, ...(stated ? {} : unjudged) });
  return { ok: true, ...(stated ? { coversObjective: true } : {}), checks };
}

// ── Downloads ───────────────────────────────────────────────────────────────────────────────────────────────────────

const HTML_START = /^\s*(?:<!--[\s\S]*?-->\s*)*<(?:!doctype\s+html|html|head|body)\b/i;
const starts = (...bytes: number[]) => (b: Buffer) => bytes.every((x, i) => b[i] === x);
const zipLike = (head: Buffer, tail: Buffer) => starts(0x50, 0x4b)(head) && tail.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
const TEXT_TYPES = ['.txt', '.md', '.csv', '.json', '.xml', '.yml', '.yaml', '.log'];
const STRICT_TYPES = new Set(['.pdf', '.zip', '.docx', '.xlsx', '.pptx', '.jar', '.7z', '.gz', '.tgz', '.exe', '.msi']);
/** What the first (and last) bytes of a complete file of this type look like. */
const TYPES: Record<string, (head: Buffer, tail: Buffer) => boolean> = {
  '.pdf': (h, t) => h.subarray(0, 1024).includes('%PDF-') && t.includes('%%EOF'),
  '.png': (h, t) => starts(0x89, 0x50, 0x4e, 0x47)(h) && t.includes('IEND'),
  '.jpg': starts(0xff, 0xd8, 0xff), '.jpeg': starts(0xff, 0xd8, 0xff),
  '.gif': (h) => h.subarray(0, 4).toString('latin1') === 'GIF8',
  '.webp': (h) => h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP',
  '.zip': zipLike, '.docx': zipLike, '.xlsx': zipLike, '.pptx': zipLike, '.jar': zipLike,
  '.7z': starts(0x37, 0x7a, 0xbc, 0xaf), '.gz': starts(0x1f, 0x8b), '.tgz': starts(0x1f, 0x8b),
  '.exe': starts(0x4d, 0x5a), '.msi': starts(0xd0, 0xcf, 0x11, 0xe0),
  '.mp4': (h) => h.subarray(4, 8).toString('latin1') === 'ftyp',
  '.html': (h) => HTML_START.test(h.toString('utf8')), '.htm': (h) => HTML_START.test(h.toString('utf8')),
  ...Object.fromEntries(TEXT_TYPES.map((e) => [e, (h: Buffer) => !h.includes(0) && !HTML_START.test(h.toString('utf8'))])),
};

async function hashFile(file: string): Promise<string> {
  const hash = nodeCrypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/**
 * download_file: the saved file is read again. A file that is not of the type its name says (an error page saved as a PDF, a
 * cut-off archive) is a failed download, whatever the tool said. It is what was asked for when the request gives this very
 * address, no other file name, and either the checksum the person gave fits or the type is confirmed.
 */
export async function verifyDownload(file: string, args: { url?: unknown; sha256?: unknown }, requestText: string): Promise<CallVerification> {
  const checks: VerificationCheck[] = [];
  let size = -1;
  try { const st = fs.statSync(file); size = st.isFile() ? st.size : -1; } catch { /* missing */ }
  checks.push({ name: 'file_exists', ok: size > 0, detail: size > 0 ? `${size} bytes` : size === 0 ? 'empty' : 'missing' });
  if (size <= 0) return { ok: false, checks, detail: `${file} was reported downloaded, but reading it back found ${size === 0 ? 'an empty file' : 'no file'}` };
  const ext = path.extname(file).toLowerCase();
  const typed = TYPES[ext];
  let typeConfirmed = false;
  if (typed) {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(Math.min(size, 4096)); const tail = Buffer.alloc(Math.min(size, 66_000));
    try { fs.readSync(fd, head, 0, head.length, 0); fs.readSync(fd, tail, 0, tail.length, size - tail.length); } finally { fs.closeSync(fd); }
    const right = typed(head, tail);
    const page = !right && HTML_START.test(head.toString('utf8'));
    typeConfirmed = right;
    // A page saved as text, or a picture of another picture type, may be just what was wanted: not proven, not wrong.
    const wrong = !right && !TEXT_TYPES.includes(ext) && (page || STRICT_TYPES.has(ext));
    checks.push({ name: 'type_as_named', ok: !wrong, detail: right ? ext : wrong ? (page ? 'a web page' : 'other or incomplete content') : 'could not be confirmed' });
    if (wrong) return { ok: false, checks, detail: `${file} was saved, but its content is ${page ? 'a web page' : 'not a complete file of that type'}, not a ${ext} file` };
  }
  const expected = typeof args.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(args.sha256.trim()) ? args.sha256.trim().toLowerCase() : null;
  if (expected) {
    const match = await hashFile(file) === expected;
    checks.push({ name: 'sha256_matches', ok: match });
    if (!match) return { ok: false, checks, detail: `${file} does not have the expected SHA-256 ${expected}` };
  }
  const request = requestText.toLowerCase();
  const url = String(args.url ?? '').trim().toLowerCase();
  // The whole address, not the start of a longer one.
  const at = url ? request.indexOf(url) : -1;
  const addressGiven = at >= 0 && !/^[^\s"'<>),.;!?]/.test(request.slice(at + url.length)) && !/^[.,;!?][^\s]/.test(request.slice(at + url.length));
  const withoutUrl = requestText.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ');
  const named = withoutUrl.toLowerCase().includes(baseName(file).toLowerCase());
  const otherName = !named && /[\w-]+\.[a-z][a-z0-9]{1,4}\b/i.test(withoutUrl);
  const hashAsked = /\b[0-9a-f]{64}\b/i.exec(requestText)?.[0].toLowerCase();
  const proof = hashAsked ? expected === hashAsked : typeConfirmed && !/\b(?:sha-?256|checksum|md5|sha-?1)\b/i.test(withoutUrl);
  const asked = addressGiven && !otherName && proof;
  checks.push({ name: 'address_and_name_as_asked', ok: true, ...(asked ? {} : unjudged) });
  return { ok: true, ...(asked ? { coversObjective: true } : {}), checks };
}

// ── Schedules ───────────────────────────────────────────────────────────────────────────────────────────────────────

const DAILY = /\b(?:every\s*day|daily|each\s+day|every\s+(?:morning|evening|night|afternoon)|jeden\s+tag|täglich)\b/i;
const OTHER_RHYTHM = /\b(?:mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|weekdays?|weekends?|weekly|monthly|hourly|every\s+(?:hour|week|month|other|\d+|two|three|few)|until|except|twice)\b/i;
const CLOCK = /\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi;
const SCHEDULE_WORDS = new Set(('schedule schedules scheduled task tasks one one-time onetime time once titled title named called name use inminutes run runs automatically automation job routine '
  + 'every each day daily morning evening night afternoon today tomorrow tonight minute minutes min hour hours now then at in for am pm set up create make add it that which please two three five ten '
  // Where the task runs: the model names the selected folder, which the person does not have to say.
  + 'workspace selected user users inside same resulting needed creating').split(' '));

/** When the person asked the task to run, only when the words leave no doubt. */
export function scheduleObjective(requestText: string, nowMs: number, timeZone: string): { repeat: 'daily'; hm: string } | { repeat: 'once'; matches: (ms: number) => boolean } | null {
  const text = withoutPastedData(requestText).replace(/\b(\d+|an?|one|two|three|four|five|ten|fifteen|twenty|thirty)\s+(minutes?|hours?)\s+from\s+now\b/gi, 'in $1 $2').replace(/\binMinutes:?\s*\d+/gi, ' ');
  if (DAILY.test(text)) {
    if (OTHER_RHYTHM.test(text)) return null;
    const clocks = [...text.matchAll(CLOCK)];
    if (clocks.length !== 1) return null;
    const [, h12, m12, half, h24, m24] = clocks[0];
    const hour = h12 ? (Number(h12) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0) : Number(h24);
    if (h12 && (Number(h12) < 1 || Number(h12) > 12)) return null;
    return { repeat: 'daily', hm: `${String(hour).padStart(2, '0')}:${m12 ?? m24 ?? '00'}` };
  }
  if (OTHER_RHYTHM.test(text)) return null;
  const once = reminderObjective(text, nowMs, timeZone);
  if (!once) return null;
  if (once.kind === 'instant') return { repeat: 'once', matches: (ms) => Math.abs(ms - Date.parse(once.utc!)) <= (once.toleranceMs ?? 60_000) };
  return { repeat: 'once', matches: (ms) => { const p = zonedParts(ms, timeZone); return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` === once.hm; } };
}

/**
 * schedule_task: the row is read back. It must be switched on, hold the title, instruction and time of the call, and run in
 * the future. It is what was asked for when the request's own words give the time and what to do; a clearly different time
 * is reported as stored but not as asked. Nothing is removed.
 */
export function verifySchedule(db: CoreDatabase, id: string, call: { title: string; instruction: string; dailyTime?: string; runAt?: string }, requestText: string, nowMs: number = Date.now(), workspaceRoot: string | null = null): CallVerification {
  const checks: VerificationCheck[] = [];
  let row: ScheduledTaskRecord | null = null;
  try { row = getScheduledTask(db, id); } catch { row = null; }
  checks.push({ name: 'row_exists', ok: Boolean(row), detail: id });
  if (!row) return { ok: false, checks, detail: `schedule ${id} was reported created, but reading it back found nothing` };
  const next = Date.parse(row.nextRunAt);
  const at = zonedParts(next, row.timezone);
  const local = `${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')}`;
  checks.push({ name: 'switched_on', ok: row.enabled });
  checks.push({ name: 'title_as_written', ok: row.title === call.title.trim().slice(0, 200) });
  checks.push({ name: 'instruction_as_written', ok: row.instruction === call.instruction.trim() });
  checks.push({ name: 'time_as_written', ok: call.runAt ? row.repeat === 'once' && Math.abs(next - Date.parse(call.runAt)) < 60_000 : row.repeat === 'daily' && local === row.dailyTime && row.dailyTime === String(call.dailyTime ?? '').trim().padStart(5, '0'), detail: row.nextRunAt });
  checks.push({ name: 'runs_in_the_future', ok: next >= nowMs - 60_000 });
  if (!checks.every((c) => c.ok)) return { ok: false, checks, detail: `schedule ${id} as stored does not match what the call wrote` };
  const asked = scheduleObjective(requestText, nowMs, row.timezone);
  const timeOk = !asked ? undefined : asked.repeat !== row.repeat ? false : asked.repeat === 'daily' ? asked.hm === row.dailyTime : asked.matches(next);
  checks.push({ name: 'time_as_requested', ok: timeOk !== false, ...(timeOk === undefined ? unjudged : {}) });
  if (timeOk === false) return { ok: false, coversObjective: false, checks, detail: `STORED, BUT NOT AS ASKED: the task runs ${row.repeat === 'daily' ? `every day at ${row.dailyTime}` : `once, ${formatZoned(next, row.timezone)}`}, and the request asked for ${asked!.repeat === 'daily' ? `every day at ${asked!.hm}` : 'another time'}; the schedule was not removed` };
  // A rewritten instruction that adds or drops words is not a contradiction, only not proven.
  const instruction = withoutTimeWords(workspaceRoot ? row.instruction.split(workspaceRoot).join(' ') : row.instruction);
  const what = coversRequest(withoutTimeWords(requestText), `${withoutTimeWords(row.title)} ${instruction}`, SCHEDULE_WORDS, instruction) === true;
  checks.push({ name: 'task_as_requested', ok: true, ...(what ? {} : unjudged) });
  return { ok: true, ...(what && timeOk ? { coversObjective: true } : {}), checks };
}
function withoutTimeWords(text: string): string {
  return text.replace(CLOCK, ' ').replace(/\binMinutes:?\s*\d+/gi, ' ').replace(/\b(?:in\s+)?(?:\d+|an?|one|two|three|four|five|ten|fifteen|twenty|thirty)\s+(?:minutes?|hours?)(?:\s+from\s+now)?\b/gi, ' ');
}

/** The read-back of a capability call against the person's request; the capability's own read-back when there is nothing to add. */
export async function verifyCapabilityResult(toolName: string, args: Record<string, unknown>, requestText: string, own?: CallVerification): Promise<CallVerification | undefined> {
  try {
    const output = typeof args.output === 'string' && path.isAbsolute(args.output.trim()) ? path.resolve(args.output.trim()) : '';
    if (toolName === 'create_office_document' && output) return await verifyOfficeRequest(output, args, requestText, own);
    if (toolName === 'download_file' && output) return await verifyDownload(output, args, requestText);
    if (toolName === 'operate_open_app' && own?.ok && own.coversObjective === undefined && asksOnlyToOpen(requestText, [String(args.app ?? '')])) return { ...own, coversObjective: true };
  } catch { /* a check that could not run proves nothing and contradicts nothing */ }
  return own;
}

// ── Opened apps ─────────────────────────────────────────────────────────────────────────────────────────────────────

const APP_ARTICLE = String.raw`(?:the\s+|my\s+)?`;
/**
 * The whole request is to open this app, at most with "and confirm that it is running". "Open Notepad and type hello" is
 * more than opening: a window proves only half of it.
 */
export function asksOnlyToOpen(requestText: string, names: readonly string[]): boolean {
  const text = String(requestText ?? '').trim().replace(/\s+/g, ' ');
  return names.some((n) => {
    const name = n.trim().replace(/\.exe$/i, '');
    if (name.length < 2) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
    return new RegExp(`^(?:(?:hey\\s+)?pandesh[,:]?\\s+)?(?:please\\s+|(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?(?:open|start|launch)(?:\\s+up)?\\s+${APP_ARTICLE}${escaped}(?:\\s+(?:app|application|program))?(?:\\s+for\\s+me)?`
      + String.raw`(?:\s*(?:,|\band\b|,\s*and\b)\s+(?:then\s+)?(?:confirm|check|verify|make\s+sure|tell\s+me)(?:\s+that)?(?:\s+if|\s+when)?\s+(?:it(?:'s|\s+is|\s+has)?|the\s+(?:app|window)\s+is)\s*(?:running|open(?:ed)?|up|started|there|visible)(?:\s+now)?)?(?:\s*,?\s*please)?\s*[.!?]*$`, 'i').test(text);
  });
}

/** A visible top-level window: the program that owns it (for a Store app its own program, not the shared host). */
export interface AppWindow { hwnd: number; exe: string }
export interface AppWindows { windows: AppWindow[]; front: number }

/** After opening an app: a window of its program is there that was not there before, or one came to the front. No such window is "not checked", since a slow app may still be starting. */
export function verifyAppWindow(programs: readonly string[], before: AppWindows | null, after: AppWindows | null, asked: boolean): CallVerification | undefined {
  if (!before || !after) return undefined;
  const mine = new Set(programs.map((p) => p.toLowerCase().replace(/\.exe$/, '')));
  const own = after.windows.filter((w) => mine.has(w.exe.toLowerCase().replace(/\.exe$/, '')));
  const known = new Set(before.windows.map((w) => w.hwnd));
  const fresh = own.some((w) => !known.has(w.hwnd));
  const toFront = after.front !== before.front && own.some((w) => w.hwnd === after.front);
  if (!fresh && !toFront) return undefined;
  return { ok: true, ...(asked ? { coversObjective: true } : {}), checks: [{ name: fresh ? 'new_window_of_the_app' : 'window_came_to_front', ok: true }] };
}
