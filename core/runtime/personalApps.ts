/**
 * Personal apps: the stored side of the typed app renderer (core/shared/appSpec.ts).
 *
 * One file per app, `<dataDir>/personal-apps/<id>.json` = `{ spec, data, updatedAt, revision }`, written through a temp file
 * and a rename. The id is made here from the system's randomness, never by the model. The spec and the rows live on
 * disk independently of any model or conversation: an app opens again after a restart with nothing else. Deleting moves the
 * file to `<dataDir>/personal-apps-recycle/`. Every write goes through the spec's own validation.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { APP_LIMITS, rowCounts, validateAll, validateRows, validateSpec, type AppData, type AppSpec, type Row, type RowIssue } from '../shared/appSpec';

export interface PersonalApp { id: string; spec: AppSpec; data: AppData; updatedAt: string; revision: number }
export interface PersonalAppSummary { id: string; title: string; updatedAt: string; revision: number; tables: string[]; rowCounts: Record<string, number> }

export const APP_ID_RE = /^app_[a-z2-7]{12}$/;
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export const MAX_APPS = 200;

export type PersonalAppResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'invalid' | 'not_found' | 'stale_revision' | 'limit'; message: string; errors?: string[]; current?: PersonalApp };

const fail = <T>(code: 'invalid' | 'not_found' | 'stale_revision' | 'limit', message: string, extra: { errors?: string[]; current?: PersonalApp } = {}): PersonalAppResult<T> => ({ ok: false, code, message, ...extra });

export const appsDir = (dataDir: string): string => path.join(dataDir, 'personal-apps');
export const appsRecycleDir = (dataDir: string): string => path.join(dataDir, 'personal-apps-recycle');
const fileOf = (dataDir: string, id: string): string => path.join(appsDir(dataDir), `${id}.json`);

export function newAppId(): string {
  const bytes = crypto.randomBytes(12);
  let out = 'app_';
  for (const b of bytes) out += B32[b & 31];
  return out;
}

function describeIssues(issues: Array<RowIssue & { table?: string }>): string[] {
  return issues.slice(0, 12).map((e) => `${e.table ? `${e.table}: ` : ''}${e.row >= 0 ? `row ${e.row + 1}: ` : ''}${e.message}`);
}

function writeAtomic(file: string, app: PersonalApp): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ spec: app.spec, data: app.data, updatedAt: app.updatedAt, revision: app.revision }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw err;
  }
}

/** Reads one app; a missing, unreadable or invalid file is "not found" (the stored spec is validated again on every read). */
export function getApp(dataDir: string, id: string): PersonalApp | null {
  if (!APP_ID_RE.test(id)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(fileOf(dataDir, id), 'utf8')) as { spec?: unknown; data?: unknown; updatedAt?: unknown; revision?: unknown };
    const spec = validateSpec(raw.spec);
    if (!spec.ok || !spec.spec) return null;
    const data = validateAll(spec.spec, raw.data ?? {});
    if (!data.ok || !data.data) return null;
    const revision = typeof raw.revision === 'number' && Number.isInteger(raw.revision) && raw.revision >= 1 ? raw.revision : 1;
    return { id, spec: spec.spec, data: data.data, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(0).toISOString(), revision };
  } catch { return null; }
}

export function listApps(dataDir: string): PersonalAppSummary[] {
  let names: string[] = [];
  try { names = fs.readdirSync(appsDir(dataDir)); } catch { return []; }
  const out: PersonalAppSummary[] = [];
  for (const n of names) {
    const m = /^(app_[a-z2-7]{12})\.json$/.exec(n);
    if (!m) continue;
    const app = getApp(dataDir, m[1]);
    if (app) out.push({ id: app.id, title: app.spec.title, updatedAt: app.updatedAt, revision: app.revision, tables: Object.keys(app.spec.tables), rowCounts: rowCounts(app.spec, app.data) });
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Validates the spec and the optional seed rows, then stores the app under a fresh id. */
export function createApp(dataDir: string, specInput: unknown, seedData?: unknown, now: () => Date = () => new Date()): PersonalAppResult<PersonalApp> {
  const spec = validateSpec(specInput);
  if (!spec.ok || !spec.spec) return fail('invalid', 'The app spec is not valid.', { errors: spec.errors.slice(0, 20) });
  const data = validateAll(spec.spec, seedData ?? {});
  if (!data.ok || !data.data) return fail('invalid', 'The starting rows are not valid.', { errors: describeIssues(data.errors) });
  if (listApps(dataDir).length >= MAX_APPS) return fail('limit', `At most ${MAX_APPS} apps can be stored.`);
  let id = newAppId();
  while (fs.existsSync(fileOf(dataDir, id))) id = newAppId();
  const app: PersonalApp = { id, spec: spec.spec, data: data.data, updatedAt: now().toISOString(), revision: 1 };
  writeAtomic(fileOf(dataDir, id), app);
  return { ok: true, value: app };
}

/**
 * Replaces the rows of one table. The caller names the revision it saw; a different stored revision means someone else
 * changed the app since, and nothing is written. Refs in the other tables are checked again (a player that fixtures use cannot be removed).
 */
export function updateRows(dataDir: string, id: string, table: string, rows: unknown, expectedRevision: unknown, now: () => Date = () => new Date()): PersonalAppResult<PersonalApp> {
  const app = getApp(dataDir, id);
  if (!app) return fail('not_found', 'That app does not exist.');
  if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision)) return fail('invalid', 'expectedRevision (the revision you last read) is required.');
  if (expectedRevision !== app.revision) return fail('stale_revision', `The app changed since you read it (now revision ${app.revision}).`, { current: app });
  if (!app.spec.tables[table]) return fail('invalid', `"${String(table).slice(0, 40)}" is not a table of this app.`);
  const r = validateRows(app.spec, table, rows, app.data);
  if (!r.ok || !r.rows) return fail('invalid', 'Those rows are not valid.', { errors: describeIssues(r.errors) });
  const next: AppData = { ...app.data, [table]: r.rows };
  const all = validateAll(app.spec, next);
  if (!all.ok) return fail('invalid', 'That change would leave other tables pointing at rows that no longer exist.', { errors: describeIssues(all.errors) });
  const updated: PersonalApp = { ...app, data: all.data ?? next, updatedAt: now().toISOString(), revision: app.revision + 1 };
  writeAtomic(fileOf(dataDir, id), updated);
  return { ok: true, value: updated };
}

/** Moves the app file into the recycle folder (never deletes it). */
export function deleteApp(dataDir: string, id: string, now: () => Date = () => new Date()): PersonalAppResult<{ recycledAs: string }> {
  if (!APP_ID_RE.test(id) || !fs.existsSync(fileOf(dataDir, id))) return fail('not_found', 'That app does not exist.');
  const dir = appsRecycleDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${id}-${now().toISOString().replace(/[:.]/g, '-')}.json`;
  fs.renameSync(fileOf(dataDir, id), path.join(dir, name));
  return { ok: true, value: { recycledAs: name } };
}

export type { Row };
export const PERSONAL_APP_LIMITS = APP_LIMITS;
