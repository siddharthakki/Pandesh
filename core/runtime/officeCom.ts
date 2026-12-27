/**
 * Office through the apps themselves (2026-12-13 desktop operator brief): Word, Excel and PowerPoint driven through COM on the
 * exact document Pandesh opened, never "the active document". The operation set is adapted from Microsoft UFO2's Word, Excel
 * and PowerPoint COM executors (MIT licence, github.com/microsoft/UFO): open by full path, change, Save As a copy, close.
 *
 * What Pandesh adds around it:
 *  - the source is opened READ-ONLY and never saved; the result is always a new file (its own path), so the user's file and
 *    anything they have open stay as they were;
 *  - the app instance is Pandesh's own when the launch started a new process (Word and Excel do); PowerPoint has one process
 *    per user, so when it was already running only Pandesh's own presentation object is used and the app is never quit;
 *  - the copy is reopened read-only and read back; Core checks it against what was asked (texts and heading levels, formulas
 *    and values with an independent sum, slide titles and pictures) and that the source file is byte-for-byte unchanged;
 *  - the instance Pandesh started is quit and released; if it lingers, that pid (and only it) is ended, also on a timeout or
 *    when the user stops the turn.
 */
import { PS_APOSTROPHES } from './psQuote';
import { OLE_MAGIC, PASSWORD_PROTECTED } from '../attachments/spreadsheetKind';
import { WANTS_OPEN } from './taskCompletion';
import { spawn, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { checkExcelResult, excelOpsForWorker, excelOpsProblem } from './officeExcelOps';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import { snapshotPrograms, withLaunchLedger } from './launchLedger';

export type OfficeApp = 'word' | 'excel' | 'powerpoint';

const OFFICE_PROC: Record<OfficeApp, string> = { word: 'WINWORD', excel: 'EXCEL', powerpoint: 'POWERPNT' };
const OFFICE_LABEL: Record<OfficeApp, string> = { word: 'Word', excel: 'Excel', powerpoint: 'PowerPoint' };

/** The installed Office program for an app, from App Paths (HKLM, then HKCU), read with reg.exe's fixed query argv. */
export function officeExePath(app: OfficeApp): string | null {
  if (process.platform !== 'win32') return null;
  for (const hive of ['HKLM', 'HKCU']) {
    const r = spawnSync('reg.exe', ['query', `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${OFFICE_PROC[app]}.EXE`, '/ve'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
    const m = /REG_(?:EXPAND_)?SZ\s+(.+\.exe)\s*$/im.exec(String(r.stdout ?? ''));
    if (m) { const exe = m[1].trim().replace(/^"|"$/g, ''); if (fs.existsSync(exe)) return exe; }
  }
  return null;
}

/**
 * "Open Word and show me the edit" (round 2, 2026-12-13): the COM job quits its own instance, so nothing stayed on screen.
 * After the file is saved and checked, it is handed to Windows as a double-click would (its Office app opens it, visible,
 * for the person, and Pandesh does not touch that window again), and the window that shows it is looked for. A test run
 * records that launch, so the scratch stop closes it.
 */
export async function showInOfficeApp(app: OfficeApp, file: string, deps: { snapshot?: typeof snapshotPrograms; start?: (file: string) => void; waitMs?: number } = {}): Promise<{ shown: boolean; text: string }> {
  const proc = OFFICE_PROC[app]; const label = OFFICE_LABEL[app];
  const snap = deps.snapshot ?? snapshotPrograms;
  const base = path.basename(file).toLowerCase(); const stem = base.replace(/\.[^.]+$/, '');
  // The program itself, from Windows' App Paths registration (read-only), with the file: handing the file to its association
  // instead popped Windows' "How do you want to open this file?" for a .pptx (round 2, 2026-12-13), and that prompt then held
  // the foreground for every later run.
  let start = deps.start;
  if (!start) {
    const exe = officeExePath(app);
    if (!exe) return { shown: false, text: `NOT SHOWN: ${label} is not registered with Windows on this PC (no App Paths entry for ${proc}.EXE), so ${path.basename(file)} was not opened on the screen. Say so.` };
    start = (f: string) => { const c = spawn(exe, [f], { detached: true, stdio: 'ignore', env: createSanitizedChildEnvironment() }); c.on('error', () => undefined); c.unref(); };
  }
  const launch = start;
  const { result } = await withLaunchLedger([proc], async () => {
    launch(file);
    const deadline = Date.now() + (deps.waitMs ?? 20_000);
    while (Date.now() < deadline) {
      const w = snap([proc]).windows.find((x) => { const t = x.title.toLowerCase(); return t.includes(base) || t.startsWith(`${stem} `) || t.startsWith(`${stem}.`); });
      if (w) return w.title;
      await new Promise((r) => setTimeout(r, 500));
    }
    return null;
  }, { settleMs: 1500, snapshot: snap, source: 'office_app_edit' });
  return result
    ? { shown: true, text: `${label} is open on the screen showing ${path.basename(file)} (window "${result}"); Pandesh does not touch that window again, it is the person's to look at and close.` }
    : { shown: false, text: `NOT SHOWN: ${path.basename(file)} was handed to Windows to open, but no ${label} window showing it appeared within ${Math.round((deps.waitMs ?? 20_000) / 1000)} s. Say so; do not say it is on the screen.` };
}
/**
 * Closes the document Pandesh itself showed (showInOfficeApp) so it can be replaced by its next version: only the one whose
 * full path is this file, in the running app, without saving (it was saved and checked before it was shown). Any other
 * document and the app itself are left alone.
 * Build 326: a document that has unsaved changes (the person kept editing it on the screen) is never closed: closing it
 * without saving would throw their edits away. The result says so ('unsaved'); the caller must not replace the file then.
 * Returns 'closed' (it was open, had no unsaved changes, and is now closed), 'unsaved' (open with unsaved changes, left
 * open) or 'none' (not open, or the app is not running).
 */
export type CloseShownResult = 'closed' | 'unsaved' | 'none';
export function closeShownOfficeScript(app: OfficeApp, file: string): string {
  const progId = app === 'word' ? 'Word.Application' : app === 'excel' ? 'Excel.Application' : 'PowerPoint.Application';
  const coll = app === 'word' ? 'Documents' : app === 'excel' ? 'Workbooks' : 'Presentations';
  const close = app === 'powerpoint' ? '$d.Close()' : '$d.Close($false)';
  // [bool] because PowerPoint's Saved is a Microsoft Office tri-state number (-1 = true), which is not -eq $true in PowerShell.
  return `$ErrorActionPreference='Stop'; $f='${path.resolve(file).replace(PS_APOSTROPHES, '$&$&')}'; try { $a=[Runtime.InteropServices.Marshal]::GetActiveObject('${progId}') } catch { 'none'; exit 0 }; $hit=$false; $unsaved=$false; foreach ($d in @($a.${coll})) { if ($d.FullName -ieq $f) { if ([bool]$d.Saved -eq $true) { ${close}; $hit=$true } else { $unsaved=$true } } }; [void][Runtime.InteropServices.Marshal]::ReleaseComObject($a); if ($unsaved) { 'unsaved' } elseif ($hit) { 'closed' } else { 'none' }`;
}
export function closeShownOfficeFile(app: OfficeApp, file: string): CloseShownResult {
  if (process.platform !== 'win32') return 'none';
  const ps = closeShownOfficeScript(app, file);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8', timeout: 30_000 });
  const out = String(r.stdout ?? '');
  return /unsaved/.test(out) ? 'unsaved' : /closed/.test(out) ? 'closed' : 'none';
}

export interface OfficeOp {
  op: 'set_paragraph' | 'add_paragraph' | 'set_cell' | 'set_range' | 'append_rows' | 'fill_down' | 'number_format' | 'add_sheet' | 'rename_sheet' | 'totals_row' | 'add_slide';
  text?: string; match?: string; index?: number; heading?: number; level?: number;
  sheet?: string; cell?: string; value?: string | number | null; formula?: string; label?: string; columns?: string[];
  /** Excel: the cells of set_range, append_rows and add_sheet; the last row of fill_down; the range and code of number_format; the new name of rename_sheet. */
  rows?: unknown[]; to_row?: number; range?: string; format?: string; to?: string;
  title?: string; image?: string;
}
/** inspect: open the source read-only, read it, save nothing (output and operations empty). */
/** recalc: change nothing, let Excel calculate the source, save it as the output and read these cells back. */
export interface OfficeJob { app: OfficeApp; source?: string; output: string; operations: OfficeOp[]; visible?: boolean; inspect?: boolean; recalc?: Array<{ sheet: string; cell: string }> }
interface WordPara { index: number; text: string; style: string; level: number }
export interface ExcelCell { i?: number; sheet: string; cell: string; kind: string; formula: string; value: unknown; text: string; independentSum?: number; /** The cells a formula with several results fills, and what they show (the first ones). */ spill?: string; spillText?: string[] }
/** Formula cells that show an Excel error on one sheet: their addresses as ranges ("F151:G151,J151"), or why it was not looked at. */
export interface ExcelErrors { sheet: string; cells: string; notSearched?: boolean }
/** The cells of one operation's rows, row by row. columns: for rows given by title, the column each title stands in. */
interface ExcelBlock { i: number; sheet: string; cell: string; rows: number; cols: number; formulas: unknown[]; values: unknown[]; columns?: number[] }
interface ExcelResultCell { sheet: string; cell: string; value: unknown; text: string }
interface PptSlide { index: number; title: string; text: string; pictures: number }
export interface OfficeComResult {
  ok: boolean; app: string; steps: string[]; problems: string[]; released: boolean;
  instance: { owned: boolean; pid: number | null; sharedWithUser: boolean } | null;
  after: { paragraphs?: WordPara[]; cells?: ExcelCell[]; slides?: PptSlide[]; errors?: ExcelErrors[]; blocks?: ExcelBlock[]; fills?: Array<{ sheet: string; range: string; formula: string; uniform: boolean }>; formats?: Array<{ sheet: string; range: string; format: string; text: string }>; sheets?: Array<{ i: number; present: boolean }>; results?: ExcelResultCell[] } | null;
  /** Excel: the same search in the source, before anything was changed. */
  errorsBefore?: ExcelErrors[];
  /** Excel: formula results on the sheets the operations do not write to, before the change. */
  resultsBefore?: ExcelResultCell[];
  date1904?: boolean;
}

const EXT: Record<OfficeApp, RegExp> = { word: /\.docx$/i, excel: /\.xls[xm]$/i, powerpoint: /\.pptx$/i };
const EXT_NAME: Record<OfficeApp, string> = { word: '.docx', excel: '.xlsx', powerpoint: '.pptx' };
const SOURCE_EXT: Record<OfficeApp, RegExp> = { word: /\.(?:docx|doc|docm|rtf)$/i, excel: /\.(?:xlsx|xls|xlsm|csv)$/i, powerpoint: /\.(?:pptx|ppt|pptm)$/i };
const MAX_OPS = 40;
export { excelErrorOf } from './officeExcelOps';

export function officeAppOf(raw: unknown): OfficeApp | null {
  const v = String(raw ?? '').trim().toLowerCase().replace(/^microsoft\s+/, '');
  return v === 'word' || v === 'winword' ? 'word' : v === 'excel' ? 'excel' : v === 'powerpoint' || v === 'ppt' || v === 'powerpnt' ? 'powerpoint' : null;
}

/** One file from a .docx/.xlsx/.pptx (a zip), read synchronously; null when it is not there. Exported for tests. */
export function readZipEntrySync(file: string, entry: string): string | null {
  let buf: Buffer; try { buf = fs.readFileSync(file); } catch { return null; }
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10); let at = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && at + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(at + 10); const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28); const extra = buf.readUInt16LE(at + 30); const comment = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42); const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    if (name === entry) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      try { return (method === 0 ? data : zlib.inflateRawSync(data)).toString('utf8'); } catch { return null; }
    }
    at += 46 + nameLen + extra + comment;
  }
  return null;
}

/** A .docx's non-empty paragraphs as Word numbers them for set_paragraph (index), with style and whether it is a heading. */
export function docxParagraphs(file: string): Array<{ index: number; text: string; style: string; heading: boolean }> | null {
  const xml = readZipEntrySync(file, 'word/document.xml');
  if (xml === null) return null;
  const out: Array<{ index: number; text: string; style: string; heading: boolean }> = [];
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) {
    const text = [...m[0].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)].map((t) => t[1] ?? ' ').join('')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
    if (!text) continue;
    const style = (/<w:pStyle w:val="([^"]+)"/.exec(m[0]) ?? [])[1] ?? 'Normal';
    out.push({ index: out.length + 1, text, style, heading: /^(?:heading\d|title)$/i.test(style) || /<w:outlineLvl w:val="[0-8]"/.test(m[0]) });
  }
  return out;
}

/** "1 [Heading1] Quarterly Report Draft | 2 [Normal] This summary ..." for a refusal the model can act on. */
function paragraphListing(paras: Array<{ index: number; text: string; style: string }>): string {
  return paras.slice(0, 30).map((p) => `${p.index} [${p.style}] "${p.text.slice(0, 70)}${p.text.length > 70 ? '…' : ''}"`).join(' | ');
}

/** Which paragraph a set_paragraph picks in the source, as the worker will: the problem, or null. */
function paragraphPickProblem(op: OfficeOp, paras: Array<{ index: number; text: string; style: string; heading: boolean }>): string | null {
  if (op.heading) { const hs = paras.filter((p) => p.heading); return op.heading >= 1 && op.heading <= hs.length ? null : `there is no heading number ${op.heading} (${hs.length} heading(s))`; }
  if (op.index) return op.index >= 1 && op.index <= paras.length ? null : `there is no paragraph number ${op.index} (${paras.length} paragraphs)`;
  const m = String(op.match ?? '').trim();
  if (!m) return 'it names no paragraph';
  if (paras.filter((p) => p.text === m).length === 1) return null;
  const part = paras.filter((p) => p.text.includes(m));
  return part.length === 1 ? null : part.length === 0 ? `no paragraph contains "${m}"` : `"${m}" fits ${part.length} paragraphs`;
}

/** Hidden Office would wait for a password nobody can type (3 minutes, live run 2026-12-22): refused before a card instead. */
export function protectedProblem(file: string): string | null {
  try {
    const fd = fs.openSync(file, 'r'); const head = Buffer.alloc(8);
    try { fs.readSync(fd, head, 0, 8, 0); } finally { fs.closeSync(fd); }
    if (!head.equals(OLE_MAGIC) || !fs.readFileSync(file).includes(Buffer.from('EncryptedPackage', 'utf16le'))) return null;
  } catch { return null; }
  return `${path.basename(file)}: ${/\.xls[xm]$/i.test(file) ? PASSWORD_PROTECTED : 'the file is protected with a password. Open it in its app, save a copy without the password, then try that copy'}`;
}

/** "Food is only 380 now" is about the sheet that is there; a second file beside it was made instead (packaged app, 27 Dec 2026). */
const CHANGE_ITSELF = (source: string) => `to change ${path.basename(source)} itself, read it and write it again with create_office_document: the same "output" and overwrite: true (the version before is kept and can be undone).`;

/** Checks a job before anything runs: the problem, or null. Paths must be absolute (the caller resolves relative ones). */
export function officeJobProblem(job: OfficeJob, opts: { overwrite?: boolean } = {}): string | null {
  if (job.inspect) {
    if (!job.source || !path.isAbsolute(job.source) || !fs.existsSync(job.source)) return 'to read a file in the app, give its full path as "source"';
    if (!SOURCE_EXT[job.app].test(job.source)) return `"${path.basename(job.source)}" is not a ${job.app} file`;
    return protectedProblem(job.source);
  }
  if (!job.output || !path.isAbsolute(job.output)) return job.source ? `${CHANGE_ITSELF(job.source)} For a changed copy give the full path of the new file ("output")` : 'give the full path of the new file ("output")';
  if (!EXT[job.app].test(job.output)) return `the ${job.app} result must be a ${EXT_NAME[job.app]} file`;
  // Macros are kept, never run; a workbook without them cannot become a macro workbook, and the other way round they are lost.
  if (/\.xlsm$/i.test(job.output) && !/\.xlsm$/i.test(job.source ?? '')) return 'only a copy of a .xlsm workbook can be a .xlsm file; save this one as .xlsx';
  // A blank new document saved over an existing file loses everything in it (mission run 2026-12-13: overwrite=true with no source
  // replaced the workbook Pandesh had just written with one cell). An existing file is changed only by naming it as the source.
  if (fs.existsSync(job.output) && !job.source) return `"${path.basename(job.output)}" already exists: to change it, give it as "source" and save the result as a NEW "output"; it is never replaced by a blank document`;
  if (fs.existsSync(job.output) && !opts.overwrite) return `"${path.basename(job.output)}" already exists and was left unchanged; choose a new name (pass overwrite=true only if the person asked to replace it)`;
  if (job.source) {
    if (!path.isAbsolute(job.source)) return 'give the full path of the file to open ("source")';
    if (!fs.existsSync(job.source)) return `"${job.source}" does not exist`;
    if (!SOURCE_EXT[job.app].test(job.source)) return `"${path.basename(job.source)}" is not a ${job.app} file`;
    const locked = protectedProblem(job.source);
    if (locked) return locked;
    if (path.resolve(job.source).toLowerCase() === path.resolve(job.output).toLowerCase()) return `the result must be a new file: the source is opened read-only and never changed. ${CHANGE_ITSELF(job.source)}`;
  }
  if (!Array.isArray(job.operations) || job.operations.length === 0) return 'give at least one operation';
  if (job.app === 'excel') return excelOpsProblem(job.operations);
  if (job.operations.length > MAX_OPS) return `at most ${MAX_OPS} operations in one call`;
  for (const [i, op] of job.operations.entries()) {
    const where = `operation ${i + 1} (${op?.op ?? '?'})`;
    if (job.app === 'word') {
      if (op.op === 'set_paragraph') {
        if (typeof op.text !== 'string') return `${where} needs "text"`;
        if (!job.source) return `${where} changes an existing paragraph: give "source"`;
        // The source's own paragraphs decide which one is meant; a pick that fits none (or several) is refused with the list, before
        // Word opens (Word chat run 2026-12-13: match "Summary" fit nothing and the model added a paragraph instead of replacing it).
        const paras = /\.docx$/i.test(job.source) ? docxParagraphs(job.source) : null;
        if (paras) { const bad = paragraphPickProblem(op, paras); if (bad) return `${where}: ${bad}. Pick the paragraph by "heading" (its number among the headings), "index" or "match" (some of its exact current text). The document's paragraphs: ${paragraphListing(paras)}`; }
        else if (!op.match && !op.index && !op.heading) return `${where} needs "match" (some of the paragraph's current text), "index" or "heading"`;
      }
      else if (op.op === 'add_paragraph') { if (typeof op.text !== 'string' || !op.text.trim()) return `${where} needs "text"`; }
      else return `${where}: Word supports set_paragraph and add_paragraph`;
    } else {
      if (op.op !== 'add_slide') return `${where}: PowerPoint supports add_slide`;
      if (typeof op.title !== 'string' || !op.title.trim()) return `${where} needs "title"`;
      if (op.image !== undefined) { if (!path.isAbsolute(String(op.image)) || !fs.existsSync(String(op.image))) return `${where}: the picture "${op.image}" does not exist (full path)`; if (!/\.(?:png|jpe?g|gif|bmp)$/i.test(String(op.image))) return `${where}: the picture must be .png, .jpg, .gif or .bmp`; }
    }
  }
  return null;
}

/** "Update budget-2026.xlsx with the new rent", "take budget-2026.xlsx and replace …": the existing file is what the work is done on. */
export function changesFile(requestText: string, name: string): boolean {
  const at = requestText.toLowerCase().indexOf(name.toLowerCase());
  const before = requestText.slice(0, Math.max(0, at)).split(/[.!?:;\n]\s/).pop() ?? '';
  // "Create next.xlsx from sales.xlsx and update the rent": the new file is the old one with a change.
  const after = requestText.slice(at + name.length).split(/[.!?;\n]\s/)[0] ?? '';
  if (at >= 0 && /\b(?:from|out of|based on)\s+(?:the\s+)?(?:file\s+)?$/i.test(before) && (/\b(?:update|change|modify|adjust|replace|but)\b/i.test(after) || /\bwith\b[^]{0,60}\b(?:set|changed|raised|lowered)\s+to\b/i.test(after))) return true;
  return /\b(?:update|change|modify|adjust|replace|take|fix|correct|extend)\b(?![^]*\.(?:docx|xlsx|pptx)\b)/i.test(before);
}

/**
 * create_office_document writes a file from scratch. When the request starts from an EXISTING Word, Excel or PowerPoint file
 * ("open sales.xlsx in Excel and add a totals row"), a file rebuilt from scratch is a substitute that loses what the original
 * holds (Excel chat run 2026-12-13: office_app_edit was called wrongly, then create_office_document wrote a new workbook with
 * plain numbers and the turn was recorded complete). Returns the refusal, or null. Exported for tests.
 */
export function officeRebuildRefusal(requestText: string, workspace: string | null, outputPath?: string | null): string | null {
  const edits = /\b(?:open|opens|edit|change|update|modify|add|insert|replace|(?:set|changed|raised|lowered) to|in (?:microsoft )?(?:word|excel|powerpoint))\b/i.test(requestText);
  const found: string[] = [];
  for (const m of requestText.matchAll(/[A-Za-z]:[\\/][^\n"'<>|?*:]*?\.(?:docx|xlsx|pptx)\b|(?<![\p{L}\p{M}\w.\\/:-])[\p{L}\p{M}\w.\\/-]+\.(?:docx|xlsx|pptx)\b/giu)) {
    const raw = m[0].trim();
    const full = path.isAbsolute(raw) ? path.resolve(raw) : workspace ? path.resolve(workspace, raw) : '';
    if (full && fs.existsSync(full) && !found.includes(full)) found.push(full);
  }
  // A NEW file that only draws on an existing one ("create budget-2027.xlsx with the same categories as budget-2026.xlsx")
  // loses nothing: the existing file is not the result. It needs the call to write a file that is not there yet, the
  // request to order that file by name, and no order to open, edit or copy the existing one.
  const output = outputPath ? (path.isAbsolute(outputPath) ? path.resolve(outputPath) : workspace ? path.resolve(workspace, outputPath) : '') : '';
  const outputName = output ? path.basename(output).toLowerCase() : '';
  const named = outputName ? requestText.toLowerCase().indexOf(outputName) : -1;
  const newFile = named >= 0 && !fs.existsSync(output) && !found.some((f) => f.toLowerCase() === output.toLowerCase())
    && /\b(?:make|create|write|build|generate|draft|produce|prepare)\b/i.test(requestText.slice(0, named).split(/[.!?\n]\s/).pop() ?? '')
    && !/\b(?:open|opens|edit|copy|duplicate)\b/i.test(requestText)
    && !found.some((f) => changesFile(requestText, path.basename(f)));
  if (!found.length || !edits || newFile) {
    // A picture the request puts into a deck or document: create_office_document has no pictures, so the file would come out
    // without it (PowerPoint chat run 2026-12-13: the deck was saved without the requested picture and reported done).
    const wantsOffice = /\.(?:pptx|docx)\b|\b(?:powerpoint|presentation|slides?|deck|word document)\b/i.test(requestText);
    const pictures = [...requestText.matchAll(/[A-Za-z]:[\\/][^\n"'<>|?*:]*?\.(?:png|jpe?g|gif|bmp)\b|(?<![\w.\\/:-])[\w.\\/-]+\.(?:png|jpe?g|gif|bmp)\b/gi)]
      .map((m) => { const raw = m[0].trim(); return path.isAbsolute(raw) ? path.resolve(raw) : workspace ? path.resolve(workspace, raw) : ''; })
      .filter((p) => p && fs.existsSync(p));
    if (!wantsOffice || !pictures.length) return null;
    return `NOT DONE (refused by Pandesh Core): the request puts the picture ${pictures[0]} into the file, and create_office_document cannot place pictures. Use office_app_edit: for PowerPoint {app:"powerpoint", output:"<the file the person named>", operations:[{op:"add_slide", title, text, image:"${pictures[0]}"}, ...]} (no source makes a new deck).`;
  }
  return `NOT DONE (refused by Pandesh Core): the request starts from the existing file ${found[0]}; a file written from scratch would lose what it holds. Use office_app_edit with source "${found[0]}", output = the NEW file the person named, and only the changes as operations (Word: set_paragraph / add_paragraph; Excel: set_cell, set_range, append_rows, fill_down, number_format, add_sheet, rename_sheet, totals_row; PowerPoint: add_slide). Opening, saving and reopening are done by the tool; they are not operations.`;
}

/**
 * A "reopen to check" after an Office tool already saved the file and read it back: open_app of the bare app starts an empty
 * Word or Excel that nobody closes, and so would the file itself (mission run 2026-12-13: Excel and Word were left running after
 * the turn). A person who asked to see the result ("… and open it") gets it opened. Returns the redirection, or null. Exported for tests.
 */
export function officeReopenRefusal(toolName: string, args: Record<string, unknown>, calls: ReadonlyArray<{ tool: string; status: string; args?: unknown; result?: unknown }>, request = ''): string | null {
  if (toolName === 'open_local_file' && WANTS_OPEN.test(request)) return null;
  const done = calls.filter((c) => c.status === 'completed' && /^(?:office_app_edit|create_office_document)$/.test(c.tool) && !(c.result as { isError?: boolean } | undefined)?.isError);
  if (!done.length) return null;
  const outputs = done.map((c) => String((c.args as { output?: string } | undefined)?.output ?? '')).filter(Boolean);
  const named = String(args.name ?? args.app ?? '').trim().toLowerCase();
  const file = String(args.path ?? args.filePath ?? '').trim();
  const officeApp = /^(?:microsoft\s+)?(?:word|winword|excel|powerpoint|powerpnt)(?:\.exe)?$/.test(named);
  const officeFile = /\.(?:docx|xlsx|pptx)$/i.test(file) && outputs.some((o) => path.resolve(o).toLowerCase() === path.resolve(file).toLowerCase() || path.basename(o).toLowerCase() === path.basename(file).toLowerCase());
  if (!(toolName === 'open_app' && officeApp) && !(toolName === 'open_local_file' && officeFile)) return null;
  return `NOT DONE (redirected by Pandesh Core): ${outputs.map((o) => path.basename(o)).join(' and ')} ${outputs.length > 1 ? 'were' : 'was'} already saved and read back by ${[...new Set(done.map((c) => c.tool))].join(' / ')} in this turn; its result lists what the file holds. Opening the app again would only leave an empty window. Report those checked facts instead.`;
}

/** Why a file cannot be replaced now: the person has it open, or it is write-protected; or null. Nothing is changed. */
export function officeFileBusy(file: string): string | null {
  const name = path.basename(file);
  const tryOpen = (f: string): string | null => { try { fs.closeSync(fs.openSync(f, 'r+')); return null; } catch (e) { return (e as NodeJS.ErrnoException).code ?? 'EIO'; } };
  // Excel keeps "~$name.xlsx" open next to a file it has open; one left behind by a crash can be opened and does not count.
  const owner = path.join(path.dirname(file), `~$${name}`);
  if (fs.existsSync(owner) && tryOpen(owner) !== null) return `${name} is open in Excel. Ask the person to save and close it there, then try again`;
  const code = tryOpen(file);
  if (code === null) return null;
  return code === 'EBUSY' ? `${name} is open in Excel or another program. Ask the person to save and close it there, then try again` : code === 'EPERM' || code === 'EACCES' ? `${name} is write-protected` : `${name} cannot be opened for writing (${code})`;
}

function sha256(file: string): string | null {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; }
}

/** What the reopened copy shows against what was asked: facts and problems. Exported for tests. */
export function checkOfficeResult(job: OfficeJob, r: OfficeComResult): { facts: string[]; problems: string[] } {
  const facts: string[] = []; const problems: string[] = [];
  if (job.app === 'word') {
    const paras = r.after?.paragraphs ?? [];
    for (const op of job.operations) {
      const hit = paras.find((p) => p.text === String(op.text ?? '').trim());
      if (!hit) { problems.push(`the reopened document has no paragraph "${String(op.text).slice(0, 80)}"`); continue; }
      const wantsHeading = op.op === 'set_paragraph' ? !!op.heading : !!op.level;
      if (wantsHeading && hit.level >= 10) problems.push(`"${hit.text.slice(0, 60)}" is no longer a heading (${hit.style})`);
      else facts.push(`paragraph ${hit.index} reads "${hit.text.slice(0, 80)}" (${hit.style})`);
    }
  } else if (job.app === 'excel') {
    return checkExcelResult(job, r);
  } else {
    const slides = r.after?.slides ?? [];
    for (const op of job.operations) {
      const s = slides.find((x) => x.title === String(op.title).trim());
      if (!s) { problems.push(`no slide titled "${op.title}" in the reopened deck`); continue; }
      if (op.text && !s.text.includes(String(op.text).trim())) problems.push(`slide ${s.index} does not show "${String(op.text).slice(0, 60)}"`);
      else if (op.image && s.pictures < 1) problems.push(`slide ${s.index} has no picture`);
      else facts.push(`slide ${s.index} "${s.title}"${s.pictures ? ` with ${s.pictures} picture(s)` : ''}`);
    }
    facts.push(`${slides.length} slide(s) in the saved deck`);
  }
  return { facts, problems };
}

/** The COM worker (Windows PowerShell 5.1). It reads one job file and writes one result file. */
export const OFFICE_COM_SCRIPT = String.raw`param([string]$JobPath)
# Office COM worker for Pandesh (operation set adapted from Microsoft UFO2's Word/Excel/PowerPoint COM executors, MIT).
# Reads one job (JSON), works only on the document object it opened itself, saves a copy, reopens the copy and reports.
$ErrorActionPreference = 'Stop'
$job = Get-Content -LiteralPath $JobPath -Raw -Encoding UTF8 | ConvertFrom-Json
$res = [ordered]@{ ok = $false; app = $job.app; steps = @(); after = $null; problems = @(); instance = $null; released = $false }
$CR = [string][char]13; $BELL = [string][char]7
function Clean([string]$t) { if ($null -eq $t) { return '' } return $t.Replace($CR, '').Replace($BELL, '').Replace([string][char]11, ' ').Trim() }
function Save-Status($obj) { if ($job.statusPath) { ($obj | ConvertTo-Json -Compress) | Set-Content -LiteralPath $job.statusPath -Encoding UTF8 } }
function Release($o) { if ($null -ne $o) { try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($o) } catch {} } }

$procName = @{ word = 'WINWORD'; excel = 'EXCEL'; powerpoint = 'POWERPNT' }[$job.app]
$progId = @{ word = 'Word.Application'; excel = 'Excel.Application'; powerpoint = 'PowerPoint.Application' }[$job.app]
$before = @(Get-Process -Name $procName -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$app = $null; $doc = $null; $doc2 = $null; $security = $null; $ownedPid = $null; $owned = $false
try {
  $app = New-Object -ComObject $progId
  Start-Sleep -Milliseconds 400
  $new = @(Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
  if ($new.Count -eq 1) { $owned = $true; $ownedPid = $new[0] }
  $res.instance = [ordered]@{ owned = $owned; pid = $ownedPid; sharedWithUser = (-not $owned) }
  Save-Status @{ owned = $owned; pid = $ownedPid }
  # A cold start refuses calls while Excel still loads: wait until it says it is ready, ten seconds at most.
  if ($job.app -eq 'excel') { for ($k = 0; $k -lt 20; $k++) { try { [void]$app.Workbooks.Count; if ($app.Ready) { break } } catch {}; Start-Sleep -Milliseconds 500 } }
  # Macros of a file opened here never run (3 = disabled without asking). Started this way, Office runs them without asking
  # (checked 2026-12-22 with a workbook whose Workbook_Open writes a file).
  $security = $app.AutomationSecurity; $app.AutomationSecurity = 3
  # A password is always given when a source is opened: a protected file then fails at once instead of asking; others ignore it.

  if ($job.app -eq 'word') {
    if ($owned) { $app.Visible = [bool]$job.visible; $app.DisplayAlerts = 0 }
    if ($job.source) { $doc = $app.Documents.Open([string]$job.source, $false, $true, $false, 'x'); $res.steps += "COM: opened $($job.source) read-only in Word (document object bound by full path)" }
    else { $doc = $app.Documents.Add(); $res.steps += 'COM: new Word document' }
    function Para-Info($p, $i) { [ordered]@{ index = $i; text = (Clean $p.Range.Text); style = [string]$p.Range.Style.NameLocal; level = [int]$p.OutlineLevel } }
    function Find-Para($op) {
      $all = @(); $i = 0
      foreach ($p in $doc.Paragraphs) { $i++; $info = Para-Info $p $i; if ($info.text -ne '') { $all += ,@($p, $info) } }
      if ($op.heading) { $hs = @($all | Where-Object { $_[1].level -lt 10 }); $n = [int]$op.heading; if ($n -ge 1 -and $n -le $hs.Count) { return $hs[$n - 1] } ; return $null }
      if ($op.index) { $n = [int]$op.index; if ($n -ge 1 -and $n -le $all.Count) { return $all[$n - 1] } ; return $null }
      if ($op.match) {
        $m = [string]$op.match
        $exact = @($all | Where-Object { $_[1].text -eq $m.Trim() })
        if ($exact.Count -eq 1) { return $exact[0] }
        $part = @($all | Where-Object { $_[1].text.Contains($m.Trim()) })
        if ($part.Count -eq 1) { return $part[0] }
        if ($part.Count -gt 1) { throw "match '$m' fits $($part.Count) paragraphs; give more of its text or its index" }
      }
      return $null
    }
    foreach ($op in $job.operations) {
      if ($op.op -eq 'set_paragraph') {
        $hit = Find-Para $op
        if ($null -eq $hit) { $seen = @($doc.Paragraphs | Where-Object { (Clean $_.Range.Text) -ne '' }).Count; throw "no paragraph fits $($op | ConvertTo-Json -Compress) (Word shows $seen paragraph(s) with text$(if ($seen -eq 0) { ': it could not read this file here, so change it with create_office_document' }))" }
        $p = $hit[0]; $info = $hit[1]
        $r = $p.Range; [void]$r.MoveEnd(1, -1); $r.Text = [string]$op.text
        $res.steps += "COM: paragraph $($info.index) ($($info.style)) '$($info.text)' -> '$($op.text)'"
      } elseif ($op.op -eq 'add_paragraph') {
        $doc.Content.InsertParagraphAfter()
        $r = $doc.Paragraphs.Last.Range; $r.Text = [string]$op.text
        $lvl = [int]$op.level
        if ($lvl -ge 1 -and $lvl -le 3) { $doc.Paragraphs.Last.Range.Style = [int](-1 - $lvl) } else { $doc.Paragraphs.Last.Range.Style = [int]-1 }
        $res.steps += "COM: added paragraph '$($op.text)'" + $(if ($lvl -ge 1) { " (heading $lvl)" } else { '' })
      } else { throw "unknown Word operation '$($op.op)'" }
    }
    if ($job.inspect) { $doc2 = $doc; $doc = $null } else {
    $doc.SaveAs2([string]$job.output, 16); $res.steps += "COM: saved a copy as $($job.output)"
    $doc.Close(0); Release $doc; $doc = $null
    $doc2 = $app.Documents.Open([string]$job.output, $false, $true, $false) }
    $paras = @(); $i = 0
    foreach ($p in $doc2.Paragraphs) { $i++; $info = Para-Info $p $i; if ($info.text -ne '') { $paras += $info } }
    $res.after = [ordered]@{ paragraphs = $paras }
    $res.steps += $(if ($job.inspect) { "COM: read $($paras.Count) paragraphs (nothing changed or saved)" } else { "COM: reopened $($job.output) read-only and read $($paras.Count) paragraphs" })
    $doc2.Close(0); Release $doc2; $doc2 = $null
  }

  elseif ($job.app -eq 'excel') {
    if ($owned) { $app.Visible = [bool]$job.visible; $app.DisplayAlerts = $false }
    $events = $app.EnableEvents; $app.EnableEvents = $false
    try {
    if ($job.source) { $doc = $app.Workbooks.Open([string]$job.source, 0, $true, [Type]::Missing, 'x'); $res.steps += "COM: opened $($job.source) read-only in Excel (workbook object bound by full path)" }
    else { $doc = $app.Workbooks.Add(); $res.steps += 'COM: new Excel workbook' }
    $res.date1904 = [bool]$doc.Date1904
    # Formula2 (Excel 365) keeps formulas that give several cells; older versions have only Formula.
    $f2 = $true; try { [void]$doc.Worksheets.Item(1).Range('A1').Formula2; if ($null -eq $doc.Worksheets.Item(1).Range('A1').Formula2) { $f2 = $false } } catch { $f2 = $false }
    function Set-Formula($r, $v) { if ($f2) { $r.Formula2 = $v } else { $r.Formula = $v } }
    function Get-Formula($r) { if ($f2) { return ,$r.Formula2 } else { return ,$r.Formula } }
    function Addr($r) { return [string]$r.Address($false, $false) }
    # The formula cells that show an error, per sheet (Address gives at most 255 characters, so area by area).
    function Find-Errors($book) {
      $out = @()
      foreach ($s in $book.Worksheets) {
        if ($s.ProtectContents) { $out += [ordered]@{ sheet = $s.Name; cells = ''; notSearched = $true }; continue }
        $hit = $null; try { $hit = $s.Cells.SpecialCells(-4123, 16) } catch {}
        if ($null -eq $hit) { continue }
        $parts = @(); foreach ($a in $hit.Areas) { $parts += (Addr $a) }
        $out += [ordered]@{ sheet = $s.Name; cells = ($parts -join ',') }
      }
      return $out
    }
    # Formula results on small sheets that no operation writes to: they show whether the totals followed.
    $writes = @(); foreach ($op in $job.operations) { if ($op.sheet) { $writes += [string]$op.sheet } else { $writes += [string]$doc.Worksheets.Item(1).Name }; if ($op.to) { $writes += [string]$op.to } }
    function Read-Results($book) {
      $out = @()
      foreach ($s in $book.Worksheets) {
        if ($writes -contains $s.Name -or $s.ProtectContents) { continue }
        $hit = $null; try { $hit = $s.Cells.SpecialCells(-4123) } catch {}
        if ($null -eq $hit -or ($out.Count + $hit.CountLarge) -gt 600) { continue }
        foreach ($c in $hit.Cells) { $out += [ordered]@{ sheet = $s.Name; cell = (Addr $c); value = $c.Value2; text = [string]$c.Text } }
      }
      return $out
    }
    if ($job.source -and -not $job.inspect -and -not $job.recalc) { $app.Calculate(); $res.errorsBefore = @(Find-Errors $doc); $res.resultsBefore = @(Read-Results $doc) }
    function Sheet-Names { $n = @(); foreach ($s in $doc.Worksheets) { $n += $s.Name }; return $n }
    function Last-Row($ws) { $h = $ws.Cells.Find('*', $ws.Range('A1'), -4123, 2, 1, 2); if ($null -eq $h) { return 0 }; return [int]$h.Row }
    function Last-Col($ws) { $h = $ws.Cells.Find('*', $ws.Range('A1'), -4123, 2, 2, 2); if ($null -eq $h) { return 0 }; return [int]$h.Column }
    # The last row of data. total: the row of totals right under it (its formula reads the rows above), or 0.
    function Data-End($ws) {
      $last = Last-Row $ws
      if ($last -lt 3) { return @{ end = $last; total = 0 } }
      $right = Last-Col $ws
      for ($c = 1; $c -le $right; $c++) {
        $f = [string]$ws.Cells.Item($last, $c).Formula
        if ($f -match '^=(SUM|SUBTOTAL|AGGREGATE|AVERAGE|COUNT|COUNTA|MIN|MAX)\(.*:[$]?[A-Z]+[$]?(\d+)\)$' -and [int]$matches[2] -lt $last -and [int]$matches[2] -ge ($last - 3)) {
          $end = $last - 1; while ($end -gt 1 -and $app.WorksheetFunction.CountA($ws.Rows.Item($end)) -eq 0) { $end-- }
          return @{ end = $end; total = $last }
        }
      }
      return @{ end = $last; total = 0 }
    }
    # One block of cells in one assignment; $keep: a cell not given keeps the formula that is there.
    function Write-Block($r, $cells, [int]$rows, [int]$cols, $map, [bool]$keep) {
      $a = New-Object 'object[,]' $rows, $cols
      $there = $null; if ($keep) { $there = Get-Formula $r }
      for ($y = 0; $y -lt $rows; $y++) {
        for ($x = 0; $x -lt $cols; $x++) {
          $a[$y, $x] = ''
          if ($keep) { $old = if ($rows * $cols -eq 1) { [string]$there } else { [string]$there.GetValue($y + 1, $x + 1) }; if ($old.StartsWith('=')) { $a[$y, $x] = $old } }
        }
        $line = @($cells[$y])
        for ($k = 0; $k -lt $line.Count; $k++) {
          $v = $line[$k]; if ($null -eq $v) { continue }
          $a[$y, $map[$k]] = if ($v -is [string] -or $v -is [bool]) { $v } else { [double]$v }
        }
      }
      if ($rows * $cols -eq 1) { Set-Formula $r $a[0, 0] } else { Set-Formula $r $a }
    }
    function Format-Dates($r, $dates, $map) { foreach ($d in @($dates)) { if ($null -eq $d) { continue }; $c = $r.Cells.Item([int]$d[0] + 1, [int]$map[[int]$d[1]] + 1); if ($doc.Date1904) { $c.Value2 = [double]$c.Value2 - 1462 }; if ($c.NumberFormat -eq 'General') { $c.NumberFormat = 'yyyy-mm-dd' } } }

    # What was written, as range objects: Excel moves them along when rows are inserted or a sheet is renamed.
    $touched = New-Object System.Collections.ArrayList; $blocks = New-Object System.Collections.ArrayList; $fills = New-Object System.Collections.ArrayList; $formats = New-Object System.Collections.ArrayList; $made = @()
    foreach ($op in $job.operations) {
      $names = @(Sheet-Names)
      if ($op.op -eq 'add_sheet') {
        if ($names -contains [string]$op.sheet) { throw "there is already a sheet '$($op.sheet)'; the sheets are: $($names -join ', ')" }
        $ws = $doc.Worksheets.Add([Type]::Missing, $doc.Worksheets.Item($doc.Worksheets.Count)); $ws.Name = [string]$op.sheet
        $made += [ordered]@{ i = $op.i; name = [string]$op.sheet }
        $res.steps += "COM: added the sheet '$($op.sheet)'"
        if (-not $op.cells) { continue }
      } elseif ($op.sheet) {
        if ($names -notcontains [string]$op.sheet) { throw "there is no sheet '$($op.sheet)'; the sheets are: $($names -join ', ')" }
        $ws = $doc.Worksheets.Item([string]$op.sheet)
      } else {
        if ($names.Count -gt 1 -and $op.op -ne 'set_cell' -and $op.op -ne 'totals_row') { throw "$($op.op) names no sheet; the sheets are: $($names -join ', ')" }
        $ws = $doc.Worksheets.Item(1)
      }
      if ($ws.ProtectContents) { throw "the sheet '$($ws.Name)' is protected; Pandesh does not remove a protection" }
      if ($op.op -eq 'set_cell') {
        $c = $ws.Range([string]$op.cell)
        if ($op.formula) { Set-Formula $c ([string]$op.formula); $res.steps += "COM: $($ws.Name)!$($op.cell) formula $($op.formula)" }
        else {
          $v = $op.value; if ($null -eq $v) { [void]$c.ClearContents() } elseif ($v -is [string] -or $v -is [bool]) { $c.Value2 = $v } else { $c.Value2 = [double]$v }
          if ($op.date) { Format-Dates $c @(,@(0, 0)) @(0) }
          $res.steps += "COM: $($ws.Name)!$($op.cell) = $($c.Text)"
        }
        [void]$touched.Add(@{ i = $op.i; rng = $c; kind = $(if ($op.formula) { 'formula' } else { 'value' }) })
      } elseif ($op.op -eq 'set_range' -or $op.op -eq 'add_sheet') {
        $rows = @($op.cells).Count; $cols = @($op.cells[0]).Count; $map = @(0..($cols - 1))
        $at = if ($op.cell) { $ws.Range([string]$op.cell) } else { $ws.Range('A1') }
        $r = $ws.Range($at, $ws.Cells.Item($at.Row + $rows - 1, $at.Column + $cols - 1))
        Write-Block $r $op.cells $rows $cols $map $false; Format-Dates $r $op.dates $map
        if ($op.op -eq 'add_sheet') { $r.Rows.Item(1).Font.Bold = $true; $app.Calculate(); [void]$r.Columns.AutoFit() }
        [void]$blocks.Add(@{ i = $op.i; rng = $r; rows = $rows; cols = $cols })
        $res.steps += "COM: $($ws.Name)!$(Addr $r) written ($rows rows)"
      } elseif ($op.op -eq 'append_rows') {
        if ($ws.FilterMode) { [void]$ws.ShowAllData(); $res.steps += "COM: the filter on $($ws.Name) was cleared so that no row is skipped" }
        $rows = @($op.cells).Count; $last = Last-Row $ws; $table = $null
        foreach ($l in $ws.ListObjects) { if (($l.Range.Row + $l.Range.Rows.Count - 1) -eq $last) { $table = $l } }
        if ($null -ne $table) {
          $head = [int]$table.Range.Row; $left = [int]$table.Range.Column; $right = $left + [int]$table.Range.Columns.Count - 1; $end = $last - [int][bool]$table.ShowTotals; $total = 0
        } else {
          $d = Data-End $ws; $end = $d.end; $total = $d.total
          $head = if ($end -gt 0) { [int]$ws.UsedRange.Row } else { 0 }; $left = if ($end -gt 0) { [int]$ws.UsedRange.Column } else { 1 }; $right = [Math]::Max((Last-Col $ws), $left)
        }
        if ($op.titles) {
          $map = @(); $have = @()
          for ($c = $left; $c -le $right; $c++) { $have += ([string]$ws.Cells.Item([Math]::Max($head, 1), $c).Text).Trim() }
          foreach ($t in $op.titles) { $k = -1; for ($c = 0; $c -lt $have.Count; $c++) { if ($have[$c] -ieq ([string]$t).Trim()) { $k = $c; break } }; if ($k -lt 0) { throw "$($ws.Name) has no column '$t'; its columns are: $($have -join ', ')" }; $map += $k }
        } else { $map = @(0..(@($op.cells[0]).Count - 1)); if ($null -ne $table -and ($left + $map.Count - 1) -gt $right) { throw "the table on $($ws.Name) has $($right - $left + 1) columns, the new rows have $($map.Count)" }; $right = [Math]::Max($right, $left + $map.Count - 1) }
        $cols = $right - $left + 1
        if ($end -gt $head) {
          $filled = 0; foreach ($k in $map) { if ($null -ne $ws.Cells.Item($end, $left + $k).Value2) { $filled++ } }
          if ($filled -eq 0) { throw "the last filled row of $($ws.Name) (row $end) does not belong to the table; name the place with set_range" }
        }
        if ($null -ne $table) { for ($k = 0; $k -lt $rows; $k++) { [void]$table.ListRows.Add() } }
        elseif ($total) { [void]$ws.Range($ws.Rows.Item($end + 1), $ws.Rows.Item($end + $rows)).Insert(-4121) }
        $r = $ws.Range($ws.Cells.Item($end + 1, $left), $ws.Cells.Item($end + $rows, $right))
        # The row above gives the new rows their formulas and formats; its values are replaced.
        if ($end -gt $head) { [void]$ws.Range($ws.Cells.Item($end, $left), $ws.Cells.Item($end + $rows, $right)).FillDown() }
        Write-Block $r $op.cells $rows $cols $map ($end -gt $head); Format-Dates $r $op.dates $map
        [void]$blocks.Add(@{ i = $op.i; rng = $r; rows = $rows; cols = $cols; columns = @($map | ForEach-Object { $_ + $left }) })
        $res.steps += "COM: added $rows row(s) to $($ws.Name) as rows $($end + 1) to $($end + $rows)$(if ($total) { ', above the totals row' })"
        if ($end -gt $head) { for ($c = $left; $c -le $right; $c++) { $x = $ws.Cells.Item($end, $c); if ($x.HasFormula -and $map -notcontains ($c - $left)) { [void]$fills.Add(@{ rng = $ws.Range($x, $ws.Cells.Item($end + $rows, $c)) }) } } }
        if ($total) {
          $row = $total + $rows; $newEnd = $end + $rows
          for ($c = $left; $c -le $right; $c++) {
            $x = $ws.Cells.Item($row, $c); if (-not $x.HasFormula) { continue }
            $f = [string]$x.Formula
            $g = [regex]::Replace($f, '(:[$]?[A-Z]+[$]?)(\d+)', { param($m) $k = [int]$m.Groups[2].Value; if ($k -ge $end -and $k -lt $row) { $m.Groups[1].Value + $newEnd } else { $m.Value } })
            if ($g -ne $f) { $x.Formula = $g; $res.steps += "COM: $($ws.Name)!$(Addr $x) now $g" }
            $e = @{ rng = $x; kind = 'formula' }; if ($g -match '^=SUM\(([$]?[A-Z]+[$]?\d+:[$]?[A-Z]+[$]?\d+)\)$') { $e.range = $matches[1] }
            [void]$touched.Add($e)
          }
        }
      } elseif ($op.op -eq 'fill_down') {
        $c = $ws.Range([string]$op.cell); $to = if ($op.toRow) { [int]$op.toRow } else { (Data-End $ws).end }
        if ($to -lt $c.Row) { throw "$($ws.Name) has no data down to row $($c.Row); give to_row" }
        if ($op.formula) { Set-Formula $c ([string]$op.formula) } elseif (-not $c.HasFormula) { throw "$($ws.Name)!$($op.cell) holds no formula to fill down; give 'formula'" }
        $r = $ws.Range($c, $ws.Cells.Item($to, $c.Column)); if ($to -gt $c.Row) { [void]$r.FillDown() }
        [void]$fills.Add(@{ rng = $r })
        $res.steps += "COM: $($ws.Name)!$(Addr $r) filled with $($c.Formula)"
      } elseif ($op.op -eq 'number_format') {
        $r = $ws.Range([string]$op.range); $r.NumberFormat = [string]$op.format
        [void]$formats.Add(@{ rng = $r })
        $res.steps += "COM: $($ws.Name)!$($op.range) number format $($op.format)"
      } elseif ($op.op -eq 'rename_sheet') {
        $was = $ws.Name; $ws.Name = [string]$op.to; $made += [ordered]@{ i = $op.i; name = [string]$op.to }
        $res.steps += "COM: renamed the sheet '$was' to '$($op.to)'"
      } elseif ($op.op -eq 'totals_row') {
        $used = $ws.UsedRange
        $top = [int]$used.Row; $last = $top + [int]$used.Rows.Count - 1; $left = [int]$used.Column; $right = $left + [int]$used.Columns.Count - 1
        $row = $last + 1
        $label = if ($op.label) { [string]$op.label } else { 'Total' }
        $ws.Cells.Item($row, $left).Value2 = $label
        [void]$touched.Add(@{ rng = $ws.Cells.Item($row, $left); kind = 'label' })
        for ($col = $left + 1; $col -le $right; $col++) {
          $numeric = $false
          for ($r = $top + 1; $r -le $last; $r++) { $v = $ws.Cells.Item($r, $col).Value2; if ($v -is [double] -or $v -is [int]) { $numeric = $true; break } }
          $wanted = if ($op.columns) { @($op.columns) -contains (($ws.Cells.Item(1, $col).Address($false, $false)) -replace '\d', '') } else { $numeric }
          if (-not $wanted) { continue }
          $from = $ws.Cells.Item($top + 1, $col).Address($false, $false); $to = $ws.Cells.Item($last, $col).Address($false, $false)
          $cell = $ws.Cells.Item($row, $col); $cell.Formula = "=SUM($($from):$($to))"
          [void]$touched.Add(@{ rng = $cell; kind = 'formula'; range = "$($from):$($to)" })
          $res.steps += "COM: $($ws.Name)!$($cell.Address($false, $false)) formula =SUM($($from):$($to))"
        }
        $res.steps += "COM: totals row $row on $($ws.Name) labelled '$label'"
      } else { throw "unknown Excel operation '$($op.op)'" }
    }
    if ($job.recalc) { foreach ($q in $job.recalc) { [void]$touched.Add(@{ rng = $doc.Worksheets.Item([string]$q.sheet).Range([string]$q.cell); kind = 'formula' }) } }
    $app.Calculate()
    foreach ($t in @($touched) + @($blocks) + @($fills) + @($formats)) { $t.sheet = [string]$t.rng.Worksheet.Name; $t.at = (Addr $t.rng); $t.rng = $null }
    if ($job.inspect) { $doc2 = $doc; $doc = $null
      foreach ($ws in $doc2.Worksheets) { $n = 0; foreach ($c in $ws.UsedRange.Cells) { if ($n -ge 200) { break }; if ($null -ne $c.Value2 -or $c.HasFormula) { [void]$touched.Add(@{ sheet = $ws.Name; at = $c.Address($false, $false); kind = $(if ($c.HasFormula) { 'formula' } else { 'value' }) }); $n++ } } }
    } else {
    $fmt = if ([string]$job.output -match '\.xlsm$') { 52 } else { 51 }; $doc.SaveAs([string]$job.output, $fmt); $res.steps += "COM: saved a copy as $($job.output)"
    $doc.Close($false); Release $doc; $doc = $null
    $doc2 = $app.Workbooks.Open([string]$job.output, 0, $true) }
    $app.Calculate()
    $cells = @()
    foreach ($t in $touched) {
      $ws = $doc2.Worksheets.Item([string]$t.sheet); $c = $ws.Range([string]$t.at)
      $entry = [ordered]@{ sheet = $t.sheet; cell = $t.at; kind = $t.kind; formula = [string](Get-Formula $c); value = $c.Value2; text = [string]$c.Text }
      if ($null -ne $t.i) { $entry.i = $t.i }
      if ($t.range) {
        $sum = 0.0; foreach ($x in $ws.Range([string]$t.range).Cells) { if ($x.Value2 -is [double]) { $sum += [double]$x.Value2 } }
        $entry.independentSum = $sum
      }
      # A formula with several results: which cells it fills, and what they show.
      try { if ($c.HasSpill) { $s = $c.SpillingToRange; $entry.spill = (Addr $s); $list = @(); foreach ($x in $s.Cells) { if ($list.Count -ge 40) { break }; $list += [string]$x.Text }; $entry.spillText = $list } } catch {}
      $cells += $entry
    }
    $after = [ordered]@{ cells = $cells }
    if (-not $job.inspect) {
      $after.errors = @(Find-Errors $doc2); $after.results = @(Read-Results $doc2)
      $after.blocks = @(foreach ($t in $blocks) {
        $r = $doc2.Worksheets.Item([string]$t.sheet).Range([string]$t.at)
        $o = [ordered]@{ i = $t.i; sheet = $t.sheet; cell = ($t.at -split ':')[0]; rows = $t.rows; cols = $t.cols; formulas = @(foreach ($x in (Get-Formula $r)) { $x }); values = @(foreach ($x in $r.Value2) { $x }) }
        if ($t.columns) { $o.columns = @($t.columns) }
        $o })
      $after.fills = @(foreach ($t in $fills) { $r = $doc2.Worksheets.Item([string]$t.sheet).Range([string]$t.at); [ordered]@{ sheet = $t.sheet; range = $t.at; formula = [string]$r.Cells.Item(1, 1).Formula; uniform = ($r.FormulaR1C1 -is [string] -or @($r.FormulaR1C1 | Select-Object -Unique).Count -eq 1) } })
      $after.formats = @(foreach ($t in $formats) { $r = $doc2.Worksheets.Item([string]$t.sheet).Range([string]$t.at); [ordered]@{ sheet = $t.sheet; range = $t.at; format = [string]$r.NumberFormat; text = [string]$r.Cells.Item(1, 1).Text } })
      $have = @(); foreach ($s in $doc2.Worksheets) { $have += $s.Name }
      $after.sheets = @(foreach ($m in $made) { [ordered]@{ i = $m.i; present = ($have -contains $m.name) } })
    }
    $res.after = $after
    $res.steps += $(if ($job.inspect) { "COM: read $($cells.Count) cells (nothing changed or saved)" } else { "COM: reopened $($job.output) read-only and read what was written" })
    $doc2.Close($false); Release $doc2; $doc2 = $null
    } finally { try { $app.EnableEvents = $events } catch {} }
  }

  elseif ($job.app -eq 'powerpoint') {
    $alertsBefore = $app.DisplayAlerts; $app.DisplayAlerts = 1
    if ($job.source) { $doc = $app.Presentations.Open([string]$job.source, -1, 0, 0); $res.steps += "COM: opened $($job.source) read-only in PowerPoint (presentation object, no window)" }
    else { $doc = $app.Presentations.Add(0); $res.steps += 'COM: new PowerPoint presentation (no window)' }
    foreach ($op in $job.operations) {
      if ($op.op -ne 'add_slide') { throw "unknown PowerPoint operation '$($op.op)'" }
      $idx = $doc.Slides.Count + 1
      $layout = if ($op.text) { 2 } else { 11 }
      $s = $doc.Slides.Add($idx, $layout)
      $s.Shapes.Title.TextFrame.TextRange.Text = [string]$op.title
      if ($op.text) { $s.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text = [string]$op.text }
      $note = ''
      if ($op.image) {
        $w = [double]$doc.PageSetup.SlideWidth; $h = [double]$doc.PageSetup.SlideHeight
        if ($op.text) { $s.Shapes.Placeholders.Item(2).Width = $w * 0.5 - 40 }
        $pic = $s.Shapes.AddPicture([string]$op.image, 0, -1, $w * 0.55, $h * 0.3)
        $maxW = $w * 0.4; if ($pic.Width -gt $maxW) { $pic.LockAspectRatio = -1; $pic.Width = $maxW }
        $note = " with picture $([System.IO.Path]::GetFileName([string]$op.image))"
        Release $pic
      }
      $res.steps += "COM: slide $idx '$($op.title)'$note"
      Release $s
    }
    if ($job.inspect) { $doc2 = $doc; $doc = $null } else {
    $doc.SaveAs([string]$job.output, 24); $res.steps += "COM: saved as $($job.output)"
    $doc.Close(); Release $doc; $doc = $null
    $doc2 = $app.Presentations.Open([string]$job.output, -1, 0, 0) }
    $slides = @()
    foreach ($s in $doc2.Slides) {
      $title = ''; $texts = @(); $pics = 0
      foreach ($sh in $s.Shapes) {
        if ([int]$sh.Type -eq 13) { $pics++ }
        elseif ($sh.HasTextFrame) { $t = Clean $sh.TextFrame.TextRange.Text; if ($sh.Name -eq $s.Shapes.Title.Name) { $title = $t } elseif ($t) { $texts += $t } }
      }
      $slides += [ordered]@{ index = [int]$s.SlideIndex; title = $title; text = ($texts -join ' | '); pictures = $pics }
    }
    $res.after = [ordered]@{ slides = $slides }
    $res.steps += $(if ($job.inspect) { "COM: read $($slides.Count) slides (nothing changed or saved)" } else { "COM: reopened $($job.output) read-only and read $($slides.Count) slides" })
    $doc2.Close(); Release $doc2; $doc2 = $null
    $app.DisplayAlerts = $alertsBefore
  }
  # While a dialog of its own waits, Excel refuses calls, and PowerShell turns a refused property into an empty value: the checks
  # above could then have read nothing. A method does report the refusal, so ask once more before this counts as done.
  if ($job.app -eq 'excel') { $app.Calculate() }
  $res.ok = $true
} catch {
  $m = $_.Exception.Message
  if ($job.app -eq 'excel' -and $null -ne $app) { try { $app.Calculate() } catch { if ($_.Exception.Message -match '800AC472|80010001') { $m = $_.Exception.Message } } }
  # Hidden, nobody can answer that dialog (first start, sign-in, privacy notice), and it is not Pandesh's to answer.
  if ($m -match '800AC472|80010001') { $m = "$procName is waiting for an answer in a window of its own, for example a first start, a privacy notice or a sign-in. Ask the person to open it once, answer the question, close it and try again" }
  $res.problems += $m
} finally {
  foreach ($d in @($doc, $doc2)) { if ($null -ne $d) { try { if ($job.app -eq 'word') { $d.Close(0) } elseif ($job.app -eq 'excel') { $d.Close($false) } else { $d.Close() } } catch {}; Release $d } }
  $left = 0
  if ($null -ne $app) {
    if ($owned) {
      try { $left = if ($job.app -eq 'word') { $app.Documents.Count } elseif ($job.app -eq 'excel') { $app.Workbooks.Count } else { $app.Presentations.Count } } catch {}
      $left = [int]$left
      if ($left -eq 0) { try { $app.Quit() } catch {} } else { $res.problems += "the instance Pandesh started holds $left other document(s); it was left open" }
    }
    if ($null -ne $security) { try { $app.AutomationSecurity = $security } catch {} }
    Release $app; $app = $null
  }
  [GC]::Collect(); [GC]::WaitForPendingFinalizers(); [GC]::Collect()
  if ($owned -and $ownedPid) {
    for ($k = 0; $k -lt 20; $k++) { if (-not (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 250 }
    # Build 326: an instance that still holds other documents is never force-killed (they may hold unsaved work); it is left open.
    if ((Get-Process -Id $ownedPid -ErrorAction SilentlyContinue) -and $left -gt 0) { $res.steps += "left the instance Pandesh started (pid $ownedPid) open: it holds $left other document(s), so it was not force-stopped" }
    elseif (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue) { Stop-Process -Id $ownedPid -Force -ErrorAction SilentlyContinue; $res.steps += "stopped the instance Pandesh started (pid $ownedPid) after Quit left it running"; for ($k = 0; $k -lt 12; $k++) { if (-not (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 250 } }
    $res.released = -not (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue)
  } else { $res.released = $true }
  ($res | ConvertTo-Json -Depth 8 -Compress) | Set-Content -LiteralPath $job.resultPath -Encoding UTF8
}
`;

export interface OfficeRunOutcome { ok: boolean; output: string; category: string; result: OfficeComResult | null }

function killOwnedInstance(statusPath: string, app: OfficeApp): string | null {
  let status: { owned?: boolean; pid?: number } = {};
  try { status = JSON.parse(fs.readFileSync(statusPath, 'utf8').replace(/^﻿/, '')); } catch { return null; }
  if (!status.owned || !status.pid) return null;
  const image = { word: 'WINWORD.EXE', excel: 'EXCEL.EXE', powerpoint: 'POWERPNT.EXE' }[app];
  const r = spawnSync('taskkill', ['/PID', String(status.pid), '/FI', `IMAGENAME eq ${image}`, '/F'], { windowsHide: true, encoding: 'utf8', timeout: 15_000 });
  return `ended the ${app} instance Pandesh had started (pid ${status.pid}): ${String(r.stdout || r.stderr || '').trim().slice(0, 120)}`;
}

/** Runs one job through the COM worker; the instance Pandesh started is always released, also on timeout and on stop. */
type OfficeRunOptions = { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv };
const WAITS = 'is waiting for an answer in a window of its own';
/**
 * One more try when a hidden instance Pandesh started itself refused every call and is gone again: after a pause the first start of Excel is slow, its
 * calls are refused while it loads, and the person was told to answer a window that never was (27 Dec 2026: 2 of 8 starts). A real question is still
 * there the second time.
 */
export async function runOfficeJob(job: OfficeJob, opts: OfficeRunOptions = {}, once: typeof runOfficeOnce = runOfficeOnce, pauseMs = 3_000): Promise<OfficeRunOutcome> {
  const wasThere = Boolean(job.output) && fs.existsSync(job.output); const first = await once(job, opts);
  if (first.ok || opts.signal?.aborted || !first.output.includes(WAITS) || !first.result?.instance?.owned || first.result.released === false) return first;
  if (job.output && !wasThere) { try { fs.rmSync(job.output, { force: true }); } catch { /* the second try says so */ } }
  await new Promise((r) => setTimeout(r, pauseMs)); return opts.signal?.aborted ? first : once(job, opts);
}

async function runOfficeOnce(job: OfficeJob, opts: OfficeRunOptions = {}): Promise<OfficeRunOutcome> {
  if (process.platform !== 'win32') return { ok: false, output: 'Word, Excel and PowerPoint are driven only on Windows', category: 'office_app_unavailable', result: null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-office-'));
  const scriptPath = path.join(dir, 'officeCom.ps1');
  const jobPath = path.join(dir, 'job.json');
  const resultPath = path.join(dir, 'result.json');
  const statusPath = path.join(dir, 'status.json');
  const sourceHash = job.source ? sha256(job.source) : null;
  try {
    fs.writeFileSync(scriptPath, `﻿${OFFICE_COM_SCRIPT}`, 'utf8');
    fs.writeFileSync(jobPath, JSON.stringify({ ...job, ...(job.app === 'excel' ? { operations: excelOpsForWorker(job.operations) } : {}), resultPath, statusPath }), 'utf8');
    const stopped = await new Promise<string | null>((resolve) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, jobPath], { windowsHide: true, stdio: 'ignore', env: opts.env ?? createSanitizedChildEnvironment() });
      let done = false;
      const finish = (why: string | null) => { if (done) return; done = true; clearTimeout(timer); opts.signal?.removeEventListener('abort', onAbort); resolve(why); };
      const stop = (why: string) => { try { child.kill(); } catch { /* gone */ } finish(why); };
      const onAbort = () => stop('stopped by the user');
      const timer = setTimeout(() => stop(`no answer from ${job.app} within ${Math.round((opts.timeoutMs ?? 180_000) / 1000)} s`), opts.timeoutMs ?? 180_000);
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      if (opts.signal?.aborted) onAbort();
      child.on('exit', () => finish(null));
      child.on('error', (e) => finish(`could not start PowerShell: ${e.message}`));
    });
    if (stopped) {
      const ended = killOwnedInstance(statusPath, job.app);
      const kept = job.source && sourceHash && sha256(job.source) !== sourceHash ? ' WARNING: the source file changed.' : '';
      return { ok: false, output: `NOT DONE: ${stopped}.${ended ? ` ${ended}.` : ''} Nothing was saved.${kept}`, category: stopped.startsWith('stopped') ? 'office_app_cancelled' : 'office_app_timeout', result: null };
    }
    let r: OfficeComResult;
    try { r = JSON.parse(fs.readFileSync(resultPath, 'utf8').replace(/^﻿/, '')) as OfficeComResult; }
    catch { const ended = killOwnedInstance(statusPath, job.app); return { ok: false, output: `NOT DONE: the ${job.app} worker gave no result.${ended ? ` ${ended}.` : ''}`, category: 'office_app_failed', result: null }; }
    r.steps = Array.isArray(r.steps) ? r.steps : r.steps ? [String(r.steps)] : [];
    r.problems = Array.isArray(r.problems) ? r.problems : r.problems ? [String(r.problems)] : [];
    if (job.inspect) {
      const a = r.after ?? {};
      const holds = job.app === 'word' ? (a.paragraphs ?? []).map((p) => `paragraph ${p.index} [${p.style}] "${p.text.slice(0, 120)}"`)
        : job.app === 'excel' ? (a.cells ?? []).map((c) => `${c.sheet}!${c.cell} ${c.kind === 'formula' ? `${c.formula} = ${c.text}` : `= ${c.text}`}`)
          : (a.slides ?? []).map((s) => `slide ${s.index} "${s.title}"${s.text ? ` text "${s.text.slice(0, 100)}"` : ''}${s.pictures ? `, ${s.pictures} picture(s)` : ''}`);
      const okRead = r.ok && r.released !== false;
      return { ok: okRead, output: `${okRead ? '' : `NOT DONE: ${r.problems.join('; ') || 'the instance was not released'}\n`}Performed by: COM (${({ word: 'Word.Application', excel: 'Excel.Application', powerpoint: 'PowerPoint.Application' } as const)[job.app]}), ${r.instance?.owned ? `in an instance Pandesh started (pid ${r.instance.pid}); quit and released afterwards` : `in the ${job.app} you already had running; your windows were not touched`}. No clicks or keystrokes in the app's window.\nOpened ${job.source} read-only and read it; nothing was changed or saved.\nIt holds:\n${holds.slice(0, 120).map((h) => `- ${h}`).join('\n')}`, category: okRead ? 'office_app_read' : 'office_app_failed', result: r };
    }
    const check = r.ok ? checkOfficeResult(job, r) : { facts: [], problems: [] };
    // .xlsx, .docx and .pptx cannot hold macros, so a copy in that format is without them.
    if (r.ok && /\.(?:xlsm|docm|pptm)$/i.test(job.source ?? '') && !/m$/i.test(job.output)) check.facts.push(`the macros of ${path.basename(job.source!)} are NOT in this copy (a ${path.extname(job.output)} file cannot hold them)${job.app === 'excel' ? '; save as .xlsm to keep them' : ''}. Say so`);
    const sourceSame = !job.source || (sourceHash !== null && sha256(job.source) === sourceHash);
    const problems = [...r.problems, ...check.problems, ...(sourceSame ? [] : [`the source file ${job.source} changed`]), ...(r.released ? [] : ['the instance Pandesh started is still running'])];
    const progId = { word: 'Word.Application', excel: 'Excel.Application', powerpoint: 'PowerPoint.Application' }[job.app];
    const who = r.instance?.owned
      ? `COM (${progId}), in an instance Pandesh started (pid ${r.instance.pid}${job.visible ? ', visible' : ', hidden'}); quit and released afterwards${r.released ? '' : ' FAILED'}`
      : `COM (${progId}), in the ${job.app} you already had running; only Pandesh's own ${job.app === 'powerpoint' ? 'presentation' : 'document'} was used, and your windows were not touched`;
    const lines = [
      `Performed by: ${who}. No clicks or keystrokes in the app's window.`,
      ...r.steps.map((s) => `- ${s}`),
      ...(check.facts.length ? [`Checked in the reopened ${path.basename(job.output)}:`, ...check.facts.map((f) => `- ${f}`)] : []),
      ...(job.source ? [sourceSame ? `Source ${job.source}: unchanged (same SHA-256 as before).` : `Source ${job.source}: CHANGED.`] : []),
    ];
    if (problems.length || !r.ok) return { ok: false, output: `NOT DONE: ${problems.join('; ')}\n${lines.join('\n')}`, category: 'office_app_check_failed', result: r };
    const bytes = (() => { try { return fs.statSync(job.output).size; } catch { return 0; } })();
    return { ok: true, output: `Saved ${job.output} (${bytes} bytes), reopened in ${job.app} and verified.\n${lines.join('\n')}`, category: 'office_app_verified', result: r };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
  }
}
