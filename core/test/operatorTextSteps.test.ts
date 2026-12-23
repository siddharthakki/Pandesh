import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createOperatorCapabilityAdapter } from '../runtime/operatorCapability';
import { asksToReplaceFile } from '../runtime/keptFiles';
import { repairSteps, stepFieldRefusal } from '../runtime/operatorStepFields';
import { typedResult } from '../runtime/windowText';
import { undoReceipt } from '../runtime/undoReceipts';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-steps-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name: string) => path.join(dir, name);

/** An editor with one document: Open, Save as, Ctrl+S, typing at the cursor. `lose`: line breaks are swallowed, as by a word list. */
function editor(opts: { asked?: string; lose?: boolean } = {}) {
  let text = ''; let cursor = 0; let name = 'new 1'; let at: string | null = null; let dialog: 'Open' | 'Save As' | null = null; let box = ''; let started = false; const did: string[] = [];
  const rows = () => [{ window_id: 1, pid: 9, app_name: 'notepad++.exe', title: `${name} - Notepad++`, z_index: 1 }, ...(dialog ? [{ window_id: 2, pid: 9, app_name: 'notepad++.exe', title: dialog, z_index: 2 }] : [])];
  const put = (t: string) => { const x = opts.lose ? t.replace(/\n/g, '') : t; text = text.slice(0, cursor) + x + text.slice(cursor); cursor += x.length; };
  const step = (s: { tool: string; args: Record<string, unknown> }): string | null => {
    did.push(`${s.tool} ${String(s.args.name ?? s.args.keys ?? s.args.text ?? '')}`);
    if (s.tool === 'click' && /^open/i.test(String(s.args.name)) && !dialog) dialog = 'Open';
    else if (s.tool === 'click' && s.args.name === 'Save as') dialog = 'Save As';
    else if (s.tool === 'click' && s.args.name === 'Cancel') dialog = null;
    else if (s.tool === 'set_value') { if (!dialog) return 'no edit "File name" in window 1'; box = String(s.args.value); }
    else if (s.tool === 'click' && s.args.name === 'Save' && dialog) { fs.writeFileSync(box, text); at = box; name = box; dialog = null; }
    else if ((s.tool === 'click' && s.args.name === 'Open') || (s.tool === 'press_key' && dialog === 'Open')) { text = fs.readFileSync(box, 'utf8'); cursor = 0; at = box; name = box; dialog = null; }
    else if (s.tool === 'click' && s.args.name === 'Broken') return 'no element "Broken" in window 1';
    else if (s.tool === 'hotkey' && String(s.args.keys) === 'ctrl,s' && at) fs.writeFileSync(at, text);
    else if (s.tool === 'type_text') put(String(s.args.text));
    return null;
  };
  const control = () => ({ hwnd: 5, className: 'Scintilla', editor: true, text });
  const windowText = { find: async () => ({ kind: 'control', control: control() }), read: async () => text, menuCommand: async () => false,
    splice: async (_c: unknown, _p: number, held: string, ranges: Array<{ start: number; end: number }>, t: string) => { if (held !== text) return 'moved'; for (const r of [...ranges].reverse()) text = text.slice(0, r.start) + t + text.slice(r.end); return 'ok'; } };
  const driver = { stop: () => undefined, call: async (tool: string, args: Record<string, unknown>) => {
    if (tool === 'launch_app') { started = true; return { text: 'ok', structured: { pid: 9, windows: rows() }, isError: false }; }
    if (tool === 'list_windows') return { text: '', structured: { windows: started ? rows() : [] }, isError: false };
    if (tool === 'get_window_state') return { text: '', structured: { tree_markdown: `- [0] Pane "${text}"`, elements: [{ role: 'Pane', label: text }] }, isError: false };
    if (tool === 'run_steps') { const said = (args.steps as never[]).map(step).find(Boolean); return { text: said ?? '', structured: { ok: !said, steps: [{ ok: !said, message: said ?? 'ok' }] }, isError: false }; }
    return { text: '', structured: {}, isError: false };
  } };
  const a = createOperatorCapabilityAdapter({ dataDir: dir, driver: driver as never, windowText: windowText as never, lastAsked: () => opts.asked ?? '' });
  const go = (tool: string, args: Record<string, unknown>) => a.run({ id: tool, name: tool, arguments: args } as never, { cwd: dir, correlationId: 'c' } as never);
  return { a, did, now: () => text, open: async () => { const r = await go('operate_open_app', { app: 'notepad++' }); expect(r.status, r.output).toBe('succeeded'); }, act: (...steps: unknown[]) => go('operate_send', { app: 'notepad++', steps, summary: 'x' }), look: () => go('operate_read', { app: 'notepad++' }) };
}

describe('a document is not saved over another file (payments.txt, 23 Dec 2026)', () => {
  it('unasked: nothing is saved, nothing is lost, and the way to do it is named', async () => {
    fs.writeFileSync(file('payments.txt'), 'Rent: 900.00 EUR\n'); const e = editor({ asked: 'Add the line at the end of payments.txt.' }); await e.open();
    const r = await e.act({ action: 'type', text: 'Invoice 2217' }, { action: 'save_as', text: file('payments.txt') });
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/Nothing in this call ran, also not the steps before/); expect(e.now()).toBe(''); expect(r.output).toMatch(/is NOT the document in this window.*throw away what it holds \(17 bytes: "Rent: 900\.00 EUR"\).*open_file/s);
    expect(fs.readFileSync(file('payments.txt'), 'utf8')).toBe('Rent: 900.00 EUR\n');
    const why = e.a.precheck!('operate_send', { app: 'notepad++', steps: [{ action: 'save_as', text: file('payments.txt') }] }, { cwd: dir, correlationId: 'c' });
    expect(why).toMatch(/throw away what it holds/); // before any card
  });
  it('is saved when the person ordered the file to be replaced, and the card names what is lost', async () => {
    fs.writeFileSync(file('payments.txt'), 'Rent: 900.00 EUR\n'); const e = editor({ asked: 'Write "new list" and overwrite payments.txt with it.' }); await e.open();
    const args = { app: 'notepad++', steps: [{ action: 'save_as', path: file('payments.txt') }] };
    expect(e.a.precheck!('operate_send', args, { cwd: dir, correlationId: 'c' })).toBeNull();
    expect(await e.a.prepare!('operate_send', args, { cwd: dir, correlationId: 'c' })).toMatchObject({ steps: [{ action: 'save_as', text: file('payments.txt') }], replaces: [expect.stringContaining('Rent: 900.00 EUR')], mended: [expect.stringContaining('"path" was read as "text"')] });
    expect((await e.act({ action: 'type', text: 'new list' }, { action: 'save_as', text: file('payments.txt') })).status).toBe('succeeded');
    expect(fs.readFileSync(file('payments.txt'), 'utf8')).toBe('new list');
  });
  it('every save over a file keeps the old version, and undo brings it back', async () => {
    fs.writeFileSync(file('a.txt'), 'one\n'); const e = editor(); await e.open();
    const r = await e.act({ action: 'open_file', text: file('a.txt') }, { action: 'type', text: 'x' }, { action: 'hotkey', keys: ['ctrl', 's'] });
    expect(r.output).toMatch(/The old version is kept: undo_last_change/); expect(fs.readFileSync(file('a.txt'), 'utf8')).toBe('xone\n');
    expect(undoReceipt(dir, 'c').ok).toBe(true); expect(fs.readFileSync(file('a.txt'), 'utf8')).toBe('one\n');
  });
  it('whole words means every place, as in the app itself, and a refusal says its reason once (menu.txt, 23 Dec 2026)', async () => {
    const menu = 'Monday: rice with beans\nTuesday: rice soup\nThursday: fried rice, no price given\n';
    fs.writeFileSync(file('menu.txt'), menu); const e = editor(); await e.open();
    expect((await e.act({ action: 'open_file', text: file('menu.txt') })).status).toBe('succeeded');
    const no = await e.act({ action: 'replace_text', find: 'rice', replace: 'potato' });
    expect(no.status).toBe('failed'); expect(e.now()).toBe(menu);
    expect(no.output).toContain('{"action":"replace_text","find":"rice","text":"potato","all":true}');
    expect(no.output).not.toMatch(/What the window shows now|before telling the user it worked/);
    const yes = await e.act({ action: 'replace_text', find: 'rice', replace: 'potato', whole_word: true });
    expect(yes.status, yes.output).toBe('succeeded'); expect(yes.output).toMatch(/"whole_word" was read as every place/);
    expect(e.now()).toBe('Monday: potato with beans\nTuesday: potato soup\nThursday: fried potato, no price given\n');
  });
  it('is saved over the file that is open in the window', async () => {
    fs.writeFileSync(file('a.txt'), 'one\n'); const e = editor(); await e.open();
    const r = await e.act({ action: 'open_file', name: file('a.txt') }, { action: 'append_text', text: 'two' }, { action: 'save_as', text: file('a.txt') });
    expect(r.output).toMatch(/note: step 1 \(open_file\): "name" was read as "text"/);
    expect(fs.readFileSync(file('a.txt'), 'utf8')).toBe('one\ntwo\n');
  });
  it.each([['Overwrite payments.txt.', true], ['Replace the old payments.txt with a new one that says hi.', true], ['Write a new list and save it as payments.txt. Overwrite the old file.', true], ['Ersetze payments.txt.', true], ['Speichere es als payments.txt und überschreibe die alte Datei.', true],
    ['Add a line to payments.txt.', false], ['In payments.txt replace rent with lease.', false], ['Replace every word "rent" with "lease" in payments.txt and save the file.', false], ['Save it as payments.txt. Do not replace the old file.', false], ['Overwrite notes.txt.', false], ['Ersetze in payments.txt das Wort Miete durch Pacht.', false], ['', false],
  ])('%s', (ask, may) => { expect(asksToReplaceFile(ask, 'C:\\x\\payments.txt')).toBe(may); });
});

describe('text of the open document is changed by what is meant', () => {
  it('one number, wherever the cursor stands, and then saved', async () => {
    fs.writeFileSync(file('contacts.txt'), 'Mia 0170 1111\nJonas 0170 2222\n'); const e = editor(); await e.open();
    const r = await e.act({ action: 'open_file', text: file('contacts.txt') }, { action: 'replace_text', old: '0170 2222', new: '0151 9876' }, { action: 'hotkey', keys: ['ctrl', 's'] });
    expect(r.output).toMatch(/replace "0170 2222" by "0151 9876" \(replaced: line 2 is now "Jonas 0151 9876"/);
    expect(fs.readFileSync(file('contacts.txt'), 'utf8')).toBe('Mia 0170 1111\nJonas 0151 9876\n');
  });
  it('a line of text is no field to type into', async () => {
    fs.writeFileSync(file('contacts.txt'), 'Mia 0170 1111\nJonas 0170 2222\n'); const e = editor(); await e.open(); await e.act({ action: 'open_file', text: file('contacts.txt') });
    const r = await e.act({ action: 'type', name: 'Jonas 0170 2222', text: '0151 9876' });
    expect(r.output).toMatch(/is not a field, it is text.*nothing was typed.*replace_text/s); expect(e.now()).toBe('Mia 0170 1111\nJonas 0170 2222\n');
    expect((await e.act({ action: 'type', name: 'text area', text: 'x' })).status).toBe('succeeded'); // the document itself
  });
  it('typing that arrives without its line breaks is a failure', async () => {
    const e = editor({ lose: true }); await e.open(); const r = await e.act({ action: 'type', text: 'beans\nTuesday' });
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/not this text as it is \(a line break/);
    expect(typedResult('beans\nTuesday', 'x', 'beansTuesdayx')).toEqual({ state: 'changed' });
    expect(typedResult('a\nb', 'x\n', 'a\r\n  b\r\nx\n')?.state).toBe('arrived'); // an editor may indent
    expect(typedResult('new', 'old', 'newold')).toEqual({ state: 'arrived', where: 'BEFORE the text that was there' });
  });
});

describe('what is done is not done again (plan-2.txt, 23 Dec 2026)', () => {
  it('says first what was done, and leaves it out when the call comes again', async () => {
    const e = editor(); await e.open();
    const first = await e.act({ action: 'type', text: 'Plan for March' }, { action: 'click', name: 'Broken' });
    expect(first.output).toMatch(/^PARTLY DONE: 1 of 2 steps\nAlready done:\n1\. type "Plan for March"[^\n]*\nFailed:\n2\. click "Broken"/);
    const again = await e.act({ action: 'type', text: 'Plan for March' }, { action: 'save_as', text: file('plan-2.txt') });
    expect(fs.readFileSync(file('plan-2.txt'), 'utf8')).toBe('Plan for March');
  });
  it('the same text directly behind itself is caught after other calls too; twice in one call is meant', async () => {
    const e = editor(); await e.open(); await e.act({ action: 'type', text: 'Plan' }); await e.act({ action: 'scroll', direction: 'down' }); await e.act({ action: 'type', text: 'Plan' });
    expect(e.now()).toBe('Plan'); await e.act({ action: 'type', text: 'ha' }, { action: 'type', text: 'ha' }); expect(e.now()).toBe('Planhaha');
  });
  it('an added line is added once', async () => {
    const e = editor(); await e.open(); await e.act({ action: 'append_text', text: 'x1' }, { action: 'click', name: 'Broken' }); await e.act({ action: 'append_text', text: 'x1' });
    expect(e.now()).toBe('x1');
  });
});

describe('a step written in another way, with one meaning', () => {
  it.each([
    [{ action: 'open_file', name: 'C:\\a\\b.txt' }, [{ action: 'open_file', text: 'C:\\a\\b.txt' }]],
    [{ action: 'save_as', filePath: 'C:\\a\\b.txt' }, [{ action: 'save_as', text: 'C:\\a\\b.txt' }]],
    [{ action: 'open_folder', folder: 'C:\\a' }, [{ action: 'open_folder', text: 'C:\\a' }]],
    [{ action: 'move_to', name: 'a.txt', destination: 'C:\\a' }, [{ action: 'move_to', name: 'a.txt', text: 'C:\\a' }]],
    [{ action: 'type', value: 'x y' }, [{ action: 'type', text: 'x y' }]],
    [{ action: 'type', key: 'Dentist on Thursday' }, [{ action: 'type', text: 'Dentist on Thursday' }]],
    [{ action: 'type', key: 'enter' }, [{ action: 'key', key: 'enter' }]],
    [{ action: 'type', look: 'the note about Jonas', text: 'x' }, [{ action: 'click', look: 'the note about Jonas' }, { action: 'type', text: 'x' }]],
    [{ action: 'rename', name: 'a', new_name: 'b' }, [{ action: 'rename', name: 'a', text: 'b' }]],
    [{ action: 'click', name: 'New', text: 'New' }, [{ action: 'click', name: 'New' }]],
    [{ action: 'click', text: 'Save' }, [{ action: 'click', name: 'Save' }]],
    [{ action: 'create_folder', name: 'pictures' }, [{ action: 'create_folder', text: 'pictures' }]],
  ])('is put right: %j', (raw, steps) => { const r = repairSteps([raw]); expect(r.steps).toEqual(steps); expect(stepFieldRefusal(r.steps)).toBeNull(); });
  it.each([[{ action: 'type', text: 'x', id: 1 }], [{ action: 'open_file', name: 'b.txt' }], [{ action: 'open_file', name: 'C:\\a.txt', path: 'C:\\b.txt' }], [{ action: 'click', name: 'New', text: 'Old' }], [{ action: 'click', x: 1, y: 2 }], [{ action: 'insert_text', after: 'a', before: 'b', text: 'x' }]])('stays refused when it is not clear: %j', (raw) => {
    expect(stepFieldRefusal(repairSteps([raw]).steps)).toBeTruthy();
  });
});
