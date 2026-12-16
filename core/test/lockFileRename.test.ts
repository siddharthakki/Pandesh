import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RENAME_ATTEMPTS, RENAME_WAIT_MS } from '../discovery/record';
import { readLockFile, tryCreateLockFile, writeLockFileAtomic, type LockRecord } from '../singleton/lockFile';

const older: LockRecord = { instanceId: 'me', pid: 4242, processStartedAtIso: null, port: 0, apiVersion: 1, coreVersion: '0.0.0', heartbeatAt: '2026-12-16T00:00:00.000Z' };
const newer: LockRecord = { ...older, port: 3992, heartbeatAt: '2026-12-16T00:00:05.000Z' };
const failure = (code: string) => Object.assign(new Error(`${code}: rename`), { code });

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-rename-')); file = path.join(dir, 'core.lock'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** A rename that fails `failures` times with `code`, then does the real rename. */
function flakyIo(failures: number, code: string, opts: { retryRename?: boolean; unlinkFails?: boolean } = {}) {
  const seen = { renames: 0, waits: [] as number[], froms: new Set<string>(), unlinked: [] as string[] };
  return {
    seen,
    io: {
      retryRename: opts.retryRename ?? true,
      rename(from: string, to: string) { seen.renames++; seen.froms.add(from); if (seen.renames <= failures) throw failure(code); fs.renameSync(from, to); },
      unlink(target: string) { seen.unlinked.push(target); if (opts.unlinkFails) throw failure('EBUSY'); fs.unlinkSync(target); },
      waitSync(ms: number) { seen.waits.push(ms); },
    },
  };
}
const leftovers = () => fs.readdirSync(dir).filter((name) => name !== 'core.lock');

describe('writeLockFileAtomic', () => {
  it('replaces the lock with the real file system, waits for real, and leaves no temp file', () => {
    expect(tryCreateLockFile(file, older)).toBe(true);
    writeLockFileAtomic(file, newer);
    expect(readLockFile(file)).toEqual(newer);
    expect(leftovers()).toEqual([]);
  });

  it.each(['EPERM', 'EBUSY', 'EACCES'])('succeeds on the last attempt after %s, renaming the same temp file each time', (code) => {
    tryCreateLockFile(file, older);
    const { io, seen } = flakyIo(RENAME_ATTEMPTS - 1, code);
    writeLockFileAtomic(file, newer, io);
    expect(readLockFile(file)).toEqual(newer);
    expect(seen.renames).toBe(RENAME_ATTEMPTS);
    expect(seen.froms.size).toBe(1);
    expect(seen.waits).toEqual(Array(RENAME_ATTEMPTS - 1).fill(RENAME_WAIT_MS));
    expect(seen.unlinked).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it('gives up after the fixed number of attempts, keeps the old lock and removes only its temp file', () => {
    tryCreateLockFile(file, older);
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'EPERM');
    expect(() => writeLockFileAtomic(file, newer, io)).toThrowError(expect.objectContaining({ code: 'EPERM' }));
    expect(seen.renames).toBe(RENAME_ATTEMPTS);
    expect(seen.waits).toHaveLength(RENAME_ATTEMPTS - 1);
    expect(seen.unlinked).toEqual([...seen.froms]);
    expect(readLockFile(file)).toEqual(older);
    expect(leftovers()).toEqual([]);
  });

  it('does not retry an error that is not a sharing refusal', () => {
    tryCreateLockFile(file, older);
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'ENOSPC');
    expect(() => writeLockFileAtomic(file, newer, io)).toThrowError(expect.objectContaining({ code: 'ENOSPC' }));
    expect(seen.renames).toBe(1);
    expect(seen.waits).toEqual([]);
    expect(leftovers()).toEqual([]);
  });

  it('does not retry where the platform does not refuse a rename onto an open file', () => {
    tryCreateLockFile(file, older);
    const { io, seen } = flakyIo(Number.POSITIVE_INFINITY, 'EPERM', { retryRename: false });
    expect(() => writeLockFileAtomic(file, newer, io)).toThrowError(expect.objectContaining({ code: 'EPERM' }));
    expect(seen.renames).toBe(1);
  });

  it('reports the rename error when its temp file cannot be removed either', () => {
    tryCreateLockFile(file, older);
    const { io } = flakyIo(Number.POSITIVE_INFINITY, 'EPERM', { unlinkFails: true });
    expect(() => writeLockFileAtomic(file, newer, io)).toThrowError(expect.objectContaining({ code: 'EPERM' }));
    expect(readLockFile(file)).toEqual(older);
  });

  it.runIf(process.platform === 'win32')('Windows: a reader that holds the lock open for three attempts does not fail the write', () => {
    tryCreateLockFile(file, older);
    let fd: number | null = fs.openSync(file, 'r');
    let renames = 0;
    try {
      writeLockFileAtomic(file, newer, {
        retryRename: true,
        rename(from, to) { renames++; if (renames === 4 && fd !== null) { fs.closeSync(fd); fd = null; } fs.renameSync(from, to); },
        unlink: (target) => fs.unlinkSync(target),
        waitSync: () => undefined,
      });
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
    expect(renames).toBe(4);
    expect(readLockFile(file)).toEqual(newer);
    expect(leftovers()).toEqual([]);
  });
});
