/**
 * HTTP surface of the model selection service (`/v1/models/selection*`, core/runtime/modelSelection.ts). Host-only, like
 * the neighbouring /v1/models/choices: the desktop app (voice, header, tray, chat, Settings) calls it; the phone reaches it
 * through the desktop.
 *
 *   GET  /v1/models/selection?conversationId=&taskId=   status (selected, loading, loaded, available, executing, previous)
 *   GET  /v1/models/selection/list                      every model on every engine + the selected one
 *   POST /v1/models/selection/resolve  { spoken }       exact | ambiguous | none
 *   POST /v1/models/selection/select   { ref, scope?, conversationId?, taskId?, source, restoreAfterTask? }
 *   POST /v1/models/selection/restore  { scope?, conversationId?, taskId?, source }
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ApiContext, ApiResult } from './context';
import type { Router } from './router';
import { CoreError } from '../domain/errors';
import type { CoreDatabase } from '../db/connection';
import type { EventBroadcaster } from '../ws/broadcaster';
import { ModelSelectionService, type SelectionScope, type SelectionSource } from '../runtime/modelSelection';

const services = new WeakMap<CoreDatabase, ModelSelectionService>();

function legacyDefault(dataDir: string | null): () => string | null {
  return () => {
    if (!dataDir) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'selected-model.json'), 'utf8')) as { model?: unknown };
      return typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
    } catch { return null; }
  };
}

/** The one service for a Core database (state is in SQLite; the in-memory part is only "loading now"). */
export function modelSelectionFor(db: CoreDatabase, options: { broadcaster?: EventBroadcaster; dataDir?: string | null } = {}): ModelSelectionService {
  let s = services.get(db);
  if (!s) {
    s = new ModelSelectionService({ db, legacyDefault: legacyDefault(options.dataDir ?? null), publish: (e) => options.broadcaster?.publishRuntime(e) });
    services.set(db, s);
  }
  return s;
}

function requireHost(ctx: ApiContext): void {
  const p = ctx.principal;
  if (!(p?.isTrustedHost && p.source === 'host_transport' && !p.isModelOrTool)) throw new CoreError('forbidden', 'only the Pandesh app can do this');
}
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const SCOPES: readonly SelectionScope[] = ['default', 'conversation', 'task'];
const SOURCES: readonly SelectionSource[] = ['voice', 'header', 'tray', 'chat', 'settings', 'palette', 'mobile', 'api'];

export function registerModelSelectionRoutes(router: Router<ApiContext, ApiResult>, options: { broadcaster?: EventBroadcaster; dataDir?: string | null }): void {
  const svc = (ctx: ApiContext) => modelSelectionFor(ctx.db, options);
  const body = (ctx: ApiContext): Record<string, unknown> => (ctx.body && typeof ctx.body === 'object' ? ctx.body as Record<string, unknown> : {});
  const scopeOf = (b: Record<string, unknown>): SelectionScope => {
    const s = (str(b.scope) ?? 'default') as SelectionScope;
    if (!SCOPES.includes(s)) throw new CoreError('invalid_request', `scope must be one of ${SCOPES.join(', ')}`);
    return s;
  };
  const sourceOf = (b: Record<string, unknown>): SelectionSource => {
    const s = (str(b.source) ?? 'api') as SelectionSource;
    if (!SOURCES.includes(s)) throw new CoreError('invalid_request', `source must be one of ${SOURCES.join(', ')}`);
    return s;
  };

  router.get('/v1/models/selection', async (ctx) => {
    requireHost(ctx);
    return { status: 200, body: await svc(ctx).status({ conversationId: ctx.query.get('conversationId') ?? undefined, taskId: ctx.query.get('taskId') ?? undefined }) };
  });
  router.get('/v1/models/selection/list', async (ctx) => {
    requireHost(ctx);
    return { status: 200, body: await svc(ctx).list({ conversationId: ctx.query.get('conversationId') ?? undefined, taskId: ctx.query.get('taskId') ?? undefined }) };
  });
  router.post('/v1/models/selection/resolve', async (ctx) => {
    requireHost(ctx);
    const spoken = str(body(ctx).spoken);
    if (!spoken) throw new CoreError('invalid_request', 'spoken is required');
    return { status: 200, body: await svc(ctx).resolve(spoken) };
  });
  router.post('/v1/models/selection/select', async (ctx) => {
    requireHost(ctx);
    const b = body(ctx);
    const ref = str(b.ref);
    if (!ref) throw new CoreError('invalid_request', 'ref is required');
    return { status: 200, body: await svc(ctx).select({ ref, scope: scopeOf(b), conversationId: str(b.conversationId), taskId: str(b.taskId), source: sourceOf(b), restoreAfterTask: b.restoreAfterTask === true }) };
  });
  router.post('/v1/models/selection/restore', async (ctx) => {
    requireHost(ctx);
    const b = body(ctx);
    return { status: 200, body: await svc(ctx).restorePrevious({ scope: scopeOf(b), conversationId: str(b.conversationId), taskId: str(b.taskId), source: sourceOf(b) }) };
  });
}
