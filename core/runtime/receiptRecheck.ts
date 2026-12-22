/**
 * Re-run checks on a receipt (POST /v1/attempts/:id/receipt/recheck): re-reads the files the turn recorded as created or
 * modified (exists, and size when the recorded check carried one) and folds the answers into the correctness dimension.
 * Idempotent: earlier recheck lines are replaced, never stacked, and nothing is written when the answers did not change.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { fileFingerprint, getTurnReceipt, saveTurnReceipt, stateOf, type ReceiptDimensions, type TurnReceipt } from './turnReceipt';

export const RECHECK_TOOL = 'recheck';

export interface RecheckDeps { exists?: (p: string) => boolean; sizeOf?: (p: string) => number | null; fingerprint?: (p: string) => { sha256: string; size: number } | null }

export function recheckReceipt(db: CoreDatabase, attemptId: string, deps: RecheckDeps = {}): { receipt: TurnReceipt & { messageId: string | null }; changed: boolean; checked: number } | null {
  const current = getTurnReceipt(db, attemptId);
  if (!current) return null;
  const exists = deps.exists ?? ((p: string) => { try { return fs.existsSync(p); } catch { return false; } });
  const sizeOf = deps.sizeOf ?? ((p: string) => { try { return fs.statSync(p).size; } catch { return null; } });
  // Only full paths can be re-read: a bare name would resolve against Core's own folder and report a present file as missing.
  const files = [...new Set([...(current.evidence.filesCreated ?? []), ...(current.evidence.filesModified ?? [])])]
    .filter((p) => path.win32.isAbsolute(p) || path.posix.isAbsolute(p)).slice(0, 50);
  const rechecks = files.map((p) => {
    const there = exists(p);
    const size = there ? sizeOf(p) : null;
    // Review R.115: when the receipt kept the file's fingerprint, the same bytes must still be there (same size is not enough).
    const kept = current.evidence.fileHashes?.[p];
    const now = there && kept ? (deps.fingerprint ?? fileFingerprint)(p) : null;
    const changed = Boolean(kept && there && (!now || now.sha256 !== kept.sha256));
    const name = `${!there ? 'file is missing' : changed ? 'file changed since the task' : kept ? 'file is there, unchanged' : 'file is there'}: ${p}`;
    return { tool: RECHECK_TOOL, name, ok: there && !changed && (size === null || size > 0), ...(there && size !== null ? { detail: `${size} bytes` } : {}) };
  });
  const earlier = current.dimensions.correctness.checks.filter((c) => c.tool !== RECHECK_TOOL);
  const checks = [...earlier, ...rechecks];
  // Build 324 (independent review): a re-check is weaker evidence than the turn's own verifiers (existence and size say
  // nothing about formulas, contents or the request). It may CONTRADICT a result, never upgrade one: correctness only
  // stays or becomes "contradicted", and the state only stays or gets worse (VERIFIED -> PARTIAL when a file is gone).
  const recheckFailed = rechecks.some((c) => !c.ok);
  const result: ReceiptDimensions['correctness']['result'] = recheckFailed ? 'contradicted' : current.dimensions.correctness.result;
  const dimensions: ReceiptDimensions = { ...current.dimensions, correctness: { ...current.dimensions.correctness, result, checks } };
  const state: TurnReceipt['state'] = recheckFailed && (current.state === 'VERIFIED' || current.state === 'ANSWERED' || current.state === 'UNVERIFIED' || current.state === 'OUT_OF_SCOPE')
    ? (current.state === 'OUT_OF_SCOPE' ? 'OUT_OF_SCOPE' : 'PARTIAL')
    : current.state;
  const next = { ...current, dimensions, state };
  const changed = JSON.stringify(current.dimensions) !== JSON.stringify(dimensions) || current.state !== state;
  if (changed) saveTurnReceipt(db, next, current.messageId);
  return { receipt: next, changed, checked: rechecks.length };
}
