import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * The public discovery record other VS Code windows read to find the
 * running Core. Deliberately contains no secret: per M31 §5, the auth token
 * is passed only through the child process's environment and is never
 * written to disk here.
 */
export interface DiscoveryRecord {
  pid: number;
  port: number;
  apiVersion: number;
  coreVersion: string;
  instanceId: string;
  startedAtIso: string;
}

/**
 * On Windows a rename onto a file that another process has open at that instant fails (EPERM, EBUSY or EACCES). The
 * record is read by launchers while a Core starts, so the rename is tried a fixed number of times, a fixed wait apart.
 * (2026-12-15: one failed rename ended a Core 1 s after start, in 1 of 93 starts of a kill/restart run.)
 */
export const RENAME_ATTEMPTS = 10;
export const RENAME_WAIT_MS = 50;
export const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface DiscoveryRecordIo {
  /** Only Windows refuses the rename while a reader has the record open; elsewhere a failure is not retried. */
  retryRename: boolean;
  rename(from: string, to: string): void;
  unlink(file: string): void;
  wait(ms: number): Promise<void>;
}
const defaultIo: DiscoveryRecordIo = {
  retryRename: process.platform === 'win32',
  rename: (from, to) => fs.renameSync(from, to),
  unlink: (file) => fs.unlinkSync(file),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Publishes the record by writing a temp file and renaming it over the record. The record itself is never removed or
 * written in place, so a reader sees the old record or the new one. On a final failure only this call's temp file is
 * removed and the rename's own error is thrown.
 */
export async function writeDiscoveryRecord(discoveryRecordPath: string, record: DiscoveryRecord, io: DiscoveryRecordIo = defaultIo): Promise<void> {
  fs.mkdirSync(path.dirname(discoveryRecordPath), { recursive: true });
  const tmpPath = path.join(path.dirname(discoveryRecordPath), `.core.json.${process.pid}.${Date.now()}.tmp`);
  // Owner-only permissions where the platform supports POSIX mode bits (Windows ignores this and
  // relies on the per-OS-user %LOCALAPPDATA% ACL instead; see docs/m31 security notes).
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), { mode: 0o600 });
  for (let attempt = 1; ; attempt++) {
    try {
      io.rename(tmpPath, discoveryRecordPath);
      return;
    } catch (err) {
      const transient = io.retryRename && TRANSIENT_RENAME_CODES.has((err as NodeJS.ErrnoException).code ?? '');
      if (!transient || attempt >= RENAME_ATTEMPTS) {
        try { io.unlink(tmpPath); } catch { /* the rename's error is the one to report */ }
        throw err;
      }
      await io.wait(RENAME_WAIT_MS);
    }
  }
}

export function readDiscoveryRecord(discoveryRecordPath: string): DiscoveryRecord | null {
  try {
    const raw = fs.readFileSync(discoveryRecordPath, 'utf8');
    return JSON.parse(raw) as DiscoveryRecord;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null;
  }
}

export function removeDiscoveryRecord(discoveryRecordPath: string): void {
  try {
    fs.unlinkSync(discoveryRecordPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
