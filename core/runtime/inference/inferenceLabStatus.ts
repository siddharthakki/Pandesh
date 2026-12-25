/**
 * Reads the machine through InferenceLab's status command (schema `inferencelab-status/1`), so Core keeps no second
 * nvidia-smi/engine parser. Bounded (12 s), cached (2 s), and fail-closed: anything unexpected is "unknown", and the
 * lease decision refuses on unknown.
 *
 * DR-20: two things are NOT "unknown". A status without an NVIDIA GPU (no gpu block, or zero total memory) is a CPU-only
 * machine: validated with cpuOnly = true and zero GPU figures, so RAM/commit admission still applies and nothing refuses
 * for the lack of a GPU. And a PC without InferenceLab at all (no status command) is reported as `notInstalled`, which the
 * chat path treats as "nothing to gate on", never as a reason to block.
 */
import { PS_APOSTROPHES } from '../psQuote';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { findIntegrationHome } from '../../shared/localIntegrations';
import { runPowerShellScript as runSanctionedPowerShell } from '../windowsShellExec';

export const STATUS_SCHEMA = 'inferencelab-status/1';
const STATUS_SCRIPT_REL = 'scripts\\inferencelab-status.ps1';
const SCRIPT_ENV = 'PANDESH_INFERENCELAB_STATUS_SCRIPT';

/**
 * The InferenceLab status command on this PC, or '' when InferenceLab is not installed (directive P3: discovered through
 * the local-integration settings or the developer layout on any drive, never a fixed D:\ path).
 */
export function defaultStatusScript(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env[SCRIPT_ENV]?.trim();
  if (explicit) return explicit;
  const home = findIntegrationHome('inferencelab', STATUS_SCRIPT_REL, { env });
  return home ? path.join(home, STATUS_SCRIPT_REL) : '';
}

export interface StatusEngine { id: string; url: string; reachable: boolean; responseMs: number }
export interface StatusLoadedModel { id: string; engine: string; vramMiB: number; context: number }
export interface FootprintEntry { model_id: string; engine: string; ctx: number; kv_type?: string; peak_mib_above_baseline: number; peak_ram_mib?: number; load_s?: number; tok_s?: number }
/** System memory block (inferencelab-status/1, optional; omitted whole when unreadable, never zeros). */
export interface StatusMemory { totalRamMiB: number; availableRamMiB: number; commitLimitMiB: number; commitUsedMiB: number; pageFileAllocatedMiB?: number; pageFileUsedMiB?: number }

export interface InferenceLabStatus {
  schema: typeof STATUS_SCHEMA;
  checkedAt: string;
  engines: StatusEngine[];
  loadedModels: StatusLoadedModel[];
  gpu: { totalMiB: number; usedMiB: number; freeMiB: number };
  externalVramMiB: number;
  footprints: { entries?: FootprintEntry[]; conditions?: string; measured_date?: string } | null;
  loopbackOnly: boolean;
  /** Optional blocks OpenCode is adding (llama-swap running keys, engine adapters); tolerated when absent. */
  llamaSwapRunning?: Array<{ model: string; state: string }>;
  memory?: StatusMemory;
  /** DR-20: no NVIDIA GPU on this machine (set by validateStatus; gpu then holds zeros). */
  cpuOnly?: boolean;
}

export type StatusRead =
  | { ok: true; status: InferenceLabStatus; readAtMs: number; durationMs: number }
  | { ok: false; reason: string; readAtMs: number; durationMs: number; /** DR-20: InferenceLab is not installed on this PC (not a failure of the machine). */ notInstalled?: boolean };

export type RunScript = (script: string, timeoutMs: number) => Promise<{ code: number | null; stdout: string; timedOut: boolean }>;

/**
 * Runs the status command through Core's sanctioned PowerShell runner (windowsShellExec): SAFE_MODE-aware, registered
 * with the kill switch, sanitized environment, bounded timeout with a verified process-tree kill. The script path is
 * the fixed default or the host's env override, never model input; no execution-policy override is passed.
 */
export const runPowerShellScript: RunScript = async (script, timeoutMs) => {
  const r = await runSanctionedPowerShell(`& '${script.replace(PS_APOSTROPHES, '$&$&')}'`, { timeoutMs, maxOutputChars: 512_000 });
  const timedOut = r.exitCode === null && /\[timed out after \d+ms\]/.test(r.output);
  return { code: r.exitCode, stdout: r.output, timedOut };
};

/** Validates the parsed JSON; returns a reason string when it is not a usable status. */
export function validateStatus(value: unknown): { status: InferenceLabStatus } | { reason: string } {
  if (!value || typeof value !== 'object') return { reason: 'status is not a JSON object' };
  const v = value as Partial<InferenceLabStatus> & { error?: unknown };
  if (v.schema !== STATUS_SCHEMA) return { reason: `unexpected schema ${String(v.schema)}` };
  if (v.error) return { reason: `status command error: ${String(v.error).slice(0, 200)}` };
  const gpu = v.gpu as Partial<InferenceLabStatus['gpu']> | null | undefined;
  // No gpu block, or zero total memory: a PC without an NVIDIA GPU. A block that claims memory but is malformed still fails.
  const noGpu = gpu == null || gpu.totalMiB == null || Number(gpu.totalMiB) === 0;
  if (!noGpu && (!(Number(gpu!.totalMiB) > 0) || !(Number(gpu!.usedMiB) >= 0))) return { reason: 'GPU totals malformed' };
  if (v.loopbackOnly !== true) return { reason: 'an engine endpoint is not loopback-only: refusing to use it' };
  if (!Array.isArray(v.engines) || !Array.isArray(v.loadedModels)) return { reason: 'engines/loadedModels missing' };
  if (noGpu) return { status: { ...(v as InferenceLabStatus), gpu: { totalMiB: 0, usedMiB: 0, freeMiB: 0 }, externalVramMiB: 0, cpuOnly: true } };
  return { status: v as InferenceLabStatus };
}

export interface StatusReaderOptions {
  script?: string;
  timeoutMs?: number;
  cacheMs?: number;
  run?: RunScript;
  now?: () => number;
  exists?: (p: string) => boolean;
}

export class InferenceLabStatusReader {
  private readonly script: string;
  private readonly timeoutMs: number;
  private readonly cacheMs: number;
  private readonly run: RunScript;
  private readonly now: () => number;
  private readonly exists: (p: string) => boolean;
  private last: StatusRead | undefined;
  private inFlight: Promise<StatusRead> | undefined;

  constructor(options: StatusReaderOptions = {}) {
    this.script = options.script ?? defaultStatusScript();
    // The status command probes four engines (2 s each) plus nvidia-smi: up to ~12 s on a busy GPU.
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.cacheMs = options.cacheMs ?? 2_000;
    this.run = options.run ?? runPowerShellScript;
    this.now = options.now ?? Date.now;
    this.exists = options.exists ?? fs.existsSync;
  }

  /** The last read without running the script (for /health, which must answer even while the GPU is busy). */
  cached(): StatusRead | undefined { return this.last; }

  async read(options: { fresh?: boolean } = {}): Promise<StatusRead> {
    const now = this.now();
    if (!options.fresh && this.last && now - this.last.readAtMs < this.cacheMs) return this.last;
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.readOnce().finally(() => { this.inFlight = undefined; });
    this.last = await this.inFlight;
    return this.last;
  }

  private async readOnce(): Promise<StatusRead> {
    const started = this.now();
    const fail = (reason: string): StatusRead => ({ ok: false, reason, readAtMs: this.now(), durationMs: this.now() - started });
    if (!this.script) return { ok: false, reason: 'InferenceLab is not installed on this PC (no status command found)', readAtMs: this.now(), durationMs: this.now() - started, notInstalled: true };
    if (!this.exists(this.script)) return { ok: false, reason: `InferenceLab is not installed (no status command at ${this.script})`, readAtMs: this.now(), durationMs: this.now() - started, notInstalled: true };
    let out: Awaited<ReturnType<RunScript>>;
    // The reader bounds itself: a runner that never settles (a kill that never completes) must not hold the read, nor
    // every read after it (they share this in-flight promise). 500 ms of grace lets the runner report its own timeout.
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<'bound'>((resolve) => { timer = setTimeout(() => resolve('bound'), this.timeoutMs + 500); timer.unref?.(); });
    try {
      const r = await Promise.race([this.run(this.script, this.timeoutMs), bound]);
      if (r === 'bound') return fail(`status command timed out after ${this.timeoutMs} ms (no answer from the runner)`);
      out = r;
    } catch (err) {
      return fail(`status command failed to start: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
    if (out.timedOut) return fail(`status command timed out after ${this.timeoutMs} ms`);
    // stdout and stderr arrive merged: the status object is the last line that is a JSON object.
    const line = out.stdout.trim().split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).pop() ?? '';
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { return fail(`status output is not JSON (exit ${String(out.code)})`); }
    const checked = validateStatus(parsed);
    if ('reason' in checked) return fail(checked.reason);
    return { ok: true, status: checked.status, readAtMs: this.now(), durationMs: this.now() - started };
  }
}

/**
 * The KV-cache type the Ollama server runs with: InferenceLab's status echo when it reports one, else this process's
 * OLLAMA_KV_CACHE_TYPE (set at user level on this PC, so Ollama and Core see the same value), else unknown.
 */
export function serverKvType(status: InferenceLabStatus | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const echoed = (status as { ollamaKvCacheType?: unknown } | undefined)?.ollamaKvCacheType;
  if (typeof echoed === 'string' && echoed.trim()) return echoed.trim();
  const fromEnv = env.OLLAMA_KV_CACHE_TYPE?.trim();
  return fromEnv ? fromEnv : undefined;
}

/**
 * Measured footprint with provenance: `exact` only when an entry was measured at exactly this context AND with the
 * server's KV type (known). A covering-but-larger context is used (conservatively) but is not exact.
 */
export function measuredFootprint(status: InferenceLabStatus, modelId: string, engine: string, numCtx: number, kvType: string | undefined): { mib: number; exact: boolean } | undefined {
  const covering = (status.footprints?.entries ?? [])
    .filter((e) => e.model_id === modelId && e.engine === engine && e.ctx >= numCtx)
    .sort((a, b) => a.ctx - b.ctx);
  if (!covering.length) return undefined;
  const exact = kvType ? covering.find((e) => e.ctx === numCtx && e.kv_type === kvType) : undefined;
  return exact ? { mib: exact.peak_mib_above_baseline, exact: true } : { mib: covering[0].peak_mib_above_baseline, exact: false };
}

/**
 * Measured footprint (MiB above the external baseline) for a model at a context, from InferenceLab's table: the
 * smallest measured context that covers the request. Undefined when the model was never measured (callers then use
 * the requester's own figure or Core's estimate, marked unmeasured).
 */
export function measuredFootprintMiB(status: InferenceLabStatus, modelId: string, engine: string, numCtx: number): number | undefined {
  const entries = status.footprints?.entries ?? [];
  const candidates = entries
    .filter((e) => e.model_id === modelId && e.engine === engine && e.ctx >= numCtx)
    .sort((a, b) => a.ctx - b.ctx);
  return candidates[0]?.peak_mib_above_baseline;
}

/** The memory block as a decision input, or undefined (unknown) when absent or implausible. */
export function memoryView(status: InferenceLabStatus | undefined): { availableRamMiB: number; commitLimitMiB: number; commitUsedMiB: number; pageFileUsedMiB?: number } | undefined {
  const m = status?.memory;
  const ok = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!m || !ok(m.availableRamMiB) || !ok(m.commitLimitMiB) || !ok(m.commitUsedMiB) || !(m.commitLimitMiB > 0) || m.commitUsedMiB > m.commitLimitMiB) return undefined;
  return { availableRamMiB: m.availableRamMiB, commitLimitMiB: m.commitLimitMiB, commitUsedMiB: m.commitUsedMiB, ...(ok(m.pageFileUsedMiB) ? { pageFileUsedMiB: m.pageFileUsedMiB } : {}) };
}

/** Measured RAM/commit peak for a model at a context (smallest covering entry), when InferenceLab measured it. */
export function measuredRamMiB(status: InferenceLabStatus, modelId: string, engine: string, numCtx: number): number | undefined {
  const entry = (status.footprints?.entries ?? [])
    .filter((e) => e.model_id === modelId && e.engine === engine && e.ctx >= numCtx && typeof e.peak_ram_mib === 'number')
    .sort((a, b) => a.ctx - b.ctx)[0];
  return entry?.peak_ram_mib;
}
