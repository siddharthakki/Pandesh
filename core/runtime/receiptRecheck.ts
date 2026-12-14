/**
 * Re-run checks on a receipt (POST /v1/attempts/:id/receipt/recheck): re-reads the files the turn recorded as created or
 * modified (exists, and size when the recorded check carried one) and folds the answers into the correctness dimension.
 * Idempotent: earlier recheck lines are replaced, never stacked, and nothing is written when the answers did not change.
 */
import * as fs from 'node:fs';
import type { CoreDatabase } from '../db/connection';
import { getTurnReceipt, saveTurnReceipt, stateOf, type ReceiptDimensions, type TurnReceipt } from './turnReceipt';

export const RECHECK_TOOL = 'recheck';

export interface RecheckDeps { exists?: (p: string) => boolean; sizeOf?: (p: string) => number | null }

export function recheckReceipt(db: CoreDatabase, attemptId: string, deps: RecheckDeps = {}): { receipt: TurnReceipt & { messageId: string | null }; changed: boolean; checked: number } | null {
  const current = getTurnReceipt(db, attemptId);
  if (!current) return null;
  const exists = deps.exists ?? ((p: string) => { try { return fs.existsSync(p); } catch { return false; } });
  const sizeOf = deps.sizeOf ?? ((p: string) => { try { return fs.statSync(p).size; } catch { return null; } });
  const files = [...new Set([...(current.evidence.filesCreated ?? []), ...(current.evidence.filesModified ?? [])])].slice(0, 50);
  const rechecks = files.map((p) => {
    const there = exists(p);
    const size = there ? sizeOf(p) : null;
    const name = `${there ? 'file is there' : 'file is missing'}: ${p}`;
    return { tool: RECHECK_TOOL, name, ok: there && (size === null || size > 0), ...(there && size !== null ? { detail: `${size} bytes` } : {}) };
  });
  const earlier = current.dimensions.correctness.checks.filter((c) => c.tool !== RECHECK_TOOL);
  const checks = [...earlier, ...rechecks];
  const hadFailure = checks.some((c) => !c.ok) || (current.evidence.deliverables?.missing.length ?? 0) > 0;
  const result: ReceiptDimensions['correctness']['result'] = hadFailure ? 'contradicted'
    : checks.length > 0 && current.dimensions.completion.result === 'met' ? 'confirmed' : current.dimensions.correctness.result;
  const dimensions: ReceiptDimensions = { ...current.dimensions, correctness: { result, checks } };
  // Rechecking can only confirm what the turn claimed or contradict it; a state that was already worse stays.
  const judgedState = current.state === 'VERIFIED' || current.state === 'UNVERIFIED' || current.state === 'OUT_OF_SCOPE'
    ? (hadFailure ? 'partial' : current.state === 'UNVERIFIED' && result === 'confirmed' ? 'verified' : current.state === 'VERIFIED' ? 'verified' : current.state === 'OUT_OF_SCOPE' ? 'verified' : 'unknown')
    : null;
  const state = judgedState ? stateOf(judgedState, dimensions) : current.state;
  const next = { ...current, dimensions, state };
  const changed = JSON.stringify(current.dimensions) !== JSON.stringify(dimensions) || current.state !== state;
  if (changed) saveTurnReceipt(db, next, current.messageId);
  return { receipt: next, changed, checked: rechecks.length };
}
