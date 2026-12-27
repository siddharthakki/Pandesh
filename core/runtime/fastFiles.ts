/**
 * Fast local file search (Build 247): content search and glob file-finding for chat tools.
 *
 * Live baseline 2026-12-01 (production, 14 days): disk reads were already fast (read_file p50 32 ms), but chat could only
 * match file NAMES, so finding a word meant listing folders and reading files one model round at a time. This module
 * uses ripgrep when it is on this PC (an existing tool, no new dependency) and a bounded Node walk otherwise.
 *
 * Authorization is NOT decided here: callers pass roots they already authorized and an `exclude` predicate (credential
 * files). Results are capped in count, line length and time; a cancelled turn stops the search.
 */
import * as cp from 'node:child_process';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Folders never searched (same spirit as the engine's search_files list). */
export const SEARCH_SKIP_DIRS = new Set([
  'node_modules', '.git', '.venv', 'venv', '__pycache__', '.next', '.cache',
  '.idea', '.vscode', '$recycle.bin', 'system volume information', 'appdata',
]);

const MAX_LINE_CHARS = 300;
const MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Lines shown of one file when a folder is searched; a search in named files only is bounded by maxResults. */
const LINES_PER_FILE = 20;
/** Lines looked at in one file. Repeated ones are told once, so this may be many more than are shown. */
const RAW_LINES_PER_FILE = 3_000;

let ripgrepPath: string | null | undefined;

function exists(p: string): boolean { try { return fs.statSync(p).isFile(); } catch { return false; } }

/** Locates rg.exe once: PANDESH_RG, beside the app, on PATH, or a winget install. Null when absent. */
export function findRipgrep(env: NodeJS.ProcessEnv = process.env, refresh = false): string | null {
  if (ripgrepPath !== undefined && !refresh) return ripgrepPath;
  const exe = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const candidates: string[] = [];
  if (env.PANDESH_RG) candidates.push(env.PANDESH_RG);
  const resources = (process as any).resourcesPath as string | undefined;
  if (resources) candidates.push(path.join(resources, exe), path.join(resources, 'bin', exe));
  for (const dir of String(env.PATH ?? env.Path ?? '').split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  if (process.platform === 'win32') {
    const winget = path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const pkg of fs.readdirSync(winget)) {
        if (!/^BurntSushi\.ripgrep/i.test(pkg)) continue;
        for (const sub of fs.readdirSync(path.join(winget, pkg))) candidates.push(path.join(winget, pkg, sub, exe));
      }
    } catch { /* no winget folder */ }
  }
  ripgrepPath = candidates.find(exists) ?? null;
  return ripgrepPath;
}

export interface ContentMatch { path: string; line: number; text: string; /** The same line again further down: it takes no place of another one. */ also?: number[] }
export interface ContentSearchResult {
  matches: ContentMatch[];
  /** Files with at least one match (may exceed matches.length when capped). */
  files: number;
  truncated: boolean;
  engine: 'ripgrep' | 'node';
  durationMs: number;
  /** Set when the search stopped early (time limit) or the pattern was invalid. */
  note?: string;
}

export interface ContentSearchInput {
  pattern: string;
  roots: string[];
  /** Glob over file paths, e.g. "*.md" or "src/**\/*.ts". */
  glob?: string;
  /** Treat the pattern as plain text (default) or as a regular expression. */
  regex?: boolean;
  caseSensitive?: boolean;
  maxResults?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  exclude?: (filePath: string) => boolean;
  /** Tests: use the Node walk even when ripgrep exists. */
  forceNode?: boolean;
}

/** A long line (a paragraph is one line) is shown around what was found, never cut before it. */
function clipAround(line: string, at: number): string {
  if (line.length <= MAX_LINE_CHARS) return line;
  let from = Math.max(0, Math.min(at - Math.floor(MAX_LINE_CHARS / 3), line.length - MAX_LINE_CHARS));
  // Start at a word, but only if one starts near.
  const space = from > 0 ? line.indexOf(' ', from) : -1;
  if (space >= 0 && space < Math.min(at, from + 20)) from = space + 1;
  const to = Math.min(line.length, from + MAX_LINE_CHARS);
  return `${from > 0 ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`;
}
const isFile = (p: string): boolean => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** What the search could not look at, in words: "No matches" alone would say more than was looked at. */
function notLookedAt(roots: readonly string[]): string[] {
  return roots.flatMap((r) => {
    try { const st = fs.statSync(r); return st.isFile() && st.size > MAX_FILE_BYTES ? [`${r} is larger than 4 MB and was not searched; read it with read_file`] : []; } catch { return [`there is no ${r}, so nothing was searched there`]; }
  });
}

/** Converts a simple glob (*, **, ?, {a,b}) into a RegExp over forward-slash paths. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  const g = glob.replace(/\\/g, '/');
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { const end = g.indexOf('}', i); if (end > i) { re += `(?:${g.slice(i + 1, end).split(',').map((p) => p.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`; i = end; } else re += '\\{'; }
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  // A glob without a slash matches the file name anywhere ("*.md").
  return g.includes('/') ? new RegExp(`(^|/)${re}$`, 'i') : new RegExp(`(^|/)${re}$`, 'i');
}

function runRipgrep(rg: string, args: string[], timeoutMs: number, signal: AbortSignal | undefined, onLine: (line: string) => boolean): Promise<{ timedOut: boolean; error?: string }> {
  return new Promise((resolve) => {
    const child = cp.spawn(rg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: createSanitizedChildEnvironment() });
    let buf = '';
    let stopped = false;
    let stderr = '';
    const stop = () => { if (!stopped) { stopped = true; try { child.kill(); } catch { /* gone */ } } };
    const timer = setTimeout(() => { stop(); resolve({ timedOut: true }); }, timeoutMs);
    const onAbort = () => stop();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stopped) return;
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!onLine(line)) { stop(); break; }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c: string) => { if (stderr.length < 2000) stderr += c; });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (buf && !stopped) onLine(buf);
      // rg exits 1 when nothing matched; 2 means an error (bad pattern, unreadable path) but may still have results.
      resolve({ timedOut: false, error: code === 2 && stderr ? stderr.split('\n')[0].slice(0, 200) : undefined });
    });
    child.on('error', (err) => { clearTimeout(timer); resolve({ timedOut: false, error: err.message }); });
  });
}

async function* walk(root: string, depth: number, signal?: AbortSignal): AsyncGenerator<string> {
  if (depth > 12 || signal?.aborted) return;
  if (depth === 0 && isFile(root)) { yield root; return; } // one file named as the place to search
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (signal?.aborted) return;
    const full = path.join(root, e.name);
    if (e.isDirectory()) {
      if (e.name.startsWith('.') || SEARCH_SKIP_DIRS.has(e.name.toLowerCase())) continue;
      yield* walk(full, depth + 1, signal);
    } else if (e.isFile() && !e.name.startsWith('.')) yield full; // hidden files skipped, as ripgrep does by default
  }
}

function relForGlob(root: string, file: string): string {
  return (path.relative(root, file) || path.basename(file)).replace(/\\/g, '/');
}

const LOOKS_LIKE_A_PATTERN = /\S\s*\|\s*\S|\.[*+]|\\[bdsw]|^\^|\$$|\[[^\]\s]+\]/;
/**
 * Content search over authorized roots. Plain text by default; `regex: true` for a regular expression. "key|Lorenz" as plain text is in no file: when
 * nothing is found and the words are written like a pattern, they are taken as one, and the result says so. A question about the keys of a club got
 * "stands nowhere in the minutes" because of that bar (27 Dec 2026).
 */
export async function searchContent(input: ContentSearchInput): Promise<ContentSearchResult> {
  const plain = await searchOnce(input);
  if (input.regex || plain.matches.length || plain.truncated || !LOOKS_LIKE_A_PATTERN.test(input.pattern)) return plain;
  try { new RegExp(input.pattern); } catch { return plain; }
  const again = await searchOnce({ ...input, regex: true, ignoreCase: !input.caseSensitive });
  return again.matches.length ? { ...again, durationMs: plain.durationMs + again.durationMs, note: [`not there word for word; searched as a pattern`, again.note].filter(Boolean).join('; ') } : plain;
}

async function searchOnce(input: ContentSearchInput & { ignoreCase?: boolean }): Promise<ContentSearchResult> {
  const started = Date.now();
  const maxResults = Math.max(1, Math.min(Number(input.maxResults ?? 50), 200));
  const timeoutMs = Math.max(500, Math.min(Number(input.timeoutMs ?? 15_000), 60_000));
  const exclude = input.exclude ?? (() => false);
  const matches: ContentMatch[] = [];
  const files = new Set<string>();
  let truncated = false;
  // One file, by its path or by its name as the glob: all of its lines may be shown.
  const perFileLimit = input.roots.every(isFile) || (input.glob && !/[*?{[]/.test(input.glob)) ? maxResults : LINES_PER_FILE;
  const told = new Map<string, ContentMatch>(); // a line that stands there word for word again
  const again = (file: string, line: number, text: string): boolean => { const m = told.get(`${file}\u0000${text.trim()}`); if (m) (m.also ??= []).push(line); return Boolean(m); };
  const add = (file: string, line: number, text: string, at: number) => { const m: ContentMatch = { path: file, line, text: clipAround(text, at) }; told.set(`${file}\u0000${text.trim()}`, m); matches.push(m); };
  const ofFile = new Map<string, number>();
  const unlooked = notLookedAt(input.roots);
  const noteOf = (more?: string): { note?: string } => { const all = [...unlooked, ...(more ? [more] : [])]; return all.length ? { note: all.join('; ') } : {}; };
  const rg = input.forceNode ? null : findRipgrep();
  if (rg) {
    const args = ['--json', '--max-columns', String(MAX_LINE_CHARS), '--max-filesize', '4M', '--max-count', String(RAW_LINES_PER_FILE)];
    if (!input.regex) args.push('--fixed-strings');
    args.push(input.caseSensitive ? '--case-sensitive' : input.ignoreCase ? '--ignore-case' : '--smart-case');
    for (const d of SEARCH_SKIP_DIRS) args.push('--glob', `!${d}`);
    if (input.glob) args.push('--glob', input.glob);
    args.push('--regexp', input.pattern, '--', ...input.roots.filter((r) => fs.existsSync(r)));
    if (input.roots.every((r) => !fs.existsSync(r))) return { matches, files: 0, truncated: false, engine: 'ripgrep', durationMs: Date.now() - started, ...noteOf() };
    const run = await runRipgrep(rg, args, timeoutMs, input.signal, (line) => {
      let evt: any;
      try { evt = JSON.parse(line); } catch { return true; }
      if (evt?.type !== 'match') return true;
      const file = evt.data?.path?.text;
      if (!file || exclude(file)) return true;
      files.add(file); const text = String(evt.data.lines?.text ?? '').replace(/\r?\n$/, ''); const line_ = Number(evt.data.line_number ?? 0);
      if (again(file, line_, text)) return true;
      if (matches.length >= maxResults) { truncated = true; return files.size < maxResults * 4; }
      const n = (ofFile.get(file) ?? 0) + 1; ofFile.set(file, n);
      if (n > perFileLimit) { truncated = true; return true; }
      add(file, line_, text, Math.max(0, text.indexOf(String(evt.data.submatches?.[0]?.match?.text ?? ''))));
      return true;
    });
    return { matches, files: files.size, truncated: truncated || run.timedOut, engine: 'ripgrep', durationMs: Date.now() - started, ...noteOf(run.timedOut ? `stopped after ${timeoutMs} ms` : run.error) };
  }
  // Node fallback: bounded walk, plain-text or regex line match, binary files skipped.
  let test: (line: string) => number;
  try {
    if (input.regex) { const re = new RegExp(input.pattern, input.caseSensitive ? '' : 'i'); test = (l) => l.search(re); }
    else if (input.caseSensitive) test = (l) => l.indexOf(input.pattern);
    else { const p = input.pattern.toLowerCase(); test = (l) => l.toLowerCase().indexOf(p); }
  } catch (err: any) {
    return { matches, files: 0, truncated: false, engine: 'node', durationMs: Date.now() - started, note: `invalid pattern: ${err?.message ?? err}` };
  }
  const globRe = input.glob ? globToRegExp(input.glob) : null;
  const deadline = started + timeoutMs;
  let note: string | undefined;
  outer: for (const root of input.roots) {
    for await (const file of walk(root, 0, input.signal)) {
      if (Date.now() > deadline) { truncated = true; note = `stopped after ${timeoutMs} ms`; break outer; }
      if (globRe && !globRe.test(relForGlob(root, file))) continue;
      if (exclude(file)) continue;
      let data: Buffer;
      try { const st = await fs.promises.stat(file); if (st.size > MAX_FILE_BYTES) continue; data = await fs.promises.readFile(file); } catch { continue; }
      if (data.subarray(0, 8000).includes(0)) continue;
      const lines = data.toString('utf8').split(/\r?\n/);
      let perFile = 0;
      for (let i = 0; i < lines.length; i++) {
        const at = test(lines[i]);
        if (at < 0) continue;
        files.add(file); if (again(file, i + 1, lines[i])) continue;
        if (matches.length >= maxResults) { truncated = true; break; }
        if (++perFile > perFileLimit) { truncated = true; break; }
        add(file, i + 1, lines[i], at);
      }
      if (truncated && files.size >= maxResults * 4) break outer;
    }
  }
  return { matches, files: files.size, truncated, engine: 'node', durationMs: Date.now() - started, ...noteOf(note) };
}

export interface FindFilesResult { files: Array<{ path: string; size: number; modified: string }>; truncated: boolean; engine: 'ripgrep' | 'node'; durationMs: number; note?: string }

/** Glob file-finding ("**\/*.pdf", "invoice*", "src/**\/*.ts"), newest first. */
export async function findFiles(input: { glob: string; roots: string[]; maxResults?: number; timeoutMs?: number; signal?: AbortSignal; exclude?: (p: string) => boolean; includeHidden?: boolean; forceNode?: boolean }): Promise<FindFilesResult> {
  const started = Date.now();
  const maxResults = Math.max(1, Math.min(Number(input.maxResults ?? 50), 500));
  const timeoutMs = Math.max(500, Math.min(Number(input.timeoutMs ?? 15_000), 60_000));
  const exclude = input.exclude ?? (() => false);
  const found: string[] = [];
  let truncated = false;
  let engine: 'ripgrep' | 'node' = 'node';
  let note: string | undefined;
  // A bare name without wildcards finds that name anywhere ("report.pdf" -> "**/report.pdf"); a name fragment matches loosely.
  const glob = /[*?{]/.test(input.glob) ? input.glob : `*${input.glob}*`;
  const cap = maxResults * 10;
  const rg = input.forceNode ? null : findRipgrep();
  if (rg) {
    engine = 'ripgrep';
    const args = ['--files', '--glob-case-insensitive'];
    if (input.includeHidden) args.push('--hidden');
    for (const d of SEARCH_SKIP_DIRS) args.push('--glob', `!${d}`);
    args.push('--glob', glob, '--', ...input.roots);
    const run = await runRipgrep(rg, args, timeoutMs, input.signal, (line) => {
      const file = line.trim();
      if (!file || exclude(file)) return true;
      found.push(file);
      if (found.length >= cap) { truncated = true; return false; }
      return true;
    });
    if (run.timedOut) { truncated = true; note = `stopped after ${timeoutMs} ms`; }
  } else {
    const re = globToRegExp(glob);
    const deadline = started + timeoutMs;
    outer: for (const root of input.roots) {
      for await (const file of walk(root, 0, input.signal)) {
        if (Date.now() > deadline) { truncated = true; note = `stopped after ${timeoutMs} ms`; break outer; }
        if (!re.test(relForGlob(root, file)) || exclude(file)) continue;
        found.push(file);
        if (found.length >= cap) { truncated = true; break outer; }
      }
    }
  }
  const stats = await Promise.all(found.map(async (p) => { try { const s = await fs.promises.stat(p); return { path: p, size: s.size, modified: s.mtime.toISOString(), t: s.mtimeMs }; } catch { return null; } }));
  const files = stats.filter((s): s is NonNullable<typeof s> => Boolean(s)).sort((a, b) => b.t - a.t);
  if (files.length > maxResults) truncated = true;
  return { files: files.slice(0, maxResults).map(({ t: _t, ...f }) => f), truncated, engine, durationMs: Date.now() - started, ...(note ? { note } : {}) };
}
