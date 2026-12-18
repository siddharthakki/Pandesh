/**
 * Personal apps (typed app renderer): list, read, replace the rows of one table, delete. Host-only like the skill routes: the
 * Pandesh window is the one that edits an app's rows; a model creates apps through the `create_personal_app` tool and never
 * through here. Every write is validated against the app's own spec (core/shared/appSpec.ts) and refuses a stale revision.
 */
import { CoreError } from '../domain/errors';
import { deleteApp, getApp, listApps, updateRows } from '../runtime/personalApps';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const bodyOf = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' && !Array.isArray(ctx.body) ? ctx.body as Record<string, unknown> : {});

export function registerPersonalAppRoutes(router: Router<ApiContext, ApiResult>, deps: { dataDir: string | null }): void {
  const dir = (): string => { if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder'); return deps.dataDir; };
  router.get('/v1/apps', (ctx) => { requireHost(ctx); return { status: 200, body: { apps: listApps(dir()) } }; });
  router.get('/v1/apps/:id', (ctx, match) => {
    requireHost(ctx);
    const app = getApp(dir(), match.params.id);
    if (!app) throw new CoreError('not_found', 'That app does not exist.');
    return { status: 200, body: app };
  });
  router.put('/v1/apps/:id/rows', (ctx, match) => {
    requireHost(ctx);
    const b = bodyOf(ctx);
    const r = updateRows(dir(), match.params.id, typeof b.table === 'string' ? b.table : '', b.rows, b.expectedRevision);
    if (r.ok) return { status: 200, body: r.value };
    if (r.code === 'not_found') throw new CoreError('not_found', r.message);
    if (r.code === 'stale_revision') throw new CoreError('revision_mismatch', r.message, { reason: 'stale_revision', current: r.current });
    throw new CoreError('invalid_request', r.message, { errors: r.errors });
  });
  router.delete('/v1/apps/:id', (ctx, match) => {
    requireHost(ctx);
    const r = deleteApp(dir(), match.params.id);
    if (!r.ok) throw new CoreError('not_found', r.message);
    return { status: 200, body: { deleted: true, ...r.value } };
  });
}
