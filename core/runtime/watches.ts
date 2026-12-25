/**
 * Watches (directive Room #404, feature 8 "Sixth Sense", Phase 2 slice: explicit, deterministic, local).
 *
 * The OWNER defines a watch (a folder to watch for new files of some types, e.g. Downloads for invoices). Core checks it
 * on a quiet loop with no model call and no screen or mic: it reads one folder listing, waits until a new file has stopped
 * changing (no partial downloads), and then tells the owner once, through the existing notification outbox. An optional
 * linked spell turns the notice into a SUGGESTION ("run the invoice spell?"); nothing is ever run from here.
 *
 * Background-routine rules (CLAUDE.md): every event has a stable id (watch id + file name, size and time); the "done" record
 * is the outbox row itself (UNIQUE kind+sourceId, written in the same transaction as the notice), so a crash or a restart can
 * never notify twice; a folder that cannot be read five times in a row puts the watch in a failed state that stops it and
 * says so once; a tick that finds nothing new writes nothing. Policy: quiet hours, presentation mode, a per-watch cooldown, a
 * daily budget, an expiry (expired watches are removed with their state), and three dismissals in a row pause the watch.
 * Deleting a watch deletes everything kept for it.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { enqueueNotification } from '../domain/notificationOutbox';

export const MAX_WATCHES = 20;
export const MAX_FAILURES = 5;
export const DISMISSALS_TO_PAUSE = 3;
const TEMP_FILE = /\.(?:crdownload|part|partial|tmp|download|opdownload)$|^~\$|^\./i;

export interface Watch {
  id: string;
  label: string;
  kind: 'new_file';
  folder: string;
  extensions: string[];
  createdAt: string;
  expiresAt: string | null;
  enabled: boolean;
  cooldownMinutes: number;
  suggestSpellId: string | null;
}
export interface WatchState {
  /** File names that were there when the watch was made, or were already announced. */
  known: string[];
  /** New files waiting to stop changing: name -> size and time when last seen. */
  pending: Record<string, { size: number; mtimeMs: number }>;
  failures: number;
  status: 'active' | 'failed' | 'paused';
  statusReason: string | null;
  lastNoticeAt: string | null;
  stats: { notices: number; useful: number; dismissed: number; dismissedInARow: number };
}
export interface WatchPolicy { quietStart: string | null; quietEnd: string | null; presentation: boolean; dailyBudget: number }
export interface WatchFile { watches: Watch[]; state: Record<string, WatchState>; policy: WatchPolicy; budget: { day: string; count: number } }

const DEFAULT_POLICY: WatchPolicy = { quietStart: '22:00', quietEnd: '07:00', presentation: false, dailyBudget: 20 };
const filePath = (dataDir: string): string => path.join(dataDir, 'watches.json');

export function readWatches(dataDir: string): WatchFile {
  try {
    const j = JSON.parse(fs.readFileSync(filePath(dataDir), 'utf8')) as Partial<WatchFile>;
    return { watches: Array.isArray(j.watches) ? j.watches : [], state: j.state && typeof j.state === 'object' ? j.state : {}, policy: { ...DEFAULT_POLICY, ...(j.policy ?? {}) }, budget: j.budget ?? { day: '', count: 0 } };
  } catch { return { watches: [], state: {}, policy: { ...DEFAULT_POLICY }, budget: { day: '', count: 0 } }; }
}
function writeWatches(dataDir: string, f: WatchFile): void {
  const tmp = `${filePath(dataDir)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(f, null, 2));
  fs.renameSync(tmp, filePath(dataDir));
}

export function listing(folder: string, exts: string[]): Array<{ name: string; size: number; mtimeMs: number }> {
  const out: Array<{ name: string; size: number; mtimeMs: number }> = [];
  for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
    if (!e.isFile() || TEMP_FILE.test(e.name)) continue;
    if (exts.length && !exts.includes(path.extname(e.name).toLowerCase())) continue;
    try { const st = fs.statSync(path.join(folder, e.name)); out.push({ name: e.name, size: st.size, mtimeMs: Math.floor(st.mtimeMs) }); } catch { /* vanished */ }
  }
  return out;
}

export function createWatch(dataDir: string, input: { label?: unknown; folder?: unknown; extensions?: unknown; expiresInDays?: unknown; cooldownMinutes?: unknown; suggestSpellId?: unknown }, now = new Date()): { ok: true; watch: Watch } | { ok: false; message: string } {
  const f = readWatches(dataDir);
  if (f.watches.length >= MAX_WATCHES) return { ok: false, message: `at most ${MAX_WATCHES} watches` };
  const folder = typeof input.folder === 'string' ? path.resolve(input.folder) : '';
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return { ok: false, message: 'pick a folder that exists' };
  const extensions = (Array.isArray(input.extensions) ? input.extensions : []).map((e) => String(e).trim().toLowerCase()).filter((e) => /^\.[a-z0-9]{1,8}$/.test(e)).slice(0, 10);
  const days = Number(input.expiresInDays);
  const cooldown = Number(input.cooldownMinutes);
  const watch: Watch = {
    id: `watch_${crypto.randomUUID().slice(0, 10)}`,
    label: (typeof input.label === 'string' && input.label.trim() ? input.label.trim() : `New files in ${path.basename(folder)}`).slice(0, 80),
    kind: 'new_file', folder, extensions, createdAt: now.toISOString(),
    expiresAt: Number.isFinite(days) && days > 0 ? new Date(now.getTime() + Math.min(days, 365) * 86_400_000).toISOString() : null,
    enabled: true,
    cooldownMinutes: Number.isFinite(cooldown) && cooldown >= 0 ? Math.min(cooldown, 24 * 60) : 10,
    suggestSpellId: typeof input.suggestSpellId === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(input.suggestSpellId) ? input.suggestSpellId : null,
  };
  // What is already in the folder is the baseline: only files that arrive after this moment are announced.
  const known = listing(folder, extensions).map((x) => x.name);
  f.watches.push(watch);
  f.state[watch.id] = { known, pending: {}, failures: 0, status: 'active', statusReason: null, lastNoticeAt: null, stats: { notices: 0, useful: 0, dismissed: 0, dismissedInARow: 0 } };
  writeWatches(dataDir, f);
  return { ok: true, watch };
}

/** Deleting a watch removes everything kept for it (definition, baseline, counters). */
export function deleteWatch(dataDir: string, id: string): boolean {
  const f = readWatches(dataDir);
  const before = f.watches.length;
  f.watches = f.watches.filter((w) => w.id !== id);
  delete f.state[id];
  if (f.watches.length === before) return false;
  writeWatches(dataDir, f);
  return true;
}

export function setWatchEnabled(dataDir: string, id: string, enabled: boolean): boolean {
  const f = readWatches(dataDir);
  const w = f.watches.find((x) => x.id === id); const st = f.state[id];
  if (!w || !st) return false;
  w.enabled = enabled;
  if (enabled) { st.status = 'active'; st.statusReason = null; st.failures = 0; st.stats.dismissedInARow = 0; }
  writeWatches(dataDir, f);
  return true;
}

export function setWatchPolicy(dataDir: string, p: Partial<WatchPolicy>): WatchPolicy {
  const f = readWatches(dataDir);
  const hhmm = (v: unknown): string | null | undefined => v === null ? null : typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined;
  const qs = hhmm(p.quietStart); const qe = hhmm(p.quietEnd);
  if (qs !== undefined) f.policy.quietStart = qs;
  if (qe !== undefined) f.policy.quietEnd = qe;
  if (typeof p.presentation === 'boolean') f.policy.presentation = p.presentation;
  if (typeof p.dailyBudget === 'number' && p.dailyBudget >= 0 && p.dailyBudget <= 200) f.policy.dailyBudget = Math.floor(p.dailyBudget);
  writeWatches(dataDir, f);
  return f.policy;
}

/** The owner's answer to a notice: useful resets the dismissal run; three dismissals in a row pause the watch. */
export function watchFeedback(dataDir: string, id: string, useful: boolean): WatchState | null {
  const f = readWatches(dataDir);
  const st = f.state[id]; const w = f.watches.find((x) => x.id === id);
  if (!st || !w) return null;
  if (useful) { st.stats.useful += 1; st.stats.dismissedInARow = 0; } else {
    st.stats.dismissed += 1; st.stats.dismissedInARow += 1;
    if (st.stats.dismissedInARow >= DISMISSALS_TO_PAUSE) { st.status = 'paused'; st.statusReason = `paused after ${DISMISSALS_TO_PAUSE} dismissals in a row; turn it on again if you still want it`; w.enabled = false; }
  }
  writeWatches(dataDir, f);
  return st;
}

function minutes(hhmm: string): number { const [h, m] = hhmm.split(':').map(Number); return h! * 60 + m!; }
export function inQuietHours(p: WatchPolicy, now: Date): boolean {
  if (!p.quietStart || !p.quietEnd) return false;
  const t = now.getHours() * 60 + now.getMinutes(); const s = minutes(p.quietStart); const e = minutes(p.quietEnd);
  return s === e ? false : s < e ? t >= s && t < e : t >= s || t < e;
}

export interface TickResult { notified: string[]; held: string[]; wrote: boolean }

/**
 * One pass over every watch. Writes the watch file only when something changed (a new file seen, a notice sent, a
 * failure counted, an expired watch removed); a pass that finds nothing new writes nothing.
 */
export function tickWatches(db: CoreDatabase, dataDir: string, now = new Date(), opts: { spellActive?: (id: string) => string | null } = {}): TickResult {
  const f = readWatches(dataDir);
  const result: TickResult = { notified: [], held: [], wrote: false };
  if (f.watches.length === 0) return result;
  let changed = false;
  const day = now.toISOString().slice(0, 10);
  // A new day resets the budget in memory; it is saved with the next real change (a day change alone writes nothing).
  if (f.budget.day !== day) f.budget = { day, count: 0 };
  const expired = f.watches.filter((w) => w.expiresAt && Date.parse(w.expiresAt) <= now.getTime());
  for (const w of expired) { delete f.state[w.id]; changed = true; }
  f.watches = f.watches.filter((w) => !expired.includes(w));
  const quiet = f.policy.presentation || inQuietHours(f.policy, now);
  for (const w of f.watches) {
    const st = f.state[w.id];
    if (!w.enabled || !st || st.status !== 'active') continue;
    let files: Array<{ name: string; size: number; mtimeMs: number }>;
    try { files = listing(w.folder, w.extensions); } catch (err) {
      st.failures += 1; changed = true;
      if (st.failures >= MAX_FAILURES) {
        st.status = 'failed'; st.statusReason = `the folder could not be read ${MAX_FAILURES} times in a row (${(err as Error).message.slice(0, 120)})`;
        db.transaction(() => enqueueNotification(db, { kind: 'watch_notice', sourceId: `${w.id}:failed`, title: `Watch stopped: ${w.label}`, body: `${st.statusReason}. Fix the folder and turn the watch on again.` }));
      }
      continue;
    }
    if (st.failures) { st.failures = 0; changed = true; }
    const known = new Set(st.known);
    const ready: Array<{ name: string; size: number; mtimeMs: number }> = [];
    for (const x of files) {
      if (known.has(x.name)) continue;
      const p = st.pending[x.name];
      if (p && p.size === x.size && p.mtimeMs === x.mtimeMs) ready.push(x);
      else { st.pending[x.name] = { size: x.size, mtimeMs: x.mtimeMs }; changed = true; }
    }
    // A pending file that disappeared (a cancelled download) is dropped.
    for (const name of Object.keys(st.pending)) if (!files.some((x) => x.name === name)) { delete st.pending[name]; changed = true; }
    if (ready.length === 0) continue;
    const cooling = st.lastNoticeAt && now.getTime() - Date.parse(st.lastNoticeAt) < w.cooldownMinutes * 60_000;
    if (quiet || cooling || f.budget.count >= f.policy.dailyBudget) { result.held.push(w.id); continue; } // kept pending: announced later, unchanged
    const eventId = crypto.createHash('sha256').update(ready.map((x) => `${x.name}|${x.size}|${x.mtimeMs}`).sort().join('\n')).digest('hex').slice(0, 24);
    const names = ready.map((x) => x.name);
    const spell = w.suggestSpellId && opts.spellActive ? opts.spellActive(w.suggestSpellId) : null;
    const body = `${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''} arrived in ${path.basename(w.folder)}.${spell ? ` Run your spell "${spell}" on them? Open Spells to preview first; nothing runs by itself.` : ''}`;
    const { created } = db.transaction(() => enqueueNotification(db, { kind: 'watch_notice', sourceId: `${w.id}:${eventId}`, title: w.label, body }));
    for (const x of ready) { delete st.pending[x.name]; st.known.push(x.name); }
    st.known = st.known.slice(-2000);
    if (created) { st.lastNoticeAt = now.toISOString(); st.stats.notices += 1; f.budget.count += 1; result.notified.push(w.id); }
    changed = true;
  }
  if (changed) { writeWatches(dataDir, f); result.wrote = true; }
  return result;
}

/**
 * The watch loop: one quiet pass every 30 s inside Core (keeps working while the window is closed). It never runs while
 * everything is stopped, never overlaps itself, and publishes the notification events a pass created.
 */
export function startWatchLoop(db: CoreDatabase, broadcaster: { publishRuntime(event: unknown): void }, dataDir: string, deps: { stopped: () => boolean; spellActive: (id: string) => string | null; latestSequence: () => number; eventsAfter: (seq: number) => unknown[] }, intervalMs = 30_000): () => void {
  let running = false;
  const tick = () => {
    if (running || deps.stopped()) return;
    running = true;
    const before = deps.latestSequence();
    try { tickWatches(db, dataDir, new Date(), { spellActive: deps.spellActive }); } catch (err) {
      console.error(`[karkedikha-core ${new Date().toISOString()}] watch pass failed:`, err instanceof Error ? err.message : err);
    } finally {
      try { for (const e of deps.eventsAfter(before)) broadcaster.publishRuntime(e); } catch { /* the outbox row stays; the host drains it on its next event */ }
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
