/**
 * A program that reads a file nobody has looked at is written for a file that was made up: commas for semicolons, "description" for
 * "text". Its own tests pass, because they use the same made-up file (23 December 2026: a tool for bank.csv, which lay in the folder).
 * After such a program is written, Core shows how the real file begins, once per file and turn. It holds nothing back.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const PROGRAM = /\.(?:py|[cm]?[jt]sx?|ps1|sh|rb|go|rs|java|cs|php|r|html?)$/i;
const DATA_NAME = String.raw`[\p{L}\d_][\p{L}\d_.()\\/-]*\.(?:csv|tsv|json|jsonl|xml|ya?ml|ini|txt|log)`;
/** Files of the project itself, which a program names without reading data from them. */
const NOT_DATA = /^(?:package(?:-lock)?|tsconfig.*|jsconfig|composer|launch|settings|requirements.*|robots|license|readme)\./i;
const LINES = 6; const CHARS = 500; const MOST = 3; const MAX_BYTES = 20 * 1024 * 1024;

export interface UnreadInputHost {
  requestText: string;
  workspace: string | null;
  /** Whether this turn read or wrote the file, or knows its content from before. */
  known: (file: string) => boolean;
  mayRead: (file: string) => boolean;
  hide: (text: string) => string;
}

/** The beginning of a text file, or null: not a text, empty, or not to be read. */
function beginning(file: string): string | null {
  let fd: number | undefined;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || !st.size || st.size > MAX_BYTES) return null;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(Math.min(st.size, CHARS * 8));
    const got = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0));
    if (got.includes(0)) return null;
    const lines = got.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    const head = lines.slice(0, LINES).join('\n');
    return head.length > CHARS ? `${head.slice(0, CHARS)}…` : lines.length > LINES || got.length < st.size ? `${head}\n…` : head;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* gone */ } }
}

/** What to tell the model beside the result of the write; '' when there is nothing. `shown` keeps what was told in this turn. */
export function unreadInputsNote(file: string, content: string, host: UnreadInputHost, shown: Set<string>): string {
  if (!PROGRAM.test(file)) return '';
  const inCode = [...content.matchAll(new RegExp(`["'\`](${DATA_NAME})["'\`]`, 'giu'))].map((m) => m[1]);
  const inRequest = [...host.requestText.matchAll(new RegExp(`(?<![\\p{L}\\d_.\\\\/:-])(${DATA_NAME})(?![\\p{L}\\d_])`, 'giu'))].map((m) => m[1]);
  const parts: string[] = [];
  for (const name of new Set([...inRequest, ...inCode])) {
    if (parts.length >= MOST) break;
    if (NOT_DATA.test(path.basename(name))) continue;
    const full = [path.dirname(file), host.workspace].filter((d): d is string => Boolean(d)).map((d) => path.resolve(d, name)).find((p) => fs.existsSync(p));
    if (!full || shown.has(full.toLowerCase()) || host.known(full) || !host.mayRead(full)) continue;
    const head = beginning(full);
    if (head === null) continue;
    shown.add(full.toLowerCase());
    parts.push(`${name} begins:\n${host.hide(head)}`);
  }
  if (!parts.length) return '';
  return `\nNOT READ YET: ${parts.length === 1 ? 'a file of this work is' : 'files of this work are'} there and you have not looked at ${parts.length === 1 ? 'it' : 'them'}.\n${parts.join('\n\n')}\nCompare the program and its tests with this: the separator, the names of the columns or keys, the form of dates and numbers. Correct what does not fit.`;
}
