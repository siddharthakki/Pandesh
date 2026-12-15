/**
 * Live: operate the real Windows Calculator through Pandesh's private cua-driver. Opt-in (PANDESH_LIVE_OPERATOR=1),
 * Windows only, needs cua-driver installed. Opens Calculator on the screen, presses 12 x 3 =, reads the display, closes it.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CuaDriverClient, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';

const bin = resolveCuaDriverBin();
// Owner directive 2026-12-15 (CU-7): no live computer-use runs on the owner's active desktop. These run only on an
// isolated desktop (a VM or a separate Windows session), declared with CU_ISOLATED_DESKTOP=1.
const isolatedDesktop = process.env.CU_ISOLATED_DESKTOP === '1';
const live = isolatedDesktop && process.env.PANDESH_LIVE_OPERATOR === '1' && process.platform === 'win32' && bin !== null;

describe.skipIf(!live)('live: Calculator through the private cua-driver', () => {
  const driver = new CuaDriverClient(bin!);
  afterAll(() => driver.stop());
  const ctx = { cwd: os.tmpdir(), correlationId: 'live-calc' } as never;
  const call = (name: string, args: Record<string, unknown>) => ({ id: name, name, arguments: args }) as never;

  it('opens Calculator, presses buttons, reads the display', async () => {
    const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir() });
    const opened = await a.run(call('operate_open_app', { app: 'calculator' }), ctx);
    console.log('[live] open:', opened.output);
    expect(opened.status).toBe('succeeded');
    const acted = await a.run(call('operate_act', { app: 'calculator', steps: [
      { action: 'click', name: 'One', role: 'button' }, { action: 'click', name: 'Two', role: 'button' },
      { action: 'click', name: 'Multiply by', role: 'button' }, { action: 'click', name: 'Three', role: 'button' },
      { action: 'click', name: 'Equals', role: 'button' },
    ] }), ctx);
    console.log('[live] act:', acted.output.slice(0, 600));
    const read = await a.run(call('operate_read', { app: 'calculator', query: 'Display is' }), ctx);
    console.log('[live] read:', read.output.slice(0, 600));
    expect(read.output).toMatch(/Display is 36\b/);
    // Close the window Pandesh opened (routine: "Close Calculator" sends nothing).
    await a.run(call('operate_act', { app: 'calculator', steps: [{ action: 'click', name: 'Close Calculator', role: 'button' }] }), ctx);
  }, 120_000);

  it('opens Paint and draws a house on its canvas (Build 255)', async () => {
    const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir() });
    const opened = await a.run(call('operate_open_app', { app: 'paint' }), ctx);
    console.log('[live] open paint:', opened.output);
    expect(opened.status).toBe('succeeded');
    const drawn = await a.run(call('operate_draw', { app: 'paint', strokes: [
      [[30, 55], [70, 55], [70, 90], [30, 90], [30, 55]], // body
      [[25, 55], [50, 25], [75, 55]], // roof
      [[46, 90], [46, 72], [54, 72], [54, 90]], // door
      [[35, 62], [42, 62], [42, 69], [35, 69], [35, 62]], // window
    ] }), ctx);
    console.log('[live] draw:', drawn.output);
    expect(drawn.status).toBe('succeeded');
    expect(drawn.output).toMatch(/13\/13 line segments/);
  }, 180_000);

  it('Notepad: types in a fresh document, saves it through File > Save as into the test folder, file has exactly the text', async () => {
    const dir = process.env.PANDESH_LIVE_NOTEPAD_DIR ?? '';
    expect(dir).not.toBe('');
    const target = path.join(dir, `how-are-you-${Date.now()}.txt`);
    const nctx = { cwd: dir, correlationId: 'live-notepad' } as never;
    const a = createOperatorCapabilityAdapter({ driver, dataDir: os.tmpdir() });
    const opened = await a.run(call('operate_open_app', { app: 'notepad' }), nctx);
    console.log('[live] open notepad:', opened.output);
    expect(opened.status).toBe('succeeded');
    const typed = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'How are you?' }] }), nctx);
    console.log('[live] typed:', typed.output.slice(0, 500));
    // The way a model writes it: menu, item, then the path and Enter as plain steps.
    const saved = await a.run(call('operate_send', { app: 'notepad', summary: 'Save as', steps: [
      { action: 'click', name: 'File' }, { action: 'click', name: 'Save as' }, { action: 'type', text: target }, { action: 'key', keys: ['enter'] },
    ] }), nctx);
    console.log('[live] saved:', saved.output.slice(0, 1800));
    expect(fs.readFileSync(target, 'utf8')).toBe('How are you?');
    // The harness route: one save_as step does the whole dialog and reports what is on disk.
    const second = path.join(dir, `how-are-you-b-${Date.now()}.txt`);
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Add New Tab' }, { action: 'type', text: 'Wie geht es dir? äöü' }] }), nctx);
    const viaSaveAs = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'save_as', text: second }] }), nctx);
    console.log('[live] save_as:', viaSaveAs.output.slice(0, 600));
    expect(viaSaveAs.status).toBe('succeeded');
    expect(fs.readFileSync(second, 'utf8')).toBe('Wie geht es dir? äöü');
    // Reopen it in the app and compare what the app shows with the disk.
    const reopened = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'open_file', text: second }] }), nctx);
    console.log('[live] reopen:', reopened.output.slice(0, 400));
    expect(reopened.status).toBe('succeeded');
    expect(reopened.output).toMatch(/exactly what is on disk/);
    // Outside the allowed folders is refused before anything happens.
    const outside = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'open_file', text: 'C:\\Windows\\win.ini' }] }), nctx);
    expect(outside.status).toBe('failed');
    // Save before typing: an empty new tab is not saved, and nothing appears on disk.
    const empty = path.join(dir, `empty-${Date.now()}.txt`);
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Add New Tab' }] }), nctx);
    const early = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'save_as', text: empty }] }), nctx);
    console.log('[live] empty:', early.output.slice(0, 300));
    expect(early.status).toBe('failed');
    expect(early.output).toMatch(/is empty/);
    expect(fs.existsSync(empty)).toBe(false);
    // The model's way with the dialog already open: menu clicks again, the path, then Save.
    const third = path.join(dir, `third-${Date.now()}.txt`);
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', text: 'Third' }, { action: 'click', name: 'File' }, { action: 'click', name: 'Save as' }] }), nctx);
    const viaButton = await a.run(call('operate_act', { app: 'notepad', steps: [
      { action: 'click', name: 'File' }, { action: 'click', name: 'Save as' }, { action: 'set_value', name: 'File name', text: third }, { action: 'click', name: 'Save', role: 'button' },
    ] }), nctx);
    console.log('[live] via button:', viaButton.output.slice(0, 500));
    expect(viaButton.status).toBe('succeeded');
    expect(fs.readFileSync(third, 'utf8')).toBe('Third');
    // Save pressed with only the dialog's default name: refused, nothing written.
    const before = fs.readdirSync(dir).length;
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Add New Tab' }, { action: 'type', text: 'Fourth' }, { action: 'click', name: 'File' }, { action: 'click', name: 'Save as' }] }), nctx);
    const bare = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Save', role: 'button' }] }), nctx);
    console.log('[live] bare save:', bare.output.slice(0, 300));
    expect(bare.status).toBe('failed');
    expect(fs.readdirSync(dir).length).toBe(before);
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Cancel', role: 'button' }] }), nctx);
    // Pass P: text aimed at an automation id lands in the editor; a File click with the File menu already open still works.
    const fifth = path.join(dir, `fifth-${Date.now()}.txt`);
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'Add New Tab' }] }), nctx);
    const byId = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'type', name: 'ContentTextBlock', text: 'Fifth' }] }), nctx);
    console.log('[live] by id:', byId.output.slice(0, 200));
    expect(byId.status).toBe('succeeded');
    await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'File', role: 'menuitem' }] }), nctx);
    const again = await a.run(call('operate_act', { app: 'notepad', steps: [{ action: 'click', name: 'File', role: 'menuitem' }, { action: 'click', name: 'Save as', role: 'menuitem' }, { action: 'type', text: fifth }] }), nctx);
    console.log('[live] menu open:', again.output.slice(0, 300));
    expect(fs.readFileSync(fifth, 'utf8')).toBe('Fifth');
  }, 180_000);
});
