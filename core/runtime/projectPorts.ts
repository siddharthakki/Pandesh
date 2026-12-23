/**
 * Project Ports — one compact view of the folders Pandesh has been told
 * about, each with a persisted port assignment. This is deliberately a thin
 * layer over machinery that already exists and is already trusted:
 *
 *  - the shared managed-service registry and ownership-verification
 *    boundary (`./portManager.ts`) for Start/Stop and for proving that a
 *    listening port really is the process Pandesh started for a workload;
 *  - the same live-listener evidence the Software & Services screen reads
 *    (`./software/inventory.ts`'s `collectListeningPorts`) for "actual
 *    listener" and for conflict detection.
 *
 * Nothing here is reachable by a model or tool; every route that uses this
 * module is host-only (`core/api/projectPortsRoutes.ts`).
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { renameWithRetrySync } from '../platform/renameRetry';
import * as path from 'node:path';
import { believedNow, commitFile, diskState } from './fileCommit';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { createPandeshSecretFreeEnvironment } from '../security/childEnvironment';
import { createPortProcessManager, type ManagedServiceRecord, type PortProcessManager } from './portManager';
import { listLiveProcesses, type ProcessEntry } from './processTree';
import { collectListeningPorts, type ListeningPort } from './software/inventory';

export type WorkloadKind = 'dev' | 'compose' | 'inference';

/** How a workload's port is wired into its own launch configuration, for Change Port's preview/apply. A workload with no spec here never shows a Change Port control. */
export type LaunchConfigSpec =
  | { kind: 'env_file'; file: string; variable: string }
  | { kind: 'compose_file'; file: string; service: string; containerPort: number }
  | { kind: 'json_field'; file: string; field: string };

export interface LaunchCommand { command: string; args: string[] }

export interface ConfiguredWorkload {
  id: string;
  label: string;
  folder: string;
  kind: WorkloadKind;
  assignedPort: number;
  /** Null means Start/Stop is not offered for this entry: Pandesh does not know how to launch it. */
  launchCommand: LaunchCommand | null;
  /** Null means Change Port is not offered: Pandesh has no file it knows how to edit for this entry. */
  launchConfig: LaunchConfigSpec | null;
  /**
   * How long an instance Pandesh starts for this entry is meant to live: "session" (it belongs to the running
   * Pandesh; the default, and what an entry saved before this field means) or "persistent" (it keeps running
   * independently, by the person's explicit choice). Read when the workload is started and written into that
   * launch's record: changing it here never changes an instance that is already running.
   */
  lifetime?: WorkloadLifetime;
  createdAt: string;
  updatedAt: string;
}

export type WorkloadLifetime = 'session' | 'persistent';

export interface ProjectPortsRange { start: number; end: number }

export interface ProjectPortsConfig {
  range: ProjectPortsRange;
  workloads: ConfiguredWorkload[];
}

const CONFIG_FILE = 'project-ports.json';
const DEFAULT_RANGE: ProjectPortsRange = { start: 4100, end: 4999 };

function serviceNameFor(id: string): string { return `project-port:${id}`; }

/**
 * Build 291: the full path of a launch command ("powershell.exe", "uv", "node" → the file PATH resolves it to). The
 * ownership check compares the running process's real executable path with the one recorded at start; a bare name never
 * matched, so Stop and Restart refused the very process Pandesh had started (found live on Voice Studio, 2026-12-06).
 */
export function resolveExecutable(command: string, env: NodeJS.ProcessEnv, exists: (p: string) => boolean = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }): string {
  if (path.isAbsolute(command)) return command;
  if (/[\\/]/.test(command)) return command;
  const pathVar = env.PATH ?? env.Path ?? '';
  const exts = process.platform === 'win32'
    ? (path.extname(command) ? [''] : (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean))
    : [''];
  for (const dir of pathVar.split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext);
      if (exists(candidate)) return candidate;
    }
  }
  return command;
}

/** The configurable range sequential allocation draws from: `KARKEDIKHA_PROJECT_PORTS_RANGE="start-end"`, else a fixed default distinct from the production port and the scratch dev ports. */
export function defaultProjectPortsRange(env: NodeJS.ProcessEnv = process.env): ProjectPortsRange {
  const raw = env.KARKEDIKHA_PROJECT_PORTS_RANGE;
  const m = raw?.match(/^(\d+)\s*-\s*(\d+)$/);
  if (m) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (start > 0 && end >= start && end <= 65535) return { start, end };
  }
  return { ...DEFAULT_RANGE };
}

function readJsonSafe<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export function readProjectPortsConfig(dataDir: string, env: NodeJS.ProcessEnv = process.env): ProjectPortsConfig {
  let raw: string | null = null;
  try { raw = fs.readFileSync(path.join(dataDir, CONFIG_FILE), 'utf8'); } catch { raw = null; }
  const parsed = readJsonSafe<Partial<ProjectPortsConfig>>(raw, {});
  const range = parsed.range && Number.isFinite(parsed.range.start) && Number.isFinite(parsed.range.end)
    ? parsed.range
    : defaultProjectPortsRange(env);
  const workloads = Array.isArray(parsed.workloads) ? parsed.workloads : [];
  return { range, workloads };
}

export function writeProjectPortsConfig(dataDir: string, config: ProjectPortsConfig): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, CONFIG_FILE);
  const tmp = path.join(dataDir, `${CONFIG_FILE}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2));
  renameWithRetrySync(tmp, file);
}

/**
 * Sequential allocation from `range`, skipping ports already claimed by a
 * saved workload (`claimed`) and ports with an active listener right now
 * (`activeListeners`). `exclude`, when given, is always skipped too — Change
 * Port uses it to force the search past a workload's current port, so
 * "change" never "reallocates" the same port. Null means nothing is free.
 */
export function allocateSequentialPort(
  range: ProjectPortsRange,
  claimed: ReadonlySet<number>,
  activeListeners: ReadonlySet<number>,
  exclude?: number,
): number | null {
  for (let port = range.start; port <= range.end; port++) {
    if (port === exclude) continue;
    if (claimed.has(port) || activeListeners.has(port)) continue;
    return port;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Launch-config preview: pure, file-shaped edits                      */
/* ------------------------------------------------------------------ */

export interface LaunchConfigPreview { file: string; before: string; after: string; changed: boolean; summary: string }

function previewEnvFile(content: string, variable: string, newPort: number): Omit<LaunchConfigPreview, 'file'> {
  const pattern = new RegExp(`^${variable}=.*$`, 'm');
  const match = content.match(pattern);
  if (match) {
    const oldValue = match[0].slice(variable.length + 1);
    const after = content.replace(pattern, `${variable}=${newPort}`);
    return { before: content, after, changed: after !== content, summary: `${variable}: ${oldValue || '(empty)'} -> ${newPort}` };
  }
  const sep = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
  const after = `${content}${sep}${variable}=${newPort}\n`;
  return { before: content, after, changed: true, summary: `${variable}: (not set) -> ${newPort}` };
}

/**
 * A deliberately narrow, line-based scanner for standard 2-space-indented
 * `docker-compose.yml` — not a general YAML parser. It edits exactly one
 * port-mapping line's host part and leaves every other byte alone, which
 * matters for a "preview" people are asked to read before it is applied.
 * A file shaped differently than the convention below is reported, not
 * guessed at.
 */
function previewComposeFile(content: string, service: string, containerPort: number, newHostPort: number): Omit<LaunchConfigPreview, 'file'> {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r\n|\n/);
  const indentOf = (line: string): number => (line.match(/^[ \t]*/)?.[0] ?? '').length;
  const escaped = service.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const servicesIdx = lines.findIndex((l) => /^services:\s*$/.test(l));
  if (servicesIdx < 0) return { before: content, after: content, changed: false, summary: 'no "services:" section found' };

  const serviceLineIdx = lines.findIndex((l, i) => i > servicesIdx && new RegExp(`^  ${escaped}:\\s*$`).test(l));
  if (serviceLineIdx < 0) return { before: content, after: content, changed: false, summary: `service "${service}" not found` };

  let serviceEndIdx = lines.length;
  for (let i = serviceLineIdx + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    if (indentOf(lines[i]) <= 2) { serviceEndIdx = i; break; }
  }

  const portsLineIdx = lines.findIndex((l, i) => i > serviceLineIdx && i < serviceEndIdx && /^ {4}ports:\s*$/.test(l));
  if (portsLineIdx < 0) return { before: content, after: content, changed: false, summary: `service "${service}" has no ports list in this file` };

  let matchIdx = -1;
  let oldHost = '';
  for (let i = portsLineIdx + 1; i < serviceEndIdx; i++) {
    const line = lines[i];
    if (!/^ {6}-/.test(line)) break;
    const m = line.match(/^ {6}-\s*(["']?)(\d+):(\d+)(\/\w+)?\1\s*$/);
    if (m && Number(m[3]) === containerPort) { matchIdx = i; oldHost = m[2]; break; }
  }
  if (matchIdx < 0) return { before: content, after: content, changed: false, summary: `no port mapping to container port ${containerPort} found for service "${service}"` };

  const nextLine = lines[matchIdx].replace(/^( {6}-\s*(?:["']?))(\d+)(:)/, (_m, pre: string, _old: string, colon: string) => `${pre}${newHostPort}${colon}`);
  const nextLines = [...lines];
  nextLines[matchIdx] = nextLine;
  const after = nextLines.join(eol);
  return { before: content, after, changed: after !== content, summary: `${service}.ports: ${oldHost}:${containerPort} -> ${newHostPort}:${containerPort}` };
}

function previewJsonField(content: string, field: string, newPort: number): Omit<LaunchConfigPreview, 'file'> {
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(content) as Record<string, unknown>; } catch (err) {
    throw new Error(`launch config is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parts = field.split('.');
  let node = parsed;
  for (const key of parts.slice(0, -1)) {
    const next = node[key];
    if (typeof next !== 'object' || next === null) node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  const old = node[last];
  node[last] = newPort;
  const after = `${JSON.stringify(parsed, null, 2)}\n`;
  return { before: content, after, changed: true, summary: `${field}: ${old ?? '(not set)'} -> ${newPort}` };
}

/** The pure edit for one launch-config kind; never touches disk. */
export function previewLaunchConfigEdit(spec: LaunchConfigSpec, content: string, newPort: number): LaunchConfigPreview {
  if (spec.kind === 'env_file') return { file: spec.file, ...previewEnvFile(content, spec.variable, newPort) };
  if (spec.kind === 'compose_file') return { file: spec.file, ...previewComposeFile(content, spec.service, spec.containerPort, newPort) };
  return { file: spec.file, ...previewJsonField(content, spec.field, newPort) };
}

/* ------------------------------------------------------------------ */
/* Whose listener is it                                                  */
/* ------------------------------------------------------------------ */

/**
 * Is `pid` the process Pandesh started (`rootPid`) or one that process started, going by this process table?
 *
 * A launch command is often a launcher (powershell, uv, npm, cmd) and the listener is its child or grandchild, so
 * comparing the listener's pid with the started pid alone calls every such service a conflict. The walk goes up from
 * the listener and accepts a parent link only when both processes are in the table and the child was created no
 * earlier than its parent: a pid can be reused, and a process older than its "parent" was not started by it. A table
 * that lists a pid twice, a missing creation time or a missing root is "cannot tell", which is a no.
 *
 * The answer is a hint about what is on the port. It is never permission to stop anything: stopping goes through the
 * ownership boundary, which checks the started process itself.
 */
export function inStartedTree(rootPid: number, pid: number, table: readonly ProcessEntry[]): boolean {
  if (pid === rootPid) return true;
  const byPid = new Map<number, ProcessEntry>();
  for (const entry of table) {
    if (byPid.has(entry.pid)) return false;
    byPid.set(entry.pid, entry);
  }
  if (!byPid.has(rootPid)) return false;
  const seen = new Set<number>();
  let current = byPid.get(pid);
  while (current && !seen.has(current.pid)) {
    seen.add(current.pid);
    const parent = byPid.get(current.parentPid);
    if (!parent || current.createdMs === undefined || parent.createdMs === undefined || current.createdMs < parent.createdMs) return false;
    if (parent.pid === rootPid) return true;
    current = parent;
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Controller                                                            */
/* ------------------------------------------------------------------ */

export type WorkloadStatus = 'stopped' | 'running' | 'conflict';

export interface WorkloadView extends ConfiguredWorkload {
  actualListener: { port: number; pid: number; processName: string | null } | null;
  status: WorkloadStatus;
  supportsLifecycle: boolean;
  supportsChangePort: boolean;
}

export interface ConfigureWorkloadInput {
  id?: string;
  label: string;
  folder: string;
  kind: WorkloadKind;
  preferredPort?: number;
  launchCommand?: LaunchCommand | null;
  launchConfig?: LaunchConfigSpec | null;
  /** Left out by a caller that does not know the field: the saved choice is kept. */
  lifetime?: WorkloadLifetime;
}

export type ChangePortPreviewResult =
  | { ok: true; port: number; file: string; before: string; after: string; summary: string }
  | { ok: false; reason: string };

export type ChangePortApplyResult =
  | { ok: true; port: number }
  | { ok: false; reason: string; rolledBack: boolean };

export interface ProjectPortsController {
  list(): Promise<WorkloadView[]>;
  configure(input: ConfigureWorkloadInput): Promise<ConfiguredWorkload>;
  remove(id: string): void;
  start(id: string): Promise<{ started: boolean; reason?: string; port?: number }>;
  stop(id: string): Promise<{ stopped: boolean; reason?: string }>;
  restart(id: string, opts?: { waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> }): Promise<{ restarted: boolean; reason?: string; port?: number }>;
  previewChangePort(id: string, targetPort?: number): Promise<ChangePortPreviewResult>;
  applyChangePort(id: string, targetPort?: number): Promise<ChangePortApplyResult>;
}

export interface ProjectPortsDeps {
  dataDir: string;
  manager?: PortProcessManager;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Live TCP listeners right now. Defaults to the same read-only collector the Software & Services screen uses. */
  listListeners?: () => Promise<ListeningPort[]>;
  /** The live process table (pid, parent, creation time). Read only when a listener is not the started pid itself. */
  listProcesses?: () => Promise<ProcessEntry[]>;
  spawnFn?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;
  readFileFn?: (file: string) => string;
  writeFileFn?: (file: string, content: string) => void;
  existsFn?: (file: string) => boolean;
}

export function createProjectPortsController(deps: ProjectPortsDeps): ProjectPortsController {
  const dataDir = deps.dataDir;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const manager = deps.manager ?? createPortProcessManager({ dataDir });
  const listListeners = deps.listListeners ?? (() => collectListeningPorts({ dataDir }));
  const listProcesses = deps.listProcesses ?? listLiveProcesses;
  const spawnFn = deps.spawnFn ?? ((command, args, options) => nodeSpawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true, stdio: 'ignore' }));
  const readFileFn = deps.readFileFn ?? ((f: string) => fs.readFileSync(f, 'utf8'));
  const writeFileFn = deps.writeFileFn ?? ((f: string, c: string) => {
    // The person's own launch file: the version before is kept.
    const done = commitFile({ path: f, content: { bytes: Buffer.from(c, 'utf8') }, believed: believedNow(diskState(f)), intent: 'edit', order: { by: 'approval', namedLoss: true } });
    if (!done.ok) throw new Error(done.message);
  });
  const existsFn = deps.existsFn ?? ((f: string) => fs.existsSync(f));

  function load(): ProjectPortsConfig { return readProjectPortsConfig(dataDir, env); }
  function save(cfg: ProjectPortsConfig): void { writeProjectPortsConfig(dataDir, cfg); }
  function findOrThrow(cfg: ProjectPortsConfig, id: string): ConfiguredWorkload {
    const w = cfg.workloads.find((x) => x.id === id);
    if (!w) throw new Error(`no configured workload "${id}"`);
    return w;
  }

  async function listenersByPort(): Promise<Map<number, ListeningPort>> {
    const ports = await listListeners();
    const map = new Map<number, ListeningPort>();
    for (const p of ports) if (!map.has(p.port)) map.set(p.port, p);
    return map;
  }

  /** One process-table read per operation, and only if something asks for it. */
  function lazyProcessTable(): () => Promise<ProcessEntry[]> {
    let table: Promise<ProcessEntry[]> | null = null;
    return () => (table ??= listProcesses().catch(() => []));
  }

  /** Does this listener look like the workload's own process: the one Pandesh started for it, or one that process started? */
  async function looksLikeOurs(listener: ListeningPort, record: ManagedServiceRecord | undefined, table: () => Promise<ProcessEntry[]>): Promise<boolean> {
    if (!record || !record.ownedByPandesh || record.pid === null) return false;
    if (record.pid === listener.pid) return true;
    return inStartedTree(record.pid, listener.pid, await table());
  }

  async function viewOf(w: ConfiguredWorkload, listeners: Map<number, ListeningPort>, table: () => Promise<ProcessEntry[]>): Promise<WorkloadView> {
    const listener = listeners.get(w.assignedPort) ?? null;
    const record = manager.get(serviceNameFor(w.id));
    let status: WorkloadStatus;
    if (!listener) status = 'stopped';
    else if (await looksLikeOurs(listener, record, table)) status = 'running';
    else status = 'conflict';
    return {
      ...w,
      actualListener: listener ? { port: listener.port, pid: listener.pid, processName: listener.processName } : null,
      status,
      supportsLifecycle: w.launchCommand !== null,
      supportsChangePort: w.launchConfig !== null,
    };
  }

  async function list(): Promise<WorkloadView[]> {
    const cfg = load();
    const listeners = await listenersByPort();
    const table = lazyProcessTable();
    const views: WorkloadView[] = [];
    for (const w of cfg.workloads) views.push(await viewOf(w, listeners, table));
    return views;
  }

  async function configure(input: ConfigureWorkloadInput): Promise<ConfiguredWorkload> {
    const cfg = load();
    const listeners = await listenersByPort();
    const existing = input.id ? cfg.workloads.find((w) => w.id === input.id) : undefined;
    const claimed = new Set(cfg.workloads.filter((w) => w.id !== input.id).map((w) => w.assignedPort));
    const active = new Set(listeners.keys());
    let port: number;
    if (typeof input.preferredPort === 'number') {
      // An explicit port is the caller's own record of where this workload belongs (its current launch
      // config), so only another SAVED workload's claim on it is refused here. A live foreign listener on
      // it is not refused — that is exactly the conflict `list()` is for surfacing, not for hiding.
      if (claimed.has(input.preferredPort)) throw new Error(`port ${input.preferredPort} is already claimed by another configured workload`);
      port = input.preferredPort;
    } else {
      const allocated = allocateSequentialPort(cfg.range, claimed, active, existing?.assignedPort);
      if (allocated === null) throw new Error(`no free port in the configured range ${cfg.range.start}-${cfg.range.end}`);
      port = allocated;
    }
    const nowIso = new Date(now()).toISOString();
    const id = input.id ?? crypto.randomUUID();
    const idx = cfg.workloads.findIndex((w) => w.id === id);
    const workload: ConfiguredWorkload = {
      id,
      label: input.label,
      folder: input.folder,
      kind: input.kind,
      assignedPort: port,
      launchCommand: input.launchCommand ?? null,
      launchConfig: input.launchConfig ?? null,
      lifetime: input.lifetime ?? existing?.lifetime ?? 'session',
      createdAt: idx >= 0 ? cfg.workloads[idx].createdAt : nowIso,
      updatedAt: nowIso,
    };
    if (idx >= 0) cfg.workloads[idx] = workload; else cfg.workloads.push(workload);
    save(cfg);
    return workload;
  }

  function remove(id: string): void {
    const cfg = load();
    cfg.workloads = cfg.workloads.filter((w) => w.id !== id);
    save(cfg);
  }

  async function start(id: string): Promise<{ started: boolean; reason?: string; port?: number }> {
    const cfg = load();
    const workload = findOrThrow(cfg, id);
    const launchCommand = workload.launchCommand;
    if (!launchCommand) return { started: false, reason: 'this workload has no configured launch command' };
    // Recheck on launch: the registry's idea of "running" is only trusted
    // after it is compared against who is really listening right now.
    const before = await listenersByPort();
    const existingListener = before.get(workload.assignedPort) ?? null;
    const name = serviceNameFor(id);
    const record = manager.get(name);
    if (existingListener) {
      // "Already running" needs both: the listener looks like this workload's process (a hint from the process
      // table), and the process Pandesh started for it is confirmed to be that same process still.
      if (await looksLikeOurs(existingListener, record, lazyProcessTable()) && (await manager.verifyOwned(name)).verified) {
        return { started: true, port: workload.assignedPort, reason: 'already running' };
      }
      return {
        started: false,
        reason: `port ${workload.assignedPort} is already in use by ${existingListener.processName ?? 'another process'} (pid ${existingListener.pid}), not one Pandesh started for this workload`,
      };
    }
    // Nothing listens yet, but an earlier Start may still be coming up. It is not started a second time, and its
    // record is not overwritten: that record is the only way to stop it.
    if (record && record.ownedByPandesh && record.pid !== null) {
      const earlier = await manager.verifyOwned(name);
      if (earlier.verified) return { started: true, port: workload.assignedPort, reason: 'already started; no listener observed yet' };
      if (earlier.code !== 'not_alive' && earlier.code !== 'pid_reused') {
        return { started: false, reason: `an earlier start of this workload is still recorded (pid ${record.pid}) and could not be confirmed: ${earlier.reason}. Stop it first.` };
      }
    }
    let child: ChildProcess;
    const executable = resolveExecutable(launchCommand.command, env);
    try {
      child = spawnFn(executable, launchCommand.args, {
        cwd: workload.folder,
        env: createPandeshSecretFreeEnvironment(env, { PORT: String(workload.assignedPort) }),
      });
    } catch (err) {
      return { started: false, reason: `could not start: ${err instanceof Error ? err.message : String(err)}` };
    }
    const pid = child.pid;
    if (!pid) return { started: false, reason: 'the launched process has no process id' };
    manager.register({ name, port: workload.assignedPort, pid, ownedByPandesh: true, executable });
    // The lifetime is the entry's choice at this moment; this launch keeps it whatever the entry says later.
    manager.recordOwnership({ pid, spawnedAtMs: now(), source: `project-ports:${id}`, lifetime: workload.lifetime === 'persistent' ? 'persistent' : 'session' });
    // Verify ownership after bind: the port must now be listening as the
    // process Pandesh just started, not something else that raced it there.
    const after = await listenersByPort();
    const listener = after.get(workload.assignedPort) ?? null;
    if (!listener) return { started: true, port: workload.assignedPort, reason: 'started; no listener observed yet' };
    if (listener.pid === pid) return { started: true, port: workload.assignedPort };
    // A launcher's child holds the port: accepted when the process table shows it under the started process and
    // that started process is confirmed.
    if (inStartedTree(pid, listener.pid, await listProcesses().catch(() => [])) && (await manager.verifyOwned(name)).verified) {
      return { started: true, port: workload.assignedPort };
    }
    // Someone else holds the port. The process Pandesh just started is still running, so its record stays: dropping
    // it here would leave a process Pandesh started that nothing can stop.
    return { started: false, reason: `port ${workload.assignedPort} is listening as pid ${listener.pid}, which is not the process Pandesh started (pid ${pid}) or one started by it. The process Pandesh started is still recorded and can be stopped.` };
  }

  async function stop(id: string): Promise<{ stopped: boolean; reason?: string }> {
    const cfg = load();
    findOrThrow(cfg, id);
    return manager.stopOwned(serviceNameFor(id));
  }

  async function previewChangePort(id: string, targetPort?: number): Promise<ChangePortPreviewResult> {
    const cfg = load();
    const workload = findOrThrow(cfg, id);
    const launchConfig = workload.launchConfig;
    if (!launchConfig) return { ok: false, reason: 'this workload has no editable launch configuration' };
    const listeners = await listenersByPort();
    const claimed = new Set(cfg.workloads.filter((w) => w.id !== id).map((w) => w.assignedPort));
    const active = new Set(listeners.keys());
    let port: number;
    if (targetPort !== undefined) {
      if (claimed.has(targetPort) || active.has(targetPort)) return { ok: false, reason: `port ${targetPort} is already claimed or in use` };
      port = targetPort;
    } else {
      const allocated = allocateSequentialPort(cfg.range, claimed, active, workload.assignedPort);
      if (allocated === null) return { ok: false, reason: `no free port in the configured range ${cfg.range.start}-${cfg.range.end}` };
      port = allocated;
    }
    const file = path.join(workload.folder, launchConfig.file);
    if (!existsFn(file)) return { ok: false, reason: `launch config file not found: ${file}` };
    let before: string;
    try { before = readFileFn(file); } catch (err) { return { ok: false, reason: `could not read ${file}: ${err instanceof Error ? err.message : String(err)}` }; }
    let preview: LaunchConfigPreview;
    try { preview = previewLaunchConfigEdit(launchConfig, before, port); } catch (err) { return { ok: false, reason: err instanceof Error ? err.message : String(err) }; }
    return { ok: true, port, file, before: preview.before, after: preview.after, summary: preview.summary };
  }

  async function applyChangePort(id: string, targetPort?: number): Promise<ChangePortApplyResult> {
    const preview = await previewChangePort(id, targetPort);
    if (!preview.ok) return { ok: false, reason: preview.reason, rolledBack: false };
    try {
      writeFileFn(preview.file, preview.after);
    } catch (err) {
      return { ok: false, reason: `could not write ${preview.file}: ${err instanceof Error ? err.message : String(err)}`, rolledBack: false };
    }
    // Verify the write actually took before committing the new assignment;
    // any mismatch rolls the file back to exactly what it was.
    let readBack: string;
    try {
      readBack = readFileFn(preview.file);
    } catch (err) {
      try { writeFileFn(preview.file, preview.before); } catch { /* best effort rollback */ }
      return { ok: false, reason: `could not verify the write to ${preview.file}: ${err instanceof Error ? err.message : String(err)}`, rolledBack: true };
    }
    if (readBack !== preview.after) {
      try { writeFileFn(preview.file, preview.before); } catch { /* best effort rollback */ }
      return { ok: false, reason: `the write to ${preview.file} did not take effect as expected`, rolledBack: true };
    }
    const cfg = load();
    const workload = findOrThrow(cfg, id);
    workload.assignedPort = preview.port;
    workload.updatedAt = new Date(now()).toISOString();
    save(cfg);
    return { ok: true, port: preview.port };
  }

  /**
   * Build 291: "restart Voice Studio" / any registered service. Stops what Pandesh started (its whole process tree),
   * waits until the port is free, then starts it again. A service Pandesh did not start is never stopped: when the port
   * is still held by someone else the restart says so and starts nothing.
   */
  async function restart(id: string, opts: { waitMs?: number; pollMs?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<{ restarted: boolean; reason?: string; port?: number }> {
    const cfg = load();
    const workload = findOrThrow(cfg, id);
    if (!workload.launchCommand) return { restarted: false, reason: 'this workload has no configured launch command' };
    const stopped = await stop(id);
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const until = now() + (opts.waitMs ?? 15_000);
    let holder = (await listenersByPort()).get(workload.assignedPort) ?? null;
    while (holder && now() < until) {
      await sleep(opts.pollMs ?? 500);
      holder = (await listenersByPort()).get(workload.assignedPort) ?? null;
    }
    if (holder) {
      return { restarted: false, reason: `port ${workload.assignedPort} is still in use by ${holder.processName ?? 'another process'} (pid ${holder.pid})${stopped.stopped ? '' : `; it was not stopped: ${stopped.reason ?? 'not started by Pandesh'}`}` };
    }
    const started = await start(id);
    return started.started ? { restarted: true, port: started.port, ...(started.reason ? { reason: started.reason } : {}) } : { restarted: false, reason: started.reason };
  }

  return { list, configure, remove, start, stop, restart, previewChangePort, applyChangePort };
}

/** Build 288: one controller per data folder, shared by the Software & Services routes and tools that start a service. */
const sharedControllers = new Map<string, ProjectPortsController>();
export function sharedProjectPortsController(dataDir: string): ProjectPortsController {
  let c = sharedControllers.get(dataDir);
  if (!c) { c = createProjectPortsController({ dataDir }); sharedControllers.set(dataDir, c); }
  return c;
}

/** Build 288: the registered service (with a start command) whose name or folder matches. */
export async function findRegisteredService(controller: ProjectPortsController, match: RegExp): Promise<{ id: string; label: string } | null> {
  const list = await controller.list();
  const w = list.find((x) => x.launchCommand && (match.test(x.label) || match.test(x.folder.split(/[\\/]/).filter(Boolean).pop() ?? '')));
  return w ? { id: w.id, label: w.label } : null;
}