/**
 * What is in the person's own papers, without a folder being opened: Documents, Desktop and Downloads (wherever Windows has them), PDF, Word, Excel,
 * text, and scans and pictures through OCR (windowsOcr.ts). Owner, 31 December 2026: "autonomous discovery without manually opening folders",
 * "OCR for scanned documents".
 *
 * It is a copy that can be thrown away: its own file (papers.db) in Pandesh's data folder, never in core.db, never sent anywhere, and only given to
 * a model on this PC. Credential files and system folders are left out (wholePcRead.ts), program folders too. Turning it off deletes it.
 *
 * It works in the background in small steps: a paper is read once for each state it is in (path, size, time), a paper that fails is tried twice, and
 * when nothing changed nothing is written.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractDocument } from '../attachments/documentExtraction';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { toFtsAnyQuery, toFtsQuery } from '../domain/secondBrain';
import { isCredentialFilePath } from '../platform/credentialStore';
import { userFolders } from '../platform/userFolders';
import { wholePcReadable } from './wholePcRead';
import { ppOcrHome } from './ppOcr';
import { readScan } from './windowsOcr';

const DOCUMENT: Record<string, string> = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const TEXT = /\.(?:txt|md|csv|tsv|eml|ics|rtf)$/i; const PICTURE = /\.(?:png|jpe?g|tiff?|bmp)$/i;
const SKIP_DIR = /^(?:\..*|node_modules|dist|build|out|target|vendor|venv|__pycache__|site-packages|\$recycle\.bin)$/i;
const SECRET = /(?:credential|secret|passw|kennw|token|private.?key|seed.?phrase|recovery.?codes?|tan.?liste)/i;
const MAX_ENTRIES = 40_000; const MAX_PAPERS = 20_000; const MAX_BYTES = 25 * 1024 * 1024; const MAX_TEXT_BYTES = 2 * 1024 * 1024; const MAX_CHARS = 400_000;
export const MAX_TRIES = 2;
/** The reader of scans; a higher number reads the scans of an older one again, once. 2: PP-OCRv6. */
const READER = 2;
/** Fewer letters than this on a page: a picture of a page, not a text. */
const SCAN_BELOW = 25;

interface Row { id: number; path: string; size: number; mtime: number; state: string; tries: number }
export interface PaperHit { path: string; page: number | null; text: string; modified: string; scan: boolean }
export interface PapersStatus { on: boolean; papers: number; read: number; scans: number; waiting: number; unreadable: number }

const SETTINGS = 'papers-settings.json';
export function papersOn(dataDir: string): boolean { try { return (JSON.parse(fs.readFileSync(path.join(dataDir, SETTINGS), 'utf8')) as { on?: unknown }).on !== false; } catch { return true; } }

export class Papers {
  private db: CoreDatabase | null = null; private listedAt = 0; private busy: Promise<unknown> = Promise.resolve();
  constructor(private readonly dataDir: string, private readonly opts: { roots?: () => string[]; scan?: typeof readScan; reader?: () => boolean; readable?: (p: string) => boolean } = {}) {}

  private get file(): string { return path.join(this.dataDir, 'papers.db'); }
  /** There is something to look at. A turn asks this first: it must not make (and hold) an empty copy where the background never ran. */
  get made(): boolean { return this.db !== null || fs.existsSync(this.file); }
  private open(): CoreDatabase {
    if (this.db) return this.db;
    const make = () => { const db = openDatabase(this.file); db.exec(`CREATE TABLE IF NOT EXISTS paper (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE COLLATE NOCASE, size INTEGER NOT NULL, mtime INTEGER NOT NULL, state TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS paper_state ON paper(state);
      CREATE VIRTUAL TABLE IF NOT EXISTS paper_text USING fts5(text, paper UNINDEXED, page UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');`); return db; };
    // A copy that does not open is made anew: it holds nothing that is not on the disk.
    try { this.db = make(); } catch { for (const x of ['', '-wal', '-shm']) fs.rmSync(this.file + x, { force: true }); this.db = make(); }
    const db = this.db;
    // Read by the weaker OCR before: what was found stays until the better reading replaces it.
    if ((db.get<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0) < READER && (this.opts.reader ?? (() => Boolean(ppOcrHome())))()) db.transaction(() => {
      db.run("UPDATE paper SET state = 'scan', tries = 0 WHERE state IN ('read_scan', 'no_text', 'failed') AND (path LIKE '%.pdf' OR path LIKE '%.png' OR path LIKE '%.jpg' OR path LIKE '%.jpeg' OR path LIKE '%.tif' OR path LIKE '%.tiff' OR path LIKE '%.bmp')"); db.exec(`PRAGMA user_version = ${READER}`);
    });
    return db;
  }
  close(): void { try { this.db?.close(); } catch { /* closed */ } this.db = null; }

  private roots(): string[] {
    if (this.opts.roots) return this.opts.roots();
    const f = userFolders(); return [...new Set([f.Documents, f.Desktop, f.Downloads].filter((x): x is string => Boolean(x)))];
  }
  private readable(p: string): boolean { return this.opts.readable ? this.opts.readable(p) : wholePcReadable(p, process.env, isCredentialFilePath) && !isCredentialFilePath(p); }

  /** What is on the disk now: new and changed papers are marked, those that are gone are taken out. Writes only what differs. */
  async list(everyMs = 0): Promise<void> {
    if (everyMs && Date.now() - this.listedAt < everyMs) return;
    const db = this.open(); const found = new Map<string, { path: string; size: number; mtime: number }>(); let looked = 0; const lost = new Set<string>();
    for (const root of this.roots()) {
      const queue: Array<[string, number]> = [[root, 0]];
      while (queue.length && looked < MAX_ENTRIES && found.size < MAX_PAPERS) {
        const [dir, depth] = queue.shift()!; let entries: fs.Dirent[];
        // A folder that cannot be read just now (a drive that sleeps) is no empty folder: its papers stay.
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { lost.add(dir.toLowerCase()); continue; }
        // A program's folder is no place for papers.
        if (entries.some((e) => e.name === '.git' || e.name === 'package.json' || e.name === 'pyvenv.cfg')) continue;
        for (const e of entries) {
          looked += 1; const full = path.join(dir, e.name);
          if (e.isDirectory()) { if (depth < 8 && !SKIP_DIR.test(e.name)) queue.push([full, depth + 1]); continue; }
          const ext = path.extname(e.name).toLowerCase();
          if (!e.isFile() || e.name.startsWith('~$') || SECRET.test(e.name) || !(ext in DOCUMENT || TEXT.test(e.name) || PICTURE.test(e.name)) || !this.readable(full)) continue;
          try { const s = await fs.promises.stat(full); if (s.size > 0 && s.size <= MAX_BYTES) found.set(full.toLowerCase(), { path: full, size: s.size, mtime: Math.round(s.mtimeMs) }); } catch { /* gone meanwhile */ }
        }
      }
    }
    const complete = looked < MAX_ENTRIES && found.size < MAX_PAPERS; const known = db.all<Row>('SELECT id, path, size, mtime, state, tries FROM paper'); const have = new Map(known.map((r) => [r.path.toLowerCase(), r]));
    const add = [...found.values()].filter((f) => !have.has(f.path.toLowerCase())); const changed = [...found.values()].flatMap((f) => { const r = have.get(f.path.toLowerCase()); return r && (r.size !== f.size || r.mtime !== f.mtime) ? [{ ...f, id: r.id }] : []; });
    const gone = complete ? known.filter((r) => !found.has(r.path.toLowerCase()) && ![...lost].some((d) => r.path.toLowerCase().startsWith(d))) : [];
    if (add.length || changed.length || gone.length) db.transaction(() => {
      for (const f of add) db.run("INSERT INTO paper (path, size, mtime, state) VALUES (?, ?, ?, 'new')", [f.path, f.size, f.mtime]);
      for (const f of changed) db.run("UPDATE paper SET size = ?, mtime = ?, state = 'new', tries = 0 WHERE id = ?", [f.size, f.mtime, f.id]);
      for (const r of gone) { db.run('DELETE FROM paper_text WHERE paper = ?', [r.id]); db.run('DELETE FROM paper WHERE id = ?', [r.id]); }
    });
    this.listedAt = Date.now();
  }

  /** Reads papers that wait, the newest first, until the time is over. `scans`: also those that need OCR. Returns how many were done. */
  read(o: { budgetMs: number; scans?: boolean; signal?: AbortSignal }): Promise<number> {
    const run = this.busy.then(() => this.readNow(o), () => this.readNow(o)); this.busy = run.catch(() => undefined); return run;
  }
  private async readNow(o: { budgetMs: number; scans?: boolean; signal?: AbortSignal }): Promise<number> {
    const db = this.open(); const until = Date.now() + o.budgetMs; let done = 0;
    while (Date.now() < until && !o.signal?.aborted) {
      const r = db.get<Row>("SELECT id, path, size, mtime, state, tries FROM paper WHERE state = 'new' ORDER BY mtime DESC LIMIT 1") ?? (o.scans ? db.get<Row>("SELECT id, path, size, mtime, state, tries FROM paper WHERE state = 'scan' ORDER BY mtime DESC LIMIT 1") : undefined);
      if (!r) break;
      let pages: Array<{ page: number | null; text: string }> = []; let state: string;
      try {
        if (r.state === 'scan') {
          const got = await (this.opts.scan ?? readScan)(r.path, { signal: o.signal }); if (o.signal?.aborted) break;
          if (!got) throw new Error('no text');
          pages = got.pages.map((text, i) => ({ page: /\.pdf$/i.test(r.path) ? i + 1 : null, text })); state = pages.some((p) => (p.text.match(/\p{L}{3,}/gu) ?? []).length >= 5) ? 'read_scan' : 'no_text';
        } else {
          const kind = path.extname(r.path).toLowerCase();
          if (PICTURE.test(r.path)) { pages = []; state = 'scan'; }
          else if (kind in DOCUMENT) { pages = ((await extractDocument(r.path, DOCUMENT[kind]!))?.sections ?? []).map((s) => ({ page: s.page, text: s.text })); const letters = pages.reduce((n, p) => n + p.text.replace(/\s/g, '').length, 0); state = kind === '.pdf' && letters < SCAN_BELOW * Math.max(1, pages.length) ? 'scan' : letters ? 'read' : 'no_text'; }
          else { if (r.size > MAX_TEXT_BYTES) { pages = []; state = 'no_text'; } else { const text = await fs.promises.readFile(r.path, 'utf8'); pages = text.includes('\u0000') ? [] : [{ page: null, text }]; state = pages.length ? 'read' : 'no_text'; } }
        }
      } catch { state = r.tries + 1 >= MAX_TRIES ? 'failed' : r.state; }
      let room = MAX_CHARS; const keep = pages.flatMap((p) => { const text = p.text.slice(0, room).trim(); room -= text.length; return text ? [{ page: p.page, text }] : []; });
      db.transaction(() => {
        // Changed while it was read: it stands as new again and is read once more.
        const now = db.get<Row>('SELECT id, path, size, mtime, state, tries FROM paper WHERE id = ?', [r.id]); if (!now || now.size !== r.size || now.mtime !== r.mtime) return;
        if (state === r.state) { db.run('UPDATE paper SET tries = tries + 1 WHERE id = ?', [r.id]); return; }
        db.run('DELETE FROM paper_text WHERE paper = ?', [r.id]);
        // The words of its name and folder count too.
        db.run('INSERT INTO paper_text (text, paper, page) VALUES (?, ?, 0)', [`${path.basename(path.dirname(r.path))} ${path.basename(r.path)}`.replace(/[_.\-]+/g, ' '), r.id]);
        for (const p of keep) for (let i = 0; i < p.text.length; i += 3_000) db.run('INSERT INTO paper_text (text, paper, page) VALUES (?, ?, ?)', [p.text.slice(Math.max(0, i - 100), i + 3_000), r.id, p.page ?? -1]);
        db.run('UPDATE paper SET state = ?, tries = ? WHERE id = ?', [state, state === 'failed' ? MAX_TRIES : 0, r.id]);
      });
      done += 1;
    }
    return done;
  }

  /** The best places for these words, one or two of a paper. All words first; when nothing has them all, any of them (not with `every`). */
  search(words: string, limit = 8, every = false): PaperHit[] {
    const db = this.open(); const seen = new Map<number, number>(); const out: PaperHit[] = [];
    for (const q of every ? [toFtsQuery(words)] : [toFtsQuery(words), toFtsAnyQuery(words)]) {
      if (!q || out.length) continue;
      const rows = db.all<{ paper: number; page: number; snip: string }>("SELECT paper, page, snippet(paper_text, 0, '', '', ' … ', 48) AS snip FROM paper_text WHERE paper_text MATCH ? ORDER BY bm25(paper_text) LIMIT 60", [q]);
      for (const r of rows) {
        if (out.length >= limit) break; const n = seen.get(r.paper) ?? 0; if (n >= 2 || (r.page === 0 && n)) continue; seen.set(r.paper, n + 1);
        const p = db.get<Row>('SELECT id, path, size, mtime, state, tries FROM paper WHERE id = ?', [r.paper]); if (!p || !fs.existsSync(p.path)) continue;
        // Found by its name: then what it begins with says what it is.
        const text = r.page === 0 ? db.get<{ text: string }>('SELECT text FROM paper_text WHERE paper = ? AND page != 0 ORDER BY rowid LIMIT 1', [r.paper])?.text.slice(0, 240) ?? '' : r.snip;
        out.push({ path: p.path, page: r.page > 0 ? r.page : null, text: text.replace(/\s+/g, ' ').trim(), modified: new Date(p.mtime).toISOString().slice(0, 10), scan: p.state === 'read_scan' || p.state === 'scan' });
      }
    }
    return out;
  }

  /** The text of one paper as it was read, for a scan that read_file cannot read. */
  textOf(file: string): string | null {
    const db = this.open(); const r = db.get<{ id: number }>('SELECT id FROM paper WHERE path = ?', [path.resolve(file)]); if (!r) return null;
    const rows = db.all<{ text: string; page: number }>('SELECT text, page FROM paper_text WHERE paper = ? AND page != 0 ORDER BY rowid', [r.id]);
    return rows.length ? rows.map((x) => `${x.page > 0 ? `[page ${x.page}]\n` : ''}${x.text}`).join('\n') : null;
  }

  status(): PapersStatus {
    if (!papersOn(this.dataDir)) return { on: false, papers: 0, read: 0, scans: 0, waiting: 0, unreadable: 0 };
    const n = Object.fromEntries(this.open().all<{ state: string; n: number }>('SELECT state, COUNT(*) AS n FROM paper GROUP BY state').map((r) => [r.state, r.n])); const of = (...s: string[]) => s.reduce((a, k) => a + (n[k] ?? 0), 0);
    return { on: true, papers: Object.values(n).reduce((a: number, b) => a + Number(b), 0), read: of('read', 'read_scan'), scans: of('read_scan'), waiting: of('new', 'scan'), unreadable: of('failed', 'no_text') };
  }

  /** Off: nothing is read any more, and what was kept is deleted. */
  turn(on: boolean): void {
    const f = path.join(this.dataDir, SETTINGS); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ on, decidedAt: new Date().toISOString() })); fs.renameSync(tmp, f);
    if (!on) { this.close(); for (const x of ['', '-wal', '-shm']) fs.rmSync(this.file + x, { force: true }); this.listedAt = 0; }
  }
}

const open = new Map<string, Papers>();
/** One for each data folder: the background and the turns share it. */
export function papersOf(dataDir: string): Papers { const key = path.resolve(dataDir).toLowerCase(); let p = open.get(key); if (!p) { p = new Papers(dataDir); open.set(key, p); } return p; }

/**
 * One tick: looks what is new every ten minutes, otherwise reads for a few seconds what still waits. It gives way: nothing happens while a turn
 * runs or everything is stopped.
 */
export async function papersTick(papers: Papers, dataDir: string, busy: () => boolean, signal?: AbortSignal): Promise<'off' | 'busy' | 'idle' | 'read'> {
  if (!papersOn(dataDir)) return 'off'; if (busy()) return 'busy';
  await papers.list(600_000); return (await papers.read({ budgetMs: 4_000, scans: true, signal })) ? 'read' : 'idle';
}
export function startPapersLoop(dataDir: string, busy: () => boolean, intervalMs = 15_000): () => void {
  const stop = new AbortController(); let running = false; const papers = papersOf(dataDir);
  const timer = setInterval(() => { if (running) return; running = true; void papersTick(papers, dataDir, busy, stop.signal).catch((e) => console.warn('[papers]', e instanceof Error ? e.message : e)).finally(() => { running = false; }); }, intervalMs);
  timer.unref?.(); return () => { clearInterval(timer); stop.abort(); papers.close(); };
}
