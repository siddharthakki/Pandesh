/**
 * Inference coordinator: Core's GPU lease authority and engine operator (InferenceLab GPU Lease Protocol v1.1).
 *
 * Not a second resource manager: it reads the machine through InferenceLab's status command, decides with
 * `decideAcquire`, and acts only through the engines' own APIs. It never starts or kills a process. External GPU users
 * (ComfyUI, Blender, games, the desktop) are counted and never reclaimed. A background holder that must make room is
 * asked to release (cooperative); if it does not, Core waits and says so.
 *
 * Mode (`PANDESH_GPU_LEASE_MODE`): off (default) = routes answer, Core's own loads are not gated and no status is read
 * on the turn path; observe = Core's loads are evaluated and the decision recorded, never blocked; enforce = Core's
 * own loads go through admission too (scratch qualification only until the owner says otherwise).
 */
import type { CoreDatabase } from '../../db/connection';
import { recordRuntimeEvent } from '../../domain/runtimeEvents';
import { decideAcquire, safetyMarginMiB, SAFETY_MIB, type CoreResidentModel, type Decision, type GpuView, type LeasePriority } from './gpuLeaseDecision';
import { GpuLeaseStore, toActiveLease, type LeaseRow } from './gpuLeaseStore';
import { measuredFootprint, serverKvType, type InferenceLabStatusReader, type StatusRead } from './inferenceLabStatus';
import type { EngineAdapter, EngineOpResult, EngineOutcome } from './engineAdapters';

export type LeaseMode = 'off' | 'observe' | 'enforce';
export function resolveLeaseMode(raw: string | undefined = process.env.PANDESH_GPU_LEASE_MODE): LeaseMode {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'observe' || v === 'enforce' ? v : 'off';
}

export const RELEASE_DEADLINE_S = 60;
export const VERIFY_FREE_TIMEOUT_MS = 30_000;
export const ADMIT_MAX_WAIT_MS = 60_000;
const MAX_DURATION_S = 6 * 3600;
/** A model InferenceLab never measured is assumed to need this much (conservative), and the decision says it was unmeasured. */
export const UNMEASURED_DEFAULT_MIB = 8_192;

export interface AcquireBody { holder: string; purpose?: string; priority: LeasePriority; expected_peak_vram_mib: number; context?: number; max_duration_s?: number; model_id?: string; engine?: string }

export interface CoordinatorDeps {
  db: CoreDatabase;
  status: InferenceLabStatusReader;
  engines: Record<string, EngineAdapter>;
  /** True while a Pandesh turn or governed capability is running: Core's resident models are then in use. */
  coreBusy: (excludingAttemptId?: string) => boolean;
  mode?: LeaseMode;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Snapshot { read: StatusRead; gpu?: GpuView; core: CoreResidentModel[] }

export class InferenceCoordinator {
  readonly mode: LeaseMode;
  private readonly store: GpuLeaseStore;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Models Core loaded on engines whose residency the status command cannot measure (llama-swap backends): VRAM delta at load. */
  private readonly coreLoadedElsewhere = new Map<string, { engine: string; model: string; vramMiB: number }>();

  constructor(private readonly deps: CoordinatorDeps) {
    this.mode = deps.mode ?? resolveLeaseMode();
    this.store = new GpuLeaseStore(deps.db);
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  // ---- measurements --------------------------------------------------------------------------------------------

  private async snapshot(fresh = false, excludingAttemptId?: string): Promise<Snapshot> {
    const read = await this.deps.status.read({ fresh });
    if (!read.ok) return { read, core: [] };
    const s = read.status;
    const elsewhere = [...this.coreLoadedElsewhere.values()];
    const elsewhereMiB = elsewhere.reduce((n, m) => n + m.vramMiB, 0);
    const busy = this.deps.coreBusy(excludingAttemptId);
    const leasedModels = new Set(this.store.active().map((l) => l.modelId).filter(Boolean));
    const core: CoreResidentModel[] = [
      ...s.loadedModels.filter((m) => !leasedModels.has(m.id)).map((m) => ({ modelId: m.id, engine: m.engine, vramMiB: m.vramMiB, busy })),
      ...elsewhere.map((m) => ({ modelId: m.model, engine: m.engine, vramMiB: m.vramMiB, busy })),
    ];
    const gpu: GpuView = {
      totalMiB: s.gpu.totalMiB, usedMiB: s.gpu.usedMiB,
      externalMiB: Math.max(0, s.externalVramMiB - elsewhereMiB),
      statusAgeMs: this.now() - read.readAtMs,
    };
    return { read, gpu, core };
  }

  private decide(snap: Snapshot, req: { holder: string; priority: LeasePriority; needMiB: number; modelId?: string; engine?: string }, safetyMiB = SAFETY_MIB): Decision {
    const leases = this.store.active().filter((l) => l.holder !== req.holder).map(toActiveLease);
    return decideAcquire(snap.gpu, snap.core, leases, req, { nowMs: this.now(), safetyMiB });
  }

  private event(entityId: string, eventType: string, metadata: Record<string, unknown>): void {
    this.deps.db.transaction(() => recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId, eventType, actor: 'core:gpu', metadata }));
  }

  // ---- v1.1 lease API --------------------------------------------------------------------------------------------

  async acquire(body: AcquireBody): Promise<Record<string, unknown>> {
    const nowMs = this.now();
    const existing = this.store.activeForHolder(body.holder);
    if (existing) {
      // One active lease per holder: a retried acquire is answered with the lease it already has (idempotent).
      const renewed = this.store.renew(existing.id, body.holder, nowMs)!;
      return this.grantBody(renewed, 'already held by this holder', []);
    }
    const snap = await this.snapshot(true);
    const fp = snap.read.ok && body.model_id && body.engine && body.context
      ? measuredFootprint(snap.read.status, body.model_id, body.engine, body.context, serverKvType(snap.read.status))
      : undefined;
    const safetyMiB = safetyMarginMiB(fp && body.expected_peak_vram_mib <= fp.mib ? fp : undefined);
    const decision = this.decide(snap, { holder: body.holder, priority: body.priority, needMiB: body.expected_peak_vram_mib, modelId: body.model_id, engine: body.engine }, safetyMiB);
    if (decision.kind === 'refuse') {
      this.event(body.holder, 'gpu_lease_refused', { holder: body.holder, purpose: body.purpose, need_mib: decision.needMiB, ceiling_mib: decision.ceilingMiB, reason: decision.reason });
      return { status: 'refuse', lease_id: null, reason: decision.reason, need_mib: decision.needMiB, available_mib: decision.availableMiB };
    }
    if (decision.kind === 'wait') {
      for (const id of decision.requestRelease) this.requestRelease(id, `interactive request from ${body.holder}`);
      return { status: 'wait', lease_id: null, reason: decision.reason, need_mib: decision.needMiB, available_mib: decision.availableMiB };
    }
    const evicted: Array<{ model_id: string; freed_mib: number; outcome: EngineOutcome }> = [];
    for (const m of decision.evict) {
      const r = await this.unloadVerified(m.engine, m.modelId, m.vramMiB);
      evicted.push({ model_id: m.modelId, freed_mib: r.freedMiB, outcome: r.result.outcome });
      if (r.result.outcome !== 'ok') return { status: 'wait', lease_id: null, reason: `could not free Pandesh's ${m.modelId} (${r.result.outcome})`, need_mib: decision.needMiB };
    }
    const used = (await this.snapshot(true)).gpu?.usedMiB ?? snap.gpu!.usedMiB;
    const row = this.deps.db.transaction(() => {
      const inserted = this.store.insert({
        holder: body.holder, purpose: body.purpose ?? '', priority: body.priority, needMiB: decision.needMiB,
        modelId: body.model_id, engine: body.engine, context: body.context, nowMs: this.now(), usedAtGrantMiB: used,
        maxDurationS: Math.min(Math.max(30, body.max_duration_s ?? 1800), MAX_DURATION_S),
      });
      recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId: inserted.id, eventType: 'gpu_lease_granted', actor: 'core:gpu', metadata: { holder: body.holder, purpose: body.purpose, priority: body.priority, need_mib: decision.needMiB, evicted } });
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
    const before = this.store.get(body.lease_id);
    if (!before || before.holder !== body.holder) return { status: 'unknown_lease' };
    if (before.status !== 'active') return { status: 'already_released', freed_vram_mib: 0, verified_free: true };
    const usedBefore = (await this.snapshot(true)).gpu?.usedMiB;
    this.deps.db.transaction(() => {
      this.store.end(body.lease_id, body.holder, this.now(), 'released by holder', 'released');
      recordRuntimeEvent(this.deps.db, { domain: 'gpu', entityId: body.lease_id, eventType: 'gpu_lease_released', actor: 'core:gpu', metadata: { holder: body.holder } });
    });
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
      core_own_leases: snap.core.map((m) => ({ model_id: m.modelId, engine: m.engine, vram_mib: m.vramMiB, in_use: m.busy })),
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

  // ---- Core's own loads ------------------------------------------------------------------------------------------

  /**
   * Called before Core loads a model for a turn. off: proceed (no status read). observe: evaluate + record, proceed.
   * enforce: evict own idle models if that makes it fit, wait (bounded, asking background holders to release),
   * or refuse with the numbers. Never swaps the model: the caller decides what an explicit selection allows.
   */
  async admitLoad(input: { model: string; engine: string; numCtx: number; attemptId: string; signal?: AbortSignal; leaseId?: string }): Promise<{ kind: 'proceed'; waitedMs: number } | { kind: 'refuse'; outcome: EngineOutcome; reason: string; waitedMs: number }> {
    if (this.mode === 'off') return { kind: 'proceed', waitedMs: 0 };
    const started = this.now();
    for (;;) {
      const snap = await this.snapshot(true, input.attemptId);
      const fp = snap.read.ok ? measuredFootprint(snap.read.status, input.model, input.engine, input.numCtx, serverKvType(snap.read.status)) : undefined;
      const measured = fp?.mib;
      const need = measured ?? UNMEASURED_DEFAULT_MIB;
      const safetyMiB = safetyMarginMiB(fp);
      // A load done under a lease the caller already holds is covered by that reservation (it must not count against itself).
      const lease = input.leaseId ? this.store.get(input.leaseId) : undefined;
      if (lease?.status === 'active' && need <= lease.needMiB) {
        this.event(input.attemptId, 'gpu_admission_under_lease', { model: input.model, lease_id: lease.id, need_mib: need, lease_mib: lease.needMiB, unmeasured: measured == null });
        return { kind: 'proceed', waitedMs: this.now() - started };
      }
      // The calling turn is excluded from "busy": its model is not loaded yet, so only OTHER running work blocks eviction.
      const decision = this.decide(snap, { holder: lease?.status === 'active' ? lease.holder : `core:${input.attemptId}`, priority: 'interactive', needMiB: need, modelId: input.model, engine: input.engine }, safetyMiB);
      if (this.mode === 'observe') {
        this.event(input.attemptId, 'gpu_admission_observed', { model: input.model, decision: decision.kind, need_mib: decision.needMiB, safety_mib: safetyMiB, exact_footprint: Boolean(fp?.exact), reason: decision.reason });
        return { kind: 'proceed', waitedMs: 0 };
      }
      if (decision.kind === 'grant') {
        for (const m of decision.evict) {
          const r = await this.unloadVerified(m.engine, m.modelId, m.vramMiB);
          if (r.result.outcome !== 'ok') return { kind: 'refuse', outcome: r.result.outcome, reason: `could not free ${m.modelId}: ${r.result.outcome}`, waitedMs: this.now() - started };
        }
        this.event(input.attemptId, 'gpu_admission_granted', { model: input.model, need_mib: decision.needMiB, safety_mib: safetyMiB, exact_footprint: Boolean(fp?.exact), evicted: decision.evict.map((m) => m.modelId), waited_ms: this.now() - started });
        return { kind: 'proceed', waitedMs: this.now() - started };
      }
      if (decision.kind === 'refuse') {
        this.event(input.attemptId, 'gpu_admission_refused', { model: input.model, need_mib: decision.needMiB, safety_mib: safetyMiB, exact_footprint: Boolean(fp?.exact), reason: decision.reason });
        return { kind: 'refuse', outcome: 'refused_no_lease', reason: decision.reason, waitedMs: this.now() - started };
      }
      for (const id of decision.requestRelease) this.requestRelease(id, `Pandesh needs the GPU for a conversation (${input.model})`);
      if (this.now() - started > ADMIT_MAX_WAIT_MS || input.signal?.aborted) {
        return { kind: 'refuse', outcome: 'lease_wait', reason: `still waiting for the GPU after ${Math.round((this.now() - started) / 1000)} s: ${decision.reason}`, waitedMs: this.now() - started };
      }
      await this.sleep(3_000);
    }
  }

  /**
   * After a load timed out: was it really memory? A model resident only partly in VRAM is a partial offload; a GPU
   * with (almost) no free memory is out of memory; otherwise it stays a timeout. Unknown state stays a timeout.
   */
  async classifyLoadFailure(engineId: string, model: string): Promise<EngineOutcome> {
    if (this.mode === 'off') return 'load_timeout';
    const engine = this.deps.engines[engineId];
    const resident = engine ? await engine.resident() : undefined;
    const entry = resident?.find((m) => m.model === model);
    if (entry && typeof entry.vramBytes === 'number' && typeof entry.sizeBytes === 'number' && entry.vramBytes < entry.sizeBytes * 0.98) return 'partial_offload';
    const snap = await this.snapshot(true);
    if (snap.gpu && snap.gpu.totalMiB - snap.gpu.usedMiB < 512) return 'oom';
    return 'load_timeout';
  }

  /** Unload and confirm the memory actually came back (status reads, ≤30 s). */
  async unloadVerified(engineId: string, model: string, expectedMiB: number): Promise<{ result: EngineOpResult; freedMiB: number }> {
    const engine = this.deps.engines[engineId];
    if (!engine) return { result: { outcome: 'unsupported', engine: engineId, model, latencyMs: 0, detail: 'unknown engine' }, freedMiB: 0 };
    const before = (await this.snapshot(true)).gpu?.usedMiB;
    const result = await engine.unload(model);
    if (result.outcome !== 'ok' || before == null) return { result, freedMiB: 0 };
    const verified = await this.waitForFree(before, expectedMiB);
    this.coreLoadedElsewhere.delete(`${engineId}:${model}`);
    const final: EngineOpResult = verified.ok ? result : { ...result, outcome: 'unload_unverified', detail: `VRAM dropped ${verified.freedMiB} MiB of ~${expectedMiB} within ${VERIFY_FREE_TIMEOUT_MS / 1000} s` };
    this.event(`${engineId}:${model}`, 'inference_op', { op: 'unload', engine: engineId, model, outcome: final.outcome, latency_ms: result.latencyMs, vram_before: before, freed_mib: verified.freedMiB });
    return { result: final, freedMiB: verified.freedMiB };
  }

  private async waitForFree(usedBefore: number, expectedMiB: number): Promise<{ ok: boolean; freedMiB: number }> {
    const deadline = this.now() + VERIFY_FREE_TIMEOUT_MS;
    let freed = 0;
    for (;;) {
      const used = (await this.snapshot(true)).gpu?.usedMiB;
      if (used != null) freed = usedBefore - used;
      if (freed >= 0.8 * expectedMiB) return { ok: true, freedMiB: freed };
      if (this.now() >= deadline) return { ok: false, freedMiB: Math.max(0, freed) };
      await this.sleep(2_000);
    }
  }

  /** Load with admission, measured VRAM, and the outcome recorded. */
  async load(engineId: string, model: string, opts: { numCtx?: number; attemptId?: string; leaseId?: string } = {}): Promise<EngineOpResult & { vramDeltaMiB?: number }> {
    const engine = this.deps.engines[engineId];
    if (!engine) return { outcome: 'unsupported', engine: engineId, model, latencyMs: 0, detail: 'unknown engine' };
    const admit = await this.admitLoad({ model, engine: engineId, numCtx: opts.numCtx ?? 32_768, attemptId: opts.attemptId ?? `op:${engineId}:${model}`, leaseId: opts.leaseId });
    if (admit.kind === 'refuse') return { outcome: admit.outcome, engine: engineId, model, latencyMs: admit.waitedMs, detail: admit.reason };
    const before = (await this.snapshot(true)).gpu?.usedMiB;
    const result = await engine.load(model, { numCtx: opts.numCtx });
    const after = (await this.snapshot(true)).gpu?.usedMiB;
    const delta = before != null && after != null ? after - before : undefined;
    if (result.outcome === 'ok' && engineId !== 'ollama' && delta != null) this.coreLoadedElsewhere.set(`${engineId}:${model}`, { engine: engineId, model, vramMiB: Math.max(0, delta) });
    this.event(`${engineId}:${model}`, 'inference_op', { op: 'load', engine: engineId, model, outcome: result.outcome, latency_ms: result.latencyMs, vram_before: before, vram_after: after, num_ctx: opts.numCtx, detail: result.detail?.slice(0, 200) });
    return { ...result, vramDeltaMiB: delta };
  }

  /** One short generation on an already-admitted model (qualification); outcome and timings recorded. */
  async infer(engineId: string, model: string, prompt: string, opts: { numCtx?: number; maxTokens?: number; leaseId?: string } = {}): Promise<EngineOpResult & { text?: string; outputTokens?: number; firstTokenMs?: number }> {
    const engine = this.deps.engines[engineId];
    if (!engine) return { outcome: 'unsupported', engine: engineId, model, latencyMs: 0, detail: 'unknown engine' };
    // Engines load on demand, so an inference is also a load: admit it (free when the model is already resident).
    const admit = await this.admitLoad({ model, engine: engineId, numCtx: opts.numCtx ?? 32_768, attemptId: `op:infer:${engineId}:${model}`, leaseId: opts.leaseId });
    if (admit.kind === 'refuse') return { outcome: admit.outcome, engine: engineId, model, latencyMs: admit.waitedMs, detail: admit.reason };
    const r = await engine.infer(model, prompt, opts);
    this.event(`${engineId}:${model}`, 'inference_op', { op: 'infer', engine: engineId, model, outcome: r.outcome, latency_ms: r.latencyMs, output_tokens: r.outputTokens, first_token_ms: r.firstTokenMs });
    return r;
  }

  /**
   * Switch: unload `from` (verified), load `to`. If `to` fails, `from` is loaded again (recovery) and both outcomes
   * are returned. Nothing outside Core's own models is touched.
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
