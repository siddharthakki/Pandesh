/**
 * "What is using my disk?" One scan with a clock. The old one asked PowerShell for every file, ran into its limit of two minutes on C:\Users and gave
 * nothing back; the person waited 170 s for an answer without a single size (packaged app, 27 Dec 2026). This one walks in threads of its own, gives
 * what it has when the time is up, says which sizes are still growing, and looks one level into the biggest folders: on most PCs everything is in one
 * of them. Links to other folders are not followed, so nothing is counted twice. No other program is started: a version that compiled a helper needed
 * more than a minute for a small folder on a slow machine.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';

export const SCAN_SECONDS = 25;
const THREADS = 8;
/** One thread: takes the next folder, adds up its files, stops when the time is up. State of a folder: 0 not begun, 1 begun, 2 whole. */
const WALK = `const fs = require('node:fs'); const { parentPort, workerData: w } = require('node:worker_threads'); const next = new Int32Array(w.next), bytes = new Float64Array(w.bytes), state = new Int32Array(w.state); let closed = 0;
for (;;) { const i = Atomics.add(next, 0, 1); if (i >= w.folders.length || Date.now() > w.end) break; Atomics.store(state, i, 1); const todo = [w.folders[i]]; let whole = true;
  while (todo.length) { if (Date.now() > w.end) { whole = false; break; } const dir = todo.pop(); let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { closed += 1; continue; }
    for (const e of entries) { if (e.isSymbolicLink()) continue; const at = dir + w.sep + e.name; if (e.isDirectory()) todo.push(at); else try { bytes[i] += fs.lstatSync(at).size; } catch {} } }
  if (whole) Atomics.store(state, i, 2); }
parentPort.postMessage(closed);`;

export interface Sizes { closed: number; rows: Row[] }

/** Null when the path is no folder. */
export async function scanFolderSizes(root: string, seconds = SCAN_SECONDS): Promise<Sizes | null> {
  try { if (!fs.statSync(root).isDirectory()) return null; } catch { return null; }
  let closed = 0; const list = (dir: string): fs.Dirent[] => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { closed += 1; return []; } };
  const size = (at: string): number => { try { return fs.lstatSync(at).size; } catch { return 0; } };
  const rows: Row[] = []; const folders: string[] = []; const top: number[] = []; let loose = 0;
  for (const e of list(root)) {
    if (e.isSymbolicLink()) continue; const at = path.join(root, e.name); if (!e.isDirectory()) { loose += size(at); continue; }
    const row: Row = { F: at, B: 0, W: true, I: [] }; rows.push(row);
    for (const s of list(at)) { if (s.isSymbolicLink()) continue; const inside = path.join(at, s.name); if (s.isDirectory()) { folders.push(inside); top.push(rows.length - 1); } else row.B += size(inside); }
  }
  if (folders.length) {
    const shared = { next: new SharedArrayBuffer(4), bytes: new SharedArrayBuffer(8 * folders.length), state: new SharedArrayBuffer(4 * folders.length) }; const end = Date.now() + seconds * 1000;
    const told = await Promise.all(Array.from({ length: Math.min(THREADS, folders.length) }, () => new Promise<number>((done) => {
      const w = new Worker(WALK, { eval: true, workerData: { ...shared, folders, end, sep: path.sep } }); w.once('message', done); w.once('error', () => done(0)); w.once('exit', () => done(0));
    }))); closed += told.reduce((a, b) => a + b, 0);
    const bytes = new Float64Array(shared.bytes); const state = new Int32Array(shared.state);
    folders.forEach((f, i) => { const r = rows[top[i]]; r.B += bytes[i]; if (state[i] !== 2) r.W = false; r.I.push({ F: f, B: bytes[i], W: state[i] === 2 ? '1' : '0' }); });
  }
  for (const r of rows) r.I = r.I.sort((x, y) => y.B - x.B).slice(0, 4);
  return { closed, rows: [...rows.sort((x, y) => y.B - x.B), ...(loose ? [{ F: '', B: loose, W: true, I: [] }] : [])] };
}

interface Row { F: string; B: number; W: boolean; I: Array<{ F: string; B: number; W: string }> }
const gb = (b: number) => (b >= 0.995 * 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);

/** The text of the tool. */
export function folderSizesText(said: Sizes, root: string, top: number, seconds = SCAN_SECONDS): string {
  const folders = said.rows.filter((r) => r.F); const loose = said.rows.find((r) => !r.F); const open = folders.some((r) => !r.W);
  if (!said.rows.length && said.closed) return `${root} could not be opened: it belongs to Windows or to another user. Its size is not known.`;
  const lines = folders.slice(0, top).flatMap((r, i) => [`${r.W ? '' : 'at least '}${gb(r.B)}  ${r.F}`, ...(i < 3 ? r.I.filter((x) => x.B > 50 * 2 ** 20).map((x) => `    ${x.W === '1' ? '' : 'at least '}${gb(x.B)}  ${x.F}`) : [])]);
  const total = folders.reduce((n, r) => n + r.B, loose?.B ?? 0);
  return [...(lines.length ? lines : ['(no subfolders)']), ...(loose && loose.B > 2 ** 20 ? [`${gb(loose.B)}  files directly in ${root}`] : []), `Together ${open ? 'at least ' : ''}${gb(total)}${folders.length > top ? `, ${folders.length - top} smaller folders are not listed` : ''}.`,
    ...(open ? [`The time for one scan (${seconds} s) was up: a size with "at least" is not finished. Tell these numbers as they are; for one folder exactly, ask for that folder.`] : []),
    ...(said.closed ? [`${said.closed} folders could not be opened (they belong to Windows or another user) and are not in the sums.`] : [])].join('\n');
}
