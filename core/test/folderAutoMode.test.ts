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
