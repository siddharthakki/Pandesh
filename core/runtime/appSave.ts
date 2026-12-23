/**
 * Before an app saves over a file its old version is kept, and the save is on record with its undo, like any change Pandesh makes
 * itself. STAND-IN with the shape of core/runtime/fileCommit.ts (snapshot / verify): when that file is here, import from it and
 * delete this one.
 */
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { dropBeforeImage, recordReceipt, saveBeforeImage, type BeforeImage } from './undoReceipts';

export interface UndoPlace { dataDir?: string | null; attemptId?: string | null; conversationId?: string | null }
export interface FileSnapshot { path: string; believed: 'absent' | { sha256: string }; before: BeforeImage | null; atMs: number; undo: UndoPlace }
export interface SaveCheck { ok: boolean; path: string; before: string | null; after: string | null; changed: boolean; undoId: string | null; problems: string[] }

const shaOf = (file: string): string | null => { try { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); } catch { return null; } };

export function snapshot(file: string, undo: UndoPlace = {}): FileSnapshot {
  const full = path.resolve(file); const sha = shaOf(full);
  return { path: full, believed: sha === null ? 'absent' : { sha256: sha }, before: sha !== null && undo.dataDir ? saveBeforeImage(undo.dataDir, full) : null, atMs: Date.now(), undo };
}

/** After the app saved, or did not: what the disk says. An unchanged file lets go of the kept version. */
export async function verify(token: FileSnapshot, expect: { file?: 'new' | 'changed' | 'same' } = {}): Promise<SaveCheck> {
  const { path: file, before, undo } = token; const was = token.believed === 'absent' ? null : token.believed.sha256;
  const after = shaOf(file); const changed = after !== was; const want = expect.file ?? 'changed';
  const problems = want === 'new' && was !== null ? [`${path.basename(file)} was there before`] : want === 'same' ? (changed ? [`${path.basename(file)} was changed`] : []) : changed && after !== null ? [] : [`${path.basename(file)} is unchanged on disk`];
  let undoId: string | null = null;
  if (!changed) dropBeforeImage(before);
  else if (undo.dataDir && after !== null && (before || was === null)) undoId = recordReceipt(undo.dataDir, { attemptId: undo.attemptId ?? '', conversationId: undo.conversationId ?? null, kind: before ? 'replaced' : 'created', to: file, ...(before ? { before } : {}) })?.id ?? null;
  return { ok: !problems.length, path: file, before: was, after, changed, undoId, problems };
}
