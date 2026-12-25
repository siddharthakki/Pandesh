import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildGalaxy, createGalaxyCache, galaxyForWindow, galaxyOpenTarget, type GalaxyDeps } from '../runtime/stageGalaxy';

const NOW = Date.parse('2026-12-05T12:00:00Z');

function deps(over: Partial<GalaxyDeps> = {}, calls: string[] = []): GalaxyDeps {
  return {
    accounts: () => [
      { accountEmail: 'me@gmail.com', label: 'Personal', scopes: ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/drive.readonly'] },
      { accountEmail: 'work@firm.com', label: null, scopes: ['https://www.googleapis.com/auth/gmail.modify'] },
    ],
    runGoogle: async (tool, args) => {
      calls.push(`${tool}:${String(args.account)}:${String(args.type ?? args.query ?? '')}`);
      // As the connector really answers: the account in a first line, the event's name as "title".
      if (tool === 'calendar_list_events') return { ok: true, output: 'Google account: Personal (me@gmail.com)\n' + JSON.stringify({ events: [{ id: 'ev1', title: 'Dentist', when: 'Mon 09:00', htmlLink: 'https://www.google.com/calendar/event?eid=ev1' }, { id: '../bad', summary: 'x' }] }) };
      if (tool === 'gmail_search') return args.account === 'work@firm.com'
        ? { ok: false, output: 'Error: token expired' }
        : { ok: true, output: JSON.stringify({ results: [{ id: 'm1', threadId: 't1', subject: 'Heating repair', from: 'Ravi Verma <ravi@x.com>', date: '2026-12-04' }, { id: 'm2', threadId: 't2', subject: 'Invoice', from: 'ravi@x.com' }] }) };
      if (tool === 'drive_search') return { ok: true, output: JSON.stringify({ files: args.type === 'folder'
        ? [{ id: 'f1', name: 'Taxes', kind: 'Folder', link: 'https://drive.google.com/drive/folders/f1' }]
        : [{ id: 'd1', name: 'Expenses.xlsx', kind: 'Excel workbook', modified: '2026-11-30', link: 'https://evil.example/d1' }] }) };
      return { ok: false, output: 'unknown' };
    },
    roots: () => [],
    appDirs: () => [],
    now: () => NOW,
    ...over,
  };
}

describe('Build 285: the Stage galaxy is made of real things only', () => {
  it('per account: calendar, important mail with senders, Drive folders and files; ids are safe, links Google-only', async () => {
    const calls: string[] = [];
    const g = await buildGalaxy(deps({}, calls));
    const ids = g.items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['account:me@gmail.com', 'account:work@firm.com', 'gevent:ev1', 'thread:t1', 'thread:t2', 'person:ravi@x.com', 'drive:f1', 'drive:d1']));
    expect(ids.some((i) => i.includes('bad'))).toBe(false);
    expect(g.items.find((i) => i.id === 'drive:f1')).toMatchObject({ kind: 'folder', link: 'https://drive.google.com/drive/folders/f1' });
    expect(g.items.find((i) => i.id === 'drive:d1')!.link).toBeUndefined();
    expect(g.items.find((i) => i.id === 'person:ravi@x.com')!.weight).toBeGreaterThan(0.35); // two mails from Ravi
    expect(g.edges).toEqual(expect.arrayContaining([{ from: 'person:ravi@x.com', to: 'thread:t1' }, { from: 'account:me@gmail.com', to: 'gevent:ev1' }]));
    // The work account has only Gmail: no Calendar or Drive call is made for it, and its failed read is reported, not hidden.
    expect(calls.filter((c) => c.includes('work@firm.com'))).toEqual(['gmail_search:work@firm.com:is:important newer_than:30d']);
    expect(g.sources.find((s) => s.source === 'Important mail · work@firm.com')).toMatchObject({ ok: false, count: 0 });
  });

  it('local folders: only top-level folder names, newest first, bounded; a missing root is reported', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-'));
    try {
      for (const n of ['Alpha', 'Beta', '.hidden']) fs.mkdirSync(path.join(dir, n));
      fs.writeFileSync(path.join(dir, 'secret.txt'), 'x');
      const g = await buildGalaxy(deps({ accounts: () => [], roots: () => [{ dir, group: 'project' }, { dir: path.join(dir, 'nope'), group: 'folder' }] }));
      const labels = g.items.filter((i) => i.kind === 'folder').map((i) => i.label);
      expect(labels).toEqual(expect.arrayContaining(['Alpha', 'Beta']));
      expect(labels).not.toContain('.hidden');
      expect(g.items.some((i) => i.label === 'secret.txt')).toBe(false);
      expect(g.sources.find((s) => s.source.endsWith('nope'))).toMatchObject({ ok: false });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('Build 287: a local folder or app opens by id only; its path stays in Core; gone or unknown ids open nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-open-'));
    try {
      fs.mkdirSync(path.join(dir, 'Alpha'));
      const menu = path.join(dir, 'menu'); fs.mkdirSync(menu);
      fs.writeFileSync(path.join(menu, 'Chrome.lnk'), 'x');
      fs.writeFileSync(path.join(menu, 'Uninstall Chrome.lnk'), 'x');
      const g = await buildGalaxy(deps({ accounts: () => [], roots: () => [{ dir, group: 'folder' }], appDirs: () => [menu] }));
      const alpha = g.items.find((i) => i.label === 'Alpha')!;
      expect(galaxyOpenTarget(g, alpha.id)).toEqual({ id: alpha.id, kind: 'folder', path: path.join(dir, 'Alpha') });
      expect(galaxyOpenTarget(g, 'app:chrome')).toMatchObject({ kind: 'app', path: path.join(menu, 'Chrome.lnk') });
      expect(g.items.some((i) => /uninstall/i.test(i.label))).toBe(false);
      expect(galaxyForWindow(g).items.some((i) => 'openPath' in i)).toBe(false);
      expect(galaxyOpenTarget(g, 'dir:c:\\windows')).toBeNull(); // not a star Core built
      expect(galaxyOpenTarget(null, alpha.id)).toBeNull();
      fs.rmSync(path.join(dir, 'Alpha'), { recursive: true });
      expect(galaxyOpenTarget(g, alpha.id)).toBeNull(); // gone since
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('builds once for concurrent callers and reuses the result until it expires', async () => {
    let builds = 0; let t = 0;
    const cache = createGalaxyCache(async () => { builds++; return { items: [], edges: [], sources: [], builtAt: '' }; }, 1000, () => t);
    await Promise.all([cache(), cache(), cache()]);
    expect(builds).toBe(1);
    t = 500; await cache(); expect(builds).toBe(1);
    t = 2000; await cache(); expect(builds).toBe(2);
    await cache(true); expect(builds).toBe(3);
  });
});
