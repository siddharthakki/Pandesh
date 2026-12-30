/**
 * Undo receipts for reversible file actions inside the authorized folder (B3, Room #521):
 * a NEW file created by write_file, a copy, a move/rename, and (Full Access) a REPLACED file whose previous version was saved first. Each effect is journaled with the sha256, size and mtime of the
 * result; undo is conflict-aware (never overwrites, never deletes a file that changed since) and idempotent.
 *
 * Storage follows spellForge / apps: one small JSON file per receipt under <dataDir>/undo-receipts, written atomically.
 * (pcOrganizer's journal is a plan-shaped table for bulk moves; it does not fit a per-conversation single-effect receipt.)
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { renameWithRetrySync } from '../platform/renameRetry';
import { dropLeftFolders } from './madeFolders';

export type ReceiptKind = 'created' | 'copied' | 'moved' | 'replaced' | 'removed';

export interface UndoReceipt {
  id: string;
  attemptId: string;
  conversationId: string | null;
  kind: ReceiptKind;
  /** created/copied: `to` is the new file. moved: file went from `from` to `to`. */
  from: string | null;
  to: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  createdAt: string;
  /** pending: a Full Access write was announced and not yet settled. conflict: it was interrupted and the file holds something else. */
  status: 'pending' | 'active' | 'conflict' | 'undone';
  undoneAt?: string;
  /** Full Access writes: the staging file, and where the replaced version is moved while the new one is put in place. */
  temp?: string;
  aside?: string;
  /** replaced, removed: the saved previous version and its hash. */
  before?: BeforeImage;
}

export interface BeforeImage { file: string; sha256: string; size: number }

export const receiptsDir = (dataDir: string): string => path.join(dataDir, 'undo-receipts');

/** SHA-256 of a file, read in pieces: a long video fits too. Throws when it cannot be read. */
export function sha256OfFile(p: string): string {
  const hash = crypto.createHash('sha256');
  const piece = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(p, 'r');
  try { for (let n = 0; (n = fs.readSync(fd, piece, 0, piece.length, null)) > 0;) hash.update(piece.subarray(0, n)); } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function fingerprint(p: string): { sha256: string; size: number; mtimeMs: number } | null {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? { sha256: sha256OfFile(p), size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch { return null; }
}

export const beforeImagesDir = (dataDir: string): string => path.join(dataDir, 'undo-before');
const MAX_BEFORE_IMAGE_BYTES = 64 * 1024 * 1024;
const BEFORE_IMAGE_DAYS = 30;
const MAX_BEFORE_IMAGES_BYTES = 2 * 1024 ** 3;

/** Saved versions older than 30 days go, and the oldest beyond 2 GB in all; their receipts then say the previous version is no longer kept. */
function pruneBeforeImages(dir: string, nowMs: number): void {
  try {
    const files = fs.readdirSync(dir).filter((name) => /^before_[a-z0-9]+\.bin$/.test(name))
      .map((name) => { const file = path.join(dir, name); const st = fs.statSync(file); return { file, at: st.mtimeMs, size: st.size }; })
      .sort((a, b) => b.at - a.at);
    let total = 0;
    for (const { file, at, size } of files) {
      total += size;
      if (total > MAX_BEFORE_IMAGES_BYTES || nowMs - at > BEFORE_IMAGE_DAYS * 86_400_000) fs.rmSync(file, { force: true });
    }
  } catch { /* the next save tries again */ }
}

/**
 * Saves the current version of a file before it is replaced: written through to disk and read back. Null when that cannot be
 * proven (too large, unreadable, disk full, the file changed meanwhile); the caller then asks the person instead.
 */
export function saveBeforeImage(dataDir: string, target: string, nowMs = Date.now()): BeforeImage | null {
  const now = fingerprint(target);
  if (!now || now.size > MAX_BEFORE_IMAGE_BYTES) return null;
  try { return saveBeforeBytes(dataDir, fs.readFileSync(target), now.sha256, nowMs); } catch { return null; }
}

/** The same from the bytes, for a version that is no longer on the disk. */
export function saveBeforeBytes(dataDir: string, bytes: Buffer, sha256: string, nowMs = Date.now()): BeforeImage | null {
  if (bytes.length > MAX_BEFORE_IMAGE_BYTES) return null;
  const dir = beforeImagesDir(dataDir);
  const file = path.join(dir, `before_${crypto.randomBytes(8).toString('hex')}.bin`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    pruneBeforeImages(dir, nowMs);
    const fd = fs.openSync(file, 'wx');
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fingerprint(file)?.sha256 === sha256) return { file, sha256, size: bytes.length };
  } catch { /* not saved */ }
  try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
  return null;
}

export function dropBeforeImage(image: BeforeImage | null | undefined): void {
  if (image) try { fs.rmSync(image.file, { force: true }); } catch { /* pruned later */ }
}

/** Whose change each record is, so that the records of one turn are found without opening all of them. */
const owners = new Map<string, Pick<UndoReceipt, 'attemptId' | 'conversationId' | 'createdAt'>>();
/** The records of a turn or a chat that are there now, newest first. */
export function receiptsWhere(dataDir: string, wanted: (owner: Pick<UndoReceipt, 'attemptId' | 'conversationId' | 'createdAt'>) => boolean): UndoReceipt[] {
  let names: string[] = [];
  try { names = fs.readdirSync(receiptsDir(dataDir)).filter((n) => /^rcpt_[a-z0-9]+\.json$/.test(n)); } catch { return []; }
  const out: UndoReceipt[] = [];
  for (const n of names) {
    const file = path.join(receiptsDir(dataDir), n); const id = n.slice(0, -5);
    let owner = owners.get(file);
    if (!owner) { const r = getReceipt(dataDir, id); if (!r) continue; owner = { attemptId: r.attemptId, conversationId: r.conversationId, createdAt: r.createdAt }; owners.set(file, owner); }
    if (!wanted(owner)) continue;
    const r = getReceipt(dataDir, id); if (r) out.push(r);
  }
  return out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

/** The file is as this change left it. Same size and time is taken as that; the undo itself compares the content. */
export function stillAsLeft(r: UndoReceipt): boolean {
  try {
    const st = fs.statSync(r.to);
    if (!st.isFile() || st.size !== r.size) return false;
    return st.mtimeMs === r.mtimeMs || sha256OfFile(r.to) === r.sha256;
  } catch { return false; }
}

function save(dataDir: string, r: UndoReceipt): void {
  fs.mkdirSync(receiptsDir(dataDir), { recursive: true });
  const file = path.join(receiptsDir(dataDir), `${r.id}.json`);
  writeThrough(`${file}.tmp`, Buffer.from(JSON.stringify(r, null, 2), 'utf8'), 'w');
  renameWithRetrySync(`${file}.tmp`, file);
}

function writeThrough(file: string, bytes: Buffer, flag: 'w' | 'wx'): void {
  const fd = fs.openSync(file, flag);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function removeReceipt(dataDir: string, r: UndoReceipt): void {
  owners.delete(path.join(receiptsDir(dataDir), `${r.id}.json`));
  try { fs.rmSync(path.join(receiptsDir(dataDir), `${r.id}.json`), { force: true }); } catch { /* recovery drops it later */ }
}

// ------------------------------------------------------------------ strict writes (Full Access)

/** The file steps a strict write is made of; tests make one of them fail or interrupt the write there. */
export interface StrictIo {
  /** `like`: the file it will replace, whose attributes and streams (hidden, "came from the internet") it takes over. */
  writeNew(file: string, bytes: Buffer, like?: string): void;
  rename(from: string, to: string): void;
  /** Puts a file in place only when nothing is there (placeExclusive). */
  link(from: string, to: string): void;
  unlink(file: string): void;
  saveReceipt(dataDir: string, r: UndoReceipt): void;
}

/**
 * Puts a copy of `from` at `to`, never over something. A hard link does it in one step; a drive without hard links (exFAT, some
 * network drives) gets an exclusive copy instead, which also fails when the name is taken. Without that, a replacement on such
 * a drive would leave the person's file moved aside with no way to put either version under its name.
 */
export function placeExclusive(from: string, to: string, link: (a: string, b: string) => void = fs.linkSync): void {
  try { link(from, to); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
}

/** A copy takes the old file's attributes and named streams along; the new content is then written over inside the copy. */
function writeLike(file: string, content: Buffer | { path: string }, like: string): void {
  fs.copyFileSync(like, file, fs.constants.COPYFILE_EXCL);
  const fd = fs.openSync(file, 'r+');
  try {
    fs.ftruncateSync(fd, 0);
    if (Buffer.isBuffer(content)) fs.writeFileSync(fd, content);
    else {
      const from = fs.openSync(content.path, 'r'); const piece = Buffer.allocUnsafe(1024 * 1024);
      try { for (let n = 0; (n = fs.readSync(from, piece, 0, piece.length, null)) > 0;) fs.writeFileSync(fd, piece.subarray(0, n)); } finally { fs.closeSync(from); }
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

/**
 * Moves one file, never over another one. The new name is claimed with an empty file first, so nobody else can take it between the look
 * and the rename; a real rename keeps the file what it is (its history in OneDrive, its rights). To another drive: copied, compared, and
 * only then taken away from the old place. Throws with the file where it was; code EEXIST when the name is taken.
 */
export function moveExclusive(from: string, to: string): void {
  fs.closeSync(fs.openSync(to, 'wx'));
  try {
    try { renameWithRetrySync(from, to); return; } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err; }
    const st = fs.statSync(from);
    fs.copyFileSync(from, to);
    if (sha256OfFile(to) !== sha256OfFile(from)) throw new Error('the copy on the other drive is not the same; the original was kept');
    fs.utimesSync(to, st.atime, st.mtime);
    fs.rmSync(from);
  } catch (err) {
    if (fs.existsSync(from)) try { fs.rmSync(to, { force: true }); } catch { /* the original is there; the claim is empty or a copy */ }
    throw err;
  }
}

export const strictIo: StrictIo = {
  writeNew: (file, bytes, like) => (like ? writeLike(file, bytes, like) : writeThrough(file, bytes, 'wx')),
  rename: (from, to) => renameWithRetrySync(from, to),
  link: (from, to) => placeExclusive(from, to),
  unlink: (file) => fs.rmSync(file, { force: true }),
  saveReceipt: save,
};

const sibling = (target: string, tag: string): string => path.join(path.dirname(target), `.${path.basename(target)}.pandesh-${process.pid}-${crypto.randomBytes(5).toString('hex')}.${tag}`);
const why = (err: unknown): string => String((err as Error)?.message ?? err);
const tryUnlink = (io: StrictIo, file: string): void => { try { io.unlink(file); } catch { /* a leftover sibling, never the person's file */ } };

/** Puts `from` at `to` only when nothing is at `to`. */
function putIfFree(io: StrictIo, from: string, to: string): boolean {
  try { io.link(from, to); } catch { return false; }
  tryUnlink(io, from);
  return true;
}

/** Why a file was not put in place: something is there, it changed, a program holds it, it is protected, or the drive said no. */
export type NotPlaced = 'exists' | 'changed' | 'locked' | 'protected' | 'failed';
/** What Windows answers while another program (Word, Excel) has the file open. */
export const isLockError = (err: unknown): boolean => ['EBUSY', 'EPERM', 'EACCES'].includes((err as NodeJS.ErrnoException)?.code ?? '');

type Placed = { ok: true; kept?: string } | { ok: false; code: NotPlaced; message: string; /** true: the old version is still only at `aside`. */ stranded?: boolean };

/**
 * Puts the staged file at `target`, never in place and never over something unexpected. For a replacement, whatever is at the
 * target is first moved aside and then looked at, so a newer version is put back instead of being lost. This is not an atomic
 * compare-and-swap: the name is empty for an instant, and another program can still act between two steps; what it leaves
 * there is kept, and what could not be put back stays next to it under `aside`.
 */
function place(io: StrictIo, temp: string, target: string, expected: string | null, aside: string): Placed {
  const name = path.basename(target);
  const stranded = `its previous version is at ${aside}`;
  if (expected !== null) {
    try {
      if (!(fs.statSync(target).mode & 0o200)) return { ok: false, code: 'protected', message: `${name} is read-only.` };
      if (fs.lstatSync(target).isSymbolicLink()) return { ok: false, code: 'protected', message: `${name} is a link to another file.` };
      io.rename(target, aside);
    } catch (err) { return { ok: false, code: isLockError(err) ? 'locked' : 'failed', message: isLockError(err) ? `${name} is open in another program or write-protected.` : `${name} could not be replaced (${why(err)}).` }; }
    if (fingerprint(aside)?.sha256 !== expected) {
      return putIfFree(io, aside, target)
        ? { ok: false, code: 'changed', message: `${name} changed just now, so that newer version is kept.` }
        : { ok: false, code: 'changed', stranded: true, message: `${name} changed just now and could not be put back under its name; that newer version is at ${aside}.` };
    }
  }
  try { io.link(temp, target); } catch (err) {
    const taken = (err as NodeJS.ErrnoException).code === 'EEXIST';
    const problem = taken ? `a file named ${name} appeared just now, and it is kept.` : `${name} could not be put in place (${why(err)}).`;
    const code: NotPlaced = !taken ? 'failed' : expected === null ? 'exists' : 'changed';
    if (expected === null) return { ok: false, code, message: problem };
    if (putIfFree(io, aside, target)) return { ok: false, code, message: problem };
    return { ok: false, code, stranded: true, message: `${problem} ${stranded[0].toUpperCase()}${stranded.slice(1)}.` };
  }
  if (expected === null) return { ok: true };
  // Another program may still hold the old file open and write to it: then it is newer work, and it stays.
  if (fingerprint(aside)?.sha256 !== expected) return { ok: true, kept: aside };
  tryUnlink(io, aside);
  return { ok: true };
}

export type StrictWriteResult =
  | { ok: true; receipt: UndoReceipt; /** false: the undo record is still the one written before the change. */ finalized: boolean; note?: string }
  | { ok: false; code: NotPlaced | 'unverified'; changed: boolean; /** The saved previous version is still referenced by a record and must not be dropped. */ keepBefore: boolean; message: string };

/**
 * Writes a file so that it can always be undone: the record naming the target and the saved previous version is on disk before
 * anything is touched, the text is staged in a new sibling file, there is no in-place fallback, a new file never overwrites, and
 * the record is settled afterwards from what is really on disk. Called by fileCommit.ts alone.
 */
export function writeFileWithUndo(dataDir: string | null, input: {
  attemptId: string; conversationId?: string | null; to: string; text?: string;
  /** Instead of text: the file's bytes (a workbook). */ bytes?: Buffer;
  /** Instead of both: a finished file. `take`: it is a temporary one and may be used up. `copyOf`: the result is a copy the person asked for, not a new document. */
  file?: { path: string; sha256: string; size: number; take?: boolean; copyOf?: boolean };
  before?: BeforeImage;
  /** What is there now and is replaced, when no version of it could be saved (no data folder, over the limit). */ replaces?: string;
}, io: StrictIo = strictIo): StrictWriteResult {
  const bytes = input.bytes ?? Buffer.from(input.text ?? '', 'utf8');
  const expected = input.before?.sha256 ?? input.replaces ?? null;
  const name = path.basename(input.to);
  const temp = sibling(input.to, 'tmp');
  const aside = sibling(input.to, 'prev');
  const nothing = (message: string, code: NotPlaced = 'failed'): StrictWriteResult => ({ ok: false, code, changed: false, keepBefore: false, message: `NOT WRITTEN: ${message} Nothing was changed.` });
  const intent: UndoReceipt = {
    id: `rcpt_${crypto.randomBytes(6).toString('hex')}`, attemptId: input.attemptId, conversationId: input.conversationId || null,
    kind: input.before ? 'replaced' : input.file?.copyOf ? 'copied' : 'created', from: input.file?.copyOf ? input.file.path : null, to: input.to,
    sha256: input.file?.sha256 ?? crypto.createHash('sha256').update(bytes).digest('hex'), size: input.file?.size ?? bytes.length, mtimeMs: 0, createdAt: new Date().toISOString(),
    status: 'pending', temp, ...(input.before ? { before: input.before, aside } : {}),
  };
  if (dataDir) try { io.saveReceipt(dataDir, intent); } catch (err) { return nothing(`the undo record for ${name} could not be saved (${why(err)}).`); }
  const abandon = (message: string, code?: NotPlaced): StrictWriteResult => { tryUnlink(io, temp); if (dataDir) removeReceipt(dataDir, intent); return nothing(message, code); };
  try {
    if (!input.file) io.writeNew(temp, bytes, expected === null ? undefined : input.to);
    else if (expected !== null) writeLike(temp, input.file, input.to);
    // Only from the same folder: a file made elsewhere would bring the rights of that place along.
    else if (input.file.take && path.dirname(path.resolve(input.file.path)).toLowerCase() === path.dirname(path.resolve(input.to)).toLowerCase()) io.rename(input.file.path, temp);
    else fs.copyFileSync(input.file.path, temp, fs.constants.COPYFILE_EXCL);
  } catch (err) { return abandon(`${name} could not be staged next to it (${why(err)}).`); }
  let placed: Placed;
  try { placed = place(io, temp, input.to, expected, aside); } catch (err) {
    return { ok: false, code: 'unverified', changed: true, keepBefore: true, message: `NOT VERIFIED: writing ${name} was interrupted (${why(err)}). Check the file; undo record ${intent.id} holds what is needed to recover.` };
  }
  if (!placed.ok) {
    if (!placed.stranded) return abandon(placed.message, placed.code);
    tryUnlink(io, temp);
    return { ok: false, code: placed.code, changed: true, keepBefore: true, message: `NOT WRITTEN: ${placed.message} Tell the user exactly this.` };
  }
  tryUnlink(io, temp);
  const note = placed.kept ? `Another program changed the old ${name} while it was being replaced; that version is kept at ${placed.kept}.` : undefined;
  const now = fingerprint(input.to);
  if (!now || now.sha256 !== intent.sha256) {
    return { ok: false, code: 'unverified', changed: true, keepBefore: true, message: `NOT VERIFIED: ${name} was changed by another program right after it was written; that content is left alone${input.before ? `, and the previous version is kept at ${input.before.file}` : ''}.` };
  }
  const receipt: UndoReceipt = { ...intent, ...now, status: 'active' };
  delete receipt.temp;
  delete receipt.aside;
  if (dataDir) try { io.saveReceipt(dataDir, receipt); } catch {
    return { ok: true, receipt: intent, finalized: false, ...(note ? { note } : {}) };
  }
  return { ok: true, receipt, finalized: true, ...(note ? { note } : {}) };
}

/**
 * Settles records a crash or a failed save left unfinished, from what is on disk: puts a moved-aside file back when its name is
 * empty, marks a finished write undoable, and forgets a write that never happened. With nothing pending it writes nothing.
 */
export function recoverPendingWrites(dataDir: string, io: StrictIo = strictIo): number {
  let names: string[] = [];
  try { names = fs.readdirSync(receiptsDir(dataDir)).filter((n) => /^rcpt_[a-z0-9]+\.json$/.test(n)); } catch { return 0; }
  let settled = 0;
  for (const n of names) {
    const r = getReceipt(dataDir, n.slice(0, -5));
    if (r?.status !== 'pending') continue;
    try {
      if (r.aside && fs.existsSync(r.aside) && !fs.existsSync(r.to)) putIfFree(io, r.aside, r.to);
      if (r.temp) tryUnlink(io, r.temp);
      const now = fingerprint(r.to);
      if (now && r.aside && r.before && fingerprint(r.aside)?.sha256 === r.before.sha256) tryUnlink(io, r.aside);
      if (now?.sha256 === r.sha256) io.saveReceipt(dataDir, { ...r, ...now, status: 'active' });
      else if (r.before ? now?.sha256 === r.before.sha256 : !now) { removeReceipt(dataDir, r); dropBeforeImage(r.before); }
      else io.saveReceipt(dataDir, { ...r, status: 'conflict' });
      settled += 1;
    } catch { /* stays pending; the next start or undo tries again */ }
  }
  return settled;
}

export function getReceipt(dataDir: string, id: string): UndoReceipt | null {
  if (!/^rcpt_[a-z0-9]+$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(receiptsDir(dataDir), `${id}.json`), 'utf8')) as UndoReceipt; } catch { return null; }
}

/** Journals an effect that has just happened. Returns null when the result cannot be read back (nothing is recorded). */
export function recordReceipt(dataDir: string, input: { attemptId: string; conversationId?: string | null; kind: ReceiptKind; from?: string | null; to: string; before?: BeforeImage }, now = new Date()): UndoReceipt | null {
  const gone = input.kind === 'removed';
  if (gone && (!input.before || fs.existsSync(input.to))) return null;
  const fp = gone ? { sha256: input.before!.sha256, size: input.before!.size, mtimeMs: 0 } : fingerprint(input.to);
  if (!fp) return null;
  const r: UndoReceipt = {
    id: `rcpt_${crypto.randomBytes(6).toString('hex')}`,
    attemptId: input.attemptId,
    conversationId: input.conversationId || null,
    kind: input.kind,
    from: input.from ?? null,
    to: input.to,
    ...fp,
    createdAt: now.toISOString(),
    status: 'active',
    ...(input.before ? { before: input.before } : {}),
  };
  try { save(dataDir, r); } catch { return null; }
  return r;
}

export function listReceipts(dataDir: string, conversationId: string | null): UndoReceipt[] {
  recoverPendingWrites(dataDir);
  return receiptsWhere(dataDir, (o) => (o.conversationId || null) === (conversationId || null));
}

export function receiptLine(r: UndoReceipt, label: string): string {
  return `${label} — undo available (receipt ${r.id}).`;
}

export type UndoResult = { ok: boolean; message: string; receipt?: UndoReceipt };

/** Undoes one receipt (default: the latest still-active one of the conversation). Never overwrites; reports exactly what happened. */
export function undoReceipt(dataDir: string, conversationId: string | null, receiptId?: string | null, io: StrictIo = strictIo): UndoResult {
  let r: UndoReceipt | null;
  recoverPendingWrites(dataDir);
  if (receiptId) {
    r = getReceipt(dataDir, receiptId);
    if (!r) return { ok: false, message: `NOT UNDONE: there is no receipt ${receiptId}.` };
    if ((r.conversationId || null) !== (conversationId || null)) return { ok: false, message: `NOT UNDONE: receipt ${receiptId} belongs to another conversation.` };
  } else {
    r = listReceipts(dataDir, conversationId).find((x) => x.status === 'active') ?? null;
    if (!r) return { ok: false, message: 'Nothing to undo: no undoable change is recorded in this conversation.' };
  }
  if (r.status === 'undone') return { ok: true, message: `Already undone (receipt ${r.id}); nothing changed this time.`, receipt: r };
  if (r.status !== 'active') {
    const kept = [r.before?.file, r.aside].filter((f): f is string => Boolean(f) && fs.existsSync(f!));
    return { ok: false, message: `NOT UNDONE (receipt ${r.id}): writing ${path.basename(r.to)} was interrupted and the file does not hold what Pandesh was writing, so it is left as it is.${kept.length ? ` The previous version is kept at ${kept.join(' and ')}.` : ''} Nothing was changed.`, receipt: r };
  }

  const done = (message: string): UndoResult => {
    r!.status = 'undone';
    r!.undoneAt = new Date().toISOString();
    try { save(dataDir, r!); } catch { /* the disk change stands; a retry finds the file gone and says so */ }
    return { ok: true, message, receipt: r! };
  };
  const refuse = (why: string): UndoResult => ({ ok: false, message: `NOT UNDONE (receipt ${r!.id}): ${why} Nothing was changed.`, receipt: r! });
  const name = path.basename(r.to);
  const cur = fingerprint(r.to);
  const unchanged = cur !== null && cur.sha256 === r.sha256 && cur.size === r.size;

  if (r.kind === 'created' || r.kind === 'copied') {
    if (!fs.existsSync(r.to)) return done(`${name} was already gone; nothing to remove.`);
    if (!unchanged) return refuse(`${name} changed since it was ${r.kind === 'created' ? 'created' : 'copied'}, so it is not removed.`);
    try { fs.unlinkSync(r.to); } catch (err: any) { return refuse(`${name} could not be removed (${String(err?.message ?? err)}).`); }
    return done(`${r.kind === 'created' ? 'Removed the new file' : 'Removed the copy'} ${name}.`);
  }

  if (r.kind === 'replaced') {
    // A conflict check, not an atomic compare-and-swap: only the version Pandesh wrote is replaced; a later edit is kept.
    if (!r.before) return refuse('the receipt has no saved previous version.');
    if (cur && cur.sha256 === r.before.sha256) return done(`${name} already has its previous contents.`);
    if (!unchanged) return refuse(`${name} ${cur ? 'changed since Pandesh wrote it, so that newer version is kept' : 'is no longer there'}.`);
    if (fingerprint(r.before.file)?.sha256 !== r.before.sha256) return refuse('the saved previous version is no longer kept.');
    const temp = sibling(r.to, 'undo.tmp');
    const aside = sibling(r.to, 'undo.prev');
    let kept = '';
    try {
      fs.copyFileSync(r.before.file, temp, fs.constants.COPYFILE_EXCL);
      if (fingerprint(temp)?.sha256 !== r.before.sha256) return refuse('the previous version could not be copied back.');
      const placed = place(io, temp, r.to, r.sha256, aside);
      if (!placed.ok) return placed.stranded ? { ok: false, message: `NOT UNDONE (receipt ${r.id}): ${placed.message}`, receipt: r } : refuse(placed.message);
      if (placed.kept) kept = ` A newer change to the replaced file is kept at ${placed.kept}.`;
    } catch (err: any) { return refuse(`the previous version could not be put back (${String(err?.message ?? err)}).`); } finally {
      try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
    }
    dropBeforeImage(r.before);
    return done(`Put back the previous version of ${name}.${kept}`);
  }

  if (r.kind === 'removed') {
    if (!r.before) return refuse('the receipt has no saved version.');
    if (unchanged) return done(`${name} is there again already, as it was.`);
    if (fs.existsSync(r.to)) return refuse(`there is a new ${name} in its place, and nothing is overwritten.`);
    if (fingerprint(r.before.file)?.sha256 !== r.before.sha256) return refuse('the saved version is no longer kept.');
    try {
      fs.mkdirSync(path.dirname(r.to), { recursive: true });
      fs.copyFileSync(r.before.file, r.to, fs.constants.COPYFILE_EXCL);
    } catch (err: any) { return refuse(`${name} could not be put back (${String(err?.message ?? err)}).`); }
    if (fingerprint(r.to)?.sha256 !== r.before.sha256) return { ok: false, message: `NOT UNDONE (receipt ${r.id}): ${name} was written back but does not hold what it held. The saved version is kept at ${r.before.file}.`, receipt: r };
    dropBeforeImage(r.before);
    return done(`Put ${name} back where it was.`);
  }

  // moved: put it back only if the moved file is unchanged and the old path is free.
  if (!r.from) return refuse('the receipt has no original path.');
  if (!cur) return refuse(`${name} is no longer at ${r.to}.`);
  if (!unchanged) return refuse(`${name} changed since it was moved.`);
  const caseOnly = path.resolve(r.from).toLowerCase() === path.resolve(r.to).toLowerCase();
  if (!caseOnly && fs.existsSync(r.from)) return refuse(`${path.basename(r.from)} exists again at the original path, and nothing is overwritten.`);
  try {
    fs.mkdirSync(path.dirname(r.from), { recursive: true });
    if (caseOnly) fs.renameSync(r.to, r.from); else { moveExclusive(r.to, r.from); dropLeftFolders(path.dirname(r.to)); }
  } catch (err: any) { return refuse(`the move back failed (${isLockError(err) ? `${name} is open in another program` : String(err?.message ?? err)}).`); }
  return done(`Moved ${name} back to ${path.basename(r.from)} at its original place.`);
}
