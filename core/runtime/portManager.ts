/**
 * P0 — Automatic Port & Process Manager (Pandesh).
 *
 * Owns Pandesh-managed service endpoints, process ownership and safe cleanup.
 * Pure-ish: all OS-touching operations are injected so the module is testable
 * and never kills an unknown process. Nothing here ever frees a port by
 * terminating a process Pandesh cannot prove it owns.
 *
 * Ownership is NOT the stored `ownedByPandesh` flag. That flag only records
 * what a caller claimed; it is not evidence. Every termination goes through
 * the shared ownership-verification boundary
 * (`core/runtime/processOwnership.ts`), which proves the live process is the
 * one Pandesh started (provenance + creation time + executable path) before
 * anything is killed. Missing identity information is a refusal.
 */
import { spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import {
  createProcessOwnershipBoundary,
  DEFAULT_CREATION_TIME_TOLERANCE_MS,
  type ProcessIdentityProvider,
  type OwnershipProvenance,
  type ProcessLifetime,
  type ProcessOwnershipBoundary,
} from './processOwnership';
import { sameDataDir } from '../env/dataDir';

export type ServiceStatus = 'starting' | 'healthy' | 'stalled' | 'stopped' | 'unknown';

export interface ManagedServiceRecord {
  name: string;
  port: number;
  pid: number | null;
  processStartMs: number | null;
  ownedByPandesh: boolean;
  ownershipToken: string;
  executable: string | null;
  healthUrl: string | null;
  status: ServiceStatus;
  startedAt: string;
  lastHeartbeat: string | null;
  lastError: string | null;
  /** The process that wrote this record (the Core that started or adopted the service). Absent on records from older builds. */
  registeredByPid?: number | null;
}

export interface PortAllocation {
  port: number;
}

export interface ProcessInfo {
  pid: number;
  alive: boolean;
  startMs: number | null;
  commandLine: string | null;
  /** Absolute executable path when the OS discloses it. */
  executablePath?: string | null;
}

export interface PortProcessManagerOptions {
  dataDir: string;
  now?: () => number;
  allocatePortFn?: () => Promise<number>;
  /** Is this pid running? Also the liveness half of the default `getProcessInfoFn`. */
  isAliveFn?: (pid: number) => boolean;
  getProcessInfoFn?: (pid: number) => ProcessInfo;
  /** The process this manager runs in (default: this process). It is never stopped or cleaned up from here. */
  selfPid?: number;
  killFn?: (pid: number) => boolean;
  readFileFn?: (filePath: string) => string;
  writeFileFn?: (filePath: string, content: string) => void;
  existsFn?: (filePath: string) => boolean;
  fetchFn?: (url: string) => Promise<{ ok: boolean; status: number }>;
  /** The shared ownership-verification boundary. Injected in tests. */
  ownershipBoundary?: ProcessOwnershipBoundary;
  /** Read-only process identity lookups used by the ownership boundary. */
  identityProvider?: ProcessIdentityProvider;
}

export interface CleanupResult {
  removed: string[];
  killed: string[];
  kept: string[];
  errors: string[];
  /** Records that were refused because ownership could not be proven. */
  refused: string[];
  /** Asked to kill, proven ours, but left running: nothing shows that the process which registered it is gone. */
  notOrphans: string[];
}

/** Whether the registered pid was confirmed as the process Pandesh started. Absent when the record has no pid. */
export type OwnershipCheck = 'verified' | 'unverified';

export interface PortProcessManager {
  readonly dataDir: string;
  readonly ownershipToken: string;
  ownershipEnv(): Record<string, string>;
  allocatePort(): Promise<number>;
  isPortAvailable(port: number): Promise<boolean>;
  register(service: {
    name: string;
    port: number;
    pid: number | null;
    ownedByPandesh?: boolean;
    executable?: string | null;
    healthUrl?: string | null;
    processStartMs?: number | null;
  }): ManagedServiceRecord;
  unregister(name: string): boolean;
  get(name: string): ManagedServiceRecord | undefined;
  list(): ManagedServiceRecord[];
  /**
   * What can be observed about a service. Health and ownership are separate answers: a process is reported stopped
   * only when it is confirmed gone or confirmed replaced by another process, never because its ownership could not
   * be proven.
   */
  healthCheck(name: string): Promise<{ healthy: boolean; reason?: string; ownership?: OwnershipCheck }>;
  /** Is the registered pid, right now, the process Pandesh started? Read-only; this is not permission to stop it. */
  verifyOwned(name: string): Promise<{ verified: boolean; code: string; reason: string }>;
  /**
   * Records that Pandesh itself started a process. Only trusted internal
   * code may call this — a model-reachable registration must never be able
   * to manufacture ownership provenance. True only when the record was read back from the ledger: a ledger that
   * could not be written keeps no record, and the call itself is not proof of one.
   */
  recordOwnership(input: {
    pid: number;
    creationTimeMs?: number | null;
    spawnedAtMs?: number | null;
    executablePath?: string | null;
    source: string;
    lifetime?: ProcessLifetime;
  }): boolean;
  /** Drops launch records of processes that are gone or replaced (see ProcessOwnershipBoundary.pruneStale). Never stops anything. */
  pruneLaunchRecords(): Promise<{ removed: number[]; kept: number; deferred: number }>;
  /**
   * Ends a process this Core started and recorded with the session lifetime (a launch record, no port row), with its
   * whole process tree. Identity (pid, creation time, executable) is verified against the record immediately before the
   * kill; a pid with no such record of this owner and profile, or one that is not the recorded process, is refused.
   */
  stopLaunched(pid: number): Promise<{ stopped: boolean; reason: string }>;
  /**
   * Session records whose pid is running: registered as started by Pandesh and recorded with the session lifetime.
   * Read-only: nothing is written. A running pid is not proof it is still that service, and not permission to stop.
   */
  sessionServices(): Array<{ name: string; port: number; pid: number }>;
  /**
   * After a restart: takes over the session services an earlier Core of this profile started, so they are this
   * Core's services and not orphans. Only when the earlier Core is confirmed gone and the running process is
   * confirmed as the one that was started. Nothing is started or stopped.
   */
  reclaimSessionServices(): Promise<{ reclaimed: string[]; left: Array<{ name: string; reason: string }> }>;
  stopOwned(name: string): Promise<{ stopped: boolean; reason?: string }>;
  cleanupOrphans(options?: { killOrphans?: boolean }): Promise<CleanupResult>;
  reconcile(): { reused: string[]; stale: string[] };
  ownershipProofMatches(record: ManagedServiceRecord, info: ProcessInfo): boolean;
}

const REGISTRY_FILE = 'port-manager-registry.json';
const TOKEN_FILE = 'port-manager.token';

/**
 * Verdicts that mean the registry record can never be acted on again: the
 * target is gone, the PID now belongs to a different program, or the record
 * was never ours. A transient identity failure is NOT in this set — the
 * record is kept so a later, successful verification can still act on it.
 */
const STALE_VERDICT_CODES = new Set([
  'not_alive',
  'pid_reused',
  'executable_mismatch',
  'provenance_missing',
  'provenance_mismatch',
]);

function defaultNow(): number { return Date.now(); }

/**
 * Not running only when the OS says there is no such process. A probe that fails for any other reason (no permission
 * to signal it, or anything unexpected) is not evidence that the process is gone, and "gone" is what records are
 * dropped on and what makes a service an orphan.
 */
function defaultIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/**
 * Build 291: on Windows the whole process tree goes. A registered service is often a launcher (powershell, uv, npm)
 * whose child holds the port; killing only the launcher left the child listening, so Stop "worked" and a restart then
 * found the port taken. Called only after the ownership boundary verified the pid is the one Pandesh started.
 */
function defaultKill(pid: number): boolean {
  if (process.platform === 'win32') {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    if (r.status === 0) return true;
  }
  try { process.kill(pid); return true; } catch { return false; }
}

async function defaultAllocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('port allocation returned 0'));
      });
    });
    srv.on('error', reject);
  });
}

async function defaultIsPortAvailable(port: number): Promise<boolean> {
  // Try to bind exclusively; close immediately. This is a best-effort check
  // used only for diagnostics, never as the allocation mechanism.
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

function readJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export function createPortProcessManager(options: PortProcessManagerOptions): PortProcessManager {
  const dataDir = options.dataDir;
  const now = options.now ?? defaultNow;
  const allocatePortFn = options.allocatePortFn ?? defaultAllocatePort;
  const isAliveFn = options.isAliveFn ?? defaultIsAlive;
  // Liveness only by default: Node cannot read a process's start time, so `startMs` is null here and the start-time
  // comparisons below apply to injected callers. Whether a live pid is still the registered process is answered by
  // the ownership boundary (which reads the real creation time), in the paths that can await it.
  const getProcessInfoFn = options.getProcessInfoFn
    ?? ((pid: number): ProcessInfo => ({ pid, alive: isAliveFn(pid), startMs: null, commandLine: null }));
  const selfPid = options.selfPid ?? process.pid;
  const killFn = options.killFn ?? defaultKill;
  const readFileFn = options.readFileFn ?? ((p: string) => fs.readFileSync(p, 'utf8'));
  const writeFileFn = options.writeFileFn ?? ((p: string, c: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c, 'utf8'); });
  const existsFn = options.existsFn ?? ((p: string) => fs.existsSync(p));
  const fetchFn = options.fetchFn ?? (async (url: string) => {
    const r = await fetch(url);
    return { ok: r.ok, status: r.status };
  });

  const registryPath = path.join(dataDir, REGISTRY_FILE);
  const tokenPath = path.join(dataDir, TOKEN_FILE);

  // Ownership token: a secret shared with child processes Pandesh spawns. A
  // process is "owned" only if its recorded token matches AND its start time
  // matches the recorded start time (guards against PID reuse).
  let ownershipToken = '';
  if (existsFn(tokenPath)) {
    try { ownershipToken = readFileFn(tokenPath).trim(); } catch { ownershipToken = ''; }
  }
  if (!ownershipToken) {
    ownershipToken = crypto.randomUUID();
    try { writeFileFn(tokenPath, ownershipToken); } catch { /* best effort */ }
  }

  // The shared ownership-verification boundary. It owns the durable provenance
  // ledger and is the ONLY thing allowed to authorize a termination.
  const ownershipBoundary = options.ownershipBoundary
    ?? createProcessOwnershipBoundary({
      dataDir,
      ownerToken: ownershipToken,
      ...(options.identityProvider ? { identityProvider: options.identityProvider } : {}),
    });

  function loadRegistry(): ManagedServiceRecord[] {
    if (!existsFn(registryPath)) return [];
    try {
      const parsed = readJsonSafe<ManagedServiceRecord[]>(readFileFn(registryPath), []);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }

  function saveRegistry(records: ManagedServiceRecord[]): boolean {
    try { writeFileFn(registryPath, JSON.stringify(records, null, 2)); return true; } catch { return false; }
  }

  let records: ManagedServiceRecord[] = loadRegistry();

  /**
   * Re-reads the registry from disk.
   *
   * The registry file is the shared truth between the Core process (which
   * registers itself and its children) and any other holder of this manager
   * (the governed capability the model reaches). Without this refresh, a
   * manager constructed BEFORE a service was registered keeps its empty
   * in-memory snapshot forever, and the model is told "no managed services"
   * while the Core is plainly running one. Every read therefore refreshes
   * first; every write saves the whole list back.
   */
  function refresh(): void {
    records = loadRegistry();
  }

  function findIndex(name: string): number {
    return records.findIndex((r) => r.name === name);
  }

  /** The same registration, not merely the same name: a service registered again while a check was awaited is a new one. */
  const sameRegistration = (a: ManagedServiceRecord, b: ManagedServiceRecord): boolean =>
    a.name === b.name && a.pid === b.pid && a.startedAt === b.startedAt && (a.registeredByPid ?? null) === (b.registeredByPid ?? null);
  /** Orphan evidence: the process that registered the service is recorded, is not this one, and is confirmed gone. */
  const isOrphan = (rec: ManagedServiceRecord): boolean => {
    const registrar = rec.registeredByPid ?? null;
    return registrar !== null && registrar !== selfPid && !isAliveFn(registrar);
  };

  /** After an awaited check: re-read the registry and change the record only if it is still the one that was checked. */
  /** Returns whether the change is on disk. A change that returns false is not made and nothing is written. */
  function updateIfSame(checked: ManagedServiceRecord, change: (current: ManagedServiceRecord) => void | false): boolean {
    refresh();
    const current = records.find((r) => sameRegistration(r, checked));
    if (!current) return false;
    if (change(current) === false) return false;
    if (saveRegistry(records)) return true;
    refresh();
    return false;
  }

  /** After awaited checks: drop exactly the registrations that were checked, keeping anything registered meanwhile. */
  function removeIfSame(checked: readonly ManagedServiceRecord[]): void {
    if (checked.length === 0) return;
    refresh();
    records = records.filter((r) => !checked.some((c) => sameRegistration(r, c)));
    saveRegistry(records);
  }

  const expectationOf = (rec: ManagedServiceRecord) => ({ creationTimeMs: rec.processStartMs, executablePath: rec.executable });
  const startMismatch = (rec: ManagedServiceRecord, info: ProcessInfo): boolean =>
    rec.processStartMs !== null && info.startMs !== null && info.startMs !== rec.processStartMs;
  const samePath = (a: string, b: string): boolean => {
    const norm = (value: string) => value.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    return norm(a) === norm(b);
  };
  /**
   * Is this record the registration this process made for itself at boot? Naming this pid is not enough: any
   * registration can name any pid. The record must agree with the ownership record trusted code wrote for this
   * process: same owner, same profile, same pid, same start time and same executable. A registration made through
   * the model-reachable tool carries no start time, so it cannot match.
   */
  function isOwnBootRegistration(rec: ManagedServiceRecord): boolean {
    if (rec.pid !== selfPid) return false;
    const boot = ownershipBoundary.ledger.get(selfPid);
    if (!boot || boot.pid !== selfPid || boot.ownerToken !== ownershipToken) return false;
    if (!boot.dataDir || !sameDataDir(boot.dataDir, dataDir)) return false;
    if (rec.processStartMs === null || boot.creationTimeMs === null) return false;
    if (Math.abs(rec.processStartMs - boot.creationTimeMs) > DEFAULT_CREATION_TIME_TOLERANCE_MS) return false;
    if (!rec.executable || !boot.executablePath || !samePath(rec.executable, boot.executablePath)) return false;
    return true;
  }
  /** The lifetime trusted code recorded for this pid in this profile's ledger; nothing else is evidence of one. */
  const lifetimeOf = (pid: number): ProcessLifetime | undefined => {
    const entry = ownershipBoundary.ledger.get(pid);
    if (!entry || entry.ownerToken !== ownershipToken || !entry.dataDir || !sameDataDir(entry.dataDir, dataDir)) return undefined;
    return entry.lifetime;
  };
  /**
   * May the bulk orphan sweep end this launch? Only a task launch, or a launch recorded before lifetimes existed.
   * Session, persistent and any value this build does not know are kept.
   */
  const sweepEligible = (launch: OwnershipProvenance): boolean => launch.lifetime === undefined || launch.lifetime === 'task';
  const sameLaunch = (a: OwnershipProvenance, b: OwnershipProvenance): boolean => JSON.stringify(a) === JSON.stringify(b);
  const SELF_REASON = 'this is the running Core itself; it stops through its own shutdown, never from here';

  const manager: PortProcessManager = {
    dataDir,
    ownershipToken,
    ownershipEnv() {
      return { KARKEDIKHA_MANAGED_SERVICE_TOKEN: ownershipToken };
    },
    async allocatePort() {
      return allocatePortFn();
    },
    async isPortAvailable(port: number) {
      if (port <= 0 || port > 65535) return false;
      return defaultIsPortAvailable(port).then((v) => v).catch(() => false);
    },
    register(service) {
      refresh();
      const nowIso = new Date(now()).toISOString();
      const owned = service.ownedByPandesh ?? (service.pid !== null);
      const startMs = service.processStartMs ?? (service.pid !== null ? (getProcessInfoFn(service.pid).startMs ?? null) : null);
      const record: ManagedServiceRecord = {
        name: service.name,
        port: service.port,
        pid: service.pid,
        processStartMs: startMs,
        ownedByPandesh: owned,
        ownershipToken,
        executable: service.executable ?? null,
        healthUrl: service.healthUrl ?? null,
        status: 'starting',
        startedAt: nowIso,
        lastHeartbeat: null,
        lastError: null,
        registeredByPid: selfPid,
      };
      const idx = findIndex(service.name);
      if (idx >= 0) records[idx] = record;
      else records.push(record);
      saveRegistry(records);
      return record;
    },
    unregister(name: string) {
      refresh();
      const idx = findIndex(name);
      if (idx < 0) return false;
      records.splice(idx, 1);
      saveRegistry(records);
      return true;
    },
    get(name: string) {
      refresh();
      return records.find((r) => r.name === name);
    },
    list() {
      refresh();
      return records.map((r) => ({ ...r }));
    },
    async healthCheck(name: string) {
      refresh();
      const found = records.find((r) => r.name === name);
      if (!found) return { healthy: false, reason: 'service not registered' };
      const rec = { ...found };
      const settle = <R extends { healthy: boolean; reason?: string; ownership?: OwnershipCheck }>(status: ServiceStatus, lastError: string | null, result: R): R => {
        updateIfSame(rec, (current) => {
          current.status = status;
          current.lastError = lastError;
          if (status === 'healthy') current.lastHeartbeat = new Date(now()).toISOString();
        });
        return result;
      };
      const gone = (reason: string) => settle('stopped', reason, { healthy: false, reason });

      // The process: stopped only when confirmed gone or confirmed replaced. Ownership that cannot be proven
      // (no provenance, another owner, identity unreadable) is reported, and says nothing about health.
      let ownership: OwnershipCheck | undefined;
      if (rec.pid !== null) {
        const info = getProcessInfoFn(rec.pid);
        if (!info.alive) return gone('process not alive');
        if (startMismatch(rec, info)) return gone('PID reused by a different process');
        if (rec.pid === selfPid) {
          // This process is alive by definition, so there is nothing to look up. Only the registration this process
          // made for itself at boot is verified; any other record that names this pid stays a claim.
          ownership = isOwnBootRegistration(rec) ? 'verified' : 'unverified';
        } else {
          const verdict = await ownershipBoundary.verify(rec.pid, expectationOf(rec));
          if (verdict.code === 'not_alive') return gone('process not alive');
          if (verdict.code === 'pid_reused') return gone('PID reused by a different process');
          ownership = verdict.verified ? 'verified' : 'unverified';
        }
      }
      const withOwnership = ownership ? { ownership } : {};

      // The health address: it says whether something answers there, nothing about who.
      if (rec.healthUrl) {
        try {
          const r = await fetchFn(rec.healthUrl);
          if (r.ok) return settle('healthy', null, { healthy: true, ...withOwnership });
          const reason = `health endpoint returned ${r.status}`;
          return settle('stalled', reason, { healthy: false, reason, ...withOwnership });
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          return settle('stalled', reason, { healthy: false, reason, ...withOwnership });
        }
      }
      // No health address. A record without a pid, or a pid confirmed as the registered process, counts as healthy.
      if (rec.pid === null || ownership === 'verified') return settle('healthy', null, { healthy: true, ...withOwnership });
      // A live pid that cannot be confirmed and nothing to probe: health is not established either way.
      const reason = 'a process with the registered pid is running, but it could not be confirmed as the registered service and no health address is recorded';
      return settle('unknown', reason, { healthy: false, reason, ...withOwnership });
    },
    async verifyOwned(name: string) {
      refresh();
      const rec = records.find((r) => r.name === name);
      if (!rec) return { verified: false, code: 'not_registered', reason: 'service not registered' };
      if (!rec.ownedByPandesh || rec.pid === null) return { verified: false, code: 'not_owned', reason: 'no process started by Pandesh is recorded for this service' };
      // Gone is gone whatever the ledger says: the boundary looks at provenance first and would answer about that instead.
      if (!getProcessInfoFn(rec.pid).alive) return { verified: false, code: 'not_alive', reason: `pid ${rec.pid} is not running` };
      const verdict = await ownershipBoundary.verify(rec.pid, expectationOf(rec));
      return { verified: verdict.verified, code: verdict.code, reason: verdict.reason };
    },
    recordOwnership(input) {
      const written = ownershipBoundary.recordLaunch({
        pid: input.pid,
        creationTimeMs: input.creationTimeMs ?? null,
        spawnedAtMs: input.spawnedAtMs ?? null,
        executablePath: input.executablePath ?? null,
        source: input.source,
        ...(input.lifetime ? { lifetime: input.lifetime } : {}),
      });
      // The whole record as it was written: pid, owner, profile, both times, executable, source and lifetime.
      const stored = ownershipBoundary.ledger.get(input.pid);
      return stored !== null && sameLaunch(stored, written);
    },
    pruneLaunchRecords() {
      return ownershipBoundary.pruneStale({ isAliveFn: isAliveFn });
    },
    async stopLaunched(pid: number) {
      if (pid === selfPid) return { stopped: false, reason: SELF_REASON };
      if (lifetimeOf(pid) !== 'session') return { stopped: false, reason: `pid ${pid} has no session launch record of this profile` };
      const result = await ownershipBoundary.terminate({ pid, killFn });
      return { stopped: result.terminated, reason: result.reason };
    },
    sessionServices() {
      refresh();
      const out: Array<{ name: string; port: number; pid: number }> = [];
      for (const rec of records) {
        if (!rec.ownedByPandesh || rec.pid === null || rec.pid === selfPid) continue;
        if (lifetimeOf(rec.pid) !== 'session' || !isAliveFn(rec.pid)) continue;
        out.push({ name: rec.name, port: rec.port, pid: rec.pid });
      }
      return out;
    },
    async reclaimSessionServices() {
      refresh();
      const reclaimed: string[] = [];
      const left: Array<{ name: string; reason: string }> = [];
      for (const rec of records.map((r) => ({ ...r }))) {
        if (!rec.ownedByPandesh || rec.pid === null || rec.pid === selfPid) continue;
        if ((rec.registeredByPid ?? null) === selfPid || lifetimeOf(rec.pid) !== 'session') continue;
        if (!isOrphan(rec)) { left.push({ name: rec.name, reason: 'the Core that registered it is not confirmed gone' }); continue; }
        if (!isAliveFn(rec.pid)) continue;
        const verdict = await ownershipBoundary.verify(rec.pid, expectationOf(rec));
        if (!verdict.verified) { left.push({ name: rec.name, reason: verdict.reason }); continue; }
        // The check above was awaited. The record is changed only if it is still the registration that was checked,
        // still registered by a Core that is gone, and still recorded as a session service.
        let attempted = false;
        const saved = updateIfSame(rec, (current) => {
          if (current.pid === null || !isOrphan(current) || lifetimeOf(current.pid) !== 'session') return false;
          current.registeredByPid = selfPid;
          attempted = true;
        });
        if (saved) reclaimed.push(rec.name);
        else left.push({ name: rec.name, reason: attempted ? 'the take-over could not be saved' : 'the registration changed while it was being checked' });
      }
      return { reclaimed, left };
    },
    async stopOwned(name: string) {
      refresh();
      const found = records.find((r) => r.name === name);
      if (!found) return { stopped: false, reason: 'service not registered' };
      const rec = { ...found };
      if (!rec.ownedByPandesh) return { stopped: false, reason: 'service is not owned by Pandesh' };
      if (rec.pid === null) return { stopped: false, reason: 'no PID recorded' };
      if (rec.pid === selfPid) return { stopped: false, reason: SELF_REASON };
      // The ownership boundary verifies provenance, creation time and
      // executable path before anything is killed. A stored flag is not
      // evidence and a recycled PID is refused.
      const result = await ownershipBoundary.terminate({ pid: rec.pid, expectation: expectationOf(rec), killFn });
      if (result.terminated) {
        removeIfSame([rec]);
        return { stopped: true };
      }
      // A record whose target is gone, reused, or never ours is stale: drop
      // it so it can never be acted on again. A transient identity failure
      // keeps the record, because the target may still be ours.
      if (STALE_VERDICT_CODES.has(result.verdict.code)) removeIfSame([rec]);
      return { stopped: false, reason: result.reason };
    },
    /**
     * Removes records whose process is confirmed gone or confirmed replaced; nothing is killed for that.
     * With `killOrphans`, a live process is ended only when all of these hold: it is not this process, its ownership
     * is proven, and there is evidence it is an orphan: the process that registered it is recorded, is not this one,
     * and is no longer running. Being ours is not being orphaned: a service this Core is running is ours and in use.
     */
    async cleanupOrphans(options) {
      refresh();
      const killOrphans = options?.killOrphans === true;
      const result: CleanupResult = { removed: [], killed: [], kept: [], errors: [], refused: [], notOrphans: [] };
      const drop: ManagedServiceRecord[] = [];
      for (const rec of records.map((r) => ({ ...r }))) {
        if (!rec.ownedByPandesh || rec.pid === null) { result.kept.push(rec.name); continue; }
        const info = getProcessInfoFn(rec.pid);
        if (!info.alive || startMismatch(rec, info)) { result.removed.push(rec.name); drop.push(rec); continue; }
        if (rec.pid === selfPid) { result.kept.push(rec.name); continue; }
        const verdict = await ownershipBoundary.verify(rec.pid, expectationOf(rec));
        if (verdict.code === 'not_alive' || verdict.code === 'pid_reused') { result.removed.push(rec.name); drop.push(rec); continue; }
        if (!killOrphans) { result.kept.push(rec.name); continue; }
        if (!verdict.verified) {
          result.refused.push(rec.name);
          result.errors.push(`refused to kill ${rec.name} (pid ${rec.pid}): ${verdict.reason}`);
          continue;
        }
        // Not for a bulk sweep. A persistent service is meant to outlive the Pandesh that started it. A session
        // service whose Core is gone is waiting to be taken over by the next one, and a dead Core says nothing about
        // work the service still has queued. Each can still be stopped by name.
        // Decided from the launch record the verification itself used, never from a separate read: a ledger read
        // that fails looks like "no record", and "no record" must not read as "no lifetime".
        const launch = verdict.provenance;
        if (!launch || !sweepEligible(launch)) { result.kept.push(rec.name); continue; }
        if (!isOrphan(rec)) { result.notOrphans.push(rec.name); continue; }
        // The boundary reads the process identity once more, which takes time: a new Core may register this same
        // live process meanwhile. So the last word is here, in the kill callback the boundary calls synchronously
        // after verifying: the registry is read again and the kill happens only if this is still the registration
        // that was checked and it is still an orphan. Changed or uncertain means no kill.
        let changed = false;
        const termination = await ownershipBoundary.terminate({
          pid: rec.pid,
          expectation: expectationOf(rec),
          killFn: (pid) => {
            refresh();
            const current = records.find((r) => sameRegistration(r, rec));
            if (!current || !isOrphan(current)) { changed = true; return 'declined'; }
            // The launch record, read once more: it must be there, readable and exactly the one that was verified.
            const fresh = ownershipBoundary.ledger.get(pid);
            if (!fresh || !sameLaunch(fresh, launch) || !sweepEligible(fresh)) { changed = true; return 'declined'; }
            return killFn(pid);
          },
        });
        if (termination.terminated) { result.killed.push(rec.name); drop.push(rec); continue; }
        if (changed) { result.notOrphans.push(rec.name); continue; }
        result.refused.push(rec.name);
        result.errors.push(`refused to kill ${rec.name} (pid ${rec.pid}): ${termination.reason}`);
      }
      removeIfSame(drop);
      return result;
    },
    /**
     * Drops records whose pid is not running. Synchronous and cheap on purpose: it runs in every constructor (Core
     * boot, the host's stop path). It cannot tell a reused pid from the registered process; healthCheck and
     * cleanupOrphans can, because they may await the ownership boundary.
     */
    reconcile() {
      refresh();
      const reused: string[] = [];
      const stale: string[] = [];
      const survivors: ManagedServiceRecord[] = [];
      for (const rec of records) {
        if (rec.pid === null) { survivors.push(rec); reused.push(rec.name); continue; }
        const info = getProcessInfoFn(rec.pid);
        if (!info.alive) { stale.push(rec.name); continue; }
        if (startMismatch(rec, info)) { stale.push(rec.name); continue; }
        survivors.push(rec);
        reused.push(rec.name);
      }
      records = survivors;
      saveRegistry(records);
      return { reused, stale };
    },
    ownershipProofMatches(record, info) {
      if (!info.alive) return false;
      if (record.processStartMs !== null && info.startMs !== null && info.startMs !== record.processStartMs) return false;
      if (record.executable && info.executablePath) {
        const normalize = (value: string) => value.trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
        if (normalize(record.executable) !== normalize(info.executablePath)) return false;
      }
      return true;
    },
  };

  // Best-effort reconcile on construction.
  try { manager.reconcile(); } catch { /* ignore */ }

  return manager;
}
