/**
 * The GPU view measured routing reads, taken from Build 241's InferenceCoordinator, never computed here.
 *
 * Routing does not duplicate the lease layer: it asks the coordinator for a dry-run admission decision per candidate
 * (`previewFit`, the one method this branch adds to the coordinator, see ROUTING-EDITS.md) and for what is resident. The
 * answer is bounded in time: a request never waits more than SNAPSHOT_BUDGET_MS for routing. When the coordinator is
 * absent, slow, or its status is unknown, the snapshot is undefined and the fit/residency rungs are skipped (the
 * ladder's own "only when every candidate has the datum" rule), which is today's behaviour.
 */
import type { FitVerdict, FitView, RoutingSnapshot } from './measuredRouting';

export const SNAPSHOT_BUDGET_MS = 1_500;

/** The coordinator's dry-run decision, structurally (gpuLeaseDecision.Decision) so this module does not import Build 241 code. */
export type PreviewDecision =
  | { kind: 'grant'; needMiB: number; evict: Array<{ modelId: string }>; reason: string }
  | { kind: 'wait'; needMiB: number; reason: string }
  | { kind: 'refuse'; needMiB: number; reason: string };

/** cachedOnly: answer only from a status the oracle already holds, never measuring the machine now (shadow: zero wait). */
export interface FitQueryOptions { cachedOnly?: boolean }

export interface FitOracle {
  /** Read-only: decideAcquire for each model at numCtx as an interactive Pandesh load; no lease is written, nothing is evicted. Undefined when status is unknown/stale. */
  previewFit(models: ReadonlyArray<{ model: string; engine: string; numCtx: number }>, opts?: FitQueryOptions): Promise<ReadonlyMap<string, PreviewDecision> | undefined>;
  /** Models resident in the engines right now (status `loadedModels`). */
  residentModels(opts?: FitQueryOptions): Promise<ReadonlySet<string> | undefined>;
}

/**
 * The process's fit oracle: the inference coordinator registers itself at startup (Build 241+). Until one is registered,
 * `getRoutingFitOracle()` is undefined, `buildRoutingSnapshot` returns undefined and measured routing skips the GPU-fit
 * and residency rungs. That is the no-op fallback: 242 builds, tests and runs on a main without 241.
 */
let activeOracle: FitOracle | undefined;
export function setRoutingFitOracle(oracle: FitOracle | undefined): void { activeOracle = oracle; }
export function getRoutingFitOracle(): FitOracle | undefined { return activeOracle; }

export function fitVerdictOf(decision: PreviewDecision | undefined): FitVerdict {
  if (!decision) return 'unknown';
  if (decision.kind === 'grant') return decision.evict.length > 0 ? 'fits_after_evicting_idle' : 'fits';
  return decision.kind;
}

export async function buildRoutingSnapshot(
  oracle: FitOracle | undefined,
  models: readonly string[],
  opts: { numCtx: number; engine?: string; budgetMs?: number; now?: () => number; cachedOnly?: boolean } = { numCtx: 32_768 },
): Promise<RoutingSnapshot | undefined> {
  if (!oracle || models.length === 0) return undefined;
  const now = opts.now ?? Date.now;
  const started = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), opts.budgetMs ?? SNAPSHOT_BUDGET_MS); });
  // A synchronous throw inside the oracle must not reject the submit: every call goes through a promise and is caught.
  const safely = <T>(call: () => Promise<T>): Promise<T | undefined> => Promise.resolve().then(call).catch(() => undefined);
  try {
    const work = (async () => {
      const [fit, resident] = await Promise.all([
        safely(() => oracle.previewFit(models.map((model) => ({ model, engine: opts.engine ?? 'ollama', numCtx: opts.numCtx })), { cachedOnly: opts.cachedOnly === true })),
        safely(() => oracle.residentModels({ cachedOnly: opts.cachedOnly === true })),
      ]);
      if (!fit && !resident) return undefined;
      const fitViews = fit ? new Map<string, FitView>(models.map((m) => {
        const d = fit.get(m);
        return [m, { verdict: fitVerdictOf(d), ...(d ? { needMiB: d.needMiB, reason: d.reason } : {}) }];
      })) : undefined;
      return { ...(fitViews ? { fit: fitViews } : {}), ...(resident ? { resident } : {}), elapsedMs: now() - started } satisfies RoutingSnapshot;
    })();
    return await Promise.race([work.catch(() => undefined), timeout]);
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
