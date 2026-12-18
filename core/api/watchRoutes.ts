/**
 * Watches, the owner's side (host-only): list, create (a folder the owner picked in the host's own dialog), turn on or off,
 * delete (removes everything kept for it), the quiet policy (quiet hours, presentation mode, daily budget), and the owner's
 * feedback on a notice. A model has no route or tool here: watches are explicit and the owner's.
 */
import { CoreError } from '../domain/errors';
import { createWatch, deleteWatch, readWatches, setWatchEnabled, setWatchPolicy, watchFeedback } from '../runtime/watches';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const bodyOf = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' && !Array.isArray(ctx.body) ? ctx.body as Record<string, unknown> : {});

export function registerWatchRoutes(router: Router<ApiContext, ApiResult>, deps: { dataDir: string | null }): void {
  const dir = (): string => { if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder'); return deps.dataDir; };
  const view = () => { const f = readWatches(dir()); return { watches: f.watches.map((w) => ({ ...w, state: { status: f.state[w.id]?.status ?? 'active', statusReason: f.state[w.id]?.statusReason ?? null, pending: Object.keys(f.state[w.id]?.pending ?? {}).length, lastNoticeAt: f.state[w.id]?.lastNoticeAt ?? null, stats: f.state[w.id]?.stats ?? null } })), policy: f.policy, budget: f.budget }; };
  router.get('/v1/watches', (ctx) => { requireHost(ctx); return { status: 200, body: view() }; });
  router.post('/v1/watches', (ctx) => {
    requireHost(ctx);
    const r = createWatch(dir(), bodyOf(ctx));
    if (!r.ok) throw new CoreError('invalid_request', r.message);
    return { status: 200, body: view() };
  });
  router.post('/v1/watches/policy', (ctx) => { requireHost(ctx); setWatchPolicy(dir(), bodyOf(ctx)); return { status: 200, body: view() }; });
  router.post('/v1/watches/:id/enabled', (ctx, match) => {
    requireHost(ctx);
    if (!setWatchEnabled(dir(), match.params.id, bodyOf(ctx).enabled === true)) throw new CoreError('not_found', 'That watch does not exist.');
    return { status: 200, body: view() };
  });
  router.post('/v1/watches/:id/feedback', (ctx, match) => {
    requireHost(ctx);
    if (!watchFeedback(dir(), match.params.id, bodyOf(ctx).useful === true)) throw new CoreError('not_found', 'That watch does not exist.');
    return { status: 200, body: view() };
  });
  router.delete('/v1/watches/:id', (ctx, match) => {
    requireHost(ctx);
    if (!deleteWatch(dir(), match.params.id)) throw new CoreError('not_found', 'That watch does not exist.');
    return { status: 200, body: view() };
  });
}
