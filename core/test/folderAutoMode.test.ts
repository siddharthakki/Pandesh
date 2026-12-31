/**
 * Build 262: Auto per folder (owner 2026-12-04: "auto mode and done, Pandesh can do anything in that folder") and the
 * read-only "Search this PC". Both are a person's choice, frozen per turn, and never reach outside their scope.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import {
  activeFolderAutoGrants, decidePermission, folderAutoRefusal, outsideReadablePc, permissionPromptState, setConversationPermissionMode,
  setFolderAuto, setReadPc,
} from '../domain/permissionModes';

let dir: string;
let ws: string;
let db: CoreDatabase;
let conversationId: string;
// The temp folder sits under the real AppData, so the tests use a stand-in home (users\home) beside the work folder.
const fakeHome = () => path.join(dir, 'users', 'home');

beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-folder-auto-')));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  ws = path.join(dir, 'work');
  fs.mkdirSync(ws);
  fs.mkdirSync(fakeHome(), { recursive: true });
  conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const submit = (text = `do it ${++n}`, policy: Record<string, unknown> = { profile: 'p' }) => submitRequest(db, {
  clientId: 'desktop', currentMessage: text, requestedMode: 'saath_kar', conversationId, workspaceRoot: ws,
  requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: policy, capability: { hasWorkspace: true, gitCapable: false },
  correlationId: `c-${Math.random()}`,
}).attempt.id;
const autoOn = () => setFolderAuto(db, { folder: ws, on: true, actor: 'desktop', hostVerified: true, home: fakeHome() });
const decide = (attemptId: string, toolName: string, args: Record<string, unknown>, workspaceRoot: string | null = ws) =>
  decidePermission(db, { attemptIds: [attemptId], toolName, arguments: args, mutating: true, workspaceRoot });

describe('Auto per folder', () => {
  it('is only a person\'s choice, and refuses drives, the home folder and system folders', () => {
    expect(() => setFolderAuto(db, { folder: ws, on: true, actor: 'model', hostVerified: false, home: fakeHome() })).toThrow();
    expect(folderAutoRefusal(path.parse(dir).root, fakeHome())).toMatch(/whole drive/);
    expect(folderAutoRefusal(fakeHome(), fakeHome())).toMatch(/whole user folder/);
    expect(folderAutoRefusal(process.env.SystemRoot || 'C:\\Windows')).toMatch(/Windows/);
    expect(activeFolderAutoGrants(db)).toHaveLength(0);
  });

  it('in an Ask chat, covers writing, moving and commands inside the folder, until turned off', () => {
    autoOn();
    const turn = submit();
    expect(decide(turn, 'authorize_mission', { digest: 'd', firstFile: 'notes/a.md' }).decision).toBe('auto_authorize');
    expect(decide(turn, 'move_file', { arguments: { from: path.join(ws, 'a.txt'), to: path.join(ws, 'b', 'a.txt') } }).decision).toBe('auto_authorize');
    expect(decide(turn, 'run_command', { command: 'python make_report.py' }).decision).toBe('auto_authorize');
    expect(decide(turn, 'run_command', { command: 'npm test' }).category).toBe('folder_auto');
    setFolderAuto(db, { folder: ws, on: false, actor: 'desktop' });
    expect(decide(submit(), 'run_command', { command: 'python make_report.py' }).decision).toBe('review');
  });

  it('still asks outside the folder, for installs/network/permanent deletes, and for tools it does not cover', () => {
    autoOn();
    const turn = submit();
    expect(decide(turn, 'move_file', { arguments: { from: path.join(ws, 'a.txt'), to: path.join(dir, 'escape.txt') } }).decision).toBe('review');
    expect(decide(turn, 'authorize_mission', { firstFile: '../escape.md' }).decision).toBe('review');
    expect(decide(turn, 'run_command', { command: 'npm install -g left-pad' }).decision).toBe('review');
    expect(decide(turn, 'run_command', { command: 'winget install Git.Git' }).decision).toBe('review');
    expect(decide(turn, 'run_command', { command: 'curl https://example.com' }).decision).toBe('review');
    expect(decide(turn, 'run_command', { command: 'del report.txt' }).decision).toBe('review');
    expect(decide(turn, 'gmail_send', { to: 'x' }).decision).toBe('review');
    expect(decide(turn, 'run_command', { command: 'dir' }, path.join(dir)).decision).toBe('review'); // runs outside the folder
  });

  it('Build 326: still asks for commands that discard or move work, or write outside the folder', () => {
    autoOn();
    const turn = submit();
    const outside = path.join(dir, 'elsewhere', 'out.txt');
    for (const command of [
      'git restore src/a.ts', 'git restore .', 'git checkout .', 'git checkout -- a.txt', 'git clean -fd', 'git reset --hard',
      'robocopy src dst /MIR', 'robocopy src dst /purge /e',
      'Move-Item a.txt b.txt', 'move a.txt sub\\a.txt', 'mv a.txt b.txt',
      'Remove-Item old.txt', 'rmdir /s old',
      `echo hi > ${outside}`, `echo hi >> "${outside}"`, `Set-Content -Path ${outside} -Value x`, `"x" | Out-File ${outside}`,
      `Copy-Item a.txt ${outside}`, `copy a.txt ${outside}`, `xcopy a.txt ${path.dirname(outside)}\\ /y`, `Copy-Item a.txt -Destination ${outside}`,
      'powershell -NoProfile -Command "Move-Item a.txt b.txt"', 'cmd /c move a.txt b.txt', 'python make.py && git restore .',
    ]) {
      expect(decide(turn, 'run_command', { command }).decision, command).toBe('review');
    }
  });

  it('Build 326: ordinary commands are still covered, including copies and writes inside the folder', () => {
    autoOn();
    const turn = submit();
    const inside = path.join(ws, 'sub', 'out.txt');
    for (const command of [
      'npm test', 'git status', 'git diff', 'git checkout main', 'git checkout -b feature', 'git commit -m "restore the thing"',
      'python make_report.py', 'echo hi > out.txt', `echo hi > ${inside}`, 'copy a.txt b.txt', `copy a.txt ${inside}`, `Copy-Item a.txt ${inside}`,
      `Set-Content -Path ${inside} -Value x`, 'dir', 'echo move the file', 'echo robocopy x /mir',
      // copying a file IN from elsewhere is a read of the other place
      `copy ${path.join(dir, 'elsewhere', 'in.txt')} .`,
    ]) {
      expect(decide(turn, 'run_command', { command }).decision, command).toBe('auto_authorize');
    }
  });

  it('covers making and changing Office and PDF files in the folder; elsewhere, from elsewhere, or with macros still asks', () => {
    autoOn(); const turn = submit(); fs.writeFileSync(path.join(ws, 'old.xlsx'), 'x'); fs.writeFileSync(path.join(dir, 'photo.png'), 'x');
    for (const [tool, args] of [['create_office_document', { output: 'budget.xlsx' }], ['create_office_document', { output: path.join(ws, 'letter.docx') }], ['export_document_pdf', { output: 'letter.pdf', source: 'letter.md' }], ['export_document_pdf', { source: 'letter.md' }],
      ['create_office_document', { output: 'old.xlsx', overwrite: true }], ['office_app_edit', { app: 'excel', source: 'old.xlsx', replace_source: true, operations: [{ op: 'set_cell', cell: 'B1', value: 'C:\\x' }] }]] as const) expect(decide(turn, tool, args), String(args.output)).toMatchObject({ decision: 'auto_authorize', category: 'folder_auto' });
    for (const [tool, args] of [['create_office_document', { output: '..\\out.xlsx' }], ['create_office_document', { sheets: [] }], ['create_office_document', { output: 'a.docx', blocks: [{ type: 'image', path: path.join(dir, 'photo.png') }] }], ['create_office_document', { output: 'a.docx', blocks: [{ type: 'image', path: 'https://a.example/b.png' }] }], ['create_office_document', { output: 'macro.xlsm' }], ['create_office_document', { output: 'new.xlsx', alwaysAsk: true }],
      ['export_document_pdf', { output: 'x.pdf', source: path.join(dir, 'private.docx') }], ['office_app_edit', { source: 'book.xlsm', output: 'new.xlsx' }], ['office_app_edit', { source: path.join(dir, 'other.xlsx'), output: 'new.xlsx' }]] as const) expect(decide(turn, tool, args).decision, JSON.stringify(args)).toBe('review');
    expect(decide(submit('look', { profile: 'p', workspaceAccess: 'read' }), 'create_office_document', { output: 'budget.xlsx' }).decision).not.toBe('auto_authorize');
  });

  it('never widens a running turn, survives a chat mode change, and loses to Plan Only and a read-only folder', () => {
    const before = submit();
    autoOn();
    expect(decide(before, 'run_command', { command: 'python x.py' }).decision).toBe('review');
    setConversationPermissionMode(db, conversationId, 'auto', 'desktop', true);
    setConversationPermissionMode(db, conversationId, 'ask', 'desktop', true);
    expect(activeFolderAutoGrants(db)).toHaveLength(1);
    const readOnly = submit('look', { profile: 'p', workspaceAccess: 'read' });
    expect(decide(readOnly, 'run_command', { command: 'python x.py' }).decision).toBe('deny');
    setConversationPermissionMode(db, conversationId, 'plan', 'desktop', true);
    expect(decide(submit(), 'run_command', { command: 'python x.py' }).decision).toBe('deny');
  });

  it('tells the model which folders are Auto', () => {
    autoOn();
    const state = permissionPromptState(db, [submit()]);
    expect(state.autoFolders).toEqual([ws]);
  });
});

describe('Search this PC', () => {
  it('lets a read-only search run anywhere except system, app-data and other people\'s folders, once turned on', () => {
    const search = (turn: string, roots: string[]) => decidePermission(db, { attemptIds: [turn], toolName: 'request_search_permission', arguments: { proposedRoots: roots }, mutating: false, workspaceRoot: null });
    expect(search(submit(), [ws]).decision).toBe('review');
    expect(() => setReadPc(db, { on: true, actor: 'model', hostVerified: false })).toThrow();
    setReadPc(db, { on: true, actor: 'desktop', hostVerified: true });
    const turn = submit();
    const home = os.homedir();
    const drive = path.parse(home).root;
    expect(search(turn, [drive]).category).toBe('read_pc');
    expect(search(turn, [process.env.SystemRoot || 'C:\\Windows']).decision).toBe('review');
    expect(outsideReadablePc([path.join(home, 'AppData')])).toMatch(/app-data/);
    setReadPc(db, { on: false, actor: 'desktop' });
    expect(search(submit(), [drive]).decision).toBe('review');
  });
});
