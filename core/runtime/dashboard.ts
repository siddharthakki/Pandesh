/**
 * Build 249: the dashboard's one read. Every value comes from Core's own records or a live read of the engines; nothing is
 * estimated or invented, and a value that cannot be read is null with the reason. Read-only: it writes nothing.
 * No message text is included (only models, engines, statuses, times and counts).
 */
import type { CoreDatabase } from '../db/connection';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { parseLocalModelRef } from './inference/engineRegistry';
import { listModelChoices, type EngineView, type ModelChoiceDeps } from './modelChoices';
import { snapshotModels } from './modelAwareness';

export interface DashboardTurn {
  attemptId: string;
  at: string;
  model: string | null;
  /** The local engine (ollama, llama-swap, ...) or `cloud:<provider>`. */
  engine: string | null;
  status: string;
  /** Build 248 task outcome: answered, satisfied, partial, blocked, failed, in_progress. */
  outcome: string | null;
  durationMs: number | null;
  stepCeiling: boolean;
}

export interface Dashboard {
  at: string;
  engines: EngineView[];
  engineProblems: string[];
  gpu: { name: string | null; totalMiB: number | null; freeMiB: number | null; leaseMode: string | null; statusReason: string | null };
  auto: { selectable: boolean; reason?: string };
  recent: DashboardTurn[];
  last24h: {
    turns: number;
    byOutcome: Record<string, number>;
    failed: number;
    stepCeilingHits: number;
    /** The most common failure reasons (numbers removed so the same cause groups), most frequent first. */
    topFailures: Array<{ cause: string; count: number }>;
  };
  pendingApprovals: number;
}

function engineOf(provider: string | null, model: string | null): string | null {
  if (!provider) return null;
  if (provider !== 'ollama') return `cloud:${provider}`;
  return model ? parseLocalModelRef(model).engine : 'ollama';
}

function causeOf(reason: string): string {
  return reason.replace(/\d+(?:\.\d+)?/g, 'N').replace(/\s+/g, ' ').trim().slice(0, 90);
}

export async function buildDashboard(db: CoreDatabase, options: { now?: () => number; recent?: number; choices?: ModelChoiceDeps } = {}): Promise<Dashboard> {
  const now = (options.now ?? Date.now)();
  const since = new Date(now - 24 * 3600_000).toISOString();
  const [choices, snap] = await Promise.all([
    listModelChoices(options.choices),
    snapshotModels().catch(() => undefined),
  ]);
  const health = getActiveInferenceCoordinator()?.healthBody() as { ok?: boolean; mode?: string; free_mib?: number; reason?: string } | undefined;

  const rows = db.all<{ id: string; status: string; createdAt: string; startedAt: string | null; completedAt: string | null; selectedModel: string | null; selectedProvider: string | null; outcome: string | null }>(
    `SELECT a.id, a.status, a.createdAt, a.startedAt, a.completedAt, c.selectedModel, c.selectedProvider, t.status AS outcome
       FROM attempts a
       LEFT JOIN attempt_contexts c ON c.attemptId = a.id
       LEFT JOIN task_outcomes t ON t.attemptId = a.id
      ORDER BY a.createdAt DESC LIMIT ?`, [Math.min(Math.max(options.recent ?? 15, 1), 50)]);
  const ceilingIds = new Set(rows.length
    ? db.all<{ entityId: string }>(`SELECT DISTINCT entityId FROM runtime_events WHERE eventType = 'step_ceiling_reached' AND entityId IN (${rows.map(() => '?').join(',')})`, rows.map((r) => r.id)).map((r) => r.entityId)
    : []);
  const recent: DashboardTurn[] = rows.map((r) => {
    const start = r.startedAt ? Date.parse(r.startedAt) : NaN;
    const end = r.completedAt ? Date.parse(r.completedAt) : NaN;
    return {
      attemptId: r.id, at: r.createdAt, model: r.selectedModel, engine: engineOf(r.selectedProvider, r.selectedModel),
      status: r.status, outcome: r.outcome, durationMs: Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null,
      stepCeiling: ceilingIds.has(r.id),
    };
  });

  const turns = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM attempts WHERE createdAt >= ?', [since])?.n ?? 0;
  const failed = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM attempts WHERE createdAt >= ? AND status = 'failed'", [since])?.n ?? 0;
  const byOutcome: Record<string, number> = {};
  for (const r of db.all<{ status: string; n: number }>('SELECT t.status, COUNT(*) AS n FROM task_outcomes t JOIN attempts a ON a.id = t.attemptId WHERE a.createdAt >= ? GROUP BY t.status', [since])) byOutcome[r.status] = r.n;
  const stepCeilingHits = db.get<{ n: number }>("SELECT COUNT(DISTINCT entityId) AS n FROM runtime_events WHERE eventType = 'step_ceiling_reached' AND createdAt >= ?", [since])?.n ?? 0;
  const causes = new Map<string, number>();
  for (const r of db.all<{ failureReason: string | null }>("SELECT failureReason FROM attempts WHERE createdAt >= ? AND status = 'failed' AND failureReason IS NOT NULL", [since])) {
    const c = causeOf(String(r.failureReason));
    if (c) causes.set(c, (causes.get(c) ?? 0) + 1);
  }
  const topFailures = [...causes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([cause, count]) => ({ cause, count }));
  const pendingApprovals = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'")?.n ?? 0;

  return {
    at: new Date(now).toISOString(),
    engines: choices.engines,
    engineProblems: choices.problems,
    gpu: {
      name: snap?.gpu?.name ?? null,
      totalMiB: snap?.gpu?.totalVramMb ?? null,
      freeMiB: health?.ok && typeof health.free_mib === 'number' ? health.free_mib : (snap?.gpu?.freeVramMb ?? null),
      leaseMode: health?.mode ?? null,
      statusReason: health && !health.ok ? health.reason ?? null : null,
    },
    auto: { selectable: choices.auto.selectable, ...(choices.auto.reason ? { reason: choices.auto.reason } : {}) },
    recent,
    last24h: { turns, byOutcome, failed, stepCeilingHits, topFailures },
    pendingApprovals,
  };
}
