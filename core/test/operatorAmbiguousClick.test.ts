import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ambiguousActionableRole, editorValue, nearestExactRole, operatorReopenRefusal, operatorShellBypassRefusal, reapLauncherStub, stepTarget, operatorBypassRefusal, operatorSaveAttempts, operatorSavePaths } from '../runtime/operatorCapability';

describe('a name that matches a control and its own label (Notepad File menu, 2026-12-13)', () => {
  it('picks the one actionable role from the driver message', () => {
    const msg = '2 elements match element "Save as" in window 69044; add `nth` or a more exact name: nth 0: [13] MenuItem "Save as"; nth 1: [14] Text "Save as"';
    expect(ambiguousActionableRole(msg)).toBe('menuitem');
  });
  it('does not guess when two controls match or the message is something else', () => {
    expect(ambiguousActionableRole('2 elements match element "OK" in window 1; nth 0: [3] Button "OK"; nth 1: [9] Button "OK"')).toBeNull();
    expect(ambiguousActionableRole('2 elements match element "x"; nth 0: [3] Text "x"; nth 1: [9] Text "x"')).toBeNull();
    expect(ambiguousActionableRole('element not found')).toBeNull();
  });
});

describe('write_file in place of an app save (2026-12-13)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opbypass-'));
  const target = path.join(dir, 'how-are-you.txt');
  const calls = [{ tool: 'operate_act', args: { steps: [{ action: 'type', text: 'How are you?' }, { action: 'type', text: target }, { action: 'key', keys: ['enter'] }] } }];
  const saved = [{ ...calls[0], result: { content: [{ type: 'text', text: `done: type "x"\nSaved on disk by the app: ${target}\nWhat the window shows now:\nSaved on disk by the app: D:\\other.txt` }] } }];
  it('counts a save only when it happened: a path that was typed is an attempt', () => {
    expect(operatorSaveAttempts(calls)).toEqual([target.replace(/\\/g, '/').toLowerCase()]);
    expect(operatorSavePaths(calls)).toEqual([]);
    expect(operatorSavePaths(saved)).toEqual([target.replace(/\\/g, '/').toLowerCase()]);
  });
  it('never says "was just saved" about a file no save wrote', () => {
    fs.writeFileSync(target, 'as before');
    const said = operatorBypassRefusal('write_file', target, null, calls);
    expect(said).toMatch(/no save in the app has written/);
    expect(said).not.toMatch(/just saved/);
    fs.rmSync(target);
  });
  it('refuses write_file to that path, saying the file is checked when it exists and not substituted when it does not', () => {
    expect(operatorBypassRefusal('write_file', target, null, calls)).toMatch(/does not produce|did not produce/);
    fs.writeFileSync(target, 'How are you?');
    expect(operatorBypassRefusal('write_file', target, null, saved)).toMatch(/just saved through the app's own Save dialog \(12 bytes\)/);
  });
  it('leaves other paths, other tools and turns without an operator step alone', () => {
    expect(operatorBypassRefusal('write_file', path.join(dir, 'other.txt'), null, calls)).toBeNull();
    expect(operatorBypassRefusal('read_file', target, null, calls)).toBeNull();
    expect(operatorBypassRefusal('write_file', target, null, [])).toBeNull();
  });
});

describe('reading the editor back after typing', () => {
  const tree = (v: string) => `- Window "Untitled - Notepad"\n    - [0] Document "Text editor" [${v}actions=[set_value,text,scroll]]\n        - [1] List [id=TabListView actions=[scroll]]`;
  it('returns the editor text, empty when no value, null when there is no editor', () => {
    expect(editorValue(tree('value="How are you?" '))).toBe('How are you?');
    expect(editorValue(tree(''))).toBe('');
    expect(editorValue('- Window "Save as"\n    - [5] ListItem "Text Document" [value="Text Document" actions=[select,set_value]]')).toBeNull();
    expect(editorValue('- Window "Calculator"\n  - [0] Button "One" [actions=[invoke]]')).toBeNull();
  });
});

describe('the control a step names (Save dialog, 2026-12-13)', () => {
  it('a File name step writes to the Edit box, however the model spelled it', () => {
    for (const name of ['File name', 'File name:', 'File name: (Edit "File name:")', 'Edit "File name:" value="How are you.txt"', 'Edit "File name:"']) {
      expect(stepTarget({ action: 'type', name, text: 'x' })).toEqual({ name: 'File name', role: 'edit' });
    }
  });
  it('splits a pasted row into role and name, and leaves plain names alone', () => {
    expect(stepTarget({ action: 'click', name: 'MenuItem "Save as"' })).toEqual({ name: 'Save as', role: 'menuitem' });
    expect(stepTarget({ action: 'click', name: '[13] Button "Save"' })).toEqual({ name: 'Save', role: 'button' });
    expect(stepTarget({ action: 'click', name: 'Add New Tab' })).toEqual({ name: 'Add New Tab' });
    expect(stepTarget({ action: 'click', name: 'Save As...' })).toEqual({ name: 'Save As' });
    expect(stepTarget({ action: 'click', name: 'File', role: 'menuitem' })).toEqual({ name: 'File', role: 'menuitem' });
    expect(stepTarget({ action: 'type', text: 'x' })).toEqual({});
  });
});

describe('write_file before any app save, when the user asked for the file from the app (run 2026-12-13)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opbypass2-'));
  const target = path.join(dir, 'how-are-you.txt');
  const opened = [{ tool: 'operate_open_app', args: { app: 'notepad' }, status: 'completed' }];
  it('refuses write_file to a file the request names once an app was opened for the work, and points at save_as', () => {
    expect(operatorBypassRefusal('write_file', target, null, opened, 'Open Notepad, type hi, save it as how-are-you.txt')).toMatch(/save_as/);
  });
  it('allows it when no app was opened, or the request does not name that file', () => {
    expect(operatorBypassRefusal('write_file', target, null, [], 'save how-are-you.txt')).toBeNull();
    expect(operatorBypassRefusal('write_file', path.join(dir, 'notes.md'), null, opened, 'Open Notepad and save how-are-you.txt')).toBeNull();
  });
});

describe('a stray failed producing call, then the app saved the requested file (run 2026-12-13)', () => {
  const r = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });
  it('is a recovery, not NOT DONE', async () => {
    const { evaluateTurnOutcome } = await import('../runtime/turnOutcome');
    const out = evaluateTurnOutcome([
      { tool: 'create_office_document', status: 'completed', result: r('NOT DONE: output is outside the workspace', true) },
      { tool: 'operate_act', status: 'completed', result: r('done: save as D:\\t\\how-are-you.txt — saved through the app\'s Save as dialog; on disk: 12 bytes, content "How are you?"\nFile check: D:\\t\\how-are-you.txt exists, 12 bytes, content "How are you?"') },
    ]);
    expect(out.verdict).toBe('verified');
    expect(out.reason).toMatch(/operate_act completed the work/);
  });
  it('a click that saved nothing does not recover it', async () => {
    const { evaluateTurnOutcome } = await import('../runtime/turnOutcome');
    const out = evaluateTurnOutcome([
      { tool: 'create_office_document', status: 'completed', result: r('NOT DONE: output is outside the workspace', true) },
      { tool: 'operate_act', status: 'completed', result: r('done: click "File"') },
    ]);
    expect(out.verdict).not.toBe('verified');
  });
});


describe('writing the requested file with a shell command instead of the app (run 2026-12-13)', () => {
  const opened = [{ tool: 'operate_open_app', status: 'completed' }];
  const req = "In Notepad write 'Guten Morgen' and save it as gruss.txt in D:\\x";
  it('refuses a command that writes the named file once an app was opened for the work', () => {
    expect(operatorShellBypassRefusal("powershell -Command \"Set-Content -Path 'D:\\x\\gruss.txt' -Value 'Guten Morgen'\"", opened, req)).toMatch(/save_as/);
    expect(operatorShellBypassRefusal('cmd /c echo hi > D:\\x\\gruss.txt', opened, req)).toMatch(/gruss\.txt/);
  });
  it('allows reading it, other files, and turns without an opened app', () => {
    expect(operatorShellBypassRefusal("powershell -Command \"Get-Content 'D:\\x\\gruss.txt'\"", opened, req)).toBeNull();
    expect(operatorShellBypassRefusal("powershell -Command \"Set-Content -Path 'D:\\x\\other.txt' -Value 1\"", opened, req)).toBeNull();
    expect(operatorShellBypassRefusal("powershell -Command \"Set-Content -Path 'D:\\x\\gruss.txt' -Value 1\"", [], req)).toBeNull();
  });
});

describe('"I opened the file" after the app really reopened it (run 2026-12-13)', () => {
  it('is supported by operate_open_file and still unsupported with no opening at all', async () => {
    const { unsupportedActionClaim } = await import('../runtime/actionClaims');
    expect(unsupportedActionClaim('I opened gruss.txt in Notepad again and it shows the text.', ['operate_open_app', 'operate_act', 'operate_open_file'])).toBeNull();
    expect(unsupportedActionClaim('I opened gruss.txt in Notepad again and it shows the text.', ['operate_open_app', 'operate_act'])).not.toBeNull();
  });
  it('an app Pandesh launched backs "I opened Paint", never "I opened <file>" (round 2, 2026-12-13)', async () => {
    const { unsupportedActionClaim } = await import('../runtime/actionClaims');
    expect(unsupportedActionClaim('I opened Paint and saved house.png in your folder.', ['operate_open_app', 'operate_send'])).toBeNull();
    expect(unsupportedActionClaim('I opened the file report.pdf for you.', ['operate_open_app'])).not.toBeNull();
  });
});

describe('"I saved the file" after the app saved it (run 2026-12-13)', () => {
  it('is supported by operate_save_file', async () => {
    const { unsupportedActionClaim } = await import('../runtime/actionClaims');
    expect(unsupportedActionClaim('I saved gruss.txt in the run20 folder.', ['operate_open_app', 'operate_act', 'operate_save_file'])).toBeNull();
    expect(unsupportedActionClaim('I saved gruss.txt in the run20 folder.', ['operate_open_app', 'operate_act'])).not.toBeNull();
  });
});

describe('"opened Notepad and a new tab" after the operator did it (run 2026-12-13)', () => {
  it('is backed by the operator calls, and still unbacked with no tool at all', async () => {
    const { unsupportedActionClaim } = await import('../runtime/actionClaims');
    expect(unsupportedActionClaim('I opened Notepad and opened a new tab.', ['operate_open_app', 'operate_act'])).toBeNull();
    expect(unsupportedActionClaim('I opened a new tab.', [])).not.toBeNull();
  });
});

describe('a save_as step names its file for the ledger (pass 1, 2026-12-13)', () => {
  it('is one of the turn\'s save paths', () => {
    expect(operatorSaveAttempts([{ tool: 'operate_act', args: { steps: [{ action: 'save_as', text: 'D:\\t\\how-are-you-p1.txt' }] } }])).toEqual(['d:/t/how-are-you-p1.txt']);
  });
});

describe('the launcher stub a launch leaves behind (2026-12-13)', () => {
  it('ends only the same program, with no window, by its pid', async () => {
    const killed: number[] = [];
    const kill = (p: number) => { killed.push(p); };
    expect(await reapLauncherStub(10, 'Notepad.exe', async () => true, { image: () => 'Notepad.exe', kill })).toBe(true);
    expect(await reapLauncherStub(11, 'Notepad.exe', async () => false, { image: () => 'Notepad.exe', kill })).toBe(false);
    expect(await reapLauncherStub(12, 'Notepad.exe', async () => true, { image: () => 'explorer.exe', kill })).toBe(false);
    expect(await reapLauncherStub(13, 'Notepad.exe', async () => true, { image: () => null, kill })).toBe(false);
    expect(killed).toEqual([10]);
  });
});

describe('a Notepad task is not offered the Chrome tools (pass B, 2026-12-13)', () => {
  it('puts operate_browser_* in the browser group and leaves the desktop operator in pc', async () => {
    const { groupOfTool, groupsForText } = await import('../runtime/chatToolSelection');
    const op = { capabilityId: 'operator' };
    expect(groupOfTool('operate_browser_search', op)).toBe('browser');
    expect(groupOfTool('operate_browser_open', op)).toBe('browser');
    expect(groupOfTool('operate_act', op)).toBe('pc');
    const groups = groupsForText("Open Notepad. If a document is already open, leave it alone and create a new tab. Type 'How are you?', save the new tab as a new text file in D:\\x named how-are-you.txt, and reopen it to check the text.");
    expect(groups.has('browser')).toBe(false);
  });
});

describe('a named step with the wrong role (pass D, 2026-12-13)', () => {
  it('the pasted row\'s role wins over the model\'s guess', () => {
    expect(stepTarget({ action: 'set_value', name: 'Document "Text editor"', role: 'text', text: 'x' })).toEqual({ name: 'Text editor', role: 'document' });
  });
  it('retries with the one nearest element of exactly that name', () => {
    const msg = 'no text "Text editor" in window 465800; nearest: [0] Document "Text editor"; [25] Text "Plain text"; [3] Text "Untitled"';
    expect(nearestExactRole(msg)).toBe('document');
    expect(nearestExactRole('no button "Save" in window 1; nearest: [3] Button "Save as"; [4] Text "Save"; [5] MenuItem "Save"')).toBeNull();
    expect(nearestExactRole('element not found')).toBeNull();
  });
});

describe('the bridge selecting the operator for a desktop app does not bring the Chrome tools (pass G, 2026-12-13)', () => {
  it('offers operate_act for Notepad but not operate_browser_*; a browser request gets them', async () => {
    const { selectChatTools } = await import('../runtime/chatToolSelection');
    const names = ['operate_open_app', 'operate_act', 'operate_read', 'operate_browser_open', 'operate_browser_send', 'operate_browser_search', 'read_file'];
    const caps = new Map(names.filter((n) => n.startsWith('operate_')).map((n) => [n, { capabilityId: 'operator' }]));
    const notepad = selectChatTools(names, { requestText: "Open Notepad, type 'How are you?', save it as a new text file and reopen it.", capabilities: caps }).offered;
    expect(notepad.has('operate_act')).toBe(true);
    expect([...notepad].some((n) => n.startsWith('operate_browser_'))).toBe(false);
    const web = selectChatTools(names, { requestText: 'Open the website example.com in my Chrome browser and click Sign up.', capabilities: caps }).offered;
    expect(web.has('operate_browser_open')).toBe(true);
  });
});

describe('reopening a file the app saved (pass K, 2026-12-13)', () => {
  it('sends open_local_file of that file to the app\'s open_file; other files are left alone', () => {
    const calls = [{ tool: 'operate_act', status: 'completed', args: { steps: [{ action: 'save_as', text: 'D:\\t\\how-are-you-k.txt' }] }, result: { content: [{ type: 'text', text: 'done: save as\nSaved on disk by the app: D:\\t\\how-are-you-k.txt' }] } }];
    expect(operatorReopenRefusal('D:\\t\\how-are-you-k.txt', null, calls)).toMatch(/open_file/);
    expect(operatorReopenRefusal('D:\\t\\other.txt', null, calls)).toBeNull();
    expect(operatorReopenRefusal('D:\\t\\how-are-you-k.txt', null, [])).toBeNull();
  });
});

import { forbiddenStepReason, keySequence, stepsOf } from '../runtime/operatorCapability';
import { deliverableLedger, requestedFileText } from '../runtime/deliverableLedger';

describe('a key list written as a string (Notepad pass Y, 2026-12-13: each press typed "8")', () => {
  it('a JSON list of shortcuts in "key" is a sequence of key steps', () => {
    const steps = stepsOf([{ action: 'key', key: '["^a", "backspace"]' }, { action: 'key', key: '["^s"]' }]);
    expect(steps.map((s) => [s.action, s.keys ?? s.key])).toEqual([['hotkey', ['ctrl', 'a']], ['key', 'backspace'], ['hotkey', ['ctrl', 's']]]);
    expect(steps.every((s) => forbiddenStepReason(s) === null)).toBe(true);
  });
  it('modifiers then one key stay one chord; "ctrl+shift+s" is a chord too', () => {
    expect(keySequence(['ctrl', 's'])).toEqual([['ctrl', 's']]);
    expect(keySequence(['Ctrl+Shift+S'])).toEqual([['ctrl', 'shift', 's']]);
    expect(keySequence(['tab', 'tab', 'enter'])).toEqual([['tab'], ['tab'], ['enter']]);
  });
  it('an unknown key name is refused, never sent', () => {
    expect(forbiddenStepReason({ action: 'key', key: '[weird' })).toMatch(/not a key name/);
    // The next letter of a menu shortcut lands in the text when the menu is not open yet.
    for (const steps of [[{ action: 'key', key: 'alt+f' }], [{ action: 'hotkey', keys: ['alt', 'f'] }], [{ action: 'key', key: '%f' }]]) expect(stepsOf(steps).map(forbiddenStepReason).find(Boolean), JSON.stringify(steps)).toMatch(/save_as/);
    for (const step of [{ action: 'hotkey', keys: ['ctrl', 'a'] }, { action: 'key', key: 'a' }, { action: 'key', key: 'enter' }]) expect(stepsOf([step]).map(forbiddenStepReason).find(Boolean) ?? null, JSON.stringify(step)).toBeNull();
    expect(forbiddenStepReason({ action: 'key', key: 'How are you?' })).toMatch(/not a key name/);
    expect(forbiddenStepReason({ action: 'key', key: 'enter' })).toBeNull();
    expect(forbiddenStepReason({ action: 'hotkey', keys: ['ctrl', 's'] })).toBeNull();
  });
});

describe('the requested text of a named file (Notepad pass Y, 2026-12-13)', () => {
  const prompt = "Open Notepad. If a document is already open, leave it alone and create a new tab. Type 'How are you?', save the new tab as a new text file in D:\\x\\passY named how-are-you-y.txt, and reopen it to check the text.";
  it('reads the one quoted text after the typing verb', () => {
    expect(requestedFileText(prompt)).toEqual({ file: 'D:/x/passY/how-are-you-y.txt', text: 'How are you?' });
    expect(requestedFileText('Write a summary and save it as notes.txt')).toBeNull();
    expect(requestedFileText('Type "a" and "b" into notes.txt and save it as notes.txt')).toBeNull();
  });
  it('a file that holds anything else is missing its content', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgertext-'));
    const file = path.join(ws, 'hi.txt');
    const req = "Type 'How are you?' and save it as hi.txt.";
    fs.writeFileSync(file, 'How are you?8How are you?8');
    const bad = deliverableLedger({ requestText: req, workspace: ws, writtenFiles: [file], turnStartMs: Date.now() - 1000 });
    expect(bad.missing.join(' ')).toMatch(/holds exactly "How are you\?"/);
    fs.writeFileSync(file, '\uFEFFHow are you?\r\n');
    const good = deliverableLedger({ requestText: req, workspace: ws, writtenFiles: [file], turnStartMs: Date.now() - 1000 });
    expect(good.missing).toEqual([]);
    fs.rmSync(ws, { recursive: true, force: true });
  });
});

import { recordLaunchedProcess } from '../runtime/operatorCapability';

describe('test runs record the processes the operator launched (2026-12-13)', () => {
  it('records a process that started with this launch, never one that was already running, and nothing without a ledger', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'launchledger-'));
    const ledger = path.join(dir, 'app-launches.jsonl');
    const t0 = Date.now();
    expect(recordLaunchedProcess({ pid: 11, exe: 'Notepad.exe', launchStartedMs: t0, role: 'app' }, { ledger, startMs: () => t0 + 300 })).toBe(true);
    expect(recordLaunchedProcess({ pid: 12, exe: 'Notepad.exe', launchStartedMs: t0, role: 'app' }, { ledger, startMs: () => t0 - 60_000 })).toBe(false);
    expect(recordLaunchedProcess({ pid: 13, exe: 'Notepad.exe', launchStartedMs: t0, role: 'app' }, { ledger, startMs: () => null })).toBe(false);
    expect(recordLaunchedProcess({ pid: 14, exe: 'Notepad.exe', launchStartedMs: t0, role: 'app' }, { ledger: '', startMs: () => t0 })).toBe(false);
    const rows = fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(rows.map((r) => r.pid)).toEqual([11]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

import { collapseSaveShortcuts } from '../runtime/operatorCapability';
describe('a save shortcut followed by a path is one save (final Notepad run 2026-12-13: the path went into the document)', () => {
  it('collapses F12 / ctrl+s / a Save click, the path and Enter into save_as', () => {
    const steps = stepsOf([{ action: 'key', keys: ['{F12}'] }, { action: 'type', text: 'D:\\x\\a.txt' }, { action: 'key', key: 'enter' }]);
    expect(collapseSaveShortcuts(steps)).toEqual([{ action: 'save_as', text: 'D:\\x\\a.txt' }]);
    expect(collapseSaveShortcuts(stepsOf([{ action: 'key', keys: '^s' }, { action: 'type', text: 'D:\\x\\a.txt' }]))).toEqual([{ action: 'save_as', text: 'D:\\x\\a.txt' }]);
    expect(collapseSaveShortcuts(stepsOf([{ action: 'type', text: 'hello' }, { action: 'key', key: 'enter' }]))).toHaveLength(2);
  });
  it('reads {ctrl}{s} and a JSON list inside a list as one chord', () => {
    expect(keySequence(['{ctrl}{s}'])).toEqual([['ctrl', 's']]);
    expect(keySequence(['["ctrl","s"]'])).toEqual([['ctrl', 's']]);
  });
});

// Until 2026-12-23 these clicks were sent as they came (live test 2026-12-13); in Notepad++ they then saved in two of five runs.
describe('a click on Save as with the path behind it', () => {
  it('is the one step that saves and checks', () => {
    const steps = stepsOf([{ action: 'click', name: 'File' }, { action: 'click', name: 'Save as' }, { action: 'type', text: 'D:\\x\\a.txt' }, { action: 'key', key: 'enter' }]);
    expect(collapseSaveShortcuts(steps)).toEqual([{ action: 'save_as', text: 'D:\\x\\a.txt' }]);
  });
});

import { evaluateTurnOutcome } from '../runtime/turnOutcome';
describe('a failed save attempt is recovered by a later save in the same app (final Notepad run 2026-12-13)', () => {
  const saved = { content: [{ type: 'text', text: 'done: save as D:\\x\\a.txt — saved through the app\'s Save as dialog; on disk: 12 bytes' }] };
  it('recovers a failed operate_send save attempt, not a failed send', () => {
    const calls = [
      { tool: 'operate_send', status: 'failed', args: { app: 'notepad', steps: [{ action: 'key', keys: '^n' }, { action: 'click', name: 'Save as...' }] }, result: { content: [{ type: 'text', text: 'NOT DONE: FAILED: press ctrl+n' }], isError: true } },
      { tool: 'operate_act', status: 'completed', args: { app: 'notepad', steps: [{ action: 'save_as', text: 'D:\\x\\a.txt' }] }, result: saved },
    ];
    expect(evaluateTurnOutcome(calls).verdict).toBe('verified');
    const send = [{ ...calls[0], args: { app: 'notepad', steps: [{ action: 'click', name: 'Send' }] } }, calls[1]];
    expect(evaluateTurnOutcome(send).verdict).not.toBe('verified');
    const otherApp = [calls[0], { ...calls[1], args: { app: 'paint', steps: [{ action: 'save_as', text: 'D:\\x\\a.png' }] } }];
    expect(evaluateTurnOutcome(otherApp).verdict).not.toBe('verified');
  });
});

describe('save_as written as folder + name, or twice (final Notepad run 2026-12-13)', () => {
  it('joins folder and name, and drops the repeat', () => {
    const steps = stepsOf([{ action: 'save_as', name: 'a.txt', text: 'D:\\x\\n5' }, { action: 'save_as', name: 'a.txt', text: 'D:\\x\\n5\\a.txt' }]);
    expect(collapseSaveShortcuts(steps)).toEqual([{ action: 'save_as', text: path.join('D:\\x\\n5', 'a.txt') }]);
  });
});

describe('Blender and ComfyUI workflow files back their claims (clean replay f12-s9)', () => {
  it('an export by blender_run supports "exported/saved", nothing else does', async () => {
    const { unsupportedActionClaim } = await import('../runtime/actionClaims');
    const reply = "I've exported the chest as chest.glb and verified that the geometry and the materials were preserved when reopening the exported file.";
    expect(unsupportedActionClaim(reply, ['list_directory', 'blender_run'])).toBeNull();
    expect(unsupportedActionClaim('I saved the workflow as comfy-s12/biryani-workflow.json.', ['comfyui_save_workflow'])).toBeNull();
    expect(unsupportedActionClaim(reply, ['list_directory'])).not.toBeNull();
  });
});

describe('saving by the menus, and a line break that came as two characters (2026-12-23)', () => {
  const P = 'C:\\Users\\x\\project\\dentist.txt';
  const fold = (steps: unknown[]) => collapseSaveShortcuts(stepsOf(steps));
  it.each([
    ['as operate_read shows the names', [{ action: 'click', target: '[37] MenuItem \\"File\\" [actions=[invoke,expand]]' }, { action: 'click', target: '[38] MenuItem \\"Save As...\\" [actions=[invoke]]' }, { action: 'type', text: P }, { action: 'click', target: 'Button "Save"' }]],
    ['with the shortcut beside the name', [{ action: 'click', target: 'MenuItem "File"' }, { action: 'click', target: 'MenuItem "Save As...\tCtrl+Alt+S"' }, { action: 'type', text: P }, { action: 'key', key: 'enter' }]],
    ['in German', [{ action: 'click', name: 'Datei' }, { action: 'click', name: 'Speichern unter...' }, { action: 'click', name: 'Dateiname:' }, { action: 'type', text: P }, { action: 'click', name: 'Speichern' }]],
  ])('File, Save As, the path, Save is one save_as: %s', (_n, steps) => { expect(fold([{ action: 'type', text: 'Hello' }, ...steps])).toEqual([{ action: 'type', text: 'Hello' }, { action: 'save_as', text: P }]); });
  // 2026-12-23: with nothing changed "Save" is grey and not listed; the model was told of three other items and never that nothing had changed.
  it('File, Save is the save shortcut, which says when nothing was waiting', () => {
    const s = { action: 'hotkey', keys: ['ctrl', 's'] };
    expect(fold([{ action: 'click', name: 'File', role: 'menuitem' }, { action: 'click', name: 'Save', role: 'menuitem' }])).toEqual([s]);
    expect(fold([{ action: 'click', name: 'Datei' }, { action: 'click', name: 'Speichern' }])).toEqual([s]);
    expect(fold([{ action: 'click', name: 'Save', role: 'button' }])).toEqual([{ action: 'click', name: 'Save', role: 'button' }]);
  });
  it('without a path nothing is clicked, and the step that saves is named', () => {
    const [step] = fold([{ action: 'click', target: 'MenuItem "Save As..."' }]);
    expect(forbiddenStepReason(step)).toMatch(/nothing was clicked[\s\S]*save_as/);
    expect(forbiddenStepReason(fold([{ action: 'click', name: 'Save' }])[0])).toBeNull();
  });
  it('the line break is a line break; a path and a text with real ones stay', () => {
    expect(stepsOf([{ action: 'type', text: 'Dentist at 10:30\\nBring the card' }])[0].text).toBe('Dentist at 10:30\nBring the card');
    for (const text of ['C:\\new\\notes', 'a\\nb\nc', 'one line']) expect(stepsOf([{ action: 'type', text }])[0].text).toBe(text);
  });
});
