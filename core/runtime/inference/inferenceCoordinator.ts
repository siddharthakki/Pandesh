/**
 * Inference coordinator: Core's GPU lease authority and engine operator (InferenceLab GPU Lease Protocol v1.1).
 *
 * Not a second resource manager: it reads the machine through InferenceLab's status command, decides with
 * `decideAcquire`, and acts only through the engines' own APIs. It never starts or kills a process. External GPU users
 * (ComfyUI, Blender, games, the desktop, and any model another Ollama client loaded) are counted and never reclaimed.
 * A background holder that must make room is asked to release (cooperative); if it does not, Core waits and says so.
 *
 * Mode (`PANDESH_GPU_LEASE_MODE`):
 * - off (default): leases are not enforced. acquire grants nothing and evicts nothing; Core's own loads are not gated
 *   and read nothing on the turn path.
 * - observe: like off, but each acquire and each of Core's loads records what enforce would have done.
 * - enforce: leases are granted, Core's idle models may be unloaded to make room, and Core's own loads are admitted.
 *
 * Decisions (acquire, admission) are serialized in-process, and a grant reserves its memory until the load shows up
 * in the measurements, so two requests never get the same gap.
 */
import type { CoreDatabase } from '../../db/connection';
import { recordRuntimeEvent } from '../../domain/runtimeEvents';
import { decideAcquire, safetyMarginMiB, MAX_STATUS_AGE_MS, SAFETY_MIB, type AcquireRequest, type ActiveLease, type CoreResidentModel, type Decision, type GpuView, type LeasePriority, type MemoryView } from './gpuLeaseDecision';
import { GpuLeaseStore, toActiveLease, type LeaseRow } from './gpuLeaseStore';
import { measuredFootprint, measuredRamMiB, memoryView, serverKvType, type InferenceLabStatusReader, type StatusRead } from './inferenceLabStatus';
import type { EngineAdapter, EngineOpResult, EngineOutcome } from './engineAdapters';
import type { FitOracle } from '../routing/routingSnapshot';
import { gatewayModeEnabled, gatewayUrl } from './gatewayConfig';

export type LeaseMode = 'off' | 'observe' | 'enforce';
export function resolveLeaseMode(raw: string | undefined = process.env.PANDESH_GPU_LEASE_MODE): LeaseMode {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'observe' || v === 'enforce' ? v : 'off';
}

/**
 * Idle reclamation of models THIS Core loaded (PANDESH_GPU_IDLE_RECLAIM_MIN, minutes; unset/0 = off). Only models in the
 * coordinator's own residency record are ever candidates: anything another client or program loaded is not in it.
 */
export function resolveIdleReclaimMs(raw: string | undefined = process.env.PANDESH_GPU_IDLE_RECLAIM_MIN): number {
  const n = Number((raw ?? '').trim());
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 24 * 60) * 60_000 : 0;
}
/** After this many failed reclaim attempts for one model the coordinator stops trying (failure state, no retry loop). */
export const RECLAIM_MAX_FAILURES = 3;

export const RELEASE_DEADLINE_S = 60;
export const VERIFY_FREE_TIMEOUT_MS = 30_000;
export const ADMIT_MAX_WAIT_MS = 60_000;
const MAX_DURATION_S = 6 * 3600;
/** A model InferenceLab never measured is assumed to need this much, and the decision says it was unmeasured. */
export const UNMEASURED_DEFAULT_MIB = 8_192;

export interface AcquireBody { holder: string; purpose?: string; priority: LeasePriority; expected_peak_vram_mib: number; expected_peak_ram_mib?: number; context?: number; max_duration_s?: number; model_id?: string; engine?: string }

export interface CoordinatorDeps {
  db: CoreDatabase;
  status: InferenceLabStatusReader;
  engines: Record<string, EngineAdapter>;
  /** True while a Pandesh turn or governed capability is running: Core's resident models are then in use. */
  coreBusy: (excludingAttemptId?: string) => boolean;
  mode?: LeaseMode;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Bound on each engine call the turn path makes through the coordinator (the adapters bound themselves too). */
  engineCallTimeoutMs?: number;
}

interface Snapshot { read: StatusRead; gpu?: GpuView; core: CoreResidentModel[]; memory?: MemoryView }
/** A model this Core OWNS: it issued the load and the engine confirmed it. Only these are ever Core's to unload. */
interface CoreLoaded { engine: string; model: string; numCtx: number; vramMiB?: number; lastUsedMs: number; reclaimFailures: number; observedIdle?: boolean }
/**
 * A load Core admitted and is about to issue. With `reserve` its need stays reserved until THIS load is confirmed,
 * fails or is cancelled (confirmLoad), or the ticket expires (a caller that died); never on GPU totals moving.
 */
interface LoadTicket { id: string; engine: string; model: string; numCtx: number; needMiB: number; needRamMiB: number; reserve: boolean; expiresAtMs: number }
/** Bound for a caller that never reports back (Pi's load itself times out at 180 s). */
export const LOAD_TICKET_TTL_MS = 10 * 60_000;
export type AdmitResult = { kind: 'proceed'; waitedMs: number; ticket?: string } | { kind: 'refuse'; outcome: EngineOutcome; reason: string; waitedMs: number };

/** Also measured routing's fit oracle (Build 242): previewFit and residentModels are read-only. */
export class InferenceCoordinator implements FitOracle {
  readonly mode: LeaseMode;
  private readonly store: GpuLeaseStore;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** This Core's residency record, keyed engine:model. Anything else resident is external. */
  private readonly coreLoaded = new Map<string, CoreLoaded>();
  /** Core's admitted loads not yet confirmed. */
  private readonly tickets = new Map<string, LoadTicket>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: CoordinatorDeps) {
    this.mode = deps.mode ?? resolveLeaseMode();
    this.store = new GpuLeaseStore(deps.db);
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** One decision at a time (acquire, admission, release): no two requests are granted the same gap. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** An engine's resident list, or undefined when it does not answer within the bound (a wedged engine never holds a turn). */
  private async residentBounded(engine: EngineAdapter): Promise<Awaited<ReturnType<EngineAdapter['resident']>>> {
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), this.deps.engineCallTimeoutMs ?? 3_000); timer.unref?.(); });
    try { return await Promise.race([engine.resident().catch(() => undefined), bound]); } finally { clearTimeout(timer); }
  }

  private noteCoreLoaded(engine: string, model: string, numCtx: number, vramMiB?: number): void {
    this.coreLoaded.set(`${engine}:${model}`, { engine, model, numCtx, vramMiB, lastUsedMs: this.now(), reclaimFailures: 0 });
  }

  // ---- measurements --------------------------------------------------------------------------------------------

  private async snapshot(fresh = false, excludingAttemptId?: string, cachedOnly = false): Promise<Snapshot> {
    // cachedOnly (measured routing in shadow): the last read as it is, never running the status command.
    const read = cachedOnly
      ? this.deps.status.cached() ?? { ok: false as const, reason: 'no status read yet', readAtMs: this.now(), durationMs: 0 }
      : await this.deps.status.read({ fresh });
    if (!read.ok) return { read, core: [] };
    const s = read.status;
    const kv = serverKvType(s);
    const busy = this.deps.coreBusy(excludingAttemptId);
    const leasedModels = new Set(this.store.active().map((l) => l.modelId).filter(Boolean));
    const core: CoreResidentModel[] = [];
    for (const [key, rec] of this.coreLoaded) {
      if (rec.engine === 'ollama') {
        const live = s.loadedModels.find((m) => m.engine === 'ollama' && m.id === rec.model);
        if (!live) { this.coreLoaded.delete(key); continue; } // gone (evicted by Ollama or unloaded elsewhere)
        if (leasedModels.has(rec.model)) continue;
        // Ollama's size_vram undercounts what the runner really holds; the measured peak is closer to the truth.
        const fp = measuredFootprint(s, rec.model, 'ollama', live.context, kv);
        core.push({ modelId: rec.model, engine: 'ollama', vramMiB: Math.max(live.vramMiB, fp?.mib ?? 0), contextLength: live.context, busy });
      } else if (rec.vramMiB != null) {
        core.push({ modelId: rec.model, engine: rec.engine, vramMiB: rec.vramMiB, contextLength: rec.numCtx, busy });
      }
    }
    const coreMiB = core.reduce((n, m) => n + m.vramMiB, 0);
    const gpu: GpuView = {
      totalMiB: s.gpu.totalMiB, usedMiB: s.gpu.usedMiB,
      // Everything Core did not load is external: other apps, other Ollama clients, lease holders.
      externalMiB: Math.max(0, s.gpu.usedMiB - coreMiB),
      statusAgeMs: this.now() - read.readAtMs,
      ...(s.cpuOnly ? { cpuOnly: true } : {}),
    };
    for (const [id, t] of this.tickets) if (t.expiresAtMs < this.now()) this.tickets.delete(id);
    return { read, gpu, core, memory: memoryView(s) };
  }

  /** A lease's load is confirmed only when its engine reports THAT model resident (at its context, where known). */
  private leaseMaterialized(row: LeaseRow, snap: Snapshot): boolean {
    if (!row.modelId || !row.engine || !snap.read.ok) return false;
    const s = snap.read.status;
    if (row.engine === 'ollama') return s.loadedModels.some((m) => m.engine === 'ollama' && m.id === row.modelId && m.context >= (row.context ?? 0));
    if (row.engine === 'llama-swap') return (s.llamaSwapRunning ?? []).some((m) => m.model === row.modelId && m.state === 'ready');
    return false;
  }

  private decide(snap: Snapshot, req: AcquireRequest, safetyMiB = SAFETY_MIB): Decision {
    const leases: ActiveLease[] = [
      ...this.store.active().filter((l) => l.holder !== req.holder).map((row) => toActiveLease(row, this.leaseMaterialized(row, snap))),
      ...[...this.tickets.values()].filter((t) => t.reserve && `core:${t.id}` !== req.holder)
        .map((t) => ({ id: `core:${t.id}`, holder: `core:${t.id}`, priority: 'interactive' as const, needMiB: t.needMiB, needRamMiB: t.needRamMiB, materialized: false, releaseRequested: false })),
    ];
    return decideAcquire(snap.gpu, snap.core, leases, req, { nowMs: this.now(), safetyMiB, memory: snap.memory });
  }

  /**
   * The caller reports what happened to an admitted load. Ownership needs proof: only a load this Core issued that the
   * engine now reports resident (at the requested context) makes the model Core's. Either way the reservation ends.
   */
  async confirmLoad(admit: AdmitResult | undefined, ok: boolean, vramMiB?: number): Promise<boolean> {
    if (!admit || admit.kind !== 'proceed' || !admit.ticket) return false;
    const t = this.tickets.get(admit.ticket);
    if (!t) return false;
    this.tickets.delete(admit.ticket);
    if (!ok) return false;
    const engine = this.deps.engines[t.engine];
    const resident = engine ? await this.residentBounded(engine) : undefined;
    const confirmed = Boolean(resident?.some((m) => m.model === t.model && (t.engine !== 'ollama' || (m.contextLength ?? 0) >= t.numCtx)));
    if (confirmed) this.noteCoreLoaded(t.engine, t.model, t.numCtx, vramMiB);
    return confirmed;
  }

  private newTicket(input: { model: string; engine: string; numCtx: number; attemptId: string }, needMiB: number, reserve: boolean, needRamMiB = 0): string {
    const id = input.attemptId;
    this.tickets.set(id, { id, engine: input.engine, model: input.model, numCtx: input.numCtx, needMiB, needRamMiB, reserve, expiresAtMs: this.now() + LOAD_TICKET_TTL_MS });
    return id;
  }

  private event(entityId: string, eventType: string, metadata: Record<string, unknown>): void {
    this.deps.db.transaction(() => recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId, eventType, actor: 'core:gpu', metadata }));
  }

  /** Measured need for a named model (never less than what the caller said), and whether the safety margin can be the exact one. */
  private needFor(snap: Snapshot, model: string | undefined, engine: string | undefined, numCtx: number | undefined, claimedMiB: number | undefined, claimedRamMiB?: number): { needMiB: number; needRamMiB: number; safetyMiB: number; exact: boolean; measured: boolean } {
    const fp = snap.read.ok && model && engine && numCtx ? measuredFootprint(snap.read.status, model, engine, numCtx, serverKvType(snap.read.status)) : undefined;
    const needMiB = Math.max(claimedMiB ?? 0, fp?.mib ?? (claimedMiB == null ? UNMEASURED_DEFAULT_MIB : 0));
    // RAM/commit: the measured peak when InferenceLab measured it, never less than what the caller said.
    const ramMeasured = snap.read.ok && model && engine && numCtx ? measuredRamMiB(snap.read.status, model, engine, numCtx) : undefined;
    const needRamMiB = Math.max(claimedRamMiB ?? 0, ramMeasured ?? 0);
    return { needMiB, needRamMiB, safetyMiB: safetyMarginMiB(fp), exact: Boolean(fp?.exact), measured: fp != null };
  }

  // ---- v1.1 lease API --------------------------------------------------------------------------------------------

  acquire(body: AcquireBody): Promise<Record<string, unknown>> {
    return this.serial(() => this.acquireNow(body));
  }

  private async acquireNow(body: AcquireBody): Promise<Record<string, unknown>> {
    if (this.mode !== 'enforce') {
      // Not enforced: nothing is granted and nothing is unloaded (an ungated Pandesh turn would otherwise reload its
      // model into a GPU the holder filled). observe records what enforce would have done.
      if (this.mode === 'observe') {
        const snap = await this.snapshot();
        const n = this.needFor(snap, body.model_id, body.engine, body.context, body.expected_peak_vram_mib, body.expected_peak_ram_mib);
        const would = this.decide(snap, { holder: body.holder, priority: body.priority, needMiB: n.needMiB, needRamMiB: n.needRamMiB, modelId: body.model_id, engine: body.engine, numCtx: body.context }, n.safetyMiB);
        this.event(body.holder, 'gpu_lease_observed', { holder: body.holder, purpose: body.purpose, would: would.kind, need_mib: would.needMiB, safety_mib: n.safetyMiB, reason: would.reason });
        return { status: 'not_enforced', mode: this.mode, lease_id: null, would: would.kind, reason: `GPU leases are not enforced on this Core (mode ${this.mode}); enforce would ${would.kind}: ${would.reason}` };
      }
      return { status: 'not_enforced', mode: this.mode, lease_id: null, reason: 'GPU leases are not enforced on this Core (mode off)' };
    }
    const nowMs = this.now();
    const existing = this.store.activeForHolder(body.holder);
    if (existing) {
      // One active lease per holder: a retried acquire is answered with the lease it already has (idempotent).
      const renewed = this.store.renew(existing.id, body.holder, nowMs)!;
      return this.grantBody(renewed, 'already held by this holder', []);
    }
    const snap = await this.snapshot(true);
    const n = this.needFor(snap, body.model_id, body.engine, body.context, body.expected_peak_vram_mib, body.expected_peak_ram_mib);
    const decision = this.decide(snap, { holder: body.holder, priority: body.priority, needMiB: n.needMiB, needRamMiB: n.needRamMiB, modelId: body.model_id, engine: body.engine, numCtx: body.context }, n.safetyMiB);
    if (decision.kind === 'refuse') {
      this.event(body.holder, 'gpu_lease_refused', { holder: body.holder, purpose: body.purpose, need_mib: decision.needMiB, ceiling_mib: decision.ceilingMiB, safety_mib: n.safetyMiB, reason: decision.reason });
      return { status: 'refuse', lease_id: null, reason: decision.reason, need_mib: decision.needMiB, available_mib: decision.availableMiB };
    }
    if (decision.kind === 'wait') {
      for (const id of decision.requestRelease) this.requestRelease(id, `interactive request from ${body.holder}`);
      return { status: 'wait', lease_id: null, reason: decision.reason, need_mib: decision.needMiB, available_mib: decision.availableMiB };
    }
    const evicted: Array<{ model_id: string; freed_mib: number; outcome: EngineOutcome }> = [];
    for (const m of decision.evict) {
      const r = await this.unloadVerifiedNow(m.engine, m.modelId, m.vramMiB);
      evicted.push({ model_id: m.modelId, freed_mib: r.freedMiB, outcome: r.result.outcome });
      if (r.result.outcome !== 'ok') return { status: 'wait', lease_id: null, reason: `could not free Pandesh's ${m.modelId} (${r.result.outcome})`, need_mib: decision.needMiB };
    }
    // Something else may have taken the freed memory meanwhile: decide again on fresh numbers before granting.
    const fresh = await this.snapshot(true);
    if (decision.evict.length) {
      const again = this.decide(fresh, { holder: body.holder, priority: body.priority, needMiB: n.needMiB, needRamMiB: n.needRamMiB, modelId: body.model_id, engine: body.engine, numCtx: body.context }, n.safetyMiB);
      if (again.kind !== 'grant' || again.evict.length) {
        this.event(body.holder, 'gpu_lease_recheck_failed', { holder: body.holder, need_mib: n.needMiB, evicted, after: again.kind, reason: again.reason });
        return { status: again.kind === 'refuse' ? 'refuse' : 'wait', lease_id: null, reason: `after freeing Pandesh's model the fit no longer holds: ${again.reason}`, need_mib: n.needMiB, evicted };
      }
    }
    const used = fresh.gpu?.usedMiB ?? snap.gpu!.usedMiB;
    const row = this.deps.db.transaction(() => {
      const again = this.store.activeForHolder(body.holder);
      if (again) return again;
      const inserted = this.store.insert({
        holder: body.holder, purpose: body.purpose ?? '', priority: body.priority, needMiB: decision.needMiB, needRamMiB: n.needRamMiB,
        modelId: body.model_id, engine: body.engine, context: body.context, nowMs: this.now(), usedAtGrantMiB: used,
        maxDurationS: Math.min(Math.max(30, body.max_duration_s ?? 1800), MAX_DURATION_S),
      });
      recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId: inserted.id, eventType: 'gpu_lease_granted', actor: 'core:gpu', metadata: { holder: body.holder, purpose: body.purpose, priority: body.priority, need_mib: decision.needMiB, safety_mib: n.safetyMiB, exact_footprint: n.exact, evicted } });
      return inserted;
    });
    return this.grantBody(row, decision.reason, evicted);
  }

  private grantBody(row: LeaseRow, reason: string, evicted: unknown[]): Record<string, unknown> {
    return { status: 'grant', lease_id: row.id, reason, granted_at: new Date(row.grantedAtMs).toISOString(), expires_at: new Date(row.expiresAtMs).toISOString(), need_mib: row.needMiB, evicted };
  }

  renew(body: { lease_id: string; holder: string }): Record<string, unknown> {
    const row = this.store.renew(body.lease_id, body.holder, this.now());
    if (!row) return { status: 'unknown_lease', reason: 'no active lease with this id for this holder' };
    if (row.releaseRequestedAtMs != null) {
      const deadline = Math.max(0, Math.round(((row.releaseDeadlineMs ?? this.now()) - this.now()) / 1000));
      return { status: 'release_requested', reason: row.releaseRequestReason, deadline_s: deadline, expires_at: new Date(row.expiresAtMs).toISOString() };
    }
    return { status: 'ok', expires_at: new Date(row.expiresAtMs).toISOString() };
  }

  async release(body: { lease_id: string; holder: string }): Promise<Record<string, unknown>> {
    const ended = await this.serial(async () => {
      const before = this.store.get(body.lease_id);
      if (!before || before.holder !== body.holder) return { kind: 'unknown' as const };
      const usedBefore = (await this.snapshot(true)).gpu?.usedMiB;
      // Ending the row and its event in one transaction, only if it was still active: a second release changes nothing.
      const changed = this.deps.db.transaction(() => {
        const r = this.store.end(body.lease_id, body.holder, this.now(), 'released by holder', 'released');
        if (r.changed) recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId: body.lease_id, eventType: 'gpu_lease_released', actor: 'core:gpu', metadata: { holder: body.holder } });
        return r.changed;
      });
      return changed ? { kind: 'released' as const, before, usedBefore } : { kind: 'already' as const };
    });
    if (ended.kind === 'unknown') return { status: 'unknown_lease' };
    if (ended.kind === 'already') return { status: 'already_released', freed_vram_mib: 0, verified_free: true };
    const { before, usedBefore } = ended;
    // Wait only for memory the holder actually took (used grew after the grant); a lease never used has nothing to free.
    const visibleMiB = usedBefore == null ? 0 : Math.min(before.needMiB, Math.max(0, usedBefore - before.usedAtGrantMiB));
    const verified = usedBefore == null ? undefined : visibleMiB < 256 ? { ok: true, freedMiB: 0 } : await this.waitForFree(usedBefore, visibleMiB);
    const after = await this.snapshot(true);
    // baseline_mib = GPU used memory after the verified release (gpu-lease.ps1 polls nvidia-smi until used <= baseline_mib + 256).
    return { status: 'released', freed_vram_mib: verified?.freedMiB ?? 0, verified_free: Boolean(verified?.ok), baseline_mib: after.gpu?.usedMiB ?? null, external_vram_mib: after.gpu?.externalMiB ?? null };
  }

  requestRelease(leaseId: string, reason: string): boolean {
    const nowMs = this.now();
    const set = this.store.requestRelease(leaseId, reason, nowMs, nowMs + RELEASE_DEADLINE_S * 1000);
    if (set) this.event(leaseId, 'gpu_lease_release_requested', { reason, deadline_s: RELEASE_DEADLINE_S });
    return set;
  }

  async statusBody(): Promise<Record<string, unknown>> {
    const snap = await this.snapshot();
    const leases = this.store.active();
    const primary = leases[0];
    return {
      mode: this.mode,
      holder: primary?.holder ?? (snap.core.length ? 'core' : null),
      purpose: primary?.purpose ?? (snap.core.length ? 'pandesh-implicit' : null),
      expires_at: primary ? new Date(primary.expiresAtMs).toISOString() : null,
      leases: leases.map((l) => ({ lease_id: l.id, holder: l.holder, purpose: l.purpose, priority: l.priority, need_mib: l.needMiB, expires_at: new Date(l.expiresAtMs).toISOString(), release_requested: l.releaseRequestedAtMs != null })),
      external_vram_mib: snap.gpu?.externalMiB ?? null,
      baseline_mib: snap.gpu?.externalMiB ?? null,
      gpu: snap.read.ok ? snap.read.status.gpu : null,
      core_own_leases: snap.core.map((m) => ({ model_id: m.modelId, engine: m.engine, vram_mib: m.vramMiB, context: m.contextLength ?? null, in_use: m.busy })),
      other_resident: snap.read.ok ? snap.read.status.loadedModels.filter((m) => !snap.core.some((c) => c.modelId === m.id)).map((m) => ({ model_id: m.id, engine: m.engine, vram_mib: m.vramMiB })) : [],
      memory: snap.read.ok ? snap.read.status.memory ?? null : null,
      status_ok: snap.read.ok,
      status_reason: snap.read.ok ? undefined : snap.read.reason,
      status_age_ms: this.now() - snap.read.readAtMs,
    };
  }

  /** Bounded: answers from the cached read, never runs the status command. */
  healthBody(): Record<string, unknown> {
    const last = this.deps.status.cached();
    if (!last || !last.ok) return { ok: false, mode: this.mode, reason: last && !last.ok ? last.reason : 'no status read yet' };
    return { ok: true, mode: this.mode, baseline_mib: last.status.externalVramMiB, free_mib: last.status.gpu.freeMiB, status_age_ms: this.now() - last.readAtMs };
  }

  /** Build 249: the configured engine with this id (undefined when not configured). */
  /** First-run setup: an engine connected while Core runs becomes usable without a restart. Ids already present are left alone. */
  registerEngine(id: string, adapter: EngineAdapter): void {
    if (!Object.prototype.hasOwnProperty.call(this.deps.engines, id)) this.deps.engines[id] = adapter;
  }

  engine(id: string): EngineAdapter | undefined {
    return Object.prototype.hasOwnProperty.call(this.deps.engines, id) ? this.deps.engines[id] : undefined;
  }

  /** Build 249: every configured engine id. */
  engineIds(): string[] {
    return Object.keys(this.deps.engines);
  }

  // ---- Build 242: measured routing's fit oracle --------------------------------------------------------------------

  /**
   * Read-only dry run of the admission decision for each candidate, as an interactive Pandesh load at numCtx: the same
   * measured need, safety margin (safetyMarginMiB) and decideAcquire as admitLoad, on the status read (2 s cache). Writes
   * no lease, ticket or event and evicts nothing. cachedOnly: only the read the coordinator already has, never running the
   * status command. Undefined when leasing is off (nothing is read), status is unknown, or the status is older than
   * decideAcquire accepts (it would refuse every model as stale, which is not a fit verdict).
   */
  async previewFit(models: ReadonlyArray<{ model: string; engine: string; numCtx: number }>, opts: { cachedOnly?: boolean } = {}): Promise<ReadonlyMap<string, Decision> | undefined> {
    if (this.mode === 'off') return undefined;
    const snap = await this.snapshot(false, undefined, opts.cachedOnly);
    if (!snap.read.ok || !snap.gpu || snap.gpu.statusAgeMs > MAX_STATUS_AGE_MS) return undefined;
    const out = new Map<string, Decision>();
    for (const m of models) {
      const n = this.needFor(snap, m.model, m.engine, m.numCtx, undefined);
      out.set(m.model, this.decide(snap, { holder: 'routing-preview', priority: 'interactive', needMiB: n.needMiB, needRamMiB: n.needRamMiB, modelId: m.model, engine: m.engine, numCtx: m.numCtx }, n.safetyMiB));
    }
    return out;
  }

  /** Models the engines report resident (status read, 2 s cache; cachedOnly as for previewFit). Undefined when unknown or stale. */
  async residentModels(opts: { cachedOnly?: boolean } = {}): Promise<ReadonlySet<string> | undefined> {
    if (this.mode === 'off') return undefined;
    const read = opts.cachedOnly ? this.deps.status.cached() : await this.deps.status.read();
    if (!read?.ok || this.now() - read.readAtMs > MAX_STATUS_AGE_MS) return undefined;
    return new Set(read.status.loadedModels.map((m) => m.id));
  }

  /**
   * Background tick (stable ids, done-record in the same transaction, bounded): auto-release holders that stopped
   * renewing, and report once each holder that ignored a release request. With nothing changed it writes nothing.
   */
  sweep(): { expired: number; overdueReported: number } {
    const nowMs = this.now();
    let expired = 0;
    let overdueReported = 0;
    for (const row of this.store.stale(nowMs)) {
      this.deps.db.transaction(() => {
        if (!this.store.end(row.id, null, nowMs, 'holder stopped renewing (TTL + 60 s grace)', 'expired').changed) return;
        recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId: row.id, eventType: 'gpu_lease_expired', actor: 'core:gpu', metadata: { holder: row.holder } });
        expired += 1;
      });
    }
    for (const row of this.store.overdue(nowMs)) {
      this.deps.db.transaction(() => {
        if (!this.store.markOverdueNotified(row.id, nowMs)) return;
        recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId: row.id, eventType: 'gpu_lease_release_overdue', actor: 'core:gpu', metadata: { holder: row.holder, purpose: row.purpose, note: 'not stopped; waiting for the holder' } });
        overdueReported += 1;
      });
    }
    return { expired, overdueReported };
  }

  /**
   * Background tick: unload models this Core loaded that have been idle for `idleMs`. off: nothing. observe: records once
   * per idle model what enforce would do. enforce: one verified unload per tick, only when no Pandesh work is running and
   * no lease names the model; after RECLAIM_MAX_FAILURES failures a model is left alone. Never touches a model that is not
   * in this Core's own residency record. With nothing idle it reads and writes nothing.
   */
  reclaimIdle(idleMs: number): Promise<{ reclaimed: string[]; observed: string[] }> {
    return this.serial(async () => {
      const out = { reclaimed: [] as string[], observed: [] as string[] };
      if (this.mode === 'off' || idleMs <= 0 || this.deps.coreBusy()) return out;
      const nowMs = this.now();
      const leased = new Set(this.store.active().map((l) => l.modelId).filter(Boolean));
      for (const [key, rec] of [...this.coreLoaded]) {
        if (nowMs - rec.lastUsedMs < idleMs || leased.has(rec.model) || rec.reclaimFailures >= RECLAIM_MAX_FAILURES) continue;
        const engine = this.deps.engines[rec.engine];
        const resident = engine ? await this.residentBounded(engine) : undefined;
        if (resident && !resident.some((m) => m.model === rec.model)) { this.coreLoaded.delete(key); continue; } // already gone
        if (!resident) continue; // the engine did not answer: leave it
        if (this.mode === 'observe') {
          if (rec.observedIdle) continue;
          rec.observedIdle = true;
          this.event(key, 'gpu_idle_reclaim_observed', { engine: rec.engine, model: rec.model, idle_ms: nowMs - rec.lastUsedMs });
          out.observed.push(key);
          continue;
        }
        const r = await this.unloadVerifiedNow(rec.engine, rec.model, rec.vramMiB ?? 0);
        if (r.result.outcome === 'ok') {
          this.event(key, 'gpu_idle_reclaimed', { engine: rec.engine, model: rec.model, idle_ms: nowMs - rec.lastUsedMs, freed_mib: r.freedMiB });
          out.reclaimed.push(key);
        } else {
          rec.reclaimFailures += 1;
          this.event(key, 'gpu_idle_reclaim_failed', { engine: rec.engine, model: rec.model, outcome: r.result.outcome, failures: rec.reclaimFailures });
        }
        break; // bounded: one unload per tick
      }
      return out;
    });
  }

  /** One read-only status for diagnostics/health: no engine call and no status command (cached read only). */
  coordinationSummary(env: Record<string, string | undefined> = process.env): Record<string, unknown> {
    const last = this.deps.status.cached();
    return {
      lease_mode: this.mode,
      gateway_mode: gatewayModeEnabled(env) ? 'on' : 'off',
      gateway_url: gatewayModeEnabled(env) ? gatewayUrl(env) : null,
      idle_reclaim_min: resolveIdleReclaimMs(env.PANDESH_GPU_IDLE_RECLAIM_MIN) / 60_000,
      active_leases: this.store.active().length,
      owned_models: [...this.coreLoaded.values()].map((m) => ({ engine: m.engine, model: m.model, idle_ms: this.now() - m.lastUsedMs, reclaim_failures: m.reclaimFailures })),
      gpu: last?.ok ? { free_mib: last.status.gpu.freeMiB, total_mib: last.status.gpu.totalMiB, status_age_ms: this.now() - last.readAtMs } : null,
      gpu_status: last ? (last.ok ? 'ok' : last.reason) : 'no status read yet',
    };
  }

  // ---- Core's own loads ------------------------------------------------------------------------------------------

  /**
   * Called before Core loads a model for a turn. off: proceed (nothing read). observe: evaluate (cached read) + record,
   * proceed. enforce: evict own idle models if that makes it fit, wait (bounded, asking background holders to release),
   * or refuse with the numbers. A model already resident at this context is admitted without reading the machine.
   * Never swaps the model: the caller decides what an explicit selection allows.
   */
  async admitLoad(input: { model: string; engine: string; numCtx: number; attemptId: string; signal?: AbortSignal; leaseId?: string }): Promise<AdmitResult> {
    // off: nothing is gated and nothing is evicted, so neither ownership nor reservations are tracked.
    if (this.mode === 'off') return { kind: 'proceed', waitedMs: 0 };
    const started = this.now();
    const engine = this.deps.engines[input.engine];
    const resident = engine ? await this.residentBounded(engine) : undefined;
    // Using a model that is already resident (whoever loaded it) needs no admission and transfers no ownership.
    if (resident?.some((m) => m.model === input.model && (m.contextLength ?? 0) >= input.numCtx)) {
      const own = this.coreLoaded.get(`${input.engine}:${input.model}`);
      if (own) { own.lastUsedMs = this.now(); own.observedIdle = false; } // in use again: the idle clock restarts
      return { kind: 'proceed', waitedMs: 0 };
    }
    for (;;) {
      const step = await this.serial(() => this.admitOnce(input, started));
      if (step !== 'wait') return step;
      if (this.now() - started > ADMIT_MAX_WAIT_MS || input.signal?.aborted) {
        return { kind: 'refuse', outcome: 'lease_wait', reason: `still waiting for the GPU after ${Math.round((this.now() - started) / 1000)} s`, waitedMs: this.now() - started };
      }
      await this.sleep(3_000);
    }
  }

  private async admitOnce(input: { model: string; engine: string; numCtx: number; attemptId: string; leaseId?: string }, started: number): Promise<AdmitResult | 'wait'> {
    // observe never acts on the answer, so a cached read is enough; enforce decides on a fresh one.
    const snap = await this.snapshot(this.mode === 'enforce', input.attemptId);
    // DR-20: no InferenceLab on this PC means nothing to gate on; chat must not wait for or fail on a missing helper.
    if (!snap.read.ok && snap.read.notInstalled) return { kind: 'proceed', waitedMs: this.now() - started };
    const n = this.needFor(snap, input.model, input.engine, input.numCtx, undefined);
    // A load done under a lease the caller already holds is covered by that reservation (it must not count against itself).
    const lease = input.leaseId ? this.store.get(input.leaseId) : undefined;
    if (lease?.status === 'active' && n.needMiB <= lease.needMiB) {
      this.event(input.attemptId, 'gpu_admission_under_lease', { model: input.model, lease_id: lease.id, need_mib: n.needMiB, lease_mib: lease.needMiB, unmeasured: !n.measured });
      // The lease already reserves the memory; the ticket only records the load so a confirmed load becomes Core's.
      return { kind: 'proceed', waitedMs: this.now() - started, ticket: this.newTicket(input, n.needMiB, false, n.needRamMiB) };
    }
    const holder = lease?.status === 'active' ? lease.holder : `core:${input.attemptId}`;
    const decision = this.decide(snap, { holder, priority: 'interactive', needMiB: n.needMiB, needRamMiB: n.needRamMiB, modelId: input.model, engine: input.engine, numCtx: input.numCtx }, n.safetyMiB);
    const facts = { model: input.model, num_ctx: input.numCtx, need_mib: decision.needMiB, safety_mib: n.safetyMiB, exact_footprint: n.exact, unmeasured: !n.measured };
    if (this.mode === 'observe') {
      this.event(input.attemptId, 'gpu_admission_observed', { ...facts, decision: decision.kind, reason: decision.reason });
      // Nothing is gated in observe, so nothing is reserved; the ticket only lets a confirmed load become Core's.
      return { kind: 'proceed', waitedMs: 0, ticket: this.newTicket(input, decision.needMiB, false, n.needRamMiB) };
    }
    if (decision.kind === 'grant') {
      for (const m of decision.evict) {
        const r = await this.unloadVerifiedNow(m.engine, m.modelId, m.vramMiB);
        if (r.result.outcome !== 'ok') return { kind: 'refuse', outcome: r.result.outcome, reason: `could not free ${m.modelId}: ${r.result.outcome}`, waitedMs: this.now() - started };
      }
      if (decision.evict.length) {
        // Something else may have taken the freed memory meanwhile: decide again on fresh numbers before admitting.
        const fresh = await this.snapshot(true, input.attemptId);
        const again = this.decide(fresh, { holder, priority: 'interactive', needMiB: n.needMiB, needRamMiB: n.needRamMiB, modelId: input.model, engine: input.engine, numCtx: input.numCtx }, n.safetyMiB);
        if (again.kind !== 'grant' || again.evict.length) {
          this.event(input.attemptId, 'gpu_admission_recheck_failed', { ...facts, evicted: decision.evict.map((m) => m.modelId), after: again.kind, reason: again.reason });
          return again.kind === 'refuse' ? { kind: 'refuse', outcome: 'refused_no_lease', reason: again.reason, waitedMs: this.now() - started } : 'wait';
        }
      }
      const ticket = this.newTicket(input, decision.needMiB, decision.needMiB > 0 || n.needRamMiB > 0, n.needRamMiB);
      this.event(input.attemptId, 'gpu_admission_granted', { ...facts, evicted: decision.evict.map((m) => m.modelId), waited_ms: this.now() - started });
      return { kind: 'proceed', waitedMs: this.now() - started, ticket };
    }
    if (decision.kind === 'refuse') {
      this.event(input.attemptId, 'gpu_admission_refused', { ...facts, reason: decision.reason });
      return { kind: 'refuse', outcome: 'refused_no_lease', reason: decision.reason, waitedMs: this.now() - started };
    }
    for (const id of decision.requestRelease) this.requestRelease(id, `Pandesh needs the GPU for a conversation (${input.model})`);
    return 'wait';
  }

  /**
   * After a load timed out: was it really memory? A model resident only partly in VRAM is a partial offload; a GPU
   * with (almost) no free memory is out of memory; otherwise it stays a timeout. Unknown state stays a timeout.
   */
  async classifyLoadFailure(engineId: string, model: string): Promise<EngineOutcome> {
    if (this.mode === 'off') return 'load_timeout';
    const engine = this.deps.engines[engineId];
    const resident = engine ? await this.residentBounded(engine) : undefined;
    const entry = resident?.find((m) => m.model === model);
    if (entry && typeof entry.vramBytes === 'number' && typeof entry.sizeBytes === 'number' && entry.vramBytes < entry.sizeBytes * 0.98) return 'partial_offload';
    const snap = await this.snapshot(true);
    if (snap.gpu && !snap.gpu.cpuOnly && snap.gpu.totalMiB - snap.gpu.usedMiB < 512) return 'oom';
    return 'load_timeout';
  }

  /** Unload and confirm the memory actually came back (status reads, ≤30 s). An explicit operator action. */
  unloadVerified(engineId: string, model: string, expectedMiB: number): Promise<{ result: EngineOpResult; freedMiB: number }> {
    return this.serial(() => this.unloadVerifiedNow(engineId, model, expectedMiB));
  }

  private async unloadVerifiedNow(engineId: string, model: string, expectedMiB: number): Promise<{ result: EngineOpResult; freedMiB: number }> {
    const engine = this.deps.engines[engineId];
    if (!engine) return { result: { outcome: 'unsupported', engine: engineId, model, latencyMs: 0, detail: 'unknown engine' }, freedMiB: 0 };
    const beforeSnap = await this.snapshot(true);
    const before = beforeSnap.gpu?.usedMiB;
    const result = await engine.unload(model);
    if (result.outcome !== 'ok') return { result, freedMiB: 0 };
    this.coreLoaded.delete(`${engineId}:${model}`);
    // DR-20: with no GPU there is no VRAM to watch come back; the engine's own answer is the verification.
    if (beforeSnap.gpu?.cpuOnly) return { result, freedMiB: 0 };
    // Unknown stays unknown: without a measurement the unload is not verified, and callers do not proceed on it.
    if (before == null) {
      const unknown: EngineOpResult = { ...result, outcome: 'unload_unverified', detail: 'GPU measurement unavailable: the freed memory could not be verified' };
      this.event(`${engineId}:${model}`, 'inference_op', { op: 'unload', engine: engineId, model, outcome: unknown.outcome, latency_ms: result.latencyMs, detail: unknown.detail });
      return { result: unknown, freedMiB: 0 };
    }
    const verified = await this.waitForFree(before, expectedMiB);
    const final: EngineOpResult = verified.ok ? result : { ...result, outcome: 'unload_unverified', detail: `VRAM dropped ${verified.freedMiB} MiB of ~${expectedMiB} within ${VERIFY_FREE_TIMEOUT_MS / 1000} s` };
    this.event(`${engineId}:${model}`, 'inference_op', { op: 'unload', engine: engineId, model, outcome: final.outcome, latency_ms: result.latencyMs, vram_before: before, freed_mib: verified.freedMiB });
    return { result: final, freedMiB: verified.freedMiB };
  }

  private async waitForFree(usedBefore: number, expectedMiB: number): Promise<{ ok: boolean; freedMiB: number }> {
    const deadline = this.now() + VERIFY_FREE_TIMEOUT_MS;
    let freed = 0;
    let measured = false;
    for (;;) {
      const used = (await this.snapshot(true)).gpu?.usedMiB;
      if (used != null) { freed = usedBefore - used; measured = true; }
      // Verified only on a real measurement (never on "no reading", even when little was expected).
      if (measured && freed >= 0.8 * expectedMiB) return { ok: true, freedMiB: freed };
      if (this.now() >= deadline) return { ok: false, freedMiB: Math.max(0, freed) };
      await this.sleep(2_000);
    }
  }

  /** Load with admission, measured VRAM, and the outcome recorded. */
  async load(engineId: string, model: string, opts: { numCtx?: number; attemptId?: string; leaseId?: string; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<EngineOpResult & { vramDeltaMiB?: number }> {
    const engine = this.deps.engines[engineId];
    if (!engine) return { outcome: 'unsupported', engine: engineId, model, latencyMs: 0, detail: 'unknown engine' };
    const numCtx = opts.numCtx ?? 32_768;
    const attemptId = opts.attemptId ?? `op:${engineId}:${model}`;
    const admit = await this.admitLoad({ model, engine: engineId, numCtx, attemptId, leaseId: opts.leaseId, ...(opts.signal ? { signal: opts.signal } : {}) });
    if (admit.kind === 'refuse') return { outcome: admit.outcome, engine: engineId, model, latencyMs: admit.waitedMs, detail: admit.reason };
    const before = (await this.snapshot(true)).gpu?.usedMiB;
    const result = await engine.load(model, { numCtx: opts.numCtx, ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) });
    const after = (await this.snapshot(true)).gpu?.usedMiB;
    const delta = before != null && after != null ? after - before : undefined;
    // Ownership only on a confirmed load (the engine reports it resident); the reservation ends either way.
    const vramMiB = engineId !== 'ollama' && delta != null ? Math.max(0, delta) : undefined;
    if (admit.ticket) await this.confirmLoad(admit, result.outcome === 'ok', vramMiB);
    else if (result.outcome === 'ok' && this.mode === 'off') this.noteCoreLoaded(engineId, model, numCtx, vramMiB); // explicit host load, issued by this Core
    if (result.outcome !== 'ok') this.coreLoaded.delete(`${engineId}:${model}`);
    this.event(`${engineId}:${model}`, 'inference_op', { op: 'load', engine: engineId, model, outcome: result.outcome, latency_ms: result.latencyMs, vram_before: before, vram_after: after, num_ctx: opts.numCtx, detail: result.detail?.slice(0, 200) });
    return { ...result, vramDeltaMiB: delta };
  }

  /** One short generation (qualification); outcome and timings recorded. Engines load on demand, so it is admitted too. */
  async infer(engineId: string, model: string, prompt: string, opts: { numCtx?: number; maxTokens?: number; leaseId?: string } = {}): Promise<EngineOpResult & { text?: string; outputTokens?: number; firstTokenMs?: number }> {
    const engine = this.deps.engines[engineId];
    if (!engine) return { outcome: 'unsupported', engine: engineId, model, latencyMs: 0, detail: 'unknown engine' };
    const admit = await this.admitLoad({ model, engine: engineId, numCtx: opts.numCtx ?? 32_768, attemptId: `op:infer:${engineId}:${model}`, leaseId: opts.leaseId });
    if (admit.kind === 'refuse') return { outcome: admit.outcome, engine: engineId, model, latencyMs: admit.waitedMs, detail: admit.reason };
    const r = await engine.infer(model, prompt, opts);
    this.event(`${engineId}:${model}`, 'inference_op', { op: 'infer', engine: engineId, model, outcome: r.outcome, latency_ms: r.latencyMs, output_tokens: r.outputTokens, first_token_ms: r.firstTokenMs });
    return r;
  }

  /**
   * Switch: unload `from` (verified), load `to`. If `to` fails, `from` is loaded again (recovery) and both outcomes
   * are returned.
   */
  async switchModel(from: { engine: string; model: string; vramMiB: number; numCtx?: number } | undefined, to: { engine: string; model: string; numCtx?: number }, opts: { leaseId?: string } = {}): Promise<{ unload?: EngineOpResult; load: EngineOpResult; recovery?: EngineOpResult }> {
    let unload: EngineOpResult | undefined;
    if (from) {
      unload = (await this.unloadVerified(from.engine, from.model, from.vramMiB)).result;
      if (unload.outcome !== 'ok') return { unload, load: { outcome: 'lease_wait', engine: to.engine, model: to.model, latencyMs: 0, detail: 'previous model was not freed; switch not attempted' } };
    }
    const load = await this.load(to.engine, to.model, { numCtx: to.numCtx, leaseId: opts.leaseId });
    if (load.outcome === 'ok' || !from) return { unload, load };
    const recovery = await this.load(from.engine, from.model, { numCtx: from.numCtx, leaseId: opts.leaseId });
    return { unload, load, recovery };
  }
}

