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
/** A grant whose memory is not visible yet (the holder is still loading) is reserved in full for this long. */
export const PENDING_RESERVATION_MS = 120_000;
export const MAX_STATUS_AGE_MS = 10_000;

export type LeasePriority = 'interactive' | 'background' | 'batch';

export interface GpuView {
  totalMiB: number;
  usedMiB: number;
  /** Used minus VRAM of models the engines report as resident (never negative). Includes non-engine lease holders' memory. */
  externalMiB: number;
  /** Age of the measurement the view was built from. */
  statusAgeMs: number;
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
  grantedAtMs: number;
  /** GPU used memory when the lease was granted; once used has grown by most of `needMiB`, the load is visible. */
  usedAtGrantMiB: number;
  releaseRequested: boolean;
}

export interface AcquireRequest {
  holder: string;
  priority: LeasePriority;
  needMiB: number;
  /** When the request is to load a model Core manages, the model/engine; a resident match is granted at no cost. */
  modelId?: string;
  engine?: string;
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
}

export function decideAcquire(gpu: GpuView | undefined, core: CoreResidentModel[], leases: ActiveLease[], req: AcquireRequest, opts: DecideOptions): Decision {
  const safety = opts.safetyMiB ?? SAFETY_MIB;
  const need = Math.max(0, Math.round(req.needMiB));
  if (!gpu || !(gpu.totalMiB > 0)) {
    return { kind: 'refuse', needMiB: need, availableMiB: 0, ceilingMiB: 0, reason: 'GPU state unknown (InferenceLab status unavailable): refusing, fail closed' };
  }
  if (gpu.statusAgeMs > (opts.maxStatusAgeMs ?? MAX_STATUS_AGE_MS)) {
    return { kind: 'refuse', needMiB: need, availableMiB: 0, ceilingMiB: 0, reason: `GPU state is stale (${Math.round(gpu.statusAgeMs / 1000)} s old): refusing, fail closed` };
  }

  const sameModel = (m: CoreResidentModel) => m.modelId === req.modelId && (!req.engine || m.engine === req.engine);
  const coversCtx = (m: CoreResidentModel) => req.numCtx == null || (m.contextLength ?? 0) >= req.numCtx;
  if (req.modelId && core.some((m) => sameModel(m) && coversCtx(m))) {
    return { kind: 'grant', needMiB: 0, availableMiB: freeMiB(gpu, leases, opts.nowMs, safety), evict: [], reason: `${req.modelId} is already resident at this context` };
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
  // Memory of visible (loaded) lease holders shows up as "external"; it is not permanent, so it does not lower the ceiling.
  const leasedMiB = leases.filter((l) => !isPending(gpu, l, opts.nowMs)).reduce((s, l) => s + l.needMiB, 0);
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
 * Free memory now, minus the safety margin and minus grants whose memory is not visible yet (granted recently and
 * used memory has not grown by 80 % of the grant). Counting a visible grant twice would turn grants into waits;
 * not counting an invisible one would let two holders load into the same gap.
 */
export function freeMiB(gpu: GpuView, leases: ActiveLease[], nowMs: number, safety = SAFETY_MIB): number {
  const pending = leases.filter((l) => isPending(gpu, l, nowMs)).reduce((s, l) => s + l.needMiB, 0);
  return Math.max(0, gpu.totalMiB - gpu.usedMiB - safety - pending);
}

export function isPending(gpu: GpuView, lease: ActiveLease, nowMs: number): boolean {
  return nowMs - lease.grantedAtMs < PENDING_RESERVATION_MS && gpu.usedMiB - lease.usedAtGrantMiB < 0.8 * lease.needMiB;
}
