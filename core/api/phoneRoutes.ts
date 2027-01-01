/** The desktop host passes the chat's questions on to the phone's app and brings the answers back (core/runtime/phone/phoneAsks.ts). Nothing is stored. */
import type { Router } from './router';
import type { ApiContext, ApiResult } from './context';
import { CoreError } from '../domain/errors';
import { phoneAsks, type PhoneHere } from '../runtime/phone/phoneAsks';

const MOST_WAIT_MS = 25_000;

export function registerPhoneRoutes(router: Router<ApiContext, ApiResult>): void {
  const body = (ctx: ApiContext) => (ctx.body && typeof ctx.body === 'object' ? ctx.body as Record<string, unknown> : {});
  const host = (ctx: ApiContext) => { const p = ctx.principal; if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app speaks for the phone'); };
  router.post('/v1/phone/here', (ctx) => { host(ctx); const list = body(ctx).phones; phoneAsks.report(Array.isArray(list) ? list as PhoneHere[] : []); return { status: 200, body: { ok: true } }; });
  router.post('/v1/phone/asks', async (ctx) => { host(ctx); return { status: 200, body: { asks: await phoneAsks.take(Math.min(MOST_WAIT_MS, Math.max(0, Number(body(ctx).waitMs) || 0))) } }; });
  router.post('/v1/phone/answer', (ctx) => {
    host(ctx); const b = body(ctx);
    return { status: 200, body: { taken: phoneAsks.answer(String(b.id ?? ''), String(b.phone ?? ''), b.ok === true ? { ok: true, result: b.result } : { ok: false, error: String(b.error ?? 'The phone could not do it.') }) } };
  });
}
