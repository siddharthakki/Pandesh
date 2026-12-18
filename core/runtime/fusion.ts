/**
 * Pandesh Fusion (directive Room #404 feature 7), Phase 2 slice: typed composition between the owner's personal apps.
 *
 * A link takes rows from one app's table (optionally only those where a column equals a value), maps source columns
 * (computed ones included) to a destination table's columns, and FEEDS that destination table: the link owns it and
 * replaces its rows on every run. Typed: every mapped value is validated against the destination's own column types and
 * references by the same validator the app uses, so incompatible data is refused, never written half. Deterministic: no
 * model. When a source app changes, only the links downstream of it run, in dependency order; a link whose source
 * revision is the one it last used is skipped (no duplicate runs). A link that would close a cycle is refused. Unlinking
 * keeps the destination rows as they are and stops feeding them. Links stay on this PC.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computeRow, type Cell, type Row } from '../shared/appSpec';
import { getApp, updateRows } from './personalApps';

export const MAX_LINKS = 50;
export interface FusionLink {
  id: string;
  label: string;
  from: { appId: string; table: string; where?: { column: string; equals: Cell } };
  to: { appId: string; table: string };
  map: Record<string, string>; // destination column -> source column
  createdAt: string;
  lastSourceRevision: number | null;
  lastRunAt: string | null;
  lastResult: string | null;
}
const KEY = /^[a-z][a-z0-9_]{0,31}$/;
const fileOf = (dataDir: string) => path.join(dataDir, 'fusion-links.json');

export function listLinks(dataDir: string): FusionLink[] {
  try { const j = JSON.parse(fs.readFileSync(fileOf(dataDir), 'utf8')); return Array.isArray(j.links) ? j.links : []; } catch { return []; }
}
function saveLinks(dataDir: string, links: FusionLink[]): void {
  const tmp = `${fileOf(dataDir)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ links }, null, 2));
  fs.renameSync(tmp, fileOf(dataDir));
}

/** Would adding from->to close a loop through existing links (app level)? */
function closesCycle(links: FusionLink[], fromApp: string, toApp: string): boolean {
  if (fromApp === toApp) return true;
  const seen = new Set<string>(); const stack = [toApp];
  while (stack.length) {
    const a = stack.pop()!;
    if (a === fromApp) return true;
    if (seen.has(a)) continue; seen.add(a);
    for (const l of links) if (l.from.appId === a) stack.push(l.to.appId);
  }
  return false;
}

export function createLink(dataDir: string, input: { label?: unknown; from?: any; to?: any; map?: any }, now = new Date()): { ok: true; link: FusionLink } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const links = listLinks(dataDir);
  if (links.length >= MAX_LINKS) return { ok: false, errors: [`at most ${MAX_LINKS} links`] };
  const src = getApp(dataDir, String(input.from?.appId ?? ''));
  const dst = getApp(dataDir, String(input.to?.appId ?? ''));
  if (!src) errors.push('from.appId is not an app'); if (!dst) errors.push('to.appId is not an app');
  if (!src || !dst) return { ok: false, errors };
  const sT = String(input.from?.table ?? ''); const dT = String(input.to?.table ?? '');
  const sCols = src.spec.tables[sT]?.columns; const dCols = dst.spec.tables[dT]?.columns;
  if (!sCols) errors.push(`from.table "${sT}" is not a table of ${src.spec.title}`);
  if (!dCols) errors.push(`to.table "${dT}" is not a table of ${dst.spec.title}`);
  if (!sCols || !dCols) return { ok: false, errors };
  const map: Record<string, string> = {};
  for (const [d, s] of Object.entries(input.map && typeof input.map === 'object' ? input.map : {})) {
    const dc = dCols.find((c) => c.key === d); const sc = sCols.find((c) => c.key === s);
    if (!dc) { errors.push(`${dT} has no column "${d}"`); continue; }
    if (dc.compute) { errors.push(`${dT}.${d} is calculated; it cannot be fed`); continue; }
    if (!sc) { errors.push(`${sT} has no column "${String(s)}"`); continue; }
    map[d] = String(s);
  }
  if (Object.keys(map).length === 0) errors.push('map needs at least one destination column');
  for (const c of dCols) if (c.required && !c.compute && !map[c.key]) errors.push(`${dT}.${c.key} is required, so it must be mapped`);
  let where: FusionLink['from']['where'];
  if (input.from?.where) {
    const col = String(input.from.where.column ?? '');
    if (!sCols.find((c) => c.key === col)) errors.push(`where.column "${col}" is not a column of ${sT}`);
    else where = { column: col, equals: input.from.where.equals ?? null };
  }
  if (links.some((l) => l.to.appId === dst.id && l.to.table === dT)) errors.push(`${dst.spec.title} / ${dT} is already fed by another link`);
  if (closesCycle(links, src.id, dst.id)) errors.push('that link would close a loop (an app would end up feeding itself)');
  if (errors.length) return { ok: false, errors };
  const link: FusionLink = {
    id: `link_${crypto.randomUUID().slice(0, 10)}`, label: (typeof input.label === 'string' && input.label.trim() ? input.label.trim() : `${src.spec.title} → ${dst.spec.title}`).slice(0, 80),
    from: { appId: src.id, table: sT, ...(where ? { where } : {}) }, to: { appId: dst.id, table: dT }, map, createdAt: now.toISOString(), lastSourceRevision: null, lastRunAt: null, lastResult: null,
  };
  saveLinks(dataDir, [...links, link]);
  return { ok: true, link };
}

export function unlink(dataDir: string, id: string): boolean {
  const links = listLinks(dataDir);
  const next = links.filter((l) => l.id !== id);
  if (next.length === links.length) return false;
  saveLinks(dataDir, next);
  return true;
}

/** Runs one link if its source changed since its last run. Returns what happened, in words. */
function runLink(dataDir: string, l: FusionLink, now: Date, force: boolean): { ran: boolean; ok: boolean; message: string } {
  const src = getApp(dataDir, l.from.appId); const dst = getApp(dataDir, l.to.appId);
  if (!src || !dst) return { ran: false, ok: false, message: 'an app of this link no longer exists' };
  if (!force && l.lastSourceRevision === src.revision) return { ran: false, ok: true, message: 'source unchanged' };
  const rows = (src.data[l.from.table] ?? []).map((r) => computeRow(src.spec, l.from.table, r))
    .filter((r) => !l.from.where || r[l.from.where.column] === l.from.where.equals)
    .map((r) => Object.fromEntries(Object.entries(l.map).map(([d, s]) => [d, (r[s] ?? null) as Cell])) as Row);
  const res = updateRows(dataDir, dst.id, l.to.table, rows, dst.revision, () => now);
  l.lastRunAt = now.toISOString();
  if (!res.ok) { l.lastResult = `refused: ${res.message}${res.errors?.length ? ` (${res.errors.slice(0, 3).join('; ')})` : ''}`; return { ran: true, ok: false, message: l.lastResult }; }
  l.lastSourceRevision = src.revision; l.lastResult = `${rows.length} row(s) fed`;
  return { ran: true, ok: true, message: l.lastResult };
}

/**
 * After an app changed: run every link downstream of it once, in dependency order (a link runs after the links that
 * feed its source). Unrelated links are not touched. Returns one line per link that ran.
 */
export function propagate(dataDir: string, changedAppId: string, now = new Date(), opts: { force?: boolean } = {}): Array<{ linkId: string; ok: boolean; message: string }> {
  const links = listLinks(dataDir);
  const out: Array<{ linkId: string; ok: boolean; message: string }> = [];
  const dirty = new Set([changedAppId]);
  const done = new Set<string>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const l of links) {
      if (done.has(l.id) || !dirty.has(l.from.appId)) continue;
      // Wait while another link still has to feed this link's source.
      if (links.some((u) => !done.has(u.id) && u.to.appId === l.from.appId && dirty.has(u.from.appId))) continue;
      const r = runLink(dataDir, l, now, Boolean(opts.force));
      done.add(l.id); progressed = true;
      if (r.ran) { out.push({ linkId: l.id, ok: r.ok, message: r.message }); if (r.ok) dirty.add(l.to.appId); }
    }
  }
  if (out.length) saveLinks(dataDir, links);
  return out;
}
