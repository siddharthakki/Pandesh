/**
 * Persistence for GPU leases (migration 56 `gpu_leases`, core/db/gpuLeaseMigration.ts).
 * Core's own resident models are NOT stored here: they are derived from what the engines report, so the implicit
 * Core lease can never drift from reality. Only external holders' leases (InferenceLab scripts, Image Studio, ...) are.
 */
import type { CoreDatabase } from '../../db/connection';
import { newId } from '../../domain/ids';
import type { ActiveLease, LeasePriority } from './gpuLeaseDecision';

export interface LeaseRow {
  id: string; holder: string; purpose: string; priority: LeasePriority; needMiB: number; needRamMiB: number;
  modelId: string | null; engine: string | null; context: number | null;
  status: 'active' | 'released' | 'expired';
  grantedAtMs: number; usedAtGrantMiB: number; expiresAtMs: number; lastRenewedAtMs: number;
  releaseRequestedAtMs: number | null; releaseRequestReason: string | null; releaseDeadlineMs: number | null;
  overdueNotifiedAtMs: number | null; endedAtMs: number | null; endReason: string | null;
}

export const STALE_GRACE_MS = 60_000;

export class GpuLeaseStore {
  constructor(private readonly db: CoreDatabase) {}

  active(): LeaseRow[] {
    return this.db.all<LeaseRow>(`SELECT * FROM gpu_leases WHERE status = 'active' ORDER BY grantedAtMs`);
  }

  get(id: string): LeaseRow | undefined {
    return this.db.get<LeaseRow>('SELECT * FROM gpu_leases WHERE id = ?', [id]);
  }

  activeForHolder(holder: string): LeaseRow | undefined {
    return this.db.get<LeaseRow>(`SELECT * FROM gpu_leases WHERE holder = ? AND status = 'active'`, [holder]);
  }

  insert(input: { holder: string; purpose: string; priority: LeasePriority; needMiB: number; needRamMiB?: number; modelId?: string; engine?: string; context?: number; nowMs: number; usedAtGrantMiB: number; maxDurationS: number }): LeaseRow {
    const id = newId('gpul');
    this.db.run(
      `INSERT INTO gpu_leases (id, holder, purpose, priority, needMiB, needRamMiB, modelId, engine, context, status, grantedAtMs, usedAtGrantMiB, expiresAtMs, lastRenewedAtMs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      [id, input.holder, input.purpose.slice(0, 200), input.priority, input.needMiB, input.needRamMiB ?? 0, input.modelId ?? null, input.engine ?? null, input.context ?? null,
        input.nowMs, input.usedAtGrantMiB, input.nowMs + input.maxDurationS * 1000, input.nowMs],
    );
    return this.get(id)!;
  }

  /** Heartbeat: extends by the lease's original duration. Only an active lease of the same holder renews. */
  renew(id: string, holder: string, nowMs: number): LeaseRow | undefined {
    const row = this.get(id);
    if (!row || row.holder !== holder || row.status !== 'active') return undefined;
    const duration = row.expiresAtMs - row.lastRenewedAtMs;
    this.db.run(`UPDATE gpu_leases SET lastRenewedAtMs = ?, expiresAtMs = ? WHERE id = ? AND status = 'active'`, [nowMs, nowMs + duration, id]);
    return this.get(id);
  }

  /** Idempotent: a second release of the same lease changes nothing and says so. */
  end(id: string, holder: string | null, nowMs: number, reason: string, status: 'released' | 'expired'): { changed: boolean; row?: LeaseRow } {
    const r = this.db.run(
      `UPDATE gpu_leases SET status = ?, endedAtMs = ?, endReason = ? WHERE id = ? AND status = 'active'${holder ? ' AND holder = ?' : ''}`,
      holder ? [status, nowMs, reason, id, holder] : [status, nowMs, reason, id],
    );
    return { changed: Number(r.changes) > 0, row: this.get(id) };
  }

  /** Marks release_requested once; returns true only when this call set it. */
  requestRelease(id: string, reason: string, nowMs: number, deadlineMs: number): boolean {
    const r = this.db.run(
      `UPDATE gpu_leases SET releaseRequestedAtMs = ?, releaseRequestReason = ?, releaseDeadlineMs = ? WHERE id = ? AND status = 'active' AND releaseRequestedAtMs IS NULL`,
      [nowMs, reason.slice(0, 200), deadlineMs, id],
    );
    return Number(r.changes) > 0;
  }

  /** Leases whose holder stopped renewing (TTL + grace). */
  stale(nowMs: number): LeaseRow[] {
    return this.db.all<LeaseRow>(`SELECT * FROM gpu_leases WHERE status = 'active' AND expiresAtMs + ? < ?`, [STALE_GRACE_MS, nowMs]);
  }

  /** Holders that ignored a release request past its deadline and have not been reported yet. */
  overdue(nowMs: number): LeaseRow[] {
    return this.db.all<LeaseRow>(`SELECT * FROM gpu_leases WHERE status = 'active' AND releaseDeadlineMs IS NOT NULL AND releaseDeadlineMs < ? AND overdueNotifiedAtMs IS NULL`, [nowMs]);
  }

  markOverdueNotified(id: string, nowMs: number): boolean {
    return Number(this.db.run(`UPDATE gpu_leases SET overdueNotifiedAtMs = ? WHERE id = ? AND overdueNotifiedAtMs IS NULL`, [nowMs, id]).changes) > 0;
  }
}

/** `materialized`: the coordinator confirmed THIS lease's model resident in its engine (never inferred from GPU totals). */
export function toActiveLease(row: LeaseRow, materialized: boolean): ActiveLease {
  return { id: row.id, holder: row.holder, priority: row.priority, needMiB: row.needMiB, needRamMiB: row.needRamMiB ?? 0, materialized, releaseRequested: row.releaseRequestedAtMs != null };
}
