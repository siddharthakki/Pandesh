/** Which command checks a folder's project: kept once it passed, told to the next turn. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CoreDatabase } from '../db/connection';
import { openCoreDatabase } from '../db/openCore';
import { folderCommandsFact, rememberCommand, tellsHowToCheck } from '../runtime/folderCommands';

let dir: string; let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmds-')); db = openCoreDatabase(path.join(dir, 'core.db')).db; });
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const at = (day: number) => ({ seconds: 3, now: new Date(Date.UTC(2026, 11, day)) });

describe('how a folder is checked', () => {
  it('knows a check from other commands, and keeps nothing secret', () => {
    for (const c of ['npm test', 'node --test', 'npx vitest run', 'npm run build', 'python -m pytest tests', 'cargo test', 'npx tsc --noEmit', 'node test/all.mjs']) expect(tellsHowToCheck(c), c).toBe(true);
    for (const c of ['node serve.mjs 4000', 'dir', 'git status', 'npm install', 'del test.txt', 'npm test; del a', 'node make-latest.mjs', `npm test --token=${'a1'.repeat(6)}`, `npm test -- ${'a1'.repeat(18)}`, 'npm test --password hunter']) expect(tellsHowToCheck(c), c).toBe(false);
  });
  it('tells the next turn in this folder, and no other folder', () => {
    rememberCommand(db, 'C:\\work\\shop', 'npm test', { ...at(1), tests: 12 }); rememberCommand(db, 'C:\\work\\shop', 'npm run build', at(2));
    expect(folderCommandsFact(db, 'c:\\Work\\shop')).toMatch(/npm run build \(3 s, 2026-12-02\); npm test \(12 tests, 3 s, 2026-12-01\)/);
    expect(folderCommandsFact(db, 'C:\\work\\other')).toBe(''); expect(folderCommandsFact(db, null)).toBe('');
  });
  it('the same check three hundred times is one entry, written once a day', () => {
    rememberCommand(db, 'C:\\w', 'npm test', at(1)); const first = db.get<{ u: string }>("SELECT updatedAt AS u FROM core_metadata WHERE key = 'folder_commands'")!.u;
    for (let i = 0; i < 300; i += 1) rememberCommand(db, 'C:\\w', 'npm  test', at(1));
    expect(db.get<{ u: string }>("SELECT updatedAt AS u FROM core_metadata WHERE key = 'folder_commands'")!.u).toBe(first);
    expect(folderCommandsFact(db, 'C:\\w').match(/npm test/g)).toHaveLength(1);
  });
  it('stays small: five commands of a folder, sixty folders', () => {
    for (let i = 0; i < 9; i += 1) rememberCommand(db, 'C:\\w', `npm run test:${i}`, at(1));
    expect(folderCommandsFact(db, 'C:\\w').match(/test:/g)).toHaveLength(5);
    for (let i = 0; i < 80; i += 1) rememberCommand(db, `C:\\f${i}`, 'npm test', { seconds: 1, now: new Date(Date.UTC(2027, 0, 1, 0, i)) });
    expect(Object.keys(JSON.parse(db.get<{ v: string }>("SELECT value AS v FROM core_metadata WHERE key = 'folder_commands'")!.v))).toHaveLength(60);
  });
});
