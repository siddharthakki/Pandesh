import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { APP_ID_RE, appsDir, appsRecycleDir, createApp, deleteApp, getApp, listApps, newAppId, updateRows } from '../runtime/personalApps';
import { Router } from '../api/router';
import { registerPersonalAppRoutes } from '../api/personalAppRoutes';
import { sanitizeToolActivity } from '../shared/toolActivity';
import { badmintonData, badmintonSpec, expensesData, expensesSpec } from './personalAppFixtures';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-apps-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const must = <T,>(r: { ok: boolean; value?: T; message?: string }): T => { expect(r.ok, r.message).toBe(true); return (r as { value: T }).value; };

describe('personal apps: storage', () => {
  it('Core makes the id: app_ plus 12 base32 characters, new every time', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newAppId()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(/^app_[a-z2-7]{12}$/);
    const made = must(createApp(dir, { ...badmintonSpec(), id: 'app_hijack000000' }));
    expect(made.id).toMatch(APP_ID_RE);
    expect(made.id).not.toBe('app_hijack000000');
  });
  it('creates, reads, lists, updates and deletes; a reopened app is the same app', () => {
    const made = must(createApp(dir, badmintonSpec(), badmintonData(), () => new Date('2026-12-18T10:00:00Z')));
    expect(made.revision).toBe(1);
    expect(fs.existsSync(path.join(appsDir(dir), `${made.id}.json`))).toBe(true);
    const again = getApp(dir, made.id)!;
    expect(again.spec.title).toBe('Family badminton tournament');
    expect(again.data.players).toHaveLength(4);
    expect(again.updatedAt).toBe('2026-12-18T10:00:00.000Z');
    const exp = must(createApp(dir, expensesSpec(), expensesData()));
    expect(listApps(dir).map((a) => a.id).sort()).toEqual([made.id, exp.id].sort());
    expect(listApps(dir).find((a) => a.id === made.id)).toMatchObject({ title: 'Family badminton tournament', tables: ['players', 'fixtures'], rowCounts: { players: 4, fixtures: 5 } });

    const rows = again.data.fixtures.map((r, i) => (i === 4 ? { ...r, score_a: 21, score_b: 9 } : r));
    const upd = must(updateRows(dir, made.id, 'fixtures', rows, 1));
    expect(upd.revision).toBe(2);
    expect(getApp(dir, made.id)!.data.fixtures[4]).toMatchObject({ score_a: 21, score_b: 9 });

    const del = must(deleteApp(dir, made.id));
    expect(getApp(dir, made.id)).toBeNull();
    expect(fs.readdirSync(appsRecycleDir(dir))).toEqual([del.recycledAs]);
    expect(JSON.parse(fs.readFileSync(path.join(appsRecycleDir(dir), del.recycledAs), 'utf8')).spec.title).toBe('Family badminton tournament');
    expect(listApps(dir).map((a) => a.id)).toEqual([exp.id]);
  });
  it('refuses an invalid spec and bad seed rows without writing anything', () => {
    const bad = createApp(dir, { ...badmintonSpec(), views: [{ kind: 'html', body: '<b>' }] });
    expect(bad.ok).toBe(false);
    const seed = badmintonData(); seed.fixtures[0].player_a = 'Ghost';
    const bad2 = createApp(dir, badmintonSpec(), seed);
    expect(bad2.ok).toBe(false);
    expect(fs.existsSync(appsDir(dir)) ? fs.readdirSync(appsDir(dir)) : []).toEqual([]);
  });
  it('refuses a stale revision and changes nothing', () => {
    const made = must(createApp(dir, expensesSpec(), expensesData()));
    const rows = [...made.data.expenses, { on: '2026-12-06', category: 'Food', amount: 50, paid: true }];
    must(updateRows(dir, made.id, 'expenses', rows, 1));
    const stale = updateRows(dir, made.id, 'expenses', [], 1);
    expect(stale.ok).toBe(false);
    expect(stale).toMatchObject({ ok: false, code: 'stale_revision' });
    expect(getApp(dir, made.id)!.data.expenses).toHaveLength(6);
    expect(getApp(dir, made.id)!.revision).toBe(2);
    expect(updateRows(dir, made.id, 'expenses', rows, undefined)).toMatchObject({ ok: false, code: 'invalid' });
  });
  it('validates rows on update, including refs from other tables', () => {
    const made = must(createApp(dir, badmintonSpec(), badmintonData()));
    expect(updateRows(dir, made.id, 'fixtures', [{ player_a: 'Asha', player_b: 'Nobody' }], 1)).toMatchObject({ ok: false, code: 'invalid' });
    // Removing a player that fixtures still use would leave them pointing at nothing.
    const without = made.data.players.filter((p) => p.name !== 'Dev');
    const r = updateRows(dir, made.id, 'players', without, 1);
    expect(r).toMatchObject({ ok: false, code: 'invalid' });
    expect(getApp(dir, made.id)!.data.players).toHaveLength(4);
    expect(updateRows(dir, made.id, 'ghost', [], 1)).toMatchObject({ ok: false, code: 'invalid' });
    expect(updateRows(dir, 'app_aaaaaaaaaaaa', 'players', [], 1)).toMatchObject({ ok: false, code: 'not_found' });
  });
  it('writes through a temp file and a rename: no partial file, no leftovers', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'runtime', 'personalApps.ts'), 'utf8');
    expect(src).toMatch(/fs\.writeFileSync\(tmp,[\s\S]*?fs\.renameSync\(tmp, file\)/);
    expect(src).not.toMatch(/writeFileSync\(file,/);
    const made = must(createApp(dir, expensesSpec(), expensesData()));
    for (let i = 0; i < 20; i++) must(updateRows(dir, made.id, 'expenses', made.data.expenses.slice(0, 1 + (i % 4)), 1 + i));
    expect(fs.readdirSync(appsDir(dir))).toEqual([`${made.id}.json`]);
    expect(getApp(dir, made.id)!.revision).toBe(21);
  });
  it('a corrupt or tampered file is not an app, and a path-shaped id is never read', () => {
    const made = must(createApp(dir, expensesSpec(), expensesData()));
    const file = path.join(appsDir(dir), `${made.id}.json`);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    stored.spec.tables.expenses.columns[0].compute = { op: 'eval', code: 'process.exit()' };
    fs.writeFileSync(file, JSON.stringify(stored));
    expect(getApp(dir, made.id)).toBeNull();
    fs.writeFileSync(file, '{not json');
    expect(listApps(dir)).toEqual([]);
    expect(getApp(dir, '../../secrets')).toBeNull();
  });
});

describe('personal apps: routes and activity', () => {
  it('the routes are host-only, validate, and map a stale revision to a conflict', async () => {
    const router = new Router<any, any>();
    registerPersonalAppRoutes(router, { dataDir: dir });
    const host = { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: false } };
    const call = async (method: string, p: string, ctx: any) => { const m = router.match(method, p)!; expect(m).toBeTruthy(); return m.handler({ query: new URLSearchParams(), ...ctx }, m.match); };
    const made = must(createApp(dir, expensesSpec(), expensesData()));
    await expect(call('GET', '/v1/apps', { principal: { isTrustedHost: false, source: 'client', isModelOrTool: false } })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(call('GET', '/v1/apps', { principal: { isTrustedHost: true, source: 'host_transport', isModelOrTool: true } })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await call('GET', '/v1/apps', host)).body.apps).toHaveLength(1);
    expect((await call('GET', `/v1/apps/${made.id}`, host)).body.revision).toBe(1);
    await expect(call('GET', '/v1/apps/app_aaaaaaaaaaaa', host)).rejects.toMatchObject({ code: 'not_found' });
    const put = (body: unknown) => call('PUT', `/v1/apps/${made.id}/rows`, { ...host, body });
    expect((await put({ table: 'expenses', rows: made.data.expenses.slice(0, 1), expectedRevision: 1 })).body.revision).toBe(2);
    await expect(put({ table: 'expenses', rows: [], expectedRevision: 1 })).rejects.toMatchObject({ code: 'revision_mismatch' });
    await expect(put({ table: 'expenses', rows: [{ on: 'x' }], expectedRevision: 2 })).rejects.toMatchObject({ code: 'invalid_request' });
    expect((await call('DELETE', `/v1/apps/${made.id}`, host)).body.deleted).toBe(true);
  });
  it('a tool activity carries only a well-formed app id', () => {
    expect(sanitizeToolActivity({ kind: 'tool', title: 'x', personalApp: { appId: 'app_abcdefghijkl', title: 'My app' } })?.personalApp).toEqual({ appId: 'app_abcdefghijkl', title: 'My app' });
    expect(sanitizeToolActivity({ kind: 'tool', personalApp: { appId: '../../x', title: 'My app' } })?.personalApp).toBeUndefined();
    expect(sanitizeToolActivity({ kind: 'tool', personalApp: { appId: 'app_ABCDEFGHIJKL', title: 'x' } })?.personalApp).toBeUndefined();
  });
});
