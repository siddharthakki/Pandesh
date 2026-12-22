/** Academy practice, for the Pandesh app only (host): see it, turn it on or off, start one kind of task, stop. A model or a tool never reaches these. */
import type { CoreDatabase } from '../db/connection';
import { CoreError } from '../domain/errors';
import type { AcademyPractice } from '../runtime/academyPracticeRunner';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';

function requireHost(ctx: ApiContext): string {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
  return p.id;
}
const bodyOf = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' && !Array.isArray(ctx.body) ? ctx.body as Record<string, unknown> : {});

export function registerAcademyRoutes(router: Router<ApiContext, ApiResult>, deps: { practice: ((db: CoreDatabase) => AcademyPractice) | null }): void {
  let one: AcademyPractice | null = null;
  const practice = (ctx: ApiContext): AcademyPractice => { if (!deps.practice) throw new CoreError('invalid_request', 'practice is not available in this Core'); return (one ??= deps.practice(ctx.db)); };
  router.get('/v1/academy/practice', (ctx) => { requireHost(ctx); return { status: 200, body: practice(ctx).status() }; });
  router.patch('/v1/academy/practice', (ctx) => {
    const who = requireHost(ctx); const { enabled } = bodyOf(ctx);
    if (typeof enabled !== 'boolean') throw new CoreError('invalid_request', 'enabled must be true or false');
    return { status: 200, body: practice(ctx).setEnabled(enabled, who) };
  });
  router.post('/v1/academy/practice/start', (ctx) => {
    requireHost(ctx); const b = bodyOf(ctx);
    const { family } = practice(ctx).start({ family: String(b.family ?? ''), ...(typeof b.draft === 'string' ? { draft: b.draft } : {}), now: b.now === true, ...(Number(b.measure) > 0 ? { measure: Number(b.measure), measureSkip: Number(b.measureSkip) || 0 } : {}), limits: { maxTurns: Number(b.maxTurns), maxMinutes: Number(b.maxMinutes) } });
    return { status: 202, body: { started: family } };
  });
  router.post('/v1/academy/practice/stop', (ctx) => { requireHost(ctx); return { status: 200, body: { stopped: practice(ctx).stop('you stopped it') } }; });
}
