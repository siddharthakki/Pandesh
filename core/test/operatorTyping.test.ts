/**
 * Typed text arrives, or the step says it did not (isolated desktop, 2026-12-23: "done: type ..." with 0 characters in the
 * editor, 4 of 7 runs). The pretend editor behaves as measured there: text sent to the window's outer handle while another
 * window is in front is dropped and the driver still answers ok; sent to the text control's own handle it lands.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createOperatorCapabilityAdapter } from '../runtime/operatorCapability';
import { insertedBy, missingInFile, textArrived, treeShows, type TextControl, type TextTarget, type WindowText } from '../runtime/windowText';

const WINDOW = 77; const CONTROL = 78; const PID = 4242;
type Step = { tool: string; args: Record<string, unknown> };

interface Editor {
  /** Where the focus is looked up; default: the one text control. */
  target?: TextTarget['kind'];
  /** The control tells what it holds. */
  readable?: boolean;
  /** The control loses this many deliveries first. */
  drops?: number;
  /** The title gets its * when the text changes. */
  marks?: boolean;
  /** What a Save as writes instead of the document's text. */
  writes?: string;
}

function editor(o: Editor = {}) {
  const readable = o.readable ?? true;
  const sent: Array<{ to: number; text: string }> = [];
  const win = { window_id: WINDOW, pid: PID, app_name: 'editor.exe', title: 'new 1 - Editor', z_index: 1 };
  let launched = false; let text = ''; let dialog = false; let name = ''; let drops = o.drops ?? 0;
  const put = (to: number, t: string) => { sent.push({ to, text: t }); if (to !== CONTROL) return; if (drops > 0) { drops -= 1; return; } text += t; if (o.marks !== false) win.title = win.title.replace(/^\*?/, '*'); };
  const reply = (structured: Record<string, unknown>, t = '') => ({ text: t, structured, isError: false });
  const driver = {
    stop: () => undefined,
    call: async (tool: string, args: Record<string, unknown>) => {
      if (tool === 'launch_app') { launched = true; return reply({ pid: PID, windows: [win] }); }
      if (tool === 'list_windows') return reply({ windows: !launched ? [] : dialog ? [win, { ...win, window_id: 90, title: 'Save As', z_index: 5 }] : [win] });
      if (tool === 'get_window_state') return reply({ tree_markdown: `- Window "${win.title}"\n  - Text "UTF-8"` });
      if (tool !== 'run_steps') return reply({});
      for (const s of args.steps as Step[]) {
        if (s.tool === 'type_text') put(Number(args.window_id), String(s.args.text));
        if (s.tool === 'press_key') put(Number(args.window_id), s.args.key === 'enter' ? '\n' : '');
        if (s.tool === 'hotkey' && JSON.stringify(s.args.keys) === '["ctrl","s"]' && name) { fs.writeFileSync(name, o.writes ?? text); win.title = win.title.replace(/^\*/, ''); }
        if (s.tool === 'set_value') name = String(s.args.value);
        if (s.tool === 'click' && s.args.name === 'Save') { fs.writeFileSync(name, o.writes ?? text); dialog = false; win.title = `${path.basename(name)} - Editor`; }
      }
      return reply({ ok: true, steps: (args.steps as Step[]).map((_, index) => ({ index, ok: true, message: 'Sent via PostMessage (not verified: could not read the focused field back)' })) });
    },
  };
  const control = (): TextControl => ({ hwnd: CONTROL, className: 'Scintilla', editor: true, text: readable ? text : null });
  const windowText: WindowText = {
    find: async (windowId, pid) => (windowId !== WINDOW || pid !== PID ? null : !o.target || o.target === 'control' ? { kind: 'control', control: control() } : { kind: o.target } as TextTarget),
    read: async () => (readable ? text : null),
    menuCommand: async (_w, _p, item) => { if (/^save as$/i.test(item)) { dialog = true; return true; } return false; },
  };
  return { driver, windowText, sent, holds: () => text };
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
async function open(e: ReturnType<typeof editor>) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'op-typing-')); dirs.push(cwd);
  const a = createOperatorCapabilityAdapter({ driver: e.driver, windowText: e.windowText, dataDir: cwd });
  const ctx = { cwd, correlationId: 'typing' } as never;
  const run = (name: string, args: Record<string, unknown>) => a.run({ id: name, name, arguments: args } as never, ctx);
  expect((await run('operate_open_app', { app: 'editor' })).status).toBe('succeeded');
  return { cwd, act: (...steps: Array<Record<string, unknown>>) => run('operate_act', { app: 'editor', steps }) };
}

describe('typed text arrives', () => {
  it('goes to the text control itself, so it lands while another window is in front', async () => {
    const e = editor(); const { act } = await open(e);
    const r = await act({ action: 'type', text: 'Buy milk' });
    expect(e.sent).toEqual([{ to: CONTROL, text: 'Buy milk' }]);
    expect(e.holds()).toBe('Buy milk');
    expect(r.output).toMatch(/^DONE\nAlready done:\n1\. type "Buy milk"/);
  });
  it('text that provably did not arrive is sent once more, and then it is a failure', async () => {
    const once = editor({ drops: 1 }); expect((await (await open(once)).act({ action: 'type', text: 'Buy milk' })).status).toBe('succeeded');
    expect(once.holds()).toBe('Buy milk');
    const never = editor({ drops: 9 }); const r = await (await open(never)).act({ action: 'type', text: 'Buy milk' });
    expect(never.sent).toHaveLength(2);
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/Failed:\n1\. type "Buy milk" \(the text did not arrive/);
  });
  it('nothing is sent when nothing in the window could take it, and never into a password field', async () => {
    const none = editor({ target: 'none' }); const r = await (await open(none)).act({ action: 'type', text: 'x' });
    expect(r.output).toMatch(/no text field in this window has the keyboard focus.*nothing was typed/);
    const secret = editor({ target: 'password' }); const p = await (await open(secret)).act({ action: 'type', text: 'hunter2' });
    expect(p.output).toMatch(/does not type into password fields/);
    expect([...none.sent, ...secret.sent]).toEqual([]);
  });
  it('Enter pressed in the editor is text too', async () => {
    const e = editor(); const { act } = await open(e);
    expect((await act({ action: 'type', text: 'one' }, { action: 'key', key: 'enter' }, { action: 'type', text: 'two' })).status).toBe('succeeded');
    expect(e.holds()).toBe('one\ntwo');
    expect(e.sent.every((s) => s.to === CONTROL)).toBe(true);
  });
});

describe('a step says "done" only when the text is proven', () => {
  it('an editor that cannot be read: "sent, but not confirmed", for typing and for setting a field', async () => {
    const e = editor({ readable: false, marks: false }); const { act } = await open(e);
    const r = await act({ action: 'type', text: 'Buy milk' }, { action: 'set_value', name: 'Title', text: 'Shopping' });
    expect(r.output).toMatch(/Not known whether it happened:\n1\. type "Buy milk" \(sent, but NOT confirmed that it arrived\)/);
    expect(r.output).toMatch(/\n2\. set "Title" to .* \(sent, but NOT confirmed that it arrived\)/);
    expect(r.output).not.toMatch(/^DONE|Already done/m);
    expect(r.verification).toBeUndefined();
  });
  it("the title's new unsaved mark is proof when nothing else can be read", async () => {
    const r = await (await open(editor({ readable: false }))).act({ action: 'type', text: 'Buy milk' });
    expect(r.output).toMatch(/^DONE\nAlready done:\n1\. type "Buy milk"/);
  });
  it('the next save is checked against the unconfirmed text: there, it is done; missing, it is a failure that says so', async () => {
    const good = editor({ readable: false, marks: false }); const a = await open(good);
    await a.act({ action: 'type', text: 'Buy milk' });
    expect((await a.act({ action: 'save_as', text: path.join(a.cwd, 'list.txt') })).status).toBe('succeeded');
    const bad = editor({ readable: false, marks: false, writes: 'something else' }); const b = await open(bad);
    await b.act({ action: 'type', text: 'Buy milk' });
    const r = await b.act({ action: 'save_as', text: path.join(b.cwd, 'list.txt') });
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/was saved, but it does NOT hold the text "Buy milk"/);
  });
  it('Ctrl+S reports what is on disk, and fails when the text is not in the file', async () => {
    const e = editor({ readable: false, marks: false }); const { cwd, act } = await open(e);
    const file = path.join(cwd, 'list.txt');
    await act({ action: 'type', text: 'one' }); await act({ action: 'save_as', text: file });
    const ok = await act({ action: 'type', text: ' and two' }, { action: 'hotkey', keys: ['ctrl', 's'] });
    expect(ok.output).toMatch(/press ctrl\+s \(saved; on disk: 11 bytes, content "one and two"/);
    const lost = editor({ readable: false, marks: false, drops: 0, writes: 'one' }); const l = await open(lost);
    await l.act({ action: 'save_as', text: path.join(l.cwd, 'x.txt') });
    expect((await l.act({ action: 'type', text: ' and two' }, { action: 'hotkey', keys: ['ctrl', 's'] })).status).toBe('failed');
  }, 20_000);
});

describe('the comparisons behind it', () => {
  it('text that was already there proves nothing, and a changed control must hold the text', () => {
    expect(textArrived('b', 'a', 'ab')).toBe(true);
    expect(textArrived('b', 'a', 'a')).toBe(false);
    expect(textArrived('b', 'ab', 'ab')).toBeNull();
    expect(textArrived('b', 'a', 'ac')).toBeNull();
    expect(textArrived('x\ny', '', 'x\r\ny')).toBe(true);
    expect(textArrived('b', null, 'ab')).toBeNull();
  });
  it('a tree counts only when it shows the text more often than before', () => {
    expect(treeShows('Buy milk', '- Pane ""', '- Pane "Buy milk"')).toBe(true);
    expect(treeShows('Save', '- Button "Save"', '- Button "Save"')).toBe(false);
    expect(treeShows('ab', '', 'ab')).toBe(false);
  });
  it('keys that put something into the text', () => {
    expect(['a', '{ENTER}', 'tab', 'space', 'f5', 'escape', 'down'].map(insertedBy)).toEqual(['a', '\n', '\t', ' ', null, null, null]);
  });
  it('a saved file is read in the encodings editors use; a binary file is not judged', () => {
    expect(missingInFile(Buffer.from('\uFEFFäöü\r\nzwei', 'utf8'), ['äöü\nzwei'])).toEqual([]);
    expect(missingInFile(Buffer.from('\uFEFFäöü', 'utf16le'), ['äöü', 'drei'])).toEqual(['drei']);
    expect(missingInFile(Buffer.from('äöü', 'latin1'), ['äöü'])).toEqual([]);
    expect(missingInFile(Buffer.from([80, 75, 3, 4, 0, 0]), ['x'])).toBeNull();
  });
});
