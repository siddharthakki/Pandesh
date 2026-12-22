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
import { OLE_MAGIC, PASSWORD_PROTECTED } from '../attachments/spreadsheetKind';
import { WANTS_OPEN } from './taskCompletion';
import { spawn, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { cellRef, colName, formulaSyntaxProblem, inconsistentFormulas } from './officeDocuments';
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
  return `$ErrorActionPreference='Stop'; $f='${path.resolve(file).replace(/'/g, "''")}'; try { $a=[Runtime.InteropServices.Marshal]::GetActiveObject('${progId}') } catch { 'none'; exit 0 }; $hit=$false; $unsaved=$false; foreach ($d in @($a.${coll})) { if ($d.FullName -ieq $f) { if ([bool]$d.Saved -eq $true) { ${close}; $hit=$true } else { $unsaved=$true } } }; [void][Runtime.InteropServices.Marshal]::ReleaseComObject($a); if ($unsaved) { 'unsaved' } elseif ($hit) { 'closed' } else { 'none' }`;
}
export function closeShownOfficeFile(app: OfficeApp, file: string): CloseShownResult {
  if (process.platform !== 'win32') return 'none';
  const ps = closeShownOfficeScript(app, file);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8', timeout: 30_000 });
  const out = String(r.stdout ?? '');
  return /unsaved/.test(out) ? 'unsaved' : /closed/.test(out) ? 'closed' : 'none';
}

export interface OfficeOp {
  op: 'set_paragraph' | 'add_paragraph' | 'set_cell' | 'totals_row' | 'add_slide';
  text?: string; match?: string; index?: number; heading?: number; level?: number;
  sheet?: string; cell?: string; value?: string | number | null; formula?: string; label?: string; columns?: string[];
  title?: string; image?: string;
}
/** inspect: open the source read-only, read it, save nothing (output and operations empty). */
export interface OfficeJob { app: OfficeApp; source?: string; output: string; operations: OfficeOp[]; visible?: boolean; inspect?: boolean }
interface WordPara { index: number; text: string; style: string; level: number }
interface ExcelCell { sheet: string; cell: string; kind: string; formula: string; value: unknown; text: string; independentSum?: number }
/** Formula cells that show an Excel error on one sheet: their addresses as ranges ("F151:G151,J151"), or why it was not looked at. */
interface ExcelErrors { sheet: string; cells: string; notSearched?: boolean }
interface PptSlide { index: number; title: string; text: string; pictures: number }
export interface OfficeComResult {
  ok: boolean; app: string; steps: string[]; problems: string[]; released: boolean;
  instance: { owned: boolean; pid: number | null; sharedWithUser: boolean } | null;
  after: { paragraphs?: WordPara[]; cells?: ExcelCell[]; slides?: PptSlide[]; errors?: ExcelErrors[] } | null;
  /** Excel: the same search in the source, before anything was changed. */
  errorsBefore?: ExcelErrors[];
}

const EXT: Record<OfficeApp, string> = { word: '.docx', excel: '.xlsx', powerpoint: '.pptx' };
const SOURCE_EXT: Record<OfficeApp, RegExp> = { word: /\.(?:docx|doc|docm|rtf)$/i, excel: /\.(?:xlsx|xls|xlsm|csv)$/i, powerpoint: /\.(?:pptx|ppt|pptm)$/i };
const MAX_OPS = 40;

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

/** Checks a job before anything runs: the problem, or null. Paths must be absolute (the caller resolves relative ones). */
export function officeJobProblem(job: OfficeJob, opts: { overwrite?: boolean } = {}): string | null {
  if (job.inspect) {
    if (!job.source || !path.isAbsolute(job.source) || !fs.existsSync(job.source)) return 'to read a file in the app, give its full path as "source"';
    if (!SOURCE_EXT[job.app].test(job.source)) return `"${path.basename(job.source)}" is not a ${job.app} file`;
    return protectedProblem(job.source);
  }
  if (!job.output || !path.isAbsolute(job.output)) return 'give the full path of the new file ("output")';
  if (path.extname(job.output).toLowerCase() !== EXT[job.app]) return `the ${job.app} result must be a ${EXT[job.app]} file`;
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
    if (path.resolve(job.source).toLowerCase() === path.resolve(job.output).toLowerCase()) return 'the result must be a new file: the source is opened read-only and never changed';
  }
  if (!Array.isArray(job.operations) || job.operations.length === 0) return 'give at least one operation';
  if (job.app === 'excel') {
    const set = job.operations.filter((o) => o?.op === 'set_cell' && o.formula !== undefined && !o.sheet).map((o) => { const rc = cellRef(String(o.cell)); return rc ? { row: rc[0], col: rc[1], formula: String(o.formula), addr: String(o.cell).toUpperCase() } : null; }).filter((x): x is { row: number; col: number; formula: string; addr: string } => x !== null);
    const bad = inconsistentFormulas(set);
    if (bad.length) return bad.join('; ');
  }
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
    } else if (job.app === 'excel') {
      if (op.op === 'set_cell') { if (!/^\$?[A-Z]{1,3}\$?\d{1,7}$/i.test(String(op.cell ?? ''))) return `${where} needs "cell" such as "D5"`; if (op.formula === undefined && op.value === undefined) return `${where} needs "value" or "formula"`; if (op.formula !== undefined) { const bad = formulaSyntaxProblem(String(op.formula)); if (bad) return `${where}: the formula =${String(op.formula).replace(/^=/, '')} ${bad}`; } }
      else if (op.op !== 'totals_row') return `${where}: Excel supports set_cell and totals_row`;
    } else {
      if (op.op !== 'add_slide') return `${where}: PowerPoint supports add_slide`;
      if (typeof op.title !== 'string' || !op.title.trim()) return `${where} needs "title"`;
      if (op.image !== undefined) { if (!path.isAbsolute(String(op.image)) || !fs.existsSync(String(op.image))) return `${where}: the picture "${op.image}" does not exist (full path)`; if (!/\.(?:png|jpe?g|gif|bmp)$/i.test(String(op.image))) return `${where}: the picture must be .png, .jpg, .gif or .bmp`; }
    }
  }
  return null;
}

/**
 * create_office_document writes a file from scratch. When the request starts from an EXISTING Word, Excel or PowerPoint file
 * ("open sales.xlsx in Excel and add a totals row"), a file rebuilt from scratch is a substitute that loses what the original
 * holds (Excel chat run 2026-12-13: office_app_edit was called wrongly, then create_office_document wrote a new workbook with
 * plain numbers and the turn was recorded complete). Returns the refusal, or null. Exported for tests.
 */
export function officeRebuildRefusal(requestText: string, workspace: string | null): string | null {
  const edits = /\b(?:open|opens|edit|change|update|modify|add|insert|replace|in (?:microsoft )?(?:word|excel|powerpoint))\b/i.test(requestText);
  const found: string[] = [];
  for (const m of requestText.matchAll(/[A-Za-z]:[\\/][^\n"'<>|?*:]*?\.(?:docx|xlsx|pptx)\b|(?<![\w.\\/:-])[\w.\\/-]+\.(?:docx|xlsx|pptx)\b/gi)) {
    const raw = m[0].trim();
    const full = path.isAbsolute(raw) ? path.resolve(raw) : workspace ? path.resolve(workspace, raw) : '';
    if (full && fs.existsSync(full) && !found.includes(full)) found.push(full);
  }
  if (!found.length || !edits) {
    // A picture the request puts into a deck or document: create_office_document has no pictures, so the file would come out
    // without it (PowerPoint chat run 2026-12-13: the deck was saved without the requested picture and reported done).
    const wantsOffice = /\.(?:pptx|docx)\b|\b(?:powerpoint|presentation|slides?|deck|word document)\b/i.test(requestText);
    const pictures = [...requestText.matchAll(/[A-Za-z]:[\\/][^\n"'<>|?*:]*?\.(?:png|jpe?g|gif|bmp)\b|(?<![\w.\\/:-])[\w.\\/-]+\.(?:png|jpe?g|gif|bmp)\b/gi)]
      .map((m) => { const raw = m[0].trim(); return path.isAbsolute(raw) ? path.resolve(raw) : workspace ? path.resolve(workspace, raw) : ''; })
      .filter((p) => p && fs.existsSync(p));
    if (!wantsOffice || !pictures.length) return null;
    return `NOT DONE (refused by Pandesh Core): the request puts the picture ${pictures[0]} into the file, and create_office_document cannot place pictures. Use office_app_edit: for PowerPoint {app:"powerpoint", output:"<the file the person named>", operations:[{op:"add_slide", title, text, image:"${pictures[0]}"}, ...]} (no source makes a new deck).`;
  }
  return `NOT DONE (refused by Pandesh Core): the request starts from the existing file ${found[0]}; a file written from scratch would lose what it holds. Use office_app_edit with source "${found[0]}", output = the NEW file the person named, and only the changes as operations (Word: set_paragraph / add_paragraph; Excel: set_cell with "formula" or "value", totals_row; PowerPoint: add_slide). Opening, saving and reopening are done by the tool; they are not operations.`;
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

function sha256(file: string): string | null {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; }
}
const normFormula = (f: string) => String(f ?? '').replace(/^=/, '').replace(/\s+/g, '').toUpperCase();

// An Excel error comes out of COM as a number (#N/A = -2146826246): never a result.
const EXCEL_ERRORS: Record<number, string> = { 2000: '#NULL!', 2007: '#DIV/0!', 2015: '#VALUE!', 2023: '#REF!', 2029: '#NAME?', 2036: '#NUM!', 2042: '#N/A', 2043: '#GETTING_DATA', 2045: '#SPILL!', 2046: '#CONNECT!', 2047: '#BLOCKED!', 2048: '#UNKNOWN!', 2049: '#FIELD!', 2050: '#CALC!' };
/** The error a cell shows ("#N/A"), or null. */
export function excelErrorOf(value: unknown): string | null {
  const code = typeof value === 'number' ? value + 2146828288 : 0;
  return code >= 2000 && code < 2100 ? EXCEL_ERRORS[code] ?? 'an Excel error' : null;
}
/** The person asked for the error itself: the formula writes it out (NA(), #N/A). */
const asksForError = (formula: string) => /\bNA\(\)|#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/i.test(formula.replace(/"[^"]*"/g, ''));
/** Every cell of "F151:G152,J151" on its own; whole blocks stay one item once there are too many to name. */
function cellsOf(address: string): string[] {
  return address.split(',').filter(Boolean).flatMap((part) => {
    const [from, to = from] = part.replace(/\$/g, '').split(':'); const a = cellRef(from); const b = cellRef(to);
    if (!a || !b || (b[0] - a[0] + 1) * (b[1] - a[1] + 1) > 5000) return [part];
    const out: string[] = [];
    for (let r = a[0]; r <= b[0]; r++) for (let c = a[1]; c <= b[1]; c++) out.push(`${colName(c)}${r}`);
    return out;
  });
}
const someOf = (list: string[]) => `${list.slice(0, 8).join(', ')}${list.length > 8 ? ` and ${list.length - 8} more` : ''}`;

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
    const cells = r.after?.cells ?? [];
    for (const op of job.operations.filter((o) => o.op === 'set_cell')) {
      const c = cells.find((x) => x.cell.toUpperCase() === String(op.cell).replace(/\$/g, '').toUpperCase() && (!op.sheet || x.sheet === op.sheet));
      if (!c) { problems.push(`${op.cell} was not read back`); continue; }
      if (op.formula !== undefined) {
        if (normFormula(c.formula) !== normFormula(String(op.formula))) problems.push(`${c.sheet}!${c.cell} holds ${c.formula}, not =${normFormula(String(op.formula))}`);
        else if (excelErrorOf(c.value) && !asksForError(String(op.formula))) problems.push(`${c.sheet}!${c.cell} ${c.formula} shows the error ${excelErrorOf(c.value)}`);
        // A column too narrow for its number shows only ####.
        else facts.push(`${c.sheet}!${c.cell} ${c.formula} = ${/^#+$/.test(String(c.text)) ? String(c.value) : c.text}`);
      } else if (String(c.value ?? '') !== String(op.value ?? '') && Number(c.value) !== Number(op.value)) problems.push(`${c.sheet}!${c.cell} shows "${String(c.text)}", not "${String(op.value)}"`);
      else facts.push(`${c.sheet}!${c.cell} = ${c.text}`);
    }
    if (job.operations.some((o) => o.op === 'totals_row')) {
      const totals = cells.filter((x) => x.independentSum !== undefined);
      if (!totals.length) problems.push('the totals row has no SUM formula (no numeric column found)');
      for (const t of totals) {
        if (!/^=SUM\(/i.test(t.formula)) problems.push(`${t.sheet}!${t.cell} holds ${t.formula}, not a SUM`);
        else if (excelErrorOf(t.value)) problems.push(`${t.sheet}!${t.cell} ${t.formula} shows the error ${excelErrorOf(t.value)}: a cell it adds up holds one`);
        else if (typeof t.value !== 'number' || Math.abs(t.value - Number(t.independentSum)) > 1e-9 * Math.max(1, Math.abs(Number(t.independentSum)))) problems.push(`${t.sheet}!${t.cell} ${t.formula} shows ${String(t.text)}, but the cells add up to ${t.independentSum}`);
        else facts.push(`${t.sheet}!${t.cell} ${t.formula} = ${t.text} (Pandesh added the cells itself: ${t.independentSum})`);
      }
    }
    // The rest of the workbook: a change can break a formula on another sheet. Errors that were there before are named, not blamed.
    const was = new Set((r.errorsBefore ?? []).flatMap((e) => cellsOf(e.cells).map((c) => `${e.sheet}!${c}`)));
    const now = new Set((r.after?.errors ?? []).flatMap((e) => cellsOf(e.cells).map((c) => `${e.sheet}!${c}`)));
    const named = new Set(cells.map((c) => `${c.sheet}!${c.cell.replace(/\$/g, '').toUpperCase()}`));
    const fresh = [...now].filter((c) => !was.has(c) && !named.has(c)); const old = [...now].filter((c) => was.has(c));
    const gone = [...was].filter((c) => !now.has(c));
    if (fresh.length) problems.push(`the change made ${fresh.length} other cell(s) show an error: ${someOf(fresh)}`);
    if (old.length) facts.push(`${old.length} cell(s) showed an error before the change and still do: ${someOf(old)}`);
    if (gone.length) facts.push(`${gone.length} cell(s) that showed an error no longer do: ${someOf(gone)}`);
    const closed = (r.after?.errors ?? []).filter((e) => e.notSearched).map((e) => e.sheet);
    if (closed.length) facts.push(`not searched for errors (protected sheet): ${closed.join(', ')}`);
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
$app = $null; $doc = $null; $doc2 = $null; $ownedPid = $null; $owned = $false
try {
  $app = New-Object -ComObject $progId
  Start-Sleep -Milliseconds 400
  $new = @(Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
  if ($new.Count -eq 1) { $owned = $true; $ownedPid = $new[0] }
  $res.instance = [ordered]@{ owned = $owned; pid = $ownedPid; sharedWithUser = (-not $owned) }
  Save-Status @{ owned = $owned; pid = $ownedPid }

  if ($job.app -eq 'word') {
    if ($owned) { $app.Visible = [bool]$job.visible; $app.DisplayAlerts = 0 }
    if ($job.source) { $doc = $app.Documents.Open([string]$job.source, $false, $true, $false); $res.steps += "COM: opened $($job.source) read-only in Word (document object bound by full path)" }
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
        if ($null -eq $hit) { throw "no paragraph fits $($op | ConvertTo-Json -Compress)" }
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
    if ($job.source) { $doc = $app.Workbooks.Open([string]$job.source, 0, $true); $res.steps += "COM: opened $($job.source) read-only in Excel (workbook object bound by full path)" }
    else { $doc = $app.Workbooks.Add(); $res.steps += 'COM: new Excel workbook' }
    $touched = @()
    # The formula cells that show an error, per sheet (Address gives at most 255 characters, so area by area).
    function Find-Errors($book) {
      $out = @()
      foreach ($s in $book.Worksheets) {
        if ($s.ProtectContents) { $out += [ordered]@{ sheet = $s.Name; cells = ''; notSearched = $true }; continue }
        $hit = $null; try { $hit = $s.Cells.SpecialCells(-4123, 16) } catch {}
        if ($null -eq $hit) { continue }
        $parts = @(); foreach ($a in $hit.Areas) { $parts += $a.Address($false, $false) }
        $out += [ordered]@{ sheet = $s.Name; cells = ($parts -join ',') }
      }
      return $out
    }
    if ($job.source -and -not $job.inspect) { $app.Calculate(); $res.errorsBefore = @(Find-Errors $doc) }
    foreach ($op in $job.operations) {
      $ws = if ($op.sheet) { $doc.Worksheets.Item([string]$op.sheet) } else { $doc.Worksheets.Item(1) }
      if ($op.op -eq 'set_cell') {
        $c = $ws.Range([string]$op.cell)
        if ($op.formula) { $f = [string]$op.formula; if (-not $f.StartsWith('=')) { $f = '=' + $f }; $c.Formula = $f; $res.steps += "COM: $($ws.Name)!$($op.cell) formula $f" }
        else { $v = $op.value; if ($v -is [string]) { $c.Value2 = [string]$v } elseif ($null -eq $v) { $c.Value2 = $null } else { $c.Value2 = [double]$v }; $res.steps += "COM: $($ws.Name)!$($op.cell) = $($op.value)" }
        $touched += [ordered]@{ sheet = $ws.Name; cell = ([string]$op.cell).ToUpper(); kind = $(if ($op.formula) { 'formula' } else { 'value' }) }
      } elseif ($op.op -eq 'totals_row') {
        $used = $ws.UsedRange
        $top = [int]$used.Row; $last = $top + [int]$used.Rows.Count - 1; $left = [int]$used.Column; $right = $left + [int]$used.Columns.Count - 1
        $row = $last + 1
        $label = if ($op.label) { [string]$op.label } else { 'Total' }
        $ws.Cells.Item($row, $left).Value2 = $label
        $touched += [ordered]@{ sheet = $ws.Name; cell = ($ws.Cells.Item($row, $left).Address($false, $false)); kind = 'label' }
        for ($col = $left + 1; $col -le $right; $col++) {
          $numeric = $false
          for ($r = $top + 1; $r -le $last; $r++) { $v = $ws.Cells.Item($r, $col).Value2; if ($v -is [double] -or $v -is [int]) { $numeric = $true; break } }
          $wanted = if ($op.columns) { @($op.columns) -contains (($ws.Cells.Item(1, $col).Address($false, $false)) -replace '\d', '') } else { $numeric }
          if (-not $wanted) { continue }
          $from = $ws.Cells.Item($top + 1, $col).Address($false, $false); $to = $ws.Cells.Item($last, $col).Address($false, $false)
          $cell = $ws.Cells.Item($row, $col); $cell.Formula = "=SUM($($from):$($to))"
          $touched += [ordered]@{ sheet = $ws.Name; cell = $cell.Address($false, $false); kind = 'formula'; range = "$($from):$($to)" }
          $res.steps += "COM: $($ws.Name)!$($cell.Address($false, $false)) formula =SUM($($from):$($to))"
        }
        $res.steps += "COM: totals row $row on $($ws.Name) labelled '$label'"
      } else { throw "unknown Excel operation '$($op.op)'" }
    }
    $app.Calculate()
    if ($job.inspect) { $doc2 = $doc; $doc = $null
      foreach ($ws in $doc2.Worksheets) { $n = 0; foreach ($c in $ws.UsedRange.Cells) { if ($n -ge 200) { break }; if ($null -ne $c.Value2 -or $c.HasFormula) { $touched += [ordered]@{ sheet = $ws.Name; cell = $c.Address($false, $false); kind = $(if ($c.HasFormula) { 'formula' } else { 'value' }) }; $n++ } } }
    } else {
    $fmt = 51; $doc.SaveAs([string]$job.output, $fmt); $res.steps += "COM: saved a copy as $($job.output)"
    $doc.Close($false); Release $doc; $doc = $null
    $doc2 = $app.Workbooks.Open([string]$job.output, 0, $true) }
    $app.Calculate()
    $cells = @()
    foreach ($t in $touched) {
      $ws = $doc2.Worksheets.Item([string]$t.sheet); $c = $ws.Range([string]$t.cell)
      $entry = [ordered]@{ sheet = $t.sheet; cell = $t.cell; kind = $t.kind; formula = [string]$c.Formula; value = $c.Value2; text = [string]$c.Text }
      if ($t.range) {
        $sum = 0.0; foreach ($x in $ws.Range([string]$t.range).Cells) { if ($x.Value2 -is [double]) { $sum += [double]$x.Value2 } }
        $entry.independentSum = $sum
      }
      $cells += $entry
    }
    $res.after = [ordered]@{ cells = $cells; errors = @($(if (-not $job.inspect) { Find-Errors $doc2 })) }
    $res.steps += $(if ($job.inspect) { "COM: read $($cells.Count) cells (nothing changed or saved)" } else { "COM: reopened $($job.output) read-only and read $($cells.Count) cells" })
    $doc2.Close($false); Release $doc2; $doc2 = $null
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
  $res.ok = $true
} catch {
  $res.problems += $_.Exception.Message
} finally {
  foreach ($d in @($doc, $doc2)) { if ($null -ne $d) { try { if ($job.app -eq 'word') { $d.Close(0) } elseif ($job.app -eq 'excel') { $d.Close($false) } else { $d.Close() } } catch {}; Release $d } }
  $left = 0
  if ($null -ne $app) {
    if ($owned) {
      try { $left = if ($job.app -eq 'word') { $app.Documents.Count } elseif ($job.app -eq 'excel') { $app.Workbooks.Count } else { $app.Presentations.Count } } catch {}
      if ($left -eq 0) { try { $app.Quit() } catch {} } else { $res.problems += "the instance Pandesh started holds $left other document(s); it was left open" }
    }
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
export async function runOfficeJob(job: OfficeJob, opts: { signal?: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<OfficeRunOutcome> {
  if (process.platform !== 'win32') return { ok: false, output: 'Word, Excel and PowerPoint are driven only on Windows', category: 'office_app_unavailable', result: null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-office-'));
  const scriptPath = path.join(dir, 'officeCom.ps1');
  const jobPath = path.join(dir, 'job.json');
  const resultPath = path.join(dir, 'result.json');
  const statusPath = path.join(dir, 'status.json');
  const sourceHash = job.source ? sha256(job.source) : null;
  try {
    fs.writeFileSync(scriptPath, `﻿${OFFICE_COM_SCRIPT}`, 'utf8');
    fs.writeFileSync(jobPath, JSON.stringify({ ...job, resultPath, statusPath }), 'utf8');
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
      return { ok: false, output: `NOT DONE: ${stopped}.${ended ? ` ${ended}.` : ''}${fs.existsSync(job.output) ? ` A partial ${path.basename(job.output)} may exist.` : ' Nothing was saved.'}${kept}`, category: stopped.startsWith('stopped') ? 'office_app_cancelled' : 'office_app_timeout', result: null };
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
