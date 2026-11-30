/**
 * read_user_folders: the owner's opt-in Auto grant for read-only access to their own Documents, Downloads and Desktop.
 * The grant covers nothing else; every refusal below must stay a card (decision 'review').
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { createStandingAuthorization, decidePermission, revokeStandingAuthorization, rootsOutsideUserFolders, setConversationPermissionMode, AUTHORIZATION_CATEGORIES } from '../domain/permissionModes';

let dir: string;
let home: string;
let db: CoreDatabase;
let conversationId: string;
let savedProfile: string | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-ruf-'));
  home = path.join(dir, 'Users', 'me');
  for (const d of ['Documents/sub', 'Downloads', 'Desktop', 'AppData/Roaming/Pandesh', 'Pictures']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Users', 'other', 'Documents'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'outside'), { recursive: true });
  savedProfile = process.env.USERPROFILE;
  process.env.USERPROFILE = home;
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
});
afterEach(() => {
  if (savedProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedProfile;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function submitTurn(): string {
  return submitRequest(db, {
    clientId: 'desktop', currentMessage: 'find my invoices', requestedMode: 'saath_kar', conversationId, requestedProvider: 'ollama', selectedModel: 'm',
    toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: `c-${Math.random()}`,
  }).attempt.id;
}
function turn(categories: string[] | null, minutes = 60): string {
  setConversationPermissionMode(db, conversationId, 'auto', 'desktop');
  if (categories) createStandingAuthorization(db, { conversationId, categories, workspaceRoot: null, expiresInMinutes: minutes, actor: 'desktop' });
  return submitTurn();
}
const ask = (attemptId: string, roots: string[], nowMs?: number) =>
  decidePermission(db, { attemptIds: [attemptId], toolName: 'request_search_permission', arguments: { proposedRoots: roots }, mutating: false, ...(nowMs ? { nowMs } : {}) });
const docs = () => path.join(home, 'Documents');

describe('read_user_folders', () => {
  it('is a named category the owner can grant', () => {
    expect(Object.keys(AUTHORIZATION_CATEGORIES)).toContain('read_user_folders');
  });

  it('covers the owner own Documents, Downloads and Desktop (and folders inside them) once granted', () => {
    const t = turn(['read_user_folders']);
    for (const root of [docs(), path.join(docs(), 'sub'), path.join(home, 'Downloads'), path.join(home, 'Desktop')]) {
      expect(ask(t, [root]), root).toMatchObject({ decision: 'auto_authorize', category: 'read_user_folders' });
    }
    expect(ask(t, [docs(), path.join(home, 'Downloads'), path.join(home, 'Desktop')]).decision).toBe('auto_authorize');
  });

  it('changes nothing by default: no grant, or a grant of something else, still asks', () => {
    expect(ask(turn(null), [docs()]).decision).toBe('review');
    expect(ask(turn(['web_research_public']), [docs()]).decision).toBe('review');
  });

  it('never covers anything outside those three folders', () => {
    const t = turn(['read_user_folders']);
    const refused: string[][] = [
      [home], [path.join(home, 'AppData')], [path.join(home, 'AppData', 'Roaming', 'Pandesh')], [path.join(home, 'Pictures')],
      [path.join(dir, 'Users', 'other', 'Documents')], [path.join(dir, 'outside')], [path.parse(dir).root],
      [path.join(docs(), 'does-not-exist')], ['Documents'], [], [docs(), path.join(dir, 'outside')],
    ];
    for (const roots of refused) expect(ask(t, roots).decision, JSON.stringify(roots)).toBe('review');
    expect(ask(t, [path.join(home, 'Pictures')]).reason).toMatch(/only your own Documents, Downloads and Desktop/);
  });

  it('is not an authorization to write: writes and file changes still always ask', () => {
    const t = turn(['read_user_folders']);
    for (const toolName of ['write_file', 'propose_file_change', 'delegate_to_opencode', 'authorize_mission']) {
      expect(decidePermission(db, { attemptIds: [t], toolName, arguments: { filePath: path.join(docs(), 'x.txt') }, mutating: true }).decision, toolName).toBe('review');
    }
    expect(decidePermission(db, { attemptIds: [t], toolName: 'run_checks', arguments: { command: 'del x.txt' }, mutating: true }).decision).toBe('review');
  });

  it('does not follow a junction or symbolic link out of those folders', () => {
    const t = turn(['read_user_folders']);
    const link = path.join(docs(), 'escape');
    try { fs.symlinkSync(path.join(dir, 'outside'), link, 'junction'); } catch { return; }
    expect(ask(t, [link]).decision).toBe('review');
    expect(rootsOutsideUserFolders([link], home)).toMatch(/only your own/);
  });

  it('stops at expiry and when revoked', () => {
    const t = turn(['read_user_folders'], 30);
    expect(ask(t, [docs()]).decision).toBe('auto_authorize');
    const expired = ask(t, [docs()], Date.now() + 31 * 60_000);
    expect(expired.decision).toBe('review');
    expect(expired.reason).toMatch(/expired/);
    const auth = db.get<{ id: string }>('SELECT id FROM standing_authorizations WHERE conversationId = ?', [conversationId])!;
    revokeStandingAuthorization(db, auth.id, 'desktop');
    const revoked = ask(t, [docs()]);
    expect(revoked.decision).toBe('review');
    expect(revoked.reason).toMatch(/revoked/);
  });

  it('is limited to 24 hours', () => {
    setConversationPermissionMode(db, conversationId, 'auto', 'desktop');
    expect(() => createStandingAuthorization(db, { conversationId, categories: ['read_user_folders'], workspaceRoot: null, expiresInMinutes: 25 * 60, actor: 'desktop' })).toThrow();
  });

  it('does not apply in Ask mode', () => {
    turn(['read_user_folders']);
    setConversationPermissionMode(db, conversationId, 'ask', 'desktop');
    expect(ask(submitTurn(), [docs()]).decision).toBe('review');
  });
});

describe('household_scan_obligations under read_user_folders', () => {
  const scan = (attemptId: string, args: Record<string, unknown>) =>
    decidePermission(db, { attemptIds: [attemptId], toolName: 'household_scan_obligations', arguments: args, mutating: true });
  it('is covered for the owner own folders only, never for mail, other folders or without the grant', () => {
    const t = turn(['read_user_folders']);
    expect(scan(t, { folders: [path.join(home, 'Downloads')] })).toMatchObject({ decision: 'auto_authorize', category: 'read_user_folders' });
    expect(scan(t, { folders: [path.join(home, 'Downloads')], sources: ['gmail'] }).decision).toBe('review');
    expect(scan(t, { sources: ['gmail'] }).decision).toBe('review');
    expect(scan(t, { folders: [path.join(dir, 'outside')] }).decision).toBe('review');
    expect(scan(t, { folders: ['Downloads'] }).decision).toBe('review');
    expect(scan(t, {}).decision).toBe('review');
  });
  it('still asks without the grant', () => {
    expect(scan(turn(null), { folders: [path.join(home, 'Downloads')] }).decision).toBe('review');
  });
});
