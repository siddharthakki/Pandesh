/**
 * Undo receipts for reversible file actions inside the authorized folder (B3, Room #521):
 * a NEW file created by write_file, a copy, a move/rename. Each effect is journaled with the sha256, size and mtime of the
 * result; undo is conflict-aware (never overwrites, never deletes a file that changed since) and idempotent.
 *
 * Storage follows spellForge / apps: one small JSON file per receipt under <dataDir>/undo-receipts, written atomically.
 * (pcOrganizer's journal is a plan-shaped table for bulk moves; it does not fit a per-conversation single-effect receipt.)
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

export type ReceiptKind = 'created' | 'copied' | 'moved';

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
}

export const receiptsDir = (dataDir: string): string => path.join(dataDir, 'undo-receipts');

function fingerprint(p: string): { sha256: string; size: number; mtimeMs: number } | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return null;
    return { sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), size: st.size, mtimeMs: st.mtimeMs };
  } catch { return null; }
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
export function recordReceipt(dataDir: string, input: { attemptId: string; conversationId?: string | null; kind: ReceiptKind; from?: string | null; to: string }, now = new Date()): UndoReceipt | null {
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
