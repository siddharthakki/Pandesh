/**
 * GPU lease admission (pure). Pandesh Core is the single authority for GPU leases (InferenceLab GPU Lease Protocol
 * v1.1, served at /v1/gpu/lease/*). This module only decides; it never loads, unloads or kills anything.
 *
 * Inputs are measured, not estimated, wherever InferenceLab measured them:
 * - the GPU totals come from InferenceLab's status command (nvidia-smi);
 * - per-process VRAM is not available on this PC (WDDM reports [N/A]), so "external" VRAM is the used memory minus
 *   the models the inference engines report as resident. External VRAM (ComfyUI, Blender, games, the desktop) is
 *   never reclaimed: no decision here can ask for an unrelated application to be stopped.
 *
 * Outcomes:
 * - grant: fits now, or fits after Core unloads its OWN idle models (listed in `evict`, unloaded and verified by the
 *   coordinator before the grant is returned).
 * - wait: it would fit beside the external users, but another lease or a busy Core model holds the difference.
 *   An interactive request may ask background/batch holders to release (cooperative; `requestRelease`).
 * - refuse: it cannot fit even with every Pandesh model unloaded, or the GPU state is unknown/stale (fail closed).
 */

export const SAFETY_MIB = 1536;
/**
 * D1 (2026-12-01): a footprint InferenceLab measured at exactly this context and KV type leaves less to guess, so it
 * keeps 1,024 MiB of headroom. Estimates, a larger-context entry, an unknown server KV type and an external holder's own
 * expected peak keep SAFETY_MIB. (gemma4:26b@32K peaks at 16,186 MiB; beside ~7.27 GB of other applications only
 * 1,120 MiB remain, so 1,536 would refuse Pandesh's primary model.) The only place these numbers live.
 */
export const SAFETY_MEASURED_MIB = 1024;

export function safetyMarginMiB(footprint: { exact: boolean } | undefined): number {
  return footprint?.exact ? SAFETY_MEASURED_MIB : SAFETY_MIB;
}
export const MAX_STATUS_AGE_MS = 10_000;

export type LeasePriority = 'interactive' | 'background' | 'batch';

export interface GpuView {
  totalMiB: number;
  usedMiB: number;
  /** Used minus VRAM of models the engines report as resident (never negative). Includes non-engine lease holders' memory. */
  externalMiB: number;
  /** Age of the measurement the view was built from. */
  statusAgeMs: number;
  /** DR-20: no NVIDIA GPU (totals are zero). VRAM is not a constraint; RAM/commit admission decides. */
  cpuOnly?: boolean;
}

/** A model resident in an engine that no external lease claims: Core's implicit interactive lease. */
export interface CoreResidentModel {
  modelId: string;
  engine: string;
  vramMiB: number;
  /** Context the model is loaded with; a request for a larger one is a reload, not "already resident". */
  contextLength?: number;
  /** In use by an active Pandesh turn: never evicted, only waited for. */
  busy: boolean;
}

export interface ActiveLease {
  id: string;
  holder: string;
  priority: LeasePriority;
  needMiB: number;
  /**
   * True only when THIS lease's load is confirmed: the engine reports its model resident at the requested context.
   * Until then its full need stays reserved, however the GPU total moves (another workload growing proves nothing).
   */
  materialized: boolean;
  /** System RAM/commit the holder said it needs (CPU-only engines: the main cost). */
  needRamMiB?: number;
  releaseRequested: boolean;
}

export interface AcquireRequest {
  holder: string;
  priority: LeasePriority;
  needMiB: number;
  /** When the request is to load a model Core manages, the model/engine; a resident match is granted at no cost. */
  modelId?: string;
  engine?: string;
  /** System RAM/commit the load needs (measured peak_ram_mib, or the caller's expected_peak_ram_mib). */
  needRamMiB?: number;
  /** Context the load asks for; "already resident" only counts when the resident context covers it. */
  numCtx?: number;
}

export type Decision =
  | { kind: 'grant'; needMiB: number; availableMiB: number; evict: CoreResidentModel[]; reason: string }
  | { kind: 'wait'; needMiB: number; availableMiB: number; ceilingMiB: number; requestRelease: string[]; reason: string }
  | { kind: 'refuse'; needMiB: number; availableMiB: number; ceilingMiB: number; reason: string };

export interface DecideOptions {
  nowMs: number;
  safetyMiB?: number;
  maxStatusAgeMs?: number;
  /** System memory (InferenceLab status `memory` block); undefined = unknown. */
  memory?: MemoryView;
}

/**
 * System memory, beside VRAM (owner requirement 2026-12-01): CPU-only engines filled the commit limit (124.4 of
 * 154.3 GB) and grew the page file to 92.5 GB while using almost no VRAM, so VRAM-only admission saw nothing.
 */
export interface MemoryView {
  availableRamMiB: number;
  commitLimitMiB: number;
  commitUsedMiB: number;
  pageFileUsedMiB?: number;
}
export const RAM_SAFETY_MIB = 4096;
export const COMMIT_SAFETY_MIB = 8192;
/** At or above this share of the commit limit every new load waits (each engine runner commits memory too). */
export const COMMIT_PRESSURE_RATIO = 0.9;

/** The memory part of a decision; undefined = no objection. A load must pass both memory and VRAM. */
export function decideMemory(memory: MemoryView | undefined, leases: ActiveLease[], ramNeedMiB: number): { kind: 'wait' | 'refuse'; reason: string } | undefined {
  const need = Math.max(0, Math.round(ramNeedMiB));
  if (!memory) {
    return need > 0 ? { kind: 'refuse', reason: `system memory state unknown (no commit/RAM reading): a load that needs ${need} MiB of RAM is refused, fail closed` } : undefined;
  }
  const pressure = memory.commitUsedMiB / memory.commitLimitMiB;
  if (pressure >= COMMIT_PRESSURE_RATIO) {
    return { kind: 'wait', reason: `commit pressure: ${memory.commitUsedMiB} of ${memory.commitLimitMiB} MiB committed (${Math.round(pressure * 100)} %); new loads wait` };
  }
  if (need === 0) return undefined;
  // Unconfirmed reservations are not in the readings yet; confirmed ones are, and they are temporary.
  const reserved = leases.filter((l) => !l.materialized).reduce((s, l) => s + (l.needRamMiB ?? 0), 0);
  const leased = leases.filter((l) => l.materialized).reduce((s, l) => s + (l.needRamMiB ?? 0), 0);
  const commitFree = memory.commitLimitMiB - memory.commitUsedMiB - COMMIT_SAFETY_MIB;
  const ramFree = memory.availableRamMiB - RAM_SAFETY_MIB;
  const figures = `commit ${memory.commitUsedMiB}/${memory.commitLimitMiB} MiB, RAM available ${memory.availableRamMiB} MiB${memory.pageFileUsedMiB != null ? `, page file in use ${memory.pageFileUsedMiB} MiB` : ''}`;
  if (need > commitFree + leased || need > ramFree + leased) {
    return { kind: 'refuse', reason: `not enough system memory: need ${need} MiB of RAM (${figures}; ${COMMIT_SAFETY_MIB} MiB commit and ${RAM_SAFETY_MIB} MiB RAM safety). Nothing was stopped.` };
  }
  if (need > commitFree - reserved || need > ramFree - reserved) {
    return { kind: 'wait', reason: `system memory is reserved by other holders: need ${need} MiB of RAM (${figures}, ${reserved} MiB reserved)` };
  }
  return undefined;
}

/**
 * DR-20: a PC with no NVIDIA GPU. The model lives in system memory, so the RAM/commit figures decide (the request's VRAM
 * figure is then its RAM need when no RAM figure was given). Unknown memory is not an objection here: there is no GPU to
 * protect and Core's own RAM checks stay in force. Never evicts, never refuses for the missing GPU.
 */
function decideCpuOnly(gpu: GpuView, core: CoreResidentModel[], leases: ActiveLease[], req: AcquireRequest, opts: DecideOptions, need: number): Decision {
  const resident = req.modelId && core.some((m) => m.modelId === req.modelId && (!req.engine || m.engine === req.engine) && (req.numCtx == null || (m.contextLength ?? 0) >= req.numCtx));
  if (resident) return { kind: 'grant', needMiB: 0, availableMiB: 0, evict: [], reason: `${req.modelId} is already resident at this context` };
  const mem = opts.memory ? decideMemory(opts.memory, leases, Math.max(req.needRamMiB ?? 0, need)) : undefined;
  if (mem) {
    return mem.kind === 'refuse'
      ? { kind: 'refuse', needMiB: 0, availableMiB: 0, ceilingMiB: 0, reason: mem.reason }
      : { kind: 'wait', needMiB: 0, availableMiB: 0, ceilingMiB: 0, requestRelease: [], reason: mem.reason };
  }
  return { kind: 'grant', needMiB: 0, availableMiB: 0, evict: [], reason: `no NVIDIA GPU on this PC: running on the CPU (${opts.memory ? 'system memory fits' : 'system memory not reported'})` };
}

export function decideAcquire(gpu: GpuView | undefined, core: CoreResidentModel[], leases: ActiveLease[], req: AcquireRequest, opts: DecideOptions): Decision {
  const safety = opts.safetyMiB ?? SAFETY_MIB;
  const need = Math.max(0, Math.round(req.needMiB));
  if (!gpu || (!(gpu.totalMiB > 0) && !gpu.cpuOnly)) {
    return { kind: 'refuse', needMiB: need, availableMiB: 0, ceilingMiB: 0, reason: 'GPU state unknown (InferenceLab status unavailable): refusing, fail closed' };
  }
  if (gpu.statusAgeMs > (opts.maxStatusAgeMs ?? MAX_STATUS_AGE_MS)) {
    return { kind: 'refuse', needMiB: need, availableMiB: 0, ceilingMiB: 0, reason: `GPU state is stale (${Math.round(gpu.statusAgeMs / 1000)} s old): refusing, fail closed` };
  }
  if (gpu.cpuOnly) return decideCpuOnly(gpu, core, leases, req, opts, need);
  const sameModel = (m: CoreResidentModel) => m.modelId === req.modelId && (!req.engine || m.engine === req.engine);
  const coversCtx = (m: CoreResidentModel) => req.numCtx == null || (m.contextLength ?? 0) >= req.numCtx;
  if (req.modelId && core.some((m) => sameModel(m) && coversCtx(m))) {
    return { kind: 'grant', needMiB: 0, availableMiB: freeMiB(gpu, leases, opts.nowMs, safety), evict: [], reason: `${req.modelId} is already resident at this context` };
  }

  // System memory before VRAM: a CPU-only load (VRAM 0) is decided here alone.
  const mem = decideMemory(opts.memory, leases, req.needRamMiB ?? 0);
  if (mem) {
    const ceilingMiB = gpu.totalMiB - gpu.externalMiB - safety;
    return mem.kind === 'refuse'
      ? { kind: 'refuse', needMiB: need, availableMiB: freeMiB(gpu, leases, opts.nowMs, safety), ceilingMiB, reason: mem.reason }
      : { kind: 'wait', needMiB: need, availableMiB: freeMiB(gpu, leases, opts.nowMs, safety), ceilingMiB, requestRelease: [], reason: mem.reason };
  }

  const available = freeMiB(gpu, leases, opts.nowMs, safety);
  if (need <= available) {
    return { kind: 'grant', needMiB: need, availableMiB: available, evict: [], reason: `fits: need ${need} MiB, available ${available} MiB` };
  }

  // Core may unload its own idle models (largest first, only as many as needed). Never anything external.
  // The same model at a smaller context is replaced by the reload, so it counts as reclaimable too.
  const idle = core.filter((m) => !m.busy && (!sameModel(m) || !coversCtx(m))).sort((a, b) => b.vramMiB - a.vramMiB);
  const evict: CoreResidentModel[] = [];
  let reclaimable = 0;
  for (const m of idle) {
    if (need <= available + reclaimable) break;
    evict.push(m);
    reclaimable += m.vramMiB;
  }
  if (need <= available + reclaimable) {
    return { kind: 'grant', needMiB: need, availableMiB: available, evict, reason: `fits after unloading Pandesh's idle ${evict.map((m) => m.modelId).join(', ')}` };
  }

  // Ceiling: what could ever fit beside the applications Pandesh does not manage.
  // A confirmed lease's memory is in "used" and is temporary, so it does not lower the ceiling. An unconfirmed lease's
  // memory is not in "used" (nothing to discount): discounting it would inflate the ceiling and answer "wait" to a
  // request that can never fit (qualification run 4, 2026-12-01). Holders that name their model can be confirmed.
  const leasedMiB = leases.filter((l) => l.materialized).reduce((s, l) => s + l.needMiB, 0);
  const externalUnleased = Math.max(0, gpu.externalMiB - leasedMiB);
  const ceiling = gpu.totalMiB - externalUnleased - safety;
  if (need > ceiling) {
    return {
      kind: 'refuse', needMiB: need, availableMiB: available, ceilingMiB: ceiling,
      reason: `does not fit: need ${need} MiB, at most ${ceiling} MiB with every Pandesh model unloaded (${externalUnleased} MiB held by other applications, ${safety} MiB safety). Nothing was stopped.`,
    };
  }

  const holders = [
    ...leases.map((l) => l.holder),
    ...core.filter((m) => m.busy).map((m) => `pandesh (${m.modelId}, in use)`),
  ];
  const requestRelease = req.priority === 'interactive'
    ? leases.filter((l) => l.priority !== 'interactive' && !l.releaseRequested).map((l) => l.id)
    : [];
  return {
    kind: 'wait', needMiB: need, availableMiB: available, ceilingMiB: ceiling, requestRelease,
    reason: `fits once the GPU is free; held by ${holders.join(', ') || 'a load in progress'}`,
  };
}

/**
 * Free memory now, minus the safety margin and minus every reservation whose load is not confirmed yet. Only a
 * specific confirmation (the engine reports that model resident) ends a reservation: an unrelated workload growing
 * must never release it early. A lease whose load cannot be confirmed stays reserved for its whole life (conservative).
 */
export function freeMiB(gpu: GpuView, leases: ActiveLease[], _nowMs: number, safety = SAFETY_MIB): number {
  const reserved = leases.filter((l) => !l.materialized).reduce((s, l) => s + l.needMiB, 0);
  return Math.max(0, gpu.totalMiB - gpu.usedMiB - safety - reserved);
}
