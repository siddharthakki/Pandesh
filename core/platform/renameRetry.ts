import * as fs from 'node:fs';

/**
 * Build 326: the one place that knows how to rename a temp file over its target on Windows.
 *
 * A rename onto a file that another process (a reader, a virus scanner, a search indexer) has open at that instant fails
 * with EPERM, EBUSY or EACCES. The rename is tried a fixed number of times, a fixed wait apart; any other error, and the
 * last transient one, is thrown unchanged. Elsewhere (not Windows) a failure is never retried.
 * (2026-12-15: one failed rename ended a Core 1 s after start, in 1 of 93 starts of a kill/restart run.)
 */
export const RENAME_ATTEMPTS = 10;
export const RENAME_WAIT_MS = 50;
export const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface RenameRetryIo {
  /** Only Windows refuses the rename while a reader has the target open; elsewhere a failure is not retried. */
  retryRename: boolean;
  rename(from: string, to: string): void;
  /** Blocks this thread (used by the synchronous variant). */
  waitSync(ms: number): void;
}

export interface RenameRetryIoAsync {
  retryRename: boolean;
  rename(from: string, to: string): void;
  wait(ms: number): Promise<void>;
}

const defaultIo: RenameRetryIo = {
  retryRename: process.platform === 'win32',
  rename: (from, to) => fs.renameSync(from, to),
  waitSync: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
};

const defaultIoAsync: RenameRetryIoAsync = {
  retryRename: process.platform === 'win32',
  rename: (from, to) => fs.renameSync(from, to),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function isTransient(err: unknown, io: { retryRename: boolean }): boolean {
  return io.retryRename && TRANSIENT_RENAME_CODES.has((err as NodeJS.ErrnoException).code ?? '');
}

/** Synchronous rename with the retry policy. Throws the rename's own error after the last attempt. The temp file is the caller's to remove. */
export function renameWithRetrySync(from: string, to: string, io: RenameRetryIo = defaultIo): void {
  for (let attempt = 1; ; attempt++) {
    try {
      io.rename(from, to);
      return;
    } catch (err) {
      if (!isTransient(err, io) || attempt >= RENAME_ATTEMPTS) throw err;
      io.waitSync(RENAME_WAIT_MS);
    }
  }
}

/** The same policy without blocking the thread. */
export async function renameWithRetry(from: string, to: string, io: RenameRetryIoAsync = defaultIoAsync): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      io.rename(from, to);
      return;
    } catch (err) {
      if (!isTransient(err, io) || attempt >= RENAME_ATTEMPTS) throw err;
      await io.wait(RENAME_WAIT_MS);
    }
  }
}
