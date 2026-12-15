import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { resolveDataDir, resolvePaths } from '../../core/env/dataDir';
import { maintainLogs } from '../../core/platform/logRotation';
import { readDiscoveryRecord, type DiscoveryRecord } from '../../core/discovery/record';
import { CORE_API_VERSION, type CoreInfo } from '../../core/shared/wireTypes';
import { hashCoreBundle } from '../../core/runtime/coreBundle';
import { coreServesDataDir, discardForeignDiscoveryRecord, lifecycleAddress, probeCoreInfo } from './coreOwnership';

const STARTUP_TIMEOUT_MS = 10_000;
/** D6: boot reconciliation can take longer than 10 s on a large profile; while the spawned Core is still alive the launcher keeps waiting up to this long instead of reporting "unavailable" for a Core that is about to come up. */
const STARTUP_ALIVE_TIMEOUT_MS = 60_000;
const PROBE_TIMEOUT_MS = 2_000;
const POLL_INTERVAL_MS = 150;
const SHUTDOWN_WAIT_TIMEOUT_MS = 8_000;

/**
 * The Cores this host process started and can still see exit: one entry per live child, removed when that child exits.
 * A shutdown request is remembered ON the child's entry, so it cannot outlive the child or pass to a later process that
 * gets the same pid. A Core this process did not start has no entry: its exit is never seen here, so nothing is kept for it.
 */
interface ObservedCore { instanceId?: string; intent?: { at: number; accepted: boolean } }
const observedCores = new Map<number, ObservedCore>();
const SHUTDOWN_INTENT_MAX_AGE_MS = 120_000;

/**
 * Registers a child this process started. Returns the entry and the function that, at the child's exit, removes the
 * entry and says whether the exit was a requested one. Exported for tests.
 */
export function observeCoreChild(pid: number): { core: ObservedCore; describeExit: (now?: number) => string } {
  const core: ObservedCore = {};
  observedCores.set(pid, core);
  return {
    core,
    describeExit: (now = Date.now()) => {
      if (observedCores.get(pid) === core) observedCores.delete(pid);
      const intent = core.intent;
      if (!intent) return 'expected=no (no accepted shutdown request from this host)';
      const age = `${Math.round((now - intent.at) / 1000)}s`;
      if (now - intent.at > SHUTDOWN_INTENT_MAX_AGE_MS) return `expected=unknown (request expired: this host asked for a shutdown ${age} earlier)`;
      return intent.accepted
        ? `expected=yes (the Core accepted this host's shutdown request ${age} earlier)`
        : `expected=unknown (this host sent a shutdown request ${age} earlier and saw no answer)`;
    },
  };
}

/**
 * Call before sending the authenticated shutdown request. Returns the function to call with the Core's answer
 * (accepted or refused); it changes only this request, on the child it was made for. For a Core this process did not
 * start, or one whose confirmed instance is another, nothing is remembered. `at` is for tests.
 */
export function noteCoreShutdownRequest(pid: number, instanceId: string | undefined, at: number = Date.now()): (accepted: boolean) => void {
  const core = observedCores.get(pid);
  if (!core || (core.instanceId !== undefined && instanceId !== undefined && core.instanceId !== instanceId)) return () => undefined;
  const intent = { at, accepted: false };
  core.intent = intent;
  return (accepted) => {
    if (core.intent !== intent) return; // a newer request replaced this one
    if (accepted) intent.accepted = true;
    else core.intent = undefined;
  };
}

export type LauncherOutcome =
  | { state: 'connected'; baseUrl: string; info: CoreInfo }
  | { state: 'incompatible'; detail: string; info: CoreInfo }
  | { state: 'authentication_failed'; detail: string }
  | { state: 'database_failed'; detail: string }
  | { state: 'unavailable'; detail: string };

export interface CoreLauncherOptions {
  /** Absolute path to the esbuild-bundled Core entry point shipped inside this extension (out-core/core.js). */
  corePath: string;
  /** The bearer token this extension holds (shared across windows for the same OS user). */
  token: string;
  /** This extension's own bundled Core version, used for the "safe replacement after upgrade" comparison. */
  bundledCoreVersion: string;
  /** Overridable for tests; defaults to the real OS-appropriate data dir. */
  dataDir?: string;
  log?: (message: string) => void;
  searxngUrl?: string;
  /**
   * Extra environment for the Core child. Required token/data-dir keys always
   * win over this map so a caller cannot overwrite credentials.
   */
  extraEnv?: Record<string, string>;
  /**
   * Executable used to spawn Core. Defaults to `process.execPath`. Desktop
   * hosts whose Electron Node is older than Core's `node:sqlite` requirement
   * pass a Node 22+ binary here.
   */
  nodeExecutable?: string;
}

function probeCore(port: number, token: string, timeoutMs: number): Promise<
  { ok: true; info: CoreInfo } | { ok: false; reason: 'unreachable' | 'unauthenticated' | 'error' }
> {
  return probeCoreInfo(port, token, timeoutMs);
}

export type ExistingCoreDecision =
  | 'connect'
  | 'replace'
  | 'incompatible-api'
  | 'incompatible-busy';

export function decideExistingCoreReuse(input: {
  clientApiVersion: number;
  runningApiVersion: number;
  bundledCoreVersion: string;
  runningCoreVersion: string;
  bundledBundleHash?: string;
  runningBundleHash?: string;
  busy: boolean;
}): ExistingCoreDecision {
  if (input.runningApiVersion !== input.clientApiVersion) {
    return isNewerVersion(input.bundledCoreVersion, input.runningCoreVersion)
      ? 'replace'
      : 'incompatible-api';
  }
  // A valid newer running Core with matching API version must never be downgraded.
  if (isNewerVersion(input.runningCoreVersion, input.bundledCoreVersion)) {
    return 'connect';
  }
  const outdated = Boolean(input.bundledBundleHash) && input.bundledBundleHash !== input.runningBundleHash;
  if (!outdated) return 'connect';
  return input.busy ? 'incompatible-busy' : 'replace';
}

function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (v: string) => v.split('.').map((n) => Number(n) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Discovers, health-probes, launches, and — only in the narrow
 * post-VSIX-upgrade case — replaces the KarkeDikha Core. Never force-kills a
 * process: the only shutdown path is the authenticated
 * `POST /v1/core/shutdown` endpoint. If that doesn't complete in time, this
 * surfaces a diagnostic rather than sending a signal to an arbitrary PID —
 * per M31 security requirements, we never terminate a process based on PID
 * alone.
 */
export class CoreLauncher {
  private readonly dataDir: string;
  private readonly paths: ReturnType<typeof resolvePaths>;

  constructor(private readonly options: CoreLauncherOptions) {
    this.dataDir = options.dataDir ?? resolveDataDir();
    this.paths = resolvePaths(this.dataDir);
  }

  private log(message: string): void {
    this.options.log?.(message);
  }

  /** Explicit user-invoked restart (the "Restart KarkeDikha Core" command): unconditionally shuts down a reachable Core and relaunches, regardless of version match. */
  async restartCore(): Promise<LauncherOutcome> {
    const existing = readDiscoveryRecord(this.paths.discoveryRecordPath);
    if (existing) {
      const probe = await probeCore(existing.port, this.options.token, PROBE_TIMEOUT_MS);
      if (probe.ok && !coreServesDataDir(probe.info, this.dataDir)) {
        // The record was copied from another profile: that Core is not ours to restart.
        this.forgetForeignRecord(existing, probe.info);
      } else if (probe.ok) {
        const replaced = await this.authorizedReplace(existing, probe.info);
        if (!replaced) {
          return { state: 'unavailable', detail: 'Core did not shut down in time for restart' };
        }
      } else if (probe.reason === 'unauthenticated') {
        return { state: 'authentication_failed', detail: 'cannot restart: a running Core rejected our credentials' };
      }
      // unreachable: fall through and just spawn fresh, same as ensureCoreRunning.
    }
    return this.spawnAndWait();
  }

  async ensureCoreRunning(): Promise<LauncherOutcome> {
    const existing = readDiscoveryRecord(this.paths.discoveryRecordPath);
    if (existing) {
      const outcome = await this.evaluateExisting(existing);
      if (outcome) return outcome;
      // evaluateExisting returns undefined only when it performed an authorized replace and we
      // should fall through to a fresh spawn below.
    }
    return this.spawnAndWait();
  }

  /** Returns a terminal outcome, or undefined if it replaced the Core and the caller should spawn fresh. */
  private async evaluateExisting(record: DiscoveryRecord): Promise<LauncherOutcome | undefined> {
    const probe = await probeCore(record.port, this.options.token, PROBE_TIMEOUT_MS);

    if (probe.ok && !coreServesDataDir(probe.info, this.dataDir)) {
      // A copied profile (backup, restore, upgrade rehearsal) still names the
      // original profile's live Core, and the copied token opens it. Attaching
      // would read and write the ORIGINAL profile's data; this profile needs
      // its own Core instead.
      this.forgetForeignRecord(record, probe.info);
      return undefined;
    }

    if (probe.ok) {
      const decision = decideExistingCoreReuse({
        clientApiVersion: CORE_API_VERSION,
        runningApiVersion: probe.info.apiVersion,
        bundledCoreVersion: this.options.bundledCoreVersion,
        runningCoreVersion: probe.info.coreVersion,
        bundledBundleHash: hashCoreBundle(this.options.corePath),
        runningBundleHash: probe.info.bundleHash,
        busy: probe.info.busy === true,
      });
      if (decision === 'connect') {
        this.log(`Core in use: pid=${record.pid} port=${record.port} instance=${probe.info.instanceId}; already running, not started by this launch, so its exit will not be recorded here`);
        return { state: 'connected', baseUrl: `http://127.0.0.1:${record.port}`, info: probe.info };
      }
      if (decision === 'incompatible-api') {
        return {
          state: 'incompatible',
          detail: `Core apiVersion ${probe.info.apiVersion} is incompatible with this client's ${CORE_API_VERSION}`,
          info: probe.info,
        };
      }
      if (decision === 'incompatible-busy') {
        return {
          state: 'incompatible',
          detail: `running Core build ${probe.info.bundleHash ?? 'unknown'} is outdated but busy; not replacing active work`,
          info: probe.info,
        };
      }
      this.log(`replacing outdated Core ${probe.info.coreVersion} hash=${probe.info.bundleHash ?? 'unknown'} with bundled ${this.options.bundledCoreVersion} hash=${hashCoreBundle(this.options.corePath) ?? 'unknown'}`);
      const replaced = await this.authorizedReplace(record, probe.info);
      if (!replaced) {
        return { state: 'unavailable', detail: 'failed to replace an older, incompatible Core' };
      }
      return undefined;
    }

    if (probe.reason === 'unauthenticated') {
      // A healthy Core exists but our token doesn't match it. Per M31 §5, this must NOT trigger
      // spawning a second Core — surface the failure and let the user decide (e.g. manual restart).
      return { state: 'authentication_failed', detail: 'a running Core rejected our credentials' };
    }

    // Unreachable: the discovery record is stale (dead process, or a Core that crashed without
    // cleaning up). The Core's own singleton acquisition (lock file + DB claim) is authoritative
    // and safe to race against — we simply attempt a fresh spawn below.
    this.log(`existing discovery record at port ${record.port} is unreachable; will attempt a fresh spawn`);
    return undefined;
  }

  /** Logs and drops a discovery record proven to describe another profile's Core. That Core is left untouched. */
  private forgetForeignRecord(record: DiscoveryRecord, info: CoreInfo): void {
    this.log(
      `discovery record names Core ${info.instanceId} on port ${record.port}, which serves a different profile; `
      + 'not attaching to it and leaving it running (the record was copied with this profile)',
    );
    discardForeignDiscoveryRecord(this.dataDir, record);
  }

  /** Authenticated shutdown of a *confirmed* Core instance, then waits for it to actually exit. Never sends an OS signal. */
  private async authorizedReplace(record: DiscoveryRecord, info: CoreInfo): Promise<boolean> {
    const answered = noteCoreShutdownRequest(record.pid, record.instanceId);
    try {
      const res = await fetch(`http://127.0.0.1:${record.port}/v1/core/shutdown`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `upgrade-replace-${record.instanceId}`,
          'X-Client-Id': 'core-launcher',
        },
        // The Core refuses (409) a shutdown that names another instance or profile.
        body: JSON.stringify(lifecycleAddress(info, this.dataDir)),
      });
      const accepted = res.ok || res.status === 202;
      answered(accepted);
      if (!accepted) return false;
    } catch {
      return false;
    }

    const deadline = Date.now() + SHUTDOWN_WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const current = readDiscoveryRecord(this.paths.discoveryRecordPath);
      if (!current || current.instanceId !== record.instanceId) return true;
      await sleep(POLL_INTERVAL_MS);
    }
    this.log(`Core instance ${record.instanceId} did not shut down within ${SHUTDOWN_WAIT_TIMEOUT_MS}ms`);
    return false;
  }

  private async spawnAndWait(): Promise<LauncherOutcome> {
    // Core's own console.log/console.error output (startup diagnostics,
    // per-request failures such as a local-transcription exception caught
    // and logged before being recorded as durable `localProcessingCapability:
    // 'failed'` evidence) must remain inspectable after a packaged run —
    // silently discarding it via stdio:'ignore' turned a real bug into an
    // unobservable one during acceptance debugging. Redirect to a bounded,
    // append-mode log file under the data dir instead of piping into this
    // process (which would require us to stay alive to drain it; Core is
    // meant to keep running detached after the launcher returns).
    let stdioTargets: childProcess.StdioOptions = 'ignore';
    let logFd: number | undefined;
    try {
      const logDir = path.join(this.dataDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const logPath = path.join(logDir, 'core.log');
      maintainLogs([logPath]); // a Core that is about to start has no log open: rotate by size, drop logs over 7 days old
      logFd = fs.openSync(logPath, 'a');
      stdioTargets = ['ignore', logFd, logFd];
    } catch (err) {
      this.log(`Failed to open Core log file, falling back to discarding Core stdio: ${(err as Error).message}`);
    }

    const nodeExecutable = this.options.nodeExecutable ?? process.execPath;
    const runAsElectronNode = path.basename(nodeExecutable).toLowerCase().includes('electron')
      || (nodeExecutable === process.execPath && Boolean(process.versions.electron));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.options.extraEnv,
      KARKEDIKHA_CORE_TOKEN: this.options.token,
      KARKEDIKHA_DATA_DIR: this.dataDir,
      ...(this.options.searxngUrl ? { KARKEDIKHA_SEARXNG_URL: this.options.searxngUrl } : {}),
    };
    if (runAsElectronNode) env.ELECTRON_RUN_AS_NODE = '1';
    else delete env.ELECTRON_RUN_AS_NODE;
    const child = childProcess.spawn(nodeExecutable, [this.options.corePath], {
      env,
      detached: true,
      stdio: stdioTargets,
      windowsHide: true,
    });
    child.unref();
    // The child holds its own copy of the log handle; this process's copy is no longer needed.
    if (logFd !== undefined) { try { fs.closeSync(logFd); } catch { /* already closed */ } }

    const startedAt = Date.now();
    const deadline = startedAt + STARTUP_TIMEOUT_MS;
    const aliveDeadline = startedAt + STARTUP_ALIVE_TIMEOUT_MS;
    let exited = false;
    let earlyExitCode: number | null = null;
    const spawnedPid = child.pid;
    const observed = spawnedPid === undefined ? undefined : observeCoreChild(spawnedPid);
    // One record for every exit of a Core this process started, for as long as this process lives (unref only stops
    // the child from keeping this process alive; the event still arrives). Recovery stays with the host's connection
    // handling: this listener records and does nothing else.
    child.once('exit', (code, signal) => {
      exited = true;
      earlyExitCode = code;
      this.log(
        `Core process exited: pid=${spawnedPid ?? 'unknown'} code=${code ?? 'none'} signal=${signal ?? 'none'} uptime=${Math.round((Date.now() - startedAt) / 1000)}s `
        + (observed ? observed.describeExit() : 'expected=no (no accepted shutdown request from this host)'),
      );
    });

    // Without this handler, a synchronous or asynchronous spawn failure (bad
    // executable path, EACCES from an AV-quarantined binary, ENOENT from a
    // corrupted VSIX extract) emits an unhandled `'error'` event that Node
    // silently drops here — the loop below would then just run out its full
    // STARTUP_TIMEOUT_MS and report the generic "did not become healthy"
    // message, with the actual cause never captured anywhere, including
    // core.log (the process never got far enough to write to it). Capture it
    // so the real cause is both logged and part of the returned outcome.
    let spawnError: NodeJS.ErrnoException | null = null;
    child.once('error', (err) => {
      spawnError = err as NodeJS.ErrnoException;
    });

    while (Date.now() < (exited ? deadline : aliveDeadline)) {
      if (spawnError !== null) {
        const err = spawnError as NodeJS.ErrnoException;
        // Full diagnostic (executable/corePath/cwd/code/errno/syscall) goes to
        // the Core log only — the returned outcome's `detail` is what reaches
        // the Setup panel UI verbatim via `coreRuntimeSummaryForState`, so it
        // stays a short, non-leaky pointer rather than a raw stack of paths.
        this.log(
          `Core process failed to spawn: ${err.message} (code=${err.code ?? 'unknown'}, errno=${err.errno ?? 'unknown'},`
          + ` syscall=${err.syscall ?? 'unknown'}, executable=${nodeExecutable}, corePath=${this.options.corePath}, cwd=${process.cwd()})`,
        );
        return { state: 'unavailable', detail: `Core failed to spawn (${err.code ?? err.message}). See KarkeDikha Core logs.` };
      }
      const record = readDiscoveryRecord(this.paths.discoveryRecordPath);
      if (record) {
        const probe = await probeCore(record.port, this.options.token, PROBE_TIMEOUT_MS);
        // Only a Core serving THIS directory counts: a record still copied from
        // another profile is not the Core we just started.
        if (probe.ok && coreServesDataDir(probe.info, this.dataDir)) {
          if (observed && record.pid === spawnedPid) observed.core.instanceId = probe.info.instanceId;
          this.log(
            record.pid === spawnedPid
              ? `Core started: pid=${record.pid} port=${record.port} instance=${probe.info.instanceId}`
              : `Core in use: pid=${record.pid} port=${record.port} instance=${probe.info.instanceId}; it is not the process this host started (pid=${spawnedPid ?? 'unknown'}), so its exit will not be recorded here`,
          );
          return { state: 'connected', baseUrl: `http://127.0.0.1:${record.port}`, info: probe.info };
        }
      }
      if (earlyExitCode !== null && earlyExitCode !== 0) {
        // The Core wrote WHY it gave up into its own log. Without that line
        // the operator (and the test) only sees "exited early with code 1",
        // which says nothing about the real cause.
        return { state: 'database_failed', detail: `Core process exited early with code ${earlyExitCode}${this.coreLogTail() ? `: ${this.coreLogTail()}` : ' (see Core logs)'}` };
      }
      await sleep(POLL_INTERVAL_MS);
    }
    return { state: 'unavailable', detail: `Core did not become healthy within ${Math.round((Date.now() - startedAt) / 1000)} s` };
  }

  /** The last lines of the Core's own log, for a failed start. */
  private coreLogTail(): string {
    try {
      const logPath = path.join(this.dataDir, 'logs', 'core.log');
      if (!fs.existsSync(logPath)) return '';
      const text = fs.readFileSync(logPath, 'utf8').trim();
      if (!text) return '';
      return text.split(/\r?\n/).slice(-3).join(' | ').slice(0, 400);
    } catch {
      return '';
    }
  }
}

export function defaultCorePath(extensionPath: string): string {
  return path.join(extensionPath, 'out-core', 'core.js');
}
