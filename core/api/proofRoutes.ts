/**
 * Proof Vision, the owner's side (host-only like the app and spell routes): list proofs, open one (every claim with its
 * exact sources, the values read and the computation), and re-check its sources by fingerprint, which marks exactly the
 * claims whose source changed as stale. A model writes proofs only through the prove_figures tool.
 */
import { CoreError } from '../domain/errors';
import { getProof, listProofs, recheckProof } from '../runtime/proofVision';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}

export function registerProofRoutes(router: Router<ApiContext, ApiResult>, deps: { dataDir: string | null }): void {
  const dir = (): string => { if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder'); return deps.dataDir; };
  router.get('/v1/proofs', (ctx) => { requireHost(ctx); return { status: 200, body: { proofs: listProofs(dir()) } }; });
  router.get('/v1/proofs/:id', (ctx, match) => {
    requireHost(ctx);
    const p = getProof(dir(), match.params.id);
    if (!p) throw new CoreError('not_found', 'That proof does not exist.');
    return { status: 200, body: p };
  });
  router.post('/v1/proofs/:id/recheck', (ctx, match) => {
    requireHost(ctx);
    const p = recheckProof(dir(), match.params.id);
    if (!p) throw new CoreError('not_found', 'That proof does not exist.');
    return { status: 200, body: p };
  });
}
