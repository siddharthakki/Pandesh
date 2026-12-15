/**
 * Live (opt-in, PANDESH_LIVE_EXPLORER=1, Windows, cua-driver): the computer-use evaluation's T04 shape (2026-12-15) in a
 * File Explorer window Pandesh opens itself on a test folder: New > Folder, rename the new folder (it is already being
 * renamed in place), go into it with open_folder, and move a file there with move_to (no clipboard). Needs PANDESH_LIVE_WORKSPACE (a
 * test folder; this test makes and removes its own "organize" folder inside it). The window it opens is closed at the end.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CuaDriverClient, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';

const bin = resolveCuaDriverBin();
const ws = process.env.PANDESH_LIVE_WORKSPACE ?? '';
// Owner directive 2026-12-15 (CU-7): no live computer-use runs on the owner's active desktop. These run only on an
// isolated desktop (a VM or a separate Windows session), declared with CU_ISOLATED_DESKTOP=1.
const isolatedDesktop = process.env.CU_ISOLATED_DESKTOP === '1';
const live = isolatedDesktop && process.env.PANDESH_LIVE_EXPLORER === '1' && process.platform === 'win32' && bin !== null && !!ws;

describe.skipIf(!live)('live: File Explorer folders through the operator (evaluation T04)', () => {
  const driver = new CuaDriverClient(bin!);
  const root = path.join(ws, 'organize');
  afterAll(() => { driver.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const ctx = { cwd: ws, correlationId: `live-t04-${Date.now()}` } as never;
  const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;
  const a = createOperatorCapabilityAdapter({ driver, dataDir: ws });

  it('makes a folder, renames it in place, goes into it and moves a file there', async () => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'a.txt'), 'alpha');
    fs.writeFileSync(path.join(root, 'keep.md'), 'keep');
    const opened = await a.run(call('operate_open_app', { app: 'File Explorer', folder: root }), ctx);
    console.log('[live] open:', opened.output.slice(0, 200));
    expect(opened.status).toBe('succeeded');
    try {
    const made = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'click', name: 'New' }, { action: 'click', role: 'menuitem', name: 'Folder' }] }), ctx);
    console.log('[live] new folder:', made.output.split('What the window')[0]);
    expect(made.status).toBe('succeeded');
    await new Promise((r) => setTimeout(r, 800));
    const ren = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'rename', name: 'New folder', text: 'text' }] }), ctx);
    console.log('[live] rename in place:', ren.output.split('What the window')[0]);
    expect(ren.status).toBe('succeeded');
    expect(fs.statSync(path.join(root, 'text')).isDirectory()).toBe(true);
    // CU-4: no clipboard; the shell moves the file.
    const sel = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'select', name: 'a.txt' }] }), ctx);
    expect(sel.status).toBe('succeeded');
    const mv = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'move_to', name: 'a.txt', text: path.join(root, 'text') }] }), ctx);
    console.log('[live] move_to:', mv.output.split('What the window')[0]);
    expect(mv.status).toBe('succeeded');
    const into = await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'open_folder', text: path.join(root, 'text') }] }), ctx);
    console.log('[live] open_folder:', into.output.split('What the window')[0]);
    expect(into.status).toBe('succeeded');
    for (let i = 0; i < 20 && !fs.existsSync(path.join(root, 'text', 'a.txt')); i++) await new Promise((r) => setTimeout(r, 250));
    expect(fs.readFileSync(path.join(root, 'text', 'a.txt'), 'utf8')).toBe('alpha');
    expect(fs.existsSync(path.join(root, 'a.txt'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'keep.md'))).toBe(true);
    } finally {
      await a.run(call('operate_act', { app: 'explorer', steps: [{ action: 'click', role: 'button', name: 'Close' }] }), ctx);
    }
  }, 180_000);
});
