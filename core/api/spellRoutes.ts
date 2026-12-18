/**
 * Spell Forge, the owner's side (host-only like the app and skill routes): list spells, read one, ACTIVATE a version
 * (only one that passed a rehearsal of its exact spec; activating an older version is the rollback), turn a spell off,
 * preview and run the active version on a folder the owner picked, and undo a run. A model never reaches these routes:
 * it forges and rehearses through forge_spell and runs through cast_spell, which asks for approval.
 */
import { CoreError } from '../domain/errors';
import { activateSpell, castSpell, deactivateSpell, getSpell, listSpells, previewSpell, undoSpellRun } from '../runtime/spellForge';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const bodyOf = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' && !Array.isArray(ctx.body) ? ctx.body as Record<string, unknown> : {});
const folder = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim() || !/^[A-Za-z]:[\\/]|^\//.test(v.trim())) throw new CoreError('invalid_request', `${what} must be an absolute folder path`);
  return v.trim();
};

export function registerSpellRoutes(router: Router<ApiContext, ApiResult>, deps: { dataDir: string | null }): void {
  const dir = (): string => { if (!deps.dataDir) throw new CoreError('invalid_request', 'no data folder'); return deps.dataDir; };
  router.get('/v1/spells', (ctx) => { requireHost(ctx); return { status: 200, body: { spells: listSpells(dir()) } }; });
  router.get('/v1/spells/:id', (ctx, match) => {
    requireHost(ctx);
    const s = getSpell(dir(), match.params.id);
    if (!s) throw new CoreError('not_found', 'That spell does not exist.');
    return { status: 200, body: s };
  });
  router.post('/v1/spells/:id/activate', (ctx, match) => {
    requireHost(ctx);
    const version = Number(bodyOf(ctx).version);
    const r = activateSpell(dir(), match.params.id, version);
    if (!r.ok) throw new CoreError('invalid_request', r.message);
    return { status: 200, body: { ...r, spell: getSpell(dir(), match.params.id) } };
  });
  router.post('/v1/spells/:id/deactivate', (ctx, match) => {
    requireHost(ctx);
    const r = deactivateSpell(dir(), match.params.id);
    if (!r.ok) throw new CoreError('not_found', r.message);
    return { status: 200, body: { ...r, spell: getSpell(dir(), match.params.id) } };
  });
  router.post('/v1/spells/:id/preview', async (ctx, match) => {
    requireHost(ctx);
    const b = bodyOf(ctx);
    const source = folder(b.source, 'source');
    return { status: 200, body: await previewSpell(dir(), match.params.id, source, b.output ? folder(b.output, 'output') : source) };
  });
  router.post('/v1/spells/:id/run', async (ctx, match) => {
    requireHost(ctx);
    const b = bodyOf(ctx);
    const source = folder(b.source, 'source');
    const r = await castSpell(dir(), match.params.id, source, b.output ? folder(b.output, 'output') : source);
    return { status: 200, body: { ...r, spell: getSpell(dir(), match.params.id) } };
  });
  router.post('/v1/spells/:id/runs/:runId/undo', (ctx, match) => {
    requireHost(ctx);
    const r = undoSpellRun(dir(), match.params.id, match.params.runId);
    return { status: 200, body: { ...r, spell: getSpell(dir(), match.params.id) } };
  });
}
