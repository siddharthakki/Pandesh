/**
 * What a read-back cannot prove. "The file is there and holds what was written" says that the text was stored, not that it is right. When the
 * work was to take figures or facts out of other files, only a comparison with those files shows that, and mostly nobody makes one (live
 * 2026-12-22: a quarterly report with wrong figures was shown as "Done and checked"). Core says so from its own records: the turn read other files, or ran a
 * command that could have, and made or changed a document. No model is asked whether the document is right.
 *
 * What counts as a check: figures that Core itself recomputed from their sources (prove_figures), when every figure of the document is among
 * them or stands in the request. A check of the code that passed after the change settles only what a text without open figures says about it. Recalculated totals of a
 * workbook do not show that the numbers typed into it are the ones in the files.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { isNonMutatingShellCommand } from '../domain/mutationPolicy';
import type { JournalRef } from '../domain/toolJournal';
import { proveOverview } from './overviewProof';
import { proveTable, type TableProof } from './tableProof';

export const FIGURES_NOT_CHECKED = 'whether the figures are right';
export const FACTS_NOT_CHECKED = 'whether what it says agrees with the files it was made from';

const DOCUMENT = /\.(?:md|markdown|txt|csv|tsv|rtf|docx|xlsx|xlsm|pptx|odt|ods|pdf|html?)$/i;
const CODE = /\.(?:m?[jt]sx?|cjs|py|java|kt|cs|cpp|cc?|h|go|rs|rb|php|swift|sh|ps1|sql|css)$/i;
const CONTENT_READS: ReadonlySet<string> = new Set(['read_file', 'read_file_outside_workspace', 'document_read', 'document_ocr', 'gmail_read_attachment', 'drive_read_file']);
/** Mails, web pages, the calendar and searches also give figures. They name no file that was read, so they count by what they returned, and only for figures. */
const OTHER_READS: ReadonlySet<string> = new Set(['gmail_read_thread', 'gmail_search', 'gmail_analyze_inbox', 'gmail_recurring_payments', 'calendar_list_events', 'drive_search', 'browser_read', 'operate_browser_read', 'get_weather', 'get_route', 'web_research', 'governed_research', 'search_content', 'search_second_brain', 'search_chats']);
const COMMANDS = /^(?:run_checks|run_command)$/;
const OFFICE = /\.(?:pdf|docx|xlsx|xlsm|pptx|odt|ods)$/i;
const MAX_TEXT = 2 * 1024 * 1024;

/** The values of the numbers in a text. "1.234,50", "1,234.50" and "1234.5" are the same; one that can be read two ways gives both. Dates, years and list numbers are no figures. */
export function figuresIn(text: string): Set<string> {
  const plain = text.replace(/^[ \t]*\d{1,3}[.)][ \t]/gm, ' ').replace(/\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?\b|\b\d{1,2}\.\d{1,2}\.\d{2,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
  const out = new Set<string>();
  for (const m of plain.matchAll(/(?<![\p{L}\p{N}_.,])\d(?:[\d.,'’ \u00a0\u202f]*\d)?(?![\p{L}\p{N}_])/gu)) {
    // A space parts thousands only in groups of three; otherwise two numbers stand next to each other.
    const parts = /^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?$/.test(m[0]) ? [m[0].replace(/[ \u00a0\u202f]/g, '')] : m[0].split(/[ \u00a0\u202f]+/);
    for (const p of parts) for (const v of readings(p)) if (!/^(?:19|20)\d{2}$/.test(p)) out.add(v);
  }
  return out;
}
function readings(raw: string): string[] {
  const t = raw.replace(/['’]/g, '').replace(/[.,]+$/, '');
  if (!/\d/.test(t)) return [];
  const last = Math.max(t.lastIndexOf('.'), t.lastIndexOf(','));
  const num = (s: string) => String(Number(s));
  if (last < 0) return [num(t)];
  const whole = t.slice(0, last).replace(/[.,]/g, ''); const rest = t.slice(last + 1);
  const mark = t[last]!; const several = t.split(mark).length > 2;
  if (several) return [num(t.replace(/[.,]/g, ''))];
  const decimal = num(`${whole || '0'}.${rest}`);
  return rest.length === 3 && !/[.,]/.test(t.slice(0, last)) ? [decimal, num(whole + rest)] : [decimal];
}

interface Row { toolName: string; argsJson: string; refsJson: string; resultText: string | null }
const parse = <T>(s: string | null | undefined, none: T): T => { try { return (JSON.parse(s ?? '') as T) ?? none; } catch { return none; } };
const key = (p: string) => path.win32.normalize(p.replace(/\//g, '\\')).replace(/\\+$/, '').toLowerCase();

/** The found lines of a content search ("path:line: text" under a line that counts them) that are not in the documents made here. */
const hitsElsewhere = (result: string, madeNames: ReadonlySet<string>): string => result.split('\n').flatMap((line) => {
  const hit = /^(.+?):\d+: ?(.*)$/.exec(line);
  return hit && !madeNames.has(path.win32.basename(key(hit[1]!))) ? [hit[2]!] : [];
}).join('\n');
/** The words and numbers that the calls put into a document, or null when they show none (a command made it). */
function givenTo(rows: Row[]): string | null {
  const out: string[] = [];
  const walk = (v: unknown, name: string): void => {
    if (typeof v === 'number') out.push(String(v));
    else if (typeof v === 'string') { if (!/^(?:output|source|path|filePath|cell|range|formula|image)$/i.test(name)) out.push(v); }
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, Array.isArray(v) ? name : k);
  };
  for (const r of rows) walk(parse<Record<string, unknown>>(r.argsJson, {}), '');
  return out.length ? out.join('\n') : null;
}

/** The proof of a table against the files that were read for it, one line each, or of an overview against the tables that were read for it; null when it is neither. */
function tableProofOf(db: CoreDatabase, attemptId: string, file: string): TableProof | null {
  const overview = /\.(?:md|markdown|txt)$/i.test(file);
  if (!overview && !/\.(?:csv|tsv)$/i.test(file)) return null;
  const wanted = overview ? /\.(?:csv|tsv)$/i : /\.(?:txt|md|markdown|eml)$/i;
  try {
    const rows = db.all<{ toolName: string; refsJson: string }>("SELECT toolName, refsJson FROM tool_execution_journal WHERE attemptId = ? AND status = 'succeeded'", [attemptId]).filter((r) => CONTENT_READS.has(r.toolName));
    const files = [...new Map(rows.flatMap((r) => parse<JournalRef[]>(r.refsJson, [])).filter((x) => x.role === 'read' && x.id && path.isAbsolute(String(x.id)) && wanted.test(String(x.id)) && key(String(x.id)) !== key(file)).map((x) => [key(String(x.id)), String(x.id)])).values()].slice(0, 300);
    const small = (f: string) => { const st = fs.statSync(f); if (st.size > MAX_TEXT) throw new Error('too large'); return fs.readFileSync(f, 'utf8'); };
    if (overview) return proveOverview(small(file), files.map((f) => ({ file: f, text: small(f) })));
    if (files.length < 2) return null;
    const siblings = [...new Set(files.map((f) => path.dirname(f)))].flatMap((d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && key(path.join(d, e.name)) !== key(file) && files.some((f) => path.dirname(f) === d && path.extname(f).toLowerCase() === path.extname(e.name).toLowerCase())).map((e) => path.join(d, e.name)));
    return proveTable(small(file), files.map((f) => ({ file: f, text: small(f) })), siblings);
  } catch { return null; }
}
/** The tables made here that Core itself held against their sources and found right. */
export const tablesProven = (db: CoreDatabase, attemptId: string, made: readonly string[]): string[] => made.filter((f) => tableProofOf(db, attemptId, f)?.proven);

/** What nobody compared, in words that follow "Not checked:", or null when there is nothing of the kind. */
export function notCompared(db: CoreDatabase, attemptId: string, input: { made: string[]; requestText: string; checks: ReadonlyArray<{ name: string; ok: boolean }> }): string | null {
  const documents = input.made.filter((f) => DOCUMENT.test(f));
  if (!documents.length) return null;
  // A test that passed speaks for the code. It settles what a note beside it says about the change, never a figure in a document.
  const codeChecked = input.made.some((f) => CODE.test(f)) && input.checks.some((c) => c.name === 'check_passed_after_change' && c.ok);
  let rows: Row[];
  try { rows = db.all<Row>("SELECT toolName, argsJson, refsJson, resultText FROM tool_execution_journal WHERE attemptId = ? AND status = 'succeeded' ORDER BY seq", [attemptId]); } catch { return null; }
  const made = new Set(input.made.map(key)); const madeNames = new Set(input.made.map((f) => path.win32.basename(key(f))));
  const refsOf = (r: Row, roles: string[]) => parse<JournalRef[]>(r.refsJson, []).filter((x) => (x.kind === 'file' || x.kind === 'document') && x.id && roles.includes(x.role)).map((x) => String(x.id));
  const isMade = (f: string) => made.has(key(f)) || (!path.win32.isAbsolute(f) && madeNames.has(path.win32.basename(key(f))));
  const sources = rows.some((r) => CONTENT_READS.has(r.toolName) && refsOf(r, ['read']).some((f) => !isMade(f)));
  // A search that found a figure only in the document itself was made to find the place to change.
  const figuresFromElsewhere = !sources && rows.some((r) => OTHER_READS.has(r.toolName) && figuresIn(r.toolName === 'search_content' ? hitsElsewhere(String(r.resultText ?? ''), madeNames) : String(r.resultText ?? '')).size > 0);
  // Moving and copying write nothing new.
  const written = rows.filter((r) => r.toolName !== 'move_file' && r.toolName !== 'copy_file').flatMap((r) => refsOf(r, ['created', 'modified'])).map((f) => path.win32.basename(key(f)));
  const own = documents.filter((f) => written.includes(path.win32.basename(key(f))));
  const byCommand = rows.some((r) => COMMANDS.test(r.toolName) && !isNonMutatingShellCommand(String(parse<{ command?: string }>(r.argsJson, {}).command ?? '')))
    ? documents.filter((f) => !rows.some((r) => refsOf(r, ['created', 'modified']).some((x) => path.win32.basename(key(x)) === path.win32.basename(key(f))))) : [];
  const tables = new Map(documents.map((f) => [f, tableProofOf(db, attemptId, f)] as const));
  const derived = [...(sources || figuresFromElsewhere ? own : []), ...byCommand].filter((f) => !tables.get(f)?.proven);
  if (!derived.length) return null;
  const said = [...new Set(derived.map((f) => tables.get(f)?.open).filter(Boolean))]; if (said.length) return said.join('; ').slice(0, 400);

  const known = figuresIn(input.requestText);
  for (const r of rows) {
    if (r.toolName === 'prove_figures') for (const m of String(r.resultText ?? '').matchAll(/^VERIFIED ".*" \(([^)]+?)\): /gm)) for (const v of figuresIn(m[1]!)) known.add(v);
    // What stood in the document before the change is not this turn's work.
    if (r.toolName === 'read_file' && refsOf(r, ['read']).length && refsOf(r, ['read']).every(isMade)) for (const v of figuresIn(String(r.resultText ?? '').replace(/^\d+: /gm, ''))) known.add(v);
  }
  let figures = 0; let proven = false; let unread = false;
  for (const f of derived) {
    if (sources && /\.(?:xlsx|xlsm|ods)$/i.test(f)) return FIGURES_NOT_CHECKED;
    // With no file read, an Office file is judged by what was put into it: a thank-you letter after reading a mail has no open figure.
    let text: string | null = !sources && OFFICE.test(f) ? givenTo(rows.filter((r) => refsOf(r, ['created', 'modified']).some((x) => path.win32.basename(key(x)) === path.win32.basename(key(f))))) : null;
    if (text === null && /\.(?:xlsx|xlsm|ods)$/i.test(f)) return FIGURES_NOT_CHECKED;
    if (text === null) try { const st = fs.statSync(f); if (st.isFile() && st.size <= MAX_TEXT && !/\.(?:docx|pptx|odt|pdf)$/i.test(f)) text = fs.readFileSync(f, 'utf8'); } catch { /* gone or not readable */ }
    if (text === null) { unread = true; continue; }
    const all = [...figuresIn(text)]; const open = all.filter((v) => !known.has(v));
    figures += open.length; if (all.length && !open.length) proven = true;
  }
  if (figures) return FIGURES_NOT_CHECKED;
  if ((codeChecked || (figuresFromElsewhere && !byCommand.length)) && !unread) return null;
  // All its figures were recomputed or given: then the figures are not the open point; a text without any figure still says something about its sources.
  return proven && !unread && rows.some((r) => r.toolName === 'prove_figures') ? null : FACTS_NOT_CHECKED;
}
