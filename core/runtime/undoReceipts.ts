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

export type ReceiptKind = 'created' | 'copied' | 'moved' | 'replaced';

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
  status: 'active' | 'undone';
  undoneAt?: string;
  /** replaced: the saved previous version and its hash. */
  before?: BeforeImage;
}

export interface BeforeImage { file: string; sha256: string; size: number }

export const receiptsDir = (dataDir: string): string => path.join(dataDir, 'undo-receipts');

function fingerprint(p: string): { sha256: string; size: number; mtimeMs: number } | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return null;
    return { sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), size: st.size, mtimeMs: st.mtimeMs };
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
  const dir = beforeImagesDir(dataDir);
  const file = path.join(dir, `before_${crypto.randomBytes(8).toString('hex')}.bin`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    pruneBeforeImages(dir, nowMs);
    const bytes = fs.readFileSync(target);
    const fd = fs.openSync(file, 'wx');
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fingerprint(file)?.sha256 === now.sha256) return { file, sha256: now.sha256, size: now.size };
  } catch { /* not saved */ }
  try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
  return null;
}

export function dropBeforeImage(image: BeforeImage | null | undefined): void {
  if (image) try { fs.rmSync(image.file, { force: true }); } catch { /* pruned later */ }
}

function save(dataDir: string, r: UndoReceipt): void {
  fs.mkdirSync(receiptsDir(dataDir), { recursive: true });
  const file = path.join(receiptsDir(dataDir), `${r.id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(r, null, 2), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

export function getReceipt(dataDir: string, id: string): UndoReceipt | null {
  if (!/^rcpt_[a-z0-9]+$/.test(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(receiptsDir(dataDir), `${id}.json`), 'utf8')) as UndoReceipt; } catch { return null; }
}

/** Journals an effect that has just happened. Returns null when the result cannot be read back (nothing is recorded). */
export function recordReceipt(dataDir: string, input: { attemptId: string; conversationId?: string | null; kind: ReceiptKind; from?: string | null; to: string; before?: BeforeImage }, now = new Date()): UndoReceipt | null {
  const fp = fingerprint(input.to);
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
  let names: string[] = [];
  try { names = fs.readdirSync(receiptsDir(dataDir)).filter((n) => /^rcpt_[a-z0-9]+\.json$/.test(n)); } catch { return []; }
  return names.map((n) => getReceipt(dataDir, n.slice(0, -5))).filter((r): r is UndoReceipt => Boolean(r))
    .filter((r) => (r.conversationId || null) === (conversationId || null))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
}

export function receiptLine(r: UndoReceipt, label: string): string {
  return `${label} — undo available (receipt ${r.id}).`;
}

export type UndoResult = { ok: boolean; message: string; receipt?: UndoReceipt };

/** Undoes one receipt (default: the latest still-active one of the conversation). Never overwrites; reports exactly what happened. */
export function undoReceipt(dataDir: string, conversationId: string | null, receiptId?: string | null): UndoResult {
  let r: UndoReceipt | null;
  if (receiptId) {
    r = getReceipt(dataDir, receiptId);
    if (!r) return { ok: false, message: `NOT UNDONE: there is no receipt ${receiptId}.` };
    if ((r.conversationId || null) !== (conversationId || null)) return { ok: false, message: `NOT UNDONE: receipt ${receiptId} belongs to another conversation.` };
  } else {
    r = listReceipts(dataDir, conversationId).find((x) => x.status === 'active') ?? null;
    if (!r) return { ok: false, message: 'Nothing to undo: no undoable change is recorded in this conversation.' };
  }
  if (r.status === 'undone') return { ok: true, message: `Already undone (receipt ${r.id}); nothing changed this time.`, receipt: r };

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
    // Compare and swap: only the exact version Pandesh wrote is replaced by the saved one; a later edit always stays.
    if (!r.before) return refuse('the receipt has no saved previous version.');
    if (cur && cur.sha256 === r.before.sha256) return done(`${name} already has its previous contents.`);
    if (!unchanged) return refuse(`${name} ${cur ? 'changed since Pandesh wrote it, so that newer version is kept' : 'is no longer there'}.`);
    if (fingerprint(r.before.file)?.sha256 !== r.before.sha256) return refuse('the saved previous version is no longer kept.');
    const temp = path.join(path.dirname(r.to), `.${name}.pandesh-undo-${process.pid}-${Date.now()}.tmp`);
    try {
      fs.copyFileSync(r.before.file, temp, fs.constants.COPYFILE_EXCL);
      if (fingerprint(temp)?.sha256 !== r.before.sha256) return refuse('the previous version could not be copied back.');
      if (fingerprint(r.to)?.sha256 !== r.sha256) return refuse(`${name} changed just now, so that newer version is kept.`);
      fs.renameSync(temp, r.to);
    } catch (err: any) { return refuse(`the previous version could not be put back (${String(err?.message ?? err)}).`); } finally {
      try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
    }
    dropBeforeImage(r.before);
    return done(`Put back the previous version of ${name}.`);
  }

  // moved: put it back only if the moved file is unchanged and the old path is free.
  if (!r.from) return refuse('the receipt has no original path.');
  if (!cur) return refuse(`${name} is no longer at ${r.to}.`);
  if (!unchanged) return refuse(`${name} changed since it was moved.`);
  const caseOnly = path.resolve(r.from).toLowerCase() === path.resolve(r.to).toLowerCase();
  if (!caseOnly && fs.existsSync(r.from)) return refuse(`${path.basename(r.from)} exists again at the original path, and nothing is overwritten.`);
  try {
    fs.mkdirSync(path.dirname(r.from), { recursive: true });
    fs.renameSync(r.to, r.from);
  } catch (err: any) { return refuse(`the move back failed (${err?.code === 'EXDEV' ? 'another drive' : String(err?.message ?? err)}).`); }
  return done(`Moved ${name} back to ${path.basename(r.from)} at its original place.`);
}
