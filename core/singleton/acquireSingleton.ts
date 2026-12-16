import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import type { CoreDatabase } from '../db/connection';
import { tryCreateLockFile, readLockFile, writeLockFileAtomic, removeLockFile, type LockRecord } from './lockFile';
import { checkStaleness, HEARTBEAT_INTERVAL_MS } from './staleness';
import { claimDatabaseOwnership, heartbeatOwnership, isForeignOwner, releaseOwnership } from './ownerClaim';
import { getProcessStartTimeIso } from './processStartTime';

export interface SingletonHandle {
  instanceId: string;
  /** Records the API port in the lock once the server listens (the lock is taken before, with port 0). */
  setPort?(port: number): void;
  startHeartbeat(): void;
  stopHeartbeat(): void;
  release(): void;
}

export interface AcquireSingletonInput {
  lockFilePath: string;
  db: CoreDatabase;
  port: number;
  apiVersion: number;
  coreVersion: string;
  /** Pre-generated instance ID, so callers can reference it before knowing whether the claim succeeds. */
  instanceId?: string;
  /**
   * The data directory this Core serves. Recorded in the lock and the database
   * claim, so a copy of this profile can tell that they are not its own.
   */
  dataDir?: string;
  /**
   * Live owners already proven to be a Core of ANOTHER data directory (a lock
   * or claim copied from a profile that did not record its directory).
   */
  foreignInstanceIds?: ReadonlySet<string>;
}

export type AcquireSingletonResult = { acquired: true; handle: SingletonHandle } | { acquired: false; reason: string };

export interface AcquireLockFileInput {
  lockFilePath: string;
  instanceId: string;
  apiVersion: number;
  coreVersion: string;
  dataDir?: string;
  /** 0 until the API listens; the owner rewrites the record with its port (see SingletonHandle.setPort). */
  port?: number;
  foreignInstanceIds?: ReadonlySet<string>;
}

export type AcquireLockFileResult = { acquired: true; record: LockRecord } | { acquired: false; reason: string };

/** A takeover marker older than this was left by a starter that died mid-takeover. */
const TAKEOVER_STALE_MS = 30_000;

/**
 * A lock file that exists but cannot be read as a record (2026-12-16: an unclean shutdown left 275 zero bytes, and every
 * start was refused until the file was moved by hand). A starter writes its record right after the exclusive create, so
 * an unreadable file this old belongs to nobody and is taken over like any stale lock.
 */
const UNREADABLE_LOCK_STALE_MS = 30_000;

function unreadableLockIsAbandoned(lockFilePath: string): boolean {
  try { return Date.now() - fs.statSync(lockFilePath).mtimeMs > UNREADABLE_LOCK_STALE_MS; } catch { return false; }
}

function tryCreateTakeover(takeoverPath: string): boolean {
  try {
    const fd = fs.openSync(takeoverPath, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); } finally { fs.closeSync(fd); }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
}

/**
 * Build 236 review (final P0): ATOMICALLY acquire this profile's lock file — the existing OS-level mutex (`wx`
 * create) — BEFORE the database is opened, so of two Cores starting at the same instant exactly one ever opens,
 * migrates, backs up or prunes the database. Database ownership is established afterwards (claimSingletonDatabase).
 *
 * - No lock: the exclusive create decides; exactly one starter wins.
 * - A live owner of this profile: refused, nothing is touched.
 * - A stale lock (its owner is gone), one that has been unreadable for 30 s (damaged by an unclean shutdown), or one copied from another profile (it names another directory, or a live Core
 *   proven to serve another directory — `foreignInstanceIds`): taken over by exactly one starter. The takeover runs
 *   under a second exclusive marker (`<lock>.takeover`), so two starters that both saw the same stale lock cannot both
 *   remove it: the one without the marker stops, and a third starter that creates the lock meanwhile simply wins.
 */
export function acquireLockFile(input: AcquireLockFileInput): AcquireLockFileResult {
  const record: LockRecord = {
    instanceId: input.instanceId,
    pid: process.pid,
    processStartedAtIso: getProcessStartTimeIso(process.pid),
    port: input.port ?? 0,
    apiVersion: input.apiVersion,
    coreVersion: input.coreVersion,
    heartbeatAt: new Date().toISOString(),
    ...(input.dataDir ? { dataDir: input.dataDir } : {}),
  };
  const takeoverPath = `${input.lockFilePath}.takeover`;
  for (let round = 0; round < 3; round += 1) {
    if (tryCreateLockFile(input.lockFilePath, record)) return { acquired: true, record };
    const existing = readLockFile(input.lockFilePath);
    // No record: removed between our create and our read, or another starter is writing it (try the exclusive create
    // again), unless the file has sat unreadable long enough to be nobody's.
    if (!existing && !unreadableLockIsAbandoned(input.lockFilePath)) continue;
    const stale = !existing
      || isForeignOwner(existing, input.dataDir, { foreignInstanceIds: input.foreignInstanceIds })
      || checkStaleness({ pid: existing.pid, processStartedAtIso: existing.processStartedAtIso, heartbeatAt: existing.heartbeatAt }).stale;
    if (existing && !stale) return { acquired: false, reason: `lock file held by a live owner (pid ${existing.pid})` };
    if (!tryCreateTakeover(takeoverPath)) {
      let age = 0;
      try { age = Date.now() - fs.statSync(takeoverPath).mtimeMs; } catch { continue; } // the other takeover just ended
      if (age > TAKEOVER_STALE_MS) { removeLockFile(takeoverPath); continue; }
      return { acquired: false, reason: 'another starter is taking over the stale lock' };
    }
    try {
      const again = readLockFile(input.lockFilePath);
      if (again && again.instanceId !== existing?.instanceId) return { acquired: false, reason: 'the lock changed hands while it was being taken over' };
      removeLockFile(input.lockFilePath);
      if (tryCreateLockFile(input.lockFilePath, record)) return { acquired: true, record };
      return { acquired: false, reason: 'lost the lock-file creation race to another process' };
    } finally {
      removeLockFile(takeoverPath);
    }
  }
  return { acquired: false, reason: 'the lock file kept changing; another Core is starting' };
}

/**
 * The second layer, once this process holds the lock file and has opened the database: the authoritative
 * `singleton_owner` claim. Losing it releases the lock file this process holds.
 */
export function claimSingletonDatabase(input: {
  lockFilePath: string;
  db: CoreDatabase;
  record: LockRecord;
  dataDir?: string;
  foreignInstanceIds?: ReadonlySet<string>;
}): AcquireSingletonResult {
  const { record } = input;
  const dbClaim = claimDatabaseOwnership(input.db, { instanceId: record.instanceId, pid: record.pid, processStartedAtIso: record.processStartedAtIso, dataDir: input.dataDir }, { foreignInstanceIds: input.foreignInstanceIds });
  if (!dbClaim.claimed) {
    removeLockFile(input.lockFilePath);
    return { acquired: false, reason: `database is already owned by instance ${dbClaim.existingOwner.instanceId}` };
  }
  let current = record;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  const handle: SingletonHandle = {
    instanceId: record.instanceId,
    setPort(port: number) {
      current = { ...current, port, heartbeatAt: new Date().toISOString() };
      writeLockFileAtomic(input.lockFilePath, current);
    },
    startHeartbeat() {
      if (heartbeatTimer) return;
      heartbeatTimer = setInterval(() => {
        current = { ...current, heartbeatAt: new Date().toISOString() };
        writeLockFileAtomic(input.lockFilePath, current);
        heartbeatOwnership(input.db, record.instanceId);
      }, HEARTBEAT_INTERVAL_MS);
      heartbeatTimer.unref();
    },
    stopHeartbeat() {
      if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
    },
    release() {
      handle.stopHeartbeat();
      releaseOwnership(input.db, record.instanceId);
      removeLockFile(input.lockFilePath);
    },
  };
  return { acquired: true, handle };
}

/**
 * Two-layer singleton acquisition (M31 plan §2): OS-level lock file first
 * (resolves launch races atomically via exclusive file create), then the
 * authoritative DB-level `singleton_owner` claim. A process must win both to
 * proceed; losing either means another Core already owns (or is about to
 * own) this database, and this process must not serve traffic.
 */
export function acquireSingleton(input: AcquireSingletonInput): AcquireSingletonResult {
  // One mechanism (Build 236 review): the atomic lock-file layer, then the database claim. Core itself runs the two
  // layers apart, the lock file before it opens the database (core/index.ts).
  const lock = acquireLockFile({
    lockFilePath: input.lockFilePath, instanceId: input.instanceId ?? crypto.randomUUID(), apiVersion: input.apiVersion,
    coreVersion: input.coreVersion, dataDir: input.dataDir, port: input.port, foreignInstanceIds: input.foreignInstanceIds,
  });
  if (!lock.acquired) return lock;
  return claimSingletonDatabase({ lockFilePath: input.lockFilePath, db: input.db, record: lock.record, dataDir: input.dataDir, foreignInstanceIds: input.foreignInstanceIds });
}
