import * as fs from 'node:fs';
import * as path from 'node:path';
import { RENAME_ATTEMPTS, RENAME_WAIT_MS, TRANSIENT_RENAME_CODES } from '../discovery/record';

export interface LockRecord {
  instanceId: string;
  pid: number;
  processStartedAtIso: string | null;
  port: number;
  apiVersion: number;
  coreVersion: string;
  heartbeatAt: string;
  /**
   * The data directory this lock was created for. A lock that names another
   * directory was copied along with a profile and says nothing about who owns
   * this one. Absent on locks written by Build 160 and earlier.
   */
  dataDir?: string;
}

/**
 * Atomic OS-level mutex: exactly one caller's `wx` create can succeed for a
 * given path. This resolves the "two clients racing to launch" case without
 * any additional locking — losers simply see EEXIST.
 */
export function tryCreateLockFile(lockFilePath: string, record: LockRecord): boolean {
  fs.mkdirSync(path.dirname(lockFilePath), { recursive: true });
  try {
    const fd = fs.openSync(lockFilePath, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(record));
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

export function readLockFile(lockFilePath: string): LockRecord | null {
  try {
    const raw = fs.readFileSync(lockFilePath, 'utf8');
    return JSON.parse(raw) as LockRecord;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null;
  }
}

export interface LockFileIo {
  /** Only Windows refuses the rename while a reader has the lock open; elsewhere a failure is not retried. */
  retryRename: boolean;
  rename(from: string, to: string): void;
  unlink(file: string): void;
  /** Blocks this thread: the write never yields, so no other write or a release can run in between. */
  waitSync(ms: number): void;
}
const defaultIo: LockFileIo = {
  retryRename: process.platform === 'win32',
  rename: (from, to) => fs.renameSync(from, to),
  unlink: (file) => fs.unlinkSync(file),
  waitSync: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
};

/**
 * Atomic overwrite (temp + rename) used by the owning process only, for its port and its heartbeat. Starters read the
 * lock, and on Windows a rename onto a file a reader has open fails; the rename is tried the same fixed number of
 * times as the discovery record's (core/discovery/record.ts). It stays synchronous, so a heartbeat write can never
 * land after release() removed the lock. On a final failure only this call's temp file is removed and the rename's
 * own error is thrown. The lock itself is never removed or written in place here.
 */
export function writeLockFileAtomic(lockFilePath: string, record: LockRecord, io: LockFileIo = defaultIo): void {
  const dir = path.dirname(lockFilePath);
  const tmpPath = path.join(dir, `.core.lock.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(record), { mode: 0o600 });
  for (let attempt = 1; ; attempt++) {
    try {
      io.rename(tmpPath, lockFilePath);
      return;
    } catch (err) {
      const transient = io.retryRename && TRANSIENT_RENAME_CODES.has((err as NodeJS.ErrnoException).code ?? '');
      if (!transient || attempt >= RENAME_ATTEMPTS) {
        try { io.unlink(tmpPath); } catch { /* the rename's error is the one to report */ }
        throw err;
      }
      io.waitSync(RENAME_WAIT_MS);
    }
  }
}

export function removeLockFile(lockFilePath: string): void {
  try {
    fs.unlinkSync(lockFilePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
