/**
 * "It failed, then it worked" teaches something only if Pandesh did it differently under the same conditions (ChatGPT and the lead,
 * 2026-12-22). This module compares the conditions at both moments, from Core's own records, and says what else could explain the
 * success: other rights, another model, a model or server that came back, files changed by someone else, or the person's help.
 * Any of these, or a record that is missing, and there is no lesson.
 *
 * What it cannot see: a file that both the person and Pandesh changed in between counts as changed by Pandesh.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';

export interface Moment { attemptId: string; at: string }
/** Files as the journal recorded them, full paths only. */
export interface FileUse { at: string; read: string[]; written: string[] }

interface Context { requestId: string; workspaceRoot: string | null; selectedProvider: string | null; selectedModel: string | null; permittedCapabilities: string; approvalPolicy: string | null; retryGuidance: string | null }
const contextOf = (db: CoreDatabase, id: string): Context | undefined => db.get<Context>('SELECT requestId, workspaceRoot, selectedProvider, selectedModel, permittedCapabilities, approvalPolicy, retryGuidance FROM attempt_contexts WHERE attemptId = ?', [id]);

/** The rights a turn started with, without what is new in every turn (when they were frozen, for which chat). */
function rightsOf(c: Context): string {
  const drop = new Set(['frozenAt', 'conversationId', 'contextPolicy', 'uiSurface']);
  const plain = (v: unknown): unknown => (Array.isArray(v) ? v.map(plain).map((x) => JSON.stringify(x)).sort() : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !drop.has(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, plain(x)])) : v);
  const parse = (t: string | null): unknown => { try { return JSON.parse(t || '{}'); } catch { return t; } };
  return JSON.stringify([plain(parse(c.permittedCapabilities)), plain(parse(c.approvalPolicy))]);
}
const root = (p: string | null): string => (p ? path.win32.normalize(p).replace(/\\+$/, '').toLowerCase() : '');
const key = (p: string): string => path.win32.normalize(p).toLowerCase();

/** Why the later moment is not comparable with the earlier one, or null when Pandesh's own work is what is left to explain it. `attempts`: every attempt from the first to the last, in order. */
export function otherCause(db: CoreDatabase, from: Moment, to: Moment, attempts: readonly string[], files: readonly FileUse[]): string | null {
  const ids = [...new Set([from.attemptId, ...attempts, to.attemptId])]; const marks = ids.map(() => '?').join(','); const window = [from.at, to.at];
  if (from.attemptId !== to.attemptId) {
    const a = contextOf(db, from.attemptId); const b = contextOf(db, to.attemptId);
    if (!a || !b) return 'the conditions of one of the attempts were not recorded';
    if (root(a.workspaceRoot) !== root(b.workspaceRoot)) return 'the attempts worked in different folders';
    if (rightsOf(a) !== rightsOf(b)) return 'the later attempt had other rights';
    if (a.selectedProvider !== b.selectedProvider || a.selectedModel !== b.selectedModel) return 'another model did the later attempt';
    if (ids.slice(1).some((id) => contextOf(db, id)?.retryGuidance)) return 'the person said how to do it';
  }
  if (db.get<{ n: number }>(`SELECT COUNT(DISTINCT COALESCE(actualModel, requestedModel)) AS n FROM model_invocations WHERE attemptId IN (${marks})`, ids)!.n > 1) return 'another model did part of it';
  if (db.get(`SELECT 1 FROM model_invocations WHERE attemptId IN (${marks}) AND status = 'failed' AND COALESCE(endedAt, startedAt) BETWEEN ? AND ? LIMIT 1`, [...ids, ...window])) return 'the model did not answer in between and came back';
  if (db.get('SELECT 1 FROM standing_authorizations WHERE createdAt BETWEEN ? AND ? LIMIT 1', window)) return 'a permission was given in between';
  const chats = `SELECT conversationId FROM requests WHERE id IN (SELECT requestId FROM attempts WHERE id IN (${marks}))`;
  if (db.get(`SELECT 1 FROM conversation_permission_modes WHERE updatedAt BETWEEN ? AND ? AND conversationId IN (${chats}) LIMIT 1`, [...window, ...ids])) return 'the permission mode was changed in between';
  const spoke = db.all<{ p: string | null }>(`SELECT toolPermissionPolicy AS p FROM requests WHERE createdAt > ? AND createdAt <= ? AND conversationId IN (${chats})`, [...window, ...ids]);
  if (spoke.some((r) => /"personOrigin"\s*:\s*true/.test(r.p ?? ''))) return 'the person wrote something in between';
  const used = files.filter((f) => f.at >= from.at && f.at <= to.at); const own = new Set(used.flatMap((f) => f.written).map(key));
  const [lo, hi] = [Date.parse(from.at), Date.parse(to.at)];
  for (const file of new Set(used.flatMap((f) => f.read))) {
    if (own.has(key(file))) continue;
    try { const s = fs.statSync(file); if ([s.mtimeMs, s.birthtimeMs].some((t) => t >= lo && t <= hi)) return 'a file it read was changed by someone else in between'; } catch { return 'a file it read is gone, so nobody can say whether it was the same'; }
  }
  return null;
}
