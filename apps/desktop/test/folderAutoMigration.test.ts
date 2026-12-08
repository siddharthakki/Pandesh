/**
 * The one-time offer to turn Auto on for folders already authorized for reading and writing, and the Auto tick on the
 * folder card. The host logic is pure (a data folder plus injected Core calls), so none of this needs Electron or Core.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { answerMigration, authorizedWriteFolders, eligibleFolders, MIGRATION_FLAG_FILE, migrationAnswered, planMigration, withAutoRefusal, type MigrationDeps } from '../src/host/folderAutoMigration';
import { rememberWorkspace, writeWorkspaceRecord } from '../src/host/workspaceAccess';
import { folderAutoRefusal } from '../../../core/domain/permissionModes';
import { autoCheckbox, proposalFor, wantsAuto, type FolderCheck } from '../renderer-v2/src/folderModel';

const demo = 'C:\\Users\\owner\\Projects\\demo';
const notes = 'C:\\Users\\owner\\Projects\\notes';
const readme = 'C:\\Users\\owner\\Projects\\readonly';
const root = 'C:\\';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
function dataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-auto-migration-'));
  dirs.push(dir);
  return dir;
}

function seed(dir: string): void {
  rememberWorkspace(dir, readme, 'read');
  rememberWorkspace(dir, notes, 'read_write');
  rememberWorkspace(dir, root, 'read_write');
  rememberWorkspace(dir, demo, 'read_write');
  writeWorkspaceRecord(dir, { folder: demo, access: 'read_write', grantedAt: '2026-11-11T09:00:00.000Z', source: 'picker' });
}

function deps(dir: string, over: Partial<MigrationDeps> = {}): MigrationDeps & { turnOn: ReturnType<typeof vi.fn> } {
  const turnOn = vi.fn(async () => ({}));
  return {
    dataDir: dir,
    isStopped: async () => false,
    autoFolders: async () => [],
    refusal: (f) => (f === root ? 'a whole drive cannot be an Auto folder' : null),
    ...over,
    turnOn: (over.turnOn as ReturnType<typeof vi.fn> | undefined) ?? turnOn,
  } as MigrationDeps & { turnOn: ReturnType<typeof vi.fn> };
}

describe('which folders the offer lists', () => {
  it('takes the read-and-write folders the person authorized, once each, without read-only ones', () => {
    const dir = dataDir();
    seed(dir);
    expect(authorizedWriteFolders(dir).map((f) => f.toLowerCase())).toEqual([demo, root, notes].map((f) => f.toLowerCase()));
  });

  it('drops folders that already have Auto and folders Auto would refuse', () => {
    const list = [demo, notes, root];
    const refusal = (f: string) => (f === root ? 'a whole drive cannot be an Auto folder' : null);
    expect(eligibleFolders(list, ['c:\\users\\owner\\projects\\DEMO\\'], refusal)).toEqual([notes]);
    expect(eligibleFolders(list, [], () => null)).toEqual(list);
  });

  it('uses Core\'s own refusal rules: a drive root and the home folder are never listed', () => {
    const home = fs.realpathSync.native(dataDir());
    const inside = path.join(home, 'work');
    fs.mkdirSync(inside);
    const refusal = (f: string) => folderAutoRefusal(f, home);
    expect(eligibleFolders([path.parse(home).root, home, inside], [], refusal)).toEqual([inside]);
  });
});

describe('the one-time offer', () => {
  it('lists the eligible folders and writes nothing until the person answers', async () => {
    const dir = dataDir();
    seed(dir);
    const d = deps(dir);
    const plan = await planMigration(d);
    expect(plan?.folders.map((f) => f.toLowerCase())).toEqual([demo, notes].map((f) => f.toLowerCase()));
    expect(fs.existsSync(path.join(dir, MIGRATION_FLAG_FILE))).toBe(false);
    expect(d.turnOn).not.toHaveBeenCalled();
  });

  it('"turn on" calls the existing route once per folder; the card never comes back', async () => {
    const dir = dataDir();
    seed(dir);
    const d = deps(dir);
    const result = await answerMigration(d, true);
    expect(d.turnOn).toHaveBeenCalledTimes(2);
    expect(result.turnedOn).toHaveLength(2);
    expect(result.failed).toEqual([]);
    expect(migrationAnswered(dir)).toBe(true);
    expect(await planMigration(d)).toBeNull();
    await answerMigration(d, true); // a second click or a second window changes nothing
    expect(d.turnOn).toHaveBeenCalledTimes(2);
  });

  it('"not now" turns nothing on and also ends the offer', async () => {
    const dir = dataDir();
    seed(dir);
    const d = deps(dir);
    await answerMigration(d, false);
    expect(d.turnOn).not.toHaveBeenCalled();
    expect(migrationAnswered(dir)).toBe(true);
    expect(await planMigration(d)).toBeNull();
  });

  it('records the answer before changing any folder, so a failure cannot make the card repeat', async () => {
    const dir = dataDir();
    seed(dir);
    const turnOn = vi.fn(async (f: string) => { if (f.toLowerCase().includes('demo')) throw new Error('Core said no'); return {}; });
    const d = deps(dir, { turnOn: turnOn as never });
    const result = await answerMigration(d, true);
    expect(result.failed).toEqual([{ folder: path.resolve(demo), error: 'Core said no' }]);
    expect(result.turnedOn).toHaveLength(1);
    expect(await planMigration(d)).toBeNull();
  });

  it('shows nothing and writes nothing when the flag is set, however often the host starts', async () => {
    const dir = dataDir();
    seed(dir);
    await answerMigration(deps(dir), false);
    const flag = path.join(dir, MIGRATION_FLAG_FILE);
    const before = fs.readFileSync(flag, 'utf8');
    const mtime = fs.statSync(flag).mtimeMs;
    const d = deps(dir, { autoFolders: vi.fn(async () => []), isStopped: vi.fn(async () => false) });
    for (let i = 0; i < 300; i += 1) expect(await planMigration(d)).toBeNull();
    expect(d.turnOn).not.toHaveBeenCalled();
    expect(d.autoFolders).not.toHaveBeenCalled();
    expect(fs.readFileSync(flag, 'utf8')).toBe(before);
    expect(fs.statSync(flag).mtimeMs).toBe(mtime);
    expect(fs.readdirSync(dir).sort()).toEqual(['folder-auto-migration.json', 'last-workspace.json', 'workspace-history.json']);
  });

  it('with no eligible folder it sets the flag silently and shows nothing', async () => {
    const dir = dataDir();
    rememberWorkspace(dir, readme, 'read');
    const d = deps(dir);
    expect(await planMigration(d)).toBeNull();
    expect(migrationAnswered(dir)).toBe(true);
    expect(d.turnOn).not.toHaveBeenCalled();
  });

  it('when every authorized folder already has Auto it also ends silently', async () => {
    const dir = dataDir();
    seed(dir);
    expect(await planMigration(deps(dir, { autoFolders: async () => [demo, notes] }))).toBeNull();
    expect(migrationAnswered(dir)).toBe(true);
  });

  it('while Stop everything is on it shows nothing and does not set the flag, so the next start offers it', async () => {
    const dir = dataDir();
    seed(dir);
    expect(await planMigration(deps(dir, { isStopped: async () => true }))).toBeNull();
    expect(migrationAnswered(dir)).toBe(false);
    expect(fs.existsSync(path.join(dir, MIGRATION_FLAG_FILE))).toBe(false);
    expect(await planMigration(deps(dir))).not.toBeNull();
  });

  it('when Core cannot be asked it shows nothing and does not set the flag', async () => {
    const dir = dataDir();
    seed(dir);
    expect(await planMigration(deps(dir, { autoFolders: async () => { throw new Error('Core is down'); } }))).toBeNull();
    expect(migrationAnswered(dir)).toBe(false);
  });
});

describe('the Auto tick on the folder card', () => {
  const ok = (folder: string, extra: Partial<FolderCheck> = {}): FolderCheck => ({ folder, state: 'ok', readable: true, writable: true, ...extra });

  it('is ticked by default and turns Auto on with the choice when Write is on', () => {
    const p = { ...proposalFor(ok(demo), 'picker', 'read_write'), };
    expect(autoCheckbox(p)).toEqual({ checked: true, disabled: false, note: null });
    expect(wantsAuto(p)).toBe(true);
    expect(wantsAuto({ ...p, auto: false })).toBe(false);
  });

  it('is off and explained while Write is off', () => {
    const p = proposalFor(ok(demo), 'picker', null);
    expect(p.write).toBe(false);
    expect(autoCheckbox(p)).toMatchObject({ disabled: true, note: expect.stringMatching(/needs Write/) });
    expect(wantsAuto(p)).toBe(false);
  });

  it('is disabled with Core\'s reason for a folder Auto refuses, and never turns Auto on', () => {
    const home = fs.realpathSync.native(dataDir());
    const check = withAutoRefusal(ok(home), (f) => folderAutoRefusal(f, home));
    expect(check.autoRefusal).toMatch(/whole user folder/);
    const p = proposalFor(check, 'picker', 'read_write');
    expect(autoCheckbox(p)).toMatchObject({ checked: false, disabled: true, note: expect.stringContaining('whole user folder') });
    expect(wantsAuto(p)).toBe(false);
  });

  it('only checks folders that can be used otherwise', () => {
    const refused: FolderCheck = { folder: root, state: 'refused', reason: 'no', readable: false, writable: false };
    expect(withAutoRefusal(refused, () => 'x')).toBe(refused);
    expect(withAutoRefusal(ok(demo), () => null)).toEqual(ok(demo));
  });
});
