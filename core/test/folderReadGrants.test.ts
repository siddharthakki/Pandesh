/**
 * Build 247: "Always allow reading this folder (90 days)". Live 2026-12-01 (production, 14 days): 133 of 201 approval
 * cards expired and a folder approval lasted one attempt, so the next turn asked again. The grant is remembered across
 * conversations, for read-only tools, pinned to the folder's real location, and only from a person's explicit choice.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import {
  activeFolderReadGrants, createFolderReadGrants, createStandingAuthorization, folderReadGrantRefusal, FOLDER_READ_GRANT_DAYS,
  revokeStandingAuthorization,
} from '../domain/permissionModes';

let dir: string;
let db: CoreDatabase;
let conversationId: string;
let folder: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-folder-grant-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  folder = path.join(dir, 'Downloads');
  fs.mkdirSync(folder);
  conversationId = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('remembered folder reads', () => {
  it('a person can remember a folder for 90 days, visible from any conversation, pinned to its real path', () => {
    const [g] = createFolderReadGrants(db, { conversationId, folders: [folder], actor: 'owner', approvalId: 'appr_1', hostVerified: true });
    expect(g.folder).toBe(fs.realpathSync.native(folder));
    const days = (Date.parse(g.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(FOLDER_READ_GRANT_DAYS - 1);
    expect(days).toBeLessThanOrEqual(FOLDER_READ_GRANT_DAYS);
    const other = createConversation(db, { mode: 'saath_kar', actor: 'test' }).id;
    expect(other).not.toBe(conversationId);
    expect(activeFolderReadGrants(db).map((x) => x.folder)).toEqual([g.folder]);
  });

  it('is never created without a person in the app', () => {
    expect(() => createFolderReadGrants(db, { conversationId, folders: [folder], actor: 'model', approvalId: 'appr_1', hostVerified: false })).toThrow();
    expect(activeFolderReadGrants(db)).toHaveLength(0);
  });

  it('refuses drive roots, the home folder itself and folders that do not exist (they can still be allowed once)', () => {
    expect(folderReadGrantRefusal(path.parse(dir).root)).toMatch(/whole drive/);
    expect(folderReadGrantRefusal(os.homedir())).toMatch(/whole user folder/);
    expect(folderReadGrantRefusal(path.join(dir, 'missing'))).toMatch(/does not exist/);
    expect(createFolderReadGrants(db, { conversationId, folders: [path.parse(dir).root], actor: 'owner', approvalId: 'a', hostVerified: true })).toHaveLength(0);
  });

  it('does not duplicate an active grant and ends when revoked', () => {
    const [g] = createFolderReadGrants(db, { conversationId, folders: [folder], actor: 'owner', approvalId: 'a', hostVerified: true });
    expect(createFolderReadGrants(db, { conversationId, folders: [folder], actor: 'owner', approvalId: 'b', hostVerified: true })).toHaveLength(0);
    revokeStandingAuthorization(db, g.id, 'owner');
    expect(activeFolderReadGrants(db)).toHaveLength(0);
  });

  it('drops a grant whose folder now resolves somewhere else or is gone', () => {
    createFolderReadGrants(db, { conversationId, folders: [folder], actor: 'owner', approvalId: 'a', hostVerified: true });
    fs.rmSync(folder, { recursive: true });
    expect(activeFolderReadGrants(db)).toHaveLength(0);
  });

  it('cannot be created through the generic standing-authorization path (no 90-day bypass, no unpinned folder)', () => {
    expect(() => createStandingAuthorization(db, { conversationId, categories: ['read_folder'], expiresInMinutes: 60, actor: 'owner', hostVerified: true })).toThrow(/not something a standing authorization can cover/);
  });
});
