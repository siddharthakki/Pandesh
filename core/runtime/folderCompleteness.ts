/**
 * Task-aware evidence completeness (audit C1).
 *
 * When the person asks a question about a folder's documents as a set ("which of the price lists in this folder is
 * cheapest?"), an answer built from some of them is a wrong answer that happens to look right. The turn keeps a
 * ledger of the documents it discovered (by listing a folder inside the authorized workspace), read, and wrote.
 *
 * Only RELEVANT evidence is required, never "every file everywhere":
 *   - only when the request is about the folder's files as a set (scope + comparison words);
 *   - only folders the turn itself listed (so only what the workspace authorization already let it see);
 *   - only document types (text, tables, PDFs, office files) — no images, archives, binaries;
 *   - not the output the request asks for ("a note called rice_order.txt") or earlier copies of it;
 *   - not files over a size cap, and not at all when a folder holds more documents than a small cap
 *     (reading a large folder is a task of its own; the reply must then state its coverage instead).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isCredentialFilePath } from '../platform/credentialStore';
import { coalesce, type LineRange } from './readEvidence';

const FOLDER_SCOPE = /\b(?:this|the|my|selected|that)\s+folder\b|\b(?:these|those|all\s+(?:of\s+)?(?:the\s+|my\s+)?|every|each)\s*(?:files?|documents?|price\s*lists?|lists?|invoices?|quotes?|offers?|reports?|statements?|receipts?|suppliers?)\b/i;
const ACROSS_FILES = /\b(?:which(?:\s+one)?|compare|comparison|cheapest|cheaper|best|lowest|highest|most|least|all|every|each|total|sum|summari[sz]e|overview|rank|differences?)\b/i;

// A request that names another source ("search Gmail for all the invoices") is about that source, not about the selected folder,
// unless it also says "folder" or "directory". Found 2026-11-25: such a request made Core list an unrelated folder and answer
// "holds 22 documents, more than Pandesh examines" instead of the mail answer.
const OTHER_SOURCE = /\b(?:gmail|g-?mail|e-?mails?|mailbox|my\s+inbox|outlook|calendar|google\s+(?:drive|docs|sheets)|whatsapp|slack|the\s+(?:web|internet)|online|website|browser)\b/i;
const FOLDER_WORD = /\b(?:folders?|director(?:y|ies))\b/i;

/** The request is about mail, calendar or the web, not about a folder on this PC (it says so and never says folder or directory). */
export function namesAnotherSource(requestText: string): boolean {
  return OTHER_SOURCE.test(requestText) && !FOLDER_WORD.test(requestText);
}

/** The request is about the folder's documents as a set, so every relevant one has to be examined. */
/** "Which files are in this folder?" asks for the names: they were listed, and then all of them read and compared (packaged app, 27 Dec 2026). */
const ONLY_NAMES = /^\s*(?:(?:please|can you|could you)\s+)?(?:(?:which|what|how\s+many|list|show(?:\s+me)?)\s+(?:all\s+)?(?:the\s+|my\s+)?(?:files?|documents?|folders?|things?|photos?|pictures?|pdfs?)(?:\s+(?:are|is|do\s+(?:i|we)\s+have|exist))?(?:\s+there)?|what(?:'s|\s+is))\s+(?:in|inside)\s+(?:this|the|my|that)\s+(?:[\w-]+\s+)?folder\s*(?:please)?\s*[?.!]*\s*$/i;

/**
 * The folder inside the workspace that the request names: "in the folder power are two offers" is about that one. The other documents of the workspace
 * were read too, and the answer told the person about a parcel letter and a to-do list (packaged app, 27 Dec 2026).
 */
export function namedSubfolder(requestText: string, workspace: string | null | undefined): string | null {
  if (!workspace) return null;
  const names = new Set<string>();
  for (const m of requestText.matchAll(/(?<!\p{L})(?:folder|directory|ordner|verzeichnis)s?\s+(?:called\s+|named\s+|namens\s+)?["'`„“]?([\p{L}\p{N}][\p{L}\p{N}._-]*)/giu)) names.add(m[1].replace(/[.]+$/, ''));
  for (const m of requestText.matchAll(/["'`„“]?([\p{L}\p{N}][\p{L}\p{N}._-]*)["'`“”]?[\s-]+(?:folder|directory|ordner|verzeichnis)(?!\p{L})/giu)) names.add(m[1]);
  const there: string[] = [];
  for (const n of names) try { if (fs.statSync(path.join(workspace, n)).isDirectory()) there.push(path.join(workspace, n)); } catch { /* no folder of that name */ }
  return there.length === 1 ? there[0] : null;
}

/**
 * "Create serve.mjs in this folder: ... a click shows all about it" says where a program goes. The page of another job that lay there was read,
 * and the answer explained at length that nothing in it had to be corrected (30 December 2026).
 */
const PROGRAM_GOES_THERE = /\b((?:create|make|write|build|save|put|add|erstelle?|schreibe?|baue?)\s+(?:me\s+|mir\s+)?(?:(?:a|an|the|one|eine?n?|die|das)\s+)?(?:(?:file|page|script|program|datei|seite)\s+)?[`"']?[\w.-]+\.(?:[cm]?[jt]sx?|html?|css|py|ps1|sh|cs|java|go|rs|php|rb)[`"']?)\s+(?:in|into|to|inside)\s+(?:this|the|my|that|the\s+selected)\s+folder\b/gi;

export function requiresWholeFolder(requestText: string): boolean {
  if (namesAnotherSource(requestText) || ONLY_NAMES.test(requestText)) return false;
  const words = requestText.replace(PROGRAM_GOES_THERE, '$1 ');
  return FOLDER_SCOPE.test(words) && ACROSS_FILES.test(words);
}

/**
 * The request builds its output from a local document it refers to ("turn that catering estimate into a PDF report",
 * "summarise my price lists", a named file). In a fresh conversation (M4, 2026-11-07) gemma4:12b wrote a polished,
 * "verified" PDF with invented figures (€1,400 / €950 / €450 instead of €730 / €420 / €310) without reading the CSV.
 */
// The document must be the SOURCE ("turn that estimate into…", "summarise my price lists", "from the invoice"), not the
// output ("write the data file").
const SOURCE_DOCUMENT = /\b(?:turn|convert|transform|summari[sz]e|based\s+on|from|using|use|out\s+of|according\s+to)\s+(?:that|this|the|my|our|these|those)\s+(?:[\w-]+\s+){0,2}(?:estimates?|quotes?|offers?|invoices?|receipts?|price\s*lists?|lists?|documents?|files?|spreadsheets?|tables?|data|figures|numbers|statements?|notes?|reports?|cv|resume|budget|calculations?|orders?)\b(?!\s+(?:called|named))/i;
const PRODUCES_OUTPUT = /\b(?:turn|convert|make|create|write|save|export|generate|produce|prepare|build|draft|summari[sz]e|print)\b/i;

export function requiresSourceEvidence(requestText: string): boolean {
  return PRODUCES_OUTPUT.test(requestText) && SOURCE_DOCUMENT.test(requestText);
}

const DOCUMENT_EXTENSIONS =new Set(['.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.pdf', '.doc', '.docx', '.odt', '.rtf', '.xls', '.xlsx', '.ods', '.html', '.htm']);
/**
 * Files that belong to the building of a program, not to what somebody wrote down: no figure and no fact of a job stands in them. A coding job
 * was made to read 2,554 lines of package-lock.json before it might write its first line (29 December 2026).
 */
const PROJECT_FILE = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|composer\.(?:json|lock)|[jt]sconfig[\w.-]*\.json|\.?[\w-]+\.config\.(?:json|[cm]?[jt]s)|\.[\w-]+rc(?:\.json)?|requirements[\w.-]*\.txt|(?:CLAUDE|AGENTS|GEMINI|CONTRIBUTING|CHANGELOG|LICENSE|CODE_OF_CONDUCT)(?:\.md|\.txt)?|robots\.txt|manifest\.json)$/i;
export const isProjectFile = (file: string): boolean => PROJECT_FILE.test(path.basename(file));
const SOURCE_CODE = /\.(?:[cm]?[jt]sx?|css|scss|less|vue|svelte|py|rb|go|rs|java|cs|cpp|c|h|php|ps1|sh|bat|sql)$/i;
export const isProgramFile = (file: string): boolean => SOURCE_CODE.test(file);
export const MAX_DOCUMENTS_PER_FOLDER = 12;
export const MAX_DOCUMENT_BYTES = 1024 * 1024;
/** A file the request asks to PRODUCE: "a note called rice_order.txt", "save it as summary.md". Input files are not matched. */
const OUTPUT_FILE = /\b(?:called|named|save[sd]?\s+(?:it\s+|this\s+|that\s+)?(?:as|to|into)|write\s+(?:it\s+)?(?:to|into))\s+[`"']?([\p{L}\p{M}\w-]+(?:\.[\p{L}\p{M}\w-]+)*\.(?:md|markdown|txt|csv|tsv|json|pdf|docx?|odt|rtf|xlsx?|ods|html?))\b/giu;

export function requestedOutputFiles(requestText: string): string[] {
  return [...new Set([...requestText.matchAll(OUTPUT_FILE)].map((m) => m[1]))];
}

const key = (file: string) => {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

/** Stems of the files the request asks to produce ("rice_order" for "a note called rice_order.txt"). */
export function requestedOutputStems(requestText: string): string[] {
  return requestedOutputFiles(requestText).map((name) => name.toLowerCase().split('.')[0]);
}

export interface ListedEntry { name: string; size?: number; isDirectory?: boolean }

/** What one read gave the model of a file. */
export interface ReadLines { start: number; end: number; total: number; /** The content the lines are from. */ sha256?: string; /** Part of it was cut or taken out (a line too long for a page, a credential). */ incomplete?: boolean }
interface FileRead { file: string; total: number; ranges: LineRange[]; sha256?: string; incomplete: boolean; /** Nothing more is asked for. */ settled: boolean; /** Another tool took in the whole file. */ byTool?: boolean }

/** What the person is told about them: three by name, the others as a number, and none of which nearly every line was seen. */
export function partsUnread(files: ReadonlyArray<{ file: string; seen: number; total: number }>): string | null {
  const open = files.filter((f) => f.seen < f.total * 0.9).sort((a, b) => a.seen / a.total - b.seen / b.total); if (!open.length) return null;
  const named = open.slice(0, 3).map((f) => `${path.basename(f.file)} (${f.seen} of ${f.total} lines)`);
  return `read only in part: ${named.join(', ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}`;
}

export class FolderReadLedger {
  private readonly listed = new Map<string, string[]>();
  private readonly skippedFolders = new Map<string, string[]>();
  private readonly read = new Map<string, FileRead>();
  private readonly written = new Set<string>();
  private readonly created = new Set<string>();   // files that did not exist before this turn wrote them
  private readonly writtenPaths = new Map<string, string>();
  private readonly outputStems: string[];
  /** Belongs to the project and is not named in the request: never asked for. */
  private readonly beside = (file: string): boolean => isProjectFile(file) && !this.request.includes(path.basename(file).toLowerCase());
  private readonly request: string;

  /** With `within`, only the documents of that folder are asked for. */
  constructor(requestText = '', private readonly within: string | null = null) {
    this.outputStems = requestedOutputStems(requestText); this.request = requestText.toLowerCase();
  }

  noteListed(directory: string, entries: ListedEntry[]): void {
    const documents = entries.filter((entry) => (
      !entry.isDirectory
      && DOCUMENT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      && !(typeof entry.size === 'number' && entry.size > MAX_DOCUMENT_BYTES)
      && !this.outputStems.includes(entry.name.toLowerCase().split('.')[0])
      && !this.beside(entry.name)
      && !isCredentialFilePath(path.join(directory, entry.name)) // never read, so never asked for
    ));
    if (documents.length > MAX_DOCUMENTS_PER_FOLDER) {
      this.skippedFolders.set(directory, documents.map((entry) => path.join(directory, entry.name)));
      this.listed.set(key(directory), []);
      return;
    }
    this.listed.set(key(directory), documents.map((entry) => path.join(directory, entry.name)));
  }

  /** A read of these lines, or, without them, a tool that takes in the whole file. A search hit is not a read. */
  noteRead(file: string, lines?: ReadLines): void {
    const known = this.read.get(key(file));
    if (!lines) { this.read.set(key(file), { ...(known ?? { file, total: 0, ranges: [], incomplete: false }), settled: true, byTool: true }); return; }
    // Another content: the lines seen before are lines of a file that is gone.
    const same = known && known.total === lines.total && known.sha256 === lines.sha256 ? known : undefined;
    this.read.set(key(file), {
      file, total: lines.total, sha256: lines.sha256, settled: known?.settled ?? false, byTool: known?.byTool, incomplete: Boolean(same?.incomplete || lines.incomplete),
      ranges: coalesce(same?.ranges ?? [], [lines.start, lines.end]),
    });
  }

  /** The first line of the file nobody has seen yet; null when every line was. */
  unseenFrom(file: string): number | null {
    const r = this.read.get(key(file));
    if (!r || !r.total) return r?.settled ? null : 1;
    const from = r.ranges[0]?.[0] === 1 ? r.ranges[0][1] + 1 : 1;
    return from > r.total ? null : from;
  }

  /** The content the model has seen in full, line by line and with nothing taken out. */
  wholeContentSeen(file: string): string | null {
    const r = this.read.get(key(file));
    return r?.sha256 && r.total && !r.incomplete && this.unseenFrom(file) === null ? r.sha256 : null;
  }

  /**
   * Core has given what there is room for: the file is not asked for again, and the answer says what is missing. Also a file that could not be read
   * at all: a finished job could not write its last note, because it "had to read" a file with credentials that is never read (29 Dec 2026).
   */
  settle(file: string): void { const r = this.read.get(key(file)); if (r) r.settled = true; else this.read.set(key(file), { file, total: 0, ranges: [], incomplete: true, settled: true }); }

  /**
   * Files of which only some lines were seen. Not those this turn wrote itself: after 74 notes it looked at the head of each once more, and the person got
   * a wall of "was read only in part (3 of 10 lines)" about notes named like the documents (packaged app, 27 Dec 2026). Nor the files of a project, nor,
   * where something was written, program text: who changes a program reads the places that matter.
   */
  partlyRead(): Array<{ file: string; seen: number; total: number }> {
    return [...this.read.values()].filter((r) => !this.beside(r.file) && !(this.written.size && SOURCE_CODE.test(r.file))).filter((r) => r.total && !r.byTool && !this.created.has(key(r.file)) && this.unseenFrom(r.file) !== null)
      .map((r) => ({ file: r.file, seen: r.ranges.reduce((n, [a, b]) => n + b - a + 1, 0), total: r.total }));
  }

  /** Files whose reading was begun and not finished. */
  unfinished(except?: string): string[] {
    return this.partlyRead().map((r) => r.file).filter((f) => key(f) !== (except ? key(except) : null) && !this.read.get(key(f))!.settled && !this.written.has(key(f)));
  }

  hasListed(directory: string): boolean { return this.listed.has(key(directory)); }

  /** Whether this turn read a part of the file or wrote it. */
  touched(file: string): boolean { return this.read.has(key(file)) || this.written.has(key(file)); }

  /** Documents of which this turn has read at least a part (the model or Core). */
  readCount(): number { return this.read.size; }

  noteWritten(file: string): void { this.written.add(key(file)); this.writtenPaths.set(key(file), path.resolve(file)); }

  /** Record that this turn CREATED the file (it did not exist before). Only created files may be silently rewritten. */
  noteCreated(file: string): void { this.created.add(key(file)); }

  /** Whether this turn created the file (its own output) - a rewrite of something it produced is allowed under an envelope. */
  createdThisTurn(file: string): boolean { return this.created.has(key(file)); }

  writtenFiles(): string[] { return [...this.writtenPaths.values()]; }

  /** Relevant documents that were neither read to their end nor written by this turn (the target of a pending write excluded). */
  unread(except?: string): string[] {
    const skip = except ? key(except) : null;
    const out: string[] = [];
    const inside = this.within ? key(this.within) + path.sep : null;
    for (const files of this.listed.values()) {
      for (const file of files) {
        const k = key(file);
        if (inside && !k.startsWith(inside)) continue;
        if (k !== skip && !this.written.has(k) && !this.read.get(k)?.settled && this.unseenFrom(file) !== null) out.push(file);
      }
    }
    return out;
  }

  /** Folders whose documents were too many to require; the answer must say it did not examine them all. */
  /** Large folders of which some documents were not opened in this turn. One that was read from end to end is not among them. */
  oversizedFolders(): Array<{ directory: string; documents: number; unopened: number }> {
    return [...this.skippedFolders].map(([directory, files]) => ({ directory, documents: files.length, unopened: files.filter((f) => !this.touched(f)).length })).filter((f) => f.unopened > 0);
  }
}

export function unreadFilesNotice(unread: string[]): string {
  return unread.map((file) => path.basename(file)).join(', ');
}
