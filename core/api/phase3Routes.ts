/**
 * Phase 3, the owner's side (host-only): Multiverse previews (list, open, commit the chosen branch, roll back) and the
 * Time Machine's decisions (list, recall, correct, exclude, delete with proof). Commit and rollback here are the owner's
 * own click; a model reaches them only through tools that ask first.
 */
import { CoreError } from '../domain/errors';
import { commitAlternative, decisionForCommit, getUniverse, listUniverses, rollbackAlternative } from '../runtime/multiverse';
import { correctDecision, deleteDecision, listDecisions, recallDecisions, setExcluded } from '../runtime/timeMachine';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const bodyOf = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' && !Array.isArray(ctx.body) ? ctx.body as Record<string, unknown> : {});


export function registerPhase3Routes(router: Router<ApiContext, ApiResult>, deps: { dataDir: string | null }): void {
  const dir = (): string => { if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder'); return deps.dataDir; };
  router.get('/v1/multiverse', (ctx) => { requireHost(ctx); return { status: 200, body: { universes: listUniverses(dir()) } }; });
  router.get('/v1/multiverse/:id', (ctx, match) => {
    requireHost(ctx);
    const u = getUniverse(dir(), match.params.id);
    if (!u) throw new CoreError('not_found', 'That preview does not exist.');
    return { status: 200, body: u };
  });
  router.post('/v1/multiverse/:id/commit', async (ctx, match) => {
    requireHost(ctx);
    const branch = String(bodyOf(ctx).branch ?? '');
    const r = await commitAlternative(dir(), match.params.id, branch);
    if (r.ok) decisionForCommit(dir(), match.params.id, branch);
    return { status: 200, body: { ...r, universe: getUniverse(dir(), match.params.id) } };
  });
  router.post('/v1/multiverse/:id/rollback', (ctx, match) => {
    requireHost(ctx);
    return { status: 200, body: { ...rollbackAlternative(dir(), match.params.id), universe: getUniverse(dir(), match.params.id) } };
  });
  router.get('/v1/decisions', (ctx) => {
    requireHost(ctx);
    const q = ctx.query.get('q');
    return { status: 200, body: q ? { recalled: recallDecisions(dir(), q, 20) } : { decisions: listDecisions(dir()), recalled: recallDecisions(dir(), '', 50) } };
  });
  router.post('/v1/decisions/:id/correct', (ctx, match) => {
    requireHost(ctx);
    const d = correctDecision(dir(), match.params.id, bodyOf(ctx));
    if (!d) throw new CoreError('not_found', 'That decision does not exist.');
    return { status: 200, body: d };
  });
  router.post('/v1/decisions/:id/excluded', (ctx, match) => {
    requireHost(ctx);
    if (!setExcluded(dir(), match.params.id, bodyOf(ctx).excluded === true)) throw new CoreError('not_found', 'That decision does not exist.');
    return { status: 200, body: { decisions: listDecisions(dir()) } };
  });
  router.delete('/v1/decisions/:id', (ctx, match) => {
    requireHost(ctx);
    const r = deleteDecision(dir(), match.params.id);
    if (!r.deleted) throw new CoreError('not_found', 'That decision does not exist.');
    return { status: 200, body: { ...r, decisions: listDecisions(dir()) } };
  });
}
