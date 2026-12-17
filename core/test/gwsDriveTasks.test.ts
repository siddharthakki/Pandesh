/**
 * Build 261: Google Drive (search/read) and Google Tasks (list/create/complete) over the pinned `gws` transport, plus
 * the per-account service scoping. `runGwsFn` is a stateful fake, so nothing here spawns a process or touches the
 * network.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import {
  buildDriveQuery,
  createGwsDriveExecutor,
  escapeDriveQueryValue,
  type GwsDriveAdapterConfig,
} from '../runtime/connectors/gwsDriveAdapter';
import { createGwsTasksExecutor, createGwsTasksPrepare, pickList, type GwsTasksAdapterConfig } from '../runtime/connectors/gwsTasksAdapter';
import { scopeGoogleExecutor } from '../runtime/connectors/googleAccountScope';
import { clearGmailAccessToken, getGmailAccessToken, getGmailAccountEmail, googleScopeGranted, setGmailAccessToken } from '../runtime/connectors/gmailAccessTokenStore';
import { buildConnectorAdapters } from '../runtime/connectors/connectorDefinitions';
import type { RunGwsResult } from '../runtime/connectors/gwsTransport';
import type { ToolExecutionContext } from '../runtime/toolRunner';

const DRIVE = 'https://www.googleapis.com/auth/drive.readonly';
const TASKS = 'https://www.googleapis.com/auth/tasks';

let dir: string;
let binaryPath: string;
let ctx: ToolExecutionContext;
let hasScope: boolean;

const ok = (data: unknown): RunGwsResult => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: '', timedOut: false, aborted: false });
const err = (code: number, reason: string): RunGwsResult => ({ exitCode: 1, stdout: JSON.stringify({ error: { code, message: reason, reason } }), stderr: '', timedOut: false, aborted: false });
const paramsOf = (args: string[]) => { const i = args.indexOf('--params'); return i >= 0 ? JSON.parse(args[i + 1]) : {}; };
const bodyOf = (args: string[]) => { const i = args.indexOf('--json'); return i >= 0 ? JSON.parse(args[i + 1]) : undefined; };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gws-drive-tasks-'));
  binaryPath = path.join(dir, 'fake-gws.exe');
  fs.writeFileSync(binaryPath, 'pinned-for-test');
  ctx = { cwd: dir, signal: new AbortController().signal };
  hasScope = true;
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); clearGmailAccessToken(); });

const pin = () => ({ binaryPath, expectedSha256: crypto.createHash('sha256').update(fs.readFileSync(binaryPath)).digest('hex') });

// ───────────────────────────── Drive ─────────────────────────────

interface FakeFile { id: string; name: string; mimeType: string; size?: number; content?: Buffer; exports?: Record<string, Buffer> }

function fakeDrive(files: FakeFile[]) {
  const calls: string[][] = [];
  const run = async (input: { args: string[] }): Promise<RunGwsResult> => {
    calls.push(input.args);
    const [svc, res, method] = input.args;
    if (svc !== 'drive' || res !== 'files') return err(400, 'not allowlisted in this fake');
    const p = paramsOf(input.args);
    const out = input.args.indexOf('--output') >= 0 ? input.args[input.args.indexOf('--output') + 1] : null;
    if (method === 'list') return ok({ files: files.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: '2026-12-01T10:00:00Z', ...(f.size ? { size: String(f.size) } : {}), owners: [{ displayName: 'Owner' }], webViewLink: `https://drive.example/${f.id}` })), nextPageToken: 'next-1' });
    const f = files.find((x) => x.id === p.fileId);
    if (!f) return err(404, 'notFound');
    if (method === 'get' && p.alt !== 'media') return ok({ id: f.id, name: f.name, mimeType: f.mimeType, ...(f.size ? { size: String(f.size) } : {}), modifiedTime: '2026-12-01T10:00:00Z' });
    if (!out) return err(400, 'binary response needs --output');
    const data = method === 'export' ? f.exports?.[p.mimeType] : f.content;
    if (!data) return err(400, 'exportNotSupported');
    fs.writeFileSync(out, data);
    return ok({ saved: out });
  };
  return { run, calls };
}

function driveConfig(run: GwsDriveAdapterConfig['runGwsFn']): GwsDriveAdapterConfig {
  return { getAccessToken: () => 'tok', getAccountEmail: () => 'me@example.com', hasDriveScope: () => hasScope, configDir: path.join(dir, 'drive'), runGwsFn: run, ...pin() };
}

describe('Drive search query', () => {
  it('escapes quotes and backslashes, so a search value can never close the string', () => {
    expect(escapeDriveQueryValue("O'Brien \\ notes")).toBe("O\\'Brien \\\\ notes");
    const { q } = buildDriveQuery({ query: "x' or name contains '", type: 'pdf' });
    expect(q).toBe("trashed = false and fullText contains 'x\\' or name contains \\'' and (mimeType = 'application/pdf')");
  });
  it('builds type and date filters and refuses unknown ones', () => {
    expect(buildDriveQuery({ name: 'lease', type: 'spreadsheet', modifiedAfter: '2026-11-01' }).q)
      .toContain("name contains 'lease' and (mimeType = 'application/vnd.google-apps.spreadsheet' or ");
    expect(buildDriveQuery({ modifiedAfter: '2026-11-01' }).q).toContain("modifiedTime > '2026-11-01T00:00:00.000Z'");
    expect(() => buildDriveQuery({ type: 'video' })).toThrow(/"type"/);
    expect(() => buildDriveQuery({ modifiedAfter: 'yesterday' })).toThrow(/modifiedAfter/);
  });
});

describe('drive_search / drive_read_file', () => {
  it('searches with a fields whitelist, no orderBy on full-text search, and returns ids and links', async () => {
    const fake = fakeDrive([{ id: 'doc1', name: 'Lease', mimeType: 'application/vnd.google-apps.document' }]);
    const r = await createGwsDriveExecutor(driveConfig(fake.run))('drive_search', { query: 'lease', maxResults: 500 }, ctx);
    expect(r.status).toBe('succeeded');
    const body = JSON.parse(r.output);
    expect(body.files[0]).toMatchObject({ id: 'doc1', kind: 'Google Doc', link: 'https://drive.example/doc1' });
    expect(body.nextPageToken).toBe('next-1');
    const p = paramsOf(fake.calls[0]);
    expect(p.pageSize).toBe(30);
    expect(p.orderBy).toBeUndefined();
    expect(p.fields).toMatch(/^nextPageToken,files\(/);
    const r2 = await createGwsDriveExecutor(driveConfig(fake.run))('drive_search', { name: 'lease' }, ctx);
    expect(r2.status).toBe('succeeded');
    expect(paramsOf(fake.calls[1]).orderBy).toBe('modifiedTime desc');
  });

  it('reads a Google Doc as text in parts, and deletes the download afterwards', async () => {
    const long = 'A'.repeat(1500) + 'B'.repeat(1500);
    const fake = fakeDrive([{ id: 'doc1', name: 'Notes', mimeType: 'application/vnd.google-apps.document', exports: { 'text/plain': Buffer.from(long) } }]);
    const exec = createGwsDriveExecutor(driveConfig(fake.run));
    const first = JSON.parse((await exec('drive_read_file', { fileId: 'doc1', maxChars: 1000 }, ctx)).output);
    expect(first).toMatchObject({ totalChars: 3000, startAt: 0, truncated: true, nextStartAt: 1000 });
    const last = JSON.parse((await exec('drive_read_file', { fileId: 'doc1', startAt: 2500, maxChars: 1000 }, ctx)).output);
    expect(last.text).toBe('B'.repeat(500));
    expect(last.truncated).toBeUndefined();
    const exportCall = fake.calls.find((c) => c[2] === 'export')!;
    expect(paramsOf(exportCall).mimeType).toBe('text/plain');
    expect(fs.readdirSync(path.join(dir, 'drive', 'downloads'))).toEqual([]);
  });

  it('reads every sheet of a Google Sheet through an XLSX export', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Budget').addRows([['Item', 'Cost'], ['Rent', 900]]);
    wb.addWorksheet('Notes').addRow(['second sheet']);
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer());
    const fake = fakeDrive([{ id: 'sh1', name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet', exports: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': xlsx } }]);
    const r = JSON.parse((await createGwsDriveExecutor(driveConfig(fake.run))('drive_read_file', { fileId: 'sh1' }, ctx)).output);
    expect(r.text).toContain('## Sheet: Budget');
    expect(r.text).toContain('Rent\t900');
    expect(r.text).toContain('## Sheet: Notes');
    expect(r.text).toContain('second sheet');
  });

  it('exports Slides as PDF (not plain text), refuses folders and oversized files, and lists unsupported kinds honestly', async () => {
    const fake = fakeDrive([
      { id: 'sl1', name: 'Deck', mimeType: 'application/vnd.google-apps.presentation', exports: {} },
      { id: 'fold1', name: 'Folder', mimeType: 'application/vnd.google-apps.folder' },
      { id: 'big1', name: 'Huge.pdf', mimeType: 'application/pdf', size: 100 * 1024 * 1024 },
      { id: 'img1', name: 'Photo', mimeType: 'image/jpeg' },
    ]);
    const exec = createGwsDriveExecutor(driveConfig(fake.run));
    const slides = await exec('drive_read_file', { fileId: 'sl1' }, ctx);
    expect(slides.status).toBe('failed');
    expect(paramsOf(fake.calls.find((c) => c[2] === 'export')!).mimeType).toBe('application/pdf');
    expect((await exec('drive_read_file', { fileId: 'fold1' }, ctx)).resultCategory).toBe('gws_invalid_arguments');
    expect((await exec('drive_read_file', { fileId: 'big1' }, ctx)).resultCategory).toBe('drive_file_too_large');
    const img = await exec('drive_read_file', { fileId: 'img1' }, ctx);
    expect(img.resultCategory).toBe('drive_read_unsupported');
    expect(fake.calls.filter((c) => c.includes('--output')).length).toBe(1);
  });

  it('never calls Google when the account has not turned Drive on, or for an unknown tool', async () => {
    const fake = fakeDrive([]);
    hasScope = false;
    const r = await createGwsDriveExecutor(driveConfig(fake.run))('drive_search', { query: 'x' }, ctx);
    expect(r.resultCategory).toBe('google_service_not_enabled');
    hasScope = true;
    const r2 = await createGwsDriveExecutor(driveConfig(fake.run))('drive_delete_file', { fileId: 'x' }, ctx);
    expect(r2.resultCategory).toBe('gws_not_allowlisted');
    expect(fake.calls).toEqual([]);
  });
});

// ───────────────────────────── Tasks ─────────────────────────────

interface FakeTask { id: string; title: string; notes?: string; due?: string; status: string; updated: string }

function fakeTasks(now: () => number) {
  const lists = [{ id: 'L1', title: 'My Tasks' }, { id: 'L2', title: 'Shopping' }];
  const tasks = new Map<string, FakeTask[]>([['L1', [{ id: 't-old', title: 'Old', status: 'needsAction', due: '2026-12-01T00:00:00.000Z', updated: '2026-11-01T00:00:00Z' }]], ['L2', [{ id: 't-milk', title: 'Milk', status: 'needsAction', updated: '2026-11-01T00:00:00Z' }]]]);
  const calls: string[][] = [];
  let n = 0;
  const run = async (input: { args: string[] }): Promise<RunGwsResult> => {
    calls.push(input.args);
    const [svc, res, method] = input.args;
    if (svc !== 'tasks') return err(400, 'not allowlisted in this fake');
    const p = paramsOf(input.args);
    if (res === 'tasklists' && method === 'list') return ok({ items: lists });
    const list = tasks.get(p.tasklist);
    if (!list) return err(404, 'notFound');
    if (method === 'list') {
      let items = list.filter((t) => p.showCompleted || t.status !== 'completed');
      if (p.updatedMin) items = items.filter((t) => t.updated >= p.updatedMin);
      return ok({ items });
    }
    if (method === 'insert') {
      n += 1;
      const body = bodyOf(input.args);
      const t: FakeTask = { id: `t${n}`, title: body.title, notes: body.notes, due: body.due, status: 'needsAction', updated: new Date(now()).toISOString() };
      list.push(t);
      return ok(t);
    }
    const t = list.find((x) => x.id === p.task);
    if (!t) return err(404, 'notFound');
    if (method === 'get') return ok(t);
    if (method === 'patch') { Object.assign(t, bodyOf(input.args), { updated: new Date(now()).toISOString() }); return ok(t); }
    return err(400, 'unknown');
  };
  return { run, calls, tasks };
}

function tasksConfig(run: GwsTasksAdapterConfig['runGwsFn'], now: () => number): GwsTasksAdapterConfig {
  return { getAccessToken: () => 'tok', getAccountEmail: () => 'me@example.com', hasTasksScope: () => hasScope, configDir: path.join(dir, 'tasks'), runGwsFn: run, now, ...pin() };
}

describe('Google Tasks', () => {
  const NOW = Date.parse('2026-12-04T12:00:00Z');
  const now = () => NOW;

  it('lists open tasks across lists, by due date, and resolves lists by name', async () => {
    const fake = fakeTasks(now);
    const r = JSON.parse((await createGwsTasksExecutor(tasksConfig(fake.run, now))('google_tasks_list', {}, ctx)).output);
    expect(r.lists).toEqual(['My Tasks', 'Shopping']);
    expect(r.tasks.map((t: { title: string }) => t.title)).toEqual(['Old', 'Milk']);
    expect(r.tasks[0]).toMatchObject({ listId: 'L1', due: '2026-12-01' });
    expect(pickList([{ id: 'L2', title: 'Shopping' }], 'shopping')).toEqual({ ok: true, list: { id: 'L2', title: 'Shopping' } });
    expect(pickList([{ id: 'L2', title: 'Shopping' }], 'Work').ok).toBe(false);
  });

  it('create: the card names the list and task, execution is read back, and a retry does not make a second task', async () => {
    const fake = fakeTasks(now);
    const cfg = tasksConfig(fake.run, now);
    const prepared = await createGwsTasksPrepare(cfg)('google_tasks_create', { title: 'Call the plumber', due: '2026-12-10', list: 'Shopping' });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.arguments).toMatchObject({ title: 'Call the plumber', due: '2026-12-10', listId: 'L2' });
    expect(String(prepared.presentation?.cardText)).toContain('(Shopping)');
    const exec = createGwsTasksExecutor(cfg);
    const firstResult = await exec('google_tasks_create', prepared.arguments, ctx);
    expect(firstResult.verification).toMatchObject({ ok: true, coversObjective: true });
    expect(firstResult.verification?.checks.map((c) => c.name)).toEqual(['task_exists', 'matches_request']);
    const first = JSON.parse(firstResult.output);
    expect(first).toMatchObject({ verified: true, task: { title: 'Call the plumber', due: '2026-12-10' } });
    const again = JSON.parse((await exec('google_tasks_create', prepared.arguments, ctx)).output);
    expect(again.deduplicated).toBe(true);
    expect(fake.calls.filter((c) => c[2] === 'insert')).toHaveLength(1);
    expect(fake.tasks.get('L2')!.filter((t) => t.title === 'Call the plumber')).toHaveLength(1);
  });

  it('create and complete that Google did not apply are failed with a failed read-back', async () => {
    const fake = fakeTasks(now);
    // Google answers the write but stores nothing new: the read-back must not call that verified.
    const lying: typeof fake.run = async (input) => {
      if (input.args[2] === 'patch') return ok({});
      if (input.args[2] === 'insert') { const r = await fake.run(input); fake.tasks.get('L2')!.at(-1)!.title = 'Something else'; return r; }
      return fake.run(input);
    };
    const exec = createGwsTasksExecutor(tasksConfig(lying, now));
    const created = await exec('google_tasks_create', { title: 'Call the plumber', due: '2026-12-10', listId: 'L2', listTitle: 'Shopping' }, ctx);
    expect(created.resultCategory).toBe('google_tasks_create_unverified');
    expect(created.verification).toMatchObject({ ok: false });
    const completed = await exec('google_tasks_complete', { taskId: 't-old', listId: 'L1' }, ctx);
    expect(completed.resultCategory).toBe('google_tasks_complete_unverified');
    expect(completed.verification).toMatchObject({ ok: false });
  });

  it('create with notes: verified when stored, not verified when Google drops or changes them', async () => {
    const fake = fakeTasks(now);
    const args = { title: 'Call the plumber', notes: 'Ask about the boiler', due: '2026-12-10', listId: 'L2', listTitle: 'Shopping' };
    const stored = await createGwsTasksExecutor(tasksConfig(fake.run, now))('google_tasks_create', args, ctx);
    expect(stored.verification).toMatchObject({ ok: true });
    expect(JSON.parse(stored.output).task.notes).toBe('Ask about the boiler');
    for (const lost of [undefined, 'Something else']) {
      const f = fakeTasks(now);
      const dropping: typeof f.run = async (input) => {
        if (input.args[2] === 'insert') { const r = await f.run(input); f.tasks.get('L2')!.at(-1)!.notes = lost; return r; }
        return f.run(input);
      };
      const r = await createGwsTasksExecutor(tasksConfig(dropping, now))('google_tasks_create', args, ctx);
      expect(r.resultCategory).toBe('google_tasks_create_unverified');
      expect(r.verification).toMatchObject({ ok: false });
    }
  });

  it('create refuses bad input before calling Google', async () => {
    const fake = fakeTasks(now);
    const p = await createGwsTasksPrepare(tasksConfig(fake.run, now))('google_tasks_create', { title: 'x', due: 'next week' });
    expect(p.ok).toBe(false);
    const r = await createGwsTasksExecutor(tasksConfig(fake.run, now))('google_tasks_create', { title: '' }, ctx);
    expect(r.resultCategory).toBe('gws_invalid_arguments');
    expect(fake.calls.filter((c) => c[2] === 'insert')).toHaveLength(0);
  });

  it('complete: verified, idempotent when already done, and refuses a task that changed since approval', async () => {
    const fake = fakeTasks(now);
    const cfg = tasksConfig(fake.run, now);
    const prepared = await createGwsTasksPrepare(cfg)('google_tasks_complete', { taskId: 't-old', listId: 'L1' });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.arguments).toMatchObject({ taskId: 't-old', listId: 'L1', expectedTitle: 'Old' });
    const exec = createGwsTasksExecutor(cfg);
    // Renamed between approval and execution → refused, nothing patched.
    fake.tasks.get('L1')![0].title = 'Old (renamed)';
    expect((await exec('google_tasks_complete', prepared.arguments, ctx)).resultCategory).toBe('google_tasks_changed_since_approval');
    expect(fake.calls.filter((c) => c[2] === 'patch')).toHaveLength(0);
    fake.tasks.get('L1')![0].title = 'Old';
    const doneResult = await exec('google_tasks_complete', prepared.arguments, ctx);
    expect(doneResult.verification).toMatchObject({ ok: true, coversObjective: true });
    const done = JSON.parse(doneResult.output);
    expect(done).toMatchObject({ verified: true, task: { status: 'completed' } });
    const twice = JSON.parse((await exec('google_tasks_complete', prepared.arguments, ctx)).output);
    expect(twice.alreadyDone).toBe(true);
    expect(fake.calls.filter((c) => c[2] === 'patch')).toHaveLength(1);
  });
});

// ───────────────────────── accounts and connectors ─────────────────────────

describe('per-account Google services', () => {
  const exp = () => new Date(Date.now() + 3_600_000).toISOString();

  it('"all" skips accounts without Drive, and an unnamed account uses the one that has it', async () => {
    setGmailAccessToken('tok-main', exp(), 'main@example.com', [], { primary: true });
    setGmailAccessToken('tok-work', exp(), 'work@example.com', [DRIVE], { primary: false, label: 'Work' });
    const seen: Array<string | null> = [];
    const inner = createGwsDriveExecutor({
      getAccessToken: () => getGmailAccessToken(), getAccountEmail: () => getGmailAccountEmail(), hasDriveScope: () => googleScopeGranted(DRIVE),
      configDir: path.join(dir, 'drive'), ...pin(),
      runGwsFn: async () => { seen.push(getGmailAccountEmail()); return ok({ files: [] }); },
    });
    const exec = scopeGoogleExecutor(inner);
    const all = await exec('drive_search', { query: 'x', account: 'all' }, ctx);
    expect(all.status).toBe('succeeded');
    expect(all.output).toContain('main@example.com (not enabled)');
    expect(seen).toEqual(['work@example.com']);
    const unnamed = await exec('drive_search', { query: 'x' }, ctx);
    expect(unnamed.status).toBe('succeeded');
    expect(unnamed.output).toContain('Google account: Work (work@example.com)');
    expect(seen).toEqual(['work@example.com', 'work@example.com']);
  });

  it('registers Drive and Tasks as Google connectors whose tools take `account`', () => {
    const adapters = buildConnectorAdapters();
    for (const [id, tool, tier] of [['google_drive', 'drive_read_file', 'read'], ['google_tasks', 'google_tasks_create', 'execute'], ['google_tasks', 'google_tasks_complete', 'execute']] as const) {
      const adapter = adapters.get(id)!;
      const def = adapter.definitions().find((d) => d.name === tool)!;
      expect(adapter.tier(tool)).toBe(tier);
      expect((def.parameters as { properties: Record<string, unknown> }).properties.account).toBeDefined();
    }
  });

  it('Tasks with no account turned on refuses without calling Google', async () => {
    setGmailAccessToken('tok-main', exp(), 'main@example.com', [], { primary: true });
    let calls = 0;
    const exec = scopeGoogleExecutor(createGwsTasksExecutor({
      getAccessToken: () => getGmailAccessToken(), getAccountEmail: () => getGmailAccountEmail(), hasTasksScope: () => googleScopeGranted(TASKS),
      configDir: path.join(dir, 'tasks'), ...pin(), runGwsFn: async () => { calls += 1; return ok({}); },
    }));
    const r = await exec('google_tasks_list', {}, ctx);
    expect(r.resultCategory).toBe('google_service_not_enabled');
    expect(calls).toBe(0);
  });
});
