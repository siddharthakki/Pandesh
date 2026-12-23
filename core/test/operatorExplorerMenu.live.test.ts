/**
 * Live (opt-in, PANDESH_LIVE_EXPLORER=1, only on an isolated desktop): the menu of a folder in Pandesh's own File Explorer window.
 * Right-click, read the menu, pack the folder into a ZIP file through it; Delete stays refused, and a folder that was gone into is
 * left again by opening the first one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CuaDriverClient, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';

const bin = resolveCuaDriverBin();
const ws = process.env.PANDESH_LIVE_WORKSPACE ?? '';
const live = process.env.CU_ISOLATED_DESKTOP === '1' && process.env.PANDESH_LIVE_EXPLORER === '1' && process.platform === 'win32' && bin !== null && !!ws;

describe.skipIf(!live)('live: the menu of a folder in File Explorer', () => {
  const driver = new CuaDriverClient(bin!);
  const root = path.join(ws, 'menus');
  afterAll(() => { driver.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const ctx = { cwd: ws, correlationId: `live-menu-${Date.now()}` } as never;
  const a = createOperatorCapabilityAdapter({ driver, dataDir: ws });
  const run = async (name: string, args: Record<string, unknown>) => { const r = await a.run({ id: name, name, arguments: args } as never, ctx); console.log('[live]', name, JSON.stringify(args).slice(0, 160), '->', r.output.split('What the window')[0].slice(0, 900)); return r; };
  const act = (...steps: unknown[]) => run('operate_act', { app: 'explorer', steps });

  it('packs a folder through its menu, and refuses Delete there', async () => {
    fs.mkdirSync(path.join(root, 'trip'), { recursive: true });
    fs.writeFileSync(path.join(root, 'trip', 'a.txt'), 'alpha'); fs.writeFileSync(path.join(root, 'b.txt'), 'beta');
    expect((await run('operate_open_app', { app: 'explorer', folder: root })).status).toBe('succeeded');
    const menu = await act({ action: 'right-click', name: 'trip' });
    expect(menu.status).toBe('succeeded');
    expect(menu.output).toMatch(/its menu is open: .*Compress to/);
    const del = await act({ action: 'click', name: 'Delete', role: 'menuitem' });
    expect(del.status).toBe('failed');
    expect(fs.existsSync(path.join(root, 'trip', 'a.txt'))).toBe(true);
    const packed = await act({ action: 'click', name: 'Compress to...', role: 'menuitem' });
    const read = await run('operate_read', { app: 'explorer', query: 'ZIP' });
    expect(read.output).toMatch(/ZIP File/);
    expect(packed.status).toBe('succeeded');
    const zip = await act({ action: 'click', name: 'ZIP File', role: 'menuitem' });
    expect(zip.status).toBe('succeeded');
    for (let i = 0; i < 40 && !fs.existsSync(path.join(root, 'trip.zip')); i++) await new Promise((r) => setTimeout(r, 250));
    console.log('[live] files', fs.readdirSync(root).join(', '));
    expect(fs.existsSync(path.join(root, 'trip.zip'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'trip', 'a.txt'))).toBe(true);
    const twice = await act({ action: 'right_click', name: 'trip' }); // trip and trip.zip: this Windows hides the file type
    expect(twice.status === 'succeeded' || /more than one item/.test(twice.output)).toBe(true);
    fs.rmSync(path.join(root, 'trip.zip')); await new Promise((r) => setTimeout(r, 1500));
    expect((await act({ action: 'right_click', name: 'trip' })).status).toBe('succeeded');
    expect((await act({ action: 'click', name: 'Show more options', role: 'menuitem' })).output).toMatch(/older menu, which Pandesh cannot read/);
    await act({ action: 'key', key: 'escape' });
    // What went wrong on 23 Dec 2026: the window was in "trip", and opening the first folder again showed "trip" still.
    const w = ((await driver.call('list_windows', {})).structured.windows as Array<Record<string, unknown>>).find((x) => /^menus - /.test(String(x.title)));
    if (w) await driver.call('run_steps', { pid: w.pid, window_id: w.window_id, steps: [{ tool: 'click', args: { role: 'listitem', name: 'trip' } }] });
    await new Promise((r) => setTimeout(r, 1500));
    const again = await run('operate_open_app', { app: 'explorer', folder: root });
    const shows = await run('operate_read', { app: 'explorer', query: 'trip' });
    expect(again.status).toBe('succeeded');
    expect(shows.output).toMatch(/window "menus - /);
  }, 200_000);
});
