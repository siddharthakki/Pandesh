/**
 * Migration 56 (Build 241): GPU leases. Core is the lease authority for InferenceLab's GPU Lease Protocol v1.1.
 * Only external holders' leases are stored (InferenceLab scripts, Image Studio, qualification); Core's own resident
 * models are derived from what the engines report, so the implicit Core lease can never drift from reality.
 * One active lease per holder (a retried acquire returns the same lease).
 */
export const MIGRATION_56_GPU_LEASES = `
CREATE TABLE IF NOT EXISTS gpu_leases (
  id TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL CHECK (priority IN ('interactive','background','batch')),
  needMiB INTEGER NOT NULL,
  -- System RAM/commit the holder needs (memory-aware admission; 0 = VRAM only / not stated).
  needRamMiB INTEGER NOT NULL DEFAULT 0,
  modelId TEXT,
  engine TEXT,
  context INTEGER,
  status TEXT NOT NULL CHECK (status IN ('active','released','expired')),
  grantedAtMs INTEGER NOT NULL,
  usedAtGrantMiB INTEGER NOT NULL,
  expiresAtMs INTEGER NOT NULL,
  lastRenewedAtMs INTEGER NOT NULL,
  releaseRequestedAtMs INTEGER,
  releaseRequestReason TEXT,
  releaseDeadlineMs INTEGER,
  overdueNotifiedAtMs INTEGER,
  endedAtMs INTEGER,
  endReason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_gpu_leases_one_active_per_holder ON gpu_leases(holder) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_gpu_leases_status ON gpu_leases(status);
`;
